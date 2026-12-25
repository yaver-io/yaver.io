package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/curve25519"
	"golang.org/x/crypto/nacl/secretbox"
)

// directPhone does what the Yaver app does, so the box is tested from outside.
type directPhone struct {
	t      *testing.T
	h      http.HandlerFunc // every route behind the box's sign-in check
	open   http.HandlerFunc
	id     string
	secret []byte
	sid    string
	macKey [32]byte
	seal   [32]byte
	n      uint64
}

type directBox struct {
	s       *HTTPServer
	d       *boxDirect
	keys    *DeviceKeys
	now     time.Time
	owned   bool
	reached []string // "METHOD path body" of what got through
}

func newDirectBox(t *testing.T) *directBox {
	t.Helper()
	t.Setenv("YAVER_BOX", "1")
	b := &directBox{now: time.Unix(1_800_000_000, 0), owned: true, keys: &DeviceKeys{}}
	rand.Read(b.keys.PrivateKey[:])
	pub, _ := curve25519.X25519(b.keys.PrivateKey[:], curve25519.Basepoint)
	copy(b.keys.PublicKey[:], pub)
	b.d = &boxDirect{
		file:  filepath.Join(t.TempDir(), "box-direct.json"),
		now:   func() time.Time { return b.now },
		keys:  func() (*DeviceKeys, error) { return b.keys, nil },
		owned: func() bool { return b.owned },
	}
	b.s = &HTTPServer{token: "owner-token", ownerUserID: "user-1", deviceID: "box-1", boxDirectState: b.d}
	return b
}

func (b *directBox) phone(t *testing.T, id string) *directPhone {
	p := &directPhone{t: t, id: id, secret: make([]byte, 32), open: b.s.handleBoxDirectOpen}
	rand.Read(p.secret)
	p.h = b.s.auth(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/box/direct/phones":
			b.s.handleBoxDirectPhones(w, r)
		case "/box/direct/ping", "/box/direct/close":
			b.s.handleBoxDirectSession(w, r)
		default:
			body, _ := io.ReadAll(r.Body)
			b.reached = append(b.reached, r.Method+" "+r.URL.Path+" "+string(body))
			w.WriteHeader(http.StatusNoContent)
		}
	})
	return p
}

func (p *directPhone) publicKey() string {
	pub, _ := curve25519.X25519(p.secret, curve25519.Basepoint)
	return base64.StdEncoding.EncodeToString(pub)
}

// enrol is the step that needs the owner's sign-in.
func (p *directPhone) enrol(bearer string) int {
	body, _ := json.Marshal(map[string]string{"id": p.id, "name": "My phone", "publicKey": p.publicKey()})
	r := httptest.NewRequest(http.MethodPost, "/box/direct/phones", bytes.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+bearer)
	w := httptest.NewRecorder()
	p.h(w, r)
	return w.Code
}

// connect opens a session with the box whose public key and id the phone kept.
func (p *directPhone) connect(boxKey [32]byte, deviceID string) (code int, proofOK bool) {
	body, _ := json.Marshal(map[string]string{"phone": p.id, "nonce": "phone-nonce-0123456789"})
	w := httptest.NewRecorder()
	p.open(w, httptest.NewRequest(http.MethodPost, "/box/direct/open", bytes.NewReader(body)))
	var reply struct{ Sid, Nonce, Proof string }
	_ = json.Unmarshal(w.Body.Bytes(), &reply)
	if w.Code != http.StatusOK {
		return w.Code, false
	}
	shared, _ := curve25519.X25519(p.secret, boxKey[:])
	p.sid, p.n = reply.Sid, 0
	p.macKey, p.seal = boxDirectKeys(shared, deviceID, p.id, "phone-nonce-0123456789", reply.Nonce)
	return w.Code, reply.Proof == boxDirectText(boxDirectMAC(p.macKey[:], "box|"+p.sid))
}

func (p *directPhone) sealed(text string) string {
	var nonce [24]byte
	rand.Read(nonce[:])
	return base64.StdEncoding.EncodeToString(secretbox.Seal(nonce[:], []byte(text), &nonce, &p.seal))
}

func (p *directPhone) proof(method, target string, n uint64, body string) string {
	sum := sha512.Sum512([]byte(body))
	return fmt.Sprintf("%s.%d.%s", p.sid, n, boxDirectText(boxDirectMAC(p.macKey[:], fmt.Sprintf("req|%s|%s|%d|%s", method, target, n, hex.EncodeToString(sum[:])))))
}

func (p *directPhone) send(method, target, body, proof string, seal bool) (int, string) {
	r := httptest.NewRequest(method, target, strings.NewReader(body))
	r.Header.Set("Authorization", boxDirectScheme+proof)
	if seal {
		r.Header.Set("X-Yaver-Box-Sealed", "1")
	}
	w := httptest.NewRecorder()
	p.h(w, r)
	var reply struct{ Code string }
	_ = json.Unmarshal(w.Body.Bytes(), &reply)
	return w.Code, reply.Code
}

// ask signs a request the way the app does. Text is sealed first.
func (p *directPhone) ask(method, target, text string) (int, string) {
	body := ""
	if text != "" {
		body = p.sealed(text)
	}
	p.n++
	return p.send(method, target, body, p.proof(method, target, p.n, body), body != "")
}

func (p *directPhone) frame(method, target string) int {
	w := httptest.NewRecorder()
	p.h(w, httptest.NewRequest(method, target+"?"+boxDirectParam+"="+p.sid+".frame."+boxDirectFramePass(p.macKey[:], p.sid)+"&t=1", nil))
	return w.Code
}

func readyDirectPhone(t *testing.T) (*directBox, *directPhone) {
	t.Helper()
	b := newDirectBox(t)
	p := b.phone(t, "phone-0001")
	if code := p.enrol("owner-token"); code != http.StatusOK {
		t.Fatalf("enrol = %d", code)
	}
	if code, ok := p.connect(b.keys.PublicKey, "box-1"); code != http.StatusOK || !ok {
		t.Fatalf("connect = %d, box proved itself: %v", code, ok)
	}
	return b, p
}

func TestBoxDirectPhoneUsesItsBoxWithoutInternet(t *testing.T) {
	b, p := readyDirectPhone(t)
	// No server is configured in this test: nothing below can ask the internet.
	if code, _ := p.ask(http.MethodGet, "/kvm/status", ""); code != http.StatusNoContent {
		t.Fatalf("status = %d", code)
	}
	if code, _ := p.ask(http.MethodPost, "/kvm/action", `{"type":"text","text":"secret"}`); code != http.StatusNoContent {
		t.Fatalf("action = %d", code)
	}
	if code, _ := p.ask(http.MethodGet, "/box/network", ""); code != http.StatusNoContent {
		t.Fatalf("network = %d", code)
	}
	if code := p.frame(http.MethodGet, "/capture/frame.jpg"); code != http.StatusNoContent {
		t.Fatalf("picture = %d", code)
	}
	want := []string{"GET /kvm/status ", `POST /kvm/action {"type":"text","text":"secret"}`, "GET /box/network ", "GET /capture/frame.jpg "}
	if strings.Join(b.reached, "\n") != strings.Join(want, "\n") {
		t.Fatalf("reached %q", b.reached)
	}
	// The file on the box holds the phone's public key and no secret.
	raw, _ := os.ReadFile(b.d.file)
	if !strings.Contains(string(raw), p.publicKey()) || strings.Contains(string(raw), base64.StdEncoding.EncodeToString(p.secret)) {
		t.Fatalf("saved %s", raw)
	}
	if code, _ := p.ask(http.MethodPost, "/box/direct/close", ""); code != http.StatusOK {
		t.Fatalf("close = %d", code)
	}
	if code, why := p.ask(http.MethodGet, "/kvm/status", ""); code != http.StatusUnauthorized || why != "BOX_DIRECT_SESSION" {
		t.Fatalf("after close = %d %s", code, why)
	}
}

func TestBoxDirectRefusesAnotherBoxAndAnotherPhone(t *testing.T) {
	b, p := readyDirectPhone(t)
	other := newDirectBox(t)

	// Keys made for another box do not fit: neither its key nor its id.
	for name, c := range map[string]struct {
		key [32]byte
		id  string
	}{"other key": {other.keys.PublicKey, "box-1"}, "other id": {b.keys.PublicKey, "box-2"}} {
		if _, ok := p.connect(c.key, c.id); ok {
			t.Errorf("%s: the phone took the wrong box for its own", name)
		}
		if code, why := p.ask(http.MethodGet, "/kvm/status", ""); code != http.StatusUnauthorized || why != "BOX_DIRECT_REFUSED" {
			t.Errorf("%s: %d %s", name, code, why)
		}
	}
	// The other box never heard of this phone.
	if code, _ := other.phone(t, p.id).connect(other.keys.PublicKey, "box-1"); code != http.StatusForbidden {
		t.Errorf("unknown phone = %d", code)
	}
	// A phone with the same name but another key gets a session it cannot use.
	thief := b.phone(t, p.id)
	if code, _ := thief.connect(b.keys.PublicKey, "box-1"); code != http.StatusOK {
		t.Fatalf("open = %d", code)
	}
	if code, _ := thief.ask(http.MethodGet, "/kvm/status", ""); code != http.StatusUnauthorized {
		t.Errorf("thief = %d", code)
	}
	if len(b.reached) != 0 {
		t.Errorf("reached %q", b.reached)
	}
}

func TestBoxDirectEndsWhenThePhoneOrTheOwnerGoes(t *testing.T) {
	b, p := readyDirectPhone(t)
	second := b.phone(t, "phone-0002")
	second.enrol("owner-token")
	second.connect(b.keys.PublicKey, "box-1")

	// One phone removes the other, also without the internet.
	if code, _ := second.ask(http.MethodDelete, "/box/direct/phones?id="+p.id, ""); code != http.StatusOK {
		t.Fatalf("remove = %d", code)
	}
	if code, why := p.ask(http.MethodGet, "/kvm/status", ""); code != http.StatusUnauthorized || why != "BOX_DIRECT_SESSION" {
		t.Errorf("removed phone, open session = %d %s", code, why)
	}
	if code, _ := p.connect(b.keys.PublicKey, "box-1"); code != http.StatusForbidden {
		t.Errorf("removed phone, new session = %d", code)
	}
	if code, _ := second.ask(http.MethodGet, "/kvm/status", ""); code != http.StatusNoContent {
		t.Errorf("the other phone = %d", code)
	}

	// Another owner: the phones of the first one count as none.
	b.s.ownerUserID = "user-2"
	if code, _ := second.connect(b.keys.PublicKey, "box-1"); code != http.StatusForbidden {
		t.Errorf("after a new owner = %d", code)
	}
	b.s.ownerUserID = "user-1"
	// A box that started without the internet still knows its owner's phones.
	b.s.ownerUserID = "offline"
	if code, ok := second.connect(b.keys.PublicKey, "box-1"); code != http.StatusOK || !ok {
		t.Errorf("box started offline = %d", code)
	}
	// Signed out or reset: no owner, no phones.
	b.owned = false
	if code, _ := second.connect(b.keys.PublicKey, "box-1"); code != http.StatusForbidden {
		t.Errorf("box without an owner = %d", code)
	}
	b.owned = true

	// Sessions end by themselves.
	second.connect(b.keys.PublicKey, "box-1")
	b.now = b.now.Add(boxDirectIdle + time.Second)
	if code, why := second.ask(http.MethodGet, "/kvm/status", ""); code != http.StatusUnauthorized || why != "BOX_DIRECT_SESSION" {
		t.Errorf("idle session = %d %s", code, why)
	}
	if code := second.frame(http.MethodGet, "/capture/frame.jpg"); code != http.StatusUnauthorized {
		t.Errorf("picture after the session = %d", code)
	}
}

func TestBoxDirectReachesOnlyTheBoxRoutes(t *testing.T) {
	b, p := readyDirectPhone(t)
	for _, no := range []string{
		"GET /tasks", "POST /tasks", "POST /exec", "GET /info", "GET /files/read", "POST /vault/get", "GET /capture/stream",
		"POST /mcp", "GET /terminal", "POST /kvm/firmware", "POST /box/direct/phones", "POST /auth/factory-reset",
	} {
		method, path, _ := strings.Cut(no, " ")
		if code, why := p.ask(method, path, ""); code != http.StatusForbidden || why != "BOX_DIRECT_NOT_ALLOWED" {
			t.Errorf("%s = %d %s", no, code, why)
		}
	}
	// The picture pass opens pictures and nothing else.
	for _, no := range []string{"GET /kvm/status", "POST /capture/frame.jpg", "GET /box/network", "GET /tasks"} {
		method, path, _ := strings.Cut(no, " ")
		if code := p.frame(method, path); code != http.StatusUnauthorized && code != http.StatusForbidden {
			t.Errorf("picture pass on %s = %d", no, code)
		}
	}
	// Adding a phone needs the owner's sign-in: no ticket, no direct session, no wrong token.
	if code := b.phone(t, "phone-0009").enrol("ybt_guest"); code == http.StatusOK {
		t.Errorf("a guest added a phone")
	}
	if len(b.reached) != 0 {
		t.Errorf("reached %q", b.reached)
	}
	// Not a box: this way does not exist at all.
	t.Setenv("YAVER_BOX", "")
	if code, why := p.ask(http.MethodGet, "/kvm/status", ""); code != http.StatusForbidden || why != "BOX_DIRECT_NOT_ALLOWED" {
		t.Errorf("ordinary computer = %d %s", code, why)
	}
}

func TestBoxDirectRefusesCopiedAndChangedRequests(t *testing.T) {
	b, p := readyDirectPhone(t)
	body := p.sealed(`{"type":"key","key":"Enter"}`)
	proof := p.proof(http.MethodPost, "/kvm/action", 5, body)
	if code, _ := p.send(http.MethodPost, "/kvm/action", body, proof, true); code != http.StatusNoContent {
		t.Fatalf("first = %d", code)
	}
	// The same request again, as somebody listening on the Wi-Fi would send it.
	if code, why := p.send(http.MethodPost, "/kvm/action", body, proof, true); code != http.StatusUnauthorized || why != "BOX_DIRECT_REPLAY" {
		t.Errorf("copy = %d %s", code, why)
	}
	// An earlier number that was never used still works once; far older ones do not.
	if code, _ := p.send(http.MethodGet, "/kvm/status", "", p.proof(http.MethodGet, "/kvm/status", 3, ""), false); code != http.StatusNoContent {
		t.Errorf("late request = %d", code)
	}
	p.send(http.MethodGet, "/kvm/status", "", p.proof(http.MethodGet, "/kvm/status", 500, ""), false)
	if code, why := p.send(http.MethodGet, "/kvm/status", "", p.proof(http.MethodGet, "/kvm/status", 4, ""), false); code != http.StatusUnauthorized || why != "BOX_DIRECT_REPLAY" {
		t.Errorf("very old number = %d %s", code, why)
	}
	// Proof for one request does not fit another route, method or body.
	good := p.proof(http.MethodGet, "/kvm/status", 600, "")
	for name, try := range map[string]func() (int, string){
		"other route":  func() (int, string) { return p.send(http.MethodGet, "/kvm/power", "", good, false) },
		"other method": func() (int, string) { return p.send(http.MethodPost, "/kvm/status", "", good, false) },
		"other query":  func() (int, string) { return p.send(http.MethodGet, "/kvm/status?x=1", "", good, false) },
		"other body":   func() (int, string) { return p.send(http.MethodGet, "/kvm/status", body, good, true) },
		"no proof":     func() (int, string) { return p.send(http.MethodGet, "/kvm/status", "", p.sid+".601.", false) },
		"short proof":  func() (int, string) { return p.send(http.MethodGet, "/kvm/status", "", good[:len(good)-4], false) },
	} {
		if code, why := try(); code != http.StatusUnauthorized || why != "BOX_DIRECT_REFUSED" {
			t.Errorf("%s = %d %s", name, code, why)
		}
	}
	// A refused request does not use up its number.
	if code, _ := p.send(http.MethodGet, "/kvm/status", "", good, false); code != http.StatusNoContent {
		t.Errorf("after refusals = %d", code)
	}
	// Text must be sealed, and sealed for this session.
	plain := `{"type":"text","text":"password"}`
	if code, why := p.send(http.MethodPost, "/kvm/action", plain, p.proof(http.MethodPost, "/kvm/action", 700, plain), false); code != http.StatusBadRequest || why != "BOX_DIRECT_UNSEALED" {
		t.Errorf("unsealed text = %d %s", code, why)
	}
	p.seal[0] ^= 1
	wrong := p.sealed(plain)
	if code, _ := p.send(http.MethodPost, "/kvm/action", wrong, p.proof(http.MethodPost, "/kvm/action", 701, wrong), true); code != http.StatusUnauthorized {
		t.Errorf("sealed with another key = %d", code)
	}
	if n := len(b.reached); n != 4 {
		t.Errorf("%d requests got through: %q", n, b.reached)
	}
}

func TestBoxDirectComparesSecretsInConstantTime(t *testing.T) {
	want := boxDirectMAC([]byte("key"), "text")
	almost := append([]byte{}, want...)
	almost[31] ^= 1
	for name, got := range map[string][]byte{"last byte": almost, "shorter": want[:31], "longer": append(append([]byte{}, want...), 0), "empty": {}} {
		if boxDirectSame(got, want) {
			t.Errorf("%s was accepted", name)
		}
	}
	if !boxDirectSame(append([]byte{}, want...), want) || boxDirectSame(nil, nil) {
		t.Errorf("equal secrets must match, and nothing never matches")
	}
	// Proofs and passes are compared in one place only, and that place uses crypto/subtle.
	src, err := os.ReadFile("box_direct.go")
	if err != nil {
		t.Fatal(err)
	}
	code := string(src)
	for _, bad := range []string{"got == want", "bytes.Equal(", "parts[2] ==", "hmac.Equal("} {
		if strings.Contains(code, bad) {
			t.Errorf("box_direct.go compares a secret with %q", bad)
		}
	}
	if strings.Count(code, "boxDirectSame(") != 3 || !strings.Contains(code, "subtle.ConstantTimeCompare(got, want)") {
		t.Errorf("box_direct.go must compare the request proof and the picture pass with boxDirectSame")
	}
}

// The same numbers are in mobile/src/lib/boxDirect.test.ts: phone and box must agree.
func TestBoxDirectKeysMatchThePhone(t *testing.T) {
	boxSecret, phoneSecret := bytes.Repeat([]byte{1}, 32), bytes.Repeat([]byte{2}, 32)
	phonePublic, _ := curve25519.X25519(phoneSecret, curve25519.Basepoint)
	if got := base64.StdEncoding.EncodeToString(phonePublic); got != "zo060cy2M+x7cMF4FKXHbs0CloUFDTRHRboFhw5YfVk=" {
		t.Fatalf("phone public key %s", got)
	}
	shared, _ := curve25519.X25519(boxSecret, phonePublic)
	mac, seal := boxDirectKeys(shared, "box-1", "phone-0001", "AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBB")
	sum := sha512.Sum512([]byte("sealed-body"))
	for name, pair := range map[string][2]string{
		"proof": {boxDirectText(boxDirectMAC(mac[:], "box|SSSSSSSSSSSSSSSS")), "Z-B1fOuEnI85b6w_Wjmx0m9IqR1cVPC3fJr2hhsXeYQ"},
		"req":   {boxDirectText(boxDirectMAC(mac[:], "req|POST|/kvm/action|7|"+hex.EncodeToString(sum[:]))), "PQIfkH3lpijCMS6T4D78sXdacsEa27W-tYMmtTMzHUM"},
		"frame": {boxDirectFramePass(mac[:], "SSSSSSSSSSSSSSSS"), "1XL1fXuUFOu-8J1fTdIELH2u"},
		"seal":  {boxDirectText(seal[:]), "Iknvimfl4QmsdeSW_ot29cFsLk43L7igEoURcHG2fFw"},
	} {
		if pair[0] != pair[1] {
			t.Errorf("%s = %s, the phone makes %s", name, pair[0], pair[1])
		}
	}
}

// ownerAsk is the owner's signed-in app asking about the phones.
func (b *directBox) ownerAsk(method, target string) (int, map[string]any) {
	r := httptest.NewRequest(method, target, nil)
	r.Header.Set("Authorization", "Bearer owner-token")
	w := httptest.NewRecorder()
	b.s.auth(b.s.handleBoxDirectPhones)(w, r)
	var reply map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &reply)
	return w.Code, reply
}

func TestBoxPhonesAreListedAndTheLastOneIsNotRemovedByAccident(t *testing.T) {
	b, p := readyDirectPhone(t)

	code, list := b.ownerAsk(http.MethodGet, "/box/direct/phones")
	phones, _ := list["phones"].([]any)
	if code != http.StatusOK || len(phones) != 1 {
		t.Fatalf("list = %d %v", code, list)
	}
	first, _ := phones[0].(map[string]any)
	if first["id"] != p.id || first["name"] != "My phone" || first["publicKey"] != nil {
		t.Errorf("listed phone: %v", first)
	}

	// Somebody who is not the owner sees and removes nothing.
	for _, bearer := range []string{"", "Bearer ybt_guest"} {
		for _, method := range []string{http.MethodGet, http.MethodDelete} {
			r := httptest.NewRequest(method, "/box/direct/phones?id="+p.id+"&last=true", nil)
			if bearer != "" {
				r.Header.Set("Authorization", bearer)
			}
			w := httptest.NewRecorder()
			b.s.auth(b.s.handleBoxDirectPhones)(w, r)
			if w.Code == http.StatusOK {
				t.Errorf("%s with %q = 200", method, bearer)
			}
		}
	}

	// A phone the box does not know: nothing happened, and the answer says so.
	if code, reply := b.ownerAsk(http.MethodDelete, "/box/direct/phones?id=phone-9999"); code != http.StatusNotFound || reply["code"] != "BOX_PHONE_UNKNOWN" {
		t.Errorf("unknown phone = %d %v", code, reply)
	}

	// The last phone stays unless the request says it knows it is the last.
	for _, target := range []string{"/box/direct/phones?id=" + p.id, "/box/direct/phones?id=" + p.id + "&last=false", "/box/direct/phones?id=" + p.id + "&sure=true&confirm=true"} {
		code, reply := b.ownerAsk(http.MethodDelete, target)
		said, _ := reply["error"].(string)
		if code != http.StatusConflict || reply["code"] != "BOX_LAST_PHONE" || !strings.Contains(said, "only while it has internet") {
			t.Fatalf("DELETE %s = %d %v", target, code, reply)
		}
	}
	// The phone itself, beside the box without internet, is told the same.
	if code, why := p.ask(http.MethodDelete, "/box/direct/phones?id="+p.id, ""); code != http.StatusConflict || why != "BOX_LAST_PHONE" {
		t.Errorf("the phone removing itself = %d %s", code, why)
	}
	if code, _ := p.ask(http.MethodGet, "/kvm/status", ""); code != http.StatusNoContent {
		t.Fatalf("the last phone was cut off by a refused removal: %d", code)
	}

	// With two phones, removing one needs nothing extra and says what happens.
	second := b.phone(t, "phone-0002")
	second.enrol("owner-token")
	code, reply := b.ownerAsk(http.MethodDelete, "/box/direct/phones?id=phone-0002")
	removed, _ := reply["removed"].(map[string]any)
	if code != http.StatusOK || removed["id"] != "phone-0002" || removed["what"] != boxRemovedPhoneText {
		t.Fatalf("remove one of two = %d %v", code, reply)
	}

	// With the acknowledgement the last one goes, and the answer says what that means.
	code, reply = b.ownerAsk(http.MethodDelete, "/box/direct/phones?id="+p.id+"&last=true")
	removed, _ = reply["removed"].(map[string]any)
	left, _ := reply["phones"].([]any)
	if code != http.StatusOK || removed["what"] != boxLastPhoneGoneText || len(left) != 0 {
		t.Fatalf("remove the last = %d %v", code, reply)
	}
	if code, why := p.ask(http.MethodGet, "/kvm/status", ""); code != http.StatusUnauthorized || why != "BOX_DIRECT_SESSION" {
		t.Errorf("the removed phone still reaches the box: %d %s", code, why)
	}
	for _, text := range []string{boxRemovedPhoneText, boxLastPhoneText, boxLastPhoneGoneText} {
		if regexp.MustCompile(`(?i)\b(kvm|lease|token|agent|runner|session)s?\b`).MatchString(text) {
			t.Errorf("text shown to the owner: %q", text)
		}
	}
}
