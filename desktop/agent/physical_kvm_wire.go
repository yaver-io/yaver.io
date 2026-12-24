package main

// physical_kvm_wire.go is the cable between the box and its M5 stick: a serial
// line that keeps keyboard and mouse working when there is no Wi-Fi.
//
// It is a transport only. The same challenge, HMAC signature, lease and sequence
// number travel over it, so a cable never grants more than Wi-Fi does.
//
// One frame per line, both ways:
//
//	Y1 <type> <id> <crc32 of the JSON, 8 hex digits> <JSON>\n
//
// Q = request from the box, R = reply with the same id, H = heartbeat from the
// stick every second. A line that is not a valid frame is ignored, so boot
// messages and noise cannot be mistaken for a reply.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	physicalKVMWireHost     = "wire.local"
	physicalKVMWireHeader   = "X-Yaver-Wire-Device" // box-internal, never sent out
	physicalKVMWireBaud     = 460800
	physicalKVMWireMaxLine  = 8 << 10
	physicalKVMWireFresh    = 3500 * time.Millisecond
	physicalKVMWireReply    = 1500 * time.Millisecond
	physicalKVMWireHoldDown = 5 * time.Second
)

type physicalKVMWireHello struct {
	DeviceID     string `json:"deviceId"`
	Version      string `json:"version"`
	Board        string `json:"board"`
	Commissioned bool   `json:"commissioned"`
}

type physicalKVMWireRequest struct {
	Method  string            `json:"method"`
	Path    string            `json:"path"`
	Headers map[string]string `json:"headers,omitempty"`
	Body    string            `json:"body,omitempty"`
}

type physicalKVMWireAnswer struct {
	Status int    `json:"status"`
	Body   string `json:"body"`
}

type physicalKVMWire struct {
	path string
	open func(path string) (io.ReadWriteCloser, error)

	start   sync.Once
	writeMu sync.Mutex
	mu      sync.Mutex
	port    io.ReadWriteCloser
	hello   physicalKVMWireHello
	heardAt time.Time
	badTill time.Time
	nextID  uint32
	waiting map[uint32]chan physicalKVMWireAnswer
}

func newPhysicalKVMWire() *physicalKVMWire {
	path := strings.TrimSpace(os.Getenv("YAVER_KVM_WIRE"))
	if path == "" {
		path = "/dev/yaver-stick"
	}
	return &physicalKVMWire{path: path, open: openPhysicalKVMSerial, waiting: map[uint32]chan physicalKVMWireAnswer{}}
}

func encodePhysicalKVMFrame(kind string, id uint32, payload any) ([]byte, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	line := []byte(fmt.Sprintf("Y1 %s %d %08x %s\n", kind, id, crc32.ChecksumIEEE(raw), raw))
	if len(line) > physicalKVMWireMaxLine {
		return nil, errors.New("message is too long for the stick cable")
	}
	return line, nil
}

func decodePhysicalKVMFrame(line []byte) (kind string, id uint32, raw []byte, ok bool) {
	parts := bytes.SplitN(bytes.TrimRight(line, "\r\n"), []byte(" "), 5)
	if len(parts) != 5 || string(parts[0]) != "Y1" || len(parts[1]) != 1 {
		return "", 0, nil, false
	}
	n, err := strconv.ParseUint(string(parts[2]), 10, 32)
	if err != nil {
		return "", 0, nil, false
	}
	sum, err := strconv.ParseUint(string(parts[3]), 16, 32)
	if err != nil || uint32(sum) != crc32.ChecksumIEEE(parts[4]) {
		return "", 0, nil, false
	}
	return string(parts[1]), uint32(n), parts[4], true
}

// run keeps the port open for the life of the agent. No port is normal: most
// boxes talk to the stick over Wi-Fi only.
func (w *physicalKVMWire) run() {
	for {
		port, err := w.open(w.path)
		if err != nil {
			time.Sleep(3 * time.Second)
			continue
		}
		w.mu.Lock()
		w.port = port
		w.mu.Unlock()
		w.read(port)
		_ = port.Close()
		w.mu.Lock()
		w.port = nil
		w.heardAt = time.Time{}
		for id, ch := range w.waiting {
			close(ch)
			delete(w.waiting, id)
		}
		w.mu.Unlock()
		time.Sleep(time.Second)
	}
}

func (w *physicalKVMWire) read(port io.Reader) {
	reader := bufio.NewReaderSize(port, physicalKVMWireMaxLine)
	for {
		line, err := reader.ReadSlice('\n')
		if errors.Is(err, bufio.ErrBufferFull) {
			continue // noise without a line end
		}
		if err != nil {
			return
		}
		kind, id, raw, ok := decodePhysicalKVMFrame(line)
		if !ok {
			continue
		}
		switch kind {
		case "H":
			var hello physicalKVMWireHello
			if json.Unmarshal(raw, &hello) == nil && hello.DeviceID != "" {
				w.mu.Lock()
				w.hello, w.heardAt = hello, time.Now()
				w.mu.Unlock()
			}
		case "R":
			var answer physicalKVMWireAnswer
			if json.Unmarshal(raw, &answer) != nil {
				continue
			}
			w.mu.Lock()
			ch := w.waiting[id]
			delete(w.waiting, id)
			w.mu.Unlock()
			if ch != nil {
				ch <- answer
			}
		}
	}
}

// ready reports the stick at the other end when the cable is alive. A cable that
// just failed is left alone for a few seconds so Wi-Fi can carry the control.
func (w *physicalKVMWire) ready() (physicalKVMWireHello, bool) {
	w.start.Do(func() { go w.run() })
	w.mu.Lock()
	defer w.mu.Unlock()
	now := time.Now()
	return w.hello, w.port != nil && now.Sub(w.heardAt) < physicalKVMWireFresh && now.After(w.badTill)
}

func (w *physicalKVMWire) waitReady(ctx context.Context, max time.Duration) (physicalKVMWireHello, bool) {
	deadline := time.Now().Add(max)
	for {
		hello, ok := w.ready()
		if ok || ctx.Err() != nil || time.Now().After(deadline) {
			return hello, ok
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func (w *physicalKVMWire) call(ctx context.Context, request physicalKVMWireRequest) (physicalKVMWireAnswer, error) {
	answer := make(chan physicalKVMWireAnswer, 1)
	w.mu.Lock()
	port := w.port
	w.nextID++
	id := w.nextID
	w.waiting[id] = answer
	w.mu.Unlock()
	fail := func(err error) (physicalKVMWireAnswer, error) {
		w.mu.Lock()
		delete(w.waiting, id)
		w.badTill = time.Now().Add(physicalKVMWireHoldDown)
		w.mu.Unlock()
		return physicalKVMWireAnswer{}, err
	}
	if port == nil {
		return fail(errors.New("the stick cable is not connected"))
	}
	frame, err := encodePhysicalKVMFrame("Q", id, request)
	if err != nil {
		return fail(err)
	}
	w.writeMu.Lock()
	_, err = port.Write(frame)
	w.writeMu.Unlock()
	if err != nil {
		return fail(fmt.Errorf("write to the stick cable: %w", err))
	}
	timer := time.NewTimer(physicalKVMWireReply)
	defer timer.Stop()
	select {
	case got, open := <-answer:
		if !open {
			return fail(errors.New("the stick cable was unplugged"))
		}
		return got, nil
	case <-ctx.Done():
		return fail(ctx.Err())
	case <-timer.C:
		return fail(errors.New("the stick did not answer over its cable"))
	}
}

// physicalKVMTransport sends each request over the cable when the right stick
// answers there, otherwise over Wi-Fi. A request that failed on the cable is not
// repeated on Wi-Fi: it may already have pressed the key.
type physicalKVMTransport struct {
	wire *physicalKVMWire
	wifi http.RoundTripper
}

func (t physicalKVMTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	want := req.Header.Get(physicalKVMWireHeader)
	wireOnly := req.URL.Hostname() == physicalKVMWireHost
	firmware := strings.HasSuffix(req.URL.Path, "/v1/firmware")
	var hello physicalKVMWireHello
	ok := false
	if wireOnly {
		hello, ok = t.wire.waitReady(req.Context(), 2*time.Second)
	} else if want != "" {
		hello, ok = t.wire.ready()
	}
	if !ok || firmware || (want != "" && hello.DeviceID != want) {
		if wireOnly {
			return nil, errors.New("the stick is not answering over its cable; check the cable, or connect the stick to Wi-Fi")
		}
		out := req.Clone(req.Context())
		out.Header.Del(physicalKVMWireHeader)
		return t.wifi.RoundTrip(out)
	}
	message := physicalKVMWireRequest{Method: req.Method, Path: req.URL.Path, Headers: map[string]string{}}
	for _, name := range []string{"X-Yaver-Nonce", "X-Yaver-Controller-ID", "X-Yaver-Signature"} {
		if value := req.Header.Get(name); value != "" {
			message.Headers[name] = value
		}
	}
	if req.Body != nil {
		body, err := io.ReadAll(io.LimitReader(req.Body, physicalKVMWireMaxLine))
		_ = req.Body.Close()
		if err != nil {
			return nil, err
		}
		message.Body = string(body)
	}
	answer, err := t.wire.call(req.Context(), message)
	if err != nil {
		return nil, err
	}
	return &http.Response{
		StatusCode: answer.Status, Status: strconv.Itoa(answer.Status), Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
		Header: http.Header{"Content-Type": []string{"application/json"}}, Request: req,
		ContentLength: int64(len(answer.Body)), Body: io.NopCloser(strings.NewReader(answer.Body)),
	}, nil
}

// pairOverWire pairs a stick that is plugged into the box. A new stick gets its
// secret over the cable; its button must be pressed first, as with Wi-Fi.
func (m *physicalKVMManager) pairOverWire(ctx context.Context) (physicalKVMStatus, error) {
	hello, ok := m.wire.waitReady(ctx, 2*time.Second)
	if !ok {
		return physicalKVMStatus{}, errors.New("KVM_WIRE_NOT_CONNECTED: no stick answers over the cable; check the cable, or pair over Wi-Fi")
	}
	if hello.Commissioned {
		return physicalKVMStatus{}, errors.New("KVM_ALREADY_COMMISSIONED: this stick belongs to another setup; hold its button for 8 seconds to erase it, then try again")
	}
	answer, err := m.wire.call(ctx, physicalKVMWireRequest{Method: http.MethodPost, Path: "/v1/commission", Body: "{}"})
	if err != nil {
		return physicalKVMStatus{}, fmt.Errorf("KVM_UNREACHABLE: %w", err)
	}
	var made struct {
		Token  string `json:"token"`
		Code   string `json:"code"`
		Error  string `json:"error"`
		Remedy string `json:"remedy"`
	}
	_ = json.Unmarshal([]byte(answer.Body), &made)
	if answer.Status != http.StatusOK {
		return physicalKVMStatus{}, fmt.Errorf("%s: %s Remedy: %s", made.Code, made.Error, made.Remedy)
	}
	return m.pairBinding(ctx, physicalKVMBinding{URL: "http://" + physicalKVMWireHost + ":8348", Token: made.Token})
}
