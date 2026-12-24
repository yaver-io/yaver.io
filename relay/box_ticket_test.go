package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestBoxTicketOpensOneBoxAndNothingElse(t *testing.T) {
	convex := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in map[string]string
		_ = json.NewDecoder(r.Body).Decode(&in)
		ok := in["password"] == "ybt_good" && in["action"] == "proxy" && in["deviceId"] == "box-1"
		if !ok {
			w.WriteHeader(http.StatusUnauthorized)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": ok, "userId": "owner", "plan": "free", "reason": "bad_password"})
	}))
	defer convex.Close()
	s := NewRelayServer(0, 0, "", "", "")
	s.convexURL = convex.URL

	for i := 0; i < 2; i++ { // second round comes from the cache
		if uid, ok := s.validateRelayAccess("ybt_good", "proxy", "box-1", ""); !ok || uid != "owner" {
			t.Fatalf("round %d: %q %v", i, uid, ok)
		}
	}
	if _, ok := s.validateRelayAccess("ybt_good", "proxy", "box-2", ""); ok {
		t.Fatal("ticket opened another box")
	}
	if _, ok := s.validateRelayAccess("ybt_good", "register", "box-1", "tok"); ok {
		t.Fatal("ticket registered a box")
	}
	if uid := s.resolveUserIDFromPassword("ybt_good"); uid != "" {
		t.Fatalf("ticket became the owner %q", uid)
	}
	if s.validatePassword("ybt_good") {
		t.Fatal("ticket worked as the owner's password")
	}
}

func TestBoxTicketPaths(t *testing.T) {
	for _, p := range []string{"/health", "/capture/frame.jpg", "/kvm/live", "/kvm/session/open"} {
		if !boxTicketPathAllowed(p) {
			t.Errorf("%s should be open", p)
		}
	}
	for _, p := range []string{"/", "/info", "/exec", "/kvm/../exec", "/kvm", "/auth/recover", "/capture/stream"} {
		if boxTicketPathAllowed(p) {
			t.Errorf("%s should be closed", p)
		}
	}
	s := NewRelayServer(0, 0, "", "", "")
	s.convexURL = "http://127.0.0.1:1"
	req := httptest.NewRequest(http.MethodGet, "/d/box-1/exec", nil)
	req.Header.Set("X-Relay-Password", "ybt_good")
	rec := httptest.NewRecorder()
	s.handleProxy(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("guest reached /exec: %d", rec.Code)
	}
}
