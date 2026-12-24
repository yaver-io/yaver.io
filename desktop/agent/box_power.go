package main

// box_power.go turns the PC on and off and restarts it.
//
// Two ways, best first:
//   - the power cable: a small isolated switch across the PC's own power-button
//     pins, worked by GPIO17 of the box. Always works, even on a frozen PC.
//   - without it: the stick's "power" key turns a running PC off, and a key press
//     from the stick or a network wake-up message turns it on again if the PC
//     allows that. Most PCs allow the key press when asleep, fewer when off.
//
// The stick's off switch and its permission count here too.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const boxPowerPressScript = "/usr/local/lib/yaver/power-press"

type boxPowerConfig struct {
	Cable bool   `json:"cable"`
	MAC   string `json:"mac,omitempty"`
	// StickOff remembers the stick's off switch: a PC that is off may not power
	// the stick, and then nobody could ask it.
	StickOff bool `json:"stickOff,omitempty"`
}

type boxPowerManager struct {
	mu      sync.Mutex
	doing   string
	problem string

	path    func() (string, error)
	stick   func(context.Context) (physicalKVMStatus, error)
	key     func(context.Context, string) error
	press   func(time.Duration) error
	wake    func(string) error
	nudge   func(context.Context) (bool, error) // the stick's wake-up key press
	offWait time.Duration
	settle  time.Duration
	poll    time.Duration
}

var boxPower = &boxPowerManager{
	path: func() (string, error) {
		dir, err := yaverDir()
		return filepath.Join(dir, "box-power.json"), err
	},
	stick: func(ctx context.Context) (physicalKVMStatus, error) { return physicalKVM.status(ctx) },
	key: func(ctx context.Context, do string) error {
		return physicalKVM.actionCurrent(ctx, map[string]any{"kind": "power", "do": do})
	},
	press: boxPowerPress,
	wake: func(mac string) error {
		if res := sendWakeOnLAN(mac); !res.OK {
			return errors.New("KVM_POWER_WAKE_FAILED: " + res.Message)
		}
		return nil
	},
	nudge:   func(ctx context.Context) (bool, error) { return physicalKVM.wakePC(ctx) },
	offWait: 90 * time.Second, settle: 5 * time.Second, poll: 2 * time.Second,
}

// boxPowerPress holds the PC's power button. A separate program does it, so the
// button is let go even if the agent stops in the middle.
func boxPowerPress(d time.Duration) error {
	ctx, cancel := context.WithTimeout(context.Background(), d+5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, boxPowerPressScript, fmt.Sprintf("%.1f", d.Seconds())).CombinedOutput()
	if err != nil {
		return fmt.Errorf("KVM_POWER_CABLE_FAILED: %v %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func (p *boxPowerManager) config() boxPowerConfig {
	var c boxPowerConfig
	if path, err := p.path(); err == nil {
		if raw, err := os.ReadFile(path); err == nil {
			_ = json.Unmarshal(raw, &c)
		}
	}
	return c
}

func (p *boxPowerManager) save(c boxPowerConfig) error {
	path, err := p.path()
	if err != nil {
		return err
	}
	raw, _ := json.Marshal(c)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(path+".tmp", raw, 0o600); err != nil {
		return err
	}
	return os.Rename(path+".tmp", path)
}

type boxPowerState struct {
	PC         string `json:"pc"` // on | off (off or asleep) | unknown
	Cable      bool   `json:"cable"`
	MAC        string `json:"mac,omitempty"`
	CanOn      bool   `json:"canOn"`
	CanForce   bool   `json:"canForce"`
	CanRestart bool   `json:"canRestart"`
	Doing      string `json:"doing,omitempty"`
	Problem    string `json:"problem,omitempty"`
}

// look asks the stick. A PC that no longer talks to its USB port is off or asleep.
func (p *boxPowerManager) look(ctx context.Context) (string, physicalKVMStatus, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	st, err := p.stick(ctx)
	if err != nil {
		return "unknown", st, err
	}
	if c := p.config(); c.StickOff != st.Off {
		c.StickOff = st.Off
		_ = p.save(c)
	}
	if st.USBReady && !st.Asleep {
		return "on", st, nil
	}
	return "off", st, nil
}

func (p *boxPowerManager) state(ctx context.Context) boxPowerState {
	pc, st, _ := p.look(ctx)
	c := p.config()
	p.mu.Lock()
	defer p.mu.Unlock()
	back := c.Cable || c.MAC != ""
	return boxPowerState{PC: pc, Cable: c.Cable, MAC: c.MAC, CanOn: back || st.Asleep, CanForce: c.Cable, CanRestart: back, Doing: p.doing, Problem: p.problem}
}

// allowed applies the stick's own rules before the power is touched.
func (p *boxPowerManager) allowed(ctx context.Context, do string) (string, error) {
	if boxLocked() {
		return "unknown", errBoxLocked
	}
	pc, st, err := p.look(ctx)
	if err != nil {
		if do != "on" {
			return pc, fmt.Errorf("KVM_POWER_STICK_NEEDED: the USB stick does not answer, so the PC's state is not known: %w", err)
		}
		if p.config().StickOff {
			return pc, errPhysicalKVMOff
		}
		return pc, nil // an off PC often leaves the stick without power
	}
	if st.Off {
		return pc, errPhysicalKVMOff
	}
	if !st.Armed {
		return pc, errors.New("KVM_LOCAL_ARM_REQUIRED: allow control on the USB stick first")
	}
	return pc, nil
}

func (p *boxPowerManager) turnOn(ctx context.Context, c boxPowerConfig) error {
	if c.Cable {
		return p.press(500 * time.Millisecond)
	}
	nudged, _ := p.nudge(ctx)
	if c.MAC != "" {
		return p.wake(c.MAC)
	}
	if nudged {
		return p.waitOn(ctx)
	}
	return errors.New("KVM_POWER_NO_WAY_ON: add the power cable, or the PC's network address, in the box settings")
}

// waitOn is for a PC that got only a key press: many PCs ignore it when fully off.
func (p *boxPowerManager) waitOn(ctx context.Context) error {
	for i := 0; i < 7; i++ {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(p.poll):
		}
		if pc, _, _ := p.look(ctx); pc == "on" {
			return nil
		}
	}
	return errors.New("KVM_POWER_DID_NOT_WAKE: the PC did not react to the USB stick; add the power cable or its network address in the box settings")
}

func (p *boxPowerManager) turnOff(ctx context.Context, c boxPowerConfig) error {
	if c.Cable {
		return p.press(500 * time.Millisecond)
	}
	return p.key(ctx, "off")
}

func (p *boxPowerManager) waitOff() bool {
	for end := time.Now().Add(p.offWait); time.Now().Before(end); {
		time.Sleep(p.poll)
		if pc, _, _ := p.look(context.Background()); pc != "on" {
			// Twice in a row, so one lost answer is not taken for a PC that is off.
			time.Sleep(p.poll)
			if pc, _, _ = p.look(context.Background()); pc != "on" {
				return true
			}
		}
	}
	return false
}

// do starts one power action. A restart goes on in the background.
func (p *boxPowerManager) do(ctx context.Context, do string, sure bool) error {
	p.mu.Lock()
	if p.doing != "" {
		p.mu.Unlock()
		return errors.New("KVM_POWER_BUSY: the box is still busy with the last power action")
	}
	p.doing, p.problem = do, ""
	p.mu.Unlock()
	finish := func(err error) {
		p.mu.Lock()
		p.doing, p.problem = "", errString(err)
		p.mu.Unlock()
	}

	c := p.config()
	pc, err := p.allowed(ctx, do)
	if err == nil {
		switch {
		case do == "on" && pc == "on":
			err = errors.New("KVM_POWER_ALREADY_ON: the PC is already on") // the same button would turn it off
		case do == "on" && pc == "unknown" && c.Cable && !sure:
			err = errors.New("KVM_POWER_UNSURE: the box cannot see whether the PC is on; if it is, its power button turns it off")
		case (do == "off" || do == "restart") && pc != "on":
			err = errors.New("KVM_POWER_ALREADY_OFF: the PC is already off or asleep")
		case do == "force_off" && !c.Cable:
			err = errors.New("KVM_POWER_NO_CABLE: this needs the power cable")
		case do == "restart" && !c.Cable && c.MAC == "":
			err = errors.New("KVM_POWER_NO_WAY_ON: the box could turn the PC off but not on again")
		}
	}
	if err != nil {
		finish(nil)
		return err
	}
	switch do {
	case "on":
		err = p.turnOn(ctx, c)
	case "off":
		err = p.turnOff(ctx, c)
	case "force_off":
		err = p.press(6 * time.Second)
	case "restart":
		if err = p.turnOff(ctx, c); err == nil {
			go func() {
				if !p.waitOff() {
					finish(errors.New("KVM_POWER_STILL_ON: the PC did not turn off; it may be asking about open programs"))
					return
				}
				time.Sleep(p.settle)
				// Somebody at the PC may have switched the stick off meanwhile.
				if p.config().StickOff {
					finish(errPhysicalKVMOff)
					return
				}
				if boxLocked() {
					finish(errBoxLocked)
					return
				}
				finish(p.turnOn(context.Background(), c))
			}()
			return nil
		}
	default:
		err = errors.New("KVM_POWER_UNKNOWN: use on, off, restart or force_off")
	}
	finish(nil)
	return err
}

func kvmFail(w http.ResponseWriter, status int, err error) {
	code, _, found := strings.Cut(err.Error(), ":")
	if !found || !strings.HasPrefix(code, "KVM_") {
		code = "KVM_FAILED"
	}
	jsonReply(w, status, map[string]any{"ok": false, "code": code, "error": err.Error()})
}

func (s *HTTPServer) handleBoxPower(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		jsonReply(w, http.StatusOK, boxPower.state(r.Context()))
	case http.MethodPost:
		var req struct {
			Do   string `json:"do"`
			Sure bool   `json:"sure"`
		}
		_ = json.NewDecoder(io.LimitReader(r.Body, physicalKVMMaxBody)).Decode(&req)
		if err := boxPower.do(r.Context(), req.Do, req.Sure); err != nil {
			kvmFail(w, http.StatusConflict, err)
			return
		}
		boxKeep.person(req.Do)
		jsonReply(w, http.StatusOK, map[string]any{"ok": true})
	default:
		jsonError(w, http.StatusMethodNotAllowed, "use GET or POST")
	}
}

// handleBoxPowerSetup is for the owner only (see boxGuestMay).
func (s *HTTPServer) handleBoxPowerSetup(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Cable bool   `json:"cable"`
		MAC   string `json:"mac"`
	}
	if r.Method != http.MethodPost || json.NewDecoder(io.LimitReader(r.Body, physicalKVMMaxBody)).Decode(&req) != nil {
		jsonError(w, http.StatusBadRequest, "use POST with a json body")
		return
	}
	c := boxPower.config()
	c.Cable, c.MAC = req.Cable, ""
	if raw := strings.TrimSpace(req.MAC); raw != "" {
		hw, err := net.ParseMAC(raw)
		if err != nil || len(hw) != 6 {
			kvmFail(w, http.StatusBadRequest, errors.New("KVM_POWER_BAD_ADDRESS: a network address looks like 01:23:45:67:89:ab"))
			return
		}
		c.MAC = hw.String()
	}
	if err := boxPower.save(c); err != nil {
		kvmFail(w, http.StatusInternalServerError, err)
		return
	}
	jsonReply(w, http.StatusOK, boxPower.state(r.Context()))
}
