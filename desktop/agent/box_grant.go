package main

// box_grant.go: the way to this box from outside the owner's network.
//
// From outside, a request reaches the box through a Cloudflare tunnel made for
// this box alone, after a Worker checked a signed grant (docs/BOX_REMOTE_PATH.md
// section 0, 5.2 to 5.4; signin/ and cloudflare/box-gate/). The box trusts
// neither of them to have checked anything. It checks the grant again, and it
// asks the caller to prove, on every request, that it holds the private half of
// the key named in the grant. A carrier that copies a grant has no use for it.
//
// THE TRAP THIS FILE CLOSES: cloudflared runs on the box and connects from
// 127.0.0.1, so on a box "a local caller" is exactly what a stranger from the
// internet looks like. A request that came through the tunnel gets no trust for
// being local, and the owner's long-lived sign-in is not accepted on it.
//
// How the box knows a request came through the tunnel (boxCameThroughTunnel):
//  1. it arrived on the tunnel's own listener (127.0.0.1, its own port; the
//     tunnel is pointed at that port and at nothing else), or
//  2. it carries the grant header, or
//  3. it carries a header only the carrier adds.
//
// Only 1 cannot be faked by a dishonest carrier, which is why the listener
// exists. 2 and 3 are a second line for a box whose tunnel was pointed at the
// main port by mistake.
//
// The wire, matched to signin/grant.go and pinned by
// signin/testdata/grant_vectors.json (box_grant_test.go loads that file):
//
//	X-Yaver-Box-Grant: v1.<b64url(payload JSON)>.<b64url(Ed25519 signature)>
//	signed = ASCII "yaver-box-grant-v1." + b64url(payload JSON)
//
// The proof, the same scheme as box_direct.go with its own label:
//
//	POST /box/direct/grant-open {nonce}        -> {sid, nonce, proof}
//	shared = X25519(box private key, grant.clientKey)
//	about  = "|" + boxId + "|" + grant.clientKey + "|" + nonce + "|" + box nonce
//	mac    = HMAC-SHA512(shared, "yaver-box-remote-v1|mac"    + about)[:32]
//	seal   = HMAC-SHA512(shared, "yaver-box-remote-v1|seal"   + about)[:32]
//	answer = HMAC-SHA512(shared, "yaver-box-remote-v1|answer" + about)[:32]
//	Authorization: YaverGrant <sid>.<n>.<b64url(HMAC-SHA512(mac, text)[:32])>
//	text   = "req|" + METHOD + "|" + request URI + "|" + n + "|" + hex(SHA-512(body as sent))
//
// n must be new in its session. A body is sealed with NaCl secretbox under
// "seal" and sent as base64(nonce(24) || box) with X-Yaver-Box-Sealed: 1. Every
// answer comes back sealed the same way under "answer"; opened, it starts with
// the line "<n>|<status>|<content type>\n" and the answer's body follows.

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/curve25519"
	"golang.org/x/crypto/nacl/secretbox"
)

const (
	boxGrantHeader  = "X-Yaver-Box-Grant" // the same name the Worker reads; never a URL parameter
	boxGrantVersion = "v1"
	boxGrantDomain  = "yaver-box-grant-v1."
	boxGrantSkew    = 30   // seconds a grant may be used before issuedAt
	boxGrantMaxLife = 300  // seconds between issuedAt and expiresAt, at most
	boxGrantMaxLen  = 2048 // the Worker's limit

	boxRemoteScheme    = "YaverGrant "
	boxRemoteLabel     = "yaver-box-remote-v1"
	boxRemoteOpenPath  = "/box/direct/grant-open"
	boxRemotePingPath  = "/box/direct/ping"
	boxRemoteClosePath = "/box/direct/close"
	boxRemoteMaxAnswer = 8 << 20
	boxRemotePerClient = 4
	boxRemoteMaxOpen   = 48

	boxShareFresh     = 30 * time.Second // a yes from the coordination service counts this long
	boxShareGrace     = 60 * time.Second // and this long when the service cannot be reached
	boxShareRetry     = 5 * time.Second  // not asked more often than this
	boxShareAskLimit  = 5 * time.Second  // one question takes at most this long
	boxShareClosedFor = 10 * time.Minute // longer than any grant issued before the close can live
	boxShareWatch     = 5 * time.Second  // how often a guest's live picture is looked at

	boxRemoteConfigFile = "box-remote.json"
)

// ── The grant ────────────────────────────────────────────────────────

type boxGrant struct {
	BoxID     string `json:"boxId"`
	Label     string `json:"label"`
	UserID    string `json:"userId"`
	Role      string `json:"role"`
	ShareID   string `json:"shareId"`
	ClientKey string `json:"clientKey"`
	IssuedAt  int64  `json:"issuedAt"`
	ExpiresAt int64  `json:"expiresAt"`
}

var (
	errBoxRemoteOff     = boxDirectNo(http.StatusServiceUnavailable, "BOX_REMOTE_OFF", "this box cannot be used from outside its own network yet")
	errBoxGrantMissing  = boxDirectNo(http.StatusUnauthorized, "BOX_GRANT_MISSING", "open the box in the Yaver app again")
	errBoxGrantRefused  = boxDirectNo(http.StatusUnauthorized, "BOX_GRANT_REFUSED", "the box did not accept this request")
	errBoxGrantExpired  = boxDirectNo(http.StatusUnauthorized, "BOX_GRANT_EXPIRED", "open the box in the Yaver app again")
	errBoxGrantSignIn   = boxDirectNo(http.StatusUnauthorized, "BOX_REMOTE_SIGN_IN_REFUSED", "the box does not take a sign-in from outside its own network")
	errBoxGrantRoute    = boxDirectNo(http.StatusForbidden, "BOX_GRANT_NOT_ALLOWED", "this is not possible from outside the box's own network")
	errBoxGrantGuest    = boxDirectNo(http.StatusForbidden, "KVM_GUEST_NOT_ALLOWED", "only the owner of this box can do that")
	errBoxGrantEnded    = boxDirectNo(http.StatusForbidden, "KVM_ACCESS_ENDED", "you no longer have access to this box")
	errBoxGrantOpen     = boxDirectNo(http.StatusUnauthorized, "BOX_GRANT_OPEN_AGAIN", "connect to the box again")
	errBoxGrantProof    = boxDirectNo(http.StatusUnauthorized, "BOX_GRANT_PROOF", "the box did not accept this request")
	errBoxGrantReplay   = boxDirectNo(http.StatusUnauthorized, "BOX_GRANT_REPLAY", "this request was already used")
	errBoxGrantUnsealed = boxDirectNo(http.StatusBadRequest, "BOX_GRANT_UNSEALED", "update the Yaver app")
	errBoxGrantStarting = boxDirectNo(http.StatusServiceUnavailable, "BOX_STARTING", "the box is still starting")
)

// verifyBoxGrant checks a grant as signin/grant.go makes it: the signature over
// the bytes as they arrived, only then the fields, then the time. It does not
// look at the box id; that is the caller's next step.
func verifyBoxGrant(token string, keys []ed25519.PublicKey, now time.Time) (boxGrant, error) {
	var g boxGrant
	if len(token) > boxGrantMaxLen {
		return g, errBoxGrantRefused
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] != boxGrantVersion {
		return g, errBoxGrantRefused
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(sig) != ed25519.SignatureSize {
		return g, errBoxGrantRefused
	}
	signed := []byte(boxGrantDomain + parts[1])
	ok := false
	for _, k := range keys {
		if len(k) == ed25519.PublicKeySize && ed25519.Verify(k, signed, sig) {
			ok = true
			break
		}
	}
	if !ok {
		return g, errBoxGrantRefused
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || json.Unmarshal(payload, &g) != nil {
		return boxGrant{}, errBoxGrantRefused
	}
	if g.BoxID == "" || g.UserID == "" {
		return boxGrant{}, errBoxGrantRefused
	}
	switch g.Role {
	case "owner":
		if g.ShareID != "" {
			return boxGrant{}, errBoxGrantRefused
		}
	case "guest":
		if g.ShareID == "" {
			return boxGrant{}, errBoxGrantRefused
		}
	default:
		return boxGrant{}, errBoxGrantRefused
	}
	if g.ExpiresAt-g.IssuedAt > boxGrantMaxLife {
		return boxGrant{}, errBoxGrantRefused
	}
	// The signature was right, so saying "expired" tells a stranger nothing.
	if t := now.Unix(); t < g.IssuedAt-boxGrantSkew || t >= g.ExpiresAt {
		return boxGrant{}, errBoxGrantExpired
	}
	return g, nil
}

// boxRemoteMay is what a grant of this role may reach. An owner: what the
// owner's phone may reach the direct way. A guest: the guest list.
func boxRemoteMay(role, method, p string) bool {
	if path.Clean(p) != p { // never decide on a path the router would read differently
		return false
	}
	switch role {
	case "owner":
		return boxDirectMay(method, p)
	case "guest":
		return boxGuestMay(method, p)
	}
	return false
}

// ── Configuration ────────────────────────────────────────────────────

// boxRemoteConfig is read once at start from the box's own config directory
// (box-remote.json) and from the environment, which wins. Nothing is compiled
// in: a box without a sign-in key has this way switched off, and says so.
type boxRemoteConfig struct {
	CoordinationURL string   `json:"coordinationUrl"`
	SignInKeys      []string `json:"signInKeys"` // Ed25519 public keys, base64url; two places, for rotation
	TunnelPort      int      `json:"tunnelPort"`
	Cloudflared     string   `json:"cloudflared"`
}

func loadBoxRemoteConfig() boxRemoteConfig {
	var cfg boxRemoteConfig
	if dir, err := ConfigDir(); err == nil {
		if raw, err := os.ReadFile(filepath.Join(dir, boxRemoteConfigFile)); err == nil {
			if err := json.Unmarshal(raw, &cfg); err != nil {
				log.Printf("[box-remote] %s is not readable JSON and is ignored: %v", boxRemoteConfigFile, err)
				cfg = boxRemoteConfig{}
			}
		}
	}
	if v := strings.TrimSpace(os.Getenv("YAVER_BOX_COORDINATION_URL")); v != "" {
		cfg.CoordinationURL = v
	}
	if v := strings.TrimSpace(os.Getenv("YAVER_BOX_SIGNIN_KEYS")); v != "" {
		cfg.SignInKeys = strings.Split(v, ",")
	}
	if v := strings.TrimSpace(os.Getenv("YAVER_BOX_TUNNEL_PORT")); v != "" {
		cfg.TunnelPort, _ = strconv.Atoi(v)
	}
	if v := strings.TrimSpace(os.Getenv("YAVER_BOX_CLOUDFLARED")); v != "" {
		cfg.Cloudflared = v
	}
	cfg.CoordinationURL = strings.TrimRight(strings.TrimSpace(cfg.CoordinationURL), "/")
	return cfg
}

// boxSignInKeys reads the trusted sign-in keys. More than two, or one that is
// not a key, switches the way off instead of guessing which to trust.
func boxSignInKeys(texts []string) ([]ed25519.PublicKey, string) {
	var keys []ed25519.PublicKey
	for _, text := range texts {
		text = strings.TrimSpace(text)
		if text == "" {
			continue
		}
		raw, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(text, "="))
		if err != nil || len(raw) != ed25519.PublicKeySize {
			return nil, "sign_in_key_invalid"
		}
		keys = append(keys, ed25519.PublicKey(raw))
	}
	switch {
	case len(keys) == 0:
		return nil, "no_sign_in_key"
	case len(keys) > 2:
		return nil, "too_many_sign_in_keys"
	}
	return keys, ""
}

// ── State ────────────────────────────────────────────────────────────

type boxRemoteSession struct {
	boxDirectSession // the keys, the times and the replay window
	answerKey        [32]byte
	clientKey        string
	user             string
	role             string
	share            string
}

type boxShareSeen struct {
	lastYes time.Time
	lastAsk time.Time
}

type boxRemote struct {
	mu        sync.Mutex
	keys      []ed25519.PublicKey // trusted sign-in keys; none means off
	offReason string
	now       func() time.Time
	boxKeys   func() (*DeviceKeys, error)
	deviceID  func() string
	// askShare asks the coordination service whether a share of this box is
	// still active. nil: no service is configured, and no guest gets in.
	askShare func(ctx context.Context, shareID string) (bool, error)
	// endShareViewers ends the live picture of one share ("" = every one that
	// came from outside).
	endShareViewers func(shareID string)

	sessions     map[string]*boxRemoteSession
	shares       map[string]*boxShareSeen
	closedShares map[string]time.Time // share id -> refused until
	boxClosed    bool                 // the coordination service said this box has no owner
}

func (s *HTTPServer) remote() *boxRemote {
	s.boxRemoteOnce.Do(func() {
		if s.boxRemoteState == nil {
			cfg := loadBoxRemoteConfig()
			rm := &boxRemote{}
			rm.keys, rm.offReason = boxSignInKeys(cfg.SignInKeys)
			if cfg.CoordinationURL != "" {
				if coord, err := newBoxCoord(cfg.CoordinationURL, func() string { return s.deviceID }); err != nil {
					log.Printf("[box-remote] guests cannot be checked: %v", err)
				} else {
					rm.askShare = coord.shareActive
				}
			}
			s.boxRemoteState = rm
			if isYaverBox() {
				if rm.offReason != "" {
					log.Printf("[box-remote] reaching this box from outside is OFF: %s (put the sign-in public key in %s or YAVER_BOX_SIGNIN_KEYS)", rm.offReason, boxRemoteConfigFile)
				} else {
					log.Printf("[box-remote] reaching this box from outside is on: %d sign-in key(s), guests checked: %v", len(rm.keys), rm.askShare != nil)
				}
			}
		}
		rm := s.boxRemoteState
		if rm.now == nil {
			rm.now = time.Now
		}
		if rm.boxKeys == nil {
			rm.boxKeys = LoadOrGenerateKeys
		}
		if rm.deviceID == nil {
			rm.deviceID = func() string { return s.deviceID }
		}
		if rm.endShareViewers == nil {
			rm.endShareViewers = boxVideo.leaveShare
		}
	})
	return s.boxRemoteState
}

func (rm *boxRemote) on() bool { return len(rm.keys) > 0 }

func boxRemoteKeys(shared []byte, about string) (mac, seal, answer [32]byte) {
	copy(mac[:], boxDirectMAC(shared, boxRemoteLabel+"|mac"+about))
	copy(seal[:], boxDirectMAC(shared, boxRemoteLabel+"|seal"+about))
	copy(answer[:], boxDirectMAC(shared, boxRemoteLabel+"|answer"+about))
	return mac, seal, answer
}

// grant checks a grant fully: made by sign-in, for this box, in time, and not
// for a share or a box that was closed.
func (rm *boxRemote) grant(token string) (boxGrant, error) {
	if !rm.on() {
		return boxGrant{}, errBoxRemoteOff
	}
	if token == "" {
		return boxGrant{}, errBoxGrantMissing
	}
	g, err := verifyBoxGrant(token, rm.keys, rm.now())
	if err != nil {
		return boxGrant{}, err
	}
	// Another box's grant gets the same answer as a forged one.
	if id := rm.deviceID(); id == "" || !boxDirectSame([]byte(g.BoxID), []byte(id)) {
		return boxGrant{}, errBoxGrantRefused
	}
	rm.mu.Lock()
	defer rm.mu.Unlock()
	if rm.boxClosed {
		return boxGrant{}, errBoxGrantEnded
	}
	if until, closed := rm.closedShares[g.ShareID]; closed && g.ShareID != "" {
		if rm.now().Before(until) {
			return boxGrant{}, errBoxGrantEnded
		}
		delete(rm.closedShares, g.ShareID)
	}
	return g, nil
}

// open starts a session for the holder of the grant's client key. Anyone with a
// copy of the grant may ask; only the holder of the key can use the answer.
func (rm *boxRemote) open(g boxGrant, clientNonce string) (map[string]any, error) {
	if !boxDirectID.MatchString(clientNonce) {
		return nil, errBoxGrantProof
	}
	theirs, err := base64.RawURLEncoding.DecodeString(g.ClientKey)
	if err != nil || len(theirs) != 32 {
		return nil, errBoxGrantRefused
	}
	keys, err := rm.boxKeys()
	if err != nil {
		return nil, errBoxGrantStarting
	}
	shared, err := curve25519.X25519(keys.PrivateKey[:], theirs)
	if err != nil { // a key that gives the all-zero secret
		return nil, errBoxGrantRefused
	}
	sid, err1 := boxDirectRandom(12)
	boxNonce, err2 := boxDirectRandom(16)
	if err1 != nil || err2 != nil {
		return nil, errBoxGrantStarting
	}
	now := rm.now()
	sess := &boxRemoteSession{clientKey: g.ClientKey, user: g.UserID, role: g.Role, share: g.ShareID}
	sess.opened, sess.used = now, now
	sess.macKey, sess.sealKey, sess.answerKey = boxRemoteKeys(shared, "|"+rm.deviceID()+"|"+g.ClientKey+"|"+clientNonce+"|"+boxNonce)

	rm.mu.Lock()
	defer rm.mu.Unlock()
	if rm.sessions == nil {
		rm.sessions = map[string]*boxRemoteSession{}
	}
	rm.sweep(now)
	rm.makeRoom(g.ClientKey)
	rm.sessions[sid] = sess
	return map[string]any{
		"ok": true, "sid": sid, "nonce": boxNonce, "deviceId": rm.deviceID(),
		"proof":       boxDirectText(boxDirectMAC(sess.macKey[:], "box|"+sid)),
		"idleSeconds": int(boxDirectIdle / time.Second),
	}, nil
}

func (rm *boxRemote) sweep(now time.Time) {
	for sid, s := range rm.sessions {
		if now.Sub(s.used) > boxDirectIdle || now.Sub(s.opened) > boxDirectLife {
			delete(rm.sessions, sid)
		}
	}
}

func (rm *boxRemote) makeRoom(clientKey string) {
	oldest := func(only string) string {
		best := ""
		for sid, s := range rm.sessions {
			if (only == "" || s.clientKey == only) && (best == "" || s.opened.Before(rm.sessions[best].opened)) {
				best = sid
			}
		}
		return best
	}
	count := func(only string) (n int) {
		for _, s := range rm.sessions {
			if s.clientKey == only {
				n++
			}
		}
		return n
	}
	for count(clientKey) >= boxRemotePerClient {
		delete(rm.sessions, oldest(clientKey))
	}
	for len(rm.sessions) >= boxRemoteMaxOpen {
		delete(rm.sessions, oldest(""))
	}
}

type boxRemoteProven struct {
	sid       string
	n         string
	plain     []byte
	answerKey [32]byte
}

// check proves one request: the caller holds the private half of the grant's
// client key, and this exact request was not seen before.
func (rm *boxRemote) check(g boxGrant, cred, method, target string, sealed bool, body []byte) (boxRemoteProven, error) {
	var out boxRemoteProven
	parts := strings.Split(cred, ".")
	if len(parts) != 3 {
		return out, errBoxGrantProof
	}
	n, numErr := strconv.ParseUint(parts[1], 10, 64)
	got, macErr := base64.RawURLEncoding.DecodeString(parts[2])
	if numErr != nil || macErr != nil {
		return out, errBoxGrantProof
	}
	rm.mu.Lock()
	defer rm.mu.Unlock()
	now := rm.now()
	rm.sweep(now)
	sess := rm.sessions[parts[0]]
	// A session belongs to one client key, one person, one role and one share.
	// A grant for anything else does not fit it, however valid.
	if sess == nil || sess.clientKey != g.ClientKey || sess.user != g.UserID || sess.role != g.Role || sess.share != g.ShareID {
		return out, errBoxGrantOpen
	}
	sum := sha512.Sum512(body)
	want := boxDirectMAC(sess.macKey[:], "req|"+method+"|"+target+"|"+parts[1]+"|"+hex.EncodeToString(sum[:]))
	if !boxDirectSame(got, want) {
		return out, errBoxGrantProof
	}
	if !sess.fresh(n) {
		return out, errBoxGrantReplay
	}
	out.plain = body
	if len(body) > 0 {
		// The carrier reads everything it carries. What is typed is sealed.
		if !sealed {
			return out, errBoxGrantUnsealed
		}
		raw, decErr := base64.StdEncoding.DecodeString(string(body))
		if decErr != nil || len(raw) < 24+secretbox.Overhead {
			return out, errBoxGrantProof
		}
		var nonce [24]byte
		copy(nonce[:], raw[:24])
		opened, ok := secretbox.Open(nil, raw[24:], &nonce, &sess.sealKey)
		if !ok {
			return out, errBoxGrantProof
		}
		out.plain = opened
	}
	sess.used = now
	out.sid, out.n, out.answerKey = parts[0], parts[1], sess.answerKey
	return out, nil
}

func (rm *boxRemote) closeSession(sid string) {
	rm.mu.Lock()
	defer rm.mu.Unlock()
	delete(rm.sessions, sid)
}

// ── Is the share still active ────────────────────────────────────────

// shareAllowed says whether a guest of this share may go on. The coordination
// service is asked on first use and again once its last yes is 30 seconds old.
// When it cannot be reached the last yes counts for 60 seconds, no longer.
func (rm *boxRemote) shareAllowed(ctx context.Context, shareID string) bool {
	if shareID == "" {
		return false
	}
	rm.mu.Lock()
	now := rm.now()
	if until, closed := rm.closedShares[shareID]; closed && now.Before(until) {
		rm.mu.Unlock()
		return false
	}
	seen := rm.shares[shareID]
	known := seen != nil && !seen.lastYes.IsZero()
	if known && now.Sub(seen.lastYes) < boxShareFresh {
		rm.mu.Unlock()
		return true
	}
	inGrace := known && now.Sub(seen.lastYes) < boxShareGrace
	if rm.askShare == nil {
		rm.mu.Unlock()
		return false
	}
	if seen != nil && !seen.lastAsk.IsZero() && now.Sub(seen.lastAsk) < boxShareRetry {
		rm.mu.Unlock() // someone is asking right now, or it just failed
		if !inGrace && known {
			rm.endShareViewers(shareID)
		}
		return inGrace
	}
	if rm.shares == nil || len(rm.shares) > 200 {
		rm.shares = map[string]*boxShareSeen{}
		seen = nil
	}
	if seen == nil {
		seen = &boxShareSeen{}
		rm.shares[shareID] = seen
	}
	seen.lastAsk = now
	ask := rm.askShare
	rm.mu.Unlock()

	askCtx, cancel := context.WithTimeout(ctx, boxShareAskLimit)
	active, err := ask(askCtx, shareID)
	cancel()

	if err != nil {
		if !inGrace {
			rm.endShareViewers(shareID)
		}
		return inGrace
	}
	if !active {
		rm.closeShare(shareID)
		return false
	}
	rm.mu.Lock()
	seen.lastYes = rm.now()
	rm.mu.Unlock()
	return true
}

// closeShare ends one share at once: its open sessions, its live picture, and
// every grant already issued for it. It is what "the owner stopped sharing"
// does on the box, whether the box found out by asking or was told.
func (rm *boxRemote) closeShare(shareID string) {
	if shareID == "" {
		return
	}
	rm.mu.Lock()
	if rm.closedShares == nil || len(rm.closedShares) > 500 {
		rm.closedShares = map[string]time.Time{}
	}
	rm.closedShares[shareID] = rm.now().Add(boxShareClosedFor)
	delete(rm.shares, shareID)
	for sid, sess := range rm.sessions {
		if sess.share == shareID {
			delete(rm.sessions, sid)
		}
	}
	rm.mu.Unlock()
	rm.endShareViewers(shareID)
}

// closeBox ends everything that came from outside: the coordination service
// said this box has no owner any more.
func (rm *boxRemote) closeBox() {
	rm.mu.Lock()
	rm.boxClosed = true
	rm.sessions = nil
	rm.shares = nil
	rm.mu.Unlock()
	rm.endShareViewers("")
}

// watchBoxShareViewer ends a guest's live picture when the share ends. The
// picture is not made of requests, so nothing else would look.
func (s *HTTPServer) watchBoxShareViewer(v *boxViewer) {
	tick := time.NewTicker(boxShareWatch)
	defer tick.Stop()
	for range tick.C {
		boxVideo.mu.Lock()
		here := boxVideo.viewers[v]
		boxVideo.mu.Unlock()
		if !here {
			return
		}
		if !s.remote().shareAllowed(context.Background(), v.share) {
			boxVideo.leave(v)
			return
		}
	}
}

// leaveShare ends the live picture of one share; "" ends every picture that
// came from outside the box's own network.
func (b *boxLive) leaveShare(shareID string) {
	b.mu.Lock()
	var gone []*boxViewer
	for v := range b.viewers {
		if (shareID != "" && v.share == shareID) || (shareID == "" && v.remote) {
			gone = append(gone, v)
		}
	}
	b.mu.Unlock()
	for _, v := range gone {
		b.leave(v)
	}
}

// ── Through the tunnel ───────────────────────────────────────────────

type boxTunnelVia struct{}

type boxRemoteVia struct{}

type boxRemoteWho struct{ role, share, user, sid string }

// boxRemoteOf is who made this request from outside, if the box proved it.
func boxRemoteOf(r *http.Request) (boxRemoteWho, bool) {
	who, ok := r.Context().Value(boxRemoteVia{}).(boxRemoteWho)
	return who, ok
}

// boxTunnelListener marks every request of the tunnel's own listener. Nothing a
// caller sends can set or remove this mark.
func boxTunnelListener(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), boxTunnelVia{}, true)))
	})
}

// boxCarrierHeaders are set by the Worker or by Cloudflare on the way in. A
// caller on the box's own network who sends one only limits itself.
var boxCarrierHeaders = []string{"X-Yaver-Gate", "Cf-Ray", "Cf-Connecting-Ip", "Cdn-Loop", "Cf-Warp-Tag-Id"}

// boxCameThroughTunnel says whether this request must be treated as one from
// outside. See the top of this file for why there are three signs.
func boxCameThroughTunnel(r *http.Request) bool {
	if via, _ := r.Context().Value(boxTunnelVia{}).(bool); via {
		return true
	}
	if r.Header.Get(boxGrantHeader) != "" {
		return true
	}
	if isRelayBridged(r) {
		return false // the relay way is not changed here; it gets no local trust either
	}
	for _, name := range boxCarrierHeaders {
		if r.Header.Get(name) != "" {
			return true
		}
	}
	return false
}

// boxRemoteGate stands in front of every route of a box. A request from
// outside passes with a valid grant and the proof, to the routes of its role,
// and with nothing else: no sign-in, no trust for being local, no route that
// asks for no sign-in.
func (s *HTTPServer) boxRemoteGate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !isYaverBox() || !boxCameThroughTunnel(r) {
			next.ServeHTTP(w, r)
			return
		}
		s.boxRemoteRequest(next, w, r)
	})
}

func boxRemoteRefuse(w http.ResponseWriter, err error) {
	w.Header().Set("Cache-Control", "no-store")
	boxDirectRefuse(w, err)
}

func (s *HTTPServer) boxRemoteRequest(next http.Handler, w http.ResponseWriter, r *http.Request) {
	rm := s.remote()
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	// The owner's sign-in never crosses a carrier, and is not taken from one.
	if len(auth) >= 6 && strings.EqualFold(auth[:6], "bearer") {
		boxRemoteRefuse(w, errBoxGrantSignIn)
		return
	}
	g, err := rm.grant(r.Header.Get(boxGrantHeader))
	if err != nil {
		boxRemoteRefuse(w, err)
		return
	}
	plumbing := r.URL.Path == boxRemoteOpenPath || r.URL.Path == boxRemotePingPath || r.URL.Path == boxRemoteClosePath
	if plumbing && r.Method != http.MethodPost {
		boxRemoteRefuse(w, errBoxGrantRoute)
		return
	}
	if !plumbing && !boxRemoteMay(g.Role, r.Method, r.URL.Path) {
		if g.Role == "guest" {
			boxRemoteRefuse(w, errBoxGrantGuest)
		} else {
			boxRemoteRefuse(w, errBoxGrantRoute)
		}
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, boxDirectMaxBody+1))
	if err != nil || len(body) > boxDirectMaxBody {
		boxRemoteRefuse(w, boxDirectNo(http.StatusRequestEntityTooLarge, "BOX_GRANT_TOO_BIG", "too much at once"))
		return
	}

	if r.URL.Path == boxRemoteOpenPath {
		var req struct {
			Nonce string `json:"nonce"`
		}
		if json.Unmarshal(body, &req) != nil {
			boxRemoteRefuse(w, errBoxGrantProof)
			return
		}
		if g.Role == "guest" && !rm.shareAllowed(r.Context(), g.ShareID) {
			boxRemoteRefuse(w, errBoxGrantEnded)
			return
		}
		reply, err := rm.open(g, req.Nonce)
		if err != nil {
			boxRemoteRefuse(w, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		jsonReply(w, http.StatusOK, reply)
		return
	}

	if !strings.HasPrefix(auth, boxRemoteScheme) {
		boxRemoteRefuse(w, errBoxGrantProof)
		return
	}
	proven, err := rm.check(g, strings.TrimSpace(strings.TrimPrefix(auth, boxRemoteScheme)), r.Method, r.URL.RequestURI(), r.Header.Get("X-Yaver-Box-Sealed") == "1", body)
	if err != nil {
		boxRemoteRefuse(w, err)
		return
	}
	// Asked only of a caller that proved itself, so a copied grant cannot make
	// the box question the coordination service.
	if g.Role == "guest" && !rm.shareAllowed(r.Context(), g.ShareID) {
		boxRemoteRefuse(w, errBoxGrantEnded)
		return
	}

	sealed := &boxSealedAnswer{w: w, key: proven.answerKey, n: proven.n, header: http.Header{}}
	if plumbing {
		if r.URL.Path == boxRemoteClosePath {
			rm.closeSession(proven.sid)
		}
		jsonReply(sealed, http.StatusOK, map[string]any{"ok": true})
		sealed.send()
		return
	}

	r.Body = io.NopCloser(bytes.NewReader(proven.plain))
	r.ContentLength = int64(len(proven.plain))
	for _, name := range []string{"Authorization", boxGrantHeader, "X-Yaver-Box-Sealed"} {
		r.Header.Del(name)
	}
	who := boxRemoteWho{role: g.Role, share: g.ShareID, user: g.UserID, sid: proven.sid}
	next.ServeHTTP(sealed, r.WithContext(context.WithValue(r.Context(), boxRemoteVia{}, who)))
	sealed.send()
}

// boxSealedAnswer keeps an answer back until it is whole, then sends it sealed
// to the caller's session, so the carrier sees its size and nothing else.
type boxSealedAnswer struct {
	w      http.ResponseWriter
	key    [32]byte
	n      string
	header http.Header
	status int
	buf    bytes.Buffer
	tooBig bool
}

func (a *boxSealedAnswer) Header() http.Header { return a.header }

func (a *boxSealedAnswer) WriteHeader(status int) {
	if a.status == 0 {
		a.status = status
	}
}

func (a *boxSealedAnswer) Write(p []byte) (int, error) {
	if a.status == 0 {
		a.status = http.StatusOK
	}
	if a.buf.Len()+len(p) > boxRemoteMaxAnswer {
		a.tooBig = true
		return 0, errors.New("answer too large to send from the box")
	}
	return a.buf.Write(p)
}

func (a *boxSealedAnswer) send() {
	if a.status == 0 {
		a.status = http.StatusOK
	}
	if a.tooBig {
		boxRemoteRefuse(a.w, boxDirectNo(http.StatusInternalServerError, "BOX_GRANT_ANSWER_TOO_BIG", "the box's answer was too large to send"))
		return
	}
	var nonce [24]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		boxRemoteRefuse(a.w, errBoxGrantStarting)
		return
	}
	plain := append([]byte(fmt.Sprintf("%s|%d|%s\n", a.n, a.status, a.header.Get("Content-Type"))), a.buf.Bytes()...)
	out := base64.StdEncoding.EncodeToString(secretbox.Seal(nonce[:], plain, &nonce, &a.key))
	h := a.w.Header()
	h.Set("Content-Type", "text/plain; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Yaver-Box-Sealed", "1")
	a.w.WriteHeader(a.status)
	_, _ = io.WriteString(a.w, out)
}

// ── What the owner's screens are told ────────────────────────────────

// boxRemoteView is the "from outside" part of GET /box/network. Named reasons,
// never a spinner: reason is a stable code, text is the sentence to show.
type boxRemoteView struct {
	Grants       string `json:"grants"` // on | off
	GrantsReason string `json:"grantsReason,omitempty"`
	GuestsCheck  bool   `json:"guestsChecked"`
	Tunnel       string `json:"tunnel"` // off | starting | running | stopped
	TunnelReason string `json:"tunnelReason,omitempty"`
	Text         string `json:"text"`
	Since        int64  `json:"since,omitempty"`
}

func (s *HTTPServer) boxRemoteView() boxRemoteView {
	rm := s.remote()
	view := boxRemoteView{Grants: "on", GuestsCheck: rm.askShare != nil}
	if !rm.on() {
		view.Grants, view.GrantsReason = "off", rm.offReason
	}
	t := boxTunnelStatus()
	view.Tunnel, view.TunnelReason, view.Since = t.State, t.Reason, t.Since.Unix()
	if view.Tunnel == "" {
		view.Tunnel, view.TunnelReason = "off", "not_started"
	}
	switch {
	case view.Grants == "off":
		view.Text = "This box can be used on its own network only. It was not set up to be reached from outside."
	case view.Tunnel == "running":
		view.Text = "This box can be reached from outside its network."
	default:
		view.Text = boxTunnelReasonText(view.TunnelReason)
	}
	return view
}
