package main

// Sealing a tunnel token to one box.
//
// Only the box that holds the X25519 private key can open it; this service
// cannot read back what it queued. Standard library only:
//
//	eph      = fresh X25519 key pair
//	shared   = X25519(eph.private, boxPublic)
//	key      = HKDF-SHA256(secret=shared, salt=eph.public||boxPublic,
//	                       info="yaver-box-seal-v1", 32 bytes)
//	sealed   = b64url( 0x01 || eph.public(32) || nonce(12) || AES-256-GCM(key, nonce, plain, aad=boxId) )
//
// The box id is bound as additional data, so a sealed token moved to another
// box's queue does not open. The box side must implement openSealed exactly.

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"errors"
)

const (
	sealVersion = 0x01
	sealInfo    = "yaver-box-seal-v1"
)

var errSeal = errors.New("seal: cannot open")

func sealKey(shared, ephPub, boxPub []byte) (cipher.AEAD, error) {
	salt := append(append([]byte{}, ephPub...), boxPub...)
	key, err := hkdf.Key(sha256.New, shared, salt, sealInfo, 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func sealTo(boxPublic []byte, boxID string, plain []byte) (string, error) {
	pub, err := ecdh.X25519().NewPublicKey(boxPublic)
	if err != nil {
		return "", err
	}
	eph, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return "", err
	}
	shared, err := eph.ECDH(pub)
	if err != nil {
		return "", err
	}
	aead, err := sealKey(shared, eph.PublicKey().Bytes(), boxPublic)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	out := []byte{sealVersion}
	out = append(out, eph.PublicKey().Bytes()...)
	out = append(out, nonce...)
	out = aead.Seal(out, nonce, plain, []byte(boxID))
	return b64.EncodeToString(out), nil
}

// openSealed is what the box does. Here it is the reference and the test.
func openSealed(boxPrivate *ecdh.PrivateKey, boxID, sealed string) ([]byte, error) {
	raw, err := b64.DecodeString(sealed)
	if err != nil || len(raw) < 1+32+12+16 || raw[0] != sealVersion {
		return nil, errSeal
	}
	ephPub, err := ecdh.X25519().NewPublicKey(raw[1:33])
	if err != nil {
		return nil, errSeal
	}
	shared, err := boxPrivate.ECDH(ephPub)
	if err != nil {
		return nil, errSeal
	}
	aead, err := sealKey(shared, raw[1:33], boxPrivate.PublicKey().Bytes())
	if err != nil {
		return nil, errSeal
	}
	plain, err := aead.Open(nil, raw[33:45], raw[45:], []byte(boxID))
	if err != nil {
		return nil, errSeal
	}
	return plain, nil
}
