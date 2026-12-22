package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/netip"
	"sync"
	"time"
)

const (
	proxyHeaderTimeout = 3 * time.Second
	maxConns           = 512
	maxConnsPerIP      = 96
	maxProxyBody       = 536 // 规范允许的地址加 TLV，超出视为异常
)

var (
	proxySignature = []byte("\r\n\r\n\x00\r\nQUIT\n")
	errProxyHeader = errors.New("PROXY 头不合法")
)

// readProxyHeader 读取 PROXY protocol v2 头并返回来源地址。只接受 TCP 的 PROXY 命令：
// LOCAL、UDP、Unix 与 v1 文本格式都拒绝，因为中转与 tailscale serve 都不会发送它们。
func readProxyHeader(r io.Reader) (netip.AddrPort, error) {
	var head [16]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return netip.AddrPort{}, err
	}
	size := map[byte]int{0x11: 4, 0x21: 16}[head[13]]
	n := int(binary.BigEndian.Uint16(head[14:]))
	if !bytes.Equal(head[:12], proxySignature) || head[12] != 0x21 || size == 0 || n < 2*size+4 || n > maxProxyBody {
		return netip.AddrPort{}, errProxyHeader
	}
	body := make([]byte, n)
	if _, err := io.ReadFull(r, body); err != nil {
		return netip.AddrPort{}, err
	}
	addr, _ := netip.AddrFromSlice(body[:size])
	return netip.AddrPortFrom(addr.Unmap(), binary.BigEndian.Uint16(body[2*size:])), nil
}

type sourceConn struct {
	net.Conn
	remote  net.Addr
	release func()
	once    sync.Once
}

func (c *sourceConn) RemoteAddr() net.Addr { return c.remote }
func (c *sourceConn) Close() error {
	c.once.Do(c.release)
	return c.Conn.Close()
}

// edgeListener 在交给 TLS 之前确定真实来源并限制并发。requireProxy 只用于本机入口。
type edgeListener struct {
	net.Listener
	requireProxy bool
	ready        chan net.Conn
	done         chan struct{}
	closeOnce    sync.Once
	pending      chan struct{} // 正在等 PROXY 头的连接数上限

	mu    sync.Mutex
	total int
	perIP map[netip.Addr]int
}

func newEdgeListener(ln net.Listener, requireProxy bool) *edgeListener {
	l := &edgeListener{Listener: ln, requireProxy: requireProxy, ready: make(chan net.Conn), done: make(chan struct{}),
		pending: make(chan struct{}, maxConns), perIP: map[netip.Addr]int{}}
	go l.loop()
	return l
}

func (l *edgeListener) loop() {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				l.Close()
				return
			}
			time.Sleep(100 * time.Millisecond)
			continue
		}
		select {
		case l.pending <- struct{}{}:
			go func() { defer func() { <-l.pending }(); l.admit(c) }()
		default:
			c.Close()
		}
	}
}

func (l *edgeListener) admit(c net.Conn) {
	src := c.RemoteAddr().(*net.TCPAddr).AddrPort()
	if l.requireProxy {
		_ = c.SetReadDeadline(time.Now().Add(proxyHeaderTimeout))
		var err error
		if src, err = readProxyHeader(c); err != nil {
			c.Close()
			return
		}
		_ = c.SetReadDeadline(time.Time{})
	}
	ip := src.Addr().Unmap()
	release, ok := l.acquire(ip)
	if !ok {
		c.Close()
		return
	}
	sc := &sourceConn{Conn: c, remote: net.TCPAddrFromAddrPort(netip.AddrPortFrom(ip, src.Port())), release: release}
	select {
	case l.ready <- sc:
	case <-l.done:
		sc.Close()
	}
}

func (l *edgeListener) acquire(ip netip.Addr) (func(), bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.total >= maxConns || l.perIP[ip] >= maxConnsPerIP {
		return nil, false
	}
	l.total++
	l.perIP[ip]++
	return func() {
		l.mu.Lock()
		defer l.mu.Unlock()
		l.total--
		if l.perIP[ip]--; l.perIP[ip] == 0 {
			delete(l.perIP, ip)
		}
	}, true
}

func (l *edgeListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.ready:
		return c, nil
	case <-l.done:
		return nil, net.ErrClosed
	}
}

func (l *edgeListener) Close() error {
	l.closeOnce.Do(func() { close(l.done) })
	return l.Listener.Close()
}
