package main

// auth_recover.go — remote-triggered auth recovery for the
// "agent is up but unauthenticated, dev is outside the LAN"
// case. The scenario:
//
//   1. Mac mini loses auth (session expired, reboot, whatever).
//   2. Dev is at a cafe, can't SSH in.
//   3. Mobile app notices every request returns 401.
//   4. Mobile app hits an UNAUTHENTICATED "recover" endpoint
//      with a pre-shared bootstrap secret.
//   5. Agent either starts a pair window (mobile forwards its
//      own token) or a device-code flow (mobile opens the
//      OAuth URL for the dev to sign in fresh).
//   6. Within minutes the agent has a valid token again,
//      over the existing relay, no SSH.
//
// The bootstrap secret is set once during install via
// `yaver config set bootstrap-secret <value>`. The hash sits
// in config.json. Raw secret is stored only in the mobile
// app's keychain (or in the dev's password manager). If the
// dev loses both, they're back to SSH — which is the correct
// failure mode.
//
// Rate-limited to 1 attempt per 5 seconds per IP so an
// attacker who knows the URL can't brute-force the secret.
//
// Connectivity requirement: this endpoint is auth-free, but
// the mobile app still has to REACH it. The three supported
// transports — Tailscale overlay, Cloudflare Tunnel, or the
// yaver relay — all run independently of the agent's Convex
// auth token and keep working while the token is stale. The
// mobile side caches the relay URL + tunnel host + Tailscale
// IPs in its device registry, so "agent up, auth down" still
// has a live path as long as one of those transports is wired.

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// RecoveryRequest is the POST body for /auth/recover.
type RecoveryRequest struct {
	// Secret is the optional pre-shared bootstrap secret. If
	// set, compared against the hash stored in
	// Config.BootstrapSecretHash. Either this OR a Bearer
	// Authorization header (host-token mode) must be present.
	Secret string `json:"secret"`
	// Mode picks the recovery path:
	//   "pair"        — start a 10-minute pair window and
	//                   return the pair code. Follow-up: the
	//                   caller POSTs their already-authed
	//                   token to /auth/pair/submit?code=...
	//   "device-code" — start a fresh Convex device-code flow
	//                   and return the user-code + URL for a
	//                   browser OAuth roundtrip.
	Mode string `json:"mode"`
}

// RecoveryResponse is the per-mode return shape.
type RecoveryResponse struct {
	OK            bool   `json:"ok"`
	Mode          string `json:"mode"`
	PairCode      string `json:"pairCode,omitempty"`
	PairSubmitURL string `json:"pairSubmitUrl,omitempty"`
	DeviceCodeURL string `json:"deviceCodeUrl,omitempty"`
	UserCode      string `json:"userCode,omitempty"`
	ExpiresAt     string `json:"expiresAt,omitempty"`
	RecoveryID    string `json:"recovery_id,omitempty"`
	WaitToken     string `json:"wait_token,omitempty"`
	NextAction    string `json:"next_action,omitempty"`
	State         string `json:"state,omitempty"`
}

// applyRecoveredAuthToken persists a newly recovered auth token and updates
// in-memory state so the running daemon can recover without requiring manual
// intervention from the user. Two load-bearing responsibilities beyond
// writing the token:
//
//  1. Re-resolve ownership. The recovered bearer may belong to a
//     *different* user than whoever provisioned the agent — e.g. the
//     developer signed out, signed back in with a different OAuth
//     provider, or had their session force-rotated. If we leave
//     s.ownerUserID pointing at the old identity, every subsequent
//     request from the new session trips the "token belongs to a
//     different user" check in auth() (httpserver.go ~L1583, 1590) and
//     the daemon looks completely dead to the app even though the
//     token itself is valid. We re-validate the new token against
//     Convex and rebind s.ownerUserID to whatever it actually maps to
//     before any request can race in.
//
//  2. Flush the token cache. auth() caches token→userID decisions in
//     s.tokenCache for the life of the process. After reauth the old
//     bearer may still be in there with its now-stale userID or a removed
//     delegation decision. Leaving those entries behind can re-admit a
//     revoked session or route the wrong isolation slot.
//     A full Range+Delete is the safe thing — the cache is small and
//     the next request repopulates whatever it needs.
//
// validateRecoveredTokenFn is the seam that lets unit tests stub out the
// pre-persist Convex validation in applyRecoveredAuthToken. Production
// path delegates to ValidateTokenUser (real HTTP). Tests swap it for a
// no-Convex stub so the recovery handler can exercise its persistence
// branch without standing up a fake Convex.
var validateRecoveredTokenFn = ValidateTokenUser

func applyRecoveredAuthToken(token, convexURL string, s *HTTPServer) {
	cfg, _ := LoadConfig()
	if cfg == nil {
		cfg = &Config{}
	}
	resolvedConvex := strings.TrimSpace(convexURL)
	if resolvedConvex == "" {
		resolvedConvex = strings.TrimSpace(cfg.ConvexSiteURL)
	}
	if resolvedConvex == "" {
		resolvedConvex = defaultConvexSiteURL
	}

	// Pre-validate the incoming token against Convex BEFORE we
	// persist it. The previous flow saved unconditionally and then
	// validated — a recovery push from a mobile client whose own
	// session had gone stale (e.g. user signed out + back in
	// elsewhere, or just hit Reclaim repeatedly with a token Convex
	// already deleted) would overwrite the agent's prior working
	// token with the stale one, leaving the agent in a permanent
	// auth-expired state that no further mobile push could fix
	// because each push re-installs the same dead token. With this
	// guard, a recovery push that doesn't validate is rejected and
	// the existing token (if any) is preserved.
	uid, validateErr := validateRecoveredTokenFn(resolvedConvex, token)
	if validateErr != nil || strings.TrimSpace(uid) == "" {
		log.Printf("[auth-recover] rejecting incoming token: validation against Convex failed (%v) — keeping existing token", validateErr)
		if s != nil {
			s.authExpired.Store(true)
		}
		return
	}

	cfg.ConvexSiteURL = resolvedConvex
	_ = SetAuthToken(cfg, token)

	if s != nil {
		s.token = token
		s.authExpired.Store(false)
		if s.taskMgr != nil {
			s.taskMgr.AuthToken = token
			s.taskMgr.ConvexURL = cfg.ConvexSiteURL
		}
		// Bind ownership using the validated user id from the
		// pre-flight ValidateTokenUser call above.
		s.ownerUserID = strings.TrimSpace(uid)
		// Invalidate cached token→user decisions so stale bearers
		// (old owner or removed delegation verdicts) can't
		// short-circuit past the fresh Convex validation.
		s.tokenCache.Range(func(k, _ interface{}) bool {
			s.tokenCache.Delete(k)
			return true
		})
		// Nudge the heartbeat loop so Convex sees needsAuth=false within
		// ~100 ms of recovery instead of waiting up to a full 30 s tick.
		// Without this kick, the web dashboard's reauthDevice flow reads
		// stale needsAuth=true on its 2.5 s post-success refresh and the
		// "needs auth" pill stays up even after the agent has actually
		// recovered — which is exactly the symptom we hit on
		// yaver-test-ephemeral after `direct` recovery.
		s.TriggerHeartbeat()
	}
}

// handleAuthReloadFromDisk lets a sibling local process (typically a fresh
// `yaver auth` run) nudge the running daemon to re-read its on-disk token
// after writing it. Without this nudge, an out-of-process auth run leaves the
// daemon's in-memory s.token / s.authExpired state stale until the next 5-min
// heartbeat tick — `yaver primary status` then races the heartbeat and
// reports "expired" even though disk already holds a fresh token.
//
// Loopback-only. The handler reads the token + Convex URL straight from
// config.json and adopts them directly into s.token / s.taskMgr.AuthToken /
// s.ownerUserID, clears s.authExpired, flushes s.tokenCache, and kicks the
// heartbeat. We deliberately do NOT pre-validate against Convex here — that's
// what the regular /auth/recover guard is for, where the token comes from an
// untrusted mobile push. The token here was just written to disk by the same
// `yaver auth` invocation that already validated it; a second Convex round-trip
// flakes on rate limits + replica lag and (in the worst case we hit on
// yaver-test-ephemeral) rejects a perfectly good fresh token because the
// previous heartbeat with the OLD token poisoned a per-IP rate window. The
// next heartbeat tick is the authoritative liveness check; if the disk token
// is genuinely bad, that tick will flip authExpired back on and Convex
// will surface the truth.
func (s *HTTPServer) handleAuthReloadFromDisk(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	peer := clientIP(r)
	ip := net.ParseIP(peer)
	if ip == nil || !ip.IsLoopback() {
		http.Error(w, "loopback only", http.StatusForbidden)
		return
	}
	cfg, err := LoadConfig()
	if err != nil || cfg == nil {
		http.Error(w, "load config failed", http.StatusInternalServerError)
		return
	}
	// On a box "loopback" proves nothing: its tunnel connects from 127.0.0.1
	// (box_grant.go). The caller shows it can read the box's own config file,
	// which the box's own sign-in command can and a request from outside cannot.
	if isYaverBox() && !secretEqual(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), strings.TrimSpace(cfg.AuthToken)) {
		http.Error(w, "on a box this needs the box's own sign-in", http.StatusForbidden)
		return
	}
	token := strings.TrimSpace(cfg.AuthToken)
	if token == "" {
		http.Error(w, "no auth token on disk", http.StatusBadRequest)
		return
	}
	convexURL := strings.TrimSpace(cfg.ConvexSiteURL)
	if convexURL == "" {
		convexURL = defaultConvexSiteURL
	}
	if s != nil {
		s.token = token
		s.authExpired.Store(false)
		if s.taskMgr != nil {
			s.taskMgr.AuthToken = token
			s.taskMgr.ConvexURL = convexURL
		}
		// Best-effort owner rebind. The disk token was just minted by
		// finalizeAuthConfig which already called ValidateToken
		// successfully; we try to re-resolve here for cache cleanliness
		// but a Convex hiccup at this exact moment is non-fatal — the
		// next heartbeat will refresh ownerUserID anyway.
		if uid, verr := ValidateTokenUser(convexURL, token); verr == nil && strings.TrimSpace(uid) != "" {
			s.ownerUserID = strings.TrimSpace(uid)
		}
		// Invalidate cached token→user decisions so stale bearers
		// (removed delegation verdicts) can't short-circuit
		// past the new owner identity.
		s.tokenCache.Range(func(k, _ interface{}) bool {
			s.tokenCache.Delete(k)
			return true
		})
		// Kick heartbeat so Convex sees needsAuth=false within ~100 ms
		// instead of waiting for the next 5-min tick.
		s.TriggerHeartbeat()
	}
	jsonReply(w, http.StatusOK, map[string]interface{}{
		"ok":             true,
		"lifecycleState": string(s.lifecycleInfo().State),
	})
}

// completePairRecoveryInBackground waits for a recovery-initiated pairing
// session to receive a token, then persists it so the daemon actually exits
// the degraded auth-expired state.
func completePairRecoveryInBackground(session *pairingSession, recovery *recoverySession, s *HTTPServer) {
	if session == nil {
		return
	}
	if recovery != nil {
		updateRecoverySession(recovery.ID, func(rs *recoverySession) {
			rs.State = "awaiting_pair_submit"
			rs.NextAction = "submit-pair-code"
			rs.PairCode = session.Code
		})
	}
	select {
	case <-session.done:
		pairingMu.Lock()
		active := activePairing
		var token, convexURL string
		if active != nil && active.Code == session.Code {
			token = strings.TrimSpace(active.ReceivedToken)
			convexURL = strings.TrimSpace(active.ReceivedURL)
		}
		pairingMu.Unlock()
		if token == "" {
			if recovery != nil {
				updateRecoverySession(recovery.ID, func(rs *recoverySession) {
					if rs.State != "recovered" {
						rs.State = "failed"
						rs.NextAction = ""
						rs.LastError = "pair session closed before a token was submitted"
					}
				})
			}
			return
		}
		if recovery != nil {
			updateRecoverySession(recovery.ID, func(rs *recoverySession) {
				rs.State = "applying_token"
				rs.NextAction = ""
				rs.LastError = ""
			})
		}
		applyRecoveredAuthToken(token, convexURL, s)
		if recovery != nil {
			updateRecoverySession(recovery.ID, func(rs *recoverySession) {
				rs.State = "recovered"
				rs.NextAction = ""
				rs.LastError = ""
			})
		}
	case <-time.After(time.Until(session.ExpiresAt) + 5*time.Second):
		if recovery != nil {
			updateRecoverySession(recovery.ID, func(rs *recoverySession) {
				if rs.State != "recovered" {
					rs.State = "expired"
					rs.NextAction = ""
					rs.LastError = "pair session expired"
				}
			})
		}
		return
	}
}

// recoveryRateLimiter tracks last-attempt timestamps per
// client IP so a rapid attacker can't hammer the endpoint.
type recoveryRateLimiter struct {
	mu       sync.Mutex
	attempts map[string]time.Time
}

var recoveryLimiter = &recoveryRateLimiter{attempts: map[string]time.Time{}}
var verifyHostTokenFn = verifyHostToken
var requestDeviceCodeFn = requestDeviceCode
var reportRecoveryEventFn = reportRecoveryEvent

// SetBootstrapSecret stores the hash of a newly-minted
// bootstrap secret into config.json. Called from
// `yaver config set bootstrap-secret <value>`.
func SetBootstrapSecret(secret string) error {
	cfg, err := LoadConfig()
	if err != nil || cfg == nil {
		cfg = &Config{}
	}
	if secret == "" {
		cfg.BootstrapSecretHash = ""
		return SaveConfig(cfg)
	}
	sum := sha256.Sum256([]byte(secret))
	cfg.BootstrapSecretHash = hex.EncodeToString(sum[:])
	return SaveConfig(cfg)
}

// verifyBootstrapSecret returns true if the supplied plaintext
// matches the stored hash. Constant-time comparison so a
// timing attack can't leak byte positions.
func verifyBootstrapSecret(plaintext string) bool {
	cfg, err := LoadConfig()
	if err != nil || cfg == nil || cfg.BootstrapSecretHash == "" {
		return false
	}
	sum := sha256.Sum256([]byte(plaintext))
	want := cfg.BootstrapSecretHash
	got := hex.EncodeToString(sum[:])
	return subtle.ConstantTimeCompare([]byte(want), []byte(got)) == 1
}

// rateLimitRecover checks whether a given IP is allowed to
// make another recovery attempt. 5-second cooldown.
func (r *recoveryRateLimiter) allow(ip string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now()
	if last, ok := r.attempts[ip]; ok && now.Sub(last) < 5*time.Second {
		return false
	}
	r.attempts[ip] = now
	// Garbage-collect old entries opportunistically so the
	// map doesn't grow unbounded under real attack.
	if len(r.attempts) > 512 {
		cutoff := now.Add(-10 * time.Minute)
		for k, v := range r.attempts {
			if v.Before(cutoff) {
				delete(r.attempts, k)
			}
		}
	}
	return true
}

func (r *recoveryRateLimiter) reset() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.attempts = map[string]time.Time{}
}

func reportRecoveryEvent(s *HTTPServer, stage string, details map[string]interface{}) {
	log.Printf("[RECOVER] %s %+v", stage, details)
	if s == nil || strings.TrimSpace(s.convexURL) == "" || strings.TrimSpace(s.token) == "" {
		return
	}
	go ReportSecurityEvent(s.convexURL, s.token, "auth_recover_"+stage, details)
}

// --- HTTP ---------------------------------------------------------------

// handleAuthRecover is the unauthenticated recovery endpoint.
// Registered in httpserver.go at /auth/recover WITHOUT the
// auth() middleware — that's the whole point.
func (s *HTTPServer) handleAuthRecover(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		jsonError(w, http.StatusMethodNotAllowed, "use POST")
		return
	}
	// Rate-limit key. Default clientIP() reads only r.RemoteAddr —
	// for relay-tunneled traffic that's always 127.0.0.1 (the relay
	// terminates TCP locally and proxies to the agent on loopback),
	// so EVERY relay client across mobile / web / CLI shares ONE
	// bucket. Honor X-Forwarded-For when present so each remote
	// client gets its own 5s window. Spoofing X-FF doesn't reduce
	// other clients' budgets — the attacker just lands in their own
	// bucket — so trusting it for rate-limit keying is safe even
	// without verifying the proxy.
	ip := clientIP(r)
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		// X-FF is a comma-separated chain "client, proxy1, proxy2"; the
		// leftmost entry is the original client. Use it.
		if comma := strings.IndexByte(xff, ','); comma > 0 {
			ip = strings.TrimSpace(xff[:comma])
		} else {
			ip = xff
		}
	}
	if !recoveryLimiter.allow(ip) {
		reportRecoveryEventFn(s, "rate_limited", map[string]interface{}{"ip": ip})
		jsonError(w, http.StatusTooManyRequests, "too many recovery attempts — wait 5 seconds")
		return
	}
	cfg, _ := LoadConfig()
	ingress := classifyRecoveryIngress(r, cfg)
	if !ingress.Allowed {
		reportRecoveryEventFn(s, "blocked_public_ingress", map[string]interface{}{"ip": ip, "reason": ingress.Reason})
		jsonError(w, http.StatusForbidden, ingress.Reason)
		return
	}

	// Determine auth mode up front. This used to happen below the
	// healthy-agent guard, but that meant a host-authed caller
	// (provably the owner) could not proactively recover until the
	// heartbeat loop noticed the 401 and flipped authExpired. With
	// the order swapped, host-token mode is allowed anytime; only
	// shared-secret mode still requires authExpired to be set, which
	// keeps random-LAN attempts gated behind a real failure signal.
	//
	// Two ways to authenticate this call:
	//   1. host-token mode (preferred): the caller presents their
	//      own Convex Bearer token. We ask Convex who owns the
	//      hardware fingerprint of *this* machine and only allow
	//      the request if the caller IS that owner. Means there
	//      is nothing to remember — only the original host can
	//      remote-reauth their own box.
	//   2. shared-secret mode (legacy / no-prior-pairing): the
	//      caller presents the pre-shared bootstrap secret that
	//      was set up at install time.
	authedAsHost := false
	authMethod := "bootstrap_secret"
	if bearer := extractBearerToken(r); bearer != "" {
		if ok, hostErr := verifyHostTokenFn(bearer); hostErr == nil && ok {
			authedAsHost = true
			authMethod = "host_token"
		}
	}
	if s != nil && strings.TrimSpace(s.token) != "" && !s.authExpired.Load() && !authedAsHost {
		reportRecoveryEventFn(s, "rejected_healthy", map[string]interface{}{"ip": ip})
		jsonError(w, http.StatusConflict, "agent auth is healthy; recovery is not allowed")
		return
	}

	var body RecoveryRequest
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		jsonError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	if !authedAsHost {
		if body.Secret == "" {
			reportRecoveryEventFn(s, "missing_proof", map[string]interface{}{"ip": ip, "mode": body.Mode})
			jsonError(w, http.StatusUnauthorized, "host token or bootstrap secret required")
			return
		}
		if !verifyBootstrapSecret(body.Secret) {
			reportRecoveryEventFn(s, "invalid_secret", map[string]interface{}{"ip": ip, "mode": body.Mode})
			jsonError(w, http.StatusForbidden, "invalid bootstrap secret")
			return
		}
	}
	if body.Mode == "" {
		body.Mode = "pair"
	}
	if body.Mode == "device-code" && !authedAsHost {
		reportRecoveryEventFn(s, "device_code_rejected", map[string]interface{}{"ip": ip, "authMethod": authMethod})
		jsonError(w, http.StatusForbidden, "device-code recovery requires verified host authentication")
		return
	}
	if body.Mode == "direct" && !authedAsHost {
		// `direct` hands the caller's Bearer straight to the agent as its
		// new token. That's only safe when the caller is already
		// authenticated as the host — the bootstrap-secret path runs off a
		// low-entropy shared secret and can't bootstrap a full session.
		reportRecoveryEventFn(s, "direct_rejected", map[string]interface{}{"ip": ip, "authMethod": authMethod})
		jsonError(w, http.StatusForbidden, "direct recovery requires verified host authentication")
		return
	}

	switch body.Mode {
	case "direct":
		// The caller already proved ownership via verifyHostToken above,
		// and they're also already authenticated against Convex as the
		// host. Just persist their bearer as our new token — no pair
		// dance, no device-code OAuth round-trip. Used by the web
		// dashboard, where the user is logged into yaver.io and just
		// wants to hand their existing session down to a headless box
		// that lost its own.
		convexURL := ""
		if cfg != nil {
			convexURL = cfg.ConvexSiteURL
		}
		if convexURL == "" {
			convexURL = defaultConvexSiteURL
		}
		bearer := extractBearerToken(r)
		applyRecoveredAuthToken(bearer, convexURL, s)
		reportRecoveryEventFn(s, "direct_applied", map[string]interface{}{
			"ip":         ip,
			"authMethod": authMethod,
			"transport":  ingress.Transport,
		})
		jsonReply(w, http.StatusOK, RecoveryResponse{
			OK:   true,
			Mode: "direct",
		})

	case "pair":
		recovery, err := newRecoverySession("pair", "submit-pair-code", authMethod, 10*time.Minute)
		if err != nil {
			jsonError(w, http.StatusInternalServerError, "create recovery session: "+err.Error())
			return
		}
		session := activePairingSnapshot()
		reused := session != nil && strings.TrimSpace(session.ReceivedToken) == ""
		if !reused {
			session, err = StartPairingSession(10 * time.Minute)
			if err != nil {
				jsonError(w, http.StatusInternalServerError, err.Error())
				return
			}
		}
		// Publish the state transition before returning the recovery
		// credentials. The client is allowed to poll immediately; leaving
		// this update to the waiter goroutine creates a race where the POST
		// says awaiting_pair_submit but the first status response says started.
		updateRecoverySession(recovery.ID, func(rs *recoverySession) {
			rs.State = "awaiting_pair_submit"
			rs.NextAction = "submit-pair-code"
			rs.PairCode = session.Code
		})
		recovery.State = "awaiting_pair_submit"
		recovery.NextAction = "submit-pair-code"
		recovery.PairCode = session.Code
		go completePairRecoveryInBackground(session, recovery, s)
		resp := RecoveryResponse{
			OK:            true,
			Mode:          "pair",
			PairCode:      session.Code,
			PairSubmitURL: fmt.Sprintf("/auth/pair/submit?code=%s", session.Code),
			ExpiresAt:     session.ExpiresAt.UTC().Format(time.RFC3339),
			RecoveryID:    recovery.ID,
			WaitToken:     recovery.WaitToken,
			NextAction:    "submit-pair-code",
			State:         "awaiting_pair_submit",
		}
		reportRecoveryEventFn(s, "pair_started", map[string]interface{}{
			"ip":         ip,
			"authMethod": authMethod,
			"transport":  ingress.Transport,
			"reused":     reused,
		})
		jsonReply(w, http.StatusOK, resp)

	case "device-code":
		// Kick off a Convex device-code flow and return the
		// user-code + URL so the caller can complete OAuth
		// in a browser with whichever provider they prefer
		// (Apple / Google / Microsoft — all live behind the
		// same yaver.io/auth/device page).
		convexURL := defaultConvexSiteURL
		if cfg != nil && strings.TrimSpace(cfg.ConvexSiteURL) != "" {
			convexURL = strings.TrimSpace(cfg.ConvexSiteURL)
		}
		dc, err := requestDeviceCodeFn(convexURL)
		if err != nil {
			jsonError(w, http.StatusBadGateway, "device-code request failed: "+err.Error())
			return
		}
		recovery, err := newRecoverySession("device-code", "open-browser", authMethod, 15*time.Minute)
		if err != nil {
			jsonError(w, http.StatusInternalServerError, "create recovery session: "+err.Error())
			return
		}
		recovery.BrowserURL = "https://yaver.io/auth/device?code=" + dc.UserCode
		recovery.UserCode = dc.UserCode
		updateRecoverySession(recovery.ID, func(rs *recoverySession) {
			rs.State = "awaiting_browser_oauth"
			rs.NextAction = "open-browser"
			rs.BrowserURL = "https://yaver.io/auth/device?code=" + dc.UserCode
			rs.UserCode = dc.UserCode
			rs.ExpiresAt = time.UnixMilli(dc.ExpiresAt)
		})
		// Start a background goroutine that polls Convex for
		// the token and writes it to config on success. The
		// caller doesn't need to hang — it can poll
		// /auth/pair/info or the existing /agent/status to
		// know when auth is live again.
		go completeDeviceCodeInBackground(convexURL, dc.DeviceCode, recovery, s)

		resp := RecoveryResponse{
			OK:            true,
			Mode:          "device-code",
			DeviceCodeURL: "https://yaver.io/auth/device?code=" + dc.UserCode,
			UserCode:      dc.UserCode,
			ExpiresAt:     time.UnixMilli(dc.ExpiresAt).UTC().Format(time.RFC3339),
			RecoveryID:    recovery.ID,
			WaitToken:     recovery.WaitToken,
			NextAction:    "open-browser",
			State:         "awaiting_browser_oauth",
		}
		reportRecoveryEventFn(s, "device_code_started", map[string]interface{}{"ip": ip, "authMethod": authMethod, "transport": ingress.Transport})
		jsonReply(w, http.StatusOK, resp)

	default:
		reportRecoveryEventFn(s, "invalid_mode", map[string]interface{}{"ip": ip, "mode": body.Mode, "authMethod": authMethod})
		jsonError(w, http.StatusBadRequest, "mode must be 'direct', 'pair', or 'device-code'")
	}
}

func (s *HTTPServer) handleAuthRecoverSession(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		jsonError(w, http.StatusMethodNotAllowed, "use GET")
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	waitToken := strings.TrimSpace(r.URL.Query().Get("wait_token"))
	if id == "" || waitToken == "" {
		jsonError(w, http.StatusBadRequest, "id and wait_token are required")
		return
	}
	sess, err := recoverySessionStatus(id, waitToken)
	if err != nil {
		jsonError(w, http.StatusNotFound, "no recovery session matches the supplied credentials")
		return
	}
	jsonReply(w, http.StatusOK, recoverySessionPayload(sess))
}

// extractBearerToken pulls a Bearer token out of the
// Authorization header, returning "" if absent or malformed.
func extractBearerToken(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if !strings.HasPrefix(h, "Bearer ") {
		return ""
	}
	return strings.TrimSpace(h[7:])
}

// verifyHostToken asks Convex whether the bearer token belongs
// to the original host of this machine. The check is:
//
//	convex /devices/owner-by-hardware
//	  Bearer <caller token>
//	  body  {hardwareId: <our hardware fingerprint>}
//
// Convex authenticates the bearer to a userId and looks up the
// device by stable hardware fingerprint. The reply is a simple
// {isOwner: bool}. We allow the recovery action only when the
// caller is the registered owner. The agent might be in
// bootstrap mode (no token of its own) — that's fine, the
// hardware ID is local and Convex doesn't need our token to
// answer the lookup.
func verifyHostToken(bearer string) (bool, error) {
	cfg, _ := LoadConfig()
	convexURL := defaultConvexSiteURL
	if cfg != nil && cfg.ConvexSiteURL != "" {
		convexURL = cfg.ConvexSiteURL
	}
	hwid := HardwareID()
	if hwid == "" {
		return false, fmt.Errorf("no hardware id")
	}
	payload := fmt.Sprintf(`{"hardwareId":%q}`, hwid)
	req, err := http.NewRequest("POST", convexURL+"/devices/owner-by-hardware", strings.NewReader(payload))
	if err != nil {
		return false, err
	}
	req.Header.Set("Authorization", "Bearer "+bearer)
	req.Header.Set("Content-Type", "application/json")
	resp, err := httpClient.Do(req)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var result struct {
		OK      bool `json:"ok"`
		IsOwner bool `json:"isOwner"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return false, err
	}
	return result.OK && result.IsOwner, nil
}

// requestDeviceCode is a thin wrapper around the existing
// /auth/device-code Convex endpoint. Shared with runDeviceCodeAuth
// via the same payload shape.
func requestDeviceCode(convexURL string) (*deviceCodeResponse, error) {
	payload, _ := json.Marshal(buildDeviceCodeRequest())
	resp, err := httpClient.Post(convexURL+"/auth/device-code", "application/json", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var dc deviceCodeResponse
	if err := json.NewDecoder(resp.Body).Decode(&dc); err != nil {
		return nil, err
	}
	return &dc, nil
}

// completeDeviceCodeInBackground polls Convex until the user
// finishes the browser OAuth flow, then writes the token to
// config. On success, the agent picks up the new token on the
// next request through the auth cache.
func completeDeviceCodeInBackground(convexURL, deviceCode string, recovery *recoverySession, s *HTTPServer) {
	deadline := time.Now().Add(15 * time.Minute)
	for time.Now().Before(deadline) {
		token, done, err := pollDeviceCode(convexURL, deviceCode)
		if err != nil {
			if recovery != nil {
				updateRecoverySession(recovery.ID, func(rs *recoverySession) {
					if rs.State != "recovered" {
						rs.State = "awaiting_browser_oauth"
						rs.LastError = ""
					}
				})
			}
			time.Sleep(5 * time.Second)
			continue
		}
		if done && token != "" {
			if recovery != nil {
				updateRecoverySession(recovery.ID, func(rs *recoverySession) {
					rs.State = "applying_token"
					rs.NextAction = ""
					rs.LastError = ""
				})
			}
			applyRecoveredAuthToken(token, convexURL, s)
			if recovery != nil {
				updateRecoverySession(recovery.ID, func(rs *recoverySession) {
					rs.State = "recovered"
					rs.NextAction = ""
					rs.LastError = ""
				})
			}
			return
		}
		if done {
			if recovery != nil {
				updateRecoverySession(recovery.ID, func(rs *recoverySession) {
					rs.State = "expired"
					rs.NextAction = ""
					rs.LastError = "device-code flow expired"
				})
			}
			return // expired
		}
		time.Sleep(5 * time.Second)
	}
	if recovery != nil {
		updateRecoverySession(recovery.ID, func(rs *recoverySession) {
			if rs.State != "recovered" {
				rs.State = "expired"
				rs.NextAction = ""
				rs.LastError = "device-code flow timed out"
			}
		})
	}
}

// --- CLI ---------------------------------------------------------------

// runConfigBootstrapSecret is the `yaver config set
// bootstrap-secret <value>` path. Wired from config_cmd.go
// (or runConfig in main.go if that's where the dispatcher
// lives).
func runConfigBootstrapSecret(args []string) {
	if len(args) == 0 {
		cfg, _ := LoadConfig()
		if cfg == nil || cfg.BootstrapSecretHash == "" {
			fmt.Println("(no bootstrap secret set — `yaver config set bootstrap-secret <value>` to create one)")
			return
		}
		fmt.Printf("bootstrap-secret: configured (hash=%s…)\n", cfg.BootstrapSecretHash[:12])
		return
	}
	if args[0] == "clear" || args[0] == "unset" {
		_ = SetBootstrapSecret("")
		fmt.Println("✓ bootstrap secret cleared")
		return
	}
	if err := SetBootstrapSecret(args[0]); err != nil {
		fmt.Println("error:", err)
		return
	}
	fmt.Println("✓ bootstrap secret saved")
	fmt.Println("  Store this somewhere safe (password manager, mobile keychain).")
	fmt.Println("  If the agent ever loses auth, POST to /auth/recover with this secret")
	fmt.Println("  from the mobile app to trigger a new pair or device-code flow.")
}

// handleAuthStatus answers "am I signed in, and if not, why?" — a
// cheap, unauthenticated probe used by `yaver status`, the mobile
// app's connection panel, and health dashboards. Leaks nothing
// secret: authentication state is already advertised in the clear on
// the bootstrap beacon, and the user ID / email is behind auth().
//
// Response:
//
//	{ authenticated: bool, reason?: "revoked" | "grace_expired" | "no_token" | "never_validated",
//	  since?: <unix ms>, bootstrap: bool }
//
// bootstrap=true means the agent is still in pre-pair mode (never
// signed in yet). authenticated=false with reason=revoked means the
// user needs to run `yaver auth` — that's the actionable signal for
// the red status line + mobile re-pair banner.
func (s *HTTPServer) handleAuthStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	cfg, _ := LoadConfig()
	bootstrap := cfg == nil || strings.TrimSpace(cfg.AuthToken) == ""
	authed := !bootstrap && !s.authExpired.Load()
	reason := ""
	if bootstrap {
		reason = "no_token"
	} else if s.authExpired.Load() {
		// The heartbeat loop sets authExpired after TWO things: a 401
		// from Convex AND a failed RefreshToken retry. So this is the
		// "not a transient blip" path — either the session was
		// revoked from the dashboard or we're past the 1-year grace
		// window. The UI should prompt re-auth.
		reason = "revoked"
	}
	resp := map[string]interface{}{
		"authenticated": authed,
		"bootstrap":     bootstrap,
	}
	if reason != "" {
		resp["reason"] = reason
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}
