package main

// box_tunnel.go: this box's own Cloudflare tunnel, and the box speaking to the
// coordination service as itself.
//
// The box holds exactly one credential for the way in from outside: the token
// of its own tunnel. It does not hold a Cloudflare API token and it does not
// use anybody's sign-in here. It gets the tunnel token from the coordination
// service (signin/), sealed to this box's X25519 key, with a request signed by
// this box's Ed25519 device key (signin/boxauth.go). That request does not use
// the tunnel, so it still works when the old tunnel token is dead
// (docs/BOX_REMOTE_PATH.md 5.3).
//
// cloudflared comes with the box image at a fixed path. It is NEVER downloaded
// here: cf_autotunnel.go fetches "latest" with no checksum, which is exactly
// what a box must not run (audit 25.12.2026, section 1).
//
// Every state has a name (boxTunnelStatus), because a tunnel that is silently
// not there looks, from a phone, like a box that is switched off.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	osexec "os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// boxCloudflaredPath is where the box image puts cloudflared, at a pinned
	// version with a checked checksum. VERIFY: hardware/yaver-box must install
	// it at this path (or set YAVER_BOX_CLOUDFLARED / "cloudflared" in
	// box-remote.json to where it does).
	boxCloudflaredPath = "/usr/local/bin/cloudflared"
	// boxTunnelPortDefault is the port of the tunnel's own listener on
	// 127.0.0.1. The coordination service must point the tunnel at this port
	// (SIGNIN_BOX_ORIGIN_PORT), not at the box's main port.
	boxTunnelPortDefault = 18088

	boxTunnelTokenFile = "box-tunnel-token"
	boxTunnelStateFile = "box-tunnel.json"

	boxSealVersion = 0x01
	boxSealInfo    = "yaver-box-seal-v1"

	boxCoordRequestDomain = "yaver-box-request-v1"
	boxCoordTimeout       = 8 * time.Second
	boxCoordMaxAnswer     = 64 << 10
)

// ── Speaking to the coordination service as this box ─────────────────

type boxCoord struct {
	base   string
	boxID  func() string
	signer func() (*DeviceSigningKey, error)
	now    func() time.Time
	client *http.Client
}

// newBoxCoord refuses a plain-http address unless it is this machine: the
// answers decide who gets in.
func newBoxCoord(base string, boxID func() string) (*boxCoord, error) {
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	u, err := url.Parse(base)
	if err != nil || u.Host == "" {
		return nil, errors.New("the coordination service address is not a URL")
	}
	host := u.Hostname()
	local := host == "localhost" || (net.ParseIP(host) != nil && net.ParseIP(host).IsLoopback())
	if u.Scheme != "https" && !(u.Scheme == "http" && local) {
		return nil, errors.New("the coordination service address must be https")
	}
	return &boxCoord{
		base: base, boxID: boxID, signer: LoadOrGenerateSigningKey, now: time.Now,
		client: &http.Client{Timeout: boxCoordTimeout, CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse // a signed request is for one address only
		}},
	}, nil
}

// boxCoordRequestText is what the box signs. It MUST stay byte for byte what
// signin/boxauth.go::boxRequestText builds.
func boxCoordRequestText(method, target, boxID, unix, nonce string, body []byte) []byte {
	sum := sha256.Sum256(body)
	return []byte(strings.Join([]string{
		boxCoordRequestDomain, method, target, boxID, unix, nonce, hex.EncodeToString(sum[:]),
	}, "\n"))
}

type boxCoordRefusal struct {
	status int
	code   string
}

func (e *boxCoordRefusal) Error() string {
	return fmt.Sprintf("the coordination service answered %d %s", e.status, e.code)
}

// call makes one signed request. target is the path with its query, exactly as
// it is sent. Any answer but 200 is an error; out is filled from a 200.
func (c *boxCoord) call(ctx context.Context, method, target string, in, out any) error {
	var body []byte
	if in != nil {
		var err error
		if body, err = json.Marshal(in); err != nil {
			return err
		}
	}
	key, err := c.signer()
	if err != nil {
		return fmt.Errorf("the box's own key: %w", err)
	}
	boxID := c.boxID()
	if boxID == "" {
		return errors.New("the box does not know its own id yet")
	}
	rawNonce := make([]byte, 18)
	if _, err := rand.Read(rawNonce); err != nil {
		return err
	}
	nonce := base64.RawURLEncoding.EncodeToString(rawNonce)
	unix := strconv.FormatInt(c.now().Unix(), 10)

	ctx, cancel := context.WithTimeout(ctx, boxCoordTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, c.base+target, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("X-Yaver-Box-Id", boxID)
	req.Header.Set("X-Yaver-Box-Time", unix)
	req.Header.Set("X-Yaver-Box-Nonce", nonce)
	req.Header.Set("X-Yaver-Box-Signature", base64.RawURLEncoding.EncodeToString(
		ed25519.Sign(key.Private, boxCoordRequestText(method, target, boxID, unix, nonce, body))))
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, boxCoordMaxAnswer))
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		var said struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(raw, &said)
		return &boxCoordRefusal{status: resp.StatusCode, code: said.Error}
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(raw, out)
}

// shareActive asks whether a share of this box is still active. A box that was
// removed has no active shares.
func (c *boxCoord) shareActive(ctx context.Context, shareID string) (bool, error) {
	var reply struct {
		Active bool `json:"active"`
		Closed bool `json:"closed"`
	}
	if err := c.call(ctx, http.MethodPost, "/box/self/share-active", map[string]any{"shareId": shareID}, &reply); err != nil {
		return false, err
	}
	return reply.Active && !reply.Closed, nil
}

// ── Opening what was sealed to this box ──────────────────────────────

var errBoxSeal = errors.New("the tunnel token sent to this box could not be opened")

// openBoxSealed opens what signin/seal.go::sealTo sealed. signin is its own
// module and a main package, so its code cannot be imported: this is a second
// writing of the same steps and MUST match it.
//
//	sealed = b64url( 0x01 || eph.public(32) || nonce(12) || AES-256-GCM(key, nonce, plain, aad=boxId) )
//	key    = HKDF-SHA256(secret=X25519(box.private, eph.public), salt=eph.public||box.public, info="yaver-box-seal-v1", 32)
func openBoxSealed(boxPrivate []byte, boxID, sealed string) ([]byte, error) {
	raw, err := base64.RawURLEncoding.DecodeString(sealed)
	if err != nil || len(raw) < 1+32+12+16 || raw[0] != boxSealVersion {
		return nil, errBoxSeal
	}
	priv, err := ecdh.X25519().NewPrivateKey(boxPrivate)
	if err != nil {
		return nil, errBoxSeal
	}
	ephPub, err := ecdh.X25519().NewPublicKey(raw[1:33])
	if err != nil {
		return nil, errBoxSeal
	}
	shared, err := priv.ECDH(ephPub)
	if err != nil {
		return nil, errBoxSeal
	}
	salt := append(append([]byte{}, raw[1:33]...), priv.PublicKey().Bytes()...)
	key, err := hkdf.Key(sha256.New, shared, salt, boxSealInfo, 32)
	if err != nil {
		return nil, errBoxSeal
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, errBoxSeal
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, errBoxSeal
	}
	plain, err := aead.Open(nil, raw[33:45], raw[45:], []byte(boxID))
	if err != nil {
		return nil, errBoxSeal
	}
	return plain, nil
}

// ── State, with names ────────────────────────────────────────────────

// BoxTunnelStatus is what the owner's screens and `yaver doctor` are told.
// Reason is a stable code:
//
//	not_a_box, no_coordination_service, coordination_address_invalid  (off)
//	no_cloudflared, no_token_yet, coordination_unreachable, clock_wrong,
//	box_not_known, token_unreadable, token_not_saved, box_removed,
//	tunnel_stopped, tunnel_not_connecting                             (stopped)
//	connecting                                                        (starting)
//	"" or rotation_not_confirmed                                      (running)
type BoxTunnelStatus struct {
	State  string    `json:"state"` // off | starting | running | stopped
	Reason string    `json:"reason,omitempty"`
	Detail string    `json:"detail,omitempty"`
	Since  time.Time `json:"since"`
}

var boxTunnelNow struct {
	mu sync.RWMutex
	s  BoxTunnelStatus
}

func setBoxTunnel(state, reason, detail string) {
	boxTunnelNow.mu.Lock()
	defer boxTunnelNow.mu.Unlock()
	if boxTunnelNow.s.State == state && boxTunnelNow.s.Reason == reason {
		boxTunnelNow.s.Detail = detail
		return
	}
	boxTunnelNow.s = BoxTunnelStatus{State: state, Reason: reason, Detail: detail, Since: time.Now()}
	log.Printf("[box-tunnel] %s %s %s", state, reason, detail)
}

func boxTunnelStatus() BoxTunnelStatus {
	boxTunnelNow.mu.RLock()
	defer boxTunnelNow.mu.RUnlock()
	return boxTunnelNow.s
}

// boxTunnelReasonText is the sentence for the owner. Words: PC, box, screen.
func boxTunnelReasonText(reason string) string {
	switch reason {
	case "not_a_box", "no_coordination_service", "coordination_address_invalid", "not_started":
		return "This box can be used on its own network only. It was not set up to be reached from outside."
	case "no_cloudflared":
		return "This box cannot be reached from outside: a program it needs for that is missing. Update the box."
	case "no_token_yet":
		return "This box is not ready to be reached from outside yet. Add it to your account again from the Yaver app, next to the box."
	case "coordination_unreachable":
		return "This box cannot reach Yaver right now, so it cannot be reached from outside. It still works on its own network."
	case "clock_wrong":
		return "This box's clock is wrong, so it cannot be reached from outside. It sets its clock when it has internet."
	case "box_not_known":
		return "Yaver does not know this box. Add it to your account again from the Yaver app, next to the box."
	case "token_unreadable", "token_not_saved":
		return "This box could not take in what it needs to be reached from outside. Add it to your account again from the Yaver app, next to the box."
	case "box_removed":
		return "This box was removed from its account. Add it to an account again from the Yaver app, next to the box."
	case "connecting":
		return "This box is connecting so that it can be reached from outside."
	case "tunnel_stopped", "tunnel_not_connecting":
		return "This box is not reachable from outside right now. It is trying again by itself. It still works on its own network."
	case "rotation_not_confirmed":
		return "This box can be reached from outside its network."
	}
	return "This box is not reachable from outside right now."
}

// ── The supervisor ───────────────────────────────────────────────────

type boxTunnelSaved struct {
	RotationID string `json:"rotationId"`
	Confirmed  bool   `json:"confirmed"`
}

type boxTunnelChild struct {
	cancel     context.CancelFunc
	done       chan struct{}
	registered chan struct{}
	started    time.Time
	err        error
}

func (c *boxTunnelChild) isRegistered() bool {
	select {
	case <-c.registered:
		return true
	default:
		return false
	}
}

func (c *boxTunnelChild) isDone() bool {
	select {
	case <-c.done:
		return true
	default:
		return false
	}
}

type boxTunnel struct {
	coord       *boxCoord
	dir         string // the box's config directory
	bin         string // cloudflared
	boxID       func() string
	keys        func() (*DeviceKeys, error)
	onRemoved   func() // the coordination service said this box has no owner
	poll        time.Duration
	connectWait time.Duration
	backoffMin  time.Duration
	backoffMax  time.Duration
	stopWait    time.Duration

	child   *boxTunnelChild
	backoff time.Duration
}

func (t *boxTunnel) tokenPath() string { return filepath.Join(t.dir, boxTunnelTokenFile) }
func (t *boxTunnel) statePath() string { return filepath.Join(t.dir, boxTunnelStateFile) }

func (t *boxTunnel) loadSaved() boxTunnelSaved {
	var saved boxTunnelSaved
	if raw, err := os.ReadFile(t.statePath()); err == nil {
		_ = json.Unmarshal(raw, &saved)
	}
	return saved
}

func boxWriteOwnerOnly(path string, raw []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	if err := os.Chmod(tmp, 0o600); err != nil { // WriteFile keeps the mode of a file that was there
		return err
	}
	return os.Rename(tmp, path)
}

func (t *boxTunnel) save(saved boxTunnelSaved) error {
	raw, _ := json.Marshal(saved)
	return boxWriteOwnerOnly(t.statePath(), raw)
}

func (t *boxTunnel) hasToken() bool {
	fi, err := os.Stat(t.tokenPath())
	return err == nil && !fi.IsDir() && fi.Size() > 0
}

func (t *boxTunnel) hasCloudflared() bool {
	fi, err := os.Stat(t.bin)
	return err == nil && !fi.IsDir() && fi.Mode()&0o111 != 0
}

type boxTunnelAnswer struct {
	Closed  bool `json:"closed"`
	Pending *struct {
		RotationID string `json:"rotationId"`
		Sealed     string `json:"sealed"`
	} `json:"pending"`
}

func (t *boxTunnel) stopChild() {
	if t.child == nil {
		return
	}
	t.child.cancel()
	select {
	case <-t.child.done:
	case <-time.After(t.stopWait):
	}
	t.child = nil
}

// startChild runs cloudflared with the token in a file. The token is never an
// argument, so it is not in the process list.
func (t *boxTunnel) startChild(ctx context.Context) {
	cctx, cancel := context.WithCancel(ctx)
	// VERIFY against the pinned cloudflared: `tunnel run --token-file <path>`
	// exists from 2025.4.0. On an older build use the TUNNEL_TOKEN environment
	// variable instead; never `--token <value>`, which shows in `ps`.
	cmd := osexec.CommandContext(cctx, t.bin, "tunnel", "--no-autoupdate", "run", "--token-file", t.tokenPath())
	cmd.Env = append(os.Environ(), "NO_COLOR=1")
	cmd.WaitDelay = 3 * time.Second
	pr, pw := io.Pipe()
	cmd.Stdout, cmd.Stderr = pw, pw
	child := &boxTunnelChild{cancel: cancel, done: make(chan struct{}), registered: make(chan struct{}), started: time.Now()}
	t.child = child
	if err := cmd.Start(); err != nil {
		cancel()
		_ = pw.Close()
		child.err = err
		close(child.done)
		return
	}
	go func() {
		err := cmd.Wait()
		_ = pw.Close()
		child.err = err
		cancel()
		close(child.done)
	}()
	go func() {
		sc := bufio.NewScanner(pr)
		sc.Buffer(make([]byte, 0, 64<<10), 1<<20)
		seen := false
		for sc.Scan() {
			// VERIFY against the pinned cloudflared: this is the line it writes
			// when a connection to Cloudflare is up. Its output is not logged
			// here, so nothing it prints can end up in the box's log.
			if !seen && strings.Contains(sc.Text(), "Registered tunnel connection") {
				seen = true
				close(child.registered)
			}
		}
		_, _ = io.Copy(io.Discard, pr)
	}()
}

// removed: the box has no owner any more. It drops the tunnel token and the
// phones that could use it without internet (docs/BOX_REMOTE_PATH.md 5.3).
func (t *boxTunnel) removed() {
	t.stopChild()
	_ = os.Remove(t.tokenPath())
	_ = os.Remove(t.statePath())
	if t.onRemoved != nil {
		t.onRemoved()
	}
}

// step looks once and puts things right. It returns how long to wait before
// the next look when nothing happens earlier.
func (t *boxTunnel) step(ctx context.Context) time.Duration {
	coordReason, coordDetail := "", ""
	var answer boxTunnelAnswer
	err := t.coord.call(ctx, http.MethodGet, "/box/self/tunnel-token", nil, &answer)
	var refusal *boxCoordRefusal
	switch {
	case err == nil:
	case errors.As(err, &refusal) && refusal.code == "stale_request":
		coordReason, coordDetail = "clock_wrong", "the coordination service refused this box's time"
	case errors.As(err, &refusal) && refusal.status == http.StatusNotFound:
		coordReason, coordDetail = "box_not_known", "the coordination service does not know this box or its key"
	default:
		coordReason, coordDetail = "coordination_unreachable", err.Error()
	}

	if err == nil && answer.Closed {
		t.removed()
		setBoxTunnel("stopped", "box_removed", "")
		return t.poll
	}

	saved := t.loadSaved()
	if err == nil && answer.Pending != nil && answer.Pending.RotationID != "" {
		p := answer.Pending
		if p.RotationID != saved.RotationID || !t.hasToken() {
			token, openErr := t.openToken(p.Sealed)
			if openErr != nil {
				setBoxTunnel("stopped", "token_unreadable", openErr.Error())
				return t.poll
			}
			t.stopChild()
			if writeErr := boxWriteOwnerOnly(t.tokenPath(), token); writeErr != nil {
				setBoxTunnel("stopped", "token_not_saved", writeErr.Error())
				return t.poll
			}
			saved = boxTunnelSaved{RotationID: p.RotationID}
			_ = t.save(saved)
			t.backoff = t.backoffMin
		} else if saved.Confirmed {
			saved.Confirmed = false // the service did not hear the last confirmation
			_ = t.save(saved)
		}
	}

	if !t.hasCloudflared() {
		t.stopChild()
		setBoxTunnel("stopped", "no_cloudflared", "expected at "+t.bin)
		return t.poll
	}
	if !t.hasToken() {
		t.stopChild()
		if coordReason != "" {
			setBoxTunnel("stopped", coordReason, coordDetail)
		} else {
			setBoxTunnel("stopped", "no_token_yet", "")
		}
		return t.poll
	}

	if t.child != nil && t.child.isDone() {
		lived := time.Since(t.child.started)
		wasUp := t.child.isRegistered()
		detail := fmt.Sprint(t.child.err)
		t.child = nil
		if wasUp && lived > 2*time.Minute {
			t.backoff = t.backoffMin
		}
		wait := t.backoff
		if t.backoff *= 2; t.backoff > t.backoffMax {
			t.backoff = t.backoffMax
		}
		reason := "tunnel_stopped"
		if coordReason != "" {
			reason = coordReason // the likelier cause, and the one to act on
		}
		setBoxTunnel("stopped", reason, fmt.Sprintf("cloudflared stopped (%s); starting again in %s", detail, wait))
		select {
		case <-ctx.Done():
			return 0
		case <-time.After(wait):
		}
	}
	if t.child == nil {
		t.startChild(ctx)
	}

	if !t.child.isRegistered() {
		if !t.child.isDone() && time.Since(t.child.started) > t.connectWait {
			t.stopChild() // bounded: a cloudflared that never connects is started again
			setBoxTunnel("stopped", "tunnel_not_connecting", "no connection to Cloudflare after "+t.connectWait.String())
			return t.backoffMin
		}
		setBoxTunnel("starting", "connecting", "")
		return t.connectWait
	}

	// It runs on this token. Say so, and the service drops what the old one held.
	if saved.RotationID != "" && !saved.Confirmed {
		var confirmed struct {
			Confirmed bool `json:"confirmed"`
		}
		cErr := t.coord.call(ctx, http.MethodPost, "/box/self/tunnel-token/confirm", map[string]any{"rotationId": saved.RotationID}, &confirmed)
		if cErr == nil && confirmed.Confirmed {
			saved.Confirmed = true
			_ = t.save(saved)
		} else {
			setBoxTunnel("running", "rotation_not_confirmed", fmt.Sprint(cErr))
			return t.poll
		}
	}
	setBoxTunnel("running", "", coordDetail)
	return t.poll
}

func (t *boxTunnel) openToken(sealed string) ([]byte, error) {
	keys, err := t.keys()
	if err != nil {
		return nil, err
	}
	token, err := openBoxSealed(keys.PrivateKey[:], t.boxID(), sealed)
	if err != nil {
		return nil, err
	}
	if len(token) == 0 || len(token) > 8<<10 || bytes.ContainsAny(token, " \t\r\n\x00") {
		return nil, errBoxSeal
	}
	return token, nil
}

// run supervises until ctx ends.
func (t *boxTunnel) run(ctx context.Context) {
	defer t.stopChild()
	for ctx.Err() == nil {
		wait := t.step(ctx)
		var done, registered <-chan struct{}
		if t.child != nil {
			done = t.child.done
			if !t.child.isRegistered() {
				registered = t.child.registered
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-done:
		case <-registered:
		case <-time.After(wait):
		}
	}
}

// runBoxTunnel starts this box's own tunnel. It is on only on a box, and only
// when a coordination service is configured; otherwise it says so once.
func runBoxTunnel(ctx context.Context, s *HTTPServer) {
	if !isYaverBox() {
		setBoxTunnel("off", "not_a_box", "")
		return
	}
	cfg := loadBoxRemoteConfig()
	if cfg.CoordinationURL == "" {
		setBoxTunnel("off", "no_coordination_service", "set coordinationUrl in "+boxRemoteConfigFile+" or YAVER_BOX_COORDINATION_URL")
		return
	}
	coord, err := newBoxCoord(cfg.CoordinationURL, func() string { return s.deviceID })
	if err != nil {
		setBoxTunnel("off", "coordination_address_invalid", err.Error())
		return
	}
	dir, err := ConfigDir()
	if err != nil {
		setBoxTunnel("off", "coordination_address_invalid", err.Error())
		return
	}
	bin := cfg.Cloudflared
	if bin == "" {
		bin = boxCloudflaredPath
	}
	log.Printf("[box-tunnel] this box's own tunnel is on; cloudflared expected at %s", bin)
	t := &boxTunnel{
		coord: coord, dir: dir, bin: bin,
		boxID: func() string { return s.deviceID },
		keys:  LoadOrGenerateKeys,
		onRemoved: func() {
			forgetBoxDirectPhones()
			s.remote().closeBox()
		},
		poll: time.Minute, connectWait: time.Minute,
		backoffMin: 5 * time.Second, backoffMax: 5 * time.Minute, stopWait: 5 * time.Second,
	}
	t.backoff = t.backoffMin
	t.run(ctx)
}

// boxTunnelPort is the port of the tunnel's own listener.
func boxTunnelPort(cfg boxRemoteConfig) int {
	if cfg.TunnelPort > 0 && cfg.TunnelPort < 65536 {
		return cfg.TunnelPort
	}
	return boxTunnelPortDefault
}

// startBoxTunnelListener opens the listener the tunnel is pointed at. Only this
// machine can reach it, and every request on it is treated as one from outside
// whatever it says about itself. Never fatal: the box's own network still works.
func (s *HTTPServer) startBoxTunnelListener(ctx context.Context, handler http.Handler) {
	if !isYaverBox() {
		return
	}
	cfg := loadBoxRemoteConfig()
	if cfg.CoordinationURL == "" {
		return // runBoxTunnel says why the way from outside is off
	}
	port := boxTunnelPort(cfg)
	if port == s.port {
		log.Printf("[box-tunnel] the tunnel's port %d is the box's main port; the tunnel must have its own. Not listening.", port)
		return
	}
	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		log.Printf("[box-tunnel] the tunnel's listener on %s did not start: %v. This box cannot be reached from outside.", addr, err)
		return
	}
	srv := &http.Server{Handler: boxTunnelListener(handler), ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second}
	log.Printf("[box-tunnel] listening for the tunnel on %s", addr)
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()
	go func() {
		if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
			log.Printf("[box-tunnel] the tunnel's listener stopped: %v", err)
		}
	}()
}

type boxDoctorLine struct {
	ok   bool
	text string
}

// boxRemoteDoctor is what `yaver doctor` says on a box. It runs in its own
// process, so it reads what is on disk; the running box reports its live state
// in GET /box/network under "remote".
func boxRemoteDoctor() []boxDoctorLine {
	cfg := loadBoxRemoteConfig()
	var out []boxDoctorLine
	if _, reason := boxSignInKeys(cfg.SignInKeys); reason != "" {
		out = append(out, boxDoctorLine{false, "off: " + reason + ". The box checks every request from outside with the sign-in public key; put it in " + boxRemoteConfigFile + " (signInKeys) or YAVER_BOX_SIGNIN_KEYS."})
	} else {
		out = append(out, boxDoctorLine{true, "the sign-in public key is set"})
	}
	if cfg.CoordinationURL == "" {
		return append(out, boxDoctorLine{false, "off: no_coordination_service. Set coordinationUrl in " + boxRemoteConfigFile + " or YAVER_BOX_COORDINATION_URL."})
	}
	if _, err := newBoxCoord(cfg.CoordinationURL, func() string { return "" }); err != nil {
		return append(out, boxDoctorLine{false, "off: coordination_address_invalid. " + err.Error()})
	}
	out = append(out, boxDoctorLine{true, fmt.Sprintf("coordination service set; the tunnel must point at 127.0.0.1:%d", boxTunnelPort(cfg))})
	bin := cfg.Cloudflared
	if bin == "" {
		bin = boxCloudflaredPath
	}
	if fi, err := os.Stat(bin); err != nil || fi.IsDir() || fi.Mode()&0o111 == 0 {
		out = append(out, boxDoctorLine{false, "no_cloudflared: expected at " + bin + ". It comes with the box image; update the box. It is never downloaded by the box itself."})
	} else {
		out = append(out, boxDoctorLine{true, "cloudflared is at " + bin})
	}
	dir, err := ConfigDir()
	if err != nil {
		return append(out, boxDoctorLine{false, err.Error()})
	}
	fi, err := os.Stat(filepath.Join(dir, boxTunnelTokenFile))
	switch {
	case err != nil || fi.Size() == 0:
		out = append(out, boxDoctorLine{false, "no_token_yet: this box has not received its tunnel credential. Add it to an account from the Yaver app, next to the box."})
	case fi.Mode().Perm()&0o077 != 0:
		out = append(out, boxDoctorLine{false, "the tunnel credential can be read by others on this box; it must be owner-only (0600)"})
	default:
		out = append(out, boxDoctorLine{true, "the tunnel credential is stored, owner-only"})
	}
	return out
}
