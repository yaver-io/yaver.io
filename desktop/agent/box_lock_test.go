package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func lockForTest(t *testing.T) (lock, unlock func()) {
	t.Helper()
	old := boxLockPath
	boxLockPath = filepath.Join(t.TempDir(), "locked")
	t.Cleanup(func() { boxLockPath = old })
	t.Setenv("YAVER_BOX", "1")
	return func() {
			if err := os.WriteFile(boxLockPath, nil, 0o644); err != nil {
				t.Fatal(err)
			}
		}, func() {
			if err := os.Remove(boxLockPath); err != nil {
				t.Fatal(err)
			}
		}
}

func TestLockedBoxRefusesEveryWayToThePC(t *testing.T) {
	lock, unlock := lockForTest(t)
	old := physicalKVM
	defer func() { physicalKVM = old; captureStream.stop() }()
	var asked []string
	bridge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/challenge" {
			_, _ = w.Write([]byte(`{"nonce":"` + strings.Repeat("n", 32) + `"}`))
			return
		}
		asked = append(asked, r.URL.Path)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "protocol": physicalKVMProtocol, "armed": true, "usbReady": true})
	}))
	defer bridge.Close()
	physicalKVM = newPhysicalKVMManager()
	physicalKVM.loaded = true
	physicalKVM.binding = &physicalKVMBinding{URL: bridge.URL, Token: strings.Repeat("ab", 32), ControllerID: "box"}
	physicalKVM.client = bridge.Client()
	ctx := context.Background()

	lock()
	physicalKVM.session = physicalKVMSession{ID: "s", LeaseID: "l", Opened: time.Now()}
	_, openErr := physicalKVM.open(ctx)
	_, actErr := physicalKVM.action(ctx, "s", map[string]any{"kind": "key", "key": "a"})
	_, wakeErr := physicalKVM.wakePC(ctx)
	_, fwErr := physicalKVM.installFirmware(ctx, make([]byte, 100<<10))
	_, liveErr := boxVideo.join(&boxViewer{})
	for name, err := range map[string]error{
		"live video": liveErr,
		"open":       openErr, "action": actErr, "wake": wakeErr, "firmware": fwErr,
		"keep alive": physicalKVM.heartbeat(ctx, "s"), "picture": startPhysicalKVMCapture(ctx),
		"capture": captureStream.start("x", 5, 640, 360, 7), "power": boxPower.do(ctx, "force_off", true),
	} {
		if !errors.Is(err, errBoxLocked) {
			t.Errorf("%s while locked: %v", name, err)
		}
	}
	if len(asked) != 0 {
		t.Errorf("the stick was asked while locked: %v", asked)
	}
	// Reading the state and letting go of the keys still work.
	if _, err := physicalKVM.status(ctx); err != nil {
		t.Errorf("status while locked: %v", err)
	}
	if err := physicalKVM.releaseAll(ctx); err != nil {
		t.Errorf("letting go of the keys while locked: %v", err)
	}

	unlock()
	if boxLocked() {
		t.Fatal("still locked")
	}
	if _, err := physicalKVM.wakePC(ctx); err != nil {
		t.Errorf("after unlocking: %v", err)
	}
	// Ordinary computers have no such button.
	lock()
	t.Setenv("YAVER_BOX", "")
	if boxLocked() {
		t.Error("an ordinary computer counts as a locked box")
	}
}

func TestLockingEndsWhatIsGoingOn(t *testing.T) {
	lock, _ := lockForTest(t)
	defer captureStream.stop()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	t.Setenv("HOME", t.TempDir())
	go func() { watchBox(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	captureStream.mu.Lock()
	captureStream.on = true
	captureStream.mu.Unlock()
	time.Sleep(500 * time.Millisecond)
	if !captureStream.running() {
		t.Fatal("the picture ended without a lock")
	}
	lock()
	for end := time.Now().Add(8 * time.Second); captureStream.running(); time.Sleep(50 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the picture goes on after locking")
		}
	}
}

func TestBoxScreenFile(t *testing.T) {
	dir := t.TempDir()
	if err := writeBoxScreen(dir, boxScreenState{PC: "on", People: 1, At: 5}); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, "box-screen.json"))
	if string(raw) != `{"pc":"on","people":1,"at":5}` {
		t.Fatalf("%s", raw)
	}
}
