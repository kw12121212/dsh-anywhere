package main

import (
	"context"
	"crypto/tls"
	"errors"
	"log/slog"
	"net"
	"sync"
	"time"

	"github.com/hashicorp/yamux"
)

const handshakeTimeout = 5 * time.Second

// controlLimits 约束控制口上尚未完成注册的连接。
var controlLimits = limits{Total: 64, PerIP: 4, Rate: 1, Burst: 10}

type server struct {
	tls      *tls.Config
	log      *slog.Logger
	rejects  *rejectLog
	control  *limiter
	limiters map[byte]*limiter

	mu      sync.Mutex
	session *yamux.Session // 当前在线的 agent；首版只支持一个
}

func newServer(conf *tls.Config, lim map[byte]limits, log *slog.Logger) *server {
	s := &server{tls: conf, log: log, rejects: newRejectLog(log), control: newLimiter(controlLimits), limiters: map[byte]*limiter{}}
	for id, l := range lim {
		s.limiters[id] = newLimiter(l)
	}
	return s
}

// serve 运行到 ctx 取消或任一监听失败。
func (s *server) serve(ctx context.Context, control net.Listener, data map[byte]net.Listener) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	var wg sync.WaitGroup
	accept := func(ln net.Listener, handle func(net.Conn)) {
		context.AfterFunc(ctx, func() { ln.Close() })
		wg.Go(func() {
			for {
				c, err := ln.Accept()
				if err == nil {
					go handle(c)
					continue
				}
				if errors.Is(err, net.ErrClosed) {
					cancel(err)
					return
				}
				// 句柄用尽等临时错误：稍等再收，不退出进程。
				s.log.Error("accept_failed", "listen", ln.Addr().String())
				time.Sleep(100 * time.Millisecond)
			}
		})
	}
	accept(control, func(c net.Conn) { s.handleControl(ctx, c) })
	for id, ln := range data {
		svc, _ := serviceByID(id)
		accept(ln, func(c net.Conn) { s.handleData(svc, c) })
	}
	<-ctx.Done()
	s.mu.Lock()
	if s.session != nil {
		s.session.Close()
	}
	s.mu.Unlock()
	wg.Wait()
	return context.Cause(ctx)
}

func (s *server) handleControl(ctx context.Context, raw net.Conn) {
	defer raw.Close()
	src := addrPortOf(raw.RemoteAddr())
	release, why := s.control.acquire(src.Addr())
	if release == nil {
		s.rejects.add("control", why, src.Addr())
		return
	}
	defer release()
	_ = raw.SetDeadline(time.Now().Add(handshakeTimeout))
	conn := tls.Server(raw, s.tls)
	if err := conn.HandshakeContext(ctx); err != nil {
		s.rejects.add("control", "tls", src.Addr())
		return
	}
	id := conn.ConnectionState().PeerCertificates[0].Subject.CommonName
	h, err := readHello(conn, "hello")
	if err != nil || h.AgentID != id || !sameServices(h.Services) {
		s.rejects.add("control", "hello", src.Addr())
		return
	}
	if err := writeHello(conn, hello{Type: "hello_ack", Version: protoVersion}); err != nil {
		return
	}
	_ = raw.SetDeadline(time.Time{})
	release()

	session, err := yamux.Client(conn, muxConfig())
	if err != nil {
		return
	}
	defer session.Close()
	s.mu.Lock()
	old := s.session
	s.session = session
	s.mu.Unlock()
	if old != nil {
		old.Close()
	}
	s.log.Info("agent_online", "agent_id", id, "source", src.String(), "replaced", old != nil)
	select {
	case <-session.CloseChan():
	case <-ctx.Done():
	}
	s.mu.Lock()
	if s.session == session {
		s.session = nil
	}
	s.mu.Unlock()
	s.log.Info("agent_offline", "agent_id", id, "source", src.String())
}

func sameServices(got []string) bool {
	want := serviceNames()
	if len(got) != len(want) {
		return false
	}
	for i := range want {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

func (s *server) handleData(svc serviceDef, c net.Conn) {
	defer c.Close()
	src := addrPortOf(c.RemoteAddr())
	release, why := s.limiters[svc.id].acquire(src.Addr())
	if release == nil {
		s.rejects.add(svc.name, why, src.Addr())
		return
	}
	defer release()
	s.mu.Lock()
	session := s.session
	s.mu.Unlock()
	if session == nil {
		s.rejects.add(svc.name, "no_agent", src.Addr())
		return
	}
	stream, err := session.OpenStream()
	if err != nil {
		s.rejects.add(svc.name, "agent_gone", src.Addr())
		return
	}
	out := muxStream{stream}
	defer out.Close()
	if _, err := out.Write(streamHeader{svc.id, src}.encode()); err != nil {
		return
	}
	start := time.Now()
	in, back, reason := pipe(c.(*net.TCPConn), out)
	s.log.Info("closed", "service", svc.name, "source", src.String(), "bytes_in", in, "bytes_out", back,
		"close_reason", reason, "duration_ms", time.Since(start).Milliseconds())
}
