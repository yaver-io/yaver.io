package main

import (
	"sync"
	"time"
)

// limiter is a token bucket per caller. Bounded: when the table is full the
// oldest-idle half is dropped, so it cannot grow without limit.
type limiter struct {
	mu     sync.Mutex
	burst  float64
	every  time.Duration // one more request allowed per this long
	max    int
	bucket map[string]*bucket
}

type bucket struct {
	left float64
	at   time.Time
}

func newLimiter(burst int, every time.Duration) *limiter {
	return &limiter{burst: float64(burst), every: every, max: 50000, bucket: map[string]*bucket{}}
}

func (l *limiter) allow(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, ok := l.bucket[key]
	if !ok {
		if len(l.bucket) >= l.max {
			l.sweep(now)
		}
		b = &bucket{left: l.burst, at: now}
		l.bucket[key] = b
	}
	if gone := now.Sub(b.at); gone > 0 && l.every > 0 {
		b.left += float64(gone) / float64(l.every)
		if b.left > l.burst {
			b.left = l.burst
		}
		b.at = now
	}
	if b.left < 1 {
		return false
	}
	b.left--
	return true
}

func (l *limiter) sweep(now time.Time) {
	full := time.Duration(l.burst) * l.every
	for k, b := range l.bucket {
		if now.Sub(b.at) >= full {
			delete(l.bucket, k)
		}
	}
	if len(l.bucket) >= l.max { // all busy: drop arbitrarily rather than grow
		n := 0
		for k := range l.bucket {
			delete(l.bucket, k)
			if n++; n >= l.max/2 {
				break
			}
		}
	}
}
