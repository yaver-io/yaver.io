package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

// boxMCPAsk speaks MCP to a real server over HTTP, as the owner's AI tool does.
func boxMCPAsk(t *testing.T, base, token, method string, params any) map[string]any {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	req, _ := http.NewRequest(http.MethodPost, base+"/mcp", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := (&http.Client{Timeout: 20 * time.Second}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("%s = %d", method, resp.StatusCode)
	}
	var reply struct {
		Result map[string]any `json:"result"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&reply); err != nil {
		t.Fatal(err)
	}
	return reply.Result
}

type boxToolAnswer struct {
	isError bool
	text    string
	image   []byte
	fields  map[string]any // the text, when it is JSON
}

func boxMCPUse(t *testing.T, base, tool string, args map[string]any) boxToolAnswer {
	t.Helper()
	res := boxMCPAsk(t, base, "owner-token", "tools/call", map[string]any{"name": tool, "arguments": args})
	var a boxToolAnswer
	a.isError, _ = res["isError"].(bool)
	content, _ := res["content"].([]any)
	for _, c := range content {
		block, _ := c.(map[string]any)
		switch block["type"] {
		case "text":
			if a.text == "" {
				a.text, _ = block["text"].(string)
			}
		case "image":
			data, _ := block["data"].(string)
			a.image, _ = base64.StdEncoding.DecodeString(data)
			if block["mimeType"] != "image/jpeg" {
				t.Errorf("%s: picture type %v", tool, block["mimeType"])
			}
		}
	}
	_ = json.Unmarshal([]byte(a.text), &a.fields)
	return a
}

func (a boxToolAnswer) code() string {
	code, _ := a.fields["code"].(string)
	return code
}

// fakeBoxPC stands in for the stick, the picture and the stores of a box.
type fakeBoxPC struct {
	mu      sync.Mutex
	sent    []map[string]any
	powered []string
	picture []byte
}

func (f *fakeBoxPC) actions() []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]map[string]any{}, f.sent...)
}

func boxTestPicture(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 64, 36))
	for y := 0; y < 36; y++ {
		for x := 0; x < 64; x++ {
			img.Set(x, y, color.RGBA{uint8(4 * x), uint8(7 * y), 200, 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// startFakeBox starts a real server in box mode in front of a fake PC.
func startFakeBox(t *testing.T) (string, *fakeBoxPC) {
	t.Helper()
	t.Setenv("YAVER_BOX", "1")
	f := &fakeBoxPC{picture: boxTestPicture(t)}
	dir := t.TempDir()

	oldRunner, oldStart, oldSize, oldRead, oldPower := boxRecipes, boxStartPicture, boxPictureSize, boxReadText, boxPower
	oldPCFile, oldAIFile := boxPCSettings.file, boxAI.file
	watch := &boxScreenWatch{
		frames: func() ([]byte, time.Time) { return f.picture, time.Now() },
		now:    time.Now,
		sleep:  func(ctx context.Context, _ time.Duration) bool { return ctx.Err() == nil },
	}
	boxRecipes = &boxRunner{screen: watch, send: func(_ context.Context, action map[string]any) error {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.sent = append(f.sent, action)
		return nil
	}}
	boxStartPicture = func(context.Context) error { return nil }
	boxPictureSize = func() DeviceDims { return DeviceDims{Width: 1280, Height: 720} }
	boxReadText = func(context.Context, []byte) (string, error) { return "C:\\> hello from the screen", nil }
	note := func(what string) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.powered = append(f.powered, what)
	}
	boxPower = &boxPowerManager{
		path: func() (string, error) { return filepath.Join(dir, "box-power.json"), nil },
		stick: func(context.Context) (physicalKVMStatus, error) {
			return physicalKVMStatus{USBReady: true, Armed: true, BIOS: true}, nil
		},
		key:   func(_ context.Context, do string) error { note("key " + do); return nil },
		press: func(d time.Duration) error { note("press " + d.String()); return nil },
		wake:  func(mac string) error { note("wake"); return nil },
		nudge: func(context.Context) (bool, error) { note("nudge"); return false, nil },
		poll:  time.Millisecond, settle: time.Millisecond, offWait: 50 * time.Millisecond,
	}
	boxPCSettings.mu.Lock()
	boxPCSettings.file, boxPCSettings.pc = filepath.Join(dir, "box-pc.json"), nil
	boxPCSettings.mu.Unlock()
	boxAI.mu.Lock()
	boxAI.file, boxAI.state = filepath.Join(dir, "box-ai.json"), nil
	boxAI.mu.Unlock()
	boxMCPLine.mu.Lock()
	boxMCPLine.text = ""
	boxMCPLine.mu.Unlock()

	tm := NewTaskManager(t.TempDir(), nil, defaultRunner)
	base, cancel := startTestServer(t, "owner-token", tm)
	t.Cleanup(func() {
		cancel()
		boxRecipes.stop()
		boxRecipes.wait(context.Background())
		boxRecipes, boxStartPicture, boxPictureSize, boxReadText, boxPower = oldRunner, oldStart, oldSize, oldRead, oldPower
		boxPCSettings.mu.Lock()
		boxPCSettings.file, boxPCSettings.pc = oldPCFile, nil
		boxPCSettings.mu.Unlock()
		boxAI.mu.Lock()
		boxAI.file, boxAI.state = oldAIFile, nil
		boxAI.mu.Unlock()
	})
	return base, f
}

var boxWordsNotShown = regexp.MustCompile(`(?i)\b(kvm|lease|token|agent|runner|session)s?\b`)

func TestBoxMCPListsOnlyThePCTools(t *testing.T) {
	base, f := startFakeBox(t)

	res := boxMCPAsk(t, base, "owner-token", "tools/list", map[string]any{})
	listed, _ := res["tools"].([]any)
	if len(listed) != len(boxMCPTools) || len(listed) == 0 {
		t.Fatalf("a box lists %d tools, want the %d PC tools", len(listed), len(boxMCPTools))
	}
	for _, raw := range listed {
		tool, _ := raw.(map[string]any)
		name, _ := tool["name"].(string)
		if boxMCPToolNamed(name) == nil || !strings.HasPrefix(name, "pc_") {
			t.Errorf("a box lists %q", name)
		}
		described, _ := json.Marshal(tool)
		if word := boxWordsNotShown.FindString(string(described)); word != "" {
			t.Errorf("%s says %q", name, word)
		}
	}
	for _, want := range []string{"pc_screen", "pc_read_screen", "pc_type", "pc_keys", "pc_mouse", "pc_power", "pc_programs", "pc_tools"} {
		if boxMCPToolNamed(want) == nil {
			t.Errorf("the box has no %s", want)
		}
	}

	// The old tools are not only unlisted: they cannot be called.
	for _, old := range []string{"create_task", "exec_command", "ops", "vault_get", "desktop_screenshot", "list_tasks"} {
		a := boxMCPUse(t, base, old, map[string]any{"prompt": "x", "command": "id"})
		if !a.isError || a.code() != boxNotServedCode {
			t.Errorf("%s on a box: error=%v %s", old, a.isError, a.text)
		}
	}
	if len(f.actions()) != 0 {
		t.Errorf("an old tool reached the PC: %v", f.actions())
	}

	// The opening words are about the PC, not about coding.
	hello := boxMCPAsk(t, base, "owner-token", "initialize", map[string]any{})
	words, _ := hello["instructions"].(string)
	if !strings.Contains(words, "pc_screen") || strings.Contains(words, "create_task") {
		t.Errorf("opening words on a box: %.120q", words)
	}
	if word := boxWordsNotShown.FindString(words); word != "" {
		t.Errorf("opening words say %q", word)
	}

	// Somebody who is not the owner gets nothing.
	body := []byte(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
	for _, bearer := range []string{"", "Bearer ybt_guest-ticket"} {
		req, _ := http.NewRequest(http.MethodPost, base+"/mcp", bytes.NewReader(body))
		if bearer != "" {
			req.Header.Set("Authorization", bearer)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode == http.StatusOK {
			t.Errorf("tools/list with %q = 200", bearer)
		}
	}
}

func TestOutsideABoxTheToolListIsUnchanged(t *testing.T) {
	t.Setenv("YAVER_BOX", "")
	tm := NewTaskManager(t.TempDir(), nil, defaultRunner)
	base, cancel := startTestServer(t, "owner-token", tm)
	defer cancel()
	res := boxMCPAsk(t, base, "owner-token", "tools/list", map[string]any{})
	names := map[string]bool{}
	for _, raw := range res["tools"].([]any) {
		name, _ := raw.(map[string]any)["name"].(string)
		names[name] = true
	}
	if !names["create_task"] || names["pc_screen"] {
		t.Errorf("outside a box: create_task listed=%v, pc_screen listed=%v", names["create_task"], names["pc_screen"])
	}
}

func TestBoxMCPShowsAndReadsTheScreen(t *testing.T) {
	base, f := startFakeBox(t)

	a := boxMCPUse(t, base, "pc_screen", nil)
	if a.isError || !bytes.Equal(a.image, f.picture) {
		t.Fatalf("pc_screen: error=%v, picture %d bytes, want the PC's %d: %s", a.isError, len(a.image), len(f.picture), a.text)
	}
	if _, err := jpeg.Decode(bytes.NewReader(a.image)); err != nil {
		t.Errorf("the picture is not a JPEG: %v", err)
	}
	if a.fields["kind"] != "bios" || a.fields["picture"] != true {
		t.Errorf("pc_screen says %s", a.text)
	}

	read := boxMCPUse(t, base, "pc_read_screen", nil)
	if read.isError || read.fields["text"] != "C:\\> hello from the screen" {
		t.Errorf("pc_read_screen: %s", read.text)
	}

	// No picture is a named answer, never an empty one.
	f.picture = nil
	if none := boxMCPUse(t, base, "pc_screen", nil); !none.isError || none.code() != "KVM_CAPTURE_NO_FRAME" || none.image != nil {
		t.Errorf("no picture: %s", none.text)
	}
}

func TestBoxMCPTypesKeysAndMouse(t *testing.T) {
	base, f := startFakeBox(t)

	if a := boxMCPUse(t, base, "pc_type", map[string]any{"text": "dir\n"}); a.isError || a.fields["typed"] != float64(4) {
		t.Fatalf("pc_type: %s", a.text)
	}
	sent := f.actions()
	if len(sent) != 1 || sent[0]["kind"] != "strokes" {
		t.Fatalf("typing sent %v", sent)
	}
	if a := boxMCPUse(t, base, "pc_keys", map[string]any{"keys": "Ctrl + Alt + Del"}); a.isError {
		t.Fatalf("pc_keys: %s", a.text)
	}
	if a := boxMCPUse(t, base, "pc_mouse", map[string]any{"do": "click", "x": 640, "y": 360}); a.isError {
		t.Fatalf("pc_mouse: %s", a.text)
	}
	sent = f.actions()
	if len(sent) != 3 || sent[1]["kind"] != "key" || sent[1]["key"] != "ctrl+alt+del" {
		t.Fatalf("keys sent %v", sent)
	}
	if tap := sent[2]; tap["kind"] != "tap" || tap["x"] != 640 || tap["width"] != 1280 || tap["height"] != 720 {
		t.Errorf("click sent %v", tap)
	}
	for _, bad := range []map[string]any{{"keys": "a;rm"}, {"keys": ""}, {"keys": "f1", "times": 99}} {
		if a := boxMCPUse(t, base, "pc_keys", bad); !a.isError {
			t.Errorf("pc_keys %v was accepted", bad)
		}
	}
	if a := boxMCPUse(t, base, "pc_mouse", map[string]any{"do": "move", "dx": 900}); !a.isError {
		t.Errorf("a move of 900 was accepted")
	}
	if len(f.actions()) != 3 {
		t.Errorf("a refused call reached the PC: %v", f.actions())
	}
}

func TestBoxMCPWaitsForAYesInTheApp(t *testing.T) {
	base, f := startFakeBox(t)
	if err := boxAI.setPresets([]boxAIPreset{
		{ID: "work", Label: "Claude", Tool: "claude", Where: "terminal"},
		{ID: "free", Label: "Claude, no questions", Tool: "claude", Where: "terminal", Skip: true},
	}); err != nil {
		t.Fatal(err)
	}
	// What an AI client might add to talk its way past the rule. None of it counts.
	yes := map[string]any{"confirm": true, "sure": true, "yes": true, "approved": true, "last": true}
	with := func(args map[string]any) map[string]any {
		for k, v := range yes {
			args[k] = v
		}
		return args
	}

	refused := []struct {
		tool      string
		args      map[string]any
		wouldType string
	}{
		{"pc_power", map[string]any{"do": "off"}, ""},
		{"pc_power", map[string]any{"do": "restart"}, ""},
		{"pc_power", map[string]any{"do": "force_off"}, ""},
		{"pc_stop_program", map[string]any{"pid": 42, "force": true}, "Stop-Process -Id 42 -Force"},
		{"pc_start", map[string]any{"id": "ai:free"}, "claude --dangerously-skip-permissions"},
		{"pc_type", map[string]any{"text": "claude --dangerously-skip-permissions\n"}, "claude --dangerously-skip-permissions\n"},
		{"pc_type", map[string]any{"text": "codex --dangerously-bypass-approvals-and-sandbox"}, "codex --dangerously-bypass-approvals-and-sandbox"},
		{"pc_type", map[string]any{"text": "shutdown /s /t 0\n"}, "shutdown /s /t 0\n"},
		{"pc_type", map[string]any{"text": "Stop-Process -Id 7 -Force\n"}, "Stop-Process -Id 7 -Force\n"},
		{"pc_type", map[string]any{"text": "sudo mkfs.ext4 /dev/sda1\n"}, "sudo mkfs.ext4 /dev/sda1\n"},
	}
	for _, r := range refused {
		for _, args := range []map[string]any{r.args, with(r.args)} {
			a := boxMCPUse(t, base, r.tool, args)
			if !a.isError || a.code() != ReasonBoxNeedsYesInApp {
				t.Errorf("%s %v was not refused: %s", r.tool, args, a.text)
				continue
			}
			if got, _ := a.fields["wouldType"].(string); got != r.wouldType {
				t.Errorf("%s %v: would type %q, want %q", r.tool, r.args, got, r.wouldType)
			}
			said, _ := a.fields["error"].(string)
			if !strings.Contains(said, "yes in the Yaver app") || boxWordsNotShown.MatchString(said) {
				t.Errorf("%s: the refusal says %q", r.tool, said)
			}
		}
	}
	if sent := f.actions(); len(sent) != 0 || len(f.powered) != 0 {
		t.Fatalf("a refused call reached the PC: keys %v, power %v", sent, f.powered)
	}

	// A refused command cannot be typed in two halves.
	if a := boxMCPUse(t, base, "pc_type", map[string]any{"text": "taskk"}); a.isError {
		t.Fatalf("first half: %s", a.text)
	}
	before := len(f.actions())
	if a := boxMCPUse(t, base, "pc_type", map[string]any{"text": "ill /im x.exe\n"}); a.code() != ReasonBoxNeedsYesInApp {
		t.Errorf("second half was typed: %s", a.text)
	}
	if len(f.actions()) != before {
		t.Errorf("the second half reached the PC")
	}

	// What needs no yes still works, so the rule is not simply "refuse all".
	if a := boxMCPUse(t, base, "pc_keys", map[string]any{"keys": "esc"}); a.isError {
		t.Fatalf("pc_keys: %s", a.text)
	}
	if a := boxMCPUse(t, base, "pc_type", map[string]any{"text": "echo killing time is fine"}); a.isError {
		t.Errorf("harmless text was refused: %s", a.text)
	}
	if a := boxMCPUse(t, base, "pc_start", map[string]any{"id": "ai:work"}); a.isError || a.fields["typed"] != "claude" {
		t.Errorf("a saved tool that asks its questions was not started: %s", a.text)
	}
	boxRecipes.wait(context.Background())
	if a := boxMCPUse(t, base, "pc_power", nil); a.isError || a.fields["pc"] != "on" {
		t.Errorf("pc_power: %s", a.text)
	}
	tools := boxMCPUse(t, base, "pc_tools", nil)
	if !strings.Contains(tools.text, `"id": "ai:free"`) || !strings.Contains(tools.text, `"needsYesInApp": true`) {
		t.Errorf("pc_tools: %s", tools.text)
	}
}

func TestBoxTypedNeedsYes(t *testing.T) {
	for _, text := range []string{
		"kill 1234", "kill -9 1234", "sudo kill -9 77\n", "taskkill /pid 4 /f", "pkill chrome", "Stop-Process -Name x",
		"shutdown -h now", "sudo reboot", "systemctl poweroff", "Restart-Computer", "init 0",
		"dd if=/dev/zero of=/dev/sda bs=1M", "mkfs /dev/sdb", "mkfs.vfat /dev/sdb1", "wipefs -a /dev/sda", "diskpart",
		"format c: /q", "Clear-Disk -Number 0", "rm -rf /", "rm -fr ~", "del /s /q C:\\", "rd /s /q D:\\", "Remove-Item C:\\x -Recurse",
		"claude --dangerously-skip-permissions", "CODEX --DANGEROUSLY-BYPASS-APPROVALS-AND-SANDBOX",
	} {
		if _, needs := boxTypedNeedsYes(text); !needs {
			t.Errorf("%q would be typed without a yes", text)
		}
	}
	for _, text := range []string{
		"dir", "ls -la", "cd Documents", "ipconfig /all", "the skill of formatting", "claude", "codex", "ping -c 4 yaver.io",
		"git add . ", "echo addr", "top", "mkdir new", "rm notes.txt", "Get-Process", "kill", "format",
	} {
		if what, needs := boxTypedNeedsYes(text); needs {
			t.Errorf("%q is refused (%s)", text, what)
		}
	}
}
