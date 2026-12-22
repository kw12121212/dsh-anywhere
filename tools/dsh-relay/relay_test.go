package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hashicorp/yamux"
)

func TestMain(m *testing.M) {
	halfCloseGrace = 2 * time.Second
	os.Exit(m.Run())
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}
func (s *syncBuffer) String() string { s.mu.Lock(); defer s.mu.Unlock(); return s.b.String() }

func savePair(t *testing.T, p keyPair, name string) (cert, key string) {
	t.Helper()
	d := t.TempDir()
	cert, key = filepath.Join(d, name+".pem"), filepath.Join(d, name+"-key.pem")
	if err := p.save(cert, key); err != nil {
		t.Fatal(err)
	}
	return
}

// rig 是一套本机回环上的真实 server 与 agent；目标地址只有包内测试能注入。
type rig struct {
	t         *testing.T
	ca        keyPair
	caFile    string
	control   string
	data      map[byte]string
	srv       *server
	serverLog *syncBuffer
	agentLog  *syncBuffer
}

func newRig(t *testing.T, lim limitFlag) *rig {
	t.Helper()
	r := &rig{t: t, ca: must(newCA("test relay CA")), data: map[byte]string{}, serverLog: &syncBuffer{}, agentLog: &syncBuffer{}}
	r.caFile, _ = savePair(t, r.ca, "ca")
	cert, key := savePair(t, must(newLeaf(r.ca, "srv", x509.ExtKeyUsageServerAuth, []net.IP{net.IPv4(127, 0, 0, 1)}, nil, time.Hour)), "srv")
	if lim == nil {
		lim = defaultLimits()
	}
	r.srv = newServer(serverSideTLS(cert, key, must(loadPool(r.caFile)), controlALPN, allowNames([]string{"home"})), lim, slog.New(slog.NewJSONHandler(r.serverLog, nil)))
	r.srv.control = newLimiter(limits{Total: 64, PerIP: 64, Rate: 1000, Burst: 1000})
	control := must(net.Listen("tcp4", "127.0.0.1:0"))
	r.control = control.Addr().String()
	lns := map[byte]net.Listener{}
	for _, s := range services {
		lns[s.id] = must(net.Listen("tcp4", "127.0.0.1:0"))
		r.data[s.id] = lns[s.id].Addr().String()
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { r.srv.serve(ctx, control, lns); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return r
}

func (r *rig) agentCert(cn string, ca keyPair, usage x509.ExtKeyUsage, validity time.Duration) (cert, key string) {
	return savePair(r.t, must(newLeaf(ca, cn, usage, nil, nil, validity)), "agent")
}

func (r *rig) startAgent(targets map[byte]string, gate *sshGate) (stop func()) {
	r.t.Helper()
	cert, key := r.agentCert("home", r.ca, x509.ExtKeyUsageClientAuth, time.Hour)
	a := newAgent(r.control, "home", func() (*tls.Config, error) {
		return clientSideTLS(r.caFile, cert, key, "127.0.0.1", controlALPN)
	}, targets, gate, slog.New(slog.NewJSONHandler(r.agentLog, nil)))
	a.backoff = func(int) time.Duration { return 20 * time.Millisecond }
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { a.run(ctx); close(done) }()
	stop = sync.OnceFunc(func() { cancel(); <-done })
	r.t.Cleanup(stop)
	eventually(r.t, "agent 上线", func() bool { return r.online() != nil })
	return stop
}

func (r *rig) online() *yamux.Session { r.srv.mu.Lock(); defer r.srv.mu.Unlock(); return r.srv.session }

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("等待超时: %s", what)
}

func dial(t *testing.T, addr string) *net.TCPConn {
	t.Helper()
	c, err := net.Dial("tcp4", addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	c.SetDeadline(time.Now().Add(10 * time.Second))
	return c.(*net.TCPConn)
}

// closedFast 断言连接在 1 秒内被关闭且没有收到任何字节。
func closedFast(t *testing.T, addr string) {
	t.Helper()
	c := dial(t, addr)
	c.SetDeadline(time.Now().Add(time.Second))
	n, err := io.Copy(io.Discard, c)
	var ne net.Error
	if n != 0 || (errors.As(err, &ne) && ne.Timeout()) {
		t.Fatalf("应在 1 秒内关闭且 0 字节：n=%d err=%v", n, err)
	}
}

// target 起一个本机目标，返回地址与已接受连接数。
func target(t *testing.T, handle func(*net.TCPConn)) (string, *atomic.Int32) {
	t.Helper()
	ln := must(net.Listen("tcp4", "127.0.0.1:0"))
	t.Cleanup(func() { ln.Close() })
	var n atomic.Int32
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			n.Add(1)
			go func() { defer c.Close(); handle(c.(*net.TCPConn)) }()
		}
	}()
	return ln.Addr().String(), &n
}

// digestTarget 读完 PROXY 头和全部请求后，才回应「请求摘要 + 大响应」，因此依赖半关闭正确传递。
func digestTarget(t *testing.T, sources chan<- netip.AddrPort, reply []byte) string {
	addr, _ := target(t, func(c *net.TCPConn) {
		src, _ := parseProxyV2(t, c)
		sources <- src
		h := sha256.New()
		io.Copy(h, c)
		c.Write(h.Sum(nil))
		c.Write(reply)
	})
	return addr
}

func TestForwardsBytesAndSourceAddress(t *testing.T) {
	r := newRig(t, nil)
	reply := make([]byte, 5<<20)
	rand.Read(reply)
	src1, src2 := make(chan netip.AddrPort, 8), make(chan netip.AddrPort, 8)
	r.startAgent(map[byte]string{serviceDsh: digestTarget(t, src1, reply), serviceDisc: digestTarget(t, src2, reply[:1000])}, nil)
	req := make([]byte, 3<<20)
	rand.Read(req)
	for id, tc := range map[byte]struct {
		src   chan netip.AddrPort
		reply []byte
	}{serviceDsh: {src1, reply}, serviceDisc: {src2, reply[:1000]}} {
		c := dial(t, r.data[id])
		if _, err := c.Write(req); err != nil {
			t.Fatal(err)
		}
		c.CloseWrite()
		got, err := io.ReadAll(c)
		sum := sha256.Sum256(req)
		if err != nil || !bytes.Equal(got, append(sum[:], tc.reply...)) {
			t.Fatalf("服务 %d：收到 %d 字节，err=%v，内容不符", id, len(got), err)
		}
		if s := <-tc.src; s != addrPortOf(c.LocalAddr()) { // 上面已收到完整响应，必有来源
			t.Errorf("服务 %d：家里看到的来源是 %s，应为 %s", id, s, c.LocalAddr())
		}
	}
}

func TestAgentAuthentication(t *testing.T) {
	r := newRig(t, nil)
	other := must(newCA("other CA"))
	type pair struct{ cert, key string }
	mk := func(cn string, ca keyPair, u x509.ExtKeyUsage, v time.Duration) *pair {
		c, k := r.agentCert(cn, ca, u, v)
		return &pair{c, k}
	}
	client := x509.ExtKeyUsageClientAuth
	good := hello{Type: "hello", Version: 1, AgentID: "home", Services: serviceNames()}
	badVersion, badID, badServices, intruder := good, good, good, good
	intruder.AgentID = "intruder" // 自报名字与证书一致，只有允许列表能拦下
	badVersion.Version, badID.AgentID, badServices.Services = 2, "someone", []string{"dsh"}
	for name, tc := range map[string]struct {
		p *pair
		h hello
	}{
		"无证书":    {nil, good},
		"别的 CA":  {mk("home", other, client, time.Hour), good},
		"已过期":    {mk("home", r.ca, client, time.Minute), good}, // 签发时起点前移 5 分钟，因此已过期
		"名字不在列表": {mk("intruder", r.ca, client, time.Hour), intruder},
		"用途不对":   {mk("home", r.ca, x509.ExtKeyUsageServerAuth, time.Hour), good},
		"版本不符":   {mk("home", r.ca, client, time.Hour), badVersion},
		"自报名字不符": {mk("home", r.ca, client, time.Hour), badID},
		"服务列表不符": {mk("home", r.ca, client, time.Hour), badServices},
	} {
		t.Run(name, func(t *testing.T) {
			conf := &tls.Config{RootCAs: must(loadPool(r.caFile)), ServerName: "127.0.0.1", NextProtos: []string{controlALPN}, MinVersion: tls.VersionTLS13}
			if tc.p != nil {
				conf.Certificates = []tls.Certificate{must(tls.LoadX509KeyPair(tc.p.cert, tc.p.key))}
			}
			if ack, err := register(t, r.control, conf, tc.h); err == nil {
				t.Fatalf("不应注册成功: %+v", ack)
			}
			if r.online() != nil {
				t.Fatal("不应有 agent 在线")
			}
			closedFast(t, r.data[serviceDsh])
		})
	}
	t.Run("协议名不符", func(t *testing.T) {
		p := mk("home", r.ca, client, time.Hour)
		conf := must(clientSideTLS(r.caFile, p.cert, p.key, "127.0.0.1", controlALPN))
		conf.NextProtos = nil
		if _, err := register(t, r.control, conf, good); err == nil {
			t.Fatal("没有协商协议名也注册成功了")
		}
	})
	t.Run("明文 HTTP", func(t *testing.T) {
		c := dial(t, r.control)
		fmt.Fprint(c, "GET / HTTP/1.1\r\nHost: x\r\n\r\n")
		if got, _ := io.ReadAll(c); bytes.Contains(got, []byte("HTTP")) {
			t.Fatalf("控制口回了 HTTP: %q", got)
		}
	})
	t.Run("有效证书", func(t *testing.T) {
		p := mk("home", r.ca, client, time.Hour)
		if _, err := register(t, r.control, must(clientSideTLS(r.caFile, p.cert, p.key, "127.0.0.1", controlALPN)), good); err != nil {
			t.Fatal(err)
		}
	})
}

// 控制口的静默连接必须在握手时限后断开。
func TestSilentControlConnectionIsDropped(t *testing.T) {
	r := newRig(t, nil)
	c := dial(t, r.control)
	c.SetReadDeadline(time.Now().Add(handshakeTimeout + 2*time.Second))
	if n, err := c.Read(make([]byte, 1)); n != 0 || os.IsTimeout(err) || err == nil {
		t.Fatalf("静默连接没有被断开: n=%d err=%v", n, err)
	}
}

func register(t *testing.T, addr string, conf *tls.Config, h hello) (hello, error) {
	t.Helper()
	c := tls.Client(dial(t, addr), conf)
	if err := c.Handshake(); err != nil {
		return hello{}, err
	}
	if err := writeHello(c, h); err != nil {
		return hello{}, err
	}
	return readHello(c, "hello_ack")
}

func TestReconnectReplacesOldAgent(t *testing.T) {
	r := newRig(t, nil)
	cert, key := r.agentCert("home", r.ca, x509.ExtKeyUsageClientAuth, time.Hour)
	conf := must(clientSideTLS(r.caFile, cert, key, "127.0.0.1", controlALPN))
	old := tls.Client(dial(t, r.control), conf)
	if err := writeHello(old, hello{Type: "hello", Version: 1, AgentID: "home", Services: serviceNames()}); err != nil {
		t.Fatal(err)
	}
	must(readHello(old, "hello_ack"))
	eventually(t, "旧连接上线", func() bool { return r.online() != nil })
	first := r.online()

	sources := make(chan netip.AddrPort, 1)
	r.startAgent(map[byte]string{serviceDsh: digestTarget(t, sources, []byte("new"))}, nil)
	eventually(t, "新连接接管", func() bool { s := r.online(); return s != nil && s != first })
	if _, err := io.Copy(io.Discard, old); err != nil {
		var ne net.Error
		if errors.As(err, &ne) && ne.Timeout() {
			t.Fatal("旧连接没有被关闭")
		}
	}
	c := dial(t, r.data[serviceDsh])
	c.CloseWrite()
	if got, _ := io.ReadAll(c); !bytes.HasSuffix(got, []byte("new")) {
		t.Fatalf("新连接没有接管转发: %q", got)
	}
}

func TestClosesFastWithoutAgentOrTarget(t *testing.T) {
	r := newRig(t, nil)
	for _, s := range services {
		closedFast(t, r.data[s.id])
	}
	// 目标端口挂起而不拒绝时，全靠拨号超时兜底。
	if targetDialTimeout > 800*time.Millisecond {
		t.Errorf("本机拨号超时 %v 无法保证 1 秒内关闭", targetDialTimeout)
	}
	ln := must(net.Listen("tcp4", "127.0.0.1:0"))
	dead := ln.Addr().String()
	ln.Close()
	stop := r.startAgent(map[byte]string{serviceDsh: dead}, nil)
	closedFast(t, r.data[serviceDsh])
	closedFast(t, r.data[serviceSSH]) // 未配置 ssh 参数时一律拒绝
	stop()
	eventually(t, "agent 下线", func() bool { return r.online() == nil })
	closedFast(t, r.data[serviceDsh])
}

// 公网主机被攻破时可以向 agent 发任意流头：不在表里的服务号不得引起任何本机连接。
func TestAgentRefusesUnknownService(t *testing.T) {
	r := newRig(t, nil)
	addr, hits := target(t, func(c *net.TCPConn) { io.Copy(io.Discard, c) })
	r.startAgent(map[byte]string{0: addr, serviceDsh: addr, 9: addr}, nil)
	for _, head := range [][]byte{
		streamHeader{9, netip.MustParseAddrPort("203.0.113.7:1")}.encode(),
		streamHeader{0, netip.MustParseAddrPort("203.0.113.7:1")}.encode(),
		[]byte("GET / HTTP/1.1\r\n\r\n"),
	} {
		st := must(r.online().OpenStream())
		st.SetDeadline(time.Now().Add(3 * time.Second))
		st.Write(head)
		if got, err := io.ReadAll(st); len(got) != 0 || err != nil {
			t.Errorf("流头 %x：got=%q err=%v", head, got, err)
		}
	}
	if n := hits.Load(); n != 0 {
		t.Fatalf("发起了 %d 次本机连接", n)
	}
}

func TestPerServiceLimitsAreIsolated(t *testing.T) {
	lim := defaultLimits()
	lim[serviceDisc] = limits{Total: 1, PerIP: 1, Rate: 1000, Burst: 1000}
	r := newRig(t, lim)
	echo, _ := target(t, func(c *net.TCPConn) { parseProxyV2(t, c); io.Copy(c, c) })
	r.startAgent(map[byte]string{serviceDsh: echo, serviceDisc: echo}, nil)
	ping := func(c net.Conn) {
		t.Helper()
		fmt.Fprint(c, "ping")
		b := make([]byte, 4)
		if _, err := io.ReadFull(c, b); err != nil || string(b) != "ping" {
			t.Fatalf("回显失败: %q %v", b, err)
		}
	}
	held := dial(t, r.data[serviceDisc])
	ping(held)
	closedFast(t, r.data[serviceDisc])
	ping(dial(t, r.data[serviceDsh])) // 另一个服务不受影响
	held.Close()
	eventually(t, "名额释放", func() bool {
		c := dial(t, r.data[serviceDisc])
		defer c.Close()
		fmt.Fprint(c, "ping")
		b := make([]byte, 4)
		_, err := io.ReadFull(c, b)
		return err == nil
	})
}

// 手机中途取消下载：家里目标的连接必须在收尾时限内被断开，不能一直挂着。
func TestAbortedDownloadReleasesTarget(t *testing.T) {
	r := newRig(t, nil)
	freed := make(chan struct{})
	addr, _ := target(t, func(c *net.TCPConn) {
		parseProxyV2(t, c)
		buf := make([]byte, 64<<10)
		for {
			if _, err := c.Write(buf); err != nil {
				close(freed)
				return
			}
		}
	})
	r.startAgent(map[byte]string{serviceDsh: addr}, nil)
	c := dial(t, r.data[serviceDsh])
	io.CopyN(io.Discard, c, 1<<20)
	c.SetLinger(0)
	c.Close()
	select {
	case <-freed:
	case <-time.After(halfCloseGrace + 5*time.Second):
		t.Fatal("客户端断开后，家里目标的连接没有释放")
	}
}

// 空闲的长连接（例如没有新消息的 SSE）被异常断开时，也必须立刻通知家里并归还名额。
func TestAbortedIdleConnectionReleasesTargetAndSlot(t *testing.T) {
	lim := defaultLimits()
	lim[serviceDsh] = limits{Total: 1, PerIP: 1, Rate: 1000, Burst: 1000}
	r := newRig(t, lim)
	ready, freed := make(chan struct{}, 2), make(chan struct{}, 2)
	addr, _ := target(t, func(c *net.TCPConn) {
		parseProxyV2(t, c)
		ready <- struct{}{}
		io.Copy(io.Discard, c)
		freed <- struct{}{}
	})
	r.startAgent(map[byte]string{serviceDsh: addr}, nil)
	c := dial(t, r.data[serviceDsh])
	select {
	case <-ready:
	case <-time.After(5 * time.Second):
		t.Fatal("连接没有送达家里目标")
	}
	c.SetLinger(0)
	c.Close()
	select {
	case <-freed:
	case <-time.After(time.Second):
		t.Fatal("空闲连接被断开后，家里目标没有得到通知")
	}
	eventually(t, "名额归还", func() bool {
		r.srv.limiters[serviceDsh].mu.Lock()
		defer r.srv.limiters[serviceDsh].mu.Unlock()
		return r.srv.limiters[serviceDsh].active == 0
	})
}

func TestLogsCarryMetadataOnly(t *testing.T) {
	r := newRig(t, nil)
	sources := make(chan netip.AddrPort, 1)
	r.startAgent(map[byte]string{serviceDsh: digestTarget(t, sources, []byte("SECRET-REPLY"))}, nil)
	c := dial(t, r.data[serviceDsh])
	fmt.Fprint(c, "GET /?token=SECRET-REQUEST HTTP/1.1\r\n\r\n")
	c.CloseWrite()
	io.ReadAll(c)
	eventually(t, "两侧写出关闭日志", func() bool {
		return strings.Contains(r.serverLog.String(), `"msg":"closed"`) && strings.Contains(r.agentLog.String(), `"msg":"closed"`)
	})
	for side, log := range map[string]string{"server": r.serverLog.String(), "agent": r.agentLog.String()} {
		if strings.Contains(log, "SECRET") || strings.Contains(log, "PRIVATE KEY") {
			t.Errorf("%s 日志含转发内容或密钥:\n%s", side, log)
		}
		for _, field := range []string{`"service":"dsh"`, `"source":"` + c.LocalAddr().String(), `"bytes_in"`, `"close_reason"`} {
			if !strings.Contains(log, field) {
				t.Errorf("%s 日志缺少 %s:\n%s", side, field, log)
			}
		}
	}
}
