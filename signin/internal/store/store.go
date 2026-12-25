// Package store holds the coordination service's records: boxes, shares,
// queued sealed tunnel tokens and the closed list.
//
// STAGE 1 ONLY. The one implementation here is a JSON file guarded by a mutex
// and written with an atomic rename. It survives a restart and needs nothing
// installed, and that is all it is good for: one process, the whole state in
// memory, the whole file rewritten on every change. Replace it with a real
// database before production. The Store interface is the seam.
//
// The rule this package exists to enforce: one user never sees another user's
// row. The record maps are unexported and there is no "get by id" for a user
// caller. A handler can only reach a box through BoxForOwner or BoxForCaller,
// which answer "not found" for a box that is someone else's, removed, or was
// never there, without saying which. Routes a box calls with its own device
// key use the ...ForDevice accessors, which are named so that a reader sees at
// once that no user was checked.
package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
)

const (
	RoleOwner = "owner"
	RoleGuest = "guest"

	ClosedBox   = "box"
	ClosedShare = "share"

	// MaxSharesPerBox mirrors backend/convex/boxPolicy.ts.
	MaxSharesPerBox = 20
)

var (
	ErrExists   = errors.New("store: record exists")
	ErrNotFound = errors.New("store: not found")
	ErrFull     = errors.New("store: too many shares")
)

// Box is one paired box. Label is the random DNS label; it is never the box id
// and is handed out only inside a grant.
type Box struct {
	BoxID       string `json:"boxId"`
	OwnerID     string `json:"ownerId"`
	PublicKey   string `json:"publicKey"` // X25519, base64url
	SignKey     string `json:"signKey"`   // Ed25519 device key, base64url
	TunnelID    string `json:"tunnelId"`
	DNSRecordID string `json:"dnsRecordId"`
	Label       string `json:"label"`
	Closed      bool   `json:"closed"`
	// CleanupPending: the box is closed here, but deleting its tunnel or name
	// at the provider has not succeeded yet. Reconcile retries it.
	CleanupPending bool  `json:"cleanupPending,omitempty"`
	CreatedAt      int64 `json:"createdAt"`
	ClosedAt       int64 `json:"closedAt,omitempty"`
}

type Share struct {
	ShareID     string `json:"shareId"`
	BoxID       string `json:"boxId"`
	GuestUserID string `json:"guestUserId"`
	ExpiresAt   int64  `json:"expiresAt"` // unix seconds, 0 = no end
	Removed     bool   `json:"removed"`
	CreatedAt   int64  `json:"createdAt"`
}

// QueuedToken is a tunnel token sealed to the box's public key. The service
// cannot read it back.
type QueuedToken struct {
	RotationID string `json:"rotationId"`
	Sealed     string `json:"sealed"`
	// Initial: the token made at pairing, not by a rotation. Confirming it
	// must not clean connections; there are no old ones.
	Initial   bool  `json:"initial,omitempty"`
	CreatedAt int64 `json:"createdAt"`
}

// ClosedEntry is one line of the closed list the Worker reads. Synced says
// whether the provider has it.
type ClosedEntry struct {
	Kind   string `json:"kind"`
	ID     string `json:"id"`
	At     int64  `json:"at"`
	Synced bool   `json:"synced"`
}

// Access is what BoxForCaller answers: the box and how the caller holds it.
type Access struct {
	Box     Box
	Role    string
	ShareID string
}

type state struct {
	Boxes  map[string]*Box          `json:"boxes"`
	Shares map[string]*Share        `json:"shares"`
	Tokens map[string][]QueuedToken `json:"tokens"`
	Closed map[string]*ClosedEntry  `json:"closed"`
}

func newState() *state {
	return &state{
		Boxes:  map[string]*Box{},
		Shares: map[string]*Share{},
		Tokens: map[string][]QueuedToken{},
		Closed: map[string]*ClosedEntry{},
	}
}

// Tx is the only way to the records.
type Tx struct{ s *state }

// Store is the seam for the real database.
type Store interface {
	// View runs fn on a consistent snapshot.
	View(fn func(tx *Tx))
	// Update runs fn and keeps its changes only if fn returns nil and the
	// result was written durably. Otherwise nothing changes.
	Update(fn func(tx *Tx) error) error
}

// ── access for a signed-in user ─────────────────────────────────────

func shareActive(sh *Share, now int64) bool {
	if sh.Removed {
		return false
	}
	return sh.ExpiresAt == 0 || now < sh.ExpiresAt
}

// BoxForOwner: the box, if the caller owns it and it is not removed.
func (tx *Tx) BoxForOwner(caller, boxID string) (Box, bool) {
	b, ok := tx.s.Boxes[boxID]
	if !ok || caller == "" {
		return Box{}, false
	}
	if b.Closed {
		return Box{}, false
	}
	if b.OwnerID != caller {
		return Box{}, false
	}
	return *b, true
}

// BoxForCaller: the box, if the caller owns it or holds an active share for
// it. Every failure is the same false.
func (tx *Tx) BoxForCaller(caller, boxID string, now int64) (Access, bool) {
	if b, ok := tx.BoxForOwner(caller, boxID); ok {
		return Access{Box: b, Role: RoleOwner}, true
	}
	b, ok := tx.s.Boxes[boxID]
	if !ok || caller == "" || b.Closed {
		return Access{}, false
	}
	for _, sh := range tx.s.Shares {
		if sh.BoxID != boxID || sh.GuestUserID != caller {
			continue
		}
		if !shareActive(sh, now) {
			continue
		}
		return Access{Box: *b, Role: RoleGuest, ShareID: sh.ShareID}, true
	}
	return Access{}, false
}

// BoxesOwnedBy lists the caller's own boxes that are not removed.
func (tx *Tx) BoxesOwnedBy(caller string) []Box {
	var out []Box
	for _, b := range tx.s.Boxes {
		if b.Closed || caller == "" {
			continue
		}
		if b.OwnerID != caller {
			continue
		}
		out = append(out, *b)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].BoxID < out[j].BoxID })
	return out
}

// SharesForOwner lists the shares of a box the caller owns.
func (tx *Tx) SharesForOwner(caller, boxID string) ([]Share, bool) {
	if _, ok := tx.BoxForOwner(caller, boxID); !ok {
		return nil, false
	}
	var out []Share
	for _, sh := range tx.s.Shares {
		if sh.BoxID == boxID && !sh.Removed {
			out = append(out, *sh)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ShareID < out[j].ShareID })
	return out, true
}

// SharesForGuest lists the active shares the caller holds as a guest.
func (tx *Tx) SharesForGuest(caller string, now int64) []Share {
	var out []Share
	for _, sh := range tx.s.Shares {
		if caller == "" || sh.GuestUserID != caller || !shareActive(sh, now) {
			continue
		}
		if b, ok := tx.s.Boxes[sh.BoxID]; !ok || b.Closed {
			continue
		}
		out = append(out, *sh)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ShareID < out[j].ShareID })
	return out
}

// AddShare adds a share to a box the caller owns.
func (tx *Tx) AddShare(caller string, sh Share) error {
	if _, ok := tx.BoxForOwner(caller, sh.BoxID); !ok {
		return ErrNotFound
	}
	if _, dup := tx.s.Shares[sh.ShareID]; dup {
		return ErrExists
	}
	n := 0
	for _, other := range tx.s.Shares {
		if other.BoxID == sh.BoxID && !other.Removed {
			n++
		}
	}
	if n >= MaxSharesPerBox {
		return ErrFull
	}
	cp := sh
	cp.Removed = false
	tx.s.Shares[sh.ShareID] = &cp
	return nil
}

// RemoveShare marks a share of the caller's own box removed and puts it on the
// closed list (not yet synced). A share that is already removed, belongs to
// another box, or was never there is ErrNotFound.
func (tx *Tx) RemoveShare(caller, boxID, shareID string, now int64) error {
	if _, ok := tx.BoxForOwner(caller, boxID); !ok {
		return ErrNotFound
	}
	sh, ok := tx.s.Shares[shareID]
	if !ok || sh.BoxID != boxID || sh.Removed {
		return ErrNotFound
	}
	sh.Removed = true
	tx.addClosed(ClosedShare, shareID, now)
	return nil
}

// CloseBox marks the caller's own box removed: closed list entry, shares
// removed, queued tokens dropped. The record stays as a tombstone so the box
// can be told, at its next signed contact, that it has no owner.
func (tx *Tx) CloseBox(caller, boxID string, now int64) (Box, error) {
	if _, ok := tx.BoxForOwner(caller, boxID); !ok {
		return Box{}, ErrNotFound
	}
	b := tx.s.Boxes[boxID]
	b.Closed = true
	b.ClosedAt = now
	b.CleanupPending = true
	tx.addClosed(ClosedBox, boxID, now)
	for _, sh := range tx.s.Shares {
		if sh.BoxID == boxID {
			sh.Removed = true
		}
	}
	delete(tx.s.Tokens, boxID)
	return *b, nil
}

// ── pairing ─────────────────────────────────────────────────────────

// PairState says what a pairing request for this box id would meet.
type PairState int

const (
	PairFree      PairState = iota // no record, or a finished tombstone
	PairMine                       // the caller's own live box
	PairTaken                      // someone else's live box
	PairTombstone                  // removed; cleanup pending or old grants may still live
)

// PairStateFor: quiet is how long (seconds) a removed box id stays unusable,
// so that no grant issued before the removal is still valid when the id
// comes back.
func (tx *Tx) PairStateFor(caller, boxID string, now, quiet int64) (PairState, Box) {
	b, ok := tx.s.Boxes[boxID]
	switch {
	case !ok:
		return PairFree, Box{}
	case b.Closed && (b.CleanupPending || now-b.ClosedAt < quiet):
		return PairTombstone, *b
	case b.Closed:
		return PairFree, Box{}
	case b.OwnerID == caller:
		return PairMine, *b
	}
	return PairTaken, Box{}
}

// InsertBox stores a new box, replacing only a finished tombstone, and lifts a
// stale closed-list mark for that box id.
func (tx *Tx) InsertBox(b Box) error {
	if old, ok := tx.s.Boxes[b.BoxID]; ok && (!old.Closed || old.CleanupPending) {
		return ErrExists
	}
	for id, sh := range tx.s.Shares { // tombstone's shares go with it
		if sh.BoxID == b.BoxID {
			delete(tx.s.Shares, id)
		}
	}
	cp := b
	cp.Closed = false
	cp.CleanupPending = false
	tx.s.Boxes[b.BoxID] = &cp
	delete(tx.s.Tokens, b.BoxID)
	tx.DropClosed(ClosedBox, b.BoxID)
	return nil
}

// ── routes a box calls with its own device key (no user involved) ───

// BoxForDevice returns the record for a box id, closed or not. Only for
// requests already proven with that box's own signing key.
func (tx *Tx) BoxForDevice(boxID string) (Box, bool) {
	b, ok := tx.s.Boxes[boxID]
	if !ok {
		return Box{}, false
	}
	return *b, true
}

// ShareActiveForDevice: is this share of THIS box active now. A share of
// another box is false, the same as one that does not exist.
func (tx *Tx) ShareActiveForDevice(boxID, shareID string, now int64) bool {
	b, ok := tx.s.Boxes[boxID]
	if !ok || b.Closed {
		return false
	}
	sh, ok := tx.s.Shares[shareID]
	if !ok {
		return false
	}
	if sh.BoxID != boxID {
		return false
	}
	return shareActive(sh, now)
}

// QueueToken makes tok the one pending token of the box.
func (tx *Tx) QueueToken(boxID string, tok QueuedToken) {
	tx.s.Tokens[boxID] = []QueuedToken{tok}
}

// PendingToken is the newest queued token, if any.
func (tx *Tx) PendingToken(boxID string) (QueuedToken, bool) {
	q := tx.s.Tokens[boxID]
	if len(q) == 0 {
		return QueuedToken{}, false
	}
	return q[len(q)-1], true
}

// ConfirmToken drops the queue if rotationID is the pending one, and returns
// what was confirmed.
func (tx *Tx) ConfirmToken(boxID, rotationID string) (QueuedToken, bool) {
	tok, ok := tx.PendingToken(boxID)
	if !ok || tok.RotationID != rotationID {
		return QueuedToken{}, false
	}
	delete(tx.s.Tokens, boxID)
	return tok, true
}

// ── closed list and provider cleanup ────────────────────────────────

func closedKey(kind, id string) string { return kind + ":" + id }

func (tx *Tx) addClosed(kind, id string, now int64) {
	tx.s.Closed[closedKey(kind, id)] = &ClosedEntry{Kind: kind, ID: id, At: now}
}

// IsClosed reports whether kind:id is on the closed list.
func (tx *Tx) IsClosed(kind, id string) bool {
	_, ok := tx.s.Closed[closedKey(kind, id)]
	return ok
}

func (tx *Tx) UnsyncedClosed() []ClosedEntry {
	var out []ClosedEntry
	for _, e := range tx.s.Closed {
		if !e.Synced {
			out = append(out, *e)
		}
	}
	sort.Slice(out, func(i, j int) bool { return closedKey(out[i].Kind, out[i].ID) < closedKey(out[j].Kind, out[j].ID) })
	return out
}

func (tx *Tx) MarkClosedSynced(kind, id string) {
	if e, ok := tx.s.Closed[closedKey(kind, id)]; ok {
		e.Synced = true
	}
}

// DropClosed takes kind:id off the closed list (a box id paired again).
func (tx *Tx) DropClosed(kind, id string) { delete(tx.s.Closed, closedKey(kind, id)) }

func (tx *Tx) BoxesPendingCleanup() []Box {
	var out []Box
	for _, b := range tx.s.Boxes {
		if b.Closed && b.CleanupPending {
			out = append(out, *b)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].BoxID < out[j].BoxID })
	return out
}

func (tx *Tx) MarkCleanupDone(boxID string) {
	if b, ok := tx.s.Boxes[boxID]; ok && b.Closed {
		b.CleanupPending = false
		b.TunnelID = ""
		b.DNSRecordID = ""
	}
}

// ── the file implementation ─────────────────────────────────────────

type fileStore struct {
	mu   sync.Mutex
	path string
	s    *state
}

// OpenFile opens (or starts) the JSON file store at path.
func OpenFile(path string) (Store, error) {
	fs := &fileStore{path: path, s: newState()}
	raw, err := os.ReadFile(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		return fs, nil
	case err != nil:
		return nil, fmt.Errorf("store: read %s: %w", filepath.Base(path), err)
	}
	if err := json.Unmarshal(raw, fs.s); err != nil {
		// Never start empty over a file we cannot read: that would hand every
		// box id back to whoever pairs it first.
		return nil, fmt.Errorf("store: %s is not readable state: %w", filepath.Base(path), err)
	}
	fill(fs.s)
	return fs, nil
}

func fill(s *state) {
	if s.Boxes == nil {
		s.Boxes = map[string]*Box{}
	}
	if s.Shares == nil {
		s.Shares = map[string]*Share{}
	}
	if s.Tokens == nil {
		s.Tokens = map[string][]QueuedToken{}
	}
	if s.Closed == nil {
		s.Closed = map[string]*ClosedEntry{}
	}
}

func (fs *fileStore) View(fn func(tx *Tx)) {
	fs.mu.Lock()
	defer fs.mu.Unlock()
	fn(&Tx{s: fs.s})
}

func (fs *fileStore) Update(fn func(tx *Tx) error) error {
	fs.mu.Lock()
	defer fs.mu.Unlock()
	before, err := json.Marshal(fs.s)
	if err != nil {
		return err
	}
	work := newState()
	if err := json.Unmarshal(before, work); err != nil {
		return err
	}
	fill(work)
	if err := fn(&Tx{s: work}); err != nil {
		return err
	}
	after, err := json.Marshal(work)
	if err != nil {
		return err
	}
	if err := writeAtomic(fs.path, after); err != nil {
		return fmt.Errorf("store: write: %w", err)
	}
	fs.s = work
	return nil
}

func writeAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".signin-state-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	fail := func(err error) error {
		tmp.Close()
		os.Remove(name)
		return err
	}
	if err := tmp.Chmod(0o600); err != nil {
		return fail(err)
	}
	if _, err := tmp.Write(data); err != nil {
		return fail(err)
	}
	if err := tmp.Sync(); err != nil {
		return fail(err)
	}
	if err := tmp.Close(); err != nil {
		os.Remove(name)
		return err
	}
	if err := os.Rename(name, path); err != nil {
		os.Remove(name)
		return err
	}
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		d.Close()
	}
	return nil
}
