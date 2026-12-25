package main

// Requests a box makes as itself.
//
// A box proves who it is with its own Ed25519 device key, never with a user's
// sign-in. These calls do not go through the tunnel, so they still work when
// the tunnel credential is dead (docs/BOX_REMOTE_PATH.md 5.3).
//
//	X-Yaver-Box-Id:        the box id
//	X-Yaver-Box-Time:      unix seconds
//	X-Yaver-Box-Nonce:     16+ random bytes, base64url, never reused
//	X-Yaver-Box-Signature: base64url Ed25519 signature over boxRequestText
//
// Unknown box and wrong key give the same 404 as everything else that is "not
// yours". Only a request whose signature is right can learn more: a clock that
// is off (401 stale_request, with the server's time) or a repeat (409 replay).

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yaver-io/signin/internal/store"
)

const (
	boxRequestDomain = "yaver-box-request-v1"
	boxRequestWindow = 60 * time.Second
	boxNonceMax      = 200000
)

func boxRequestText(method, target, boxID, unix, nonce string, body []byte) []byte {
	sum := sha256.Sum256(body)
	return []byte(strings.Join([]string{
		boxRequestDomain, method, target, boxID, unix, nonce, hex.EncodeToString(sum[:]),
	}, "\n"))
}

type nonceCache struct {
	mu   sync.Mutex
	seen map[string]time.Time // box|nonce -> forget after
}

// fresh records the nonce and says whether it was new.
func (n *nonceCache) fresh(boxID, nonce string, now time.Time) bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.seen == nil {
		n.seen = map[string]time.Time{}
	}
	key := boxID + "|" + nonce
	if until, ok := n.seen[key]; ok && now.Before(until) {
		return false
	}
	if len(n.seen) >= boxNonceMax {
		for k, until := range n.seen {
			if !now.Before(until) {
				delete(n.seen, k)
			}
		}
	}
	if len(n.seen) >= boxNonceMax {
		return false // full of live nonces: refuse rather than forget one
	}
	n.seen[key] = now.Add(2*boxRequestWindow + time.Second)
	return true
}

// boxCaller proves the request came from the box it names. On failure it has
// already answered.
func (s *server) boxCaller(w http.ResponseWriter, r *http.Request, body []byte) (store.Box, bool) {
	boxID := r.Header.Get("X-Yaver-Box-Id")
	unix := r.Header.Get("X-Yaver-Box-Time")
	nonce := r.Header.Get("X-Yaver-Box-Nonce")
	sig, sigErr := decodeKey(r.Header.Get("X-Yaver-Box-Signature"), ed25519.SignatureSize)
	if !validID(boxID) || len(nonce) < 16 || len(nonce) > 128 || sigErr != nil {
		notFound(w)
		return store.Box{}, false
	}
	var box store.Box
	var known bool
	s.store.View(func(tx *store.Tx) { box, known = tx.BoxForDevice(boxID) })
	if !known {
		notFound(w)
		return store.Box{}, false
	}
	key, err := decodeKey(box.SignKey, ed25519.PublicKeySize)
	if err != nil {
		notFound(w)
		return store.Box{}, false
	}
	if !ed25519.Verify(ed25519.PublicKey(key), boxRequestText(r.Method, r.URL.RequestURI(), boxID, unix, nonce, body), sig) {
		notFound(w)
		return store.Box{}, false
	}
	now := s.now()
	t, err := strconv.ParseInt(unix, 10, 64)
	at := time.Unix(t, 0)
	// Nothing signed before this process started is accepted: the nonce table
	// is in memory, so this is what stops a replay across a restart.
	if err != nil || at.Before(now.Add(-boxRequestWindow)) || at.After(now.Add(boxRequestWindow)) || at.Before(s.startedAt.Truncate(time.Second)) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "stale_request", "serverTime": now.Unix()})
		return store.Box{}, false
	}
	if !s.nonces.fresh(boxID, nonce, now) {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "replay"})
		return store.Box{}, false
	}
	return box, true
}

func (s *server) handleBoxToken(w http.ResponseWriter, r *http.Request) {
	box, ok := s.boxCaller(w, r, nil)
	if !ok {
		return
	}
	if box.Closed {
		// The box has no owner any more: it clears its phones and its token.
		writeJSON(w, http.StatusOK, map[string]any{"closed": true})
		return
	}
	var tok store.QueuedToken
	var pending bool
	s.store.View(func(tx *store.Tx) { tok, pending = tx.PendingToken(box.BoxID) })
	if !pending {
		writeJSON(w, http.StatusOK, map[string]any{"closed": false, "pending": nil})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"closed": false, "pending": map[string]any{
		"rotationId": tok.RotationID, "sealed": tok.Sealed,
	}})
}

func (s *server) handleBoxTokenConfirm(w http.ResponseWriter, r *http.Request) {
	body, ok := readBody(w, r)
	if !ok {
		return
	}
	box, ok := s.boxCaller(w, r, body)
	if !ok {
		return
	}
	var in struct {
		RotationID string `json:"rotationId"`
	}
	if !decode(w, body, &in) {
		return
	}
	if box.Closed {
		writeJSON(w, http.StatusOK, map[string]any{"closed": true})
		return
	}
	var tok store.QueuedToken
	var confirmed bool
	err := s.store.Update(func(tx *store.Tx) error {
		tok, confirmed = tx.ConfirmToken(box.BoxID, in.RotationID)
		return nil
	})
	if err != nil {
		s.storeFailed(w, err)
		return
	}
	if !confirmed {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "no_such_rotation"})
		return
	}
	cleaned := true
	if !tok.Initial {
		// The box runs on the new token now; drop what the old one held open.
		if err := s.prov.CleanupConnections(r.Context(), box.TunnelID); err != nil {
			cleaned = false
			s.log.Printf("[signin] rotation %s: cleaning old connections failed: %v", tok.RotationID, err)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"confirmed": true, "oldConnectionsCleaned": cleaned})
}

func (s *server) handleBoxShareActive(w http.ResponseWriter, r *http.Request) {
	body, ok := readBody(w, r)
	if !ok {
		return
	}
	box, ok := s.boxCaller(w, r, body)
	if !ok {
		return
	}
	var in struct {
		ShareID string `json:"shareId"`
	}
	if !decode(w, body, &in) {
		return
	}
	active := false
	s.store.View(func(tx *store.Tx) { active = tx.ShareActiveForDevice(box.BoxID, in.ShareID, s.now().Unix()) })
	writeJSON(w, http.StatusOK, map[string]any{"active": active, "closed": box.Closed})
}
