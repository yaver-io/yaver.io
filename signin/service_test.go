package main

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"flag"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// ── who is the caller ───────────────────────────────────────────────

func TestIdentityAsksTheBackendAndRemembersOnlyAHash(t *testing.T) {
	up := newFakeUpstream(t)
	up.add("secret-bearer-1", "user-alice")
	id := newUpstreamIdentity(up.srv.URL)
	now := time.Now()
	id.now = func() time.Time { return now }

	for i := 0; i < 3; i++ {
		user, err := id.UserID(t.Context(), "secret-bearer-1")
		if err != nil || user != "user-alice" {
			t.Fatalf("got %q, %v", user, err)
		}
	}
	if n := up.callCount(); n != 1 {
		t.Fatalf("the backend was asked %d times, want 1 (cache)", n)
	}
	for key := range id.cache {
		if strings.Contains(key, "secret-bearer") || key != tokenHash("secret-bearer-1") {
			t.Fatalf("the cache key %q is not the token's hash", key)
		}
	}
	if raw, _ := json.Marshal(id.cache); strings.Contains(string(raw), "secret-bearer") {
		t.Fatalf("the raw token is in the cache")
	}
	// The cache is short: a sign-out at the backend is seen after the TTL.
	delete(up.users, "secret-bearer-1")
	if _, err := id.UserID(t.Context(), "secret-bearer-1"); err != nil {
		t.Fatalf("within the TTL the cached answer should stand: %v", err)
	}
	now = now.Add(identityCacheTTL + time.Second)
	if _, err := id.UserID(t.Context(), "secret-bearer-1"); !errors.Is(err, errNotSignedIn) {
		t.Fatalf("after the TTL a signed-out token gave %v", err)
	}
	// A no is never remembered.
	before := up.callCount()
	_, _ = id.UserID(t.Context(), "secret-bearer-1")
	if up.callCount() != before+1 {
		t.Fatalf("a refusal was cached")
	}
}

func TestIdentityFailsClosed(t *testing.T) {
	h := newHarness(t)
	h.pair("token-alice", "box-alice-0001")
	id0 := h.srv.ident.(*upstreamIdentity)
	id0.ttl, id0.cache = 0, map[string]cachedUser{} // ask every time

	h.up.mu.Lock()
	h.up.force = http.StatusInternalServerError
	h.up.mu.Unlock()
	r := h.want(h.grant("token-alice", "box-alice-0001"), http.StatusServiceUnavailable)
	if r.json(t)["error"] != "identity_unavailable" {
		t.Fatalf("answer: %s", r.body)
	}

	// A backend that answers 200 with no user id is not a sign-in.
	blank := newFakeUpstream(t)
	blank.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`{"user":{}}`)) })
	if user, err := newUpstreamIdentity(blank.srv.URL).UserID(t.Context(), "anything"); err == nil || user != "" {
		t.Fatalf("a blank answer became user %q", user)
	}

	// A backend that does not answer is cut off by the clock.
	slow := newFakeUpstream(t)
	slow.add("t", "user-x")
	slow.delay = 2 * time.Second
	id := newUpstreamIdentity(slow.srv.URL)
	id.client.Timeout = 100 * time.Millisecond
	start := time.Now()
	if _, err := id.UserID(context.Background(), "t"); !errors.Is(err, errIdentityDown) {
		t.Fatalf("a hung backend gave %v", err)
	}
	if took := time.Since(start); took > time.Second {
		t.Fatalf("the call was not bounded: took %v", took)
	}
}

// ── the Cloudflare client ───────────────────────────────────────────

func TestProviderErrorsNameTheStepAndNeverTheToken(t *testing.T) {
	h := newHarness(t)
	cf := h.srv.prov.(*cloudflare)
	h.cf.failNext("POST", "tunnel", 1)
	_, _, err := cf.CreateTunnel(t.Context(), "yaver-box-test")
	if err == nil {
		t.Fatalf("an injected failure was reported as success")
	}
	for _, private := range []string{fakeCFToken, fakeCFAccount, fakeCFZone, fakeCFKV} {
		if strings.Contains(err.Error(), private) {
			t.Fatalf("the error text carries %q: %v", private, err)
		}
	}
	if !strings.Contains(err.Error(), "cfd_tunnel") || !strings.Contains(err.Error(), "injected failure") {
		t.Fatalf("the error does not say what failed: %v", err)
	}
	// A wrong token is refused by the provider and reported, not swallowed.
	bad := newCloudflare(cloudflareConfig{APIBase: h.cf.srv.URL, Token: "wrong", AccountID: fakeCFAccount, ZoneID: fakeCFZone, KVNamespaceID: fakeCFKV})
	if err := bad.WriteClosed(t.Context(), "box", "box-alice-0001"); err == nil || h.cf.closed("box", "box-alice-0001") {
		t.Fatalf("a write with a wrong token: %v", err)
	}
	// A provider that is not there is cut off, and the error has no address in it.
	gone := newCloudflare(cloudflareConfig{APIBase: "http://127.0.0.1:1", Token: fakeCFToken, AccountID: fakeCFAccount, ZoneID: fakeCFZone, KVNamespaceID: fakeCFKV})
	if err := gone.DeleteTunnel(t.Context(), "tunnel-1"); err == nil || strings.Contains(err.Error(), fakeCFAccount) {
		t.Fatalf("unreachable provider: %v", err)
	}
	// Closed-list entries carry an end date.
	if err := cf.WriteClosed(t.Context(), "share", "abc"); err != nil {
		t.Fatal(err)
	}
	if ttl := h.cf.kvTTL["share:abc"]; ttl != "86400" {
		t.Fatalf("closed-list entry written with expiration_ttl=%q", ttl)
	}
}

// ── settings and the first line ─────────────────────────────────────

func writeSecret(t *testing.T, dir, name, value string, mode os.FileMode) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte(value+"\n"), mode); err != nil {
		t.Fatal(err)
	}
	return path
}

func goodEnv(t *testing.T) map[string]string {
	dir := t.TempDir()
	seed := make([]byte, ed25519.SeedSize)
	return map[string]string{
		"SIGNIN_LISTEN": "127.0.0.1:0", "SIGNIN_DATA_FILE": filepath.Join(dir, "state.json"),
		"SIGNIN_UPSTREAM_AUTH_URL": "https://sign-in.example.invalid",
		"SIGNIN_GRANT_KEY_FILE":    writeSecret(t, dir, "grant.key", b64.EncodeToString(seed), 0o600),
		"SIGNIN_BOX_ZONE":          "boxes.example.invalid", "SIGNIN_BOX_ORIGIN_PORT": "18080",
		"SIGNIN_CF_API_BASE":       "https://provider.example.invalid/client/v4",
		"SIGNIN_CF_API_TOKEN_FILE": writeSecret(t, dir, "cf.token", "tok", 0o600),
		"SIGNIN_CF_ACCOUNT_ID":     "a", "SIGNIN_CF_ZONE_ID": "z", "SIGNIN_CF_KV_NAMESPACE_ID": "k",
	}
}

func TestConfigHasNoDefaults(t *testing.T) {
	env := goodEnv(t)
	if _, err := loadConfig(func(k string) string { return env[k] }); err != nil {
		t.Fatalf("a complete environment was refused: %v", err)
	}
	for _, name := range requiredEnv {
		_, err := loadConfig(func(k string) string {
			if k == name {
				return ""
			}
			return env[k]
		})
		if err == nil || !strings.Contains(err.Error(), name) {
			t.Fatalf("without %s: %v", name, err)
		}
	}
	// A key file others can read is refused; so is plain http to a remote host.
	loose := goodEnv(t)
	if err := os.Chmod(loose["SIGNIN_GRANT_KEY_FILE"], 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := loadConfig(func(k string) string { return loose[k] }); err == nil || !strings.Contains(err.Error(), "0600") {
		t.Fatalf("a world-readable key file: %v", err)
	}
	plain := goodEnv(t)
	plain["SIGNIN_UPSTREAM_AUTH_URL"] = "http://sign-in.example.invalid"
	if _, err := loadConfig(func(k string) string { return plain[k] }); err == nil {
		t.Fatalf("plain http to a remote sign-in backend was accepted")
	}
}

// TestHelperMain is not a test: it is main(), run by the test below.
func TestHelperMain(t *testing.T) {
	if os.Getenv("SIGNIN_TEST_RUN_MAIN") != "1" {
		t.Skip("helper")
	}
	os.Args = []string{"signin"}
	flag.CommandLine = flag.NewFlagSet("signin", flag.ExitOnError)
	main()
}

func TestMainSaysItStartedThenExitsTwoWithoutSettings(t *testing.T) {
	cmd := exec.Command(os.Args[0], "-test.run=^TestHelperMain$")
	cmd.Env = []string{"SIGNIN_TEST_RUN_MAIN=1", "PATH=" + os.Getenv("PATH")}
	out, err := cmd.CombinedOutput()
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 2 {
		t.Fatalf("exit: %v, want code 2; output:\n%s", err, out)
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if !strings.Contains(lines[0], "[signin] starting") {
		t.Fatalf("the first line is %q, want the start line", lines[0])
	}
	if !strings.Contains(string(out), "NOT serving") || !strings.Contains(string(out), "SIGNIN_CF_API_TOKEN_FILE") {
		t.Fatalf("it did not say why:\n%s", out)
	}
}
