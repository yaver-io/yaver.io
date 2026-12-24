package main

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAIPresetCommand(t *testing.T) {
	for _, c := range []struct {
		p    boxAIPreset
		want string
	}{
		{boxAIPreset{Tool: "claude"}, "claude"},
		{boxAIPreset{Tool: "claude", Skip: true}, "claude --dangerously-skip-permissions"},
		{boxAIPreset{Tool: "claude", Remote: true, Name: "office-pc"}, "claude --remote-control office-pc"},
		{boxAIPreset{Tool: "codex", Skip: true, Dir: `C:\work\shop`}, `cd "C:\work\shop"; codex --dangerously-bypass-approvals-and-sandbox`},
		{boxAIPreset{Tool: "opencode", Dir: "~/code"}, `cd "~/code"; opencode`},
		{boxAIPreset{Tool: "custom", Custom: " aider --yes "}, "aider --yes"},
	} {
		got, err := c.p.command()
		if err != nil || got != c.want {
			t.Errorf("%+v: got %q, %v; want %q", c.p, got, err, c.want)
		}
	}
	for _, bad := range []boxAIPreset{
		{Tool: "opencode", Skip: true},
		{Tool: "codex", Remote: true, Name: "x"},
		{Tool: "claude", Remote: true, Name: "a b"},
		{Tool: "claude", Remote: true},
		{Tool: "claude", Dir: `x"; rm -rf ~; "`},
		{Tool: "claude", Dir: "$(reboot)"},
		{Tool: "custom", Custom: "a\nb"},
		{Tool: "hal9000"},
	} {
		if got, err := bad.command(); err == nil {
			t.Errorf("%+v must be refused, got %q", bad, got)
		}
	}
}

func TestAIPresetsAreKeptAndCanBeTypedOnEveryLayout(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	old := boxAI
	defer func() { boxAI = old }()
	boxAI = &boxAIStore{file: filepath.Join(t.TempDir(), "ai.json")}
	list := []boxAIPreset{
		{ID: "claude-remote", Label: "Claude, remote", Tool: "claude", Where: "terminal", Skip: true, Remote: true, Name: "pc"},
		{ID: "claude-app", Label: "Claude Desktop", Tool: "claude", Where: "desktop"},
		{ID: "codex", Label: "Codex", Tool: "codex", Where: "terminal", Dir: "~/code"},
	}
	if err := boxAI.setPresets(list); err != nil {
		t.Fatal(err)
	}
	if err := boxAI.setPresets([]boxAIPreset{{ID: "x", Label: "X", Tool: "opencode", Where: "desktop"}}); err == nil {
		t.Fatal("opencode has no desktop program")
	}
	again := &boxAIStore{file: boxAI.file}
	if len(again.get().Presets) != 3 {
		t.Fatalf("not kept: %+v", again.get())
	}
	for _, os := range []string{"windows", "mac", "linux"} {
		for _, l := range boxKeyLayouts {
			pc := boxPC{OS: os, Layout: l.ID}
			for _, p := range list {
				if steps, _, _, err := boxStartable("ai:"+p.ID, pc); err != nil || len(steps) == 0 {
					t.Errorf("%s on %s/%s: %v", p.ID, os, l.ID, err)
				}
			}
			if _, err := typeSteps(pc, boxFindCommands[os]+"\n"); err != nil {
				t.Errorf("find on %s/%s: %v", os, l.ID, err)
			}
		}
	}
	if _, _, _, err := boxStartable("ai:nope", boxPCDefault); err == nil {
		t.Fatal("an unknown preset must be refused")
	}
	if _, _, _, err := boxStartable("list-programs", boxPCDefault); err == nil {
		t.Fatal("the program list is not something to start")
	}
}

func TestAIToolsAreFoundFromScreenText(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	found := parseAIFound("PS C:\\> cls; \"claude\",\"codex\" | ForEach-Object { \"YT \" + $_ }\nYT claude C:\\Users\\k\\AppData\\Roaming\\npm\\claude.ps1\nYT opencode /usr/local/bin/opencode\nYT emacs /usr/bin/emacs\n")
	if len(found) != 2 || found["opencode"] != "/usr/local/bin/opencode" || !strings.HasSuffix(found["claude"], "claude.ps1") {
		t.Fatalf("%+v", found)
	}
	f := &fakeScreen{now: time.Unix(1000, 0)}
	f.show(testPicture(t, 10))
	f.onSleep = func(f *fakeScreen) { f.mu.Lock(); f.frameAt = f.now; f.mu.Unlock() }
	r := testRunner(f, func(context.Context, map[string]any) error { return nil })
	oldRead := boxReadText
	defer func() { boxReadText = oldRead }()
	boxReadText = func(context.Context, []byte) (string, error) { return "YT codex /opt/homebrew/bin/codex\n", nil }
	store := &boxAIStore{file: filepath.Join(t.TempDir(), "ai.json")}
	got, err := store.find(context.Background(), r, boxPC{OS: "mac", Layout: "us"})
	if err != nil || got["codex"] != "/opt/homebrew/bin/codex" || store.get().Found["codex"] == "" || store.get().FoundAt != f.now.Unix() {
		t.Fatalf("%+v %v %+v", got, err, store.get())
	}
}
