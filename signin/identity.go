package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Identity turns a bearer into a user id. Stage 1 asks the existing sign-in
// backend; when sign-in moves here (docs/BOX_REMOTE_PATH.md 5.6) this becomes
// a local session lookup behind the same interface.
type Identity interface {
	UserID(ctx context.Context, bearer string) (string, error)
}

var (
	// errNotSignedIn: the backend says this bearer is nobody.
	errNotSignedIn = errors.New("identity: not signed in")
	// errIdentityDown: we could not find out. Callers fail closed.
	errIdentityDown = errors.New("identity: sign-in backend unreachable")
)

const (
	identityTimeout  = 5 * time.Second
	identityCacheTTL = 30 * time.Second
	identityCacheMax = 20000
	identityBodyMax  = 64 << 10
)

// upstreamIdentity asks GET <base>/auth/validate with the caller's bearer.
// A yes is remembered for identityCacheTTL under the SHA-256 of the token; the
// raw token is never stored. A no is never remembered.
type upstreamIdentity struct {
	base   string
	client *http.Client
	ttl    time.Duration
	now    func() time.Time

	mu    sync.Mutex
	cache map[string]cachedUser
}

type cachedUser struct {
	userID string
	until  time.Time
}

func newUpstreamIdentity(base string) *upstreamIdentity {
	return &upstreamIdentity{
		base:   strings.TrimRight(base, "/"),
		client: &http.Client{Timeout: identityTimeout},
		ttl:    identityCacheTTL,
		now:    time.Now,
		cache:  map[string]cachedUser{},
	}
}

func tokenHash(bearer string) string {
	sum := sha256.Sum256([]byte(bearer))
	return hex.EncodeToString(sum[:])
}

func (u *upstreamIdentity) UserID(ctx context.Context, bearer string) (string, error) {
	if bearer == "" {
		return "", errNotSignedIn
	}
	key := tokenHash(bearer)
	now := u.now()
	u.mu.Lock()
	if c, ok := u.cache[key]; ok && now.Before(c.until) {
		u.mu.Unlock()
		return c.userID, nil
	}
	u.mu.Unlock()

	ctx, cancel := context.WithTimeout(ctx, u.client.Timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.base+"/auth/validate", nil)
	if err != nil {
		return "", errIdentityDown
	}
	req.Header.Set("Authorization", "Bearer "+bearer)
	resp, err := u.client.Do(req)
	if err != nil {
		return "", errIdentityDown
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, identityBodyMax))
	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return "", errNotSignedIn
	case resp.StatusCode != http.StatusOK:
		return "", fmt.Errorf("%w: status %d", errIdentityDown, resp.StatusCode)
	}
	var body struct {
		User struct {
			UserID string `json:"userId"`
		} `json:"user"`
	}
	if err := json.Unmarshal(raw, &body); err != nil || body.User.UserID == "" {
		// A 200 without a user id is not a sign-in. Never guess one.
		return "", fmt.Errorf("%w: answer has no user id", errIdentityDown)
	}
	u.mu.Lock()
	if len(u.cache) >= identityCacheMax {
		for k, c := range u.cache {
			if !now.Before(c.until) {
				delete(u.cache, k)
			}
		}
		if len(u.cache) >= identityCacheMax {
			u.cache = map[string]cachedUser{}
		}
	}
	u.cache[key] = cachedUser{userID: body.User.UserID, until: now.Add(u.ttl)}
	u.mu.Unlock()
	return body.User.UserID, nil
}
