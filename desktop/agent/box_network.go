package main

// box_network.go: GET /box/network tells the owner's phone what the box knows
// about its networks without asking anything of anybody: its own links, the Wi-Fi
// names NetworkManager has already heard, whether the PC's port is in use, and
// the neighbours in the box's own address table. It never starts a scan and never
// sends a packet to another device.

import (
	"net/http"
	"os"
	osexec "os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	boxHotspotProfile = "yaver-hotspot" // names from hardware/yaver-box/yaver_box_setup.py
	boxPCProfile      = "yaver-pc"
)

var boxSIMDrivers = map[string]bool{"rndis_host": true, "cdc_ether": true, "cdc_ncm": true}

type boxNetLink struct {
	Name     string `json:"name"`
	Kind     string `json:"kind"` // cable | wifi | sim
	Role     string `json:"role"` // home | pc | own-wifi
	State    string `json:"state"`
	Address  string `json:"address,omitempty"`
	Internet bool   `json:"internet"`

	connection string
}

type boxNetWifi struct {
	SSID    string `json:"ssid"`
	Signal  int    `json:"signal"`
	Locked  bool   `json:"locked"`
	Current bool   `json:"current"`
}

type boxNetNeighbour struct {
	IP   string `json:"ip"`
	MAC  string `json:"mac"`
	Link string `json:"link"`
	Side string `json:"side"` // home | pc | own-wifi
}

type boxNetHotspot struct {
	Active  bool   `json:"active"`
	SSID    string `json:"ssid,omitempty"`
	Address string `json:"address"`
}

type boxNetPCPort struct {
	Present   bool `json:"present"`
	Connected bool `json:"connected"`
}

type boxNetView struct {
	OK         bool              `json:"ok"`
	At         int64             `json:"at"`
	Using      string            `json:"using"` // cable | wifi | sim | none
	Online     bool              `json:"online"`
	Links      []boxNetLink      `json:"links"`
	Hotspot    boxNetHotspot     `json:"hotspot"`
	PCPort     boxNetPCPort      `json:"pcPort"`
	Wifi       []boxNetWifi      `json:"wifi"`
	Neighbours []boxNetNeighbour `json:"neighbours"`
}

// boxNetSource is how the box looks at itself; tests put their own in.
type boxNetSource struct {
	run    func(name string, args ...string) string // "" when the command fails
	read   func(path string) string
	driver func(link string) string
}

var boxNet = boxNetSource{
	run: func(name string, args ...string) string {
		out, err := osexec.Command(name, args...).Output()
		if err != nil {
			return ""
		}
		return string(out)
	},
	read: func(path string) string {
		raw, _ := os.ReadFile(path)
		return string(raw)
	},
	driver: func(link string) string {
		target, err := filepath.EvalSymlinks("/sys/class/net/" + link + "/device/driver")
		if err != nil {
			return ""
		}
		return filepath.Base(target)
	},
}

// splitNmcli splits one line of `nmcli -t`, where ":" inside a value is "\:".
func splitNmcli(line string) []string {
	fields, now, escaped := []string{}, strings.Builder{}, false
	for _, ch := range line {
		switch {
		case escaped:
			now.WriteRune(ch)
			escaped = false
		case ch == '\\':
			escaped = true
		case ch == ':':
			fields = append(fields, now.String())
			now.Reset()
		default:
			now.WriteRune(ch)
		}
	}
	return append(fields, now.String())
}

// look reads everything once. Every command only reads what the box already has.
func (src boxNetSource) look(now time.Time) boxNetView {
	view := boxNetView{OK: true, At: now.Unix(), Using: "none", Links: []boxNetLink{}, Wifi: []boxNetWifi{}, Neighbours: []boxNetNeighbour{}}
	view.Hotspot.Address = boxHotspotAddress

	full, name := map[string]bool{}, ""
	for _, line := range strings.Split(src.run("nmcli", "-t", "-f", "GENERAL.DEVICE,GENERAL.IP4-CONNECTIVITY", "device", "show"), "\n") {
		field, value, _ := strings.Cut(line, ":")
		if field == "GENERAL.DEVICE" {
			name = value
		} else if field == "GENERAL.IP4-CONNECTIVITY" && strings.Contains(value, "full") {
			full[name] = true
		}
	}
	address := map[string]string{}
	for _, line := range strings.Split(src.run("ip", "-4", "-o", "addr", "show"), "\n") {
		words := strings.Fields(line)
		for i := 2; i+1 < len(words); i++ {
			if words[i] == "inet" && address[words[1]] == "" {
				address[words[1]], _, _ = strings.Cut(words[i+1], "/")
			}
		}
	}
	for _, line := range strings.Split(src.run("nmcli", "-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device"), "\n") {
		f := splitNmcli(strings.TrimSpace(line))
		if len(f) < 4 || (f[1] != "ethernet" && f[1] != "wifi") {
			continue
		}
		link := boxNetLink{Name: f[0], Kind: "cable", Role: "home", State: f[2], Address: address[f[0]], Internet: full[f[0]], connection: f[3]}
		if f[1] == "wifi" {
			link.Kind = "wifi"
		} else if boxSIMDrivers[src.driver(f[0])] {
			link.Kind = "sim"
		}
		switch f[3] {
		case boxHotspotProfile:
			link.Role, view.Hotspot.Active = "own-wifi", true
		case boxPCProfile:
			link.Role = "pc"
		}
		view.Links = append(view.Links, link)
	}
	sort.Slice(view.Links, func(i, j int) bool { return view.Links[i].Name < view.Links[j].Name })
	byName := map[string]*boxNetLink{}
	for i := range view.Links {
		byName[view.Links[i].Name] = &view.Links[i]
	}

	// The PC's port is the second cable. A box with one cable can use it for the
	// PC when home internet comes by Wi-Fi (same rule as the setup service).
	cables, homeOnWifi := []string{}, false
	for _, l := range view.Links {
		if l.Kind == "cable" {
			cables = append(cables, l.Name)
		}
		homeOnWifi = homeOnWifi || (l.Kind == "wifi" && l.Internet && l.Role == "home")
	}
	pc := ""
	switch {
	case len(cables) > 1 && cables[0] == "eth0":
		pc = cables[len(cables)-1]
	case len(cables) > 1:
		pc = cables[0]
	case len(cables) == 1 && (homeOnWifi || byName[cables[0]].Role == "pc"):
		pc = cables[0]
	}
	if pc != "" {
		view.PCPort = boxNetPCPort{Present: true, Connected: byName[pc].Role == "pc" && byName[pc].State == "connected"}
	}

	best := -1
	for _, line := range strings.Split(src.run("ip", "-4", "route", "show", "default"), "\n") {
		words, dev, metric := strings.Fields(line), "", 0
		for i := 0; i+1 < len(words); i++ {
			if words[i] == "dev" {
				dev = words[i+1]
			} else if words[i] == "metric" {
				metric, _ = strconv.Atoi(words[i+1])
			}
		}
		if l := byName[dev]; l != nil && (best < 0 || metric < best) {
			best, view.Using, view.Online = metric, l.Kind, l.Internet
		}
	}

	// "--rescan no": only what NetworkManager heard by itself.
	seen := map[string]int{}
	for _, line := range strings.Split(src.run("nmcli", "-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list", "--rescan", "no"), "\n") {
		f := splitNmcli(strings.TrimRight(line, "\r"))
		if len(f) < 4 || f[1] == "" {
			continue
		}
		signal, _ := strconv.Atoi(f[2])
		wifi := boxNetWifi{SSID: f[1], Signal: signal, Locked: strings.TrimSpace(f[3]) != "" && strings.TrimSpace(f[3]) != "--", Current: f[0] == "*"}
		if at, known := seen[f[1]]; !known {
			seen[f[1]] = len(view.Wifi)
			view.Wifi = append(view.Wifi, wifi)
		} else if signal > view.Wifi[at].Signal || wifi.Current {
			wifi.Current = wifi.Current || view.Wifi[at].Current
			view.Wifi[at] = wifi
		}
	}
	sort.SliceStable(view.Wifi, func(i, j int) bool { return view.Wifi[i].Signal > view.Wifi[j].Signal })
	if view.Hotspot.Active {
		for _, w := range view.Wifi {
			if w.Current && strings.HasPrefix(w.SSID, "Yaver-") {
				view.Hotspot.SSID = w.SSID
			}
		}
	}
	if len(view.Wifi) > 40 {
		view.Wifi = view.Wifi[:40]
	}

	// The kernel's own table of who it has talked to. Reading it sends nothing.
	for i, line := range strings.Split(src.read("/proc/net/arp"), "\n") {
		f := strings.Fields(line)
		if i == 0 || len(f) < 6 || f[2] == "0x0" || f[3] == "00:00:00:00:00:00" || len(view.Neighbours) >= 256 {
			continue
		}
		side := "home"
		if l := byName[f[5]]; l != nil {
			side = l.Role
		}
		view.Neighbours = append(view.Neighbours, boxNetNeighbour{IP: f[0], MAC: strings.ToLower(f[3]), Link: f[5], Side: side})
	}
	return view
}

var boxNetLast struct {
	mu   sync.Mutex
	at   time.Time
	view boxNetView
}

// handleBoxNetwork: owner only (a guest ticket is refused before it gets here).
func (s *HTTPServer) handleBoxNetwork(w http.ResponseWriter, r *http.Request) {
	if !isYaverBox() {
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	boxNetLast.mu.Lock()
	if now := time.Now(); now.Sub(boxNetLast.at) > 5*time.Second {
		boxNetLast.view, boxNetLast.at = boxNet.look(now), now
	}
	view := boxNetLast.view
	boxNetLast.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	// Whether the box can be reached from outside, and if not, why (box_grant.go).
	jsonReply(w, http.StatusOK, struct {
		boxNetView
		Remote boxRemoteView `json:"remote"`
	}{view, s.boxRemoteView()})
}
