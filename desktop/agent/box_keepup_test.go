package main

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeKeep struct {
	mu      sync.Mutex
	pc      string
	turned  int
	turnErr error
	started []string
	now     time.Time
}

func testKeep(t *testing.T, f *fakeKeep, c boxKeepUpConfig) *boxKeepUp {
	t.Setenv("HOME", t.TempDir())
	file := filepath.Join(t.TempDir(), "k.json")
	k := &boxKeepUp{
		path: func() (string, error) { return file, nil },
		look: func(context.Context) string { f.mu.Lock(); defer f.mu.Unlock(); return f.pc },
		turn: func(context.Context) error { f.mu.Lock(); defer f.mu.Unlock(); f.turned++; return f.turnErr },
		busy: func() bool { return false },
		start: func(_ context.Context, id string) error {
			f.mu.Lock()
			defer f.mu.Unlock()
			f.started = append(f.started, id)
			return nil
		},
		now:   func() time.Time { f.mu.Lock(); defer f.mu.Unlock(); return f.now },
		sleep: func(context.Context, time.Duration) bool { return true },
	}
	if err := k.save(c); err != nil {
		t.Fatal(err)
	}
	return k
}

func TestKeepUpTurnsAPCThatWentOffBackOn(t *testing.T) {
	f := &fakeKeep{pc: "on", now: time.Unix(5000, 0)}
	k := testKeep(t, f, boxKeepUpConfig{KeepOn: true})
	ctx := context.Background()
	if got := k.check(ctx); got != "" || f.turned != 0 {
		t.Fatalf("an on PC is left alone: %q", got)
	}
	f.pc = "off"
	if got := k.check(ctx); got != "" {
		t.Fatalf("one off answer is not enough: %q", got)
	}
	if got := k.check(ctx); got != "on" || f.turned != 1 {
		t.Fatalf("second off answer turns it on: %q turned=%d", got, f.turned)
	}
	f.pc = "unknown"
	if got := k.check(ctx); got != "" || f.turned != 1 {
		t.Fatalf("an unknown state never presses the power button: %q", got)
	}
}

func TestKeepUpIsOffUntilSwitchedOnAndRespectsAPerson(t *testing.T) {
	f := &fakeKeep{pc: "off", now: time.Unix(5000, 0)}
	k := testKeep(t, f, boxKeepUpConfig{})
	ctx := context.Background()
	k.check(ctx)
	k.check(ctx)
	if f.turned != 0 {
		t.Fatal("keep on is off by default")
	}
	k = testKeep(t, f, boxKeepUpConfig{KeepOn: true})
	k.person("off")
	k.check(ctx)
	k.check(ctx)
	k.check(ctx)
	if f.turned != 0 {
		t.Fatal("a PC a person turned off stays off")
	}
	k.person("on")
	k.check(ctx)
	k.check(ctx)
	if f.turned != 1 {
		t.Fatalf("after a person turned it on, keep on works again: %d", f.turned)
	}
}

func TestKeepUpGivesUpAfterThreeTriesAnHour(t *testing.T) {
	f := &fakeKeep{pc: "off", now: time.Unix(5000, 0), turnErr: errors.New("KVM_POWER_CABLE_FAILED: no")}
	k := testKeep(t, f, boxKeepUpConfig{KeepOn: true})
	ctx := context.Background()
	if k.check(ctx); k.check(ctx) != "failed" || k.check(ctx) != "waiting" {
		t.Fatal("the box must not press again while the PC may be starting")
	}
	for i := 0; i < 10; i++ {
		f.mu.Lock()
		f.now = f.now.Add(4 * time.Minute)
		f.mu.Unlock()
		k.check(ctx)
	}
	if f.turned != 3 {
		t.Fatalf("turned %d times, want 3", f.turned)
	}
	f.mu.Lock()
	f.now = f.now.Add(61 * time.Minute)
	f.mu.Unlock()
	k.check(ctx)
	if f.turned != 4 {
		t.Fatalf("after an hour it tries again: %d", f.turned)
	}
	var said bool
	for _, e := range k.events {
		said = said || strings.Contains(e.What, "three tries")
	}
	if !said {
		t.Fatalf("giving up must be told: %+v", k.events)
	}
}

func TestProgramsStartAfterThePCComesUpOnlyWhenItSignsInByItself(t *testing.T) {
	f := &fakeKeep{pc: "off", now: time.Unix(5000, 0)}
	k := testKeep(t, f, boxKeepUpConfig{Start: []string{"claude-terminal"}})
	ctx := context.Background()
	k.check(ctx)
	f.pc = "on"
	if got := k.check(ctx); got != "up" {
		t.Fatalf("without sign-in by itself nothing is typed: %q", got)
	}
	f.pc = "off"
	k = testKeep(t, f, boxKeepUpConfig{SignsIn: true, Start: []string{"claude-terminal", "terminal"}})
	k.check(ctx)
	f.pc = "on"
	if got := k.check(ctx); got != "start" {
		t.Fatalf("got %q", got)
	}
	for i := 0; i < 100; i++ {
		f.mu.Lock()
		n := len(f.started)
		f.mu.Unlock()
		if n == 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if strings.Join(f.started, ",") != "claude-terminal,terminal" {
		t.Fatalf("started %v", f.started)
	}
	if err := k.save(boxKeepUpConfig{Start: []string{"format-disk"}}); err == nil {
		t.Fatal("only known recipes may run after a start")
	}
}
