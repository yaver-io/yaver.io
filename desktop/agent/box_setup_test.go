package main

import (
	"os"
	"strings"
	"testing"
)

func TestBoxSetupFileOnlyOnABox(t *testing.T) {
	t.Setenv("YAVER_CONFIG_DIR", t.TempDir())
	path, err := boxSetupPath()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("YAVER_BOX", "")
	offerBoxSetup("ABC123", 18080)
	if _, err := os.Stat(path); err == nil {
		t.Fatal("a normal computer must not write its pairing code to disk")
	}
	t.Setenv("YAVER_BOX", "1")
	offerBoxSetup("ABC123", 18080)
	raw, err := os.ReadFile(path)
	info, statErr := os.Stat(path)
	if err != nil || statErr != nil || !strings.Contains(string(raw), "ABC123") || info.Mode().Perm() != 0o600 {
		t.Fatalf("setup file %q %v %v", raw, err, statErr)
	}
	closeBoxSetup()
	if _, err := os.Stat(path); err == nil {
		t.Fatal("the code must be removed once the box has an owner")
	}
}
