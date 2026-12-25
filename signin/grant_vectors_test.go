package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"flag"
	"os"
	"strings"
	"testing"
	"time"
)

// testdata/grant_vectors.json pins the grant encoding for every side: this
// service, the Worker (cloudflare/box-gate/test loads the same file) and, when
// it exists, the box. The file holds PUBLIC keys and signed examples only; the
// private keys that made it were thrown away, so it grants nothing.
//
// Regenerate (only when the encoding changes on purpose, with every verifier):
//
//	go test -run TestGrantVectors -update-vectors
var updateVectors = flag.Bool("update-vectors", false, "rewrite testdata/grant_vectors.json with fresh throwaway keys")

const vectorsPath = "testdata/grant_vectors.json"

type grantVector struct {
	Name  string `json:"name"`
	Token string `json:"token"`
	Now   int64  `json:"now"`
	Valid bool   `json:"valid"`
	Grant *Grant `json:"grant,omitempty"`
}

type grantVectors struct {
	Comment    string        `json:"comment"`
	Encoding   string        `json:"encoding"`
	Header     string        `json:"header"`
	SkewSecs   int64         `json:"skewSeconds"`
	MaxLife    int64         `json:"maxLifetimeSeconds"`
	PublicKeys []string      `json:"publicKeys"`
	Vectors    []grantVector `json:"vectors"`
}

func makeVectors(t *testing.T) grantVectors {
	t.Helper()
	oldPub, _, _ := ed25519.GenerateKey(rand.Reader) // the "previous" key of a rotation; signs nothing here
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	_, stranger, _ := ed25519.GenerateKey(rand.Reader)
	const issued = 1798000000
	owner := Grant{BoxID: "box-example-0001", Label: "0123456789abcdef0123456789abcdef", UserID: "user-owner", Role: "owner", ShareID: "",
		ClientKey: b64.EncodeToString(make([]byte, 32)), IssuedAt: issued, ExpiresAt: issued + 300}
	guest := owner
	guest.UserID, guest.Role, guest.ShareID = "user-guest <&> \u00e7", "guest", "fedcba9876543210fedcba9876543210"
	long := owner
	long.ExpiresAt = issued + 3600
	sign := func(k ed25519.PrivateKey, g Grant) string {
		tok, err := signGrant(k, g)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	ownerTok, guestTok := sign(priv, owner), sign(priv, guest)
	parts := strings.Split(ownerTok, ".")
	// The owner's signature under the guest's payload.
	swapped := "v1." + strings.Split(guestTok, ".")[1] + "." + parts[2]
	// Signed over the bare payload, without the domain prefix.
	payload, _ := json.Marshal(owner)
	bare := "v1." + b64.EncodeToString(payload) + "." + b64.EncodeToString(ed25519.Sign(priv, []byte(b64.EncodeToString(payload))))
	return grantVectors{
		Comment:  "Shared test vectors for the Yaver Box grant. Public keys and signed examples only; the signing keys were discarded. Made by signin/grant_vectors_test.go.",
		Encoding: `token = "v1." + b64url(payloadJSON) + "." + b64url(Ed25519(sign over ASCII "yaver-box-grant-v1." + b64url(payloadJSON))); b64url has no padding; times are unix seconds; valid when issuedAt - skewSeconds <= now < expiresAt and expiresAt - issuedAt <= maxLifetimeSeconds`,
		Header:   GrantHeader, SkewSecs: grantSkewSeconds, MaxLife: int64(grantLifetime / time.Second),
		PublicKeys: []string{b64.EncodeToString(oldPub), b64.EncodeToString(pub)},
		Vectors: []grantVector{
			{Name: "owner", Token: ownerTok, Now: issued + 10, Valid: true, Grant: &owner},
			{Name: "guest, with characters JSON escapes", Token: guestTok, Now: issued + 299, Valid: true, Grant: &guest},
			{Name: "owner, within the allowed clock difference before issuedAt", Token: ownerTok, Now: issued - grantSkewSeconds, Valid: true, Grant: &owner},
			{Name: "expired exactly at expiresAt", Token: ownerTok, Now: issued + 300, Valid: false},
			{Name: "used before it was issued", Token: ownerTok, Now: issued - grantSkewSeconds - 1, Valid: false},
			{Name: "payload changed, signature kept", Token: swapped, Now: issued + 10, Valid: false},
			{Name: "signed by a key that is not ours", Token: sign(stranger, owner), Now: issued + 10, Valid: false},
			{Name: "signed without the domain prefix", Token: bare, Now: issued + 10, Valid: false},
			{Name: "lifetime longer than allowed", Token: sign(priv, long), Now: issued + 10, Valid: false},
			{Name: "wrong version prefix", Token: "v2." + parts[1] + "." + parts[2], Now: issued + 10, Valid: false},
			{Name: "padded base64", Token: parts[0] + "." + parts[1] + "." + parts[2] + "==", Now: issued + 10, Valid: false},
		},
	}
}

func TestGrantVectors(t *testing.T) {
	if *updateVectors {
		raw, err := json.MarshalIndent(makeVectors(t), "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(vectorsPath, append(raw, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := os.ReadFile(vectorsPath)
	if err != nil {
		t.Fatalf("%v (make it with -update-vectors)", err)
	}
	var file grantVectors
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	if file.Header != GrantHeader || file.SkewSecs != grantSkewSeconds || file.MaxLife != int64(grantLifetime/time.Second) {
		t.Fatalf("the vectors were made for other constants: %+v", file)
	}
	var keys []ed25519.PublicKey
	for _, k := range file.PublicKeys {
		pub, err := decodeKey(k, ed25519.PublicKeySize)
		if err != nil {
			t.Fatal(err)
		}
		keys = append(keys, pub)
	}
	if len(keys) != 2 || len(file.Vectors) < 8 {
		t.Fatalf("%d keys and %d vectors", len(keys), len(file.Vectors))
	}
	valid := 0
	for _, v := range file.Vectors {
		g, err := verifyGrant(v.Token, keys, time.Unix(v.Now, 0))
		if (err == nil) != v.Valid {
			t.Errorf("%q: verify gave %v, vector says valid=%v", v.Name, err, v.Valid)
			continue
		}
		if !v.Valid {
			continue
		}
		valid++
		if g != *v.Grant {
			t.Errorf("%q: decoded %+v, vector says %+v", v.Name, g, *v.Grant)
		}
		// The encoder still writes these exact bytes: same fields, same order.
		payload, _ := json.Marshal(*v.Grant)
		if want := b64.EncodeToString(payload); strings.Split(v.Token, ".")[1] != want {
			t.Errorf("%q: today's encoder writes a different payload than the vector holds", v.Name)
		}
	}
	if valid < 3 {
		t.Fatalf("only %d valid vectors", valid)
	}
}

func TestGrantRoundTripAndTwoKeys(t *testing.T) {
	oldPub, oldPriv, _ := ed25519.GenerateKey(rand.Reader)
	newPub, newPriv, _ := ed25519.GenerateKey(rand.Reader)
	now := time.Unix(1798000000, 0)
	g := Grant{BoxID: "box-example-0001", Label: strings.Repeat("ab", 16), UserID: "u", Role: "owner", ClientKey: "k", IssuedAt: now.Unix(), ExpiresAt: now.Unix() + 300}
	for _, k := range []ed25519.PrivateKey{oldPriv, newPriv} { // during a rotation both verify
		tok, _ := signGrant(k, g)
		if got, err := verifyGrant(tok, []ed25519.PublicKey{oldPub, newPub}, now); err != nil || got != g {
			t.Fatalf("round trip: %+v, %v", got, err)
		}
	}
	tok, _ := signGrant(oldPriv, g)
	if _, err := verifyGrant(tok, []ed25519.PublicKey{newPub}, now); err == nil {
		t.Fatalf("a grant signed by a retired key verified")
	}
	if strings.ContainsAny(tok, "?&=/+ ") {
		t.Fatalf("the token is not header-safe: %q", tok)
	}
}
