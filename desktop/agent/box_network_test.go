package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func cannedBoxNet(asked *[]string) boxNetSource {
	answers := map[string]string{
		"nmcli -t -f DEVICE,TYPE,STATE,CONNECTION device": "eth0:ethernet:connected:Wired connection 1\n" +
			"eth1:ethernet:connected:yaver-pc\nwlan0:wifi:connected:yaver-hotspot\nusb0:ethernet:connected:yaver-sim\nlo:loopback:unmanaged:\n",
		"nmcli -t -f GENERAL.DEVICE,GENERAL.IP4-CONNECTIVITY device show": "GENERAL.DEVICE:eth0\nGENERAL.IP4-CONNECTIVITY:4 (full)\n\n" +
			"GENERAL.DEVICE:usb0\nGENERAL.IP4-CONNECTIVITY:4 (full)\n\nGENERAL.DEVICE:eth1\nGENERAL.IP4-CONNECTIVITY:1 (none)\n",
		"ip -4 -o addr show": "1: lo    inet 127.0.0.1/8 scope host lo\n2: eth0    inet 192.168.1.40/24 brd 192.168.1.255 scope global eth0\n" +
			"3: eth1    inet 10.43.0.1/24 scope global eth1\n4: wlan0    inet 10.42.0.1/24 scope global wlan0\n5: usb0    inet 192.168.8.100/24 scope global usb0\n",
		"ip -4 route show default": "default via 192.168.8.1 dev usb0 proto dhcp metric 700\ndefault via 192.168.1.1 dev eth0 proto dhcp metric 100\n",
		"nmcli -t -f IN-USE,SSID,SIGNAL,SECURITY device wifi list --rescan no": "*:Yaver-A1B2:100:WPA2\n :Home\\: upstairs:71:WPA2 WPA3\n :Home\\: upstairs:40:WPA2\n :Cafe:55:\n ::30:WPA2\n",
	}
	return boxNetSource{
		run: func(name string, args ...string) string {
			cmd := name + " " + strings.Join(args, " ")
			*asked = append(*asked, cmd)
			return answers[cmd]
		},
		read: func(path string) string {
			*asked = append(*asked, "read "+path)
			return "IP address       HW type     Flags       HW address            Mask     Device\n" +
				"192.168.1.1      0x1         0x2         AA:BB:CC:00:00:01     *        eth0\n" +
				"192.168.1.77     0x1         0x0         00:00:00:00:00:00     *        eth0\n" +
				"10.43.0.25       0x1         0x2         aa:bb:cc:00:00:02     *        eth1\n" +
				"10.42.0.31       0x1         0x2         aa:bb:cc:00:00:03     *        wlan0\n"
		},
		driver: func(link string) string {
			if link == "usb0" {
				return "cdc_ether"
			}
			return "r8152"
		},
	}
}

func TestBoxNetworkTellsWhatTheBoxAlreadyKnows(t *testing.T) {
	var asked []string
	view := cannedBoxNet(&asked).look(time.Unix(1_800_000_000, 0))

	if view.Using != "cable" || !view.Online {
		t.Errorf("using %s online %v", view.Using, view.Online)
	}
	if !view.Hotspot.Active || view.Hotspot.SSID != "Yaver-A1B2" || view.Hotspot.Address != "10.42.0.1" {
		t.Errorf("own Wi-Fi %+v", view.Hotspot)
	}
	if !view.PCPort.Present || !view.PCPort.Connected {
		t.Errorf("PC port %+v", view.PCPort)
	}
	links := map[string]boxNetLink{}
	for _, l := range view.Links {
		links[l.Name] = l
	}
	for name, want := range map[string]boxNetLink{
		"eth0":  {Kind: "cable", Role: "home", Address: "192.168.1.40", Internet: true},
		"eth1":  {Kind: "cable", Role: "pc", Address: "10.43.0.1"},
		"wlan0": {Kind: "wifi", Role: "own-wifi", Address: "10.42.0.1"},
		"usb0":  {Kind: "sim", Role: "home", Address: "192.168.8.100", Internet: true},
	} {
		got := links[name]
		if got.Kind != want.Kind || got.Role != want.Role || got.Address != want.Address || got.Internet != want.Internet {
			t.Errorf("%s = %+v", name, got)
		}
	}
	if len(view.Links) != 4 {
		t.Errorf("links %+v", view.Links)
	}
	if len(view.Wifi) != 3 || view.Wifi[1].SSID != "Home: upstairs" || view.Wifi[1].Signal != 71 || !view.Wifi[1].Locked || view.Wifi[2].SSID != "Cafe" || view.Wifi[2].Locked {
		t.Errorf("wifi %+v", view.Wifi)
	}
	want := []boxNetNeighbour{
		{IP: "192.168.1.1", MAC: "aa:bb:cc:00:00:01", Link: "eth0", Side: "home"},
		{IP: "10.43.0.25", MAC: "aa:bb:cc:00:00:02", Link: "eth1", Side: "pc"},
		{IP: "10.42.0.31", MAC: "aa:bb:cc:00:00:03", Link: "wlan0", Side: "own-wifi"},
	}
	if len(view.Neighbours) != len(want) {
		t.Fatalf("neighbours %+v", view.Neighbours)
	}
	for i := range want {
		if view.Neighbours[i] != want[i] {
			t.Errorf("neighbour %d = %+v", i, view.Neighbours[i])
		}
	}

	// Looking never asks anything of another device.
	for _, cmd := range asked {
		for _, bad := range []string{"rescan yes", "ping", "arping", "nmap", "arp-scan", "neigh flush", "connect", " up", " down", "wifi rescan"} {
			if strings.Contains(cmd, bad) {
				t.Errorf("%q is not just looking (%s)", cmd, bad)
			}
		}
		if !strings.HasPrefix(cmd, "nmcli -t -f ") && !strings.HasPrefix(cmd, "ip -4 ") && cmd != "read /proc/net/arp" {
			t.Errorf("unexpected command %q", cmd)
		}
	}
}

func TestBoxNetworkWithNothingConnected(t *testing.T) {
	view := boxNetSource{run: func(string, ...string) string { return "" }, read: func(string) string { return "" }, driver: func(string) string { return "" }}.look(time.Now())
	raw, _ := json.Marshal(view)
	want := `"using":"none","online":false,"links":[],"hotspot":{"active":false,"address":"10.42.0.1"},"pcPort":{"present":false,"connected":false},"wifi":[],"neighbours":[]`
	if !strings.Contains(string(raw), want) {
		t.Errorf("%s", raw)
	}
}

func TestBoxNetworkIsForTheOwnerOnly(t *testing.T) {
	t.Setenv("YAVER_BOX", "1")
	var asked []string
	was := boxNet
	boxNet = cannedBoxNet(&asked)
	boxNetLast.at = time.Time{}
	t.Cleanup(func() { boxNet = was; boxNetLast.at = time.Time{} })

	s := &HTTPServer{token: "owner-token"}
	s.guests().ask = func(string) (bool, error) { return true, nil }
	h := s.auth(s.handleBoxNetwork)
	call := func(method, bearer string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/box/network", nil)
		r.Header.Set("Authorization", "Bearer "+bearer)
		w := httptest.NewRecorder()
		h(w, r)
		return w
	}
	w := call(http.MethodGet, "owner-token")
	var view boxNetView
	if err := json.Unmarshal(w.Body.Bytes(), &view); w.Code != http.StatusOK || err != nil || !view.OK || view.Using != "cable" || len(view.Neighbours) != 3 {
		t.Fatalf("owner = %d %s", w.Code, w.Body)
	}
	if strings.Contains(w.Body.String(), "password") || strings.Contains(w.Body.String(), "connection") {
		t.Errorf("answer says too much: %s", w.Body)
	}
	if code := call(http.MethodGet, "ybt_guest").Code; code != http.StatusForbidden {
		t.Errorf("guest = %d", code)
	}
	if code := call(http.MethodPost, "owner-token").Code; code != http.StatusMethodNotAllowed {
		t.Errorf("POST = %d", code)
	}
	t.Setenv("YAVER_BOX", "")
	if code := call(http.MethodGet, "owner-token").Code; code != http.StatusNotFound {
		t.Errorf("ordinary computer = %d", code)
	}
}
