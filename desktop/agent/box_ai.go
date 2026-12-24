package main

// box_ai.go starts AI tools on the PC the way a person at its keyboard would:
// the desktop program through the PC's search, or the command in a terminal,
// with the options the owner chose (no permission questions, remote control).
// Once the tool runs with its own remote option, the owner can work from that
// tool's own phone app; the box is what brings the PC and the tool back when
// they stop.
//
// The box keeps the owner's presets and what it found on the PC (which tools
// answer, and where they are). Nothing is installed on the PC.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

type boxAITool struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	Desktop   bool   `json:"desktop"` // has a desktop program the PC's search finds
	Skip      string `json:"-"`       // flag: never ask for permission
	Remote    string `json:"-"`       // flag: can be continued from the tool's own apps
	CanSkip   bool   `json:"canSkip"`
	CanRemote bool   `json:"canRemote"`
}

// One table for every tool. A new tool is one line here.
var boxAITools = []boxAITool{
	{ID: "claude", Label: "Claude", Desktop: true, Skip: "--dangerously-skip-permissions", Remote: "--remote-control"},
	{ID: "codex", Label: "Codex", Desktop: true, Skip: "--dangerously-bypass-approvals-and-sandbox"},
	{ID: "opencode", Label: "opencode"},
}

func boxAIToolByID(id string) (boxAITool, bool) {
	for _, t := range boxAITools {
		if t.ID == id {
			t.CanSkip, t.CanRemote = t.Skip != "", t.Remote != ""
			return t, true
		}
	}
	return boxAITool{}, false
}

// boxAIPreset is one way to start a tool, saved by the owner.
type boxAIPreset struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Tool   string `json:"tool"`           // a tool id, or "custom"
	Where  string `json:"where"`          // terminal, desktop
	Skip   bool   `json:"skip,omitempty"` // never ask for permission
	Remote bool   `json:"remote,omitempty"`
	Name   string `json:"name,omitempty"`   // the remote session's name
	Dir    string `json:"dir,omitempty"`    // folder to start in
	Custom string `json:"custom,omitempty"` // the whole command, for tool "custom"
}

var (
	boxAINameOK = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)
	// A folder: no quotes, no $, no backtick, nothing a shell would act on.
	boxAIDirOK    = regexp.MustCompile(`^[A-Za-z0-9 _.,~:/\\()+@-]{1,200}$`)
	boxAIIDOK     = regexp.MustCompile(`^[a-z0-9-]{1,32}$`)
	boxAIFoundRow = regexp.MustCompile(`(?m)^\s*Y[Tt]\s+(claude|codex|opencode)\s+(\S[^\r\n]*?)\s*$`)
)

// command is the line the box types for a preset in a terminal.
func (p boxAIPreset) command() (string, error) {
	var line string
	if p.Tool == "custom" {
		if strings.TrimSpace(p.Custom) == "" || len(p.Custom) > 300 || strings.ContainsAny(p.Custom, "\r\n") {
			return "", errors.New("KVM_AI_INVALID: a custom command is one line of at most 300 characters")
		}
		line = strings.TrimSpace(p.Custom)
	} else {
		tool, ok := boxAIToolByID(p.Tool)
		if !ok {
			return "", fmt.Errorf("KVM_AI_INVALID: the box does not know the tool %q", p.Tool)
		}
		line = tool.ID
		if p.Skip {
			if tool.Skip == "" {
				return "", fmt.Errorf("KVM_AI_INVALID: %s has no option to stop asking for permission", tool.Label)
			}
			line += " " + tool.Skip
		}
		if p.Remote {
			if tool.Remote == "" {
				return "", fmt.Errorf("KVM_AI_INVALID: %s has no remote option the box knows", tool.Label)
			}
			if !boxAINameOK.MatchString(p.Name) {
				return "", errors.New("KVM_AI_INVALID: give the remote session a short name of letters, digits, - or _")
			}
			line += " " + tool.Remote + " " + p.Name
		}
	}
	if p.Dir != "" {
		if !boxAIDirOK.MatchString(p.Dir) {
			return "", errors.New("KVM_AI_INVALID: the folder has characters the box will not type")
		}
		line = `cd "` + p.Dir + `"; ` + line
	}
	return line, nil
}

func (p boxAIPreset) valid() error {
	if !boxAIIDOK.MatchString(p.ID) || strings.TrimSpace(p.Label) == "" || len(p.Label) > 40 {
		return errors.New("KVM_AI_INVALID: a preset needs a short id and a name")
	}
	if p.Where == "desktop" {
		tool, ok := boxAIToolByID(p.Tool)
		if !ok || !tool.Desktop || p.Skip || p.Remote || p.Dir != "" {
			return errors.New("KVM_AI_INVALID: only the plain desktop program can be opened this way")
		}
		return nil
	}
	if p.Where != "terminal" {
		return errors.New("KVM_AI_INVALID: start it in a terminal or as the desktop program")
	}
	_, err := p.command()
	return err
}

// steps builds the key presses for this PC. typed is shown before a yes.
func (p boxAIPreset) steps(pc boxPC) (steps []boxStep, typed string, err error) {
	if err := p.valid(); err != nil {
		return nil, "", err
	}
	if p.Where == "desktop" {
		return boxRecipeSteps(p.Tool, pc)
	}
	typed, _ = p.command()
	open, err := terminalSteps(pc)
	if err != nil {
		return nil, "", err
	}
	line, err := typeSteps(pc, typed+"\n")
	if err != nil {
		return nil, "", err
	}
	return append(open, line...), typed, nil
}

type boxAIState struct {
	Presets []boxAIPreset     `json:"presets"`
	Found   map[string]string `json:"found,omitempty"` // tool -> where it is on the PC
	FoundAt int64             `json:"foundAt,omitempty"`
}

type boxAIStore struct {
	mu    sync.Mutex
	file  string
	state *boxAIState
}

var boxAI = &boxAIStore{}

func (s *boxAIStore) path() (string, error) {
	if s.file != "" {
		return s.file, nil
	}
	dir, err := ConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "box-ai.json"), nil
}

func (s *boxAIStore) get() boxAIState {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state == nil {
		st := boxAIState{}
		if path, err := s.path(); err == nil {
			if raw, err := os.ReadFile(path); err == nil {
				_ = json.Unmarshal(raw, &st)
			}
		}
		s.state = &st
	}
	out := *s.state
	out.Presets = append([]boxAIPreset{}, s.state.Presets...)
	return out
}

func (s *boxAIStore) put(change func(*boxAIState) error) error {
	st := s.get()
	if err := change(&st); err != nil {
		return err
	}
	path, err := s.path()
	if err != nil {
		return err
	}
	raw, _ := json.Marshal(st)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		return err
	}
	s.mu.Lock()
	s.state = &st
	s.mu.Unlock()
	return nil
}

func (s *boxAIStore) preset(id string) (boxAIPreset, bool) {
	for _, p := range s.get().Presets {
		if p.ID == id {
			return p, true
		}
	}
	return boxAIPreset{}, false
}

func (s *boxAIStore) setPresets(list []boxAIPreset) error {
	if len(list) > 12 {
		return errors.New("KVM_AI_INVALID: at most twelve presets")
	}
	seen := map[string]bool{}
	for _, p := range list {
		if err := p.valid(); err != nil {
			return err
		}
		if seen[p.ID] {
			return fmt.Errorf("KVM_AI_INVALID: two presets are called %q", p.ID)
		}
		seen[p.ID] = true
	}
	return s.put(func(st *boxAIState) error { st.Presets = list; return nil })
}

// boxStartable resolves what may run after the PC comes up, or by name: a
// recipe id, or "ai:<preset id>".
func boxStartable(id string, pc boxPC) (steps []boxStep, typed, label string, err error) {
	if presetID, ok := strings.CutPrefix(id, "ai:"); ok {
		p, found := boxAI.preset(presetID)
		if !found {
			return nil, "", "", fmt.Errorf("KVM_AI_UNKNOWN: there is no preset %q", presetID)
		}
		steps, typed, err = p.steps(pc)
		return steps, typed, p.Label, err
	}
	if id == "list-programs" || id == "find-ai" {
		return nil, "", "", fmt.Errorf("KVM_RECIPE_UNKNOWN: the box has no recipe %q", id)
	}
	steps, typed, err = boxRecipeSteps(id, pc)
	return steps, typed, id, err
}

var boxFindCommands = map[string]string{
	"windows": `cls; "claude","codex","opencode" | ForEach-Object { $c = Get-Command $_ -ErrorAction SilentlyContinue; if ($c) { "YT " + $_ + " " + $c.Source } }`,
	"mac":     `clear; for t in claude codex opencode; do p=$(command -v $t) && echo "YT $t $p"; done`,
	"linux":   `clear; for t in claude codex opencode; do p=$(command -v $t) && echo "YT $t $p"; done`,
}

func parseAIFound(text string) map[string]string {
	found := map[string]string{}
	for _, m := range boxAIFoundRow.FindAllStringSubmatch(text, -1) {
		if _, have := found[m[1]]; !have {
			found[m[1]] = m[2]
		}
	}
	return found
}

// find asks the PC which tools answer in a terminal and reads the answer from
// the picture.
func (s *boxAIStore) find(ctx context.Context, r *boxRunner, pc boxPC) (map[string]string, error) {
	open, err := terminalSteps(pc)
	if err != nil {
		return nil, err
	}
	command := boxFindCommands[pc.OS]
	line, err := typeSteps(pc, command+"\n")
	if err != nil {
		return nil, err
	}
	steps := append(append(open, line...), boxStep{SettleMs: 8000})
	if _, err := r.start("find-ai", "Look for AI tools", command, steps); err != nil {
		return nil, err
	}
	if run := r.wait(ctx); run.State != "done" {
		return nil, fmt.Errorf("KVM_RUN_STOPPED: %s", run.Error)
	}
	frame, at := r.screen.frames()
	if len(frame) == 0 || r.screen.now().Sub(at) > 3*time.Second {
		return nil, errors.New("KVM_CAPTURE_NO_FRAME: no picture to read the answer from")
	}
	text, err := boxReadText(ctx, frame)
	if err != nil {
		return nil, err
	}
	found := parseAIFound(text)
	err = s.put(func(st *boxAIState) error { st.Found, st.FoundAt = found, r.screen.now().Unix(); return nil })
	return found, err
}

// ---------- routes

func (s *HTTPServer) handleBoxAI(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		tools := make([]boxAITool, 0, len(boxAITools))
		for _, t := range boxAITools {
			t, _ = boxAIToolByID(t.ID)
			tools = append(tools, t)
		}
		st := boxAI.get()
		jsonReply(w, http.StatusOK, map[string]any{"ok": true, "tools": tools, "presets": st.Presets, "found": st.Found, "foundAt": st.FoundAt})
	case http.MethodPost: // owner only (see boxGuestMay): replace the presets
		var req struct {
			Presets []boxAIPreset `json:"presets"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, physicalKVMMaxBody)).Decode(&req) != nil {
			jsonError(w, http.StatusBadRequest, "invalid json body")
			return
		}
		if err := boxAI.setPresets(req.Presets); err != nil {
			kvmFail(w, http.StatusBadRequest, err)
			return
		}
		jsonReply(w, http.StatusOK, map[string]any{"ok": true, "presets": req.Presets})
	default:
		jsonError(w, http.StatusMethodNotAllowed, "use GET or POST")
	}
}

// handleBoxAIStart starts a saved preset. Without sure it only answers what it
// would type, so the app can show it; a start without permission questions is
// never typed without that yes.
func (s *HTTPServer) handleBoxAIStart(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Preset string `json:"preset"`
		Sure   bool   `json:"sure"`
	}
	if r.Method != http.MethodPost || json.NewDecoder(io.LimitReader(r.Body, physicalKVMMaxBody)).Decode(&req) != nil || req.Preset == "" {
		jsonError(w, http.StatusBadRequest, "use POST with a preset")
		return
	}
	p, ok := boxAI.preset(req.Preset)
	if !ok {
		kvmFail(w, http.StatusNotFound, fmt.Errorf("KVM_AI_UNKNOWN: there is no preset %q", req.Preset))
		return
	}
	steps, typed, err := p.steps(boxPCSettings.get())
	if err != nil {
		kvmFail(w, http.StatusBadRequest, err)
		return
	}
	if !req.Sure {
		jsonReply(w, http.StatusOK, map[string]any{"ok": true, "started": false, "command": typed, "noQuestions": p.Skip})
		return
	}
	run, err := boxRecipes.start("ai:"+p.ID, p.Label, typed, steps)
	if err != nil {
		kvmFail(w, http.StatusConflict, err)
		return
	}
	jsonReply(w, http.StatusOK, map[string]any{"ok": true, "started": true, "command": typed, "run": run})
}

func (s *HTTPServer) handleBoxAIFind(w http.ResponseWriter, r *http.Request) {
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
	found, err := boxAI.find(ctx, boxRecipes, boxPCSettings.get())
	if err != nil {
		kvmFail(w, http.StatusConflict, err)
		return
	}
	jsonReply(w, http.StatusOK, map[string]any{"ok": true, "found": found})
}
