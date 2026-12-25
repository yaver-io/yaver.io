package main

import (
	"bytes"
	"crypto/ed25519"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"
)

// sameNothing fails unless every reply is the one 404: same status, the same
// bytes, the same headers (Date aside).
func sameNothing(t *testing.T, replies map[string]reply) {
	t.Helper()
	names := make([]string, 0, len(replies))
	for name := range replies {
		names = append(names, name)
	}
	sort.Strings(names)
	first := replies[names[0]]
	headers := func(r reply) string {
		var keys []string
		for k, v := range r.header {
			if k != "Date" {
				keys = append(keys, k+"="+strings.Join(v, ","))
			}
		}
		sort.Strings(keys)
		return strings.Join(keys, ";")
	}
	for _, name := range names {
		r := replies[name]
		if r.status != http.StatusNotFound {
			t.Errorf("%s: status %d, want 404 (body %s)", name, r.status, r.body)
		}
		if !bytes.Equal(r.body, first.body) {
			t.Errorf("%s: body %q differs from %s: %q", name, r.body, names[0], first.body)
		}
		if headers(r) != headers(first) {
			t.Errorf("%s: headers %q differ from %s: %q", name, headers(r), names[0], headers(first))
		}
	}
	if !bytes.Equal(first.body, notFoundBody) {
		t.Errorf("the 404 body is %q, want the fixed %q", first.body, notFoundBody)
	}
}

// The test section 2a asks for: user A with B's box id, an expired share, a
// removed box. Plus an unknown id, a removed share and an id that is not even
// well formed. All must be the same nothing.
func TestGrantRefusalsAreIndistinguishable(t *testing.T) {
	h := newHarness(t)
	h.pair("token-bob", "box-of-bob-0001")

	h.pair("token-bob", "box-shared-0002")
	h.share("token-bob", "box-shared-0002", "user-carol", h.clock.now().Add(time.Hour).Unix())
	h.want(h.grant("token-carol", "box-shared-0002"), http.StatusOK) // works while the share is live
	h.clock.add(2 * time.Hour)                                       // ...and then it has expired

	h.pair("token-bob", "box-unshared-03")
	gone := h.share("token-bob", "box-unshared-03", "user-carol", 0)
	h.want(h.grant("token-carol", "box-unshared-03"), http.StatusOK)
	h.want(h.do("DELETE", "/boxes/box-unshared-03/shares/"+gone, "token-bob", nil, nil), http.StatusOK)

	h.pair("token-alice", "box-removed-004")
	h.want(h.grant("token-alice", "box-removed-004"), http.StatusOK)
	h.want(h.do("DELETE", "/boxes/box-removed-004", "token-alice", nil, nil), http.StatusOK)

	sameNothing(t, map[string]reply{
		"A with B's box id":      h.grant("token-alice", "box-of-bob-0001"),
		"expired share":          h.grant("token-carol", "box-shared-0002"),
		"removed share":          h.grant("token-carol", "box-unshared-03"),
		"removed box, its owner": h.grant("token-alice", "box-removed-004"),
		"unknown id":             h.grant("token-alice", "box-never-was-05"),
		"id that is not an id":   h.grant("token-alice", "../../etc"),
		"empty id":               h.grant("token-alice", ""),
		"guest of another box":   h.grant("token-carol", "box-of-bob-0001"),
	})
}

var labelPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)

func TestGrantForOwnerAndGuest(t *testing.T) {
	h := newHarness(t)
	box := h.pair("token-alice", "box-alice-0001")
	shareID := h.share("token-alice", "box-alice-0001", "user-bob", h.clock.now().Add(time.Hour).Unix())

	check := func(token, user, role, wantShare string) {
		t.Helper()
		ck := clientKey(t)
		out := h.want(h.do("POST", "/box/grant", token, map[string]any{"boxId": "box-alice-0001", "clientKey": ck}, nil), http.StatusOK).json(t)
		g, err := verifyGrant(out["grant"].(string), []ed25519.PublicKey{h.pub}, h.clock.now())
		if err != nil {
			t.Fatalf("%s grant does not verify: %v", role, err)
		}
		if g.Role != role || g.UserID != user || g.ShareID != wantShare || g.BoxID != "box-alice-0001" || g.ClientKey != ck {
			t.Fatalf("%s grant: %+v", role, g)
		}
		if g.ExpiresAt-g.IssuedAt != 300 || g.IssuedAt != h.clock.now().Unix() {
			t.Fatalf("lifetime is %d s from %d, want 300 from now", g.ExpiresAt-g.IssuedAt, g.IssuedAt)
		}
		if !labelPattern.MatchString(g.Label) || strings.Contains(g.Label, "alice") {
			t.Fatalf("label %q is not 128 random bits in hex", g.Label)
		}
		if out["name"] != g.Label+"."+testZone {
			t.Fatalf("name %v does not match label %s", out["name"], g.Label)
		}
		if out["boxPublicKey"] != box.publicKey() {
			t.Fatalf("boxPublicKey %v, want the box's own", out["boxPublicKey"])
		}
		// Five minutes later the same grant is dead.
		if _, err := verifyGrant(out["grant"].(string), []ed25519.PublicKey{h.pub}, h.clock.now().Add(5*time.Minute)); err == nil {
			t.Fatalf("grant still valid after its lifetime")
		}
	}
	check("token-alice", "user-alice", "owner", "")
	check("token-bob", "user-bob", "guest", shareID)
}

func TestGrantNeedsSignInAndAGoodKey(t *testing.T) {
	h := newHarness(t)
	h.pair("token-alice", "box-alice-0001")
	h.want(h.grant("", "box-alice-0001"), http.StatusUnauthorized)
	h.want(h.grant("token-nobody", "box-alice-0001"), http.StatusUnauthorized)
	// A bad client key is a 400 for an existing box and for a missing one alike.
	a := h.want(h.do("POST", "/box/grant", "token-alice", map[string]any{"boxId": "box-alice-0001", "clientKey": "short"}, nil), http.StatusBadRequest)
	b := h.want(h.do("POST", "/box/grant", "token-alice", map[string]any{"boxId": "box-never-was-05", "clientKey": "short"}, nil), http.StatusBadRequest)
	if !bytes.Equal(a.body, b.body) {
		t.Fatalf("bad-key answers differ: %q vs %q", a.body, b.body)
	}
}

func TestGrantIsNeverReadFromTheURL(t *testing.T) {
	h := newHarness(t)
	h.pair("token-alice", "box-alice-0001")
	// A sign-in in the URL is not a sign-in.
	r := h.do("POST", "/box/grant?token=token-alice&access_token=token-alice", "", map[string]any{"boxId": "box-alice-0001", "clientKey": clientKey(t)}, nil)
	h.want(r, http.StatusUnauthorized)
}

func TestRateLimitAndBodySize(t *testing.T) {
	h := newHarness(t)
	h.pair("token-alice", "box-alice-0001")
	h.srv.grantLimit = newLimiter(3, time.Minute)
	for i := 0; i < 3; i++ {
		h.want(h.grant("token-alice", "box-alice-0001"), http.StatusOK)
	}
	h.want(h.grant("token-alice", "box-alice-0001"), http.StatusTooManyRequests)
	// Another caller is not held back by alice's use.
	h.want(h.grant("token-bob", "box-alice-0001"), http.StatusNotFound)
	// The limit refills with time.
	h.clock.add(time.Minute)
	h.want(h.grant("token-alice", "box-alice-0001"), http.StatusOK)

	h.srv.pairLimit = newLimiter(1, time.Hour)
	h.pair("token-bob", "box-bob-00001")
	extra := newTestBox(t, "box-bob-00002")
	h.want(h.do("POST", "/boxes", "token-bob", extra.pairBody(h.clock.now()), nil), http.StatusTooManyRequests)
	if live, _ := h.cf.counts(); live != 2 {
		t.Fatalf("%d tunnels at the provider, want 2: a limited pairing must not create one", live)
	}

	h.srv.grantLimit = newLimiter(1000, time.Second)
	big := map[string]any{"boxId": "box-alice-0001", "clientKey": clientKey(t), "pad": strings.Repeat("x", 64<<10)} // a fixed size, not the constant under test
	h.want(h.do("POST", "/box/grant", "token-alice", big, nil), http.StatusRequestEntityTooLarge)
}
