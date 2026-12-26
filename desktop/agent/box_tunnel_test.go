package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/curve25519"
)

// sealForBox is signin/seal.go::sealTo, written again: signin is its own module
// and a main package, so its code cannot be imported here.
func sealForBox(t *testing.T, boxPublic []byte, boxID string, plain []byte) string {
	t.Helper()
	pub, err := ecdh.X25519().NewPublicKey(boxPublic)
	if err != nil {
		t.Fatal(err)
	}
	eph, _ := ecdh.X25519().GenerateKey(rand.Reader)
	shared, err := eph.ECDH(pub)
	if err != nil {
		t.Fatal(err)
	}
	salt := append(append([]byte{}, eph.PublicKey().Bytes()...), boxPublic...)
	key, _ := hkdf.Key(sha256.New, shared, salt, "yaver-box-seal-v1", 32)
	block, _ := aes.NewCipher(key)
	aead, _ := cipher.NewGCM(block)
	nonce := make([]byte, aead.NonceSize())
	rand.Read(nonce)
	out := append([]byte{0x01}, eph.PublicKey().Bytes()...)
	out = append(out, nonce...)
	return base64.RawURLEncoding.EncodeToString(aead.Seal(out, nonce, plain, []byte(boxID)))
}

func TestOpenBoxSealedMatchesSignin(t *testing.T) {
	// Made on 25.12.2026 by running signin/seal.go::sealTo itself (a copy of the
	// file in a scratch module) for the private key 01 02 .. 20, so the box is
	// checked against the service's own code and not only against this test's.
	const fromSignin = "AbhbZHYVQjIR9xxfVvmWmXzheN7rTNd0R-Xrwo-SljcFLOlqEoaWaqCViBDAgyKF-5APOrXGJ1Yf8fMb4ZaVkcoig2pwuxeo7_UayIHSIYXGCn-qDquXUWJ1LDwBX6Wf"
	priv := make([]byte, 32)
	for i := range priv {
		priv[i] = byte(i + 1)
	}
	plain, err := openBoxSealed(priv, "box-example-0001", fromSignin)
	if err != nil || string(plain) != "example-tunnel-token-not-a-real-one" {
		t.Fatalf("a value sealed by signin does not open: %q %v", plain, err)
	}
	if _, err := openBoxSealed(priv, "box-example-0002", fromSignin); err == nil {
		t.Fatalf("a token sealed for another box id opened")
	}

	rand.Read(priv)
	pub, _ := curve25519.X25519(priv, curve25519.Basepoint)
	sealed := sealForBox(t, pub, "box-1", []byte("tunnel-token"))
	if plain, err := openBoxSealed(priv, "box-1", sealed); err != nil || string(plain) != "tunnel-token" {
		t.Fatalf("round trip: %q %v", plain, err)
	}
	other := make([]byte, 32)
	rand.Read(other)
	if _, err := openBoxSealed(other, "box-1", sealed); err == nil {
		t.Fatalf("another box's key opened it")
	}
	raw, _ := base64.RawURLEncoding.DecodeString(sealed)
	raw[len(raw)-1] ^= 1
	if _, err := openBoxSealed(priv, "box-1", base64.RawURLEncoding.EncodeToString(raw)); err == nil {
		t.Fatalf("a changed token opened")
	}
	for _, bad := range []string{"", "AQ", sealed + "=", "!" + sealed} {
		if _, err := openBoxSealed(priv, "box-1", bad); err == nil {
			t.Fatalf("%q opened", bad)
		}
	}
}

// ── The supervisor, against a stand-in service and a fake cloudflared ──

type tunnelRig struct {
	t     *testing.T
	dir   string // the box's config directory
	work  string // where the fake cloudflared writes what it saw
	coord *fakeCoord
	keys  *DeviceKeys
	tun   *boxTunnel
	gone  int // times the box was told it has no owner
}

// fakeCloudflared writes a small script that stands in for cloudflared. It
// records its arguments and the token it was given by file, says what the real
// one says when it is connected, and then stays up like a daemon.
func fakeCloudflared(t *testing.T, work, behaviour string) string {
	t.Helper()
	path := filepath.Join(work, "cloudflared")
	script := "#!/bin/sh\n" +
		"echo \"$@\" >> '" + work + "/args'\n" +
		"cat \"$5\" > '" + work + "/token-seen'\n" +
		behaviour + "\n"
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

const (
	cloudflaredConnects   = "echo '2026-12-25T00:00:00Z INF Registered tunnel connection connIndex=0'\nexec sleep 300"
	cloudflaredNeverJoins = "exec sleep 300"
	cloudflaredDies       = "echo 'ERR the tunnel credential was refused' >&2\nexit 1"
)

func newTunnelRig(t *testing.T) *tunnelRig {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake cloudflared is a shell script")
	}
	r := &tunnelRig{t: t, dir: t.TempDir(), work: t.TempDir(), keys: &DeviceKeys{}}
	rand.Read(r.keys.PrivateKey[:])
	pub, _ := curve25519.X25519(r.keys.PrivateKey[:], curve25519.Basepoint)
	copy(r.keys.PublicKey[:], pub)
	devicePub, devicePriv, _ := ed25519.GenerateKey(rand.Reader)
	r.coord = newFakeCoord(t, "box-1", devicePub, time.Now)
	coord, err := newBoxCoord(r.coord.srv.URL, func() string { return "box-1" })
	if err != nil {
		t.Fatal(err)
	}
	coord.signer = func() (*DeviceSigningKey, error) {
		return &DeviceSigningKey{Public: devicePub, Private: devicePriv}, nil
	}
	r.tun = &boxTunnel{
		coord: coord, dir: r.dir, bin: filepath.Join(r.work, "cloudflared"),
		boxID:     func() string { return "box-1" },
		keys:      func() (*DeviceKeys, error) { return r.keys, nil },
		onRemoved: func() { r.gone++ },
		// A new script's first start can take a second on macOS; the wait is long
		// enough for that.
		poll: 40 * time.Millisecond, connectWait: 5 * time.Second,
		backoffMin: 20 * time.Millisecond, backoffMax: 80 * time.Millisecond, stopWait: 2 * time.Second,
	}
	r.tun.backoff = r.tun.backoffMin
	setBoxTunnel("off", "not_started", "")
	return r
}

func (r *tunnelRig) queue(rotation, token string) {
	sealed := sealForBox(r.t, r.keys.PublicKey[:], "box-1", []byte(token))
	r.coord.set(func() { r.coord.pending = map[string]any{"rotationId": rotation, "sealed": sealed} })
}

func (r *tunnelRig) file(name string) string {
	raw, _ := os.ReadFile(filepath.Join(r.work, name))
	return string(raw)
}

func (r *tunnelRig) starts() int { return strings.Count(r.file("args"), "\n") }

// until waits for a state with a deadline, so a hung supervisor fails the test
// by name instead of hanging it.
func (r *tunnelRig) until(what string, ok func() bool) {
	r.t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		if ok() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	s := boxTunnelStatus()
	r.t.Fatalf("%s: not reached in 8 s; state %q reason %q detail %q", what, s.State, s.Reason, s.Detail)
}

func (r *tunnelRig) is(state, reason string) func() bool {
	return func() bool { s := boxTunnelStatus(); return s.State == state && s.Reason == reason }
}

func (r *tunnelRig) confirmed() []string {
	r.coord.mu.Lock()
	defer r.coord.mu.Unlock()
	return append([]string{}, r.coord.confirmed...)
}

func TestBoxTunnelNamesWhyItIsNotUp(t *testing.T) {
	r := newTunnelRig(t)
	ctx := context.Background()

	// No cloudflared on the box: named, and nothing is downloaded.
	r.queue("rot-1", "token-one")
	r.tun.step(ctx)
	if !r.is("stopped", "no_cloudflared")() || !strings.Contains(boxTunnelStatus().Detail, r.tun.bin) {
		t.Fatalf("no cloudflared: %+v", boxTunnelStatus())
	}
	if _, err := os.Stat(r.tun.bin); err == nil {
		t.Fatalf("the box fetched a cloudflared by itself")
	}
	if text := boxTunnelReasonText("no_cloudflared"); !strings.Contains(text, "box") || strings.Contains(strings.ToLower(text), "token") {
		t.Fatalf("the sentence for the owner: %q", text)
	}

	// cloudflared is there, but the service has nothing for this box yet.
	other := newTunnelRig(t)
	fakeCloudflared(t, other.work, cloudflaredConnects)
	other.tun.step(ctx)
	if !other.is("stopped", "no_token_yet")() {
		t.Fatalf("no token: %+v", boxTunnelStatus())
	}

	// The service cannot be reached and the box has no token.
	other.coord.set(func() { other.coord.down = true })
	other.tun.step(ctx)
	if !other.is("stopped", "coordination_unreachable")() {
		t.Fatalf("service down: %+v", boxTunnelStatus())
	}

	// The service does not know this box's key.
	other.coord.set(func() { other.coord.down = false; other.coord.boxID = "another-box" })
	other.tun.step(ctx)
	if !other.is("stopped", "box_not_known")() {
		t.Fatalf("unknown box: %+v", boxTunnelStatus())
	}

	// The box's clock is off.
	other.coord.set(func() {
		other.coord.boxID = "box-1"
		other.coord.now = func() time.Time { return time.Now().Add(time.Hour) }
	})
	other.tun.step(ctx)
	if !other.is("stopped", "clock_wrong")() {
		t.Fatalf("clock: %+v", boxTunnelStatus())
	}

	// A token sealed for another box is not written and not run.
	other.coord.set(func() { other.coord.now = time.Now })
	sealed := sealForBox(t, other.keys.PublicKey[:], "box-2", []byte("token-for-another-box"))
	other.coord.set(func() { other.coord.pending = map[string]any{"rotationId": "rot-x", "sealed": sealed} })
	other.tun.step(ctx)
	if !other.is("stopped", "token_unreadable")() {
		t.Fatalf("foreign token: %+v", boxTunnelStatus())
	}
	if other.tun.hasToken() || other.starts() != 0 {
		t.Fatalf("a token for another box was kept or run")
	}
}

func TestBoxTunnelFetchesRunsRotatesAndIsRemoved(t *testing.T) {
	r := newTunnelRig(t)
	fakeCloudflared(t, r.work, cloudflaredConnects)
	r.queue("rot-1", "token-one")
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { r.tun.run(ctx); close(done) }()
	defer func() {
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("the supervisor did not stop")
		}
	}()

	r.until("running on the first token", func() bool { return r.is("running", "")() && len(r.confirmed()) == 1 })
	if got := r.confirmed(); got[0] != "rot-1" {
		t.Fatalf("confirmed %v", got)
	}
	// The token is in an owner-only file, was read from that file, and is not
	// on the command line.
	fi, err := os.Stat(r.tun.tokenPath())
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("token file: %v %v", fi, err)
	}
	if raw, _ := os.ReadFile(r.tun.tokenPath()); string(raw) != "token-one" {
		t.Fatalf("token file holds %q", raw)
	}
	if seen := r.file("token-seen"); seen != "token-one" {
		t.Fatalf("cloudflared read %q", seen)
	}
	args := r.file("args")
	if !strings.Contains(args, "tunnel --no-autoupdate run --token-file "+r.tun.tokenPath()) || strings.Contains(args, "token-one") {
		t.Fatalf("cloudflared was started with: %q", args)
	}
	if saved := r.tun.loadSaved(); saved.RotationID != "rot-1" || !saved.Confirmed {
		t.Fatalf("saved: %+v", saved)
	}
	if r.starts() != 1 {
		t.Fatalf("cloudflared was started %d times", r.starts())
	}

	// Rotation with nobody at the box: new token, restart, confirm.
	r.queue("rot-2", "token-two")
	r.until("running on the rotated token", func() bool { return len(r.confirmed()) == 2 && r.is("running", "")() })
	if got := r.confirmed(); got[1] != "rot-2" {
		t.Fatalf("confirmed %v", got)
	}
	if seen := r.file("token-seen"); seen != "token-two" {
		t.Fatalf("after rotation cloudflared read %q", seen)
	}
	if r.starts() != 2 {
		t.Fatalf("cloudflared was started %d times, want 2", r.starts())
	}

	// The service is unreachable: the tunnel it already has keeps running.
	r.coord.set(func() { r.coord.down = true })
	time.Sleep(200 * time.Millisecond)
	if !r.is("running", "")() || r.starts() != 2 {
		t.Fatalf("service down: %+v, starts %d", boxTunnelStatus(), r.starts())
	}
	r.coord.set(func() { r.coord.down = false })

	// The box was removed from its account.
	r.coord.set(func() { r.coord.closed = true })
	r.until("removed", r.is("stopped", "box_removed"))
	if r.tun.hasToken() || r.gone == 0 {
		t.Fatalf("a removed box kept its tunnel token (gone=%d)", r.gone)
	}
	if _, err := os.Stat(r.tun.statePath()); err == nil {
		t.Fatalf("a removed box kept its tunnel state")
	}
	starts := r.starts()
	time.Sleep(200 * time.Millisecond)
	if r.starts() != starts {
		t.Fatalf("a removed box started cloudflared again")
	}
}

func TestBoxTunnelRestartsBounded(t *testing.T) {
	r := newTunnelRig(t)
	fakeCloudflared(t, r.work, cloudflaredDies)
	r.tun.connectWait = 1500 * time.Millisecond
	r.queue("rot-1", "token-one")
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { r.tun.run(ctx); close(done) }()

	r.until("stopped is named", r.is("stopped", "tunnel_stopped"))
	time.Sleep(600 * time.Millisecond)
	// 20 ms, 40, 80, 80, ...: at most about ten starts in this time, not hundreds.
	if n := r.starts(); n < 2 || n > 14 {
		t.Fatalf("cloudflared was started %d times in 0.6 s", n)
	}
	if got := r.confirmed(); len(got) != 0 {
		t.Fatalf("a token that never ran was confirmed: %v", got)
	}

	// A cloudflared that stays up but never connects is stopped and named.
	fakeCloudflared(t, r.work, cloudflaredNeverJoins)
	r.until("not connecting is named", r.is("stopped", "tunnel_not_connecting"))
	if got := r.confirmed(); len(got) != 0 {
		t.Fatalf("a token that never connected was confirmed: %v", got)
	}

	// Once it connects it is running, and only then confirmed.
	fakeCloudflared(t, r.work, cloudflaredConnects)
	r.until("running", func() bool { return r.is("running", "")() && len(r.confirmed()) == 1 })

	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the supervisor did not stop")
	}
}

func TestBoxTunnelIsOffUnlessConfigured(t *testing.T) {
	t.Setenv("YAVER_CONFIG_DIR", t.TempDir())
	t.Setenv("YAVER_BOX_COORDINATION_URL", "")
	t.Setenv("YAVER_BOX_SIGNIN_KEYS", "")
	s := &HTTPServer{deviceID: "box-1"}

	t.Setenv("YAVER_BOX", "")
	runBoxTunnel(context.Background(), s) // returns at once
	if got := boxTunnelStatus(); got.State != "off" || got.Reason != "not_a_box" {
		t.Fatalf("not a box: %+v", got)
	}
	t.Setenv("YAVER_BOX", "1")
	runBoxTunnel(context.Background(), s)
	if got := boxTunnelStatus(); got.State != "off" || got.Reason != "no_coordination_service" {
		t.Fatalf("no service: %+v", got)
	}
	t.Setenv("YAVER_BOX_COORDINATION_URL", "http://coordination.example")
	runBoxTunnel(context.Background(), s)
	if got := boxTunnelStatus(); got.State != "off" || got.Reason != "coordination_address_invalid" {
		t.Fatalf("plain http: %+v", got)
	}
	// And the grant way is off, by name, with no key configured.
	if rm := s.remote(); rm.on() || rm.offReason != "no_sign_in_key" {
		t.Fatalf("with no sign-in key the grant way is not off: %q", rm.offReason)
	}
	lines := boxRemoteDoctor()
	if len(lines) == 0 || lines[0].ok {
		t.Fatalf("doctor does not say it is off: %+v", lines)
	}
}
