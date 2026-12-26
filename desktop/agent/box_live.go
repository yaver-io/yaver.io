package main

// box_live.go sends the PC's screen as real video, straight from the box to the
// phone when the two can meet, otherwise through Cloudflare. The single pictures
// of /capture/frame.jpg stay as the fallback: nothing here can take them away.
//
// One encoder runs for all viewers and only while somebody watches. It is fed
// with the pictures the capture card already delivers, so a failing encoder
// never stops the capture.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os/exec"
	"runtime"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

const (
	boxLiveFPS        = 10
	boxLiveMaxViewers = 4
	boxLiveCheckEvery = 20 * time.Second
	boxICEFresh       = 10 * time.Minute
	boxStunURL        = "stun:stun.cloudflare.com:3478"
)

type boxViewer struct {
	pc     *webrtc.PeerConnection
	ticket string // "" for the owner
	share  string // the share of a guest who came from outside (box_grant.go)
	remote bool   // came from outside, through the box's tunnel
	sent   uint64 // relayed bytes already reported
	once   sync.Once
}

type boxLive struct {
	mu      sync.Mutex
	track   *webrtc.TrackLocalStaticSample
	viewers map[*boxViewer]bool
	stop    context.CancelFunc
	encoder string // the one that worked last time

	iceMu   sync.Mutex
	ice     map[string]any
	iceTime time.Time
}

var boxVideo = &boxLive{viewers: map[*boxViewer]bool{}}

func boxEncoders() []string {
	if runtime.GOOS == "linux" {
		return []string{"h264_v4l2m2m", "libx264"} // the Pi's own video chip first
	}
	return []string{"libx264"}
}

func boxEncoderArgs(encoder string) []string {
	args := []string{"-hide_banner", "-loglevel", "error", "-probesize", "32", "-analyzeduration", "0", "-fflags", "nobuffer",
		"-f", "mjpeg", "-framerate", fmt.Sprint(boxLiveFPS), "-i", "pipe:0", "-an", "-vf", "format=yuv420p", "-c:v", encoder}
	if encoder == "libx264" {
		args = append(args, "-preset", "ultrafast", "-tune", "zerolatency", "-profile:v", "baseline", "-maxrate", "1500k", "-bufsize", "1500k")
	}
	// A full picture every two seconds, with its headers, so a new viewer starts at once.
	return append(args, "-b:v", "1200k", "-g", fmt.Sprint(2*boxLiveFPS), "-bsf:v", "dump_extra=freq=keyframe", "-f", "h264", "-flush_packets", "1", "pipe:1")
}

// encodeBoxVideo turns the capture's pictures into H.264 until ctx ends.
func encodeBoxVideo(ctx context.Context, encoder string, pictures func() ([]byte, time.Time), out func([]byte, time.Duration)) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(ctx, ffmpegPath(), boxEncoderArgs(encoder)...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	fed := make(chan struct{})
	go func() {
		defer close(fed)
		defer stdin.Close()
		tick := time.NewTicker(time.Second / boxLiveFPS)
		defer tick.Stop()
		var last time.Time
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			}
			picture, at := pictures()
			if len(picture) == 0 || at.Equal(last) {
				continue
			}
			last = at
			if _, err := stdin.Write(picture); err != nil {
				return
			}
		}
	}()
	// An encoder that is listed but does not work can also just stay silent.
	silent := time.AfterFunc(6*time.Second, cancel)
	reader := newAccessUnitReader(NewAnnexBReader(stdout))
	got, before := false, time.Now()
	for {
		unit, readErr := reader.Next(ctx)
		if readErr != nil {
			err = readErr
			break
		}
		if !got {
			got = true
			silent.Stop()
		}
		now := time.Now()
		took := now.Sub(before)
		if took > time.Second {
			took = time.Second
		}
		out(unit, took)
		before = now
	}
	silent.Stop()
	cancel()
	<-fed
	_ = cmd.Wait()
	if !got {
		return fmt.Errorf("KVM_LIVE_UNAVAILABLE: %s gave no video: %v", encoder, err)
	}
	return nil
}

func latestCapture() ([]byte, time.Time) {
	captureStream.mu.Lock()
	defer captureStream.mu.Unlock()
	return captureStream.latest, captureStream.lastFrameAt
}

// run keeps the encoder going while somebody watches and the capture runs.
func (b *boxLive) run(ctx context.Context, track *webrtc.TrackLocalStaticSample) {
	encoders := boxEncoders()
	b.mu.Lock()
	if b.encoder != "" {
		encoders = []string{b.encoder}
	}
	b.mu.Unlock()
	for _, encoder := range encoders {
		first := true
		err := encodeBoxVideo(ctx, encoder, latestCapture, func(unit []byte, d time.Duration) {
			if first {
				first = false
				b.mu.Lock()
				b.encoder = encoder
				b.mu.Unlock()
			}
			_ = track.WriteSample(media.Sample{Data: unit, Duration: d})
		})
		if ctx.Err() != nil {
			return
		}
		if err == nil {
			break
		}
		log.Printf("[box-video] %v", err)
	}
	// The phones fall back to single pictures by themselves.
	b.closeAll()
}

func (b *boxLive) join(v *boxViewer) (*webrtc.TrackLocalStaticSample, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if boxLocked() { // under the same lock as closeAll, so nobody slips past the button
		return nil, errBoxLocked
	}
	if len(b.viewers) >= boxLiveMaxViewers {
		return nil, errors.New("KVM_LIVE_BUSY: too many people watch this PC")
	}
	if b.stop == nil {
		track, err := webrtc.NewTrackLocalStaticSample(h264RTPCodecCapability(), "screen", "yaver-box")
		if err != nil {
			return nil, err
		}
		ctx, cancel := context.WithCancel(context.Background())
		b.track, b.stop = track, cancel
		go b.run(ctx, track)
	}
	b.viewers[v] = true
	return b.track, nil
}

func (b *boxLive) leave(v *boxViewer) {
	v.once.Do(func() {
		b.mu.Lock()
		delete(b.viewers, v)
		if len(b.viewers) == 0 && b.stop != nil {
			b.stop()
			b.stop, b.track = nil, nil
		}
		b.mu.Unlock()
		_ = v.pc.Close()
	})
}

func (b *boxLive) closeAll() {
	b.mu.Lock()
	all := make([]*boxViewer, 0, len(b.viewers))
	for v := range b.viewers {
		all = append(all, v)
	}
	b.mu.Unlock()
	for _, v := range all {
		b.leave(v)
	}
}

// relayedBytes is what went through Cloudflare. A direct connection counts zero.
func (v *boxViewer) relayedBytes() uint64 {
	relayed := false
	for _, sender := range v.pc.GetSenders() {
		if dtls := sender.Transport(); dtls != nil && dtls.ICETransport() != nil {
			if pair, err := dtls.ICETransport().GetSelectedCandidatePair(); err == nil && pair != nil && pair.Remote != nil {
				relayed = pair.Remote.Typ == webrtc.ICECandidateTypeRelay
			}
		}
	}
	if !relayed {
		return 0
	}
	var sent uint64
	for _, stat := range v.pc.GetStats() {
		if t, ok := stat.(webrtc.TransportStats); ok {
			sent += t.BytesSent
		}
	}
	return sent
}

// report tells our server what was relayed and says whether more is allowed.
func (s *HTTPServer) reportBoxVideo(v *boxViewer) bool {
	total := v.relayedBytes()
	if total <= v.sent {
		return true
	}
	var reply struct {
		OK   bool    `json:"ok"`
		Left float64 `json:"left"`
	}
	if _, err := s.askBoxServer(map[string]any{"do": "use", "bytes": total - v.sent}, &reply); err != nil || !reply.OK {
		return true // counted next time
	}
	v.sent = total
	return reply.Left > 0
}

func (s *HTTPServer) watchBoxViewer(v *boxViewer) {
	tick := time.NewTicker(boxLiveCheckEvery)
	defer tick.Stop()
	for range tick.C {
		boxVideo.mu.Lock()
		here := boxVideo.viewers[v]
		boxVideo.mu.Unlock()
		if !here {
			return
		}
		ok := s.reportBoxVideo(v)
		if v.ticket != "" && !s.guests().allowed(v.ticket) {
			ok = false
		}
		if !ok || !captureStream.running() {
			boxVideo.leave(v)
			return
		}
	}
}

// handleBoxICE gives the phone the addresses it needs to find the box.
func (s *HTTPServer) handleBoxICE(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		jsonError(w, http.StatusMethodNotAllowed, "use GET")
		return
	}
	b := boxVideo
	b.iceMu.Lock()
	defer b.iceMu.Unlock()
	if b.ice == nil || time.Since(b.iceTime) > boxICEFresh {
		var reply map[string]any
		status, err := s.askBoxServer(map[string]any{"do": "ice"}, &reply)
		if err != nil || status != http.StatusOK {
			// Not remembered, so the next try asks again. Direct video still works.
			jsonReply(w, http.StatusOK, map[string]any{"ok": true, "iceServers": []any{map[string]any{"urls": []string{boxStunURL}}}, "relay": false})
			return
		}
		b.ice, b.iceTime = reply, time.Now()
		if limit, _ := reply["limit"].(bool); limit {
			b.iceTime = time.Now().Add(time.Minute - boxICEFresh) // a bought pack counts within a minute
		}
	}
	jsonReply(w, http.StatusOK, b.ice)
}

func (s *HTTPServer) handleBoxLive(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Offer string `json:"offer"`
	}
	if r.Method != http.MethodPost || json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&req) != nil || req.Offer == "" {
		jsonError(w, http.StatusBadRequest, "use POST with an offer")
		return
	}
	if ffmpegPath() == "" {
		kvmFail(w, http.StatusServiceUnavailable, errors.New("KVM_LIVE_UNAVAILABLE: ffmpeg is missing"))
		return
	}
	if err := startPhysicalKVMCapture(r.Context()); err != nil {
		kvmFail(w, http.StatusServiceUnavailable, err)
		return
	}
	answer, err := s.answerBoxViewer(req.Offer, boxTicketOf(r), []webrtc.ICEServer{{URLs: []string{boxStunURL}}}, r)
	if err != nil {
		kvmFail(w, http.StatusConflict, err)
		return
	}
	jsonReply(w, http.StatusOK, map[string]any{"ok": true, "answer": answer})
}

// from is the request that asked, when there is one: a viewer who came from
// outside is remembered as such, so the end of a share ends its picture.
func (s *HTTPServer) answerBoxViewer(offer, ticket string, servers []webrtc.ICEServer, from ...*http.Request) (string, error) {
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{ICEServers: servers})
	if err != nil {
		return "", err
	}
	v := &boxViewer{pc: pc, ticket: ticket}
	if len(from) == 1 && from[0] != nil {
		if who, ok := boxRemoteOf(from[0]); ok {
			v.remote, v.share = true, who.share
		}
	}
	track, err := boxVideo.join(v)
	if err != nil {
		_ = pc.Close()
		return "", err
	}
	fail := func(err error) (string, error) {
		boxVideo.leave(v)
		return "", fmt.Errorf("KVM_LIVE_UNAVAILABLE: %w", err)
	}
	// A phone that never connects must not keep the encoder running.
	waiting := time.AfterFunc(20*time.Second, func() { boxVideo.leave(v) })
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		switch state {
		case webrtc.PeerConnectionStateConnected:
			waiting.Stop()
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			waiting.Stop()
			go boxVideo.leave(v)
		}
	})
	sender, err := pc.AddTrack(track)
	if err != nil {
		return fail(err)
	}
	go func() { // keeps the connection's own reports flowing
		buf := make([]byte, 1500)
		for {
			if _, _, err := sender.Read(buf); err != nil {
				return
			}
		}
	}()
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: offer}); err != nil {
		return fail(err)
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		return fail(err)
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(answer); err != nil {
		return fail(err)
	}
	select {
	case <-gathered:
	case <-time.After(3 * time.Second):
	}
	go s.watchBoxViewer(v)
	if v.share != "" {
		go s.watchBoxShareViewer(v)
	}
	return pc.LocalDescription().SDP, nil
}
