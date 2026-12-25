package main

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"
)

func TestBoxSignedRouteRefusesAWrongKeyAndAReplay(t *testing.T) {
	h := newHarness(t)
	box := h.pair("token-alice", "box-alice-0001")
	other := h.pair("token-bob", "box-bob-00001")
	const path = "/box/self/tunnel-token"

	h.want(h.boxDo(box, "GET", path, nil), http.StatusOK)

	// Another box's key under this box's id; a made-up box; no signature;
	// a user's sign-in instead of a box signature. All the same nothing.
	wrong := &testBox{id: box.id, sign: other.sign, key: other.key}
	ghost := newTestBox(t, "box-never-was-05")
	unsigned := box.headers("GET", path, nil, h.clock.now())
	delete(unsigned, "X-Yaver-Box-Signature")
	otherPath := box.headers("GET", "/box/self/other", nil, h.clock.now())
	sameNothing(t, map[string]reply{
		"wrong key":               h.boxDo(wrong, "GET", path, nil),
		"unknown box":             h.boxDo(ghost, "GET", path, nil),
		"no signature":            h.do("GET", path, "", nil, unsigned),
		"signed for another path": h.do("GET", path, "", nil, otherPath),
		"a user's sign-in":        h.do("GET", path, "token-alice", nil, nil),
		"grant for unknown id":    h.grant("token-alice", "box-never-was-05"),
	})

	// The same signed request twice: the second is a replay.
	once := box.headers("GET", path, nil, h.clock.now())
	h.want(h.do("GET", path, "", nil, once), http.StatusOK)
	r := h.want(h.do("GET", path, "", nil, once), http.StatusConflict)
	if r.json(t)["error"] != "replay" {
		t.Fatalf("answer: %s", r.body)
	}

	// Signed long ago, or with a clock far ahead.
	for _, at := range []time.Time{h.clock.now().Add(-2 * time.Minute), h.clock.now().Add(2 * time.Minute)} {
		stale := h.want(h.do("GET", path, "", nil, box.headers("GET", path, nil, at)), http.StatusUnauthorized).json(t)
		if stale["error"] != "stale_request" || stale["serverTime"] == nil {
			t.Fatalf("answer: %v", stale)
		}
	}

	// A signature covers the body: the same headers with another body fail.
	body, _ := json.Marshal(map[string]any{"shareId": "aaaa"})
	signed := box.headers("POST", "/box/self/share-active", body, h.clock.now())
	swapped, _ := json.Marshal(map[string]any{"shareId": "bbbb"})
	h.want(h.do("POST", "/box/self/share-active", "", swapped, signed), http.StatusNotFound)
	h.want(h.do("POST", "/box/self/share-active", "", body, signed), http.StatusOK)
}

func TestBoxSignedRequestFromBeforeARestartIsRefused(t *testing.T) {
	h := newHarness(t)
	box := h.pair("token-alice", "box-alice-0001")
	const path = "/box/self/tunnel-token"
	captured := box.headers("GET", path, nil, h.clock.now())
	h.want(h.do("GET", path, "", nil, captured), http.StatusOK)

	h.clock.add(10 * time.Second)
	again := newHarnessAt(t, h.dataFile) // the nonce table is gone with the old process
	again.clock.t = h.clock.now()
	again.srv.startedAt = again.clock.now()
	again.want(again.do("GET", path, "", nil, captured), http.StatusUnauthorized)
	again.want(again.boxDo(box, "GET", path, nil), http.StatusOK) // a fresh one is fine
}

func TestBoxAsksWhetherAShareIsStillActive(t *testing.T) {
	h := newHarness(t)
	box := h.pair("token-alice", "box-alice-0001")
	other := h.pair("token-bob", "box-bob-00001")
	mine := h.share("token-alice", "box-alice-0001", "user-carol", h.clock.now().Add(time.Hour).Unix())
	theirs := h.share("token-bob", "box-bob-00001", "user-carol", 0)

	ask := func(b *testBox, shareID string) bool {
		t.Helper()
		out := h.want(h.boxDo(b, "POST", "/box/self/share-active", map[string]any{"shareId": shareID}), http.StatusOK).json(t)
		return out["active"] == true
	}
	if !ask(box, mine) || !ask(other, theirs) {
		t.Fatalf("a live share was reported inactive")
	}
	// A box learns nothing about another box's share.
	if ask(box, theirs) || ask(other, mine) || ask(box, "no-such-share") {
		t.Fatalf("a box was told that a share that is not its own is active")
	}
	h.clock.add(2 * time.Hour)
	if ask(box, mine) {
		t.Fatalf("an expired share was reported active")
	}
	h.want(h.do("DELETE", "/boxes/box-bob-00001/shares/"+theirs, "token-bob", nil, nil), http.StatusOK)
	if ask(other, theirs) {
		t.Fatalf("a removed share was reported active")
	}
}

func TestRotationEndToEnd(t *testing.T) {
	h := newHarness(t)
	box := newTestBox(t, "box-alice-0001")
	paired := h.want(h.do("POST", "/boxes", "token-alice", box.pairBody(h.clock.now()), nil), http.StatusCreated).json(t)
	rec := h.boxRecord(box.id)
	firstSecret := h.cf.tunnel(rec.TunnelID).Secret

	// The first token is also queued, for a box that missed the pairing answer.
	first := h.want(h.boxDo(box, "GET", "/box/self/tunnel-token", nil), http.StatusOK).json(t)
	pending := first["pending"].(map[string]any)
	if pending["rotationId"] != paired["rotationId"] || pending["sealed"] != paired["sealedTunnelToken"] {
		t.Fatalf("queued first token %v, pairing answered %v", pending, paired)
	}
	h.want(h.boxDo(box, "POST", "/box/self/tunnel-token/confirm", map[string]any{"rotationId": pending["rotationId"]}), http.StatusOK)
	if n := h.cf.tunnel(rec.TunnelID).Cleaned; n != 0 {
		t.Fatalf("confirming the first token cleaned connections %d times", n)
	}
	if none := h.boxDo(box, "GET", "/box/self/tunnel-token", nil).json(t); none["pending"] != nil {
		t.Fatalf("still pending after confirm: %v", none)
	}

	// 1+2: the owner is not at the box. Sign-in rotates and queues.
	rot := h.want(h.do("POST", "/boxes/"+box.id+"/rotate", "token-alice", nil, nil), http.StatusAccepted).json(t)
	newSecret := h.cf.tunnel(rec.TunnelID).Secret
	if newSecret == firstSecret {
		t.Fatalf("the secret at the provider did not change")
	}
	// 3: the box fetches with its own key, no user token, not over the tunnel.
	got := h.want(h.boxDo(box, "GET", "/box/self/tunnel-token", nil), http.StatusOK).json(t)["pending"].(map[string]any)
	if got["rotationId"] != rot["rotationId"] {
		t.Fatalf("pending %v, rotation %v", got, rot)
	}
	plain, err := openSealed(box.key, box.id, got["sealed"].(string))
	if err != nil {
		t.Fatalf("the box cannot open the rotated token: %v", err)
	}
	if string(plain) != h.cf.token(rec.TunnelID) {
		t.Fatalf("the rotated token is not the tunnel's current token")
	}
	// A box that was off gets the same queued token later.
	h.clock.add(time.Hour)
	later := h.boxDo(box, "GET", "/box/self/tunnel-token", nil).json(t)["pending"].(map[string]any)
	if later["sealed"] != got["sealed"] {
		t.Fatalf("the queued token changed while the box was off")
	}
	// Another box cannot take it or confirm it.
	other := h.pair("token-bob", "box-bob-00001")
	h.want(h.boxDo(other, "POST", "/box/self/tunnel-token/confirm", map[string]any{"rotationId": "ffff"}), http.StatusConflict)
	h.want(h.boxDo(other, "POST", "/box/self/tunnel-token/confirm", map[string]any{"rotationId": rot["rotationId"]}), http.StatusConflict)
	// 4: the box confirms; sign-in cleans up the old connections.
	done := h.want(h.boxDo(box, "POST", "/box/self/tunnel-token/confirm", map[string]any{"rotationId": rot["rotationId"]}), http.StatusOK).json(t)
	if done["confirmed"] != true || done["oldConnectionsCleaned"] != true {
		t.Fatalf("confirm answered %v", done)
	}
	if n := h.cf.tunnel(rec.TunnelID).Cleaned; n != 1 {
		t.Fatalf("old connections cleaned %d times, want 1", n)
	}
	if none := h.boxDo(box, "GET", "/box/self/tunnel-token", nil).json(t); none["pending"] != nil {
		t.Fatalf("still pending after confirm: %v", none)
	}
	h.want(h.boxDo(box, "POST", "/box/self/tunnel-token/confirm", map[string]any{"rotationId": rot["rotationId"]}), http.StatusConflict)
	// Grants were never interrupted: same box, same name.
	h.want(h.grant("token-alice", box.id), http.StatusOK)
	if h.boxRecord(box.id).Label != rec.Label {
		t.Fatalf("rotation changed the box's name")
	}
}
