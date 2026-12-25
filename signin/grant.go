package main

// The grant: the one thing that opens the way to a box from outside.
//
// ENCODING (canonical; cloudflare/box-gate and the box must match it, and
// testdata/grant_vectors.json pins it for all sides):
//
//	token   = "v1." + b64url(payload) + "." + b64url(signature)
//	payload = the UTF-8 JSON object, fields in this order:
//	          boxId, label, userId, role, shareId, clientKey, issuedAt, expiresAt
//	signed  = the ASCII bytes of  "yaver-box-grant-v1." + b64url(payload)
//	signature = Ed25519(signed), 64 bytes
//
// b64url is base64url WITHOUT padding. Times are unix seconds. A verifier
// checks the signature over the bytes it received and only then parses them;
// it never re-serialises the JSON. role is "owner" (shareId "") or "guest"
// (shareId set). clientKey is the app's X25519 public key, b64url.

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

const (
	grantVersion  = "v1"
	grantDomain   = "yaver-box-grant-v1."
	grantLifetime = 5 * time.Minute
	// GrantHeader carries the grant to the Worker and on to the box. A grant
	// never goes in a URL.
	GrantHeader = "X-Yaver-Box-Grant"
)

var b64 = base64.RawURLEncoding

type Grant struct {
	BoxID     string `json:"boxId"`
	Label     string `json:"label"`
	UserID    string `json:"userId"`
	Role      string `json:"role"`
	ShareID   string `json:"shareId"`
	ClientKey string `json:"clientKey"`
	IssuedAt  int64  `json:"issuedAt"`
	ExpiresAt int64  `json:"expiresAt"`
}

var errGrant = errors.New("grant: not valid")

func signGrant(key ed25519.PrivateKey, g Grant) (string, error) {
	payload, err := json.Marshal(g)
	if err != nil {
		return "", err
	}
	body := b64.EncodeToString(payload)
	sig := ed25519.Sign(key, []byte(grantDomain+body))
	return grantVersion + "." + body + "." + b64.EncodeToString(sig), nil
}

// verifyGrant checks signature (any of keys) and the time window. It is the
// reference for the box side; the service itself only signs.
func verifyGrant(token string, keys []ed25519.PublicKey, now time.Time) (Grant, error) {
	var g Grant
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] != grantVersion {
		return g, errGrant
	}
	sig, err := b64.DecodeString(parts[2])
	if err != nil || len(sig) != ed25519.SignatureSize {
		return g, errGrant
	}
	signed := []byte(grantDomain + parts[1])
	ok := false
	for _, k := range keys {
		if len(k) == ed25519.PublicKeySize && ed25519.Verify(k, signed, sig) {
			ok = true
			break
		}
	}
	if !ok {
		return g, errGrant
	}
	payload, err := b64.DecodeString(parts[1])
	if err != nil {
		return g, errGrant
	}
	if err := json.Unmarshal(payload, &g); err != nil {
		return Grant{}, errGrant
	}
	t := now.Unix()
	if t < g.IssuedAt-grantSkewSeconds || t >= g.ExpiresAt {
		return Grant{}, errGrant
	}
	if g.ExpiresAt-g.IssuedAt > int64(grantLifetime/time.Second) {
		return Grant{}, errGrant
	}
	return g, nil
}

const grantSkewSeconds = 30
