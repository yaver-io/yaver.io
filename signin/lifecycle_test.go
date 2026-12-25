package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/yaver-io/signin/internal/store"
)

func TestPairCreatesOneTunnelAndSealsItsTokenToTheBox(t *testing.T) {
	h := newHarness(t)
	box := newTestBox(t, "box-alice-0001")
	out := h.want(h.do("POST", "/boxes", "token-alice", box.pairBody(h.clock.now()), nil), http.StatusCreated).json(t)

	rec := h.boxRecord("box-alice-0001")
	tun := h.cf.tunnel(rec.TunnelID)
	if rec.OwnerID != "user-alice" || rec.TunnelID == "" || rec.DNSRecordID == "" {
		t.Fatalf("record: %+v", rec)
	}
	host := rec.Label + "." + testZone
	if out["name"] != host || tun.IngressHost != host || tun.IngressService != "http://127.0.0.1:18080" || tun.IngressPath != boxIngressPath {
		t.Fatalf("name %v, ingress %+v, want host %s", out["name"], tun, host)
	}
	if strings.Contains(tun.Name, "alice") || strings.Contains(host, "box-alice") {
		t.Fatalf("the box id leaked into a provider name: %q / %q", tun.Name, host)
	}
	// Only the box can open the token, and it is this tunnel's token.
	plain, err := openSealed(box.key, box.id, out["sealedTunnelToken"].(string))
	if err != nil {
		t.Fatalf("the box cannot open its token: %v", err)
	}
	raw, _ := base64.StdEncoding.DecodeString(string(plain))
	var tok map[string]string
	_ = json.Unmarshal(raw, &tok)
	if tok["t"] != rec.TunnelID || tok["s"] != tun.Secret {
		t.Fatalf("token %v is not the token of tunnel %s", tok, rec.TunnelID)
	}
	other := newTestBox(t, "box-other-0002")
	if _, err := openSealed(other.key, box.id, out["sealedTunnelToken"].(string)); err == nil {
		t.Fatalf("another box's key opened the token")
	}
	if _, err := openSealed(box.key, "box-other-0002", out["sealedTunnelToken"].(string)); err == nil {
		t.Fatalf("the token opened under another box id")
	}
	// The state file holds no readable token.
	state, _ := os.ReadFile(h.dataFile)
	if strings.Contains(string(state), string(plain)) || strings.Contains(string(state), tun.Secret) {
		t.Fatalf("the state file holds a tunnel token in the clear")
	}
}

func TestPairRefusals(t *testing.T) {
	h := newHarness(t)
	box := h.pair("token-alice", "box-alice-0001")

	// Bob holds a box (he has made a proof) but names alice's id: the same nothing.
	mallory := &testBox{id: "box-alice-0001", sign: newTestBox(t, "x").sign, key: newTestBox(t, "x").key}
	taken := h.do("POST", "/boxes", "token-bob", mallory.pairBody(h.clock.now()), nil)
	sameNothing(t, map[string]reply{"pairing someone else's box id": taken, "grant for unknown id": h.grant("token-bob", "box-never-was-05")})
	if rec := h.boxRecord("box-alice-0001"); rec.OwnerID != "user-alice" || rec.SignKey != box.signKey() {
		t.Fatalf("alice's box was changed: %+v", rec)
	}
	h.want(h.do("POST", "/boxes", "token-alice", box.pairBody(h.clock.now()), nil), http.StatusConflict)

	// No proof from the box: no pairing.
	fresh := newTestBox(t, "box-fresh-0002")
	body := fresh.pairBody(h.clock.now())
	body["signKey"] = newTestBox(t, "y").signKey() // proof no longer matches
	h.want(h.do("POST", "/boxes", "token-bob", body, nil), http.StatusForbidden)
	old := fresh.pairBody(h.clock.now().Add(-time.Hour))
	h.want(h.do("POST", "/boxes", "token-bob", old, nil), http.StatusForbidden)
	// A proof works once.
	once := fresh.pairBody(h.clock.now())
	h.want(h.do("POST", "/boxes", "token-bob", once, nil), http.StatusCreated)
	h.want(h.do("POST", "/boxes", "token-carol", once, nil), http.StatusConflict)

	if live, names := h.cf.counts(); live != 2 || names != 2 {
		t.Fatalf("provider has %d tunnels and %d names, want 2 and 2", live, names)
	}
}

func TestPairUndoesTheTunnelWhenAStepFails(t *testing.T) {
	h := newHarness(t)
	for _, step := range [][2]string{{"PUT", "configurations"}, {"POST", "dns"}, {"GET", "token"}} {
		h.cf.failNext(step[0], step[1], 1)
		box := newTestBox(t, "box-alice-0001")
		r := h.want(h.do("POST", "/boxes", "token-alice", box.pairBody(h.clock.now()), nil), http.StatusBadGateway)
		if r.json(t)["error"] != "provider_failed" {
			t.Fatalf("%v: %s", step, r.body)
		}
		if live, names := h.cf.counts(); live != 0 || names != 0 {
			t.Fatalf("after a failed %v: %d tunnels and %d names left behind", step, live, names)
		}
		if rec := h.boxRecord("box-alice-0001"); rec.BoxID != "" {
			t.Fatalf("a box record exists after a failed pairing")
		}
	}
	h.pair("token-alice", "box-alice-0001") // and it still pairs afterwards
}

func TestListReturnsOnlyTheCallersBoxes(t *testing.T) {
	h := newHarness(t)
	h.pair("token-alice", "box-alice-0001")
	h.pair("token-alice", "box-alice-0002")
	h.pair("token-bob", "box-bob-00001")
	h.share("token-bob", "box-bob-00001", "user-alice", 0)

	ids := func(token string) []string {
		out := h.want(h.do("GET", "/boxes", token, nil, nil), http.StatusOK)
		var body struct {
			Boxes []struct {
				BoxID string `json:"boxId"`
			} `json:"boxes"`
		}
		_ = json.Unmarshal(out.body, &body)
		var got []string
		for _, b := range body.Boxes {
			got = append(got, b.BoxID)
		}
		// Neither a name nor a tunnel id is ever in a list.
		for _, secret := range []string{h.boxRecord("box-bob-00001").Label, h.boxRecord("box-alice-0001").Label, "tunnel-"} {
			if strings.Contains(string(out.body), secret) {
				t.Fatalf("the list for %s shows %q: %s", token, secret, out.body)
			}
		}
		return got
	}
	if got := strings.Join(ids("token-alice"), ","); got != "box-alice-0001,box-alice-0002" {
		t.Fatalf("alice sees %q", got)
	}
	if got := strings.Join(ids("token-bob"), ","); got != "box-bob-00001" {
		t.Fatalf("bob sees %q", got)
	}
	if got := ids("token-carol"); len(got) != 0 {
		t.Fatalf("carol sees %v", got)
	}
	// A guest sees the share in /shares, never under /boxes, and no one else's.
	shares := h.want(h.do("GET", "/shares", "token-alice", nil, nil), http.StatusOK)
	if !strings.Contains(string(shares.body), "box-bob-00001") || strings.Contains(string(shares.body), "user-") {
		t.Fatalf("alice's shares: %s", shares.body)
	}
	if empty := h.do("GET", "/shares", "token-carol", nil, nil); strings.Contains(string(empty.body), "box-") {
		t.Fatalf("carol's shares: %s", empty.body)
	}
}

func TestOwnerRoutesOnSomeoneElsesBox(t *testing.T) {
	h := newHarness(t)
	h.pair("token-alice", "box-alice-0001")
	shareID := h.share("token-alice", "box-alice-0001", "user-carol", 0)
	tunnelsBefore, _ := h.cf.counts()

	sameNothing(t, map[string]reply{
		"share someone else's box":  h.do("POST", "/boxes/box-alice-0001/shares", "token-bob", map[string]any{"guestUserId": "user-carol"}, nil),
		"share an unknown box":      h.do("POST", "/boxes/box-never-was-05/shares", "token-bob", map[string]any{"guestUserId": "user-carol"}, nil),
		"remove someone's share":    h.do("DELETE", "/boxes/box-alice-0001/shares/"+shareID, "token-bob", nil, nil),
		"guest removes own share":   h.do("DELETE", "/boxes/box-alice-0001/shares/"+shareID, "token-carol", nil, nil),
		"remove an unknown share":   h.do("DELETE", "/boxes/box-alice-0001/shares/nope", "token-alice", nil, nil),
		"remove someone else's box": h.do("DELETE", "/boxes/box-alice-0001", "token-bob", nil, nil),
		"guest removes the box":     h.do("DELETE", "/boxes/box-alice-0001", "token-carol", nil, nil),
		"remove an unknown box":     h.do("DELETE", "/boxes/box-never-was-05", "token-bob", nil, nil),
		"rotate someone else's box": h.do("POST", "/boxes/box-alice-0001/rotate", "token-bob", nil, nil),
		"guest rotates the box":     h.do("POST", "/boxes/box-alice-0001/rotate", "token-carol", nil, nil),
		"rotate an unknown box":     h.do("POST", "/boxes/box-never-was-05/rotate", "token-bob", nil, nil),
		"grant for an unknown box":  h.grant("token-bob", "box-never-was-05"),
	})
	// Nothing happened.
	h.want(h.grant("token-alice", "box-alice-0001"), http.StatusOK)
	h.want(h.grant("token-carol", "box-alice-0001"), http.StatusOK)
	h.want(h.grant("token-bob", "box-alice-0001"), http.StatusNotFound)
	if after, _ := h.cf.counts(); after != tunnelsBefore {
		t.Fatalf("tunnels changed from %d to %d", tunnelsBefore, after)
	}
	if h.cf.closed(store.ClosedBox, "box-alice-0001") || h.cf.closed(store.ClosedShare, shareID) {
		t.Fatalf("a stranger put something on the closed list")
	}
}

func TestRemovingAShareStopsGrantsAtOnceAndClosesIt(t *testing.T) {
	h := newHarness(t)
	h.pair("token-alice", "box-alice-0001")
	shareID := h.share("token-alice", "box-alice-0001", "user-bob", 0)
	h.want(h.grant("token-bob", "box-alice-0001"), http.StatusOK)
	if h.cf.closed(store.ClosedShare, shareID) {
		t.Fatalf("a live share is on the closed list")
	}

	out := h.want(h.do("DELETE", "/boxes/box-alice-0001/shares/"+shareID, "token-alice", nil, nil), http.StatusOK).json(t)
	if out["closedListSynced"] != true {
		t.Fatalf("answer: %v", out)
	}
	h.want(h.grant("token-bob", "box-alice-0001"), http.StatusNotFound) // the very next request
	if !h.cf.closed(store.ClosedShare, shareID) {
		t.Fatalf("the removed share is not on the Worker's closed list")
	}
	h.want(h.grant("token-alice", "box-alice-0001"), http.StatusOK) // the owner is untouched
	if h.cf.closed(store.ClosedBox, "box-alice-0001") {
		t.Fatalf("removing a share closed the whole box")
	}
}

func TestRemovingAShareWhenTheClosedListCannotBeWritten(t *testing.T) {
	h := newHarness(t)
	h.pair("token-alice", "box-alice-0001")
	shareID := h.share("token-alice", "box-alice-0001", "user-bob", 0)
	h.cf.failNext("PUT", "kv", 1)

	// It does not claim more than happened: 202, and it says what is missing.
	out := h.want(h.do("DELETE", "/boxes/box-alice-0001/shares/"+shareID, "token-alice", nil, nil), http.StatusAccepted).json(t)
	if out["removed"] != true || out["closedListSynced"] != false {
		t.Fatalf("answer: %v", out)
	}
	h.want(h.grant("token-bob", "box-alice-0001"), http.StatusNotFound) // no new grant in any case
	if h.cf.closed(store.ClosedShare, shareID) {
		t.Fatalf("the fake accepted the write it was told to refuse")
	}
	h.srv.reconcile(t.Context())
	if !h.cf.closed(store.ClosedShare, shareID) {
		t.Fatalf("the retry did not put the share on the closed list")
	}
}

func TestRemovingABoxDeletesItsTunnelAndName(t *testing.T) {
	h := newHarness(t)
	box := h.pair("token-alice", "box-alice-0001")
	h.pair("token-alice", "box-alice-0002")
	shareID := h.share("token-alice", "box-alice-0001", "user-bob", 0)
	rec := h.boxRecord("box-alice-0001")

	out := h.want(h.do("DELETE", "/boxes/box-alice-0001", "token-alice", nil, nil), http.StatusOK).json(t)
	if out["tunnelDeleted"] != true || out["closedListSynced"] != true {
		t.Fatalf("answer: %v", out)
	}
	tun := h.cf.tunnel(rec.TunnelID)
	if !tun.Deleted || tun.Cleaned == 0 {
		t.Fatalf("tunnel at the provider: %+v, want connections cleaned and deleted", tun)
	}
	if live, names := h.cf.counts(); live != 1 || names != 1 {
		t.Fatalf("%d tunnels and %d names left, want only the other box's", live, names)
	}
	if !h.cf.closed(store.ClosedBox, "box-alice-0001") {
		t.Fatalf("the removed box is not on the Worker's closed list")
	}
	h.want(h.grant("token-alice", "box-alice-0001"), http.StatusNotFound)
	h.want(h.grant("token-bob", "box-alice-0001"), http.StatusNotFound)
	h.want(h.grant("token-alice", "box-alice-0002"), http.StatusOK)
	if list := h.do("GET", "/boxes", "token-alice", nil, nil); strings.Contains(string(list.body), "box-alice-0001") {
		t.Fatalf("the removed box is still listed: %s", list.body)
	}
	if shares := h.do("GET", "/shares", "token-bob", nil, nil); strings.Contains(string(shares.body), shareID) {
		t.Fatalf("the share of a removed box is still listed: %s", shares.body)
	}
	// The box learns it has no owner, and gets no token.
	told := h.want(h.boxDo(box, "GET", "/box/self/tunnel-token", nil), http.StatusOK).json(t)
	if told["closed"] != true || told["pending"] != nil {
		t.Fatalf("the removed box was told: %v", told)
	}
	if active := h.boxDo(box, "POST", "/box/self/share-active", map[string]any{"shareId": shareID}).json(t); active["active"] != false {
		t.Fatalf("a removed box was told its share is active: %v", active)
	}
}

func TestRemovingABoxWhenTheProviderFails(t *testing.T) {
	h := newHarness(t)
	h.pair("token-alice", "box-alice-0001")
	rec := h.boxRecord("box-alice-0001")
	h.cf.failNext("DELETE", "tunnel", 1)

	out := h.want(h.do("DELETE", "/boxes/box-alice-0001", "token-alice", nil, nil), http.StatusAccepted).json(t)
	if out["removed"] != true || out["tunnelDeleted"] != false {
		t.Fatalf("answer: %v", out)
	}
	// Closed for everyone already, even though the tunnel still exists.
	h.want(h.grant("token-alice", "box-alice-0001"), http.StatusNotFound)
	if !h.cf.closed(store.ClosedBox, "box-alice-0001") {
		t.Fatalf("not on the closed list")
	}
	if h.cf.tunnel(rec.TunnelID).Deleted {
		t.Fatalf("the fake deleted the tunnel it was told to keep")
	}
	h.srv.reconcile(t.Context())
	if !h.cf.tunnel(rec.TunnelID).Deleted {
		t.Fatalf("the retry did not delete the tunnel")
	}
	if left := h.boxRecord("box-alice-0001"); left.CleanupPending || !left.Closed {
		t.Fatalf("record after retry: %+v", left)
	}
}

func TestARemovedBoxIdCannotComeBackWhileOldGrantsLive(t *testing.T) {
	h := newHarness(t)
	box := h.pair("token-alice", "box-alice-0001")
	oldLabel := h.boxRecord("box-alice-0001").Label
	h.want(h.do("DELETE", "/boxes/box-alice-0001", "token-alice", nil, nil), http.StatusOK)

	r := h.want(h.do("POST", "/boxes", "token-bob", box.pairBody(h.clock.now()), nil), http.StatusConflict)
	if r.json(t)["error"] != "box_recently_removed" {
		t.Fatalf("answer: %s", r.body)
	}
	h.clock.add(pairQuiet + time.Second)
	h.want(h.do("POST", "/boxes", "token-bob", box.pairBody(h.clock.now()), nil), http.StatusCreated)
	rec := h.boxRecord("box-alice-0001")
	if rec.OwnerID != "user-bob" || rec.Label == oldLabel || rec.Closed {
		t.Fatalf("record: %+v (old label %s)", rec, oldLabel)
	}
	if h.cf.closed(store.ClosedBox, "box-alice-0001") {
		t.Fatalf("the box is paired again but still on the closed list")
	}
	h.want(h.grant("token-bob", "box-alice-0001"), http.StatusOK)
	h.want(h.grant("token-alice", "box-alice-0001"), http.StatusNotFound) // the former owner has nothing
}

func TestStateSurvivesARestart(t *testing.T) {
	h := newHarness(t)
	h.pair("token-alice", "box-alice-0001")
	shareID := h.share("token-alice", "box-alice-0001", "user-bob", 0)
	h.pair("token-alice", "box-alice-0002")
	h.want(h.do("DELETE", "/boxes/box-alice-0002", "token-alice", nil, nil), http.StatusOK)
	label := h.boxRecord("box-alice-0001").Label

	again := newHarnessAt(t, h.dataFile) // a new process on the same file
	if got := again.boxRecord("box-alice-0001").Label; got != label {
		t.Fatalf("label after restart %q, want %q", got, label)
	}
	again.want(again.grant("token-bob", "box-alice-0001"), http.StatusOK)
	again.want(again.grant("token-alice", "box-alice-0002"), http.StatusNotFound)
	again.want(again.do("DELETE", "/boxes/box-alice-0001/shares/"+shareID, "token-alice", nil, nil), http.StatusOK)
	again.want(again.grant("token-bob", "box-alice-0001"), http.StatusNotFound)

	if info, err := os.Stat(h.dataFile); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("state file mode: %v %v, want 0600", info.Mode().Perm(), err)
	}
	// A state file that cannot be read stops the service; it never starts empty.
	if err := os.WriteFile(h.dataFile, []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := store.OpenFile(h.dataFile); err == nil {
		t.Fatalf("a broken state file was opened as empty")
	}
}
