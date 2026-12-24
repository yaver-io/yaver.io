package main

import (
	"bufio"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeStick answers over one end of a pipe the way the firmware does.
func fakeStick(t *testing.T, deviceID string, answer func(physicalKVMWireRequest) *physicalKVMWireAnswer) *physicalKVMWire {
	t.Helper()
	box, stick := net.Pipe()
	var mu sync.Mutex
	send := func(kind string, id uint32, payload any) {
		frame, err := encodePhysicalKVMFrame(kind, id, payload)
		if err != nil {
			t.Error(err)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		_, _ = stick.Write(append([]byte("boot noise Y1 R\n"), frame...))
	}
	go func() {
		for {
			send("H", 0, physicalKVMWireHello{DeviceID: deviceID})
			time.Sleep(100 * time.Millisecond)
			if _, err := stick.Write(nil); err != nil {
				return
			}
		}
	}()
	go func() {
		lines := bufio.NewReader(stick)
		for {
			line, err := lines.ReadBytes('\n')
			if err != nil {
				return
			}
			kind, id, raw, ok := decodePhysicalKVMFrame(line)
			var request physicalKVMWireRequest
			if !ok || kind != "Q" || json.Unmarshal(raw, &request) != nil {
				continue
			}
			if reply := answer(request); reply != nil {
				go send("R", id, reply)
			}
		}
	}()
	t.Cleanup(func() { _ = box.Close(); _ = stick.Close() })
	opened := false
	return &physicalKVMWire{path: "test", waiting: map[uint32]chan physicalKVMWireAnswer{}, open: func(string) (io.ReadWriteCloser, error) {
		if opened {
			return nil, io.EOF
		}
		opened = true
		return box, nil
	}}
}

type wifiFunc func(*http.Request) (*http.Response, error)

func (f wifiFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func wireTestManager(t *testing.T, wire *physicalKVMWire, wifi wifiFunc) *physicalKVMManager {
	m := newPhysicalKVMManager()
	path := filepath.Join(t.TempDir(), "kvm.json")
	m.configPath = func() (string, error) { return path, nil }
	m.wire = wire
	m.client.Transport = physicalKVMTransport{wire: wire, wifi: wifi}
	return m
}

func TestPhysicalKVMWireFrameRejectsDamage(t *testing.T) {
	frame, err := encodePhysicalKVMFrame("Q", 7, map[string]string{"a": "line\nbreak"})
	if err != nil || strings.Count(string(frame), "\n") != 1 {
		t.Fatalf("frame %q %v", frame, err)
	}
	if kind, id, _, ok := decodePhysicalKVMFrame(frame); !ok || kind != "Q" || id != 7 {
		t.Fatalf("decode %q %d %v", kind, id, ok)
	}
	frame[len(frame)-3] ^= 1
	if _, _, _, ok := decodePhysicalKVMFrame(frame); ok {
		t.Fatal("a damaged frame must be ignored")
	}
}

func TestPhysicalKVMPairsAndControlsOverWireWithoutWiFi(t *testing.T) {
	const token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	var signed bool
	wire := fakeStick(t, "m5-a", func(q physicalKVMWireRequest) *physicalKVMWireAnswer {
		switch q.Path {
		case "/v1/commission":
			return &physicalKVMWireAnswer{200, `{"ok":true,"token":"` + token + `"}`}
		case "/v1/challenge":
			return &physicalKVMWireAnswer{200, `{"nonce":"` + strings.Repeat("a", 48) + `"}`}
		}
		signed = q.Headers["X-Yaver-Signature"] != ""
		return &physicalKVMWireAnswer{200, `{"protocol":"yaver-physical-kvm-v1","deviceId":"m5-a","pairingState":"paired"}`}
	})
	m := wireTestManager(t, wire, func(*http.Request) (*http.Response, error) {
		t.Error("Wi-Fi must not be used")
		return nil, io.EOF
	})
	if _, err := m.pairOverWire(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := m.status(t.Context()); err != nil || !signed {
		t.Fatalf("status over cable: %v signed=%v", err, signed)
	}
}

func TestPhysicalKVMWireOfAnotherStickUsesWiFi(t *testing.T) {
	wire := fakeStick(t, "m5-other", func(physicalKVMWireRequest) *physicalKVMWireAnswer {
		t.Error("another stick must not receive input")
		return nil
	})
	wifi := 0
	m := wireTestManager(t, wire, func(r *http.Request) (*http.Response, error) {
		wifi++
		if r.Header.Get(physicalKVMWireHeader) != "" {
			t.Error("the internal header must not leave the box")
		}
		return nil, io.EOF
	})
	if _, ok := wire.waitReady(t.Context(), time.Second); !ok {
		t.Fatal("wire not ready")
	}
	_, _ = m.challenge(t.Context(), physicalKVMBinding{DeviceID: "m5-a", URL: "http://127.0.0.1:1"})
	if wifi != 1 {
		t.Fatalf("wifi calls %d", wifi)
	}
}

func TestPhysicalKVMLostWireAnswerIsNotRepeatedOnWiFi(t *testing.T) {
	wire := fakeStick(t, "m5-a", func(physicalKVMWireRequest) *physicalKVMWireAnswer { return nil })
	wifi := 0
	transport := physicalKVMTransport{wire: wire, wifi: wifiFunc(func(*http.Request) (*http.Response, error) { wifi++; return nil, io.EOF })}
	wire.waitReady(t.Context(), time.Second)
	send := func() error {
		req, _ := http.NewRequest(http.MethodPost, "http://10.1.1.1:8348/v1/action", strings.NewReader("{}"))
		req.Header.Set(physicalKVMWireHeader, "m5-a")
		_, err := transport.RoundTrip(req)
		return err
	}
	if err := send(); err == nil || wifi != 0 {
		t.Fatalf("a lost answer must fail, not press again: %v wifi=%d", err, wifi)
	}
	_ = send()
	if wifi != 1 {
		t.Fatal("the next request should go over Wi-Fi")
	}
}
