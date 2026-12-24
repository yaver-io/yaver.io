package main

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"strings"
)

// A Yaver Box has no screen to show its pairing code. While it waits for an
// owner, the agent leaves the code in a private file for the Bluetooth setup
// service on the same box (hardware/yaver-box). Ordinary installs write nothing.
func boxSetupPath() (string, error) {
	dir, err := ConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "box-setup.json"), nil
}

func offerBoxSetup(code string, port int) {
	if !isYaverBox() {
		return
	}
	path, err := boxSetupPath()
	if err != nil {
		log.Printf("[box] setup file: %v", err)
		return
	}
	keys, err := LoadOrGenerateKeys()
	if err != nil {
		log.Printf("[box] setup keys: %v", err)
		return
	}
	raw, err := json.Marshal(map[string]any{"code": code, "publicKey": keys.PublicKeyBase64(), "port": port})
	if err == nil {
		err = os.WriteFile(path, raw, 0o600)
	}
	if err != nil {
		log.Printf("[box] setup file: %v", err)
	}
}

func closeBoxSetup() {
	if path, err := boxSetupPath(); err == nil {
		_ = os.Remove(path)
	}
}

func isYaverBox() bool { return strings.TrimSpace(os.Getenv("YAVER_BOX")) == "1" }
