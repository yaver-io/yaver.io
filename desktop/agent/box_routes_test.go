package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// boxAsk makes one real request and says whether the box refused to serve the
// path at all (the 404 of boxOnly), as opposed to any answer of a route.
func boxAsk(t *testing.T, method, url, token string) (status int, notServed bool) {
	t.Helper()
	req, err := http.NewRequest(method, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	client := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	return resp.StatusCode, resp.Header.Get("X-Yaver-Box") == boxNotServedCode
}

// The old product's routes, several of which need no sign-in at all.
var oldProductPaths = []string{
	"/dev/start", "/dev/native-bundle", "/dev/anything", "/dev-web/x", "/tasks", "/tasks/abc",
	"/exec", "/vault", "/projects", "/agent/runners", "/ops", "/mcp/servers", "/rd/stream",
	"/capture/stream", "/auth/ssh/authorized-keys", "/oauth/token", "/", "/index.html",
	"/kvm/../dev/start", "/box/../tasks",
}

func TestBoxAnswersOnlyBoxRoutes(t *testing.T) {
	t.Setenv("YAVER_BOX", "1")
	tm := NewTaskManager(t.TempDir(), nil, defaultRunner)
	base, cancel := startTestServer(t, "owner-token", tm)
	defer cancel()

	// (a) the old product is gone, with and without the owner's sign-in.
	for _, p := range oldProductPaths {
		for _, token := range []string{"", "owner-token"} {
			status, notServed := boxAsk(t, http.MethodGet, base+p, token)
			if status != http.StatusNotFound || !notServed {
				t.Errorf("GET %s (signed in: %v) = %d, served by a route; a box must answer 404 before any route runs", p, token != "", status)
			}
		}
	}
	if status, notServed := boxAsk(t, http.MethodPost, base+"/dev/start", "owner-token"); status != http.StatusNotFound || !notServed {
		t.Errorf("POST /dev/start = %d on a box", status)
	}

	// (b) what the box needs still reaches its route. Without a sign-in the
	// route's own answer (401 and the like) proves it was reached and that
	// nothing was changed on the way.
	reached := map[string]int{
		"/health":             http.StatusOK,
		"/info":               http.StatusUnauthorized,
		"/kvm/status":         http.StatusUnauthorized,
		"/kvm/power":          http.StatusUnauthorized,
		"/kvm/session/open":   http.StatusUnauthorized,
		"/capture/frame.jpg":  http.StatusUnauthorized,
		"/box/network":        http.StatusUnauthorized,
		"/box/direct/phones":  http.StatusUnauthorized,
		"/agent/status":       http.StatusUnauthorized,
		"/agent/update":       http.StatusUnauthorized,
		"/mcp":                http.StatusUnauthorized,
		"/auth/pair/info":     0,
		"/auth/status":        0,
		"/auth/recover":       0,
		"/identity/prove":     0,
		"/auth/factory-reset": 0,
	}
	for p, want := range reached {
		status, notServed := boxAsk(t, http.MethodGet, base+p, "")
		if notServed {
			t.Errorf("GET %s: the box does not serve a route it needs", p)
		}
		if want != 0 && status != want {
			t.Errorf("GET %s = %d, want %d", p, status, want)
		}
	}
	if status, _ := boxAsk(t, http.MethodGet, base+"/info", "owner-token"); status != http.StatusOK {
		t.Errorf("the owner's GET /info = %d on a box, want 200", status)
	}

	// Every line of the table names a route that exists: a typo in the table
	// would otherwise look like a served route and answer nothing.
	srv := currentTestHTTPServer
	for _, route := range boxServedRoutes {
		probe := route.path
		if route.prefix {
			probe += "x"
		}
		_, pattern := srv.localMux.Handler(httptest.NewRequest(http.MethodGet, probe, nil))
		if route.prefix {
			// A family has no route of its own; at least one must live below it.
			if !muxHasBelow(srv.localMux, route.path) {
				t.Errorf("box route family %s has no route below it", route.path)
			}
			continue
		}
		if pattern != route.path {
			t.Errorf("box route %s is in the table but the agent has no such route (got %q)", route.path, pattern)
		}
	}
}

// muxHasBelow asks the mux about the routes the box apps call in a family.
func muxHasBelow(mux *http.ServeMux, family string) bool {
	for _, p := range []string{"info", "status", "network"} {
		if _, pattern := mux.Handler(httptest.NewRequest(http.MethodGet, family+p, nil)); strings.HasPrefix(pattern, family) {
			return true
		}
	}
	return false
}

func TestBoxRouteTableCoversWhatTheAppsCall(t *testing.T) {
	// Collected from mobile/src/lib/box*.ts, pcRescue.ts, web/lib/boxLive.ts.
	for _, p := range []string{
		"/health", "/info", "/kvm/status", "/kvm/view", "/kvm/live", "/kvm/ice", "/kvm/action",
		"/kvm/session/open", "/kvm/session/heartbeat", "/kvm/session/close", "/kvm/power",
		"/kvm/power/setup", "/kvm/pc", "/kvm/screen", "/kvm/recipes", "/kvm/run", "/kvm/processes",
		"/kvm/processes/stop", "/kvm/keepup", "/kvm/ai", "/kvm/ai/start", "/kvm/ai/find",
		"/capture/frame.jpg", "/box/network", "/box/direct/open", "/box/direct/phones",
		"/box/direct/ping", "/box/direct/close", "/auth/pair/owner-claim", "/mcp",
	} {
		if !boxServes(p) {
			t.Errorf("an app calls %s and the box would not serve it", p)
		}
	}
	for _, p := range []string{"/kvmx", "/boxes", "/mcp/servers", "/authx", "/auth/pairing", "/healthmon", "/info/x", "kvm/../tasks"} {
		if boxServes(p) {
			t.Errorf("the box would serve %s", p)
		}
	}
	// Everything a guest or a phone without internet may reach is served.
	for _, p := range []string{"/capture/frame.jpg", "/kvm/status", "/kvm/run", "/box/network", "/box/direct/ping"} {
		if (boxGuestMay(http.MethodGet, p) || boxDirectMay(http.MethodGet, p)) && !boxServes(p) {
			t.Errorf("%s is allowed for a guest or a phone but not served", p)
		}
	}
}

func TestOutsideABoxNothingChanges(t *testing.T) {
	t.Setenv("YAVER_BOX", "")
	tm := NewTaskManager(t.TempDir(), nil, defaultRunner)
	base, cancel := startTestServer(t, "owner-token", tm)
	defer cancel()
	for _, p := range []string{"/dev/start", "/tasks", "/exec", "/agent/runners", "/mcp/servers", "/kvm/status"} {
		status, notServed := boxAsk(t, http.MethodGet, base+p, "")
		if notServed || status == http.StatusNotFound {
			t.Errorf("GET %s = %d outside a box; the box rule must not touch other machines", p, status)
		}
	}
	if status, notServed := boxAsk(t, http.MethodGet, base+"/tasks", "owner-token"); notServed || status != http.StatusOK {
		t.Errorf("the owner's GET /tasks = %d outside a box, want 200", status)
	}
}

func TestBoxDoesNotStartTheOldTaskListener(t *testing.T) {
	t.Setenv("YAVER_BOX", "1")
	if serveOldTaskListener(false) {
		t.Fatal("a box must not start the old task listener")
	}
	t.Setenv("YAVER_BOX", "")
	if !serveOldTaskListener(false) {
		t.Fatal("outside a box the listener starts as before")
	}
	if serveOldTaskListener(true) {
		t.Fatal("switched off must stay off")
	}
}
