package main

import (
	"fmt"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"
)

// maxTrackedIPs 限制每个服务记住的来源数，防止海量来源撑大内存。
const maxTrackedIPs = 4096

type limits struct {
	Total int     // 总并发
	PerIP int     // 单 IP 并发
	Rate  float64 // 单 IP 每秒补充的新建额度
	Burst int     // 单 IP 新建额度上限
}

func (l limits) String() string {
	return fmt.Sprintf("%d/%d/%s/%d", l.Total, l.PerIP, strconv.FormatFloat(l.Rate, 'g', -1, 64), l.Burst)
}

func parseLimits(s string) (limits, error) {
	parts := strings.Split(s, "/")
	bad := fmt.Errorf("限额格式应为 总并发/单IP并发/每秒新建/突发，四项都大于 0，收到 %q", s)
	if len(parts) != 4 {
		return limits{}, bad
	}
	total, e1 := strconv.Atoi(parts[0])
	perIP, e2 := strconv.Atoi(parts[1])
	rate, e3 := strconv.ParseFloat(parts[2], 64)
	burst, e4 := strconv.Atoi(parts[3])
	// rate 用「不大于 0 就拒绝」的写法，NaN 也会落进来。
	if e1 != nil || e2 != nil || e3 != nil || e4 != nil || total <= 0 || perIP <= 0 || !(rate > 0) || rate > 1e6 || burst <= 0 {
		return limits{}, bad
	}
	return limits{total, perIP, rate, burst}, nil
}

type ipState struct {
	active int
	tokens float64
	last   time.Time
}

type limiter struct {
	mu     sync.Mutex
	lim    limits
	active int
	ips    map[netip.Addr]*ipState
	now    func() time.Time
}

func newLimiter(l limits) *limiter {
	return &limiter{lim: l, ips: map[netip.Addr]*ipState{}, now: time.Now}
}

func (l *limiter) refill(st *ipState, now time.Time) {
	st.tokens = min(float64(l.lim.Burst), st.tokens+now.Sub(st.last).Seconds()*l.lim.Rate)
	st.last = now
}

// acquire 申请一个名额。release 为 nil 时表示被拒，reason 是固定的分类词。
func (l *limiter) acquire(ip netip.Addr) (release func(), reason string) {
	ip = ip.Unmap()
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	st := l.ips[ip]
	if st == nil {
		if len(l.ips) >= maxTrackedIPs {
			for k, v := range l.ips {
				if l.refill(v, now); v.active == 0 && v.tokens >= float64(l.lim.Burst) {
					delete(l.ips, k)
				}
			}
			if len(l.ips) >= maxTrackedIPs {
				return nil, "too_many_sources"
			}
		}
		st = &ipState{tokens: float64(l.lim.Burst), last: now}
		l.ips[ip] = st
	}
	l.refill(st, now)
	switch {
	case st.tokens < 1:
		return nil, "ip_rate"
	case st.active >= l.lim.PerIP:
		return nil, "ip_concurrency"
	case l.active >= l.lim.Total:
		return nil, "service_full"
	}
	st.tokens--
	st.active++
	l.active++
	var once sync.Once
	return func() {
		once.Do(func() {
			l.mu.Lock()
			defer l.mu.Unlock()
			st.active--
			l.active--
		})
	}, ""
}
