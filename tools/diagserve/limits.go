package main

import (
	"math"
	"net/http"
	"net/netip"
	"strconv"
	"sync"
	"time"
)

// 对外入口的限额。Tailscale 入口看不到真实来源，全部请求共用一份。
const (
	requestBurst       = 120
	requestEvery       = 200 * time.Millisecond
	reportBurst        = 30
	reportEvery        = 2 * time.Second
	downloadsPerSource = 3
	downloadsTotal     = 8
	downloadRetry      = 10 * time.Second
	maxSources         = 4096
)

type publicLimits struct {
	requests, reports *rateLimiter

	mu    sync.Mutex
	total int
	perIP map[netip.Addr]int
}

func newPublicLimits() *publicLimits {
	return &publicLimits{requests: newRateLimiter(requestBurst, requestEvery), reports: newRateLimiter(reportBurst, reportEvery), perIP: map[netip.Addr]int{}}
}

func (l *publicLimits) download(src netip.Addr) (release func(), ok bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.total >= downloadsTotal || l.perIP[src] >= downloadsPerSource {
		return nil, false
	}
	l.total++
	l.perIP[src]++
	return func() {
		l.mu.Lock()
		defer l.mu.Unlock()
		l.total--
		if l.perIP[src]--; l.perIP[src] == 0 {
			delete(l.perIP, src)
		}
	}, true
}

// rateLimiter 按来源地址限速：每 every 恢复一次，最多攒 burst 次。
// 只记「恢复到满额的时刻」，早于现在的条目等于没有记录，可以随时清掉。
type rateLimiter struct {
	burst int
	every time.Duration
	mu    sync.Mutex
	m     map[netip.Addr]time.Time
}

func newRateLimiter(burst int, every time.Duration) *rateLimiter {
	return &rateLimiter{burst: burst, every: every, m: map[netip.Addr]time.Time{}}
}

// take 放行时返回 0，否则返回还需等待的时间。
func (l *rateLimiter) take(src netip.Addr, now time.Time) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	full, known := l.m[src]
	if full.Before(now) {
		full = now
	}
	next := full.Add(l.every)
	if wait := next.Sub(now) - time.Duration(l.burst)*l.every; wait > 0 {
		return wait
	}
	if !known && len(l.m) >= maxSources {
		l.evict(now)
	}
	l.m[src] = next
	return 0
}

// evict 清掉已恢复满额的来源；仍然满就去掉最快恢复的一个。
func (l *rateLimiter) evict(now time.Time) {
	var soonest netip.Addr
	var at time.Time
	for k, v := range l.m {
		if !v.After(now) {
			delete(l.m, k)
		} else if !soonest.IsValid() || v.Before(at) {
			soonest, at = k, v
		}
	}
	if len(l.m) >= maxSources {
		delete(l.m, soonest)
	}
}

func tooMany(w http.ResponseWriter, wait time.Duration) {
	w.Header().Set("Retry-After", strconv.Itoa(max(1, int(math.Ceil(wait.Seconds())))))
	gateError(w, http.StatusTooManyRequests, "too_many_requests", "请求过于频繁，请稍后再试")
}
