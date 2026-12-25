package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// The name the relay gives every device by itself, <deviceId>.<exposeDomain>,
// leads to the whole agent API. It must ask for the same proof as
// /d/{deviceId}/. Before the fix it asked for nothing: this test then saw 502
// "device not connected" (the request went straight to the tunnel lookup)
// instead of 401 and 403.
func TestDeviceOwnNameNeedsTheSameProofAsProxy(t *testing.T) {
	s := NewRelayServer(0, 0, "", "", "box.test")
	s.convexURL = "http://127.0.0.1:1"
	s.exposeRoutes["box-1"] = &exposeRoute{deviceID: "box-1", port: 18080, auto: true}

	// A stranger who only knows the device id.
	req := httptest.NewRequest(http.MethodGet, "http://box-1.box.test/info", nil)
	rec := httptest.NewRecorder()
	if !s.tryExposeProxy(rec, req) {
		t.Fatal("the device's own name was not handled")
	}
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("a request with no proof got %d, want 401", rec.Code)
	}

	// A guest's ticket stays held to the box screens on this way in too.
	req = httptest.NewRequest(http.MethodGet, "http://box-1.box.test/exec", nil)
	req.Header.Set("X-Relay-Password", "ybt_good")
	rec = httptest.NewRecorder()
	s.tryExposeProxy(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("a guest ticket reached /exec through the device's own name: %d", rec.Code)
	}
}

// A name the owner registered for an app of their own stays public: that is
// what it is for.
func TestOwnerRegisteredNameStaysPublic(t *testing.T) {
	s := NewRelayServer(0, 0, "", "", "box.test")
	s.exposeRoutes["myapp"] = &exposeRoute{deviceID: "box-1", port: 3000}
	req := httptest.NewRequest(http.MethodGet, "http://myapp.box.test/", nil)
	rec := httptest.NewRecorder()
	s.tryExposeProxy(rec, req)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("got %d, want 502 (no tunnel in this test), not a credential refusal", rec.Code)
	}
}

func TestAsDeviceProxyRequestKeepsPathAndQuery(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "http://box-1.box.test/kvm/action?x=1", nil)
	out := asDeviceProxyRequest(req, "box-1")
	if out.URL.Path != "/d/box-1/kvm/action" || out.URL.RawQuery != "x=1" || out.Method != http.MethodPost {
		t.Fatalf("got %s %s?%s", out.Method, out.URL.Path, out.URL.RawQuery)
	}
	if req.URL.Path != "/kvm/action" {
		t.Fatal("the original request was changed")
	}
}
