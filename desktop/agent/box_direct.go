package main

// box_direct.go lets the owner's phone use this box when the box has no internet,
// for example on the box's own Wi-Fi. Nothing here asks our server.
//
// While both are online the phone gives the box its public key (the owner's normal
// sign-in protects that step). Later the two make the same secret from the phone's
// key and the box's own key, and the phone proves with it that every request is
// its own. The secret is never sent, so listening on the Wi-Fi does not give it
// away. The box's own Wi-Fi speaks plain HTTP: what the phone sends (typed text,
// clicks) is encrypted here, pictures and answers are not.
//
//	POST /box/direct/open {phone, nonce}      -> {sid, nonce, proof}
//	Authorization: YaverBox <sid>.<n>.<mac>   every later request, n must be new
//	GET /capture/frame.jpg?ybd=<sid>.frame.<pass>   pictures only
//
// Such a request reaches the box's own routes (boxDirectMay) and nothing else.
// Guests are not part of this: their ticket needs our server.

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha512"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/curve25519"
	"golang.org/x/crypto/nacl/secretbox"
)

const (
	boxDirectScheme      = "YaverBox "
	boxDirectParam       = "ybd"
	boxDirectLabel       = "yaver-box-direct-v1"
	boxDirectIdle        = 3 * time.Minute
	boxDirectLife        = 12 * time.Hour
	boxDirectMaxPhones   = 8
	boxDirectPerPhone    = 4
	boxDirectMaxSessions = 24
	boxDirectMaxBody     = 1 << 20
	boxHotspotAddress    = "10.42.0.1"
)

var boxDirectID = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

// boxDirectMay is the full list of what a phone may reach this way.
func boxDirectMay(method, path string) bool {
	switch path {
	case "/kvm/firmware": // needs the internet, and is never urgent
		return false
	case "/capture/frame.jpg", "/box/network", "/box/direct/ping", "/box/direct/close":
		return true
	case "/box/direct/phones": // adding a phone needs the owner's sign-in
		return method == http.MethodGet || method == http.MethodDelete
	}
	return strings.HasPrefix(path, "/kvm/")
}

type boxDirectPhone struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	PublicKey string `json:"publicKey"`
	AddedAt   int64  `json:"addedAt"`
}

type boxDirectSaved struct {
	Owner  string           `json:"owner"`
	Phones []boxDirectPhone `json:"phones"`
}

type boxDirectSession struct {
	phone    string
	macKey   [32]byte
	sealKey  [32]byte
	opened   time.Time
	used     time.Time
	top      uint64 // highest request number seen
	seenBits uint64 // the 64 numbers up to top
}

// fresh says whether request number n was never used in this session.
func (s *boxDirectSession) fresh(n uint64) bool {
	if n == 0 {
		return false
	}
	if n > s.top {
		if n-s.top >= 64 {
			s.seenBits = 0
		} else {
			s.seenBits <<= n - s.top
		}
		s.seenBits |= 1
		s.top = n
		return true
	}
	back := s.top - n
	if back >= 64 || s.seenBits&(1<<back) != 0 {
		return false
	}
	s.seenBits |= 1 << back
	return true
}

type boxDirect struct {
	mu       sync.Mutex
	file     string
	sessions map[string]*boxDirectSession
	now      func() time.Time
	keys     func() (*DeviceKeys, error)
	owned    func() bool   // the box has an owner right now
	owner    func() string // "" or "offline" when the box could not ask yet
	deviceID func() string
}

type boxDirectVia struct{}

type boxDirectWho struct{ phone, sid string }

// boxDirectPhoneOf is the phone that made this request the direct way, or "".
func boxDirectPhoneOf(r *http.Request) string {
	who, _ := r.Context().Value(boxDirectVia{}).(boxDirectWho)
	return who.phone
}

func (s *HTTPServer) direct() *boxDirect {
	s.boxDirectOnce.Do(func() {
		if s.boxDirectState == nil {
			s.boxDirectState = &boxDirect{}
		}
		d := s.boxDirectState
		if d.now == nil {
			d.now = time.Now
		}
		if d.keys == nil {
			d.keys = LoadOrGenerateKeys
		}
		if d.owned == nil {
			d.owned = func() bool {
				cfg, err := LoadConfig()
				return err == nil && strings.TrimSpace(cfg.AuthToken) != ""
			}
		}
		if d.owner == nil {
			d.owner = func() string { return s.ownerUserID }
		}
		if d.deviceID == nil {
			d.deviceID = func() string { return s.deviceID }
		}
	})
	return s.boxDirectState
}

func boxDirectPath() (string, error) {
	dir, err := ConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "box-direct.json"), nil
}

// forgetBoxDirectPhones runs when the box loses its owner.
func forgetBoxDirectPhones() {
	if path, err := boxDirectPath(); err == nil {
		_ = os.Remove(path)
	}
}

func (d *boxDirect) path() (string, error) {
	if d.file != "" {
		return d.file, nil
	}
	return boxDirectPath()
}

// load gives the phones of the present owner. Phones of an earlier owner, or of
// a box without an owner, count as none.
func (d *boxDirect) load() boxDirectSaved {
	var saved boxDirectSaved
	path, err := d.path()
	if err != nil {
		return saved
	}
	raw, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(raw, &saved) != nil || saved.Owner == "" || !d.owned() {
		return boxDirectSaved{}
	}
	if now := d.owner(); now != "" && now != "offline" && now != saved.Owner {
		return boxDirectSaved{}
	}
	return saved
}

func (d *boxDirect) save(saved boxDirectSaved) error {
	path, err := d.path()
	if err != nil {
		return err
	}
	raw, _ := json.Marshal(saved)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(path+".tmp", raw, 0o600); err != nil {
		return err
	}
	return os.Rename(path+".tmp", path)
}

func boxDirectMAC(key []byte, text string) []byte {
	m := hmac.New(sha512.New, key)
	m.Write([]byte(text))
	return m.Sum(nil)[:32]
}

func boxDirectText(raw []byte) string { return base64.RawURLEncoding.EncodeToString(raw) }

// boxDirectSame compares two secrets without telling by its timing where they differ.
func boxDirectSame(got, want []byte) bool {
	return len(got) > 0 && len(got) == len(want) && subtle.ConstantTimeCompare(got, want) == 1
}

func boxDirectFramePass(macKey []byte, sid string) string {
	return boxDirectText(boxDirectMAC(macKey, "frame|"+sid)[:18])
}

func boxDirectRandom(n int) (string, error) {
	raw := make([]byte, n)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return boxDirectText(raw), nil
}

// boxDirectKeys makes the two keys of one session. The box's id and both fresh
// numbers are part of them, so they fit this box and this session only.
func boxDirectKeys(shared []byte, deviceID, phoneID, phoneNonce, boxNonce string) (mac, seal [32]byte) {
	about := "|" + deviceID + "|" + phoneID + "|" + phoneNonce + "|" + boxNonce
	copy(mac[:], boxDirectMAC(shared, boxDirectLabel+"|mac"+about))
	copy(seal[:], boxDirectMAC(shared, boxDirectLabel+"|seal"+about))
	return mac, seal
}

type boxDirectRefusal struct {
	status int
	code   string
	text   string
}

func (e *boxDirectRefusal) Error() string { return e.code + ": " + e.text }

func boxDirectNo(status int, code, text string) *boxDirectRefusal {
	return &boxDirectRefusal{status: status, code: code, text: text}
}

var (
	errBoxDirectUnknown = boxDirectNo(http.StatusForbidden, "BOX_PHONE_UNKNOWN", "this box does not know this phone; open the PC once while both are online")
	errBoxDirectSession = boxDirectNo(http.StatusUnauthorized, "BOX_DIRECT_SESSION", "connect to the box again")
	errBoxDirectProof   = boxDirectNo(http.StatusUnauthorized, "BOX_DIRECT_REFUSED", "the box did not accept this request")
)

// open starts a session for a phone the box knows. Anyone may ask; only the
// phone that holds the key can use what comes back.
func (d *boxDirect) open(phoneID, phoneNonce string) (map[string]any, error) {
	if !boxDirectID.MatchString(phoneID) || !boxDirectID.MatchString(phoneNonce) {
		return nil, errBoxDirectUnknown
	}
	var phone *boxDirectPhone
	saved := d.load()
	for i := range saved.Phones {
		if subtle.ConstantTimeCompare([]byte(saved.Phones[i].ID), []byte(phoneID)) == 1 {
			phone = &saved.Phones[i]
		}
	}
	if phone == nil {
		return nil, errBoxDirectUnknown
	}
	theirs, err := base64.StdEncoding.DecodeString(phone.PublicKey)
	if err != nil || len(theirs) != 32 {
		return nil, errBoxDirectUnknown
	}
	keys, err := d.keys()
	if err != nil {
		return nil, boxDirectNo(http.StatusServiceUnavailable, "BOX_STARTING", "the box is still starting")
	}
	shared, err := curve25519.X25519(keys.PrivateKey[:], theirs)
	if err != nil {
		return nil, errBoxDirectUnknown
	}
	sid, err1 := boxDirectRandom(12)
	boxNonce, err2 := boxDirectRandom(16)
	if err1 != nil || err2 != nil {
		return nil, boxDirectNo(http.StatusServiceUnavailable, "BOX_STARTING", "the box is still starting")
	}
	now := d.now()
	sess := &boxDirectSession{phone: phoneID, opened: now, used: now}
	sess.macKey, sess.sealKey = boxDirectKeys(shared, d.deviceID(), phoneID, phoneNonce, boxNonce)

	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sessions == nil {
		d.sessions = map[string]*boxDirectSession{}
	}
	d.sweep(now)
	d.makeRoom(phoneID)
	d.sessions[sid] = sess
	return map[string]any{
		"ok": true, "sid": sid, "nonce": boxNonce, "deviceId": d.deviceID(),
		"proof":       boxDirectText(boxDirectMAC(sess.macKey[:], "box|"+sid)),
		"idleSeconds": int(boxDirectIdle / time.Second),
	}, nil
}

func (d *boxDirect) sweep(now time.Time) {
	for sid, s := range d.sessions {
		if now.Sub(s.used) > boxDirectIdle || now.Sub(s.opened) > boxDirectLife {
			delete(d.sessions, sid)
		}
	}
}

// makeRoom drops the oldest sessions, first of this phone, then of anyone.
func (d *boxDirect) makeRoom(phoneID string) {
	oldest := func(only string) string {
		best := ""
		for sid, s := range d.sessions {
			if (only == "" || s.phone == only) && (best == "" || s.opened.Before(d.sessions[best].opened)) {
				best = sid
			}
		}
		return best
	}
	count := func(only string) (n int) {
		for _, s := range d.sessions {
			if s.phone == only {
				n++
			}
		}
		return n
	}
	for count(phoneID) >= boxDirectPerPhone {
		delete(d.sessions, oldest(phoneID))
	}
	for len(d.sessions) >= boxDirectMaxSessions {
		delete(d.sessions, oldest(""))
	}
}

// session finds a live session of a phone the box still knows.
func (d *boxDirect) session(sid string) (*boxDirectSession, error) {
	now := d.now()
	d.sweep(now)
	sess := d.sessions[sid]
	if sess == nil {
		return nil, errBoxDirectSession
	}
	return sess, nil
}

// check proves one request. body is what arrived; the answer is what the route
// may read (the opened text when the phone sealed it).
func (d *boxDirect) check(cred, method, target string, sealed bool, body []byte) (phone string, plain []byte, err error) {
	parts := strings.Split(cred, ".")
	if len(parts) != 3 {
		return "", nil, errBoxDirectProof
	}
	n, numErr := strconv.ParseUint(parts[1], 10, 64)
	got, macErr := base64.RawURLEncoding.DecodeString(parts[2])
	if numErr != nil || macErr != nil {
		return "", nil, errBoxDirectProof
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	sess, err := d.session(parts[0])
	if err != nil {
		return "", nil, err
	}
	sum := sha512.Sum512(body)
	want := boxDirectMAC(sess.macKey[:], "req|"+method+"|"+target+"|"+parts[1]+"|"+hex.EncodeToString(sum[:]))
	if !boxDirectSame(got, want) {
		return "", nil, errBoxDirectProof
	}
	if !sess.fresh(n) {
		return "", nil, boxDirectNo(http.StatusUnauthorized, "BOX_DIRECT_REPLAY", "this request was already used")
	}
	plain = body
	if len(body) > 0 {
		// Typed text and clicks never cross the Wi-Fi in the clear.
		if !sealed {
			return "", nil, boxDirectNo(http.StatusBadRequest, "BOX_DIRECT_UNSEALED", "update the Yaver app")
		}
		raw, decErr := base64.StdEncoding.DecodeString(string(body))
		if decErr != nil || len(raw) < 24+secretbox.Overhead {
			return "", nil, errBoxDirectProof
		}
		var nonce [24]byte
		copy(nonce[:], raw[:24])
		opened, ok := secretbox.Open(nil, raw[24:], &nonce, &sess.sealKey)
		if !ok {
			return "", nil, errBoxDirectProof
		}
		plain = opened
	}
	sess.used = d.now()
	return sess.phone, plain, nil
}

// checkFrame lets the picture viewer, which cannot sign, fetch pictures while
// the session lives. The pass opens nothing but GET /capture/frame.jpg.
func (d *boxDirect) checkFrame(cred string) (string, error) {
	parts := strings.Split(cred, ".")
	if len(parts) != 3 || parts[1] != "frame" {
		return "", errBoxDirectProof
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	sess, err := d.session(parts[0])
	if err != nil {
		return "", err
	}
	if !boxDirectSame([]byte(parts[2]), []byte(boxDirectFramePass(sess.macKey[:], parts[0]))) {
		return "", errBoxDirectProof
	}
	return sess.phone, nil
}

func (d *boxDirect) closePhone(phoneID string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for sid, s := range d.sessions {
		if s.phone == phoneID {
			delete(d.sessions, sid)
		}
	}
}

func (d *boxDirect) closeSession(sid string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	delete(d.sessions, sid)
}

// enrol records a phone. The caller has checked the owner's sign-in.
func (d *boxDirect) enrol(phone boxDirectPhone) error {
	owner := d.owner()
	if owner == "" || owner == "offline" {
		return boxDirectNo(http.StatusServiceUnavailable, "BOX_OFFLINE", "the box must be online to add a phone")
	}
	key, err := base64.StdEncoding.DecodeString(phone.PublicKey)
	if !boxDirectID.MatchString(phone.ID) || err != nil || len(key) != 32 {
		return boxDirectNo(http.StatusBadRequest, "BOX_PHONE_INVALID", "update the Yaver app")
	}
	if len([]rune(phone.Name)) > 60 {
		phone.Name = string([]rune(phone.Name)[:60])
	}
	phone.AddedAt = d.now().Unix()
	saved := d.load()
	saved.Owner = owner
	kept := saved.Phones[:0]
	for _, p := range saved.Phones {
		if p.ID != phone.ID {
			kept = append(kept, p)
		}
	}
	if len(kept) >= boxDirectMaxPhones {
		return boxDirectNo(http.StatusConflict, "BOX_PHONES_FULL", "this box already knows 8 phones; remove one first")
	}
	saved.Phones = append(kept, phone)
	d.closePhone(phone.ID) // a new key ends what the old key opened
	return d.save(saved)
}

func (d *boxDirect) remove(phoneID string) error {
	saved := d.load()
	kept := saved.Phones[:0]
	for _, p := range saved.Phones {
		if p.ID != phoneID {
			kept = append(kept, p)
		}
	}
	saved.Phones = kept
	d.closePhone(phoneID)
	if saved.Owner == "" {
		return nil
	}
	return d.save(saved)
}

func boxDirectCredential(r *http.Request) (cred string, fromURL bool) {
	if h := r.Header.Get("Authorization"); strings.HasPrefix(h, boxDirectScheme) {
		return strings.TrimSpace(strings.TrimPrefix(h, boxDirectScheme)), false
	}
	if q := r.URL.Query().Get(boxDirectParam); q != "" {
		return q, true
	}
	return "", false
}

func boxDirectRefuse(w http.ResponseWriter, err error) {
	no, ok := err.(*boxDirectRefusal)
	if !ok {
		no = boxDirectNo(http.StatusInternalServerError, "BOX_DIRECT_FAILED", err.Error())
	}
	jsonReply(w, no.status, map[string]any{"ok": false, "code": no.code, "error": no.Error()})
}

// boxDirectRequest answers a request that came the direct way.
func (s *HTTPServer) boxDirectRequest(cred string, fromURL bool, next http.HandlerFunc, w http.ResponseWriter, r *http.Request) {
	if !isYaverBox() || !boxDirectMay(r.Method, r.URL.Path) {
		boxDirectRefuse(w, boxDirectNo(http.StatusForbidden, "BOX_DIRECT_NOT_ALLOWED", "this is not possible without the internet"))
		return
	}
	d := s.direct()
	var phone string
	if fromURL {
		if r.Method != http.MethodGet || r.URL.Path != "/capture/frame.jpg" {
			boxDirectRefuse(w, errBoxDirectProof)
			return
		}
		var err error
		if phone, err = d.checkFrame(cred); err != nil {
			boxDirectRefuse(w, err)
			return
		}
	} else {
		body, err := io.ReadAll(io.LimitReader(r.Body, boxDirectMaxBody+1))
		if err != nil || len(body) > boxDirectMaxBody {
			boxDirectRefuse(w, boxDirectNo(http.StatusRequestEntityTooLarge, "BOX_DIRECT_TOO_BIG", "too much at once"))
			return
		}
		var plain []byte
		if phone, plain, err = d.check(cred, r.Method, r.URL.RequestURI(), r.Header.Get("X-Yaver-Box-Sealed") == "1", body); err != nil {
			boxDirectRefuse(w, err)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(plain))
		r.ContentLength = int64(len(plain))
		r.Header.Del("X-Yaver-Box-Sealed")
	}
	r.Header.Del("Authorization")
	sid, _, _ := strings.Cut(cred, ".")
	next(w, r.WithContext(context.WithValue(r.Context(), boxDirectVia{}, boxDirectWho{phone: phone, sid: sid})))
}

// handleBoxDirectOpen needs no sign-in: what it returns is useless without the phone's key.
func (s *HTTPServer) handleBoxDirectOpen(w http.ResponseWriter, r *http.Request) {
	if !isYaverBox() {
		http.NotFound(w, r)
		return
	}
	var req struct {
		Phone string `json:"phone"`
		Nonce string `json:"nonce"`
	}
	if r.Method != http.MethodPost || json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req) != nil {
		boxDirectRefuse(w, errBoxDirectUnknown)
		return
	}
	reply, err := s.direct().open(req.Phone, req.Nonce)
	if err != nil {
		boxDirectRefuse(w, err)
		return
	}
	jsonReply(w, http.StatusOK, reply)
}

// handleBoxDirectSession: ping keeps a session alive, close ends it.
func (s *HTTPServer) handleBoxDirectSession(w http.ResponseWriter, r *http.Request) {
	if boxDirectPhoneOf(r) == "" {
		http.NotFound(w, r)
		return
	}
	if who, _ := r.Context().Value(boxDirectVia{}).(boxDirectWho); r.URL.Path == "/box/direct/close" {
		s.direct().closeSession(who.sid)
	}
	jsonReply(w, http.StatusOK, map[string]any{"ok": true})
}

// boxOwnAddresses are the addresses a phone may find this box at later.
func boxOwnAddresses(port int) []string {
	out := []string{net.JoinHostPort(boxHotspotAddress, strconv.Itoa(port))}
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		ipn, ok := a.(*net.IPNet)
		if !ok || ipn.IP.To4() == nil || ipn.IP.IsLoopback() || ipn.IP.IsLinkLocalUnicast() {
			continue
		}
		ip := ipn.IP.String()
		if ip == boxHotspotAddress || strings.HasPrefix(ip, "10.43.0.") { // 10.43 is the PC's side
			continue
		}
		out = append(out, net.JoinHostPort(ip, strconv.Itoa(port)))
	}
	sort.Strings(out[1:])
	return out
}

const (
	boxRemovedPhoneText  = "This phone can no longer use the box without internet. With internet and your sign-in it still can, and it is added again the next time it opens a PC while both are online."
	boxLastPhoneText     = "This is the only phone that can use the box without internet. Without it the box can be used only while it has internet, until a phone opens a PC again while both are online."
	boxLastPhoneGoneText = "No phone can use the box without internet now. The box works only while it has internet, until a phone opens a PC again while both are online."
)

// handleBoxDirectPhones: the phones that may use this box without the internet.
// GET lists them, DELETE ?id= removes one (the last one only with last=true),
// POST adds one and needs the owner's sign-in.
func (s *HTTPServer) handleBoxDirectPhones(w http.ResponseWriter, r *http.Request) {
	if !isYaverBox() {
		http.NotFound(w, r)
		return
	}
	d := s.direct()
	var removed map[string]any
	switch r.Method {
	case http.MethodGet:
	case http.MethodPost:
		if boxDirectPhoneOf(r) != "" { // boxDirectMay already refuses; said twice on purpose
			boxDirectRefuse(w, boxDirectNo(http.StatusForbidden, "BOX_DIRECT_NOT_ALLOWED", "adding a phone needs the internet"))
			return
		}
		var phone boxDirectPhone
		if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&phone) != nil {
			boxDirectRefuse(w, boxDirectNo(http.StatusBadRequest, "BOX_PHONE_INVALID", "update the Yaver app"))
			return
		}
		if err := d.enrol(phone); err != nil {
			boxDirectRefuse(w, err)
			return
		}
	case http.MethodDelete:
		id := r.URL.Query().Get("id")
		if !boxDirectID.MatchString(id) {
			boxDirectRefuse(w, boxDirectNo(http.StatusBadRequest, "BOX_PHONE_INVALID", "which phone?"))
			return
		}
		known := d.load().Phones
		found := false
		for _, p := range known {
			found = found || p.ID == id
		}
		if !found {
			boxDirectRefuse(w, boxDirectNo(http.StatusNotFound, "BOX_PHONE_UNKNOWN", "the box does not know this phone; nothing was removed"))
			return
		}
		// The last phone is the owner's only way in when the box has no
		// internet. It goes only when the request says it knows that. This is
		// not a yes to a question: it is the app showing the sentence below
		// before it asks again.
		last := r.URL.Query().Get("last")
		if len(known) == 1 && last != "true" && last != "1" {
			jsonReply(w, http.StatusConflict, map[string]any{
				"ok": false, "code": "BOX_LAST_PHONE", "last": true,
				"error": "BOX_LAST_PHONE: " + boxLastPhoneText + " Ask again with last=true to remove it.",
			})
			return
		}
		if err := d.remove(id); err != nil {
			boxDirectRefuse(w, err)
			return
		}
		removed = map[string]any{"id": id, "what": boxRemovedPhoneText}
		if len(known) == 1 {
			removed["what"] = boxLastPhoneGoneText
		}
		if boxDirectPhoneOf(r) == id {
			removed["what"] = removed["what"].(string) + " This phone is that phone: it is disconnected now."
		}
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	type shown struct {
		ID      string `json:"id"`
		Name    string `json:"name"`
		AddedAt int64  `json:"addedAt"`
		This    bool   `json:"thisPhone,omitempty"` // the phone that is asking, the direct way
	}
	phones := []shown{}
	asking := boxDirectPhoneOf(r)
	for _, p := range d.load().Phones {
		phones = append(phones, shown{p.ID, p.Name, p.AddedAt, asking != "" && p.ID == asking})
	}
	reply := map[string]any{"ok": true, "deviceId": s.deviceID, "phones": phones, "addresses": boxOwnAddresses(s.port)}
	if removed != nil {
		reply["removed"] = removed
	}
	if keys, err := d.keys(); err == nil {
		reply["boxPublicKey"] = keys.PublicKeyBase64()
	} else {
		reply["problem"] = fmt.Sprint(err)
	}
	jsonReply(w, http.StatusOK, reply)
}
