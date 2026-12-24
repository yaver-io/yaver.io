package main

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

type fakePC struct {
	mu      sync.Mutex
	on, off bool // off = the stick's own switch
	armed   bool
	asleep  bool
	deaf    bool // ignores the stick's wake-up key press
	lost    bool
	did     []string
}

func (f *fakePC) note(s string) { f.did = append(f.did, s) }
func (f *fakePC) log() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return strings.Join(f.did, ",")
}

func testPower(t *testing.T, pc *fakePC, c boxPowerConfig) *boxPowerManager {
	file := filepath.Join(t.TempDir(), "p.json")
	p := &boxPowerManager{
		path: func() (string, error) { return file, nil },
		stick: func(context.Context) (physicalKVMStatus, error) {
			pc.mu.Lock()
			defer pc.mu.Unlock()
			if pc.lost {
				return physicalKVMStatus{}, errors.New("KVM_UNREACHABLE")
			}
			return physicalKVMStatus{USBReady: pc.on, Armed: pc.armed, Off: pc.off, Asleep: pc.asleep && !pc.on}, nil
		},
		key: func(_ context.Context, do string) error {
			pc.mu.Lock()
			defer pc.mu.Unlock()
			pc.note("key " + do)
			pc.on = false
			return nil
		},
		nudge: func(context.Context) (bool, error) {
			pc.mu.Lock()
			defer pc.mu.Unlock()
			if !pc.asleep {
				return false, nil
			}
			pc.note("nudge")
			pc.on = !pc.deaf
			return true, nil
		},
		press: func(d time.Duration) error {
			pc.mu.Lock()
			defer pc.mu.Unlock()
			pc.note("press " + d.String())
			pc.on = !pc.on
			return nil
		},
		wake: func(mac string) error {
			pc.mu.Lock()
			defer pc.mu.Unlock()
			pc.note("wake " + mac)
			pc.on = true
			return nil
		},
		offWait: 200 * time.Millisecond, settle: time.Millisecond, poll: time.Millisecond,
	}
	if err := p.save(c); err != nil {
		t.Fatal(err)
	}
	return p
}

func waitIdle(t *testing.T, p *boxPowerManager) boxPowerState {
	t.Helper()
	for i := 0; i < 500; i++ {
		if st := p.state(t.Context()); st.Doing == "" {
			return st
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatal("still busy")
	return boxPowerState{}
}

func TestBoxPowerActions(t *testing.T) {
	cable, mac := boxPowerConfig{Cable: true}, boxPowerConfig{MAC: "01:23:45:67:89:ab"}
	for _, tc := range []struct {
		name string
		pc   fakePC
		c    boxPowerConfig
		do   string
		sure bool
		want string // error code
		did  string
	}{
		{"on by cable", fakePC{armed: true}, cable, "on", false, "", "press 500ms"},
		{"on by network", fakePC{armed: true}, mac, "on", false, "", "wake 01:23:45:67:89:ab"},
		{"never presses the button of a running PC", fakePC{on: true, armed: true}, cable, "on", false, "KVM_POWER_ALREADY_ON", ""},
		{"asks when it cannot see the PC", fakePC{lost: true}, cable, "on", false, "KVM_POWER_UNSURE", ""},
		{"presses after a yes", fakePC{lost: true}, cable, "on", true, "", "press 500ms"},
		{"no way on", fakePC{armed: true}, boxPowerConfig{}, "on", false, "KVM_POWER_NO_WAY_ON", ""},
		{"off without a cable", fakePC{on: true, armed: true}, boxPowerConfig{}, "off", false, "", "key off"},
		{"off by cable", fakePC{on: true, armed: true}, cable, "off", false, "", "press 500ms"},
		{"off twice", fakePC{armed: true}, cable, "off", false, "KVM_POWER_ALREADY_OFF", ""},
		{"force needs the cable", fakePC{on: true, armed: true}, mac, "force_off", false, "KVM_POWER_NO_CABLE", ""},
		{"force", fakePC{on: true, armed: true}, cable, "force_off", false, "", "press 6s"},
		{"restart needs a way back", fakePC{on: true, armed: true}, boxPowerConfig{}, "restart", false, "KVM_POWER_NO_WAY_ON", ""},
		{"restart by cable", fakePC{on: true, armed: true}, cable, "restart", false, "", "press 500ms,press 500ms"},
		{"restart by network", fakePC{on: true, armed: true}, mac, "restart", false, "", "key off,wake 01:23:45:67:89:ab"},
		{"stick switched off", fakePC{on: true, armed: true, off: true}, cable, "off", false, "KVM_OFF", ""},
		{"stick not allowed", fakePC{on: true}, cable, "off", false, "KVM_LOCAL_ARM_REQUIRED", ""},
		{"off needs the stick", fakePC{on: true, lost: true}, cable, "off", false, "KVM_POWER_STICK_NEEDED", ""},
		{"remembers the off switch", fakePC{lost: true}, boxPowerConfig{Cable: true, StickOff: true}, "on", true, "KVM_OFF", ""},
		{"unknown word", fakePC{on: true, armed: true}, cable, "explode", false, "KVM_POWER_UNKNOWN", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pc := &tc.pc
			p := testPower(t, pc, tc.c)
			err := p.do(t.Context(), tc.do, tc.sure)
			if tc.want == "" && err != nil || tc.want != "" && (err == nil || !strings.HasPrefix(err.Error(), tc.want+":")) {
				t.Fatalf("error = %v, want %q", err, tc.want)
			}
			if st := waitIdle(t, p); st.Problem != "" {
				t.Fatalf("problem %q", st.Problem)
			}
			if pc.log() != tc.did {
				t.Fatalf("did %q, want %q", pc.log(), tc.did)
			}
		})
	}
}

func TestBoxRestartStopsWhenThePCStaysOnOrTheStickIsSwitchedOff(t *testing.T) {
	pc := &fakePC{on: true, armed: true}
	p := testPower(t, pc, boxPowerConfig{Cable: true})
	p.press = func(time.Duration) error { pc.mu.Lock(); pc.note("press"); pc.mu.Unlock(); return nil }
	if err := p.do(t.Context(), "restart", false); err != nil {
		t.Fatal(err)
	}
	if err := p.do(t.Context(), "off", false); err == nil || !strings.HasPrefix(err.Error(), "KVM_POWER_BUSY") {
		t.Fatalf("second action = %v", err)
	}
	if st := waitIdle(t, p); !strings.HasPrefix(st.Problem, "KVM_POWER_STILL_ON") || pc.log() != "press" {
		t.Fatalf("%+v %s", st, pc.log())
	}

	pc = &fakePC{on: true, armed: true}
	p = testPower(t, pc, boxPowerConfig{Cable: true})
	p.press = func(time.Duration) error {
		pc.mu.Lock()
		defer pc.mu.Unlock()
		pc.note("press")
		pc.on, pc.off = false, true
		return nil
	}
	if err := p.do(t.Context(), "restart", false); err != nil {
		t.Fatal(err)
	}
	if st := waitIdle(t, p); !strings.HasPrefix(st.Problem, "KVM_OFF") || pc.log() != "press" {
		t.Fatalf("%+v %s", st, pc.log())
	}
}

func TestBoxGuestReachesOnlyTheScreen(t *testing.T) {
	yes, asked := true, 0
	s := &HTTPServer{token: "owner-token"}
	s.guests().ask = func(ticket string) (bool, error) { asked++; return yes && ticket == "ybt_good", nil }
	h := s.auth(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	call := func(method, path, ticket string) int {
		r := httptest.NewRequest(method, path, nil)
		r.Header.Set("Authorization", "Bearer "+ticket)
		w := httptest.NewRecorder()
		h(w, r)
		return w.Code
	}
	for _, ok := range []string{"GET /kvm/status", "POST /kvm/live", "POST /kvm/power", "POST /kvm/session/open", "GET /capture/frame.jpg"} {
		m, p, _ := strings.Cut(ok, " ")
		if c := call(m, p, "ybt_good"); c != http.StatusNoContent {
			t.Errorf("%s = %d", ok, c)
		}
	}
	if asked != 1 {
		t.Errorf("asked %d times", asked)
	}
	for _, no := range []string{"POST /kvm/power/setup", "POST /kvm/pair", "POST /kvm/capture", "POST /kvm/firmware", "GET /info", "POST /exec", "POST /capture/start"} {
		m, p, _ := strings.Cut(no, " ")
		if c := call(m, p, "ybt_good"); c != http.StatusForbidden {
			t.Errorf("%s = %d", no, c)
		}
	}
	if c := call("GET", "/kvm/status", "ybt_bad"); c != http.StatusForbidden {
		t.Errorf("bad ticket = %d", c)
	}
	yes = false
	s.guests().seen["ybt_good"] = time.Now().Add(-time.Minute)
	if c := call("GET", "/kvm/status", "ybt_good"); c != http.StatusForbidden {
		t.Errorf("removed guest = %d", c)
	}
}

func TestBoxGuestWhenOurServerIsAway(t *testing.T) {
	g := &boxGuests{ask: func(string) (bool, error) { return false, errors.New("away") }, seen: map[string]time.Time{
		"ybt_recent": time.Now().Add(-time.Minute), "ybt_old": time.Now().Add(-10 * time.Minute)}}
	if !g.allowed("ybt_recent") || g.allowed("ybt_old") || g.allowed("ybt_new") {
		t.Fatal("only a recent yes may count while our server is away")
	}
}

// A real encoder, a real viewer, on this computer.
func TestBoxLiveVideoReachesAViewer(t *testing.T) {
	if ffmpegPath() == "" {
		t.Skip("no ffmpeg here")
	}
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		for i := 0; ; i++ {
			img := image.NewRGBA(image.Rect(0, 0, 320, 180))
			for x := 0; x < 320; x++ {
				for y := 0; y < 180; y++ {
					img.Set(x, y, color.RGBA{uint8(x + i*8), uint8(y), 90, 255})
				}
			}
			var b bytes.Buffer
			_ = jpeg.Encode(&b, img, nil)
			captureStream.mu.Lock()
			captureStream.latest, captureStream.lastFrameAt = b.Bytes(), time.Now()
			captureStream.mu.Unlock()
			select {
			case <-stop:
				captureStream.mu.Lock()
				captureStream.latest, captureStream.lastFrameAt = nil, time.Time{}
				captureStream.mu.Unlock()
				return
			case <-time.After(100 * time.Millisecond):
			}
		}
	}()
	phone, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer phone.Close()
	if _, err := phone.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
		t.Fatal(err)
	}
	packets := make(chan string, 1)
	phone.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for i := 0; i < 20; i++ {
			if _, _, err := track.ReadRTP(); err != nil {
				return
			}
		}
		packets <- track.Codec().MimeType
	})
	offer, _ := phone.CreateOffer(nil)
	done := webrtc.GatheringCompletePromise(phone)
	_ = phone.SetLocalDescription(offer)
	<-done
	s := &HTTPServer{}
	answer, err := s.answerBoxViewer(phone.LocalDescription().SDP, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := phone.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: answer}); err != nil {
		t.Fatal(err)
	}
	select {
	case kind := <-packets:
		if kind != webrtc.MimeTypeH264 {
			t.Fatal(kind)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("no video arrived")
	}
	boxVideo.mu.Lock()
	for v := range boxVideo.viewers {
		if n := v.relayedBytes(); n != 0 {
			t.Errorf("a direct viewer was counted: %d bytes", n)
		}
	}
	boxVideo.mu.Unlock()
	boxVideo.closeAll()
	boxVideo.mu.Lock()
	defer boxVideo.mu.Unlock()
	if boxVideo.stop != nil || len(boxVideo.viewers) != 0 {
		t.Fatal("the encoder kept running with nobody watching")
	}
}

func TestBoxPowerWakesASleepingPCFromTheStick(t *testing.T) {
	pc := &fakePC{armed: true, asleep: true}
	p := testPower(t, pc, boxPowerConfig{})
	if !p.state(context.Background()).CanOn {
		t.Fatal("a sleeping PC can be woken without a cable")
	}
	if err := p.do(context.Background(), "on", false); err != nil || !pc.on {
		t.Fatalf("on: %v, pc on %v", err, pc.on)
	}
	pc = &fakePC{armed: true, asleep: true, deaf: true}
	if err := testPower(t, pc, boxPowerConfig{}).do(context.Background(), "on", false); err == nil || !strings.HasPrefix(err.Error(), "KVM_POWER_DID_NOT_WAKE") {
		t.Fatalf("a PC that ignores the key press must be reported, got %v", err)
	}
}
