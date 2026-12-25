package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// The relay proves itself to the backend on both relay routes, and sends
// nothing when it has no secret.
func TestRelaySendsItsProofToTheBackend(t *testing.T) {
	got := map[string]string{}
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got[r.URL.Path] = r.Header.Get(relayBackendSecretHeader)
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"ok":false}`))
	}))
	defer backend.Close()

	t.Setenv("CONVEX_PRESENCE_SECRET", "test-proof")
	s := &RelayServer{convexURL: backend.URL}
	s.validateAndResolveViaConvexE("pw", "", "dev", "")
	s.resolveSigViaConvex("signer", "target")
	for _, path := range []string{"/relay/validate", "/relay/resolve-sig"} {
		if got[path] != "test-proof" {
			t.Fatalf("%s: relay did not send its proof, got %q", path, got[path])
		}
	}

	t.Setenv("CONVEX_PRESENCE_SECRET", "")
	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := postToBackendAsRelay(client, backend.URL+"/x", []byte(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if got["/x"] != "" {
		t.Fatalf("no secret configured must send no header, got %q", got["/x"])
	}
}
