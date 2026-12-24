package main

// box_uplink.go keeps a box reachable when home internet stops and the SIM takes
// over, or the other way round. NetworkManager moves the traffic; an open link to
// our server would still wait up to two minutes on the old, dead way out.

import (
	"context"
	"log"
	"time"
)

// followWayOut looks every 5 seconds which way out the box uses.
func (rm *relayManager) followWayOut(ctx context.Context, wayOut func() (gateway, port string)) {
	last := ""
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for {
		last = rm.wayOutNow(last, wayOut)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// wayOutNow connects again at once when the way out changed. No way out at all
// changes nothing: the next one that appears is compared with the last that worked.
func (rm *relayManager) wayOutNow(last string, wayOut func() (gateway, port string)) string {
	gateway, port := wayOut()
	if port == "" {
		return last
	}
	now := port + " " + gateway
	if last != "" && now != last {
		log.Printf("[box] internet now goes out by %s, connecting again", port)
		rm.attemptCancelsMu.Lock()
		for _, cancel := range rm.attemptCancels {
			cancel()
		}
		rm.attemptCancelsMu.Unlock()
	}
	return now
}
