package main

// box_guest.go lets people the owner invited use this box's screen, keyboard,
// mouse and power, and nothing else. They hold a ticket for this one box (see
// backend/convex/boxes.ts). Their own sign-in never reaches the box.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	boxTicketPrefix = "ybt_"
	boxTicketFresh  = 30 * time.Second
)

// boxGuestMay is the full list. Anything not here is refused.
func boxGuestMay(method, path string) bool {
	switch method + " " + path {
	case "GET /capture/frame.jpg", "GET /kvm/status", "GET /kvm/ice", "GET /kvm/power",
		"POST /kvm/view", "POST /kvm/live", "POST /kvm/action", "POST /kvm/power", "POST /kvm/release-all",
		"POST /kvm/session/open", "POST /kvm/session/heartbeat", "POST /kvm/session/close",
		// A guest may already type anything; these only type it for them.
		"GET /kvm/pc", "GET /kvm/keepup", "GET /kvm/screen", "GET /kvm/ai", "POST /kvm/ai/start", "GET /kvm/recipes", "GET /kvm/run", "POST /kvm/run", "DELETE /kvm/run",
		"POST /kvm/processes", "POST /kvm/processes/stop":
		return true
	}
	return false
}

type boxGuests struct {
	mu   sync.Mutex
	seen map[string]time.Time // ticket -> last yes
	ask  func(ticket string) (allowed bool, err error)
}

// allowed asks our server at most every 30 seconds per ticket. If the server
// cannot be reached the last yes counts for five minutes, no longer.
func (g *boxGuests) allowed(ticket string) bool {
	now := time.Now()
	g.mu.Lock()
	last, known := g.seen[ticket]
	g.mu.Unlock()
	if known && now.Sub(last) < boxTicketFresh {
		return true
	}
	yes, err := g.ask(ticket)
	if err != nil {
		return known && now.Sub(last) < 5*time.Minute
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if !yes {
		delete(g.seen, ticket)
		return false
	}
	if g.seen == nil || len(g.seen) > 200 {
		g.seen = map[string]time.Time{}
	}
	g.seen[ticket] = now
	return true
}

func (s *HTTPServer) guests() *boxGuests {
	s.boxGuestOnce.Do(func() {
		s.boxGuestState = &boxGuests{ask: func(ticket string) (bool, error) {
			var reply struct {
				OK bool `json:"ok"`
			}
			status, err := s.askBoxServer(map[string]any{"do": "check_ticket", "ticket": ticket}, &reply)
			if err != nil {
				return false, err
			}
			if status == http.StatusOK || status == http.StatusForbidden {
				return reply.OK, nil
			}
			return false, fmt.Errorf("box server answered %d", status)
		}}
	})
	return s.boxGuestState
}

// boxGuestRequest answers a request that carries a guest ticket.
func (s *HTTPServer) boxGuestRequest(ticket string, next http.HandlerFunc, w http.ResponseWriter, r *http.Request) {
	if !boxGuestMay(r.Method, r.URL.Path) {
		jsonReply(w, http.StatusForbidden, map[string]any{"ok": false, "code": "KVM_GUEST_NOT_ALLOWED", "error": "KVM_GUEST_NOT_ALLOWED: only the owner of this box can do that"})
		return
	}
	if !s.guests().allowed(ticket) {
		jsonReply(w, http.StatusForbidden, map[string]any{"ok": false, "code": "KVM_ACCESS_ENDED", "error": "KVM_ACCESS_ENDED: you no longer have access to this box"})
		return
	}
	next(w, r)
}

func boxTicketOf(r *http.Request) string {
	if t := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "); strings.HasPrefix(t, boxTicketPrefix) {
		return t
	}
	return ""
}

// askBoxServer calls POST /box on our server as this box.
func (s *HTTPServer) askBoxServer(body map[string]any, out any) (int, error) {
	body["deviceId"] = s.deviceID
	raw, _ := json.Marshal(body)
	req, err := newBearerRequest(http.MethodPost, strings.TrimRight(s.convexURL, "/")+"/box", s.token, bytes.NewReader(raw))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := (&http.Client{Timeout: 6 * time.Second}).Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(out); err != nil {
		return resp.StatusCode, err
	}
	return resp.StatusCode, nil
}
