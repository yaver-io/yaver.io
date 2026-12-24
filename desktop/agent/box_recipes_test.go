package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestBoxTypingFollowsThePCLayout(t *testing.T) {
	us := boxPC{OS: "windows", Layout: "us"}
	got, err := us.typeStrokes("a|B\n", 0)
	if err != nil {
		t.Fatal(err)
	}
	want := []boxStroke{{0x04, 0}, {0x31, boxModShift}, {0x05, boxModShift}, boxKeyEnter}
	if len(got) != len(want) {
		t.Fatalf("got %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("stroke %d: got %v want %v", i, got[i], want[i])
		}
	}
	// Turkish Q: | and $ are on AltGr, and ^ waits for a second key on Windows.
	tr := boxPC{OS: "windows", Layout: "tr"}
	pipe, _ := tr.strokesFor('|')
	if len(pipe) != 1 || pipe[0][1] != boxModAltGr {
		t.Fatalf("tr pipe: %v", pipe)
	}
	caret, _ := tr.strokesFor('^')
	if len(caret) != 2 || caret[1] != boxKeySpace {
		t.Fatalf("tr caret must be followed by a space: %v", caret)
	}
	if _, err := us.typeStrokes("ş", 0); err == nil || !strings.Contains(err.Error(), "KVM_TEXT_LAYOUT_UNSUPPORTED") {
		t.Fatalf("a character the layout lacks must be refused, got %v", err)
	}
}

func TestEveryRecipeCanBeTypedOnEveryLayout(t *testing.T) {
	ids := []string{"list-programs"}
	for _, r := range boxRecipeList {
		ids = append(ids, r.ID)
	}
	for _, os := range []string{"windows", "mac", "linux"} {
		for _, l := range boxKeyLayouts {
			pc := boxPC{OS: os, Layout: l.ID}
			for _, id := range ids {
				steps, _, err := boxRecipeSteps(id, pc)
				if err != nil || len(steps) == 0 {
					t.Errorf("%s on %s/%s: %v", id, os, l.ID, err)
				}
				for _, s := range steps {
					if len(s.Strokes) > boxStrokesPerAction {
						t.Errorf("%s on %s/%s: %d strokes in one action", id, os, l.ID, len(s.Strokes))
					}
				}
			}
			for _, force := range []bool{false, true} {
				if _, err := typeSteps(pc, boxStopCommand(os, 4242, force)+"\n"); err != nil {
					t.Errorf("stop on %s/%s: %v", os, l.ID, err)
				}
			}
		}
	}
}

func TestBoxPCIsKeptOnTheBox(t *testing.T) {
	store := &boxPCStore{file: filepath.Join(t.TempDir(), "pc.json")}
	if store.get() != boxPCDefault {
		t.Fatal("a new box starts with the default PC")
	}
	if err := store.set(boxPC{OS: "amiga", Layout: "us"}); err == nil {
		t.Fatal("an unknown system must be refused")
	}
	if err := store.set(boxPC{OS: "linux", Layout: "tr"}); err != nil {
		t.Fatal(err)
	}
	again := &boxPCStore{file: store.file}
	if got := again.get(); got.OS != "linux" || got.Layout != "tr" {
		t.Fatalf("not kept: %+v", got)
	}
}

func TestProcessListIsReadFromScreenText(t *testing.T) {
	text := `PS C:\Users\k> cls; Get-Process | ForEach-Object { "YV " + $_.Id + " " }
YV 4312 1024 880 chrome
 YV 88 12,5 3.1 Code Helper (Renderer)
YW 7 @ 12 System
YV 4312 1 1 chrome
YV abc 1 1 broken
some other line`
	rows := parseProcessText(text)
	if len(rows) != 3 {
		t.Fatalf("rows: %+v", rows)
	}
	if rows[0].PID != 4312 || rows[0].Name != "chrome" || rows[0].Mem != "880" {
		t.Fatalf("first: %+v", rows[0])
	}
	if rows[1].CPU != "12.5" || rows[1].Name != "Code Helper (Renderer)" {
		t.Fatalf("second: %+v", rows[1])
	}
	if rows[2].PID != 7 || rows[2].CPU != "0" {
		t.Fatalf("a V read as W still counts: %+v", rows[2])
	}
}

func testPicture(t *testing.T, mark int) []byte {
	img := image.NewGray(image.Rect(0, 0, 320, 180))
	for i := range img.Pix {
		img.Pix[i] = 200
	}
	for y := 20; y < 60; y++ {
		for x := mark; x < mark+80 && x < 320; x++ {
			img.SetGray(x, y, color.Gray{Y: 20})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// fakeScreen is a clock and a picture the test moves by hand.
type fakeScreen struct {
	mu      sync.Mutex
	now     time.Time
	frame   []byte
	frameAt time.Time
	onSleep func(f *fakeScreen)
}

func (f *fakeScreen) watch() *boxScreenWatch {
	return &boxScreenWatch{
		frames: func() ([]byte, time.Time) { f.mu.Lock(); defer f.mu.Unlock(); return f.frame, f.frameAt },
		now:    func() time.Time { f.mu.Lock(); defer f.mu.Unlock(); return f.now },
		sleep: func(ctx context.Context, d time.Duration) bool {
			if ctx.Err() != nil {
				return false
			}
			f.mu.Lock()
			f.now = f.now.Add(d)
			hook := f.onSleep
			f.mu.Unlock()
			if hook != nil {
				hook(f)
			}
			return true
		},
	}
}

func (f *fakeScreen) show(frame []byte) {
	f.mu.Lock()
	f.frame, f.frameAt = frame, f.now
	f.mu.Unlock()
}

func TestSettleWaitsUntilThePictureIsStill(t *testing.T) {
	f := &fakeScreen{now: time.Unix(1000, 0)}
	a, b := testPicture(t, 10), testPicture(t, 200)
	f.show(a)
	start := f.now
	// The picture keeps changing for the first second, then stays.
	f.onSleep = func(f *fakeScreen) {
		f.mu.Lock()
		since := f.now.Sub(start)
		f.mu.Unlock()
		if since < time.Second {
			if (since/(150*time.Millisecond))%2 == 0 {
				f.show(b)
			} else {
				f.show(a)
			}
		} else {
			f.mu.Lock()
			f.frameAt = f.now // same picture, fresh
			f.mu.Unlock()
		}
	}
	w := f.watch()
	if !w.settle(context.Background(), 700*time.Millisecond, 10*time.Second) {
		t.Fatal("settle gave up")
	}
	waited := f.now.Sub(start)
	if waited < 1500*time.Millisecond || waited > 2500*time.Millisecond {
		t.Fatalf("waited %v, want about 1.7 s", waited)
	}
}

func TestSettleWithoutPictureIsAShortFixedWait(t *testing.T) {
	f := &fakeScreen{now: time.Unix(1000, 0)}
	start := f.now
	if !f.watch().settle(context.Background(), 700*time.Millisecond, 8*time.Second) {
		t.Fatal("must not fail")
	}
	if got := f.now.Sub(start); got != 2500*time.Millisecond {
		t.Fatalf("waited %v", got)
	}
}

func TestScreenTellsIdleFromBusy(t *testing.T) {
	f := &fakeScreen{now: time.Unix(1000, 0)}
	w := f.watch()
	if r := w.report(false); r.Picture || r.Kind != "none" {
		t.Fatalf("no picture: %+v", r)
	}
	f.show(testPicture(t, 10))
	if r := w.report(false); r.Activity != "busy" || r.Kind != "picture" {
		t.Fatalf("fresh picture: %+v", r)
	}
	f.mu.Lock()
	f.now = f.now.Add(5 * time.Minute)
	f.frameAt = f.now
	f.mu.Unlock()
	if r := w.report(false); r.Activity != "idle" || r.IdleSec != 300 {
		t.Fatalf("after five still minutes: %+v", r)
	}
	if r := w.report(true); r.Kind != "bios" {
		t.Fatalf("bios: %+v", r)
	}
}

func testRunner(f *fakeScreen, send func(context.Context, map[string]any) error) *boxRunner {
	return &boxRunner{send: send, screen: f.watch()}
}

func TestRecipeRunsOnTheBoxAndReportsProgress(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	f := &fakeScreen{now: time.Unix(1000, 0)}
	var mu sync.Mutex
	var sent []string
	r := testRunner(f, func(_ context.Context, action map[string]any) error {
		raw, _ := json.Marshal(action["strokes"])
		mu.Lock()
		sent = append(sent, string(raw))
		mu.Unlock()
		return nil
	})
	steps, typed, err := boxRecipeSteps("internet", boxPC{OS: "windows", Layout: "us"})
	if err != nil || !strings.Contains(typed, "ping") {
		t.Fatal(typed, err)
	}
	if _, err := r.start("internet", "Test internet", typed, steps); err != nil {
		t.Fatal(err)
	}
	run := r.wait(context.Background())
	if run.State != "done" || run.Step != run.Steps || run.Steps != len(steps) {
		t.Fatalf("run: %+v", run)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(sent) < 2 || sent[0] != "[[21,8]]" { // Win+R first
		t.Fatalf("sent: %v", sent)
	}
}

func TestRecipeStopsAtTheFirstRefusalAndOneAtATime(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	f := &fakeScreen{now: time.Unix(1000, 0)}
	gate := make(chan struct{})
	calls := 0
	r := testRunner(f, func(ctx context.Context, _ map[string]any) error {
		calls++
		if calls == 1 {
			<-gate
			return nil
		}
		return errors.New("KVM_TAKEN_OVER: another device controls this PC")
	})
	steps := []boxStep{{Strokes: []boxStroke{boxKeyEnter}}, {Strokes: []boxStroke{boxKeyEnter}}, {Strokes: []boxStroke{boxKeyEnter}}}
	if _, err := r.start("x", "X", "", steps); err != nil {
		t.Fatal(err)
	}
	if _, err := r.start("y", "Y", "", steps); err == nil || !strings.Contains(err.Error(), "KVM_RUN_BUSY") {
		t.Fatalf("a second run must wait, got %v", err)
	}
	close(gate)
	run := r.wait(context.Background())
	if run.State != "failed" || run.Step != 2 || !strings.Contains(run.Error, "KVM_TAKEN_OVER") || calls != 2 {
		t.Fatalf("run: %+v calls=%d", run, calls)
	}
}

func TestRecipeCanBeStopped(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	f := &fakeScreen{now: time.Unix(1000, 0)}
	entered := make(chan struct{})
	r := testRunner(f, func(ctx context.Context, _ map[string]any) error {
		close(entered)
		<-ctx.Done()
		return ctx.Err()
	})
	if _, err := r.start("x", "X", "", []boxStep{{Strokes: []boxStroke{boxKeyEnter}}, {Strokes: []boxStroke{boxKeyEnter}}}); err != nil {
		t.Fatal(err)
	}
	<-entered
	r.stop()
	if run := r.wait(context.Background()); run.State != "stopped" {
		t.Fatalf("run: %+v", run)
	}
}

func TestProcessListEndToEndWithAFakeReader(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	f := &fakeScreen{now: time.Unix(1000, 0)}
	f.show(testPicture(t, 10))
	f.onSleep = func(f *fakeScreen) { f.mu.Lock(); f.frameAt = f.now; f.mu.Unlock() }
	r := testRunner(f, func(context.Context, map[string]any) error { return nil })
	old := boxReadText
	defer func() { boxReadText = old }()
	boxReadText = func(context.Context, []byte) (string, error) { return "YV 10 55.0 2.0 Xorg\nYV 22 1.0 0.5 bash\n", nil }
	report, err := r.listProcesses(context.Background(), boxPC{OS: "linux", Layout: "us"})
	if err != nil || len(report.Rows) != 2 || report.CPUUnit != "%" || report.Rows[0].Name != "Xorg" {
		t.Fatalf("%+v %v", report, err)
	}
	boxReadText = func(context.Context, []byte) (string, error) { return "login:", nil }
	if _, err := r.listProcesses(context.Background(), boxPC{OS: "linux", Layout: "us"}); err == nil || !strings.Contains(err.Error(), "KVM_READ_EMPTY") {
		t.Fatalf("a screen without the list must say so, got %v", err)
	}
}

func TestGuestsMayRunRecipesButNotChangeThePC(t *testing.T) {
	for _, yes := range []string{"GET /kvm/recipes", "POST /kvm/run", "DELETE /kvm/run", "POST /kvm/processes", "POST /kvm/processes/stop", "GET /kvm/screen"} {
		m, p, _ := strings.Cut(yes, " ")
		if !boxGuestMay(m, p) {
			t.Errorf("guest should be allowed %s", yes)
		}
	}
	if boxGuestMay("POST", "/kvm/pc") {
		t.Error("only the owner sets the PC's system and layout")
	}
}
