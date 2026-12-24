package main

// box_recipes.go: ready key sequences that run on the box itself, so a lost
// phone connection never leaves a command half typed, and every app has the
// same ones. Also: what the PC's picture is doing (changing or still), and the
// list of running programs read from a terminal on the PC's screen.
//
// Nothing is installed on the PC. The box types like a person and reads the
// picture like a person.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// boxStep is one step of a recipe: presses, a fixed wait, or a wait until the
// picture stops changing (at most SettleMs).
type boxStep struct {
	Strokes  []boxStroke
	WaitMs   int
	SettleMs int
}

const boxStrokesPerAction = 32 // keeps one request well below the stick's wait

type boxRecipe struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Group string `json:"group"` // open, ai, check, tmux, system
	// Typed is the text the box will type, shown before a run that needs a yes.
	Typed string `json:"typed,omitempty"`
}

var boxRecipeList = []boxRecipe{
	{ID: "programs", Label: "Programs menu", Group: "open"},
	{ID: "terminal", Label: "Terminal", Group: "open"},
	{ID: "claude", Label: "Claude Desktop", Group: "ai"},
	{ID: "claude-terminal", Label: "Claude in a terminal", Group: "ai"},
	{ID: "codex", Label: "Codex", Group: "ai"},
	{ID: "codex-terminal", Label: "Codex in a terminal", Group: "ai"},
	{ID: "task-manager", Label: "Task manager", Group: "system"},
	{ID: "security-screen", Label: "Ctrl+Alt+Del", Group: "system"},
	{ID: "lock-pc", Label: "Lock the PC", Group: "system"},
	{ID: "address", Label: "Network details", Group: "check"},
	{ID: "internet", Label: "Test internet", Group: "check"},
	{ID: "renew", Label: "Renew address", Group: "check"},
	{ID: "tmux-join", Label: "tmux: start or join", Group: "tmux"},
}

var boxCheckCommands = map[string]map[string]string{
	"windows": {
		"address": "cmd /k ipconfig /all", "internet": "cmd /k ping -n 4 1.1.1.1 & ping -n 4 yaver.io",
		"renew": "cmd /k ipconfig /release & ipconfig /renew & ipconfig /flushdns",
	},
	"mac": {
		"address": "ifconfig; netstat -rn -f inet", "internet": "ping -c 4 1.1.1.1; ping -c 4 yaver.io",
		"renew": "sudo ipconfig set en0 DHCP; sudo dscacheutil -flushcache",
	},
	"linux": {
		"address": "ip addr; ip route; resolvectl status", "internet": "ping -c 4 1.1.1.1; ping -c 4 yaver.io",
		"renew": "sudo systemctl restart NetworkManager",
	},
}

// The process list is printed in a shape that is easy to read back from the
// picture: "YV <id> <cpu> <memory> <name>" per line.
var boxListCommands = map[string]string{
	"windows": `cls; Get-Process | Sort-Object CPU -Descending | Select-Object -First 20 | ForEach-Object { "YV " + $_.Id + " " + [int]$_.CPU + " " + [int]($_.WS/1MB) + " " + $_.ProcessName }`,
	"mac":     `clear; ps -Ao pid,pcpu,pmem,comm -r | head -21 | awk 'NR>1{n=split($4,a,"/"); print "YV",$1,$2,$3,a[n]}'`,
	"linux":   `clear; ps -eo pid,pcpu,pmem,comm --sort=-pcpu | head -21 | awk 'NR>1{print "YV",$1,$2,$3,$4}'`,
}

func boxStopCommand(os string, pid int, force bool) string {
	if os == "windows" {
		if force {
			return fmt.Sprintf("Stop-Process -Id %d -Force", pid)
		}
		return fmt.Sprintf("Stop-Process -Id %d", pid)
	}
	if force {
		return fmt.Sprintf("kill -9 %d", pid)
	}
	return fmt.Sprintf("kill %d", pid)
}

func typeSteps(pc boxPC, text string) ([]boxStep, error) {
	strokes, err := pc.typeStrokes(text, 0)
	if err != nil {
		return nil, err
	}
	var steps []boxStep
	for i := 0; i < len(strokes); i += boxStrokesPerAction {
		end := i + boxStrokesPerAction
		if end > len(strokes) {
			end = len(strokes)
		}
		steps = append(steps, boxStep{Strokes: strokes[i:end]})
	}
	return steps, nil
}

func chordStep(pc boxPC, key rune, mods int) (boxStep, error) {
	s, err := pc.typeStrokes(string(key), mods)
	return boxStep{Strokes: s}, err
}

// terminalSteps opens a place to type commands the way a person would.
func terminalSteps(pc boxPC) ([]boxStep, error) {
	settle := boxStep{SettleMs: 6000}
	switch pc.OS {
	case "windows": // the Run box finds PowerShell on every version
		run, err := chordStep(pc, 'r', boxModWin)
		if err != nil {
			return nil, err
		}
		typed, err := typeSteps(pc, "powershell\n")
		if err != nil {
			return nil, err
		}
		return append(append([]boxStep{run, {SettleMs: 3000}}, typed...), settle), nil
	case "mac":
		find, _ := chordStep(pc, ' ', boxModWin)
		typed, err := typeSteps(pc, "terminal")
		if err != nil {
			return nil, err
		}
		steps := append([]boxStep{find, {SettleMs: 3000}}, typed...)
		return append(steps, boxStep{SettleMs: 3000}, boxStep{Strokes: []boxStroke{boxKeyEnter}}, settle), nil
	default:
		open, err := chordStep(pc, 't', boxModCtrl|boxModAlt)
		if err != nil {
			return nil, err
		}
		return []boxStep{open, settle}, nil
	}
}

// boxRecipeSteps builds a recipe for this PC. typed is what will be typed.
func boxRecipeSteps(id string, pc boxPC) (steps []boxStep, typed string, err error) {
	inTerminal := func(command string) ([]boxStep, string, error) {
		open, err := terminalSteps(pc)
		if err != nil {
			return nil, "", err
		}
		line, err := typeSteps(pc, command+"\n")
		if err != nil {
			return nil, "", err
		}
		return append(open, line...), command, nil
	}
	switch id {
	case "programs":
		if pc.OS == "mac" {
			s, err := chordStep(pc, ' ', boxModWin)
			return []boxStep{s}, "", err
		}
		return []boxStep{{Strokes: []boxStroke{{0, boxModWin}}}}, "", nil
	case "terminal":
		s, err := terminalSteps(pc)
		return s, "", err
	case "claude", "codex": // through the PC's own search, like a person
		find := boxStep{Strokes: []boxStroke{{0, boxModWin}}}
		if pc.OS == "mac" {
			find, _ = chordStep(pc, ' ', boxModWin)
		}
		name, err := typeSteps(pc, id)
		if err != nil {
			return nil, "", err
		}
		steps := append([]boxStep{find, {SettleMs: 3000}}, name...)
		return append(steps, boxStep{SettleMs: 3000}, boxStep{Strokes: []boxStroke{boxKeyEnter}}), "", nil
	case "claude-terminal", "codex-terminal":
		return inTerminal(strings.TrimSuffix(id, "-terminal"))
	case "security-screen": // Windows' own screen: lock, sign out, task manager
		return []boxStep{{Strokes: []boxStroke{{0x4c, boxModCtrl | boxModAlt}}}}, "", nil
	case "task-manager":
		switch pc.OS {
		case "windows":
			return []boxStep{{Strokes: []boxStroke{{0x29, boxModCtrl | boxModShift}}}}, "", nil
		case "mac": // Force Quit window
			return []boxStep{{Strokes: []boxStroke{{0x29, boxModWin | boxModAlt}}}}, "", nil
		}
		return inTerminal("top")
	case "lock-pc":
		switch pc.OS {
		case "windows":
			s, err := chordStep(pc, 'l', boxModWin)
			return []boxStep{s}, "", err
		case "mac":
			s, err := chordStep(pc, 'q', boxModWin|boxModCtrl)
			return []boxStep{s}, "", err
		}
		s, err := chordStep(pc, 'l', boxModWin)
		return []boxStep{s}, "", err
	case "address", "internet", "renew":
		command := boxCheckCommands[pc.OS][id]
		if pc.OS != "windows" {
			return inTerminal(command)
		}
		run, err := chordStep(pc, 'r', boxModWin)
		if err != nil {
			return nil, "", err
		}
		line, err := typeSteps(pc, command+"\n")
		if err != nil {
			return nil, "", err
		}
		return append([]boxStep{run, {SettleMs: 3000}}, line...), command, nil
	case "tmux-join":
		command := "tmux new -A -s main"
		if pc.OS == "windows" { // tmux lives inside WSL there
			command = "wsl " + command
		}
		line, err := typeSteps(pc, command+"\n")
		return line, command, err
	case "list-programs":
		return inTerminal(boxListCommands[pc.OS])
	}
	return nil, "", fmt.Errorf("KVM_RECIPE_UNKNOWN: the box has no recipe %q", id)
}

// ---------- the PC's picture: changing or still

// boxThumb is a small gray copy of a picture, enough to see change.
type boxThumb [32 * 18]uint8

func thumbOf(jpegBytes []byte) (boxThumb, bool) {
	var t boxThumb
	img, err := jpeg.Decode(bytes.NewReader(jpegBytes))
	if err != nil {
		return t, false
	}
	b := img.Bounds()
	if b.Dx() < 32 || b.Dy() < 18 {
		return t, false
	}
	for y := 0; y < 18; y++ {
		for x := 0; x < 32; x++ {
			// Middle of each cell and its neighbour, so a thin text line counts.
			px := b.Min.X + (b.Dx()*(2*x+1))/64
			py := b.Min.Y + (b.Dy()*(2*y+1))/36
			t[y*32+x] = uint8((luma(img, px, py) + luma(img, px+1, py+1)) / 2)
		}
	}
	return t, true
}

func luma(img image.Image, x, y int) uint32 {
	r, g, b, _ := img.At(x, y).RGBA()
	return (r*299 + g*587 + b*114) / 1000 >> 8
}

// changed: more than a few cells moved by more than camera-like noise.
func (t boxThumb) changed(o boxThumb) bool {
	cells := 0
	for i := range t {
		d := int(t[i]) - int(o[i])
		if d < -12 || d > 12 {
			cells++
		}
	}
	return cells >= 3
}

// boxScreenWatch follows the picture while it is being captured and knows
// since when it has been still. A still picture for minutes means nobody is
// working at that PC and nothing on it is drawing.
type boxScreenWatch struct {
	mu         sync.Mutex
	last       boxThumb
	have       bool
	lastFrame  time.Time
	lastChange time.Time
	busySince  time.Time // start of the current run of changes
	frames     func() ([]byte, time.Time)
	now        func() time.Time
	sleep      func(context.Context, time.Duration) bool
}

var boxScreen = &boxScreenWatch{frames: latestCapture, now: time.Now, sleep: sleepCtx}

// look takes the newest picture into account. False: there is no fresh picture.
func (w *boxScreenWatch) look() bool {
	frame, at := w.frames()
	now := w.now()
	if len(frame) == 0 || now.Sub(at) > 3*time.Second {
		return false
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if at.Equal(w.lastFrame) {
		return true
	}
	thumb, ok := thumbOf(frame)
	if !ok {
		return false
	}
	if !w.have || thumb.changed(w.last) {
		if w.lastChange.IsZero() || now.Sub(w.lastChange) > 5*time.Second {
			w.busySince = now
		}
		w.lastChange = now
	}
	w.last, w.have, w.lastFrame = thumb, true, at
	return true
}

// settle waits until the picture has been still for quiet, at most max.
// Without a picture it simply waits a fixed time, like a person counting.
func (w *boxScreenWatch) settle(ctx context.Context, quiet, limit time.Duration) bool {
	start := w.now()
	if !w.look() {
		wait := 2500 * time.Millisecond
		if limit < wait {
			wait = limit
		}
		return w.sleep(ctx, wait)
	}
	for w.now().Sub(start) < limit {
		if !w.sleep(ctx, 150*time.Millisecond) {
			return false
		}
		if !w.look() {
			continue
		}
		w.mu.Lock()
		still := w.now().Sub(w.lastChange)
		w.mu.Unlock()
		// Give the PC a moment to start reacting before calling it still.
		if still >= quiet && w.now().Sub(start) >= quiet {
			return true
		}
	}
	return ctx.Err() == nil
}

type boxScreenReport struct {
	OK       bool   `json:"ok"`
	Picture  bool   `json:"picture"`
	Kind     string `json:"kind"`               // none, black, bios, picture
	Activity string `json:"activity,omitempty"` // busy, idle
	IdleSec  int    `json:"idleSec,omitempty"`
	BusySec  int    `json:"busySec,omitempty"`
	Width    int    `json:"width,omitempty"`
	Height   int    `json:"height,omitempty"`
}

func (w *boxScreenWatch) report(bios bool) boxScreenReport {
	r := boxScreenReport{OK: true, Kind: "none"}
	if !w.look() {
		return r
	}
	frame, _ := w.frames()
	dims := captureFrameDims()
	r.Picture, r.Width, r.Height = true, dims.Width, dims.Height
	switch {
	case isMostlyBlack(frame):
		r.Kind = "black"
	case bios:
		r.Kind = "bios"
	default:
		r.Kind = "picture"
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	still := w.now().Sub(w.lastChange)
	if still >= 60*time.Second {
		r.Activity, r.IdleSec = "idle", int(still.Seconds())
	} else {
		r.Activity, r.BusySec = "busy", int(w.now().Sub(w.busySince).Seconds())
	}
	return r
}

// follow keeps looking while a picture is being captured, so idle and busy
// times are true also when no app is asking.
func (w *boxScreenWatch) follow(ctx context.Context) {
	for w.sleep(ctx, time.Second) {
		if captureStream.running() {
			w.look()
		}
	}
}

// ---------- running a recipe

type boxRun struct {
	ID     string `json:"id"`
	Recipe string `json:"recipe"`
	Label  string `json:"label"`
	Typed  string `json:"typed,omitempty"`
	State  string `json:"state"` // running, done, failed, stopped
	Step   int    `json:"step"`
	Steps  int    `json:"steps"`
	Error  string `json:"error,omitempty"`
}

type boxRunner struct {
	mu     sync.Mutex
	run    boxRun
	cancel context.CancelFunc
	done   chan struct{}
	send   func(ctx context.Context, action map[string]any) error
	screen *boxScreenWatch
}

var boxRecipes = &boxRunner{send: physicalKVM.actionCurrent, screen: boxScreen}

func (r *boxRunner) current() boxRun {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.run
}

// start runs the steps in the background. One run at a time.
func (r *boxRunner) start(id, label, typed string, steps []boxStep) (boxRun, error) {
	if boxLocked() {
		return boxRun{}, errBoxLocked
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.run.State == "running" {
		return r.run, fmt.Errorf("KVM_RUN_BUSY: the box is still typing %q", r.run.Label)
	}
	runID, err := randomOpaqueID("run-", 8)
	if err != nil {
		return boxRun{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	r.run = boxRun{ID: runID, Recipe: id, Label: label, Typed: typed, State: "running", Steps: len(steps)}
	r.cancel, r.done = cancel, make(chan struct{})
	go r.work(ctx, cancel, r.done, runID, steps)
	return r.run, nil
}

func (r *boxRunner) work(ctx context.Context, cancel context.CancelFunc, done chan struct{}, runID string, steps []boxStep) {
	defer close(done)
	defer cancel()
	finish := func(state, problem string) {
		r.mu.Lock()
		if r.run.ID == runID {
			r.run.State, r.run.Error = state, problem
		}
		r.mu.Unlock()
	}
	for i, step := range steps {
		r.mu.Lock()
		if r.run.ID == runID {
			r.run.Step = i + 1
		}
		r.mu.Unlock()
		var ok = true
		var err error
		switch {
		case len(step.Strokes) > 0:
			err = r.send(ctx, map[string]any{"kind": "strokes", "strokes": step.Strokes})
		case step.SettleMs > 0:
			ok = r.screen.settle(ctx, 700*time.Millisecond, time.Duration(step.SettleMs)*time.Millisecond)
		case step.WaitMs > 0:
			ok = r.screen.sleep(ctx, time.Duration(step.WaitMs)*time.Millisecond)
		}
		if errors.Is(ctx.Err(), context.Canceled) || (!ok && err == nil) {
			finish("stopped", "")
			return
		}
		if err != nil {
			finish("failed", err.Error())
			return
		}
	}
	finish("done", "")
}

func (r *boxRunner) stop() {
	r.mu.Lock()
	cancel := r.cancel
	r.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// wait blocks until the current run ends and returns how it ended.
func (r *boxRunner) wait(ctx context.Context) boxRun {
	r.mu.Lock()
	done := r.done
	r.mu.Unlock()
	if done != nil {
		select {
		case <-done:
		case <-ctx.Done():
		}
	}
	return r.current()
}

// ---------- reading the list of programs from the picture

type boxProcess struct {
	PID  int    `json:"pid"`
	CPU  string `json:"cpu"`
	Mem  string `json:"mem"`
	Name string `json:"name"`
}

var boxProcessLine = regexp.MustCompile(`(?m)^\s*Y[VvW]\s+(\d{1,7})\s+([0-9@OoIl][0-9.,@OoIl]*)\s+([0-9@OoIl][0-9.,@OoIl]*)\s+(\S[^\r\n]*?)\s*$`)

// parseProcessText finds the "YV id cpu memory name" lines in text read from
// the screen. The typed command itself never matches: no number follows its YV.
func parseProcessText(text string) []boxProcess {
	var out []boxProcess
	seen := map[int]bool{}
	for _, m := range boxProcessLine.FindAllStringSubmatch(text, -1) {
		pid, err := strconv.Atoi(m[1])
		if err != nil || pid <= 0 || seen[pid] {
			continue
		}
		seen[pid] = true
		out = append(out, boxProcess{PID: pid, CPU: boxReadNumber(m[2]), Mem: boxReadNumber(m[3]), Name: m[4]})
	}
	return out
}

// boxReadNumber undoes what a text reader commonly mistakes in a number. The
// program's id is never repaired: a wrong id would stop the wrong program.
var boxReadNumber = strings.NewReplacer(",", ".", "@", "0", "O", "0", "o", "0", "I", "1", "l", "1").Replace

// boxReadText reads the text in a picture with the text reader on the box.
var boxReadText = func(ctx context.Context, jpegBytes []byte) (string, error) {
	path, err := exec.LookPath("tesseract")
	if err != nil {
		return "", fmt.Errorf("KVM_READ_UNAVAILABLE: the box has no text reader (tesseract); read the list on the picture")
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "stdin", "stdout", "--psm", "6")
	cmd.Stdin = bytes.NewReader(jpegBytes)
	var out, problem bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &problem
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("KVM_READ_FAILED: %s", strings.TrimSpace(problem.String()))
	}
	return out.String(), nil
}

type boxProcessReport struct {
	OK      bool         `json:"ok"`
	System  string       `json:"system"`
	CPUUnit string       `json:"cpuUnit"` // "s" = seconds used since start, "%" = share now
	MemUnit string       `json:"memUnit"` // "MB" or "%"
	Rows    []boxProcess `json:"rows"`
}

// listProcesses opens a terminal on the PC, prints the list and reads it back.
func (r *boxRunner) listProcesses(ctx context.Context, pc boxPC) (boxProcessReport, error) {
	report := boxProcessReport{System: pc.OS, CPUUnit: "%", MemUnit: "%"}
	if pc.OS == "windows" {
		report.CPUUnit, report.MemUnit = "s", "MB"
	}
	steps, typed, err := boxRecipeSteps("list-programs", pc)
	if err != nil {
		return report, err
	}
	steps = append(steps, boxStep{SettleMs: 8000})
	if _, err := r.start("list-programs", "What is running", typed, steps); err != nil {
		return report, err
	}
	run := r.wait(ctx)
	if run.State != "done" {
		if run.Error != "" {
			return report, errors.New(run.Error)
		}
		return report, fmt.Errorf("KVM_RUN_STOPPED: the list was not finished")
	}
	frame, at := r.screen.frames()
	if len(frame) == 0 || r.screen.now().Sub(at) > 3*time.Second {
		return report, fmt.Errorf("KVM_CAPTURE_NO_FRAME: no picture to read the list from")
	}
	text, err := boxReadText(ctx, frame)
	if err != nil {
		return report, err
	}
	report.Rows = parseProcessText(text)
	if len(report.Rows) == 0 {
		return report, fmt.Errorf("KVM_READ_EMPTY: the list is not on the picture. Is the PC signed in? Look at its screen")
	}
	report.OK = true
	return report, nil
}

// ---------- routes

func (s *HTTPServer) handleBoxPC(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		layouts := make([]map[string]string, 0, len(boxKeyLayouts))
		for _, l := range boxKeyLayouts {
			layouts = append(layouts, map[string]string{"id": l.ID, "label": l.Label})
		}
		jsonReply(w, http.StatusOK, map[string]any{"ok": true, "pc": boxPCSettings.get(), "layouts": layouts, "systems": []string{"windows", "mac", "linux"}})
	case http.MethodPost:
		var pc boxPC
		if json.NewDecoder(io.LimitReader(r.Body, physicalKVMMaxBody)).Decode(&pc) != nil {
			jsonError(w, http.StatusBadRequest, "invalid json body")
			return
		}
		if err := boxPCSettings.set(pc); err != nil {
			kvmFail(w, http.StatusBadRequest, err)
			return
		}
		jsonReply(w, http.StatusOK, map[string]any{"ok": true, "pc": pc})
	default:
		jsonError(w, http.StatusMethodNotAllowed, "use GET or POST")
	}
}

func (s *HTTPServer) handleBoxScreen(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		jsonError(w, http.StatusMethodNotAllowed, "use GET")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	status, _ := physicalKVM.status(ctx)
	jsonReply(w, http.StatusOK, boxScreen.report(status.BIOS))
}

func (s *HTTPServer) handleBoxRecipes(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		jsonError(w, http.StatusMethodNotAllowed, "use GET")
		return
	}
	pc := boxPCSettings.get()
	list := make([]boxRecipe, 0, len(boxRecipeList))
	for _, recipe := range boxRecipeList {
		if recipe.ID == "security-screen" && pc.OS != "windows" {
			continue
		}
		if _, typed, err := boxRecipeSteps(recipe.ID, pc); err == nil {
			recipe.Typed = typed
			list = append(list, recipe)
		}
	}
	jsonReply(w, http.StatusOK, map[string]any{"ok": true, "pc": pc, "recipes": list, "run": boxRecipes.current()})
}

// handleBoxRun: POST {recipe} starts one, POST {text} types text in the PC's
// layout, GET tells how the run is going, DELETE stops it.
func (s *HTTPServer) handleBoxRun(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		jsonReply(w, http.StatusOK, map[string]any{"ok": true, "run": boxRecipes.current()})
	case http.MethodDelete:
		boxRecipes.stop()
		jsonReply(w, http.StatusOK, map[string]any{"ok": true})
	case http.MethodPost:
		var req struct {
			Recipe string `json:"recipe"`
			Text   string `json:"text"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, physicalKVMMaxBody)).Decode(&req) != nil || (req.Recipe == "") == (req.Text == "") {
			jsonError(w, http.StatusBadRequest, "send a recipe or a text")
			return
		}
		pc := boxPCSettings.get()
		var steps []boxStep
		var typed, label string
		var err error
		if req.Text != "" {
			label, typed = "Type text", ""
			steps, err = typeSteps(pc, req.Text)
		} else {
			if req.Recipe == "list-programs" {
				err = fmt.Errorf("KVM_RECIPE_UNKNOWN: use /kvm/processes for the list")
			} else {
				steps, typed, err = boxRecipeSteps(req.Recipe, pc)
			}
			label = req.Recipe
			for _, known := range boxRecipeList {
				if known.ID == req.Recipe {
					label = known.Label
				}
			}
		}
		if err != nil {
			kvmFail(w, http.StatusBadRequest, err)
			return
		}
		run, err := boxRecipes.start(req.Recipe, label, typed, steps)
		if err != nil {
			kvmFail(w, http.StatusConflict, err)
			return
		}
		jsonReply(w, http.StatusOK, map[string]any{"ok": true, "run": run})
	default:
		jsonError(w, http.StatusMethodNotAllowed, "use GET, POST or DELETE")
	}
}

// handleBoxProcesses: POST opens a terminal on the PC and reads the list back.
func (s *HTTPServer) handleBoxProcesses(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		jsonError(w, http.StatusMethodNotAllowed, "use POST")
		return
	}
	if err := startPhysicalKVMCapture(r.Context()); err != nil {
		kvmFail(w, http.StatusServiceUnavailable, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	report, err := boxRecipes.listProcesses(ctx, boxPCSettings.get())
	if err != nil {
		kvmFail(w, http.StatusConflict, err)
		return
	}
	jsonReply(w, http.StatusOK, report)
}

// handleBoxProcessStop types the stop command into the terminal the list left
// open. Without sure it only answers what it would type.
func (s *HTTPServer) handleBoxProcessStop(w http.ResponseWriter, r *http.Request) {
	var req struct {
		PID   int  `json:"pid"`
		Force bool `json:"force"`
		Sure  bool `json:"sure"`
	}
	if r.Method != http.MethodPost || json.NewDecoder(io.LimitReader(r.Body, physicalKVMMaxBody)).Decode(&req) != nil || req.PID <= 0 || req.PID > 9999999 {
		jsonError(w, http.StatusBadRequest, "use POST with a pid")
		return
	}
	pc := boxPCSettings.get()
	command := boxStopCommand(pc.OS, req.PID, req.Force)
	if !req.Sure {
		jsonReply(w, http.StatusOK, map[string]any{"ok": true, "typed": false, "command": command})
		return
	}
	steps, err := typeSteps(pc, command+"\n")
	if err != nil {
		kvmFail(w, http.StatusBadRequest, err)
		return
	}
	if _, err := boxRecipes.start("stop-program", "Stop a program", command, steps); err != nil {
		kvmFail(w, http.StatusConflict, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if run := boxRecipes.wait(ctx); run.State != "done" {
		kvmFail(w, http.StatusConflict, fmt.Errorf("KVM_RUN_STOPPED: %s", run.Error))
		return
	}
	jsonReply(w, http.StatusOK, map[string]any{"ok": true, "typed": true, "command": command})
}
