package main

// box_lock.go: the button on the side of the box locks it, like a phone. While it
// is locked nobody sees or controls the PC from afar, the owner included. Only the
// button unlocks it: the lock is a file this program may read but not remove
// (written by hardware/yaver-box/yaver_box_screen.py, which runs as root).
//
// The same file tells the box's own small screen what to show.

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"
)

var (
	boxLockPath  = "/var/lib/yaver-box-lock/locked"
	errBoxLocked = errors.New("KVM_LOCKED: the box is locked; hold the button on its side for 2 seconds to unlock it")

	boxLastFrameAsked atomic.Int64 // when a phone last asked for a single picture
)

// boxLocked fails closed: a lock that cannot be read counts as locked.
func boxLocked() bool {
	if !isYaverBox() {
		return false
	}
	_, err := os.Stat(boxLockPath)
	return !errors.Is(err, os.ErrNotExist)
}

// boxLockStops says whether a request to the stick must wait for the unlock.
// Reading its state and letting go of all keys always work.
func boxLockStops(method, path string) bool {
	if method == http.MethodGet {
		return false
	}
	switch path {
	case "/v1/release-all", "/v1/session/close":
		return false
	}
	return boxLocked()
}

// boxScreenState is what the box's own screen shows about the PC.
type boxScreenState struct {
	PC     string `json:"pc"`     // on | off | unknown
	People int    `json:"people"` // who watch or control now
	At     int64  `json:"at"`
}

func boxPeople(now time.Time) int {
	boxVideo.mu.Lock()
	n := len(boxVideo.viewers)
	boxVideo.mu.Unlock()
	if n == 0 && now.UnixNano()-boxLastFrameAsked.Load() < int64(10*time.Second) {
		n = 1 // single pictures instead of live video
	}
	return n
}

func writeBoxScreen(dir string, state boxScreenState) error {
	raw, err := json.Marshal(state)
	if err != nil {
		return err
	}
	path := filepath.Join(dir, "box-screen.json")
	if err := os.WriteFile(path+".tmp", raw, 0o600); err != nil {
		return err
	}
	return os.Rename(path+".tmp", path)
}

// lockBox ends everything that is going on at the moment the button is held.
func lockBox(ctx context.Context) {
	log.Printf("[box] locked with its button")
	boxVideo.closeAll()
	captureStream.stop()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := physicalKVM.releaseAll(ctx); err != nil && !strings.Contains(err.Error(), "KVM_NOT_PAIRED") {
		log.Printf("[box] letting go of the keys: %v", err)
	}
}

func watchBox(ctx context.Context) {
	dir, err := ConfigDir()
	if err != nil {
		log.Printf("[box] screen: %v", err)
	}
	was, state, looked := false, boxScreenState{}, time.Time{}
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		locked := boxLocked()
		// Also when something slipped in at the very moment of locking.
		if locked && (!was || captureStream.running()) {
			lockBox(ctx)
		}
		was = locked
		now := time.Now()
		people := boxPeople(now)
		if dir == "" || (people == state.People && now.Sub(looked) < 5*time.Second) {
			continue
		}
		if now.Sub(looked) >= 5*time.Second {
			state.PC, _, _ = boxPower.look(ctx)
			looked = now
		}
		state.People, state.At = people, now.Unix()
		if err := writeBoxScreen(dir, state); err != nil {
			log.Printf("[box] screen: %v", err)
			dir = "" // said once is enough
		}
	}
}
