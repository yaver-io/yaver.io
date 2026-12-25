package main

import (
	"bytes"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yaver-io/signin/internal/store"
)

// ── a real local HTTP server standing in for the sign-in backend ────

type fakeUpstream struct {
	srv   *httptest.Server
	mu    sync.Mutex
	users map[string]string // bearer -> user id
	calls int
	delay time.Duration
	force int // when set, answer this status
}

func newFakeUpstream(t *testing.T) *fakeUpstream {
	u := &fakeUpstream{users: map[string]string{}}
	u.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u.mu.Lock()
		u.calls++
		delay, force := u.delay, u.force
		user := u.users[strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")]
		u.mu.Unlock()
		time.Sleep(delay)
		if r.Method != http.MethodGet || r.URL.Path != "/auth/validate" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case force != 0:
			w.WriteHeader(force)
			_, _ = w.Write([]byte(`{"error":"forced"}`))
		case user == "":
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"Unauthorized"}`))
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{"user": map[string]any{"userId": user, "email": "someone@example.invalid"}})
		}
	}))
	t.Cleanup(u.srv.Close)
	return u
}

func (u *fakeUpstream) add(token, user string) {
	u.mu.Lock()
	u.users[token] = user
	u.mu.Unlock()
}

func (u *fakeUpstream) callCount() int {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.calls
}

// ── a real local HTTP server implementing the Cloudflare paths ──────

const (
	fakeCFToken   = "test-provisioning-token"
	fakeCFAccount = "acct-test"
	fakeCFZone    = "zone-test"
	fakeCFKV      = "kv-test"
)

type fakeTunnel struct {
	Name, Secret, IngressHost, IngressService, IngressPath string
	Cleaned                                                int
	Deleted                                                bool
}

type fakeCF struct {
	srv     *httptest.Server
	mu      sync.Mutex
	seq     int
	tunnels map[string]*fakeTunnel
	dns     map[string]map[string]any
	kv      map[string]string
	kvTTL   map[string]string
	failing map[string]int // "METHOD kind" -> how many more times to fail
	log     []string
}

func newFakeCF(t *testing.T) *fakeCF {
	f := &fakeCF{tunnels: map[string]*fakeTunnel{}, dns: map[string]map[string]any{}, kv: map[string]string{}, kvTTL: map[string]string{}, failing: map[string]int{}}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.srv.Close)
	return f
}

// failNext makes the next n calls of one kind fail with a 500.
// Kinds: tunnel, token, configurations, connections, dns, kv.
func (f *fakeCF) failNext(method, kind string, n int) {
	f.mu.Lock()
	f.failing[method+" "+kind] = n
	f.mu.Unlock()
}

func (f *fakeCF) ok(w http.ResponseWriter, result any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "errors": []any{}, "result": result})
}

func (f *fakeCF) bad(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"success": false, "errors": []any{map[string]any{"code": 1000 + status, "message": msg}}, "result": nil})
}

func (f *fakeCF) token(id string) string {
	raw, _ := json.Marshal(map[string]string{"a": fakeCFAccount, "t": id, "s": f.tunnels[id].Secret})
	return base64.StdEncoding.EncodeToString(raw)
}

func (f *fakeCF) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Header.Get("Authorization") != "Bearer "+fakeCFToken {
		f.bad(w, http.StatusForbidden, "bad token")
		return
	}
	body, _ := io.ReadAll(r.Body)
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	kind := ""
	switch {
	case len(parts) >= 3 && parts[0] == "accounts" && parts[1] == fakeCFAccount && parts[2] == "cfd_tunnel":
		kind = "tunnel"
		if len(parts) == 5 {
			kind = parts[4]
		}
	case len(parts) >= 3 && parts[0] == "zones" && parts[1] == fakeCFZone && parts[2] == "dns_records":
		kind = "dns"
	case len(parts) == 8 && parts[0] == "accounts" && parts[1] == fakeCFAccount && strings.Join(parts[2:5], "/") == "storage/kv/namespaces" && parts[5] == fakeCFKV && parts[6] == "values":
		kind = "kv"
	default:
		f.bad(w, http.StatusNotFound, "no such route")
		return
	}
	f.log = append(f.log, r.Method+" "+kind)
	if n := f.failing[r.Method+" "+kind]; n > 0 {
		f.failing[r.Method+" "+kind] = n - 1
		f.bad(w, http.StatusInternalServerError, "injected failure")
		return
	}
	var in map[string]any
	_ = json.Unmarshal(body, &in)
	str := func(k string) string { s, _ := in[k].(string); return s }

	switch kind {
	case "tunnel":
		if len(parts) == 3 && r.Method == http.MethodPost {
			secret, err := base64.StdEncoding.DecodeString(str("tunnel_secret"))
			if str("name") == "" || str("config_src") != "cloudflare" || err != nil || len(secret) != 32 {
				f.bad(w, http.StatusBadRequest, "bad tunnel request")
				return
			}
			f.seq++
			id := "tunnel-" + strconv.Itoa(f.seq)
			f.tunnels[id] = &fakeTunnel{Name: str("name"), Secret: str("tunnel_secret")}
			f.ok(w, map[string]any{"id": id, "name": str("name")})
			return
		}
		tun := f.liveTunnel(parts)
		if tun == nil {
			f.bad(w, http.StatusNotFound, "no tunnel")
			return
		}
		switch r.Method {
		case http.MethodPatch:
			if secret, err := base64.StdEncoding.DecodeString(str("tunnel_secret")); err != nil || len(secret) != 32 {
				f.bad(w, http.StatusBadRequest, "bad secret")
				return
			}
			tun.Secret = str("tunnel_secret")
			f.ok(w, map[string]any{"id": parts[3]})
		case http.MethodDelete:
			tun.Deleted = true
			f.ok(w, map[string]any{"id": parts[3]})
		default:
			f.bad(w, http.StatusMethodNotAllowed, "method")
		}
	case "token":
		if tun := f.liveTunnel(parts); tun == nil || r.Method != http.MethodGet {
			f.bad(w, http.StatusNotFound, "no tunnel")
		} else {
			f.ok(w, f.token(parts[3]))
		}
	case "configurations":
		tun := f.liveTunnel(parts)
		if tun == nil || r.Method != http.MethodPut {
			f.bad(w, http.StatusNotFound, "no tunnel")
			return
		}
		cfg, _ := in["config"].(map[string]any)
		rules, _ := cfg["ingress"].([]any)
		if len(rules) != 2 {
			f.bad(w, http.StatusBadRequest, "ingress needs one rule and a catch-all")
			return
		}
		first, _ := rules[0].(map[string]any)
		tun.IngressHost, _ = first["hostname"].(string)
		tun.IngressService, _ = first["service"].(string)
		tun.IngressPath, _ = first["path"].(string)
		f.ok(w, map[string]any{})
	case "connections":
		tun := f.liveTunnel(parts)
		if tun == nil || r.Method != http.MethodDelete {
			f.bad(w, http.StatusNotFound, "no tunnel")
			return
		}
		tun.Cleaned++
		f.ok(w, map[string]any{})
	case "dns":
		switch {
		case len(parts) == 3 && r.Method == http.MethodPost:
			if str("type") != "CNAME" || str("name") == "" || !strings.HasSuffix(str("content"), ".cfargotunnel.com") || in["proxied"] != true {
				f.bad(w, http.StatusBadRequest, "bad record")
				return
			}
			f.seq++
			id := "rec-" + strconv.Itoa(f.seq)
			f.dns[id] = in
			f.ok(w, map[string]any{"id": id})
		case len(parts) == 4 && r.Method == http.MethodDelete:
			if _, ok := f.dns[parts[3]]; !ok {
				f.bad(w, http.StatusNotFound, "no record")
				return
			}
			delete(f.dns, parts[3])
			f.ok(w, map[string]any{"id": parts[3]})
		default:
			f.bad(w, http.StatusMethodNotAllowed, "method")
		}
	case "kv":
		key := parts[7]
		switch r.Method {
		case http.MethodPut:
			f.kv[key] = string(body)
			f.kvTTL[key] = r.URL.Query().Get("expiration_ttl")
			f.ok(w, nil)
		case http.MethodDelete:
			delete(f.kv, key)
			f.ok(w, nil)
		default:
			f.bad(w, http.StatusMethodNotAllowed, "method")
		}
	}
}

func (f *fakeCF) liveTunnel(parts []string) *fakeTunnel {
	if len(parts) < 4 {
		return nil
	}
	tun := f.tunnels[parts[3]]
	if tun == nil || tun.Deleted {
		return nil
	}
	return tun
}

func (f *fakeCF) closed(kind, id string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, ok := f.kv[ClosedKey(kind, id)]
	return ok
}

func (f *fakeCF) tunnel(id string) fakeTunnel {
	f.mu.Lock()
	defer f.mu.Unlock()
	if t := f.tunnels[id]; t != nil {
		return *t
	}
	return fakeTunnel{}
}

func (f *fakeCF) counts() (liveTunnels, names int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, t := range f.tunnels {
		if !t.Deleted {
			liveTunnels++
		}
	}
	return liveTunnels, len(f.dns)
}

// ── the service under test, on a real port ──────────────────────────

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type harness struct {
	t        *testing.T
	srv      *server
	web      *httptest.Server
	up       *fakeUpstream
	cf       *fakeCF
	clock    *clock
	pub      ed25519.PublicKey
	dataFile string
	logs     *bytes.Buffer
}

const testZone = "boxes.example.invalid"

func newHarness(t *testing.T) *harness {
	t.Helper()
	return newHarnessAt(t, filepath.Join(t.TempDir(), "state.json"))
}

func newHarnessAt(t *testing.T, dataFile string) *harness {
	t.Helper()
	h := &harness{t: t, up: newFakeUpstream(t), cf: newFakeCF(t), clock: &clock{t: time.Now().Truncate(time.Second)}, dataFile: dataFile, logs: &bytes.Buffer{}}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	h.pub = pub
	st, err := store.OpenFile(dataFile)
	if err != nil {
		t.Fatal(err)
	}
	cfg := config{zone: testZone, boxPort: 18080, grantKey: priv}
	prov := newCloudflare(cloudflareConfig{APIBase: h.cf.srv.URL, Token: fakeCFToken, AccountID: fakeCFAccount, ZoneID: fakeCFZone, KVNamespaceID: fakeCFKV})
	h.srv = newServer(cfg, st, newUpstreamIdentity(h.up.srv.URL), prov, log.New(&syncWriter{w: h.logs}, "", 0))
	h.srv.now = h.clock.now
	h.srv.startedAt = h.clock.now()
	h.srv.grantLimit = newLimiter(1000, time.Second)
	h.srv.pairLimit = newLimiter(1000, time.Second)
	h.web = httptest.NewServer(h.srv.routes())
	t.Cleanup(h.web.Close)
	for _, u := range []string{"alice", "bob", "carol"} {
		h.up.add("token-"+u, "user-"+u)
	}
	return h
}

type syncWriter struct {
	mu sync.Mutex
	w  io.Writer
}

func (s *syncWriter) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.w.Write(p)
}

type reply struct {
	status int
	header http.Header
	body   []byte
}

func (r reply) json(t *testing.T) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(r.body, &out); err != nil {
		t.Fatalf("not JSON (status %d): %q", r.status, r.body)
	}
	return out
}

func (h *harness) do(method, path, token string, body any, headers map[string]string) reply {
	h.t.Helper()
	var raw []byte
	switch b := body.(type) {
	case nil:
	case []byte:
		raw = b
	default:
		raw, _ = json.Marshal(b)
	}
	req, err := http.NewRequest(method, h.web.URL+path, bytes.NewReader(raw))
	if err != nil {
		h.t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	return reply{status: resp.StatusCode, header: resp.Header, body: out}
}

func (h *harness) want(r reply, status int) reply {
	h.t.Helper()
	if r.status != status {
		h.t.Fatalf("status %d, want %d; body %s", r.status, status, r.body)
	}
	return r
}

// ── a box: its two keys, and how it signs ───────────────────────────

type testBox struct {
	id   string
	sign ed25519.PrivateKey
	key  *ecdh.PrivateKey
}

func newTestBox(t *testing.T, id string) *testBox {
	t.Helper()
	_, sign, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	key, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return &testBox{id: id, sign: sign, key: key}
}

func (b *testBox) signKey() string {
	return b64.EncodeToString(b.sign.Public().(ed25519.PublicKey))
}
func (b *testBox) publicKey() string { return b64.EncodeToString(b.key.PublicKey().Bytes()) }

func nonce() string {
	raw := make([]byte, 16)
	_, _ = rand.Read(raw)
	return b64.EncodeToString(raw)
}

func (b *testBox) pairBody(now time.Time) map[string]any {
	n := nonce()
	sig := ed25519.Sign(b.sign, pairProofText(b.id, b.publicKey(), b.signKey(), strconv.FormatInt(now.Unix(), 10), n))
	return map[string]any{
		"boxId": b.id, "publicKey": b.publicKey(), "signKey": b.signKey(),
		"proof": map[string]any{"time": now.Unix(), "nonce": n, "signature": b64.EncodeToString(sig)},
	}
}

// headers signs one request the way a box does.
func (b *testBox) headers(method, target string, body []byte, at time.Time) map[string]string {
	n := nonce()
	unix := strconv.FormatInt(at.Unix(), 10)
	sig := ed25519.Sign(b.sign, boxRequestText(method, target, b.id, unix, n, body))
	return map[string]string{
		"X-Yaver-Box-Id": b.id, "X-Yaver-Box-Time": unix, "X-Yaver-Box-Nonce": n,
		"X-Yaver-Box-Signature": b64.EncodeToString(sig),
	}
}

func (h *harness) boxDo(b *testBox, method, target string, body any) reply {
	h.t.Helper()
	var raw []byte
	if body != nil {
		raw, _ = json.Marshal(body)
	}
	return h.do(method, target, "", raw, b.headers(method, target, raw, h.clock.now()))
}

// pair pairs a new box for the owner of token and returns it.
func (h *harness) pair(token, boxID string) *testBox {
	h.t.Helper()
	b := newTestBox(h.t, boxID)
	h.want(h.do("POST", "/boxes", token, b.pairBody(h.clock.now()), nil), http.StatusCreated)
	return b
}

func (h *harness) share(token, boxID, guest string, expiresAt int64) string {
	h.t.Helper()
	r := h.want(h.do("POST", "/boxes/"+boxID+"/shares", token, map[string]any{"guestUserId": guest, "expiresAt": expiresAt}, nil), http.StatusCreated)
	return r.json(h.t)["shareId"].(string)
}

func clientKey(t *testing.T) string {
	t.Helper()
	k, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return b64.EncodeToString(k.PublicKey().Bytes())
}

func (h *harness) grant(token, boxID string) reply {
	h.t.Helper()
	return h.do("POST", "/box/grant", token, map[string]any{"boxId": boxID, "clientKey": clientKey(h.t)}, nil)
}

func (h *harness) boxRecord(boxID string) store.Box {
	var b store.Box
	h.srv.store.View(func(tx *store.Tx) { b, _ = tx.BoxForDevice(boxID) })
	return b
}
