package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"log/slog"
	"math/rand/v2"
	"net"
	"net/netip"
	"time"

	"github.com/hashicorp/yamux"
)

const (
	agentDialTimeout = 10 * time.Second
	// 目标都在本机回环。WSL mirrored 模式下，连接未监听的端口会挂起而不是立即拒绝，
	// 所以要短于「1 秒内关闭」的要求（public-relay/no-agent-fast-close）。
	targetDialTimeout = 700 * time.Millisecond
	headerTimeout     = 5 * time.Second
	maxAgentStreams   = 512
)

type agent struct {
	addr    string
	id      string
	tls     func() (*tls.Config, error) // 每次重连重读，证书续期后无需重启
	targets map[byte]string             // 生产固定为 productionTargets()
	ssh     *sshGate                    // nil 表示未配置，ssh 服务一律拒绝
	log     *slog.Logger
	slots   chan struct{}
	backoff func(attempt int) time.Duration
}

func newAgent(addr, id string, conf func() (*tls.Config, error), targets map[byte]string, ssh *sshGate, log *slog.Logger) *agent {
	return &agent{addr: addr, id: id, tls: conf, targets: targets, ssh: ssh, log: log,
		slots: make(chan struct{}, maxAgentStreams), backoff: reconnectDelay}
}

// reconnectDelay 约 1s 起步翻倍到 30s，带 ±25% 抖动。
func reconnectDelay(attempt int) time.Duration {
	d := min(time.Second<<min(attempt, 5), 30*time.Second)
	return time.Duration(float64(d) * (0.75 + rand.Float64()/2))
}

func (a *agent) run(ctx context.Context) {
	for attempt := 0; ctx.Err() == nil; attempt++ {
		start := time.Now()
		stage := a.connectOnce(ctx)
		if ctx.Err() != nil {
			return
		}
		if time.Since(start) > time.Minute {
			attempt = 0
		}
		wait := a.backoff(attempt)
		a.log.Warn("disconnected", "stage", stage, "retry_ms", wait.Milliseconds())
		select {
		case <-ctx.Done():
		case <-time.After(wait):
		}
	}
}

// connectOnce 建立一次注册并服务到断开，返回结束时所处的阶段（固定词，不含错误原文）。
func (a *agent) connectOnce(ctx context.Context) string {
	conf, err := a.tls()
	if err != nil {
		return "load_certificate"
	}
	raw, err := (&net.Dialer{Timeout: agentDialTimeout}).DialContext(ctx, "tcp4", a.addr)
	if err != nil {
		return "dial"
	}
	defer raw.Close()
	_ = raw.SetDeadline(time.Now().Add(handshakeTimeout * 2))
	conn := tls.Client(raw, conf)
	if err := conn.HandshakeContext(ctx); err != nil {
		return "tls"
	}
	if err := writeHello(conn, hello{Type: "hello", Version: protoVersion, AgentID: a.id, Services: serviceNames()}); err != nil {
		return "hello"
	}
	// TLS 1.3 下服务端拒绝客户端证书要到这次读才会显现。
	if _, err := readHello(conn, "hello_ack"); err != nil {
		return "hello_ack"
	}
	_ = raw.SetDeadline(time.Time{})
	session, err := yamux.Server(conn, muxConfig())
	if err != nil {
		return "session"
	}
	defer session.Close()
	defer context.AfterFunc(ctx, func() { session.Close() })()
	a.log.Info("online", "agent_id", a.id)
	for {
		stream, err := session.AcceptStream()
		if err != nil {
			return "session_closed"
		}
		select {
		case a.slots <- struct{}{}:
			go func() {
				defer func() { <-a.slots }()
				a.handleStream(ctx, muxStream{stream})
			}()
		default:
			muxStream{stream}.Close()
			a.log.Warn("rejected", "reason", "agent_full")
		}
	}
}

func (a *agent) handleStream(ctx context.Context, stream muxStream) {
	defer stream.Close()
	_ = stream.SetReadDeadline(time.Now().Add(headerTimeout))
	h, err := readStreamHeader(stream)
	if err != nil {
		a.log.Warn("rejected", "reason", "header")
		return
	}
	_ = stream.SetReadDeadline(time.Time{})
	svc, ok := serviceByID(h.service)
	target := a.targets[h.service]
	if !ok || target == "" {
		a.log.Warn("rejected", "reason", "unknown_service", "service_id", h.service)
		return
	}
	log := a.log.With("service", svc.name, "source", h.source.String())

	var client duplex = stream
	if svc.id == serviceSSH {
		if a.ssh == nil {
			log.Warn("rejected", "reason", "ssh_not_configured")
			return
		}
		conn, device, err := a.ssh.admit(ctx, stream)
		if err != nil {
			log.Warn("rejected", "reason", "device_certificate")
			return
		}
		defer conn.Close()
		client = conn
		log = log.With("device", device[:12])
		defer a.ssh.watch(device, func() {
			log.Warn("revoked")
			conn.Close()
			stream.Close()
		})()
	}

	dst, err := (&net.Dialer{Timeout: targetDialTimeout}).DialContext(ctx, "tcp4", target)
	if err != nil {
		log.Warn("rejected", "reason", "target_unavailable")
		return
	}
	defer dst.Close()
	if svc.id != serviceSSH { // sshd 不认识 PROXY 头
		local, _ := netip.ParseAddrPort(target)
		if _, err := dst.Write(proxyV2(h.source, local)); err != nil {
			return
		}
	}
	start := time.Now()
	in, back, reason := pipe(client, dst.(*net.TCPConn))
	log.Info("closed", "bytes_in", in, "bytes_out", back, "close_reason", reason, "duration_ms", time.Since(start).Milliseconds())
}

// sshGate 在家里终结 ssh 服务外层的双向 TLS，只放行允许文件中的设备证书。
type sshGate struct {
	certFile, keyFile string
	deviceCAs         *x509.CertPool
	allowFile         string
	recheck           time.Duration
	handshake         time.Duration // 静默来访者最多占用名额这么久
}

func (g *sshGate) admit(ctx context.Context, stream muxStream) (*tls.Conn, string, error) {
	conf := serverSideTLS(g.certFile, g.keyFile, g.deviceCAs, sshALPN, func(c *x509.Certificate) error {
		return allowedByFile(g.allowFile, fingerprint(c))
	})
	_ = stream.SetDeadline(time.Now().Add(g.handshake))
	conn := tls.Server(stream, conf)
	if err := conn.HandshakeContext(ctx); err != nil {
		return nil, "", err
	}
	_ = stream.SetDeadline(time.Time{})
	return conn, fingerprint(conn.ConnectionState().PeerCertificates[0]), nil
}

// watch 在会话存续期间定期复查允许文件，被移除时调用 drop。返回停止函数。
func (g *sshGate) watch(device string, drop func()) (stop func()) {
	done := make(chan struct{})
	go func() {
		t := time.NewTicker(g.recheck)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				if allowedByFile(g.allowFile, device) != nil {
					drop()
					return
				}
			}
		}
	}()
	return func() { close(done) }
}
