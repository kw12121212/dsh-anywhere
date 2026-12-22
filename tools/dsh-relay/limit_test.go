package main

import (
	"net/netip"
	"testing"
	"time"
)

func TestLimiter(t *testing.T) {
	now := time.Unix(1000, 0)
	mk := func(l limits) *limiter { x := newLimiter(l); x.now = func() time.Time { return now }; return x }
	a, b := netip.MustParseAddr("203.0.113.1"), netip.MustParseAddr("203.0.113.2")

	l := mk(limits{Total: 3, PerIP: 2, Rate: 1, Burst: 100})
	r1, _ := l.acquire(a)
	l.acquire(a)
	if r, why := l.acquire(a); r != nil || why != "ip_concurrency" {
		t.Errorf("单 IP 并发: %q", why)
	}
	if r, _ := l.acquire(b); r == nil {
		t.Error("其他来源不应受影响")
	}
	if r, why := l.acquire(b); r != nil || why != "service_full" {
		t.Errorf("总并发: %q", why)
	}
	r1()
	r1() // 重复释放不能多还名额
	if r, _ := l.acquire(a); r == nil {
		t.Error("释放后应能再次获得")
	}
	if r, _ := l.acquire(a); r != nil {
		t.Error("重复释放多还了名额")
	}

	l = mk(limits{Total: 100, PerIP: 100, Rate: 2, Burst: 3})
	for range 3 {
		l.acquire(a)
	}
	if r, why := l.acquire(a); r != nil || why != "ip_rate" {
		t.Errorf("突发用尽: %q", why)
	}
	now = now.Add(500 * time.Millisecond)
	if r, _ := l.acquire(a); r == nil {
		t.Error("补充一个额度后应放行")
	}
	if r, _ := l.acquire(a); r != nil {
		t.Error("只应补充一个额度")
	}
}

func TestLimiterTableIsBounded(t *testing.T) {
	now := time.Unix(1000, 0)
	l := newLimiter(limits{Total: 1 << 20, PerIP: 1, Rate: 1, Burst: 1})
	l.now = func() time.Time { return now }
	ip := netip.MustParseAddr("10.0.0.0")
	for range maxTrackedIPs {
		ip = ip.Next()
		l.acquire(ip)
	}
	if r, why := l.acquire(ip.Next()); r != nil || why != "too_many_sources" {
		t.Fatalf("表满时应拒绝新来源: %q", why)
	}
	for _, st := range l.ips {
		st.active = 0
	}
	now = now.Add(time.Minute)
	if r, _ := l.acquire(ip.Next()); r == nil || len(l.ips) != 1 {
		t.Fatalf("空闲来源应被清理，剩 %d", len(l.ips))
	}
}

func TestParseLimits(t *testing.T) {
	got, err := parseLimits("8/3/0.5/5")
	if err != nil || got != (limits{8, 3, 0.5, 5}) || got.String() != "8/3/0.5/5" {
		t.Fatalf("%+v %v", got, err)
	}
	for _, s := range []string{"", "1/2/3", "0/1/1/1", "1/1/NaN/1", "1/1/+Inf/1", "1/1/-1/1", "a/1/1/1", "1/1/1/1/1"} {
		if _, err := parseLimits(s); err == nil {
			t.Errorf("%q 应被拒绝", s)
		}
	}
}
