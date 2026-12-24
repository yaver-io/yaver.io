package main

import (
	"context"
	"testing"
)

func TestBoxConnectsAgainOnlyWhenTheWayOutChanges(t *testing.T) {
	rm := newRelayManager(context.Background(), "device", "token", "127.0.0.1:18080", "", "")
	again := 0
	rm.registerAttemptCancel("relay.example.com:4433", func() { again++ })
	last := ""
	for _, step := range []struct {
		gateway, port string
		want          int
	}{
		{"192.168.1.1", "eth0", 0}, // start
		{"192.168.1.1", "eth0", 0}, // same
		{"", "", 0},                // gap
		{"192.168.8.1", "usb0", 1}, // SIM takes over
		{"", "", 1},                // gap
		{"192.168.1.1", "eth0", 2}, // home internet is back
	} {
		last = rm.wayOutNow(last, func() (string, string) { return step.gateway, step.port })
		if again != step.want {
			t.Fatalf("%s: connected again %d times, want %d", step.port, again, step.want)
		}
	}
}
