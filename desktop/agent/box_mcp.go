package main

// box_mcp.go: the box as tools for the owner's own AI tool (Claude, Codex,
// opencode, any MCP client). The tool looks at the PC's screen, types and
// clicks through the box, step by step, like a person at the screen. It works
// on a PC with nothing installed, and in the BIOS.
//
// Yaver has no AI of its own: nothing here calls a model. These are thin
// adapters over the same functions the apps' routes use (box_recipes.go,
// box_power.go, box_ai.go). On a box these are the ONLY tools; the old coding
// tools are neither listed nor callable (boxMCPList, boxMCPCall).
//
// Owner only: /mcp accepts the owner's sign-in. A guest's ticket and a phone
// without internet never reach it (boxGuestMay, boxDirectMay), and a connector
// sign-in is refused in handleMCP.
//
// What waits for a yes in the app (plan 25.12, hard rule): typing a command
// that runs a tool without permission questions, stopping a program, power
// off, and anything that can erase a disk. The app's own yes is the "sure"
// field its routes take after showing the owner what will be typed. An AI
// client could simply send that field itself, so no argument of these tools is
// ever taken as the yes: they refuse with ReasonBoxNeedsYesInApp and say what
// would have been typed. There is no way yet for the app to give a yes to a
// waiting AI tool; until there is, the owner does these from the app.
//
// The typed-text rules (boxYesRules) are a first line, not a wall: a tool that
// may click and press keys can reach "Shut down" in a menu. They stop the
// plain cases and keep an honest record of what the box refuses.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"
)

// boxStartPicture starts the PC's picture; tests put a fake in its place.
var boxStartPicture = startPhysicalKVMCapture

const boxMCPInstructions = `This is a Yaver box next to a PC. You use that PC the way a person at its screen would: look, then act, then look again.

  pc_screen        the PC's screen as a picture, and whether it is on, in its BIOS, busy or still
  pc_read_screen   the text on the screen
  pc_type          type text in the PC's keyboard layout
  pc_keys          press one key or several together (enter, esc, f12, ctrl+alt+del)
  pc_mouse         move, click, drag or scroll
  pc_power         is the PC on; turn it on
  pc_programs      list what is running on the PC
  pc_tools         what the box can start on the PC
  pc_start         start one of them
  pc_stop_program  stop a program (waits for the owner)

Always look at the screen before and after you act. In the BIOS only keys work.
Turning the PC off, stopping a program, starting a tool without permission questions and anything that can erase a disk wait for the owner's yes in the Yaver app. Those tools answer with the code ` + ReasonBoxNeedsYesInApp + `; tell the owner what you wanted to do and do not try another way.`

type boxMCPTool struct {
	name        string
	description string
	properties  map[string]interface{}
	required    []string
	run         func(ctx context.Context, raw json.RawMessage) interface{}
}

func boxMCPProp(kind, description string) map[string]interface{} {
	return map[string]interface{}{"type": kind, "description": description}
}

// The whole list. A new box tool is one entry here.
var boxMCPTools []boxMCPTool

func init() {
	boxMCPTools = []boxMCPTool{
		{name: "pc_screen", description: "Look at the PC's screen. Returns the picture, its size, and whether the PC shows nothing, a black picture, its BIOS or a normal picture, and whether the picture is busy or still.", run: boxMCPScreen},
		{name: "pc_read_screen", description: "Read the text on the PC's screen. Best on a terminal or a BIOS page; small or coloured text may be read wrongly, so check with pc_screen.", run: boxMCPRead},
		{name: "pc_type", description: "Type text on the PC, in the PC's keyboard layout. A line break presses Enter. Refused when the text would run a tool without permission questions, stop a program or the PC, or could erase a disk: those wait for the owner's yes in the Yaver app.",
			properties: map[string]interface{}{"text": boxMCPProp("string", "What to type, at most 2000 characters.")}, required: []string{"text"}, run: boxMCPType},
		{name: "pc_keys", description: "Press one key, or several together joined by +. Examples: enter, esc, tab, up, f2, f12, del, win, ctrl+c, alt+tab, ctrl+alt+del.",
			properties: map[string]interface{}{"keys": boxMCPProp("string", "The key or keys, for example ctrl+alt+del."), "times": boxMCPProp("integer", "How often, 1 to 20. Default 1.")}, required: []string{"keys"}, run: boxMCPKeys},
		{name: "pc_mouse", description: "Use the mouse. click at x,y of the picture from pc_screen (or where the pointer is when x and y are left out), move by dx,dy, drag from x,y to x2,y2, or scroll by delta. The BIOS does not take the mouse.",
			properties: map[string]interface{}{
				"do": map[string]interface{}{"type": "string", "enum": []string{"click", "move", "drag", "scroll"}, "description": "What to do."},
				"x":  boxMCPProp("integer", "Across, in the picture's own size."), "y": boxMCPProp("integer", "Down, in the picture's own size."),
				"x2": boxMCPProp("integer", "Where a drag ends, across."), "y2": boxMCPProp("integer", "Where a drag ends, down."),
				"dx": boxMCPProp("integer", "Move across by this much, -127 to 127."), "dy": boxMCPProp("integer", "Move down by this much, -127 to 127."),
				"delta":  boxMCPProp("integer", "Scroll by this much, -127 to 127."),
				"button": map[string]interface{}{"type": "string", "enum": []string{"left", "right", "middle"}, "description": "Which button. Default left."},
			}, required: []string{"do"}, run: boxMCPMouse},
		{name: "pc_power", description: "Without do: is the PC on, and what the box can do about it. do=on turns the PC on. Turning it off or restarting it waits for the owner's yes in the Yaver app.",
			properties: map[string]interface{}{"do": map[string]interface{}{"type": "string", "enum": []string{"state", "on", "off", "restart", "force_off"}, "description": "Default state."}}, run: boxMCPPower},
		{name: "pc_programs", description: "List what is running on the PC. The box opens a terminal on the PC, prints the list and reads it from the picture, so the PC must be signed in. Takes up to a minute.", run: boxMCPPrograms},
		{name: "pc_tools", description: "What the box can start on the PC: ready key sequences (a terminal, the programs menu, network checks) and the tools the owner saved, with the exact line the box would type.", run: boxMCPStartable},
		{name: "pc_start", description: "Start one entry of pc_tools by its id. A saved tool that runs without permission questions waits for the owner's yes in the Yaver app.",
			properties: map[string]interface{}{"id": boxMCPProp("string", "An id from pc_tools, for example terminal or ai:work.")}, required: []string{"id"}, run: boxMCPStart},
		{name: "pc_stop_program", description: "Stop a program on the PC by its number from pc_programs. This always waits for the owner's yes in the Yaver app; the answer says what would be typed.",
			properties: map[string]interface{}{"pid": boxMCPProp("integer", "The program's number from pc_programs."), "force": boxMCPProp("boolean", "Stop it even if it does not answer.")}, required: []string{"pid"}, run: boxMCPStopProgram},
	}
}

func boxMCPToolNamed(name string) *boxMCPTool {
	for i := range boxMCPTools {
		if boxMCPTools[i].name == name {
			return &boxMCPTools[i]
		}
	}
	return nil
}

// boxMCPList is what tools/list answers on a box.
func boxMCPList() interface{} {
	tools := make([]map[string]interface{}, 0, len(boxMCPTools))
	for _, t := range boxMCPTools {
		schema := map[string]interface{}{"type": "object", "properties": map[string]interface{}{}}
		if t.properties != nil {
			schema["properties"] = t.properties
		}
		if len(t.required) > 0 {
			schema["required"] = t.required
		}
		tools = append(tools, map[string]interface{}{"name": t.name, "description": t.description, "inputSchema": schema})
	}
	return map[string]interface{}{"tools": tools}
}

// boxMCPCall is what tools/call does on a box: a box tool, or nothing.
func boxMCPCall(name string, raw json.RawMessage) interface{} {
	tool := boxMCPToolNamed(name)
	if tool == nil {
		return boxMCPFail(boxNotServedCode, "a Yaver box has only the PC tools; ask for the tool list")
	}
	if len(raw) == 0 {
		raw = json.RawMessage("{}")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	return tool.run(ctx, raw)
}

func boxMCPFail(code, text string) interface{} {
	body, _ := json.Marshal(map[string]any{"ok": false, "code": code, "error": text})
	return mcpToolError(string(body))
}

// boxMCPErr keeps the box's own code ("KVM_LOCKED: ...") as the code.
func boxMCPErr(err error) interface{} {
	code, text, found := strings.Cut(err.Error(), ": ")
	if !found || strings.ContainsAny(code, " \t") {
		code, text = "BOX_FAILED", err.Error()
	}
	return boxMCPFail(code, text)
}

// boxMCPNeedsYes is the refusal for everything that waits for the owner.
// Nothing has been typed or pressed when this is returned.
func boxMCPNeedsYes(what, wouldType string) interface{} {
	body := map[string]any{
		"ok": false, "code": ReasonBoxNeedsYesInApp, "done": false,
		"error": "This " + what + ", so it waits for the owner's yes in the Yaver app. The app cannot give that yes to an AI tool yet. Nothing was typed or pressed. Tell the owner what you wanted to do; they can do it from the app.",
	}
	if wouldType != "" {
		body["wouldType"] = wouldType
	}
	raw, _ := json.Marshal(body)
	return mcpToolError(string(raw))
}

// ---------- what waits for a yes

type boxYesRule struct {
	what string
	re   *regexp.Regexp
}

// A command name counts when it stands alone as a word; a shape (a name with
// what follows it) counts wherever it starts a word.
func boxYesRuleOf(what, names, shapes string) boxYesRule {
	return boxYesRule{what, regexp.MustCompile(`(?i)(^|[^a-z0-9_-])((` + names + `)($|[^a-z0-9_-])|` + shapes + `)`)}
}

var boxYesRules = []boxYesRule{
	boxYesRuleOf("stops a program or the PC",
		`taskkill|pkill|killall|stop-process|spps|shutdown|poweroff|reboot|halt|restart-computer|stop-computer|logoff`,
		`kill\s+(-\S+\s+)*%?\d|systemctl\s+(poweroff|reboot|halt|kexec)|init\s+[06]($|\s)`),
	boxYesRuleOf("can erase a disk",
		`mkfs(\.[a-z0-9]+)?|mke2fs|mkswap|wipefs|blkdiscard|shred|diskpart|clear-disk|format-volume|initialize-disk|remove-partition|new-partition|fdisk|sfdisk|gdisk|sgdisk|parted|diskutil`,
		`cipher\s+/w|format(\.com)?\s+\S*[a-z]:|dd\s+[^\n]*of=|rm\s+-\S*[rf]|del\s+/|erase\s+/|rd\s+/s|rmdir\s+/s|remove-item\s[^\n]*-recurse`),
}

// boxTypedNeedsYes says why this text may not be typed without the owner.
func boxTypedNeedsYes(text string) (what string, needs bool) {
	lower := strings.ToLower(text)
	for _, tool := range boxAITools { // the tool table is the only place that names a tool
		if tool.Skip != "" && strings.Contains(lower, strings.ToLower(tool.Skip)) {
			return "would run " + tool.Label + " without permission questions", true
		}
	}
	for _, rule := range boxYesRules {
		if rule.re.MatchString(text) {
			return rule.what, true
		}
	}
	return "", false
}

// boxMCPLine remembers the line an AI tool is typing, so a refused command
// cannot be typed in two halves.
var boxMCPLine struct {
	mu   sync.Mutex
	text string
}

func boxMCPLineAfter(whole string) string {
	if i := strings.LastIndexAny(whole, "\r\n"); i >= 0 {
		whole = whole[i+1:]
	}
	if r := []rune(whole); len(r) > 400 {
		whole = string(r[len(r)-400:])
	}
	return whole
}

// ---------- the tools

func boxMCPPicture(ctx context.Context) ([]byte, boxScreenReport, error) {
	if err := boxStartPicture(ctx); err != nil {
		return nil, boxScreenReport{}, err
	}
	stickCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	status, _ := boxPower.stick(stickCtx)
	cancel()
	screen := boxRecipes.screen
	report := screen.report(status.BIOS)
	frame, at := screen.frames()
	if len(frame) == 0 || screen.now().Sub(at) > 3*time.Second {
		return nil, report, errors.New("KVM_CAPTURE_NO_FRAME: the box has no fresh picture of the PC; is the PC on and its screen cable in the box?")
	}
	return frame, report, nil
}

func boxMCPScreen(ctx context.Context, _ json.RawMessage) interface{} {
	frame, report, err := boxMCPPicture(ctx)
	if err != nil {
		return boxMCPErr(err)
	}
	about, _ := json.Marshal(report)
	return map[string]interface{}{
		"content": []map[string]interface{}{
			{"type": "text", "text": string(about)},
			{"type": "image", "data": base64.StdEncoding.EncodeToString(frame), "mimeType": "image/jpeg"},
		},
	}
}

func boxMCPRead(ctx context.Context, _ json.RawMessage) interface{} {
	frame, report, err := boxMCPPicture(ctx)
	if err != nil {
		return boxMCPErr(err)
	}
	text, err := boxReadText(ctx, frame)
	if err != nil {
		return boxMCPErr(err)
	}
	return mcpToolJSON(map[string]any{"ok": true, "kind": report.Kind, "text": text})
}

func boxMCPType(ctx context.Context, raw json.RawMessage) interface{} {
	var args struct {
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &args) != nil || args.Text == "" || len([]rune(args.Text)) > 2000 {
		return boxMCPFail("BOX_TEXT_INVALID", "give a text of 1 to 2000 characters")
	}
	boxMCPLine.mu.Lock()
	defer boxMCPLine.mu.Unlock()
	whole := boxMCPLine.text + args.Text
	if what, needs := boxTypedNeedsYes(whole); needs {
		return boxMCPNeedsYes(what, whole)
	}
	steps, err := typeSteps(boxPCSettings.get(), args.Text)
	if err != nil {
		return boxMCPErr(err)
	}
	if _, err := boxRecipes.start("", "Type text", "", steps); err != nil {
		return boxMCPErr(err)
	}
	run := boxRecipes.wait(ctx)
	if run.State != "done" {
		boxMCPLine.text = "" // part of it may be on the PC; start the line again
		if run.Error != "" {
			return boxMCPErr(errors.New(run.Error))
		}
		return boxMCPFail("KVM_RUN_STOPPED", "the typing was stopped before the end; look at the screen")
	}
	boxMCPLine.text = boxMCPLineAfter(whole)
	return mcpToolJSON(map[string]any{"ok": true, "typed": len([]rune(args.Text))})
}

var boxMCPKeysOK = regexp.MustCompile(`^[a-z0-9]+(\+[a-z0-9]+){0,4}$`)

func boxMCPKeys(ctx context.Context, raw json.RawMessage) interface{} {
	var args struct {
		Keys  string `json:"keys"`
		Times int    `json:"times"`
	}
	_ = json.Unmarshal(raw, &args)
	keys := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(args.Keys), " ", ""))
	if !boxMCPKeysOK.MatchString(keys) || len(keys) > 48 {
		return boxMCPFail("BOX_KEYS_INVALID", "give one key, or up to five joined by +, for example ctrl+alt+del")
	}
	if args.Times < 1 {
		args.Times = 1
	}
	if args.Times > 20 {
		return boxMCPFail("BOX_KEYS_INVALID", "at most 20 times at once")
	}
	if boxLocked() {
		return boxMCPErr(errBoxLocked)
	}
	// Enter ends the line pc_type was building; any other key changes it in a
	// way the box cannot follow, so the next text is judged on its own.
	boxMCPLine.mu.Lock()
	boxMCPLine.text = ""
	boxMCPLine.mu.Unlock()
	for i := 0; i < args.Times; i++ {
		if err := boxRecipes.send(ctx, map[string]any{"kind": "key", "key": keys}); err != nil {
			return boxMCPErr(err)
		}
	}
	return mcpToolJSON(map[string]any{"ok": true, "pressed": keys, "times": args.Times})
}

func boxMCPMouse(ctx context.Context, raw json.RawMessage) interface{} {
	var args struct {
		Do     string `json:"do"`
		X      *int   `json:"x"`
		Y      *int   `json:"y"`
		X2     *int   `json:"x2"`
		Y2     *int   `json:"y2"`
		DX     int    `json:"dx"`
		DY     int    `json:"dy"`
		Delta  int    `json:"delta"`
		Button string `json:"button"`
	}
	_ = json.Unmarshal(raw, &args)
	if args.Button == "" {
		args.Button = "left"
	}
	if args.Button != "left" && args.Button != "right" && args.Button != "middle" {
		return boxMCPFail("BOX_MOUSE_INVALID", "the button is left, right or middle")
	}
	small := func(n int) bool { return n >= -127 && n <= 127 }
	var action map[string]any
	needsPicture := false
	switch args.Do {
	case "click":
		action = map[string]any{"kind": "click", "button": args.Button}
		if args.X != nil && args.Y != nil {
			action = map[string]any{"kind": "tap", "x": *args.X, "y": *args.Y, "button": args.Button}
			needsPicture = true
		}
	case "move":
		if !small(args.DX) || !small(args.DY) {
			return boxMCPFail("BOX_MOUSE_INVALID", "move by -127 to 127 at once")
		}
		action = map[string]any{"kind": "move", "dx": args.DX, "dy": args.DY}
	case "scroll":
		if !small(args.Delta) || args.Delta == 0 {
			return boxMCPFail("BOX_MOUSE_INVALID", "scroll by -127 to 127, not 0")
		}
		action = map[string]any{"kind": "wheel", "delta": args.Delta}
	case "drag":
		if args.X == nil || args.Y == nil || args.X2 == nil || args.Y2 == nil {
			return boxMCPFail("BOX_MOUSE_INVALID", "a drag needs x, y, x2 and y2")
		}
		action = map[string]any{"kind": "drag", "x1": *args.X, "y1": *args.Y, "x2": *args.X2, "y2": *args.Y2}
		needsPicture = true
	default:
		return boxMCPFail("BOX_MOUSE_INVALID", "do is click, move, drag or scroll")
	}
	if boxLocked() {
		return boxMCPErr(errBoxLocked)
	}
	if needsPicture {
		// A place on the screen means a place in the picture the tool has seen.
		if err := boxStartPicture(ctx); err != nil {
			return boxMCPErr(err)
		}
		dims := boxPictureSize()
		if dims.Width <= 0 || dims.Height <= 0 {
			return boxMCPFail("KVM_CAPTURE_NO_FRAME", "the box has no fresh picture to place the pointer on; call pc_screen first")
		}
		action["width"], action["height"] = dims.Width, dims.Height
	}
	if err := boxRecipes.send(ctx, action); err != nil {
		return boxMCPErr(err)
	}
	return mcpToolJSON(map[string]any{"ok": true, "did": args.Do})
}

// boxPictureSize is the size of the picture the PC sends; tests replace it.
var boxPictureSize = captureFrameDims

func boxMCPPower(ctx context.Context, raw json.RawMessage) interface{} {
	var args struct {
		Do string `json:"do"`
	}
	_ = json.Unmarshal(raw, &args)
	switch args.Do {
	case "", "state":
		return mcpToolJSON(boxPower.state(ctx))
	case "on":
		if err := boxPower.do(ctx, "on", false); err != nil {
			return boxMCPErr(err)
		}
		boxKeep.person("on")
		return mcpToolJSON(map[string]any{"ok": true, "did": "on"})
	case "off", "restart", "force_off":
		return boxMCPNeedsYes("turns the PC off", "")
	}
	return boxMCPFail("KVM_POWER_UNKNOWN", "do is state, on, off, restart or force_off")
}

func boxMCPPrograms(ctx context.Context, _ json.RawMessage) interface{} {
	if err := boxStartPicture(ctx); err != nil {
		return boxMCPErr(err)
	}
	listCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	report, err := boxRecipes.listProcesses(listCtx, boxPCSettings.get())
	if err != nil {
		return boxMCPErr(err)
	}
	return mcpToolJSON(report)
}

func boxMCPStartable(_ context.Context, _ json.RawMessage) interface{} {
	pc := boxPCSettings.get()
	type entry struct {
		ID       string `json:"id"`
		Label    string `json:"label"`
		Typed    string `json:"typed,omitempty"`
		NeedsYes bool   `json:"needsYesInApp,omitempty"`
	}
	list := []entry{}
	for _, recipe := range boxRecipeList {
		if recipe.ID == "security-screen" && pc.OS != "windows" {
			continue
		}
		if _, typed, err := boxRecipeSteps(recipe.ID, pc); err == nil {
			list = append(list, entry{ID: recipe.ID, Label: recipe.Label, Typed: typed})
		}
	}
	st := boxAI.get()
	for _, p := range st.Presets {
		if _, typed, err := p.steps(pc); err == nil {
			_, needs := boxTypedNeedsYes(typed)
			list = append(list, entry{ID: "ai:" + p.ID, Label: p.Label, Typed: typed, NeedsYes: p.Skip || needs})
		}
	}
	return mcpToolJSON(map[string]any{"ok": true, "pc": pc, "start": list, "found": st.Found})
}

func boxMCPStart(_ context.Context, raw json.RawMessage) interface{} {
	var args struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(raw, &args)
	if args.ID == "" {
		return boxMCPFail("KVM_RECIPE_UNKNOWN", "give an id from pc_tools")
	}
	steps, typed, label, err := boxStartable(args.ID, boxPCSettings.get())
	if err != nil {
		return boxMCPErr(err)
	}
	for _, known := range boxRecipeList {
		if known.ID == args.ID {
			label = known.Label
		}
	}
	if presetID, isPreset := strings.CutPrefix(args.ID, "ai:"); isPreset {
		// The owner wrote a preset's line, but starting a tool that asks no
		// questions is still the owner's to do.
		p, _ := boxAI.preset(presetID)
		if what, needs := boxTypedNeedsYes(typed); p.Skip || needs {
			if what == "" {
				what = "would run a tool without permission questions"
			}
			return boxMCPNeedsYes(what, typed)
		}
	}
	run, err := boxRecipes.start(args.ID, label, typed, steps)
	if err != nil {
		return boxMCPErr(err)
	}
	return mcpToolJSON(map[string]any{"ok": true, "started": true, "typed": typed, "run": run})
}

func boxMCPStopProgram(_ context.Context, raw json.RawMessage) interface{} {
	var args struct {
		PID   int  `json:"pid"`
		Force bool `json:"force"`
	}
	if json.Unmarshal(raw, &args) != nil || args.PID <= 0 || args.PID > 9999999 {
		return boxMCPFail("BOX_PROGRAM_INVALID", "give the program's number from pc_programs")
	}
	return boxMCPNeedsYes("stops a program", boxStopCommand(boxPCSettings.get().OS, args.PID, args.Force))
}

func init() {
	// A tool that is listed and cannot be called, or the reverse, is a bug.
	for _, t := range boxMCPTools {
		if t.run == nil || t.name == "" {
			panic(fmt.Sprintf("box tool %q is not complete", t.name))
		}
	}
}
