package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"math"
	"net/url"
	"sync"
	"time"
)

const (
	totpPeriod      = 30
	totpDigits      = 6
	totpSecretBytes = 20 // 160 位
)

func totpStep(t time.Time) int64 { return t.Unix() / totpPeriod }

// totpCode 按 RFC 6238（HMAC-SHA1、6 位）计算某时间步的动态码。
func totpCode(secret []byte, step int64) string {
	mac := hmac.New(sha1.New, secret)
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(step))
	mac.Write(msg[:])
	sum := mac.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	v := binary.BigEndian.Uint32(sum[off:]) & 0x7fffffff
	return fmt.Sprintf("%06d", v%1_000_000)
}

type totpResult int

const (
	totpWrong totpResult = iota
	totpReplay
	totpOK
)

// checkTOTP 接受当前与前后各一步。码正确但不晚于上次成功的时间步时判为重复使用。
func checkTOTP(secret []byte, code string, now time.Time, lastStep int64) (totpResult, int64) {
	cur := totpStep(now)
	res, matched := totpWrong, int64(0)
	for step := cur - 1; step <= cur+1; step++ {
		if subtle.ConstantTimeCompare([]byte(totpCode(secret, step)), []byte(code)) == 1 {
			if step > lastStep {
				res, matched = totpOK, step
			} else if res == totpWrong {
				res = totpReplay
			}
		}
	}
	return res, matched
}

func newTOTPSecret() []byte {
	b := make([]byte, totpSecretBytes)
	rand.Read(b)
	return b
}

func encodeSecret(b []byte) string {
	return base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(b)
}

func totpURI(label string, secret []byte) string {
	q := url.Values{"secret": {encodeSecret(secret)}, "issuer": {"DSH"}, "algorithm": {"SHA1"}, "digits": {"6"}, "period": {"30"}}
	return "otpauth://totp/" + url.PathEscape("DSH:"+label) + "?" + q.Encode()
}

const (
	failWindow  = 5 * time.Minute
	failLimit   = 5
	ipLock      = 5 * time.Minute
	maxThrottle = 4096
)

var deviceLocks = []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 60 * time.Minute}

type failState struct {
	fails  []time.Time
	locks  int
	locked time.Time
}

// throttle 按键（设备或来源地址）累计失败并锁定。没有跨键的全局冷却。
type throttle struct {
	mu       sync.Mutex
	schedule []time.Duration
	m        map[string]*failState
}

func newThrottle(schedule ...time.Duration) *throttle {
	return &throttle{schedule: schedule, m: map[string]*failState{}}
}

// wait 返回还需等待的时间，0 表示未锁定。
func (t *throttle) wait(key string, now time.Time) time.Duration {
	t.mu.Lock()
	defer t.mu.Unlock()
	if s := t.m[key]; s != nil && now.Before(s.locked) {
		return s.locked.Sub(now)
	}
	return 0
}

// fail 记一次失败，返回是否因此锁定。
func (t *throttle) fail(key string, now time.Time) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	s := t.m[key]
	if s == nil {
		if len(t.m) >= maxThrottle {
			for k, v := range t.m {
				if now.After(v.locked) && (len(v.fails) == 0 || now.Sub(v.fails[len(v.fails)-1]) > failWindow) {
					delete(t.m, k)
				}
			}
		}
		if len(t.m) >= maxThrottle { // 仍然满：淘汰锁定最早结束（或没有锁定）的一个
			victim, end := "", time.Time{}
			for k, v := range t.m {
				if victim == "" || v.locked.Before(end) {
					victim, end = k, v.locked
				}
			}
			delete(t.m, victim)
		}
		s = &failState{}
		t.m[key] = s
	}
	keep := s.fails[:0]
	for _, f := range s.fails {
		if now.Sub(f) < failWindow {
			keep = append(keep, f)
		}
	}
	s.fails = append(keep, now)
	if len(s.fails) < failLimit {
		return false
	}
	s.fails = nil
	s.locked = now.Add(t.schedule[min(s.locks, len(t.schedule)-1)])
	s.locks++
	return true
}

func (t *throttle) reset(key string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.m, key)
}

func retrySeconds(d time.Duration) string { return fmt.Sprint(int(math.Ceil(d.Seconds()))) }
