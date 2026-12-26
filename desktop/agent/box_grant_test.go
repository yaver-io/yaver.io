package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
	"golang.org/x/crypto/curve25519"
	"golang.org/x/crypto/nacl/secretbox"
)

// The cases of docs/BOX_REMOTE_PATH.md 5.5 for the box. Real HTTP servers on
// random ports: the box's main listener, the tunnel's own listener, and a
// stand-in coordination service that checks the box's signature the way
// signin/boxauth.go does. grantApp does what the Yaver app must do, so the box
// is tested from outside.

// ── The stand-in coordination service ────────────────────────────────

type fakeCoord struct {
	mu      sync.Mutex
	srv     *httptest.Server
	signKey ed25519.PublicKey // the box's device key, as recorded at pairing
	boxID   string
	now     func() time.Time
	nonces  map[string]bool

	down      bool            // the service cannot be reached
	active    map[string]bool // share id -> active
	shareAsks int

	closed    bool
	pending   map[string]any
	confirmed []string
	tokenAsks int
}

// boxCaller is signin/boxauth.go::boxCaller, written again for the test.
func (c *fakeCoord) boxCaller(w http.ResponseWriter, r *http.Request, body []byte) bool {
	boxID, unix, nonce := r.Header.Get("X-Yaver-Box-Id"), r.Header.Get("X-Yaver-Box-Time"), r.Header.Get("X-Yaver-Box-Nonce")
	sig, err := base64.RawURLEncoding.DecodeString(r.Header.Get("X-Yaver-Box-Signature"))
	sum := sha256.Sum256(body)
	text := strings.Join([]string{"yaver-box-request-v1", r.Method, r.URL.RequestURI(), boxID, unix, nonce, hex.EncodeToString(sum[:])}, "\n")
	if err != nil || boxID != c.boxID || len(nonce) < 16 || len(nonce) > 128 || !ed25519.Verify(c.signKey, []byte(text), sig) {
		w.WriteHeader(http.StatusNotFound)
		io.WriteString(w, `{"error":"not_found"}`)
		return false
	}
	at, err := strconv.ParseInt(unix, 10, 64)
	if d := c.now().Unix() - at; err != nil || d > 60 || d < -60 {
		w.WriteHeader(http.StatusUnauthorized)
		fmt.Fprintf(w, `{"error":"stale_request","serverTime":%d}`, c.now().Unix())
		return false
	}
	if c.nonces[nonce] {
		w.WriteHeader(http.StatusConflict)
		io.WriteString(w, `{"error":"replay"}`)
		return false
	}
	c.nonces[nonce] = true
	return true
}

func newFakeCoord(t *testing.T, boxID string, signKey ed25519.PublicKey, now func() time.Time) *fakeCoord {
	c := &fakeCoord{signKey: signKey, boxID: boxID, now: now, nonces: map[string]bool{}, active: map[string]bool{}}
	c.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.down {
			panic(http.ErrAbortHandler) // the connection breaks, as when the service is not there
		}
		if !c.boxCaller(w, r, body) {
			return
		}
		switch r.Method + " " + r.URL.Path {
		case "POST /box/self/share-active":
			var in struct {
				ShareID string `json:"shareId"`
			}
			json.Unmarshal(body, &in)
			c.shareAsks++
			json.NewEncoder(w).Encode(map[string]any{"active": c.active[in.ShareID], "closed": c.closed})
		case "GET /box/self/tunnel-token":
			c.tokenAsks++
			if c.closed {
				json.NewEncoder(w).Encode(map[string]any{"closed": true})
				return
			}
			json.NewEncoder(w).Encode(map[string]any{"closed": false, "pending": c.pending})
		case "POST /box/self/tunnel-token/confirm":
			var in struct {
				RotationID string `json:"rotationId"`
			}
			json.Unmarshal(body, &in)
			if c.pending == nil || c.pending["rotationId"] != in.RotationID {
				w.WriteHeader(http.StatusConflict)
				io.WriteString(w, `{"error":"no_such_rotation"}`)
				return
			}
			c.confirmed = append(c.confirmed, in.RotationID)
			c.pending = nil
			json.NewEncoder(w).Encode(map[string]any{"confirmed": true, "oldConnectionsCleaned": true})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(c.srv.Close)
	return c
}

func (c *fakeCoord) set(f func()) {
	c.mu.Lock()
	defer c.mu.Unlock()
	f()
}

func (c *fakeCoord) asks() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.shareAsks
}

// ── The box under test ───────────────────────────────────────────────

type grantBox struct {
	t       *testing.T
	s       *HTTPServer
	rm      *boxRemote
	signKey ed25519.PrivateKey // stands in for the sign-in service's grant key
	keys    *DeviceKeys
	coord   *fakeCoord
	main    *httptest.Server // the box's ordinary listener
	tunnel  *httptest.Server // the listener the tunnel is pointed at

	mu      sync.Mutex
	now     time.Time
	reached []string
	ended   []string // shares whose live picture was ended
}

func (b *grantBox) clock() time.Time {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.now
}

func (b *grantBox) pass(d time.Duration) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.now = b.now.Add(d)
}

func (b *grantBox) got() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]string{}, b.reached...)
}

func newGrantBox(t *testing.T) *grantBox {
	t.Helper()
	t.Setenv("YAVER_BOX", "1")
	t.Setenv("YAVER_CONFIG_DIR", t.TempDir())
	b := &grantBox{t: t, now: time.Unix(1_800_000_000, 0), keys: &DeviceKeys{}}
	rand.Read(b.keys.PrivateKey[:])
	pub, _ := curve25519.X25519(b.keys.PrivateKey[:], curve25519.Basepoint)
	copy(b.keys.PublicKey[:], pub)
	grantPub, grantPriv, _ := ed25519.GenerateKey(rand.Reader)
	b.signKey = grantPriv
	devicePub, devicePriv, _ := ed25519.GenerateKey(rand.Reader)

	b.coord = newFakeCoord(t, "box-1", devicePub, b.clock)
	coord, err := newBoxCoord(b.coord.srv.URL, func() string { return "box-1" })
	if err != nil {
		t.Fatal(err)
	}
	coord.now = b.clock
	coord.signer = func() (*DeviceSigningKey, error) {
		return &DeviceSigningKey{Public: devicePub, Private: devicePriv}, nil
	}
	b.rm = &boxRemote{
		keys:     []ed25519.PublicKey{grantPub},
		now:      b.clock,
		boxKeys:  func() (*DeviceKeys, error) { return b.keys, nil },
		askShare: coord.shareActive,
		endShareViewers: func(share string) {
			b.mu.Lock()
			defer b.mu.Unlock()
			b.ended = append(b.ended, share)
		},
	}
	b.s = &HTTPServer{token: "owner-token", ownerUserID: "user-1", deviceID: "box-1", boxRemoteState: b.rm}

	record := func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		b.mu.Lock()
		b.reached = append(b.reached, r.Method+" "+r.URL.RequestURI()+" "+string(body))
		b.mu.Unlock()
		jsonReply(w, http.StatusOK, map[string]any{"ok": true, "got": string(body)})
	}
	mux := http.NewServeMux()
	for _, p := range []string{"/kvm/", "/capture/frame.jpg", "/box/network", "/box/direct/phones", "/info", "/agent/update"} {
		mux.HandleFunc(p, b.s.auth(record))
	}
	mux.HandleFunc("/health", record)      // asks for no sign-in
	mux.HandleFunc("/auth/status", record) // asks for no sign-in
	mux.HandleFunc("/auth/reload-from-disk", b.s.handleAuthReloadFromDisk)
	mux.HandleFunc("/mcp", b.s.authOrLocalhost(record)) // stands for any route that trusted a local caller
	handler := boxOnly(b.s.boxRemoteGate(mux))
	b.main = httptest.NewServer(handler)
	b.tunnel = httptest.NewServer(boxTunnelListener(handler))
	t.Cleanup(b.main.Close)
	t.Cleanup(b.tunnel.Close)
	return b
}

// sign makes a grant the way signin/grant.go::signGrant does.
func (b *grantBox) sign(g boxGrant) string {
	payload, _ := json.Marshal(g)
	body := base64.RawURLEncoding.EncodeToString(payload)
	return "v1." + body + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(b.signKey, []byte("yaver-box-grant-v1."+body)))
}

// ── What the Yaver app does ──────────────────────────────────────────

type grantApp struct {
	b      *grantBox
	base   string // which listener it talks to
	priv   [32]byte
	key    string // its X25519 public key, base64url: the grant's clientKey
	boxID  string
	user   string
	role   string
	share  string
	grant  string
	sid    string
	mac    [32]byte
	seal   [32]byte
	answer [32]byte
	n      uint64
}

func (b *grantBox) app(role, user, share string) *grantApp {
	a := &grantApp{b: b, base: b.tunnel.URL, boxID: "box-1", user: user, role: role, share: share}
	rand.Read(a.priv[:])
	pub, _ := curve25519.X25519(a.priv[:], curve25519.Basepoint)
	a.key = base64.RawURLEncoding.EncodeToString(pub)
	a.renew()
	return a
}

// renew asks "sign-in" for a new grant with the same client key.
func (a *grantApp) renew() {
	now := a.b.clock().Unix()
	a.grant = a.b.sign(boxGrant{BoxID: a.boxID, Label: strings.Repeat("0a", 16), UserID: a.user, Role: a.role, ShareID: a.share, ClientKey: a.key, IssuedAt: now, ExpiresAt: now + 300})
}

type grantReply struct {
	status int
	code   string
	body   []byte // opened, when the box sealed it
	sealed bool
	header http.Header
}

func (a *grantApp) send(method, target string, body []byte, header map[string]string) grantReply {
	a.b.t.Helper()
	req, _ := http.NewRequest(method, a.base+target, bytes.NewReader(body))
	for k, v := range header {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		a.b.t.Fatalf("%s %s: %v", method, target, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	out := grantReply{status: resp.StatusCode, body: raw, header: resp.Header}
	var said struct {
		Code string `json:"code"`
	}
	json.Unmarshal(raw, &said)
	out.code = said.Code
	return out
}

func (a *grantApp) open() grantReply {
	a.b.t.Helper()
	nonce := boxDirectText([]byte("app-nonce-" + strconv.FormatUint(a.n, 10) + "-" + a.key[:6]))
	r := a.send("POST", boxRemoteOpenPath, []byte(`{"nonce":"`+nonce+`"}`), map[string]string{boxGrantHeader: a.grant})
	if r.status != http.StatusOK {
		return r
	}
	var reply struct {
		SID, Nonce, Proof, DeviceID string
	}
	if err := json.Unmarshal(r.body, &reply); err != nil {
		a.b.t.Fatalf("open answer: %v", err)
	}
	boxPub := a.b.keys.PublicKey
	shared, _ := curve25519.X25519(a.priv[:], boxPub[:])
	a.mac, a.seal, a.answer = boxRemoteKeys(shared, "|"+a.boxID+"|"+a.key+"|"+nonce+"|"+reply.Nonce)
	a.sid, a.n = reply.SID, 0
	// The app checks that the box holds the box key before it sends anything.
	if reply.Proof != boxDirectText(boxDirectMAC(a.mac[:], "box|"+a.sid)) {
		a.b.t.Fatalf("the box did not prove it holds its key")
	}
	return r
}

// signed builds the headers of one proven request; body is what goes on the wire.
func (a *grantApp) signed(method, target, plain string) (map[string]string, []byte) {
	a.n++
	header := map[string]string{boxGrantHeader: a.grant}
	var body []byte
	if plain != "" {
		var nonce [24]byte
		rand.Read(nonce[:])
		body = []byte(base64.StdEncoding.EncodeToString(secretbox.Seal(nonce[:], []byte(plain), &nonce, &a.seal)))
		header["X-Yaver-Box-Sealed"] = "1"
	}
	sum := sha512.Sum512(body)
	n := strconv.FormatUint(a.n, 10)
	mac := boxDirectMAC(a.mac[:], "req|"+method+"|"+target+"|"+n+"|"+hex.EncodeToString(sum[:]))
	header["Authorization"] = boxRemoteScheme + a.sid + "." + n + "." + boxDirectText(mac)
	return header, body
}

// do makes one proven request and opens the sealed answer.
func (a *grantApp) do(method, target, plain string) grantReply {
	a.b.t.Helper()
	header, body := a.signed(method, target, plain)
	return a.opened(a.send(method, target, body, header))
}

func (a *grantApp) opened(r grantReply) grantReply {
	a.b.t.Helper()
	if r.header.Get("X-Yaver-Box-Sealed") != "1" {
		return r
	}
	raw, err := base64.StdEncoding.DecodeString(string(r.body))
	if err != nil || len(raw) < 24 {
		a.b.t.Fatalf("sealed answer is not readable")
	}
	var nonce [24]byte
	copy(nonce[:], raw[:24])
	plain, ok := secretbox.Open(nil, raw[24:], &nonce, &a.answer)
	if !ok {
		a.b.t.Fatalf("sealed answer does not open with the answer key")
	}
	head, rest, _ := bytes.Cut(plain, []byte("\n"))
	parts := strings.SplitN(string(head), "|", 3)
	if len(parts) != 3 || parts[0] != strconv.FormatUint(a.n, 10) {
		a.b.t.Fatalf("sealed answer is not for request %d: %q", a.n, head)
	}
	r.status, _ = strconv.Atoi(parts[1])
	r.body, r.sealed = rest, true
	var said struct {
		Code string `json:"code"`
	}
	json.Unmarshal(rest, &said)
	r.code = said.Code
	return r
}

func wantRefused(t *testing.T, what string, r grantReply, status int, code string) {
	t.Helper()
	if r.status != status || r.code != code {
		t.Fatalf("%s: got %d %q, want %d %q (%s)", what, r.status, r.code, status, code, r.body)
	}
}

// ── Tests ────────────────────────────────────────────────────────────

func TestBoxGrantSharedVectors(t *testing.T) {
	raw, err := os.ReadFile("../../signin/testdata/grant_vectors.json")
	if err != nil {
		t.Fatalf("the shared grant vectors are missing: %v", err)
	}
	var file struct {
		Header             string   `json:"header"`
		SkewSeconds        int64    `json:"skewSeconds"`
		MaxLifetimeSeconds int64    `json:"maxLifetimeSeconds"`
		PublicKeys         []string `json:"publicKeys"`
		Vectors            []struct {
			Name  string    `json:"name"`
			Token string    `json:"token"`
			Now   int64     `json:"now"`
			Valid bool      `json:"valid"`
			Grant *boxGrant `json:"grant"`
		} `json:"vectors"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	if file.Header != boxGrantHeader || file.SkewSeconds != boxGrantSkew || file.MaxLifetimeSeconds != boxGrantMaxLife {
		t.Fatalf("the box and the vectors disagree: header %q/%q skew %d/%d lifetime %d/%d",
			file.Header, boxGrantHeader, file.SkewSeconds, boxGrantSkew, file.MaxLifetimeSeconds, boxGrantMaxLife)
	}
	keys, reason := boxSignInKeys(file.PublicKeys)
	if reason != "" || len(keys) != 2 {
		t.Fatalf("the vectors' public keys were not read: %s", reason)
	}
	if len(file.Vectors) < 8 {
		t.Fatalf("only %d vectors", len(file.Vectors))
	}
	valid := 0
	for _, v := range file.Vectors {
		g, err := verifyBoxGrant(v.Token, keys, time.Unix(v.Now, 0))
		if (err == nil) != v.Valid {
			t.Errorf("%s: valid=%v but the box said %v", v.Name, v.Valid, err)
			continue
		}
		if v.Valid {
			valid++
			if v.Grant == nil || g != *v.Grant {
				t.Errorf("%s: the box read %+v, the vector says %+v", v.Name, g, v.Grant)
			}
		}
	}
	if valid < 3 {
		t.Fatalf("only %d valid vectors were checked", valid)
	}
}

func TestBoxGrantOwnerAndGuestReachTheirRoutes(t *testing.T) {
	b := newGrantBox(t)
	owner := b.app("owner", "user-1", "")
	if r := owner.open(); r.status != 200 {
		t.Fatalf("owner open: %d %s", r.status, r.body)
	}
	r := owner.do("POST", "/kvm/action", `{"type":"key","key":"a"}`)
	if r.status != 200 || !r.sealed || !strings.Contains(string(r.body), `\"key\":\"a\"`) {
		t.Fatalf("owner action: %d sealed=%v %s", r.status, r.sealed, r.body)
	}
	if r := owner.do("GET", "/box/network", ""); r.status != 200 || !r.sealed {
		t.Fatalf("owner network: %d %s", r.status, r.body)
	}
	// What the owner's phone may not do the direct way, a grant may not do either.
	wantRefused(t, "owner firmware", owner.do("POST", "/kvm/firmware", `{}`), 403, "BOX_GRANT_NOT_ALLOWED")
	wantRefused(t, "owner update", owner.do("POST", "/agent/update", `{}`), 403, "BOX_GRANT_NOT_ALLOWED")
	wantRefused(t, "owner adds a phone", owner.do("POST", "/box/direct/phones", `{}`), 403, "BOX_GRANT_NOT_ALLOWED")

	// A renewed grant (same client key) goes on in the same session.
	// The wait is split by a ping: four idle minutes would end the session on
	// its own (idle limit), which is a different rule from the one tested here.
	b.pass(2 * time.Minute)
	if r := owner.do("POST", boxRemotePingPath, ""); r.status != 200 {
		t.Fatalf("ping before renewing: %d %s", r.status, r.body)
	}
	b.pass(2 * time.Minute)
	owner.renew()
	if r := owner.do("GET", "/kvm/status", ""); r.status != 200 {
		t.Fatalf("after renewing the grant: %d %s", r.status, r.body)
	}
	if r := owner.do("POST", boxRemotePingPath, ""); r.status != 200 || !r.sealed {
		t.Fatalf("ping: %d %s", r.status, r.body)
	}

	b.coord.set(func() { b.coord.active["share-1"] = true })
	guest := b.app("guest", "user-2", "share-1")
	if r := guest.open(); r.status != 200 {
		t.Fatalf("guest open: %d %s", r.status, r.body)
	}
	if r := guest.do("POST", "/kvm/action", `{"type":"click"}`); r.status != 200 {
		t.Fatalf("guest action: %d %s", r.status, r.body)
	}
	got := b.got()
	want := []string{`POST /kvm/action {"type":"key","key":"a"}`, "GET /box/network ", "GET /kvm/status ", `POST /kvm/action {"type":"click"}`}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("reached:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}

	// Closing ends the session.
	if r := owner.do("POST", boxRemoteClosePath, ""); r.status != 200 {
		t.Fatalf("close: %d", r.status)
	}
	header, body := owner.signed("GET", "/kvm/status", "")
	wantRefused(t, "after close", owner.send("GET", "/kvm/status", body, header), 401, "BOX_GRANT_OPEN_AGAIN")
}

func TestBoxGrantForAnotherBoxIsRefused(t *testing.T) {
	b := newGrantBox(t)
	a := b.app("owner", "user-1", "")
	a.boxID = "box-2" // a real grant, signed by sign-in, for someone else's box
	a.renew()
	wantRefused(t, "open", a.open(), 401, "BOX_GRANT_REFUSED")

	// Even with a session of its own box, a grant for another box opens nothing.
	mine := b.app("owner", "user-1", "")
	mine.open()
	mine.grant = a.grant
	header, body := mine.signed("GET", "/kvm/status", "")
	wantRefused(t, "request", mine.send("GET", "/kvm/status", body, header), 401, "BOX_GRANT_REFUSED")
	if got := b.got(); len(got) != 0 {
		t.Fatalf("something got through: %v", got)
	}
}

func TestBoxGrantExpiredIsRefused(t *testing.T) {
	b := newGrantBox(t)
	a := b.app("owner", "user-1", "")
	a.open()
	if r := a.do("GET", "/kvm/status", ""); r.status != 200 {
		t.Fatalf("while valid: %d %s", r.status, r.body)
	}
	b.pass(5 * time.Minute) // exactly expiresAt: no longer valid
	header, body := a.signed("GET", "/kvm/status", "")
	wantRefused(t, "expired", a.send("GET", "/kvm/status", body, header), 401, "BOX_GRANT_EXPIRED")
	wantRefused(t, "open with expired", a.open(), 401, "BOX_GRANT_EXPIRED")

	// Not signed by sign-in at all.
	forged := b.app("owner", "user-1", "")
	_, other, _ := ed25519.GenerateKey(rand.Reader)
	b.signKey = other
	forged.renew()
	wantRefused(t, "forged", forged.open(), 401, "BOX_GRANT_REFUSED")
	if got := b.got(); len(got) != 1 {
		t.Fatalf("reached: %v", got)
	}
}

func TestBoxGrantGuestOnOwnerRouteIsRefused(t *testing.T) {
	b := newGrantBox(t)
	b.coord.set(func() { b.coord.active["share-1"] = true })
	g := b.app("guest", "user-2", "share-1")
	g.open()
	for _, c := range []struct{ method, target, body string }{
		{"GET", "/box/network", ""},
		{"GET", "/box/direct/phones", ""},
		{"DELETE", "/box/direct/phones?id=phone-123456", ""},
		{"POST", "/kvm/pair", `{}`},
		{"POST", "/kvm/power/setup", `{}`},
		{"POST", "/kvm/firmware", `{}`},
		{"GET", "/kvm/../info", ""},
	} {
		header, body := g.signed(c.method, c.target, c.body)
		wantRefused(t, c.method+" "+c.target, g.send(c.method, c.target, body, header), 403, "KVM_GUEST_NOT_ALLOWED")
	}
	if got := b.got(); len(got) != 0 {
		t.Fatalf("a guest reached an owner route: %v", got)
	}
	if r := g.do("GET", "/kvm/status", ""); r.status != 200 {
		t.Fatalf("a guest route: %d %s", r.status, r.body)
	}
}

func TestBoxGrantWithoutClientKeyProofIsRefused(t *testing.T) {
	b := newGrantBox(t)
	a := b.app("owner", "user-1", "")
	a.open()

	// The carrier copied the grant. It has no proof at all.
	wantRefused(t, "grant alone", a.send("GET", "/kvm/status", nil, map[string]string{boxGrantHeader: a.grant}), 401, "BOX_GRANT_PROOF")

	// It copies a proof from another request.
	header, _ := a.signed("GET", "/kvm/status", "")
	wantRefused(t, "proof of another request", a.send("GET", "/kvm/screen", nil, header), 401, "BOX_GRANT_PROOF")

	// It opens a session of its own with the copied grant, but holds another key.
	thief := b.app("owner", "user-1", "")
	thief.grant = a.grant
	if r := thief.send("POST", boxRemoteOpenPath, []byte(`{"nonce":"thief-nonce-1"}`), map[string]string{boxGrantHeader: a.grant}); r.status != 200 {
		t.Fatalf("anyone may ask to open: %d %s", r.status, r.body)
	} else {
		var reply struct{ SID, Nonce string }
		json.Unmarshal(r.body, &reply)
		boxPub := b.keys.PublicKey
		shared, _ := curve25519.X25519(thief.priv[:], boxPub[:]) // the thief's own key, not the grant's
		thief.mac, thief.seal, thief.answer = boxRemoteKeys(shared, "|box-1|"+a.key+"|thief-nonce-1|"+reply.Nonce)
		thief.sid = reply.SID
	}
	header, body := thief.signed("POST", "/kvm/action", `{"type":"key"}`)
	wantRefused(t, "thief", thief.send("POST", "/kvm/action", body, header), 401, "BOX_GRANT_PROOF")

	// A body that is not sealed is refused even with a right proof.
	a.n++
	plain := []byte(`{"type":"key"}`)
	sum := sha512.Sum512(plain)
	n := strconv.FormatUint(a.n, 10)
	mac := boxDirectMAC(a.mac[:], "req|POST|/kvm/action|"+n+"|"+hex.EncodeToString(sum[:]))
	wantRefused(t, "unsealed", a.send("POST", "/kvm/action", plain, map[string]string{
		boxGrantHeader: a.grant, "Authorization": boxRemoteScheme + a.sid + "." + n + "." + boxDirectText(mac),
	}), 400, "BOX_GRANT_UNSEALED")

	// A session of one client key does not take a grant made for another.
	other := b.app("owner", "user-1", "")
	other.open()
	header, body = a.signed("GET", "/kvm/status", "")
	header[boxGrantHeader] = other.grant
	wantRefused(t, "grant of another key", a.send("GET", "/kvm/status", body, header), 401, "BOX_GRANT_OPEN_AGAIN")

	// The grant is never taken from the URL.
	wantRefused(t, "grant in the URL", a.send("GET", "/kvm/status?grant="+a.grant, nil, nil), 401, "BOX_GRANT_MISSING")

	if got := b.got(); len(got) != 0 {
		t.Fatalf("something got through without proof: %v", got)
	}
}

func TestBoxGrantReplayIsRefused(t *testing.T) {
	b := newGrantBox(t)
	a := b.app("owner", "user-1", "")
	a.open()
	header, body := a.signed("POST", "/kvm/action", `{"type":"key","key":"enter"}`)
	if r := a.send("POST", "/kvm/action", body, header); r.status != 200 {
		t.Fatalf("first time: %d %s", r.status, r.body)
	}
	wantRefused(t, "second time", a.send("POST", "/kvm/action", body, header), 401, "BOX_GRANT_REPLAY")
	if got := b.got(); len(got) != 1 {
		t.Fatalf("the key was pressed %d times", len(got))
	}
}

func TestBoxGrantAfterCloseShareIsRefused(t *testing.T) {
	b := newGrantBox(t)
	b.coord.set(func() { b.coord.active["share-1"], b.coord.active["share-2"] = true, true })
	g := b.app("guest", "user-2", "share-1")
	other := b.app("guest", "user-3", "share-2")
	g.open()
	other.open()
	if r := g.do("GET", "/kvm/status", ""); r.status != 200 {
		t.Fatalf("before: %d %s", r.status, r.body)
	}

	b.rm.closeShare("share-1")

	header, body := g.signed("GET", "/kvm/status", "")
	wantRefused(t, "request after close", g.send("GET", "/kvm/status", body, header), 403, "KVM_ACCESS_ENDED")
	g.renew() // even a grant issued a moment later, before sign-in knew
	wantRefused(t, "open after close", g.open(), 403, "KVM_ACCESS_ENDED")
	if b.ended[len(b.ended)-1] != "share-1" {
		t.Fatalf("the share's live picture was not ended: %v", b.ended)
	}
	if r := other.do("GET", "/kvm/status", ""); r.status != 200 {
		t.Fatalf("another share was ended too: %d %s", r.status, r.body)
	}

	// The box finds out by itself when it was not told: the next time it asks.
	b.coord.set(func() { b.coord.active["share-2"] = false })
	b.pass(31 * time.Second)
	other.renew()
	header, body = other.signed("GET", "/kvm/status", "")
	wantRefused(t, "share no longer active", other.send("GET", "/kvm/status", body, header), 403, "KVM_ACCESS_ENDED")
	if b.ended[len(b.ended)-1] != "share-2" {
		t.Fatalf("the live picture of share-2 was not ended: %v", b.ended)
	}
	if got := b.got(); len(got) != 2 {
		t.Fatalf("reached: %v", got)
	}
}

func TestBoxLiveLeaveShareEndsOnlyThatShare(t *testing.T) {
	viewer := func(share string, remote bool) *boxViewer {
		pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
		if err != nil {
			t.Fatal(err)
		}
		v := &boxViewer{pc: pc, share: share, remote: remote}
		boxVideo.mu.Lock()
		boxVideo.viewers[v] = true
		boxVideo.mu.Unlock()
		t.Cleanup(func() { boxVideo.leave(v) })
		return v
	}
	here := func(v *boxViewer) bool {
		boxVideo.mu.Lock()
		defer boxVideo.mu.Unlock()
		return boxVideo.viewers[v]
	}
	a, b, ownerOutside, ownerDirect := viewer("share-1", true), viewer("share-2", true), viewer("", true), viewer("", false)
	boxVideo.leaveShare("share-1")
	if here(a) || !here(b) || !here(ownerOutside) || !here(ownerDirect) {
		t.Fatalf("closing share-1: a=%v b=%v owner=%v direct=%v", here(a), here(b), here(ownerOutside), here(ownerDirect))
	}
	boxVideo.leaveShare("") // the box was removed: everyone from outside
	if here(b) || here(ownerOutside) || !here(ownerDirect) {
		t.Fatalf("closing all: b=%v owner=%v direct=%v", here(b), here(ownerOutside), here(ownerDirect))
	}
}

func TestBoxOwnerSignInIsNotTakenFromTheTunnel(t *testing.T) {
	b := newGrantBox(t)
	bearer := map[string]string{"Authorization": "Bearer owner-token"}
	a := b.app("owner", "user-1", "")
	a.open()

	// On the tunnel's own listener, whatever the request says about itself.
	wantRefused(t, "tunnel listener", a.send("GET", "/kvm/status", nil, bearer), 401, "BOX_REMOTE_SIGN_IN_REFUSED")
	wantRefused(t, "tunnel listener, in the URL", a.send("GET", "/kvm/status?token=owner-token", nil, nil), 401, "BOX_GRANT_MISSING")
	wantRefused(t, "tunnel listener, with a grant", a.send("GET", "/kvm/status", nil, map[string]string{"Authorization": "Bearer owner-token", boxGrantHeader: a.grant}), 401, "BOX_REMOTE_SIGN_IN_REFUSED")
	wantRefused(t, "tunnel listener, relay mark", a.send("GET", "/kvm/status", nil, map[string]string{"Authorization": "Bearer owner-token", "X-Yaver-Via-Relay": "1"}), 401, "BOX_REMOTE_SIGN_IN_REFUSED")

	// On the main listener, when the request shows it came through the carrier.
	a.base = b.main.URL
	for _, mark := range []string{"X-Yaver-Gate", "Cf-Ray", "Cf-Connecting-Ip"} {
		wantRefused(t, "main listener "+mark, a.send("GET", "/kvm/status", nil, map[string]string{"Authorization": "Bearer owner-token", mark: "1"}), 401, "BOX_REMOTE_SIGN_IN_REFUSED")
	}
	wantRefused(t, "main listener, with a grant", a.send("GET", "/kvm/status", nil, map[string]string{"Authorization": "Bearer owner-token", boxGrantHeader: a.grant}), 401, "BOX_REMOTE_SIGN_IN_REFUSED")
	if got := b.got(); len(got) != 0 {
		t.Fatalf("the owner's sign-in was taken from the tunnel: %v", got)
	}

	// The same sign-in on the box's own network is unchanged.
	if r := a.send("GET", "/kvm/status", nil, bearer); r.status != 200 {
		t.Fatalf("the direct way changed: %d %s", r.status, r.body)
	}
	if got := b.got(); len(got) != 1 {
		t.Fatalf("reached: %v", got)
	}

	// Said twice: the sign-in check itself refuses, should the gate ever be
	// taken out of the chain.
	bare := httptest.NewServer(boxTunnelListener(b.s.auth(func(w http.ResponseWriter, r *http.Request) { t.Error("reached without the gate") })))
	defer bare.Close()
	a.base = bare.URL
	wantRefused(t, "without the gate", a.send("GET", "/kvm/status", nil, bearer), 401, "BOX_REMOTE_SIGN_IN_REFUSED")
}

func TestBoxLoopbackCallerGetsNothingExtra(t *testing.T) {
	b := newGrantBox(t)
	a := b.app("owner", "user-1", "")

	// Through the tunnel even the routes that ask for no sign-in are closed,
	// and a grant does not open them either.
	for _, target := range []string{"/health", "/auth/status", "/info", "/mcp"} {
		wantRefused(t, "tunnel "+target, a.send("GET", target, nil, nil), 401, "BOX_GRANT_MISSING")
	}
	wantRefused(t, "tunnel reload", a.send("POST", "/auth/reload-from-disk", nil, nil), 401, "BOX_GRANT_MISSING")
	a.open()
	wantRefused(t, "tunnel /health with a grant", a.do("GET", "/health", ""), 403, "BOX_GRANT_NOT_ALLOWED")
	wantRefused(t, "tunnel reload with a grant", a.do("POST", "/auth/reload-from-disk", ""), 403, "BOX_GRANT_NOT_ALLOWED")

	// On the main listener a caller from 127.0.0.1 (every test request is one)
	// is a stranger until it signs in.
	a.base = b.main.URL
	if r := a.send("GET", "/mcp", nil, nil); r.status != 401 {
		t.Fatalf("a route that trusted local callers answered %d on a box", r.status)
	}
	if r := a.send("POST", "/auth/reload-from-disk", nil, nil); r.status != 403 {
		t.Fatalf("reload-from-disk answered %d to a local caller without the box's sign-in", r.status)
	}
	if r := a.send("GET", "/kvm/status", nil, nil); r.status != 401 {
		t.Fatalf("a PC route answered %d to a local caller without sign-in", r.status)
	}
	req := httptest.NewRequest("GET", "/builds", nil)
	req.RemoteAddr = "127.0.0.1:50000"
	if isLocalLoopbackRequest(req) || isLoopbackRequest(req) {
		t.Fatalf("a box trusts a caller for being local")
	}
	if v := classifyRecoveryIngress(req, &Config{}); v.Transport == "loopback" {
		t.Fatalf("a box counts a local caller as a private way in for recovery")
	}
	if got := b.got(); len(got) != 0 {
		t.Fatalf("reached: %v", got)
	}

	// Not a box: nothing here changed.
	t.Setenv("YAVER_BOX", "")
	if !isLocalLoopbackRequest(req) || !isLoopbackRequest(req) || classifyRecoveryIngress(req, &Config{}).Transport != "loopback" {
		t.Fatalf("a machine that is not a box lost its local caller")
	}
}

func TestBoxGuestEndsWhenCoordinationServiceIsDown(t *testing.T) {
	b := newGrantBox(t)
	b.coord.set(func() { b.coord.active["share-1"] = true })
	g := b.app("guest", "user-2", "share-1")
	g.open() // first use: asked
	if n := b.coord.asks(); n != 1 {
		t.Fatalf("asked %d times on first use, want 1", n)
	}
	ok := func(what string) {
		t.Helper()
		g.renew()
		if r := g.do("GET", "/kvm/status", ""); r.status != 200 {
			t.Fatalf("%s: %d %q %s", what, r.status, r.code, r.body)
		}
	}
	b.pass(29 * time.Second)
	ok("29 s")
	if n := b.coord.asks(); n != 1 {
		t.Fatalf("asked again within 30 s (%d)", n)
	}
	b.pass(2 * time.Second) // 31 s
	ok("31 s")
	if n := b.coord.asks(); n != 2 {
		t.Fatalf("not asked again after 30 s (%d)", n)
	}

	// The service goes away 31 s in; the last yes is from then.
	b.coord.set(func() { b.coord.down = true })
	b.pass(31 * time.Second)
	ok("service down, last yes 31 s old")
	b.pass(28 * time.Second)
	ok("service down, last yes 59 s old")
	b.pass(2 * time.Second) // 61 s since the last yes
	g.renew()
	header, body := g.signed("GET", "/kvm/status", "")
	wantRefused(t, "service down for 61 s", g.send("GET", "/kvm/status", body, header), 403, "KVM_ACCESS_ENDED")
	if len(b.ended) == 0 || b.ended[len(b.ended)-1] != "share-1" {
		t.Fatalf("the guest's live picture was not ended: %v", b.ended)
	}
	if got := b.got(); len(got) != 4 {
		t.Fatalf("reached %d, want 4: %v", len(got), got)
	}

	// The owner is not a guest: the service being down does not end the owner.
	owner := b.app("owner", "user-1", "")
	owner.open()
	if r := owner.do("GET", "/kvm/status", ""); r.status != 200 {
		t.Fatalf("owner while the service is down: %d %s", r.status, r.body)
	}

	// When the service is back, the guest is let in again.
	b.coord.set(func() { b.coord.down = false })
	b.pass(6 * time.Second)
	ok("service back")
}

func TestBoxRemoteOffWithoutSignInKey(t *testing.T) {
	b := newGrantBox(t)
	a := b.app("owner", "user-1", "")
	b.rm.keys, b.rm.offReason = boxSignInKeys(nil)
	if b.rm.offReason != "no_sign_in_key" {
		t.Fatalf("reason %q", b.rm.offReason)
	}
	wantRefused(t, "no key configured", a.open(), 503, "BOX_REMOTE_OFF")
	if v := b.s.boxRemoteView(); v.Grants != "off" || v.GrantsReason != "no_sign_in_key" || v.Text == "" {
		t.Fatalf("the status does not say it is off: %+v", v)
	}
	if _, reason := boxSignInKeys([]string{"a", "b", "c"}); reason == "" {
		t.Fatalf("bad keys were accepted")
	}
	three := []string{}
	for i := 0; i < 3; i++ {
		pub, _, _ := ed25519.GenerateKey(rand.Reader)
		three = append(three, base64.RawURLEncoding.EncodeToString(pub))
	}
	if _, reason := boxSignInKeys(three); reason != "too_many_sign_in_keys" {
		t.Fatalf("three keys: %q", reason)
	}
	if keys, reason := boxSignInKeys(three[:2]); reason != "" || len(keys) != 2 {
		t.Fatalf("two keys: %q", reason)
	}
}

func TestBoxCoordRefusesPlainHTTP(t *testing.T) {
	id := func() string { return "box-1" }
	for _, bad := range []string{"http://coordination.example", "ftp://127.0.0.1", "not a url", ""} {
		if _, err := newBoxCoord(bad, id); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
	for _, good := range []string{"https://coordination.example", "http://127.0.0.1:8787", "http://localhost:8787/"} {
		if _, err := newBoxCoord(good, id); err != nil {
			t.Errorf("%q was refused: %v", good, err)
		}
	}
}
