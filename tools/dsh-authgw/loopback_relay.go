package main

import (
	"context"
	"errors"
	"io"
	"net"
	"net/netip"
	"sync"
	"time"
)

const (
	enrollmentLoopbackListen = "127.0.0.1:13082"
	// 登记完成后，等在途的答复传给客户端的最长时间；监听在此之前已经关闭
	enrollmentLoopbackDrain = 500 * time.Millisecond
	// 上游已经结束、客户端迟迟不关时，最多再等这么久
	enrollmentLoopbackLinger = 2 * time.Second
	enrollmentLoopbackDial   = 5 * time.Second
)

// enrollmentLoopbackAddrs 给出中继的监听地址与上游；只有测试会换掉。
var enrollmentLoopbackAddrs = func(lanHost string) (listen, upstream string) {
	return enrollmentLoopbackListen, net.JoinHostPort(lanHost, enrollPort)
}

// enrollmentLoopback 是本机登记期间的回环中继：WSL 与 Windows 共用回环时，同一台主机上的 Windows 桌面端
// 连不到 WSL 的局域网地址，只能经 127.0.0.1 到达登记口。它只原样转发 TCP 字节，不终止 TLS，也不查看或记录内容，
// 登记的全部校验仍由网关做。
type enrollmentLoopback struct {
	upstream string
	ln       net.Listener
	ctx      context.Context
	cancel   context.CancelFunc
	running  sync.WaitGroup // 接受循环与每条连接

	mu    sync.Mutex
	conns map[net.Conn]struct{} // 关闭之后为 nil
}

// startEnrollmentLoopback 在 listen 上监听并转发到 upstream。listen 只能是 IPv4 回环地址，且不能就是 upstream。
func startEnrollmentLoopback(listen, upstream string) (*enrollmentLoopback, error) {
	at, err := netip.ParseAddrPort(listen)
	if err != nil || !at.Addr().Is4() || !at.Addr().IsLoopback() {
		return nil, errors.New("回环中继只能监听 IPv4 回环地址")
	}
	if to, err := netip.ParseAddrPort(upstream); err != nil || to == at {
		return nil, errors.New("回环中继的上游地址不正确")
	}
	ln, err := net.Listen("tcp4", listen)
	if err != nil {
		return nil, err
	}
	l := &enrollmentLoopback{upstream: upstream, ln: ln, conns: map[net.Conn]struct{}{}}
	l.ctx, l.cancel = context.WithCancel(context.Background())
	l.running.Go(l.accept)
	return l, nil
}

// Close 立即停止监听并断开全部连接。可以重复调用，也可以对 nil 调用。
func (l *enrollmentLoopback) Close() {
	if l == nil {
		return
	}
	l.cancel()
	l.ln.Close()
	l.mu.Lock()
	defer l.mu.Unlock()
	for c := range l.conns {
		c.Close()
	}
	l.conns = nil
}

// CloseGraceful 立即停止监听，再等在途的连接传完，最多 d；之后断开剩下的。
// 登记成功时网关先写出答复再报告完成，马上断开会让设备收不到证书，家里却已经多出一台设备。
func (l *enrollmentLoopback) CloseGraceful(d time.Duration) {
	if l == nil {
		return
	}
	l.ln.Close()
	idle := make(chan struct{})
	go func() { l.running.Wait(); close(idle) }()
	select {
	case <-idle:
	case <-time.After(d):
	}
	l.Close()
}

func (l *enrollmentLoopback) accept() {
	for {
		client, err := l.ln.Accept()
		if errors.Is(err, net.ErrClosed) {
			return
		}
		if err != nil { // 例如描述符用尽：稍等再接
			time.Sleep(50 * time.Millisecond)
			continue
		}
		l.running.Go(func() { l.relay(client) })
	}
}

// track 登记一条连接，供 Close 断开；已经关闭时直接断开并返回 false。
func (l *enrollmentLoopback) track(c net.Conn) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.conns == nil {
		c.Close()
		return false
	}
	l.conns[c] = struct{}{}
	return true
}

func (l *enrollmentLoopback) drop(c net.Conn) {
	c.Close()
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.conns, c)
}

// relay 双向转发一条连接，半关闭照样传递。
func (l *enrollmentLoopback) relay(client net.Conn) {
	if !l.track(client) {
		return
	}
	defer l.drop(client)
	up, err := (&net.Dialer{Timeout: enrollmentLoopbackDial}).DialContext(l.ctx, "tcp4", l.upstream)
	if err != nil || !l.track(up) {
		return
	}
	defer l.drop(up)
	sent := make(chan struct{})
	go func() {
		defer close(sent)
		io.Copy(up, client)
		up.(*net.TCPConn).CloseWrite()
		// 上游先结束时，把客户端剩下的读完再关：带着未读内容关闭会发出 RST，Windows 会因此丢掉还没读的答复
		io.Copy(io.Discard, client)
	}()
	io.Copy(client, up)
	client.(*net.TCPConn).CloseWrite()
	client.SetReadDeadline(time.Now().Add(enrollmentLoopbackLinger))
	<-sent
}
