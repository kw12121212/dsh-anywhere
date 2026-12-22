package main

import (
	"errors"
	"io"
	"log/slog"
	"net"
	"net/netip"
	"sync"
	"time"

	"github.com/hashicorp/yamux"
)

// halfCloseGrace 是一侧结束发送后，另一侧还能继续发送的最长时间；
// 也是一侧异常断开后，yamux 发出 RST 回收流的时间（design: stream-abort-bounded）。
var halfCloseGrace = 60 * time.Second // 测试会调短

func muxConfig() *yamux.Config {
	c := yamux.DefaultConfig()
	c.KeepAliveInterval = 10 * time.Second
	c.ConnectionWriteTimeout = 20 * time.Second
	c.StreamOpenTimeout = 20 * time.Second
	c.StreamCloseTimeout = halfCloseGrace
	c.MaxStreamWindowSize = 1 << 20
	c.LogOutput = io.Discard
	return c
}

type duplex interface {
	net.Conn
	CloseWrite() error
}

// muxStream 给 yamux 流补上 CloseWrite：yamux 的 Close 只关写端，读端仍可用。
type muxStream struct{ *yamux.Stream }

func (s muxStream) CloseWrite() error { return s.Stream.Close() }

// Close 让阻塞中的读立即返回，再发送 FIN；对端不配合时由 StreamCloseTimeout 发 RST。
func (s muxStream) Close() error {
	_ = s.Stream.SetReadDeadline(time.Unix(1, 0))
	return s.Stream.Close()
}

// pipe 双向搬字节直到两侧都结束，返回 a→b 与 b→a 的字节数和关闭原因。
// 正常结束只关对侧写端；出错则两侧一起关。
func pipe(a, b duplex) (aToB, bToA int64, reason string) {
	defer a.Close()
	defer b.Close()
	var mu sync.Mutex
	reason = "eof"
	run := func(dst, src duplex, n *int64, side string) {
		var err error
		*n, err = io.Copy(dst, src)
		if err == nil {
			err = dst.CloseWrite()
		}
		if err == nil {
			// 只剩 dst→src 方向，限时收尾。
			_ = dst.SetReadDeadline(time.Now().Add(halfCloseGrace))
			return
		}
		mu.Lock()
		if reason == "eof" {
			reason = side
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				reason = side + "_timeout"
			}
		}
		mu.Unlock()
		a.Close()
		b.Close()
	}
	var wg sync.WaitGroup
	wg.Go(func() { run(b, a, &aToB, "inbound_error") })
	run(a, b, &bToA, "outbound_error")
	wg.Wait()
	return aToB, bToA, reason
}

func addrPortOf(a net.Addr) netip.AddrPort {
	if t, ok := a.(*net.TCPAddr); ok {
		ap := t.AddrPort()
		return netip.AddrPortFrom(ap.Addr().Unmap(), ap.Port())
	}
	return netip.AddrPortFrom(netip.IPv4Unspecified(), 0)
}

// rejectLog 把同类拒绝合并成每秒至多一行，避免扫描流量刷爆日志。
type rejectLog struct {
	mu    sync.Mutex
	log   *slog.Logger
	state map[string]*rejectState
}

type rejectState struct {
	last       time.Time
	suppressed int
}

func newRejectLog(l *slog.Logger) *rejectLog {
	return &rejectLog{log: l, state: map[string]*rejectState{}}
}

func (r *rejectLog) add(service, reason string, src netip.Addr) {
	r.mu.Lock()
	defer r.mu.Unlock()
	key := service + "/" + reason // 两者都来自固定集合，表不会增长
	st := r.state[key]
	if st == nil {
		st = &rejectState{}
		r.state[key] = st
	}
	if now := time.Now(); now.Sub(st.last) >= time.Second {
		r.log.Warn("rejected", "service", service, "reason", reason, "source", src.String(), "suppressed", st.suppressed)
		st.last, st.suppressed = now, 0
		return
	}
	st.suppressed++
}
