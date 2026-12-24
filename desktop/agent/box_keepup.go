package main

// box_keepup.go keeps the PC up. When the owner switches it on, the box turns
// a PC that went off back on by itself, and after the PC is up again it starts
// the programs the owner chose (for example Claude in a terminal).
//
// It is off until the owner switches it on. A person who turns the PC off
// through Yaver is respected: the box leaves it off until a person turns it on.
// A PC that turned off any other way (power cut, crash, somebody's shutdown at
// the PC) is brought back; that is what "keep on" means.
//
// Not done here: telling a frozen PC from one that sits still. The picture
// alone cannot tell them apart, so the box never restarts a PC that is on.

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type boxKeepUpConfig struct {
	KeepOn bool `json:"keepOn"`
	// SignsIn: the PC reaches its desktop without a password. Only then may the
	// box type after a start; typing into a sign-in screen helps nobody.
	SignsIn bool     `json:"signsIn"`
	Start   []string `json:"start,omitempty"` // recipes to run once the PC is up
	// Rest: a person turned the PC off through Yaver; leave it off.
	Rest bool `json:"rest,omitempty"`
}

type boxKeepUpEvent struct {
	At   int64  `json:"at"` // unix seconds
	What string `json:"what"`
}

type boxKeepUp struct {
	mu      sync.Mutex
	cfg     *boxKeepUpConfig
	events  []boxKeepUpEvent
	offSeen int         // checks in a row that found the PC off
	tries   []time.Time // turn-on tries, for the hourly limit
	wasOn   bool
	known   bool
	upSince time.Time
	gaveUp  bool // already said that the tries are used up

	path  func() (string, error)
	look  func(context.Context) string // on, off, unknown
	turn  func(context.Context) error  // turn the PC on
	busy  func() bool                  // a power action is in flight
	start func(ctx context.Context, recipe string) error
	now   func() time.Time
	sleep func(context.Context, time.Duration) bool
	// bootWait is how long a PC gets to reach its desktop before the box types.
	bootWait time.Duration
}

var boxKeep = &boxKeepUp{
	path: func() (string, error) {
		dir, err := yaverDir()
		return filepath.Join(dir, "box-keepup.json"), err
	},
	look: func(ctx context.Context) string { pc, _, _ := boxPower.look(ctx); return pc },
	turn: func(ctx context.Context) error { return boxPower.do(ctx, "on", false) },
	busy: func() bool { boxPower.mu.Lock(); defer boxPower.mu.Unlock(); return boxPower.doing != "" },
	start: func(ctx context.Context, recipe string) error {
		pc := boxPCSettings.get()
		steps, typed, err := boxRecipeSteps(recipe, pc)
		if err != nil {
			return err
		}
		if _, err := boxRecipes.start(recipe, recipe, typed, steps); err != nil {
			return err
		}
		if run := boxRecipes.wait(ctx); run.State != "done" {
			return fmt.Errorf("KVM_RUN_STOPPED: %s", run.Error)
		}
		return nil
	},
	now: time.Now, sleep: sleepCtx, bootWait: 90 * time.Second,
}

func (k *boxKeepUp) config() boxKeepUpConfig {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.cfg != nil {
		return *k.cfg
	}
	var c boxKeepUpConfig
	if path, err := k.path(); err == nil {
		if raw, err := os.ReadFile(path); err == nil {
			_ = json.Unmarshal(raw, &c)
		}
	}
	k.cfg = &c
	return c
}

func (k *boxKeepUp) save(c boxKeepUpConfig) error {
	for _, id := range c.Start {
		if _, _, err := boxRecipeSteps(id, boxPCSettings.get()); err != nil || id == "list-programs" {
			return fmt.Errorf("KVM_RECIPE_UNKNOWN: the box has no recipe %q", id)
		}
	}
	if len(c.Start) > 4 {
		return fmt.Errorf("KVM_KEEPUP_TOO_MANY: at most four programs after a start")
	}
	path, err := k.path()
	if err != nil {
		return err
	}
	raw, _ := json.Marshal(c)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		return err
	}
	k.mu.Lock()
	k.cfg = &c
	k.mu.Unlock()
	return nil
}

func (k *boxKeepUp) note(what string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.events = append(k.events, boxKeepUpEvent{At: k.now().Unix(), What: what})
	if len(k.events) > 30 {
		k.events = k.events[len(k.events)-30:]
	}
}

// person records what a person asked through Yaver, so the box never fights it.
func (k *boxKeepUp) person(do string) {
	c := k.config()
	rest := do == "off" || do == "force_off"
	if c.Rest != rest {
		c.Rest = rest
		_ = k.save(c)
	}
	if rest && c.KeepOn {
		k.note("A person turned the PC off. The box leaves it off.")
	}
}

// check is one look at the PC. It returns what the box did, for the tests.
func (k *boxKeepUp) check(ctx context.Context) string {
	c := k.config()
	pc := k.look(ctx)
	now := k.now()

	k.mu.Lock()
	cameUp := k.known && !k.wasOn && pc == "on"
	if pc != "unknown" {
		if pc == "on" && (!k.wasOn || !k.known) {
			k.upSince = now
		}
		k.wasOn, k.known = pc == "on", true
	}
	if pc == "off" {
		k.offSeen++
	} else {
		k.offSeen = 0
	}
	offSeen := k.offSeen
	recent := k.tries[:0]
	for _, t := range k.tries {
		if now.Sub(t) < time.Hour {
			recent = append(recent, t)
		}
	}
	k.tries = recent
	tried := len(recent)
	k.mu.Unlock()

	if cameUp {
		k.note("The PC is on again.")
		if c.SignsIn && len(c.Start) > 0 && !boxLocked() {
			go k.startPrograms(ctx, c.Start)
			return "start"
		}
		return "up"
	}
	// Off twice in a row, so one lost answer is not taken for a PC that is off.
	if !c.KeepOn || c.Rest || pc != "off" || offSeen < 2 || k.busy() || boxLocked() {
		return ""
	}
	// A PC needs minutes to start; do not press again while it may be starting.
	if tried > 0 && now.Sub(recent[tried-1]) < 3*time.Minute {
		return "waiting"
	}
	if tried >= 3 {
		k.mu.Lock()
		told := k.gaveUp
		k.gaveUp = true
		k.mu.Unlock()
		if !told {
			k.note("The PC is off and three tries in an hour did not bring it back. The box waits.")
		}
		return "gave-up"
	}
	k.mu.Lock()
	k.gaveUp = false
	k.tries = append(k.tries, now)
	k.mu.Unlock()
	if err := k.turn(ctx); err != nil {
		k.note("The PC is off. Turning it on failed: " + err.Error())
		return "failed"
	}
	k.note("The PC was off. The box turned it on.")
	return "on"
}

func (k *boxKeepUp) startPrograms(ctx context.Context, recipes []string) {
	if !k.sleep(ctx, k.bootWait) || k.look(ctx) != "on" || boxLocked() {
		return
	}
	for _, id := range recipes {
		if err := k.start(ctx, id); err != nil {
			k.note(fmt.Sprintf("Starting %q after the PC came up failed: %v", id, err))
			return
		}
		k.note(fmt.Sprintf("Started %q after the PC came up.", id))
		if !k.sleep(ctx, 5*time.Second) {
			return
		}
	}
}

func (k *boxKeepUp) watch(ctx context.Context) {
	for k.sleep(ctx, 30*time.Second) {
		k.check(ctx)
	}
}

type boxKeepUpState struct {
	OK     bool             `json:"ok"`
	Config boxKeepUpConfig  `json:"config"`
	PC     string           `json:"pc"`
	UpSec  int              `json:"upSec,omitempty"` // on for this long, as far as the box saw
	CanOn  bool             `json:"canOn"`           // the box has a way to turn this PC on
	Events []boxKeepUpEvent `json:"events"`
}

func (s *HTTPServer) handleBoxKeepUp(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		power := boxPower.state(r.Context())
		boxKeep.mu.Lock()
		state := boxKeepUpState{OK: true, PC: power.PC, CanOn: power.Cable || power.MAC != "", Events: append([]boxKeepUpEvent{}, boxKeep.events...)}
		if power.PC == "on" && !boxKeep.upSince.IsZero() {
			state.UpSec = int(boxKeep.now().Sub(boxKeep.upSince).Seconds())
		}
		boxKeep.mu.Unlock()
		state.Config = boxKeep.config()
		jsonReply(w, http.StatusOK, state)
	case http.MethodPost:
		var req struct {
			KeepOn  *bool     `json:"keepOn"`
			SignsIn *bool     `json:"signsIn"`
			Start   *[]string `json:"start"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, physicalKVMMaxBody)).Decode(&req) != nil {
			jsonError(w, http.StatusBadRequest, "invalid json body")
			return
		}
		c := boxKeep.config()
		if req.KeepOn != nil {
			c.KeepOn = *req.KeepOn
			if c.KeepOn {
				c.Rest = false
				if p := boxPower.config(); !p.Cable && p.MAC == "" {
					kvmFail(w, http.StatusConflict, fmt.Errorf("KVM_POWER_NO_WAY_ON: the box cannot turn this PC on yet. Add the power cable or its network address first"))
					return
				}
			}
		}
		if req.SignsIn != nil {
			c.SignsIn = *req.SignsIn
		}
		if req.Start != nil {
			c.Start = *req.Start
		}
		if err := boxKeep.save(c); err != nil {
			kvmFail(w, http.StatusBadRequest, err)
			return
		}
		jsonReply(w, http.StatusOK, map[string]any{"ok": true, "config": c})
	default:
		jsonError(w, http.StatusMethodNotAllowed, "use GET or POST")
	}
}
