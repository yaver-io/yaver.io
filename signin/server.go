package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yaver-io/signin/internal/store"
)

const (
	bodyMax = 16 << 10
	// pairProofWindow: how old a box's pairing proof may be. Wider than the
	// request window because a box that just got its first network may not
	// have set its clock well yet.
	pairProofWindow = 5 * time.Minute
	pairProofDomain = "yaver-box-pair-v1"
	// pairQuiet: a removed box id cannot be paired again until every grant
	// issued before the removal has run out.
	pairQuiet = grantLifetime + time.Duration(grantSkewSeconds)*time.Second + 30*time.Second
)

var idPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

func validID(id string) bool { return idPattern.MatchString(id) }

type server struct {
	store    store.Store
	ident    Identity
	prov     TunnelProvider
	grantKey ed25519.PrivateKey
	zone     string
	boxPort  int
	now      func() time.Time
	log      *log.Logger

	grantLimit *limiter
	pairLimit  *limiter
	startedAt  time.Time
	nonces     *nonceCache
	locks      keyedLock
}

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	// a signed-in user
	mux.HandleFunc("POST /box/grant", s.handleGrant)
	mux.HandleFunc("POST /boxes", s.handlePair)
	mux.HandleFunc("GET /boxes", s.handleListBoxes)
	mux.HandleFunc("DELETE /boxes/{boxId}", s.handleRemoveBox)
	mux.HandleFunc("POST /boxes/{boxId}/rotate", s.handleRotate)
	mux.HandleFunc("POST /boxes/{boxId}/shares", s.handleShare)
	mux.HandleFunc("DELETE /boxes/{boxId}/shares/{shareId}", s.handleRemoveShare)
	mux.HandleFunc("GET /shares", s.handleListShares)
	// a box, signed with its own device key
	mux.HandleFunc("GET /box/self/tunnel-token", s.handleBoxToken)
	mux.HandleFunc("POST /box/self/tunnel-token/confirm", s.handleBoxTokenConfirm)
	mux.HandleFunc("POST /box/self/share-active", s.handleBoxShareActive)
	return mux
}

// ── answers ─────────────────────────────────────────────────────────

// notFoundBody is the one answer for "not yours", "expired", "removed" and
// "does not exist". Nothing in status, headers or body tells them apart.
var notFoundBody = []byte(`{"error":"not_found"}` + "\n")

func notFound(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Length", strconv.Itoa(len(notFoundBody)))
	w.WriteHeader(http.StatusNotFound)
	_, _ = w.Write(notFoundBody)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	raw, err := json.Marshal(v)
	if err != nil {
		http.Error(w, `{"error":"internal"}`, http.StatusInternalServerError)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(append(raw, '\n'))
}

func fail(w http.ResponseWriter, status int, code string) {
	writeJSON(w, status, map[string]any{"error": code})
}

func (s *server) storeFailed(w http.ResponseWriter, err error) {
	s.log.Printf("[signin] store: %v", err)
	fail(w, http.StatusInternalServerError, "store_failed")
}

func readBody(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, bodyMax))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			fail(w, http.StatusRequestEntityTooLarge, "body_too_large")
		} else {
			fail(w, http.StatusBadRequest, "bad_request")
		}
		return nil, false
	}
	return raw, true
}

func decode(w http.ResponseWriter, raw []byte, into any) bool {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(into); err != nil {
		fail(w, http.StatusBadRequest, "bad_request")
		return false
	}
	return true
}

// decodeKey accepts base64url or standard base64, with or without padding,
// and insists on the exact length.
func decodeKey(text string, size int) ([]byte, error) {
	text = strings.TrimRight(strings.TrimSpace(text), "=")
	raw, err := base64.RawURLEncoding.DecodeString(text)
	if err != nil {
		raw, err = base64.RawStdEncoding.DecodeString(text)
	}
	if err != nil || len(raw) != size {
		return nil, errors.New("bad key")
	}
	return raw, nil
}

func randomHex(nBytes int) (string, error) {
	raw := make([]byte, nBytes)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw), nil
}

// caller is who is asking. On failure it has already answered.
func (s *server) caller(w http.ResponseWriter, r *http.Request) (string, bool) {
	h := r.Header.Get("Authorization")
	if len(h) < 8 || !strings.EqualFold(h[:7], "Bearer ") {
		fail(w, http.StatusUnauthorized, "not_signed_in")
		return "", false
	}
	user, err := s.ident.UserID(r.Context(), strings.TrimSpace(h[7:]))
	switch {
	case errors.Is(err, errNotSignedIn):
		fail(w, http.StatusUnauthorized, "not_signed_in")
		return "", false
	case err != nil || user == "":
		// We could not find out who this is. Never let that pass as a yes.
		s.log.Printf("[signin] identity: %v", err)
		fail(w, http.StatusServiceUnavailable, "identity_unavailable")
		return "", false
	}
	return user, true
}

func (s *server) limited(w http.ResponseWriter, l *limiter, user string) bool {
	if l.allow(user, s.now()) {
		return false
	}
	w.Header().Set("Retry-After", "60")
	fail(w, http.StatusTooManyRequests, "too_many_requests")
	return true
}

func (s *server) host(label string) string { return label + "." + s.zone }

// ── POST /box/grant ─────────────────────────────────────────────────

func (s *server) handleGrant(w http.ResponseWriter, r *http.Request) {
	user, ok := s.caller(w, r)
	if !ok {
		return
	}
	if s.limited(w, s.grantLimit, user) {
		return
	}
	body, ok := readBody(w, r)
	if !ok {
		return
	}
	var in struct {
		BoxID     string `json:"boxId"`
		ClientKey string `json:"clientKey"`
	}
	if !decode(w, body, &in) {
		return
	}
	// Checked before the box is looked up, so a 400 says nothing about any box.
	clientKey, err := decodeKey(in.ClientKey, 32)
	if err != nil {
		fail(w, http.StatusBadRequest, "bad_client_key")
		return
	}
	now := s.now()
	var acc store.Access
	var may bool
	s.store.View(func(tx *store.Tx) { acc, may = tx.BoxForCaller(user, in.BoxID, now.Unix()) })
	if !may {
		notFound(w)
		return
	}
	g := Grant{
		BoxID: acc.Box.BoxID, Label: acc.Box.Label, UserID: user, Role: acc.Role, ShareID: acc.ShareID,
		ClientKey: b64.EncodeToString(clientKey),
		IssuedAt:  now.Unix(), ExpiresAt: now.Add(grantLifetime).Unix(),
	}
	token, err := signGrant(s.grantKey, g)
	if err != nil {
		fail(w, http.StatusInternalServerError, "internal")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"name": s.host(acc.Box.Label), "boxPublicKey": acc.Box.PublicKey, "grant": token, "expiresAt": g.ExpiresAt,
	})
}

// ── POST /boxes (pair) ──────────────────────────────────────────────

// pairProofText is what the box signs, next to the owner, to say "pair me".
// Without it a signed-in user could register a box id they do not hold.
func pairProofText(boxID, publicKey, signKey, unix, nonce string) []byte {
	return []byte(strings.Join([]string{pairProofDomain, boxID, publicKey, signKey, unix, nonce}, "\n"))
}

type pairRequest struct {
	BoxID     string `json:"boxId"`
	PublicKey string `json:"publicKey"`
	SignKey   string `json:"signKey"`
	Proof     struct {
		Time      int64  `json:"time"`
		Nonce     string `json:"nonce"`
		Signature string `json:"signature"`
	} `json:"proof"`
}

func (s *server) handlePair(w http.ResponseWriter, r *http.Request) {
	user, ok := s.caller(w, r)
	if !ok {
		return
	}
	if s.limited(w, s.pairLimit, user) {
		return
	}
	body, ok := readBody(w, r)
	if !ok {
		return
	}
	var in pairRequest
	if !decode(w, body, &in) {
		return
	}
	pub, errPub := decodeKey(in.PublicKey, 32)
	sign, errSign := decodeKey(in.SignKey, ed25519.PublicKeySize)
	sig, errSig := decodeKey(in.Proof.Signature, ed25519.SignatureSize)
	if !validID(in.BoxID) || errPub != nil || errSign != nil || errSig != nil || len(in.Proof.Nonce) < 16 || len(in.Proof.Nonce) > 128 {
		fail(w, http.StatusBadRequest, "bad_request")
		return
	}
	now := s.now()
	at := time.Unix(in.Proof.Time, 0)
	text := pairProofText(in.BoxID, in.PublicKey, in.SignKey, strconv.FormatInt(in.Proof.Time, 10), in.Proof.Nonce)
	if !ed25519.Verify(ed25519.PublicKey(sign), text, sig) || at.Before(now.Add(-pairProofWindow)) || at.After(now.Add(pairProofWindow)) {
		fail(w, http.StatusForbidden, "bad_pair_proof")
		return
	}
	if !s.nonces.fresh("pair:"+in.BoxID, in.Proof.Nonce, now) {
		fail(w, http.StatusConflict, "replay")
		return
	}

	unlock := s.locks.lock(in.BoxID)
	defer unlock()

	var state store.PairState
	var tomb store.Box
	s.store.View(func(tx *store.Tx) {
		state, tomb = tx.PairStateFor(user, in.BoxID, now.Unix(), int64(pairQuiet/time.Second))
	})
	switch state {
	case store.PairTaken:
		notFound(w) // someone else's box: the same nothing as everywhere
		return
	case store.PairMine:
		fail(w, http.StatusConflict, "already_paired")
		return
	case store.PairTombstone:
		if tomb.CleanupPending {
			s.cleanupBox(r.Context(), tomb)
		}
		w.Header().Set("Retry-After", strconv.Itoa(int(pairQuiet/time.Second)))
		fail(w, http.StatusConflict, "box_recently_removed")
		return
	}

	label, err := randomHex(16) // 128 random bits; never derived from the box id
	if err != nil {
		fail(w, http.StatusInternalServerError, "internal")
		return
	}
	nameTail, _ := randomHex(8)
	rotationID, err := randomHex(16)
	if err != nil || nameTail == "" {
		fail(w, http.StatusInternalServerError, "internal")
		return
	}
	host := s.host(label)
	ctx := r.Context()

	tunnelID, token, err := s.prov.CreateTunnel(ctx, "yaver-box-"+nameTail)
	undo := func(recordID string) {
		// Detached from the request: the caller going away must not leave a
		// tunnel behind.
		bg, cancel := context.WithTimeout(context.Background(), 2*providerTimeout)
		defer cancel()
		if recordID != "" {
			if e := s.prov.DeleteDNSName(bg, recordID); e != nil && !errors.Is(e, errProviderGone) {
				s.log.Printf("[signin] pair undo: name not deleted: %v", e)
			}
		}
		if tunnelID != "" {
			if e := s.prov.DeleteTunnel(bg, tunnelID); e != nil && !errors.Is(e, errProviderGone) {
				s.log.Printf("[signin] pair undo: tunnel not deleted, needs a manual look: %v", e)
			}
		}
	}
	if err != nil {
		undo("")
		s.providerFailed(w, "create tunnel", err)
		return
	}
	if err := s.prov.SetIngress(ctx, tunnelID, host, s.boxPort); err != nil {
		undo("")
		s.providerFailed(w, "set ingress", err)
		return
	}
	recordID, err := s.prov.CreateDNSName(ctx, host, tunnelID)
	if err != nil {
		undo("")
		s.providerFailed(w, "create name", err)
		return
	}
	// A box id that was removed long ago may still be on the Worker's list.
	if err := s.prov.RemoveClosed(ctx, store.ClosedBox, in.BoxID); err != nil {
		undo(recordID)
		s.providerFailed(w, "open closed list", err)
		return
	}
	sealed, err := sealTo(pub, in.BoxID, []byte(token))
	if err != nil {
		undo(recordID)
		fail(w, http.StatusBadRequest, "bad_request")
		return
	}
	box := store.Box{
		BoxID: in.BoxID, OwnerID: user,
		PublicKey: b64.EncodeToString(pub), SignKey: b64.EncodeToString(sign),
		TunnelID: tunnelID, DNSRecordID: recordID, Label: label, CreatedAt: now.Unix(),
	}
	err = s.store.Update(func(tx *store.Tx) error {
		if err := tx.InsertBox(box); err != nil {
			return err
		}
		// Also queued, so a box that never saw this answer can still fetch it.
		tx.QueueToken(box.BoxID, store.QueuedToken{RotationID: rotationID, Sealed: sealed, CreatedAt: now.Unix(), Initial: true})
		return nil
	})
	if err != nil {
		undo(recordID)
		s.storeFailed(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"boxId": box.BoxID, "name": host, "sealedTunnelToken": sealed, "rotationId": rotationID,
	})
}

func (s *server) providerFailed(w http.ResponseWriter, what string, err error) {
	s.log.Printf("[signin] provider: %s: %v", what, err)
	writeJSON(w, http.StatusBadGateway, map[string]any{"error": "provider_failed", "step": what})
}

// ── GET /boxes, GET /shares ─────────────────────────────────────────

type shareView struct {
	ShareID     string `json:"shareId"`
	BoxID       string `json:"boxId"`
	GuestUserID string `json:"guestUserId,omitempty"`
	ExpiresAt   int64  `json:"expiresAt"`
}

func (s *server) handleListBoxes(w http.ResponseWriter, r *http.Request) {
	user, ok := s.caller(w, r)
	if !ok {
		return
	}
	type boxView struct {
		BoxID     string      `json:"boxId"`
		CreatedAt int64       `json:"createdAt"`
		Shares    []shareView `json:"shares"`
	}
	out := []boxView{}
	s.store.View(func(tx *store.Tx) {
		for _, b := range tx.BoxesOwnedBy(user) {
			v := boxView{BoxID: b.BoxID, CreatedAt: b.CreatedAt, Shares: []shareView{}}
			shares, _ := tx.SharesForOwner(user, b.BoxID)
			for _, sh := range shares {
				v.Shares = append(v.Shares, shareView{ShareID: sh.ShareID, BoxID: sh.BoxID, GuestUserID: sh.GuestUserID, ExpiresAt: sh.ExpiresAt})
			}
			out = append(out, v)
		}
	})
	// No name, label or tunnel id here: a name is handed out only in a grant.
	writeJSON(w, http.StatusOK, map[string]any{"boxes": out})
}

func (s *server) handleListShares(w http.ResponseWriter, r *http.Request) {
	user, ok := s.caller(w, r)
	if !ok {
		return
	}
	out := []shareView{}
	s.store.View(func(tx *store.Tx) {
		for _, sh := range tx.SharesForGuest(user, s.now().Unix()) {
			out = append(out, shareView{ShareID: sh.ShareID, BoxID: sh.BoxID, ExpiresAt: sh.ExpiresAt})
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"shares": out})
}

// ── shares ──────────────────────────────────────────────────────────

func (s *server) handleShare(w http.ResponseWriter, r *http.Request) {
	user, ok := s.caller(w, r)
	if !ok {
		return
	}
	body, ok := readBody(w, r)
	if !ok {
		return
	}
	var in struct {
		GuestUserID string `json:"guestUserId"`
		ExpiresAt   int64  `json:"expiresAt"`
	}
	if !decode(w, body, &in) {
		return
	}
	now := s.now()
	if in.GuestUserID == "" || len(in.GuestUserID) > 256 || in.GuestUserID == user || in.ExpiresAt < 0 || (in.ExpiresAt != 0 && in.ExpiresAt <= now.Unix()) {
		fail(w, http.StatusBadRequest, "bad_request")
		return
	}
	shareID, err := randomHex(16)
	if err != nil {
		fail(w, http.StatusInternalServerError, "internal")
		return
	}
	sh := store.Share{ShareID: shareID, BoxID: r.PathValue("boxId"), GuestUserID: in.GuestUserID, ExpiresAt: in.ExpiresAt, CreatedAt: now.Unix()}
	err = s.store.Update(func(tx *store.Tx) error { return tx.AddShare(user, sh) })
	switch {
	case errors.Is(err, store.ErrNotFound):
		notFound(w)
	case errors.Is(err, store.ErrFull):
		fail(w, http.StatusConflict, "too_many_shares")
	case err != nil:
		s.storeFailed(w, err)
	default:
		writeJSON(w, http.StatusCreated, shareView{ShareID: sh.ShareID, BoxID: sh.BoxID, GuestUserID: sh.GuestUserID, ExpiresAt: sh.ExpiresAt})
	}
}

func (s *server) handleRemoveShare(w http.ResponseWriter, r *http.Request) {
	user, ok := s.caller(w, r)
	if !ok {
		return
	}
	shareID := r.PathValue("shareId")
	// First here: from this line on no grant is issued for the share.
	err := s.store.Update(func(tx *store.Tx) error {
		return tx.RemoveShare(user, r.PathValue("boxId"), shareID, s.now().Unix())
	})
	if errors.Is(err, store.ErrNotFound) {
		notFound(w)
		return
	}
	if err != nil {
		s.storeFailed(w, err)
		return
	}
	// Then the Worker's list, so grants already out stop working.
	synced := s.syncClosed(r.Context(), store.ClosedShare, shareID)
	status := http.StatusOK
	if !synced {
		status = http.StatusAccepted // removed here; the Worker's list is retried
	}
	// NOT YET: the signed "close share" message to the box (5.3 step 3).
	// Until the box side exists, the box's own 30 second check ends it.
	writeJSON(w, status, map[string]any{"removed": true, "closedListSynced": synced})
}

// syncClosed writes one closed-list entry at the provider and remembers that
// it got there.
func (s *server) syncClosed(ctx context.Context, kind, id string) bool {
	if err := s.prov.WriteClosed(ctx, kind, id); err != nil {
		s.log.Printf("[signin] closed list: %s not written yet: %v", kind, err)
		return false
	}
	if err := s.store.Update(func(tx *store.Tx) error { tx.MarkClosedSynced(kind, id); return nil }); err != nil {
		s.log.Printf("[signin] store: %v", err)
	}
	return true
}

// ── removing and rotating a box ─────────────────────────────────────

func (s *server) handleRemoveBox(w http.ResponseWriter, r *http.Request) {
	user, ok := s.caller(w, r)
	if !ok {
		return
	}
	boxID := r.PathValue("boxId")
	unlock := s.locks.lock(boxID)
	defer unlock()
	var box store.Box
	// First here: no grant, no share, no queued token from this line on.
	err := s.store.Update(func(tx *store.Tx) error {
		var err error
		box, err = tx.CloseBox(user, boxID, s.now().Unix())
		return err
	})
	if errors.Is(err, store.ErrNotFound) {
		notFound(w)
		return
	}
	if err != nil {
		s.storeFailed(w, err)
		return
	}
	synced, deleted := s.cleanupBox(r.Context(), box)
	status := http.StatusOK
	if !synced || !deleted {
		status = http.StatusAccepted // closed here; the rest is retried
	}
	writeJSON(w, status, map[string]any{"removed": true, "closedListSynced": synced, "tunnelDeleted": deleted})
}

// cleanupBox closes a removed box at the provider: the Worker's list first,
// then the tunnel (with its connections), then the name.
func (s *server) cleanupBox(ctx context.Context, box store.Box) (synced, deleted bool) {
	synced = s.syncClosed(ctx, store.ClosedBox, box.BoxID)
	deleted = true
	if box.TunnelID != "" {
		if err := s.prov.DeleteTunnel(ctx, box.TunnelID); err != nil && !errors.Is(err, errProviderGone) {
			s.log.Printf("[signin] remove box: tunnel not deleted yet: %v", err)
			deleted = false
		}
	}
	if box.DNSRecordID != "" {
		if err := s.prov.DeleteDNSName(ctx, box.DNSRecordID); err != nil && !errors.Is(err, errProviderGone) {
			s.log.Printf("[signin] remove box: name not deleted yet: %v", err)
			deleted = false
		}
	}
	if deleted {
		if err := s.store.Update(func(tx *store.Tx) error { tx.MarkCleanupDone(box.BoxID); return nil }); err != nil {
			s.log.Printf("[signin] store: %v", err)
		}
	}
	return synced, deleted
}

// reconcile retries what a removal could not finish at the provider. It runs
// on a timer; nothing a user is allowed to do waits for it.
func (s *server) reconcile(ctx context.Context) {
	var boxes []store.Box
	s.store.View(func(tx *store.Tx) { boxes = tx.BoxesPendingCleanup() })
	for _, b := range boxes {
		s.cleanupBox(ctx, b) // writes the box's closed-list entry too
	}
	var left []store.ClosedEntry
	s.store.View(func(tx *store.Tx) { left = tx.UnsyncedClosed() })
	for _, e := range left {
		s.syncClosed(ctx, e.Kind, e.ID)
	}
}

func (s *server) handleRotate(w http.ResponseWriter, r *http.Request) {
	user, ok := s.caller(w, r)
	if !ok {
		return
	}
	if s.limited(w, s.pairLimit, user) {
		return
	}
	boxID := r.PathValue("boxId")
	unlock := s.locks.lock(boxID)
	defer unlock()
	var box store.Box
	var mine bool
	s.store.View(func(tx *store.Tx) { box, mine = tx.BoxForOwner(user, boxID) })
	if !mine {
		notFound(w)
		return
	}
	pub, err := decodeKey(box.PublicKey, 32)
	rotationID, err2 := randomHex(16)
	if err != nil || err2 != nil {
		fail(w, http.StatusInternalServerError, "internal")
		return
	}
	token, err := s.prov.RotateSecret(r.Context(), box.TunnelID)
	if err != nil {
		s.providerFailed(w, "rotate secret", err)
		return
	}
	sealed, err := sealTo(pub, box.BoxID, []byte(token))
	if err != nil {
		fail(w, http.StatusInternalServerError, "internal")
		return
	}
	err = s.store.Update(func(tx *store.Tx) error {
		if _, still := tx.BoxForOwner(user, boxID); !still {
			return store.ErrNotFound
		}
		tx.QueueToken(boxID, store.QueuedToken{RotationID: rotationID, Sealed: sealed, CreatedAt: s.now().Unix()})
		return nil
	})
	if err != nil {
		// The secret is rotated but the new token is not queued. Say so: the
		// owner rotates again, which makes and queues a fresh one.
		s.log.Printf("[signin] rotate: secret rotated but token not queued: %v", err)
		fail(w, http.StatusInternalServerError, "rotation_not_queued")
		return
	}
	// The box fetches it with its own key, outside the tunnel.
	writeJSON(w, http.StatusAccepted, map[string]any{"rotationId": rotationID, "queued": true})
}

// keyedLock serialises work on one box id without holding up the others.
type keyedLock struct {
	mu sync.Mutex
	m  map[string]*lockEntry
}

type lockEntry struct {
	mu sync.Mutex
	n  int
}

func (k *keyedLock) lock(key string) (unlock func()) {
	k.mu.Lock()
	if k.m == nil {
		k.m = map[string]*lockEntry{}
	}
	e := k.m[key]
	if e == nil {
		e = &lockEntry{}
		k.m[key] = e
	}
	e.n++
	k.mu.Unlock()
	e.mu.Lock()
	return func() {
		e.mu.Unlock()
		k.mu.Lock()
		if e.n--; e.n == 0 {
			delete(k.m, key)
		}
		k.mu.Unlock()
	}
}
