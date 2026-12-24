package main

// box_keys.go: what to press on the PC, kept on the box so every Yaver app
// (phone, web, desktop, TV, headset) gets the same typing and the same ready
// key sequences. The tables match mobile/src/lib/pcKeys.ts.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf8"
)

// boxStroke is one press: USB usage and modifiers in USB bit order.
type boxStroke [2]int

const (
	boxModCtrl  = 1
	boxModShift = 2
	boxModAlt   = 4
	boxModWin   = 8
	boxModAltGr = 64
)

var (
	boxKeyEnter = boxStroke{0x28, 0}
	boxKeySpace = boxStroke{0x2c, 0}
	boxKeyTab   = boxStroke{0x2b, 0}
)

// The keys in reading order, one character per key in the layout strings.
var boxKeyUsages = []int{
	0x35, 0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x2d, 0x2e,
	0x14, 0x1a, 0x08, 0x15, 0x17, 0x1c, 0x18, 0x0c, 0x12, 0x13, 0x2f, 0x30,
	0x04, 0x16, 0x07, 0x09, 0x0a, 0x0b, 0x0d, 0x0e, 0x0f, 0x33, 0x34, 0x31,
	0x64, 0x1d, 0x1b, 0x06, 0x19, 0x05, 0x11, 0x10, 0x36, 0x37, 0x38,
}

type boxKeyLayout struct {
	ID, Label           string
	plain, shift, altgr []rune
	accents, winAccents string // keys that wait for a second key
}

func boxLayout(id, label, plain, shift, altgr, accents, winAccents string) boxKeyLayout {
	return boxKeyLayout{ID: id, Label: label, plain: []rune(plain), shift: []rune(shift), altgr: []rune(altgr), accents: accents, winAccents: winAccents}
}

// A blank means: nothing we would type is on that key.
var boxKeyLayouts = []boxKeyLayout{
	boxLayout("us", "English (US)",
		"`1234567890-="+"qwertyuiop[]"+"asdfghjkl;'\\"+" zxcvbnm,./",
		"~!@#$%^&*()_+"+"QWERTYUIOP{}"+"ASDFGHJKL:\"|"+" ZXCVBNM<>?", "", "", ""),
	boxLayout("gb", "English (UK)",
		"`1234567890-="+"qwertyuiop[]"+"asdfghjkl;'#"+"\\zxcvbnm,./",
		"¬!\"£$%^&*()_+"+"QWERTYUIOP{}"+"ASDFGHJKL:@~"+"|ZXCVBNM<>?",
		"    €        "+"            "+"            "+"           ", "", ""),
	boxLayout("tr", "Turkish Q",
		"\"1234567890*-"+"qwertyuıopğü"+"asdfghjklşi,"+"<zxcvbnmöç.",
		"é!'^+%&/()=?_"+"QWERTYUIOPĞÜ"+"ASDFGHJKLŞİ;"+">ZXCVBNMÖÇ:",
		"   #$  {[]}\\|"+"@ € ₺      ~"+"           `"+"|          ", "", "^~`"),
	boxLayout("de", "German",
		"^1234567890ß´"+"qwertzuiopü+"+"asdfghjklöä#"+"<yxcvbnm,.-",
		"°!\"§$%&/()=?`"+"QWERTZUIOPÜ*"+"ASDFGHJKLÖÄ'"+">YXCVBNM;:_",
		"  ²³   {[]}\\ "+"@ €        ~"+"            "+"|          ", "^´`", ""),
	boxLayout("fr", "French",
		"²&é\"'(-è_çà)="+"azertyuiop $"+"qsdfghjklmù*"+"<wxcvbn,;:!",
		" 1234567890°+"+"AZERTYUIOP £"+"QSDFGHJKLM%µ"+">WXCVBN?./§",
		"  ~#{[|`\\^@]}"+"  €         "+"            "+"           ", "", "~`"),
}

// boxPC is what the box knows about the PC it is plugged into.
type boxPC struct {
	OS     string `json:"os"`     // windows, mac, linux
	Layout string `json:"layout"` // us, gb, tr, de, fr
}

var boxPCDefault = boxPC{OS: "windows", Layout: "us"}

func (p boxPC) valid() bool {
	if p.OS != "windows" && p.OS != "mac" && p.OS != "linux" {
		return false
	}
	for _, l := range boxKeyLayouts {
		if l.ID == p.Layout {
			return true
		}
	}
	return false
}

func (p boxPC) layout() boxKeyLayout {
	for _, l := range boxKeyLayouts {
		if l.ID == p.Layout {
			return l
		}
	}
	return boxKeyLayouts[0]
}

func runeIndex(keys []rune, ch rune) int {
	for i, k := range keys {
		if k == ch {
			return i
		}
	}
	return -1
}

// strokesFor gives the presses for one character, or false when this keyboard
// cannot type it.
func (p boxPC) strokesFor(ch rune) ([]boxStroke, bool) {
	switch ch {
	case '\n':
		return []boxStroke{boxKeyEnter}, true
	case '\t':
		return []boxStroke{boxKeyTab}, true
	case ' ':
		return []boxStroke{boxKeySpace}, true
	}
	l := p.layout()
	waits := l.accents
	if p.OS == "windows" {
		waits += l.winAccents
	}
	for _, level := range []struct {
		keys []rune
		mod  int
	}{{l.plain, 0}, {l.shift, boxModShift}, {l.altgr, boxModAltGr}} {
		i := runeIndex(level.keys, ch)
		if i < 0 || i >= len(boxKeyUsages) {
			continue
		}
		s := []boxStroke{{boxKeyUsages[i], level.mod}}
		if strings.ContainsRune(waits, ch) {
			s = append(s, boxKeySpace)
		}
		return s, true
	}
	return nil, false
}

// typeStrokes turns the whole text into presses. A character the keyboard
// cannot type is an error; nothing is ever replaced by a similar one.
func (p boxPC) typeStrokes(text string, mods int) ([]boxStroke, error) {
	// Apps send composed characters (NFC), as phones and browsers type them.
	text = strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(text)
	out := make([]boxStroke, 0, utf8.RuneCountInString(text))
	for _, ch := range text {
		s, ok := p.strokesFor(ch)
		if !ok {
			return nil, fmt.Errorf("KVM_TEXT_LAYOUT_UNSUPPORTED: this keyboard layout cannot type %q", string(ch))
		}
		if mods != 0 { // with Ctrl held an accent key does not wait
			out = append(out, boxStroke{s[0][0], s[0][1] | mods})
		} else {
			out = append(out, s...)
		}
	}
	return out, nil
}

// boxPCStore keeps the PC's system and layout on the box, for every app.
type boxPCStore struct {
	mu   sync.Mutex
	file string
	pc   *boxPC
}

var boxPCSettings = &boxPCStore{}

func (s *boxPCStore) path() (string, error) {
	if s.file != "" {
		return s.file, nil
	}
	dir, err := ConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "box-pc.json"), nil
}

func (s *boxPCStore) get() boxPC {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pc != nil {
		return *s.pc
	}
	pc := boxPCDefault
	if path, err := s.path(); err == nil {
		if raw, err := os.ReadFile(path); err == nil {
			var saved boxPC
			if json.Unmarshal(raw, &saved) == nil && saved.valid() {
				pc = saved
			}
		}
	}
	s.pc = &pc
	return pc
}

func (s *boxPCStore) set(pc boxPC) error {
	if !pc.valid() {
		return fmt.Errorf("KVM_PC_INVALID: system must be windows, mac or linux, and the layout one the box knows")
	}
	path, err := s.path()
	if err != nil {
		return err
	}
	raw, _ := json.Marshal(pc)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		return err
	}
	s.mu.Lock()
	s.pc = &pc
	s.mu.Unlock()
	return nil
}
