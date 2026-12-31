package main

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	mrand "math/rand/v2"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const canonical = "home.example:13080"

var clockOffset atomic.Int64

func TestMain(m *testing.M) {
	nowFunc = func() time.Time { return time.Now().Add(time.Duration(clockOffset.Load())) }
	os.Exit(m.Run())
}

func advance(d time.Duration) { clockOffset.Add(int64(d)) }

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

// webCA 签发测试用的家里服务端证书。
type webCA struct {
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
	pool *x509.CertPool
}

func newWebCA() *webCA {
	key := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	t := &x509.Certificate{SerialNumber: randomSerial(), Subject: pkix.Name{CommonName: "web CA"}, NotBefore: time.Now().Add(-time.Hour),
		NotAfter: time.Now().Add(time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	cert := must(x509.ParseCertificate(must(x509.CreateCertificate(rand.Reader, t, t, &key.PublicKey, key))))
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	return &webCA{cert, key, pool}
}

func (ca *webCA) leaf(host string) tls.Certificate {
	key := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	t := &x509.Certificate{SerialNumber: randomSerial(), Subject: pkix.Name{CommonName: host}, DNSNames: []string{host}, NotBefore: time.Now().Add(-time.Hour),
		NotAfter: time.Now().Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	return tls.Certificate{Certificate: [][]byte{must(x509.CreateCertificate(rand.Reader, t, ca.cert, &key.PublicKey, ca.key))}, PrivateKey: key}
}

// fakeDsh 按核对过的 dsh 0.3.0-rc.1 行为实现：/?token= 换登录、未登录时首页给整页 HTML 而其余给 unauthorized、Host 检查。
type fakeDsh struct {
	*httptest.Server
	mu          sync.Mutex
	token       string
	n           int
	valid       map[string]string // cookie 值 → 换取时的 User-Agent
	renewed     int
	requests    []string
	feedOpen    atomic.Int32
	maxAge      int
	rejectAll   bool
	checkStatus int // 非零时替换登录检查地址的正常结果 404
}

func newFakeDsh(t *testing.T, ca *webCA) *fakeDsh {
	d := &fakeDsh{token: "LAUNCH-TOKEN-1", valid: map[string]string{}, maxAge: 365 * 86400}
	d.Server = httptest.NewUnstartedServer(d)
	d.TLS = &tls.Config{Certificates: []tls.Certificate{ca.leaf("home.example")}, NextProtos: []string{"http/1.1"}}
	d.StartTLS()
	t.Cleanup(d.Close)
	return d
}

var dshCookieName = "dsh-auth-" + strings.Repeat("a", 43)

func (d *fakeDsh) loggedIn(r *http.Request) (string, bool) {
	c, err := r.Cookie(dshCookieName)
	if err != nil {
		return "", false
	}
	_, ok := d.valid[c.Value]
	return c.Value, ok && !d.rejectAll
}

func (d *fakeDsh) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	d.mu.Lock()
	d.requests = append(d.requests, r.Method+" "+r.RequestURI)
	who, ok := d.loggedIn(r)
	if r.Host != canonical {
		d.mu.Unlock()
		http.Error(w, "forbidden host", http.StatusForbidden)
		return
	}
	if r.URL.Path == "/" && r.URL.Query().Has("token") {
		defer d.mu.Unlock()
		if r.URL.Query().Get("token") != d.token {
			w.WriteHeader(http.StatusUnauthorized)
			io.WriteString(w, "dsh web authentication required; reopen the URL printed by dsh web.\n")
			return
		}
		if ok {
			d.renewed++
		}
		d.n++
		v := fmt.Sprintf("v1.login%d.sig", d.n)
		d.valid[v] = r.UserAgent()
		http.SetCookie(w, &http.Cookie{Name: dshCookieName, Value: v, Path: "/", MaxAge: d.maxAge, HttpOnly: true, Secure: true})
		w.Header().Set("Location", "./")
		w.WriteHeader(http.StatusSeeOther)
		return
	}
	d.mu.Unlock()
	if !ok {
		if r.URL.Path == "/" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusUnauthorized)
			io.WriteString(w, "<!doctype html>\n<title>dsh sign-in</title>"+strings.Repeat(" ", 4096))
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
		io.WriteString(w, "unauthorized")
		return
	}
	switch r.URL.Path {
	case loginCheckPath:
		d.mu.Lock()
		status := d.checkStatus
		d.mu.Unlock()
		w.WriteHeader(cmp.Or(status, http.StatusNotFound))
	case "/api/feed":
		d.feedOpen.Add(1)
		defer d.feedOpen.Add(-1)
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	case "/api/remote.mux":
		if r.Header.Get("Upgrade") != "websocket" {
			http.Error(w, "upgrade required", http.StatusUpgradeRequired)
			return
		}
		c, rw, _ := w.(http.Hijacker).Hijack()
		defer c.Close()
		io.WriteString(c, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
		io.Copy(c, rw)
	case "/api/file":
		http.ServeContent(w, r, "f.bin", time.Unix(1, 0), bytes.NewReader(bigFile))
	case "/api/slow": // 已知长度但分两次写出
		w.Header().Set("Content-Length", "10")
		io.WriteString(w, "first")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	case "/api/business-401":
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		io.WriteString(w, `{"error":"provider key rejected"}`+strings.Repeat(" ", 300))
	case "/api/plain-401": // 与未登录时一模一样，但登录其实有效
		w.WriteHeader(http.StatusUnauthorized)
		io.WriteString(w, "unauthorized")
	case "/api/slow-401":
		w.WriteHeader(http.StatusUnauthorized)
		io.WriteString(w, `{"a":`)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	default:
		h := sha256.New()
		n, _ := io.Copy(h, r.Body)
		http.SetCookie(w, &http.Cookie{Name: "dsh-secret", Value: "leak"})
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"method": r.Method, "uri": r.RequestURI, "host": r.Host, "header": r.Header,
			"login": who, "bytes": n, "sha256": hex.EncodeToString(h.Sum(nil))})
	}
}

func (d *fakeDsh) seen() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]string(nil), d.requests...)
}

func (d *fakeDsh) expireLogins() { d.mu.Lock(); defer d.mu.Unlock(); clear(d.valid) }

var bigFile = func() []byte { b := make([]byte, 3<<20); rand.Read(b); return b }()

type rig struct {
	t       *testing.T
	web     *webCA
	dsh     *fakeDsh
	state   string
	launch  string
	caFile  string
	enroll  string
	remote  string // 远程登记口
	log     *syncBuffer
	run     running
	stop    func()
	restart func()

	// 设备侧最近一次登记提交（submitAsync）得到的 status、正文与 err；失败输出用 deviceDiag 追加。
	// submitAsync 在 goroutine 里写、测试线程读，所以要加锁。
	devMu       sync.Mutex
	devStatus   int
	devText     string
	devErr      error
	devRecorded bool
}

// freePort 选一个稍后才监听的端口。避开系统临时端口段，否则会被并发测试的出站连接占走。
func freePort() string {
	for {
		ln, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", 20000+mrand.IntN(10000)))
		if err == nil {
			defer ln.Close()
			return ln.Addr().String()
		}
	}
}

// serverCert 是网关出示的服务端证书与私钥文件。
func (r *rig) serverCert() (cert, key string) {
	dir := filepath.Dir(r.state)
	return filepath.Join(dir, "gw.pem"), filepath.Join(dir, "gw-key.pem")
}

func newRig(t *testing.T) *rig { return newRigWith(t, func(*serveConfig) {}) }

func newRigWith(t *testing.T, adjust func(*serveConfig)) *rig {
	t.Helper()
	clockOffset.Store(0)
	dir := must(os.MkdirTemp("", "gw")) // 控制 socket 路径有长度上限，不用 t.TempDir
	t.Cleanup(func() { os.RemoveAll(dir) })
	r := &rig{t: t, web: newWebCA(), state: filepath.Join(dir, "s"), launch: filepath.Join(dir, "url"), caFile: filepath.Join(dir, "web-ca.pem"), enroll: freePort(), remote: freePort(), log: &syncBuffer{}}
	r.dsh = newFakeDsh(t, r.web)
	r.setLaunch("LAUNCH-TOKEN-1")
	leaf := r.web.leaf("home.example")
	certFile, keyFile := r.serverCert()
	(&deviceCA{must(x509.ParseCertificate(leaf.Certificate[0])), leaf.PrivateKey.(*ecdsa.PrivateKey)}).save(certFile, keyFile)
	os.WriteFile(r.caFile, certPEM(r.web.cert.Raw), 0o600)
	if err := initState(r.state, nowFunc()); err != nil {
		t.Fatal(err)
	}
	cfg := serveConfig{lan: "127.0.0.1:0", loopback: "127.0.0.1:0", enroll: r.enroll, remoteEnroll: r.remote, upstream: r.dsh.Listener.Addr().String(), host: canonical,
		tlsCert: certFile, tlsKey: keyFile, upstreamCA: r.caFile, launchURL: r.launch, state: r.state,
		configLine: "dsh1;origin=https://home.example:18791;lan=127.0.0.1:18791"}
	adjust(&cfg)
	r.enroll, r.remote = cfg.enroll, cfg.remoteEnroll
	r.restart = func() {
		ctx, cancel := context.WithCancel(context.Background())
		up, done := make(chan running, 1), make(chan error, 1)
		go func() {
			done <- runGateway(ctx, cfg, slog.New(slog.NewJSONHandler(r.log, nil)), func(x running) { up <- x })
		}()
		select {
		case r.run = <-up:
		case err := <-done:
			t.Fatalf("网关没有启动: %v", err)
		}
		r.stop = sync.OnceFunc(func() { cancel(); <-done })
	}
	r.restart()
	t.Cleanup(func() { r.stop() })
	return r
}

func (r *rig) setLaunch(token string) {
	if err := os.WriteFile(r.launch, []byte("https://127.0.0.1:13080/?token="+token+"\n"), 0o600); err != nil {
		r.t.Fatal(err)
	}
}

// client 是一台登记过的设备。
type client struct {
	t      *testing.T
	r      *rig
	id     string
	secret []byte
	cert   tls.Certificate
	cookie string
	source string // 非空时走本机入口并带此来源地址的 PROXY 头
	direct bool   // 走同机直连入口，不带 PROXY 头；优先于 source
	cache  tls.ClientSessionCache
	maxTLS uint16
}

// addDevice 直接写状态登记设备；完整的登记流程由 enroll_test 覆盖。
func (r *rig) addDevice(label string) *client {
	key := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	g := r.run.gw
	id, secret := randomHex(deviceIDBytes), newTOTPSecret()
	cert := must(g.ca.issue(id, &key.PublicKey, nowFunc()))
	if err := g.st.addDevice(device{ID: id, Label: label, TOTPSecret: secret, Certs: []deviceCert{{fingerprint(cert.Raw), cert.NotAfter}}}); err != nil {
		r.t.Fatal(err)
	}
	return &client{t: r.t, r: r, id: id, secret: secret, cert: tls.Certificate{Certificate: [][]byte{cert.Raw}, PrivateKey: key}, source: "203.0.113.7:4000"}
}

func (r *rig) loggedIn(label, source string) *client {
	r.t.Helper()
	c := r.addDevice(label)
	c.source = source
	if s := c.login(c.code()); s != http.StatusOK {
		r.t.Fatalf("登录失败: %d", s)
	}
	return c
}

func (c *client) code() string { return totpCode(c.secret, totpStep(nowFunc())) }

func proxyHeaderBytes(src string) []byte {
	ap := netip.MustParseAddrPort(src)
	b := append([]byte("\r\n\r\n\x00\r\nQUIT\n"), 0x21, 0x11, 0, 12)
	b = append(b, ap.Addr().AsSlice()...)
	b = append(b, 127, 0, 0, 1)
	b = binary.BigEndian.AppendUint16(b, ap.Port())
	return binary.BigEndian.AppendUint16(b, 13081)
}

func (c *client) dial(ctx context.Context) (net.Conn, error) {
	if c.direct {
		return (&net.Dialer{}).DialContext(ctx, "tcp4", c.r.run.direct)
	}
	if c.source == "" {
		return (&net.Dialer{}).DialContext(ctx, "tcp4", c.r.run.lan)
	}
	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp4", c.r.run.loopback)
	if err == nil {
		_, err = conn.Write(proxyHeaderBytes(c.source))
	}
	return conn, err
}

func (c *client) tlsConfig() *tls.Config {
	conf := &tls.Config{RootCAs: c.r.web.pool, ServerName: "home.example", ClientSessionCache: c.cache, MaxVersion: c.maxTLS}
	if c.cert.Certificate != nil {
		conf.Certificates = []tls.Certificate{c.cert}
	}
	return conf
}

func (c *client) request(method, uri string, body io.Reader, header ...string) *http.Request {
	req := must(http.NewRequest(method, "https://"+canonical, body))
	req.URL.Opaque = uri // 原样发送，不让客户端规范化路径；以 // 开头时标准库会发成绝对地址形式
	if c.cookie != "" {
		req.Header.Set("Cookie", sessionCookie+"="+c.cookie)
	}
	for i := 0; i < len(header); i += 2 {
		if header[i] == "Host" {
			req.Host = header[i+1]
		} else {
			req.Header.Add(header[i], header[i+1])
		}
	}
	return req
}

type result struct {
	status int
	header http.Header
	body   string
	err    error
}

func (x result) code() string {
	var v struct{ Code string }
	json.Unmarshal([]byte(x.body), &v)
	return v.Code
}

func (c *client) roundTrip(req *http.Request) (*http.Response, error) {
	tr := &http.Transport{TLSClientConfig: c.tlsConfig(), DisableKeepAlives: true, DisableCompression: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return c.dial(ctx) }}
	return tr.RoundTrip(req)
}

func (c *client) do(method, uri string, body io.Reader, header ...string) result {
	c.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	resp, err := c.roundTrip(c.request(method, uri, body, header...).WithContext(ctx))
	if err != nil {
		return result{err: err}
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	return result{resp.StatusCode, resp.Header, string(b), err}
}

func (c *client) get(uri string, header ...string) result {
	c.t.Helper()
	return c.do("GET", uri, nil, header...)
}

func (c *client) login(code string) int {
	c.t.Helper()
	x := c.do("POST", "/__gw/api/login", strings.NewReader(`{"code":"`+code+`"}`))
	if x.err != nil {
		c.t.Fatal(x.err)
	}
	if x.status == http.StatusOK {
		for _, ck := range (&http.Response{Header: x.header}).Cookies() {
			c.cookie = ck.Value
		}
	}
	return x.status
}

// stream 打开实时流并读到第一条消息；closed 在流断开时关闭。
func (c *client) stream() (closed chan struct{}) {
	c.t.Helper()
	resp, err := c.roundTrip(c.request("GET", "/api/feed", nil))
	if err != nil || resp.StatusCode != http.StatusOK {
		c.t.Fatalf("实时流打不开: %v %+v", err, resp)
	}
	c.t.Cleanup(func() { resp.Body.Close() })
	first := make(chan string, 1)
	closed = make(chan struct{})
	go func() {
		defer close(closed)
		br := bufio.NewReader(resp.Body)
		s, _ := br.ReadString('\n')
		first <- s
		io.Copy(io.Discard, br)
	}()
	select {
	case s := <-first:
		if s != "data: first\n" {
			c.t.Fatalf("首条消息 %q", s)
		}
	case <-time.After(time.Second):
		c.t.Fatal("1 秒内没有收到首条消息，说明被缓冲了")
	}
	return closed
}

func closedWithin(ch chan struct{}, d time.Duration) bool {
	select {
	case <-ch:
		return true
	case <-time.After(d):
		return false
	}
}

// blockExport 让 devices.json 无法替换，模拟导出写失败；返回的函数恢复原状。
func (r *rig) blockExport() (restore func()) {
	return blockFile(filepath.Join(r.state, exportDir, devicesFile))
}

// blockState 让 state.json 无法替换，模拟状态写失败。
func (r *rig) blockState() (restore func()) { return blockFile(filepath.Join(r.state, stateFile)) }

// blockFile 用非空目录占住路径，原内容放到一旁，恢复时放回。
func blockFile(p string) (restore func()) {
	must(0, os.Rename(p, p+".aside"))
	must(0, os.MkdirAll(filepath.Join(p, "x"), 0o700))
	return func() { os.RemoveAll(p); os.Rename(p+".aside", p) }
}

// onDisk 读三个落盘文件；被 blockFile 占住的取一旁的原内容。
func (r *rig) onDisk() map[string]string {
	m := map[string]string{}
	for _, n := range []string{stateFile, exportDir + "/" + sshAllowFile, exportDir + "/" + devicesFile} {
		p := filepath.Join(r.state, n)
		b, err := os.ReadFile(p)
		if err != nil {
			b = must(os.ReadFile(p + ".aside"))
		}
		m[n] = string(b)
	}
	return m
}

func (r *rig) control(req controlRequest) (last controlEvent, err error) {
	err = controlCall(context.Background(), r.state, req, func(e controlEvent) string { last = e; return "" })
	return
}

func b64(b []byte) string { return base64.StdEncoding.EncodeToString(b) }
