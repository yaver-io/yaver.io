package main

// box_routes.go: what a Yaver box answers over HTTP, and nothing else.
//
// A box is the same program as the old coding product, which registers some
// 1300 routes; a few of them (/dev/, /dev-web/, the bundle downloads) need no
// sign-in at all. The box listens on every network it is on, including its
// own Wi-Fi, so on a box all of that is switched off here, in one place,
// before any route's own code runs. A request for anything outside the table
// gets a plain 404.
//
// The false green this replaces (audit 25.12.2026): the box "only showed four
// screens in the app" while the whole old product was still reachable on its
// port.
//
// Adding a route to the box: add ONE line below and say who calls it. The
// table is derived from what the apps call (mobile/src/lib/box*.ts,
// pcRescue.ts, web/lib/boxLive.ts, the TV's PC view) plus what the box needs
// to be found, claimed, signed in, recovered and updated. Leaving one of the
// latter out would lock the owner out of the box, so those are listed first.

import (
	"net/http"
	"path"
	"strings"
)

type boxRoute struct {
	path   string
	prefix bool // also everything below path (path ends in "/")
	why    string
}

var boxServedRoutes = []boxRoute{
	// Found, claimed, signed in, recovered, updated.
	{"/health", false, "every app asks this first; our server's way in asks it too"},
	{"/info", false, "which box this is and which version it runs"},
	{"/identity/prove", false, "proves this is the owner's box before a phone sends it anything"},
	{"/auth/pair/", true, "adding the box to an account"},
	{"/auth/recover", false, "signing the box in again without going to it"},
	{"/auth/recover/session", false, "same"},
	{"/auth/reload-from-disk", false, "the box's own sign-in command tells the running box"},
	{"/auth/status", false, "is the box signed in"},
	{"/auth/factory-reset", false, "giving the box away"},
	{"/agent/status", false, "the apps' connection check"},
	{"/agent/update", false, "updating the box from the app"},
	{"/agent/self-heal", false, "repairing a half-finished update"},

	// The PC: picture, keys, mouse, power, programs, tools.
	{"/kvm/", true, "everything about the PC"},
	{"/capture/frame.jpg", false, "one picture of the PC's screen"},

	// The box itself: its network, and phones that may use it without internet.
	// From outside, through the box's tunnel, the app first asks
	// POST /box/direct/grant-open (box_grant.go). It is answered by the gate in
	// front of the routes and is covered by this line; it needs no line of its own.
	{"/box/", true, "the box's own settings"},

	// The owner's own AI tool. On a box it lists and runs the box tools only
	// (box_mcp.go), and only for the owner.
	{"/mcp", false, "the box as tools for the owner's AI tool"},
}

// boxServes says whether a box answers this path at all.
func boxServes(requestPath string) bool {
	p := path.Clean("/" + requestPath)
	for _, route := range boxServedRoutes {
		if p == route.path || (route.prefix && strings.HasPrefix(p+"/", route.path)) {
			return true
		}
	}
	return false
}

const boxNotServedCode = "BOX_NOT_SERVED"

// boxOnly lets a box answer its own routes and nothing else. On any other
// machine it changes nothing.
func boxOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isYaverBox() && !boxServes(r.URL.Path) {
			w.Header().Set("X-Yaver-Box", boxNotServedCode)
			jsonReply(w, http.StatusNotFound, map[string]any{"ok": false, "code": boxNotServedCode, "error": "a Yaver box does not have this"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

// serveOldTaskListener says whether the old product's QUIC task listener may
// start. Never on a box: it accepts task_create, which is the old coding
// agent by another door, and boxOnly guards only the HTTP server.
func serveOldTaskListener(switchedOff bool) bool {
	return !switchedOff && !isYaverBox()
}
