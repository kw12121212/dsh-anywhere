package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestCertificateRequiredOnBothEntries(t *testing.T) {
	r := newRig(t)
	good := r.addDevice("a")
	foreign := must(newDeviceCA(time.Now()))
	key := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	mk := func(ca *deviceCA, eku x509.ExtKeyUsage) tls.Certificate {
		tmpl := &x509.Certificate{SerialNumber: randomSerial(), Subject: pkix.Name{CommonName: good.id}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
			KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{eku}}
		return tls.Certificate{Certificate: [][]byte{must(x509.CreateCertificate(rand.Reader, tmpl, ca.cert, &key.PublicKey, ca.key))}, PrivateKey: key}
	}
	for name, cert := range map[string]tls.Certificate{"无证书": {}, "别的 CA": mk(foreign, x509.ExtKeyUsageClientAuth), "用途不对": mk(r.run.gw.ca, x509.ExtKeyUsageServerAuth)} {
		for _, src := range []string{"", "203.0.113.7:1"} {
			for _, v := range []uint16{tls.VersionTLS12, tls.VersionTLS13} {
				c := *good
				c.cert, c.source, c.maxTLS = cert, src, v
				if x := c.get("/__gw/api/status"); x.err == nil {
					t.Errorf("%s 来源=%q TLS=%x: 收到了 HTTP %d", name, src, v, x.status)
				}
			}
		}
	}
	for _, src := range []string{"", "203.0.113.7:1"} {
		good.source = src
		if x := good.get("/__gw/api/status"); x.status != 200 || !strings.Contains(x.body, `"authenticated":false`) {
			t.Errorf("来源=%q: %+v", src, x)
		}
	}
	// 本家 CA 签发但不在名单里
	stray := *good
	stray.cert = mk(r.run.gw.ca, x509.ExtKeyUsageClientAuth)
	if x := stray.get("/"); x.status != 403 || x.code() != "device_unknown" {
		t.Errorf("未登记设备: %+v", x)
	}
	if len(r.dsh.seen()) != 0 {
		t.Errorf("dsh 收到了请求: %v", r.dsh.seen())
	}
}

func TestRevokedAndExpiredDevices(t *testing.T) {
	for _, v := range []uint16{tls.VersionTLS12, tls.VersionTLS13} {
		r := newRig(t)
		c := r.addDevice("a")
		c.cache, c.maxTLS = tls.NewLRUClientSessionCache(4), v
		if c.login(c.code()) != 200 || c.get("/api/x").status != 200 {
			t.Fatal("前提：登录后可用")
		}
		resumed := false
		conf := c.tlsConfig()
		conn := tls.Client(must(c.dial(context.Background())), conf)
		if conn.Handshake() == nil {
			resumed = conn.ConnectionState().DidResume
		}
		conn.Close()
		if !resumed {
			t.Fatalf("TLS %x: 前提不成立，没有发生会话恢复", v)
		}
		if _, err := r.control(controlRequest{Op: "revoke", ID: c.id}); err != nil {
			t.Fatal(err)
		}
		before := len(r.dsh.seen())
		if x := c.get("/api/x"); x.status != 403 || x.code() != "device_revoked" {
			t.Errorf("TLS %x 吊销后: %+v", v, x)
		}
		if len(r.dsh.seen()) != before {
			t.Error("吊销后 dsh 仍收到请求")
		}
		if x := c.do("POST", "/__gw/api/login", strings.NewReader(`{"code":"000000"}`)); x.code() != "device_revoked" {
			t.Errorf("吊销后还能尝试登录: %+v", x)
		}
	}
	r := newRig(t)
	c := r.loggedIn("a", "")
	advance(deviceValidity)
	if x := c.get("/api/x"); x.status != 403 || x.code() != "device_expired" {
		t.Errorf("过期: %+v", x)
	}
}

func TestLoginAndReplay(t *testing.T) {
	r := newRig(t)
	a, b := r.addDevice("a"), r.addDevice("b")
	code := a.code()
	if s := b.login(code); s != 401 {
		t.Errorf("别的设备的码不应可用: %d", s)
	}
	wrong := a.do("POST", "/__gw/api/login", strings.NewReader(`{"code":"abc"}`))
	x := a.do("POST", "/__gw/api/login", strings.NewReader(`{"code":"`+code+`"}`))
	if x.status != 200 {
		t.Fatalf("登录: %+v", x)
	}
	ck := x.header.Get("Set-Cookie")
	for _, attr := range []string{"__Host-dsh_gw_session=", "; Path=/;", "HttpOnly", "Secure", "SameSite=Strict", "Max-Age=2592000"} {
		if !strings.Contains(ck, attr) {
			t.Errorf("cookie 缺 %s: %s", attr, ck)
		}
	}
	if strings.Contains(ck, "Domain") {
		t.Errorf("cookie 不应带 Domain: %s", ck)
	}
	for range 10 {
		replay := a.do("POST", "/__gw/api/login", strings.NewReader(`{"code":"`+code+`"}`))
		if replay.status != wrong.status || replay.body != wrong.body || replay.status != 401 {
			t.Fatalf("重复使用与错码的回应应相同: %+v / %+v", replay, wrong)
		}
	}
	r.stop() // 防重放跨重启
	r.restart()
	if s := a.login(code); s != 401 {
		t.Errorf("重启后同一个码又能用: %d", s)
	}
	advance(totpPeriod * time.Second)
	if s := a.login(a.code()); s != 200 {
		t.Errorf("重复使用不应计入失败，下一个码应成功: %d", s)
	}
}

func TestConcurrentLoginWithSameCode(t *testing.T) {
	r := newRig(t)
	c := r.addDevice("a")
	code := c.code()
	var wg sync.WaitGroup
	var mu sync.Mutex
	got := map[int]int{}
	for range 12 {
		wg.Go(func() {
			x := *c
			s := x.do("POST", "/__gw/api/login", strings.NewReader(`{"code":"`+code+`"}`)).status
			mu.Lock()
			got[s]++
			mu.Unlock()
		})
	}
	wg.Wait()
	if got[200] != 1 || got[401] != 11 {
		t.Fatalf("同一个码应只成功一次: %v", got)
	}
}

func TestThrottling(t *testing.T) {
	r := newRig(t)
	a, b := r.addDevice("a"), r.addDevice("b")
	b.source = "203.0.113.8:1"
	bad := "000000"
	if bad == a.code() {
		bad = "111111"
	}
	for i := range failLimit {
		if s := a.login(bad); s != 401 {
			t.Fatalf("第 %d 次: %d", i, s)
		}
	}
	x := a.do("POST", "/__gw/api/login", strings.NewReader(`{"code":"`+a.code()+`"}`))
	if x.status != 429 || x.header.Get("Retry-After") == "" {
		t.Fatalf("锁定期内正确的码也应 429: %+v", x)
	}
	if s := b.login(b.code()); s != 200 {
		t.Errorf("其他设备受到影响: %d", s)
	}
	// 同一来源地址换一台设备也被挡住；换来源则设备自身仍锁定
	c := r.addDevice("c")
	if s := c.login(c.code()); s != 429 {
		t.Errorf("同一来源应被锁定: %d", s)
	}
	advance(time.Minute + time.Second)
	a.source = "203.0.113.9:1"
	if s := a.login(a.code()); s != 200 {
		t.Errorf("设备锁定到期后应能登录: %d", s)
	}
	advance(ipLock)
	if s := c.login(c.code()); s != 200 {
		t.Errorf("来源锁定到期后应能登录: %d", s)
	}
}

func TestSessionRules(t *testing.T) {
	r := newRig(t)
	a, b := r.loggedIn("a", ""), r.loggedIn("b", "")
	stolen := *b
	stolen.cookie = a.cookie
	if x := stolen.get("/api/x"); x.status != 401 || x.code() != "login_required" {
		t.Errorf("别的设备的 cookie: %+v", x)
	}
	anon := *a
	anon.cookie = ""
	if x := anon.get("/chat?a=1&b=2", "Accept", "text/html,*/*"); x.status != 303 || x.header.Get("Location") != "/__gw/login?next=%2Fchat%3Fa%3D1%26b%3D2" {
		t.Errorf("页面导航: %+v", x)
	}
	for _, h := range [][]string{{"Accept", "application/json"}, {"Accept", "text/html", "Upgrade", "websocket", "Connection", "Upgrade"}} {
		if x := anon.get("/chat", h...); x.status != 401 || x.code() != "login_required" {
			t.Errorf("%v: %+v", h, x)
		}
	}
	// 退出只影响自己
	if x := a.do("POST", "/__gw/api/logout", nil); x.status != 200 || !strings.Contains(x.header.Get("Set-Cookie"), "Max-Age=0") {
		t.Errorf("退出: %+v", x)
	}
	if a.get("/api/x").status != 401 || b.get("/api/x").status != 200 {
		t.Error("退出后自己应失效、别人应不受影响")
	}
	// 退出断开本会话的长连接，同一设备的另一个会话不受影响
	first := r.addDevice("c")
	if s := first.login(first.code()); s != 200 {
		t.Fatal(s)
	}
	advance(30 * time.Second)
	second := *first
	if s := second.login(second.code()); s != 200 || second.cookie == first.cookie {
		t.Fatal(s)
	}
	gone, kept := first.stream(), second.stream()
	first.do("POST", "/__gw/api/logout", nil)
	if !closedWithin(gone, time.Second) {
		t.Error("退出后本会话的流没有断开")
	}
	if closedWithin(kept, 300*time.Millisecond) {
		t.Error("退出影响了同一设备的其他会话")
	}
	// 空闲：每 6 天用一次可以一直保持，直到满 30 天
	for range 4 {
		advance(6 * 24 * time.Hour)
		if s := b.get("/api/x").status; s != 200 {
			t.Fatalf("6 天内用过不应失效: %d", s)
		}
	}
	advance(6 * 24 * time.Hour)
	if s := b.get("/api/x").status; s != 401 {
		t.Errorf("满 30 天应失效: %d", s)
	}
	if s := b.login(b.code()); s != 200 {
		t.Fatal(s)
	}
	advance(sessionIdle)
	if s := b.get("/api/x").status; s != 401 {
		t.Errorf("空闲 7 天应失效: %d", s)
	}
}

func TestLongConnectionEndsAtAbsoluteLimit(t *testing.T) {
	r := newRig(t)
	c := r.loggedIn("a", "")
	for range 4 {
		advance(6 * 24 * time.Hour)
		c.get("/api/x")
	}
	advance(6*24*time.Hour - 2*time.Second)
	if !closedWithin(c.stream(), 4*time.Second) {
		t.Error("会话满 30 天时，进行中的实时流没有断开")
	}
}

func TestRevokeDropsOnlyThatDevice(t *testing.T) {
	r := newRig(t)
	a, b := r.loggedIn("a", "203.0.113.7:1"), r.loggedIn("b", "")
	sa, sb := a.stream(), b.stream()
	wsA := a.webSocket()
	if _, err := r.control(controlRequest{Op: "revoke", ID: a.id}); err != nil {
		t.Fatal(err)
	}
	if !closedWithin(sa, time.Second) {
		t.Error("吊销后实时流没有在 1 秒内断开")
	}
	wsA.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := wsA.Read(make([]byte, 1)); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
		t.Errorf("吊销后 WebSocket 没有断开: %v", err)
	}
	if closedWithin(sb, 300*time.Millisecond) {
		t.Error("其他设备的流被断开了")
	}
	raw := string(must(os.ReadFile(filepath.Join(r.state, stateFile))))
	if strings.Contains(raw, b64(a.secret)) || !strings.Contains(raw, b64(b.secret)) {
		t.Error("吊销应删除该设备的动态码密钥，且只删它的")
	}
	if r.run.gw.st.upstream(a.id) != nil {
		t.Error("吊销后仍保留该设备的 dsh 登录")
	}
	if _, err := r.control(controlRequest{Op: "sessions-revoke"}); err != nil || !closedWithin(sb, time.Second) || b.get("/api/x").status != 401 {
		t.Errorf("注销全部会话应断开流并失效: %v", err)
	}
	if _, err := r.control(controlRequest{Op: "revoke", ID: "nope"}); err == nil {
		t.Error("吊销不存在的设备应报错")
	}
}

// webSocket 完成一次升级并验证双向可用，返回底层连接。
func (c *client) webSocket() *tls.Conn {
	c.t.Helper()
	conn := tls.Client(must(c.dial(context.Background())), c.tlsConfig())
	c.t.Cleanup(func() { conn.Close() })
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	fmt.Fprintf(conn, "GET /api/remote.mux HTTP/1.1\r\nHost: %s\r\nCookie: %s=%s\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n", canonical, sessionCookie, c.cookie)
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil || resp.StatusCode != 101 {
		c.t.Fatalf("升级失败: %v %+v", err, resp)
	}
	for _, msg := range []string{"ping-1", "ping-2"} {
		io.WriteString(conn, msg)
		b := make([]byte, len(msg))
		if _, err := io.ReadFull(br, b); err != nil || string(b) != msg {
			c.t.Fatalf("回显 %q %v", b, err)
		}
	}
	return conn
}

func TestTokenShielding(t *testing.T) {
	r := newRig(t)
	c := r.loggedIn("a", "")
	c.get("/api/x")
	before := len(r.dsh.seen())
	for uri, want := range map[string]int{"/?token=x": 400, "/?TOKEN=x": 400, "/?%74oken=x": 400, "/connect?token=x": 400, "/CONNECT/": 400, "/%63onnect": 400,
		"/x/%2e%2e/connect": 400, `/x\..\connect`: 400, "/__gw/nope": 404, "/__GW/api/status": 404, "/%5f%5fgw/x": 404} {
		if x := c.get(uri); x.status != want {
			t.Errorf("%s: %d，应为 %d", uri, x.status, want)
		}
	}
	if got := r.dsh.seen()[before:]; len(got) != 0 {
		t.Errorf("dsh 收到了 %v", got)
	}
	const media = "/api/bot/workspace-media?token=a%2Bb&download=1;x&bad=%zz"
	x := c.get(media, "Cookie", dshCookieName+"=v1.stolen.x; other=1")
	var echo struct {
		URI, Login, Host string
		Header           http.Header
	}
	json.Unmarshal([]byte(x.body), &echo)
	if x.status != 200 || echo.URI != media {
		t.Errorf("业务 token 参数应原样到达: %d %q", x.status, echo.URI)
	}
	if ck := strings.Join(echo.Header["Cookie"], ";"); strings.Contains(ck, "stolen") || strings.Contains(ck, "other") || strings.Contains(ck, "dsh_gw") || strings.Count(ck, "=") != 1 {
		t.Errorf("dsh 收到的 Cookie 应只有网关注入的登录: %q", ck)
	}
	if x.header.Get("Set-Cookie") != "" || strings.Contains(fmt.Sprint(x.header), "LAUNCH-TOKEN") {
		t.Errorf("响应泄露了 dsh 的 cookie 或 token: %v", x.header)
	}
}

func TestEachDeviceHasItsOwnUpstreamLogin(t *testing.T) {
	r := newRig(t)
	a, b := r.loggedIn("a", ""), r.loggedIn("b", "")
	login := func(c *client) string {
		var e struct{ Login string }
		json.Unmarshal([]byte(c.get("/api/x", "User-Agent", "UA-"+c.id).body), &e)
		return e.Login
	}
	la, lb := login(a), login(b)
	if la == "" || lb == "" || la == lb {
		t.Fatalf("两台设备应各有登录: %q %q", la, lb)
	}
	r.dsh.mu.Lock()
	if r.dsh.valid[la] != "UA-"+a.id {
		t.Errorf("换登录时应带设备自己的 User-Agent: %q", r.dsh.valid[la])
	}
	delete(r.dsh.valid, la) // 相当于在 dsh 里注销 a
	r.dsh.mu.Unlock()
	if login(b) != lb {
		t.Error("注销 a 影响了 b")
	}
	if n := login(a); n == "" || n == la {
		t.Errorf("a 应自动换到新登录: %q", n)
	}
	r.stop()
	r.restart()
	if login(b) != lb {
		t.Error("网关重启后应沿用已保存的登录")
	}
}

func TestUpstreamLoginRecovery(t *testing.T) {
	r := newRig(t)
	c := r.loggedIn("a", "")
	c.get("/api/x")
	count := func(s string) (n int) {
		for _, x := range r.dsh.seen() {
			if strings.HasPrefix(x, s) {
				n++
			}
		}
		return
	}
	r.dsh.expireLogins()
	if x := c.get("/page", "Accept", "text/html"); x.status != 200 {
		t.Errorf("无正文请求应自动恢复: %+v", x)
	}
	r.dsh.expireLogins()
	if x := c.do("POST", "/api/send", strings.NewReader("body")); x.status != 502 || strings.Contains(x.body, "unauthorized") {
		t.Errorf("带正文请求不能重放，应 502: %+v", x)
	}
	if n := count("POST /api/send"); n != 1 {
		t.Errorf("带正文请求被发送了 %d 次", n)
	}
	if x := c.do("POST", "/api/send", strings.NewReader("body")); x.status != 200 {
		t.Errorf("客户端重发应成功: %+v", x)
	}
	if x := c.get("/api/business-401"); x.status != 401 || len(x.body) != 333 || !strings.HasPrefix(x.body, `{"error":"provider key rejected"}`) {
		t.Errorf("业务 401 应原样返回: %d %d", x.status, len(x.body))
	}
	if n := count("GET /api/business-401"); n != 1 {
		t.Errorf("业务 401 不应触发重试: %d", n)
	}
	// dsh 重启、token 变化：旧登录仍有效时不需要重新换
	r.dsh.mu.Lock()
	r.dsh.token, r.dsh.n = "LAUNCH-TOKEN-2", 100
	r.dsh.mu.Unlock()
	if x := c.get("/api/x"); x.status != 200 {
		t.Errorf("dsh 重启后旧登录应继续可用: %+v", x)
	}
	r.dsh.expireLogins()
	exchanges := count("GET /?token=")
	for range 5 {
		if x := c.get("/api/x"); x.status != 502 {
			t.Errorf("启动 token 过时应 502: %+v", x)
		}
	}
	if n := count("GET /?token=") - exchanges; n != 1 {
		t.Errorf("换登录失败后应退避，5 个请求却换了 %d 次", n)
	}
	r.setLaunch("LAUNCH-TOKEN-2")
	time.Sleep(exchangeBackoff)
	if x := c.get("/api/x"); x.status != 200 {
		t.Errorf("启动地址更新后应恢复: %+v", x)
	}
	if upstreamDialTimeout > time.Second { // WSL 下未监听的端口会挂起，全靠这个超时
		t.Errorf("本机拨号超时过长: %v", upstreamDialTimeout)
	}
	r.dsh.Close()
	start := time.Now()
	if x := c.get("/api/x"); x.status != 502 || time.Since(start) > 3*time.Second || strings.Contains(x.body, "127.0.0.1") {
		t.Errorf("dsh 停止应快速 502 且不泄露内部地址: %+v %v", x, time.Since(start))
	}
}

// 401 的正文与方法都不能用来判断登录是否失效：真实 dsh 的首页给整页 HTML，HEAD 没有正文。
func TestUpstream401(t *testing.T) {
	r := newRig(t)
	c := r.loggedIn("a", "")
	c.get("/api/x")
	exchanges := func() (n int) {
		for _, x := range r.dsh.seen() {
			if strings.HasPrefix(x, "GET /?token=") {
				n++
			}
		}
		return
	}
	for _, method := range []string{"GET", "HEAD"} {
		before := exchanges()
		for p, body := range map[string]string{"/api/business-401": `{"error":"provider key rejected"}` + strings.Repeat(" ", 300), "/api/plain-401": "unauthorized"} {
			if method == "HEAD" {
				body = ""
			}
			if x := c.do(method, p, nil); x.err != nil || x.status != 401 || x.body != body {
				t.Errorf("%s %s 业务 401 应原样返回: %+v", method, p, x)
			}
		}
		if n := exchanges() - before; n != 0 {
			t.Errorf("%s 业务 401 不应更换登录，却换了 %d 次", method, n)
		}
		for _, p := range []string{"/", "/index.html", "/api/x"} {
			r.dsh.expireLogins()
			before = exchanges()
			if x := c.do(method, p, nil); x.err != nil || x.status != 200 {
				t.Errorf("%s %s 登录失效应自动恢复: %+v", method, p, x)
			}
			if n := exchanges() - before; n != 1 {
				t.Errorf("%s %s 应只换一次登录，实际 %d", method, p, n)
			}
		}
		// 登录刚失效、对象本身又是业务 401：换登录后仍要如实返回 401
		r.dsh.expireLogins()
		if x := c.do(method, "/api/business-401", nil); x.status != 401 || x.code() != "" {
			t.Errorf("%s 换登录后的业务 401: %+v", method, x)
		}
	}
	// 刚换的登录也不被接受：不把 dsh 自己的登录页交给客户端
	r.dsh.mu.Lock()
	r.dsh.rejectAll = true
	r.dsh.mu.Unlock()
	if x := c.get("/"); x.status != 502 || x.code() != "upstream_unavailable" {
		t.Errorf("登录一直不被接受: %+v", x)
	}
	r.dsh.mu.Lock()
	r.dsh.rejectAll = false
	r.dsh.mu.Unlock()
	// 检查地址给出意料之外的结果：判断不了，不能把可能是 dsh 登录页的内容交出去
	before := exchanges()
	for _, status := range []int{200, 302, 403, 500, 503} {
		r.dsh.mu.Lock()
		r.dsh.checkStatus = status
		r.dsh.mu.Unlock()
		if x := c.get("/api/business-401"); x.status != 502 {
			t.Errorf("检查地址返回 %d 时应 502: %+v", status, x)
		}
	}
	if n := exchanges() - before; n != 0 {
		t.Errorf("判断不了时不应更换登录，却换了 %d 次", n)
	}
	r.dsh.mu.Lock()
	r.dsh.checkStatus = 0
	r.dsh.mu.Unlock()
	// 业务 401 的正文可能很慢：要立即放行
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	resp, err := c.roundTrip(c.request("GET", "/api/slow-401", nil).WithContext(ctx))
	if err != nil || resp.StatusCode != 401 {
		t.Fatalf("慢 401 应立即返回: %v %+v", err, resp)
	}
	defer resp.Body.Close()
	b := make([]byte, 5)
	if _, err := io.ReadFull(resp.Body, b); err != nil || string(b) != `{"a":` {
		t.Errorf("%q %v", b, err)
	}
}

func TestUpstreamLoginRenewedBeforeExpiry(t *testing.T) {
	r := newRig(t)
	r.dsh.maxAge = 20 * 86400
	c := r.loggedIn("a", "")
	c.get("/api/x")
	advance(5 * 24 * time.Hour)
	c.get("/api/x")
	if r.dsh.renewed != 0 {
		t.Error("还早，不应提前换")
	}
	for range 3 {
		advance(5*24*time.Hour - time.Hour)
		if s := c.get("/api/x").status; s != 200 {
			t.Fatal(s)
		}
	}
	if r.dsh.renewed != 1 {
		t.Errorf("剩余不足一成时应带旧登录续期一次，实际 %d", r.dsh.renewed)
	}
}

func TestTransparentProxying(t *testing.T) {
	r := newRig(t)
	for _, src := range []string{"", "203.0.113.7:5"} {
		c := r.loggedIn("dev"+src, src)
		c.stream()
		c.webSocket()
		slowCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		slow, err := c.roundTrip(c.request("GET", "/api/slow", nil).WithContext(slowCtx))
		if err != nil {
			t.Fatalf("已知长度的响应被缓冲: %v", err)
		}
		got := make(chan string, 1)
		go func() { b := make([]byte, 5); io.ReadFull(slow.Body, b); got <- string(b) }()
		select {
		case s := <-got:
			if s != "first" {
				t.Errorf("分段响应: %q", s)
			}
		case <-time.After(time.Second):
			t.Error("已知长度的响应被缓冲，没有及时送达")
		}
		slow.Body.Close()
		if x := c.get("/api/file"); x.status != 200 || x.body != string(bigFile) {
			t.Errorf("下载: %d %d", x.status, len(x.body))
		}
		if x := c.get("/api/file", "Range", "bytes=1000-1999"); x.status != 206 || x.body != string(bigFile[1000:2000]) || x.header.Get("Content-Range") != fmt.Sprintf("bytes 1000-1999/%d", len(bigFile)) {
			t.Errorf("续传: %d %v", x.status, x.header)
		}
		sum := sha256.Sum256(bigFile)
		if x := c.do("POST", "/api/bot/upload", bytes.NewReader(bigFile), "Content-Type", "application/x-test"); x.status != 200 || !strings.Contains(x.body, hex.EncodeToString(sum[:])) {
			t.Errorf("上传: %+v", x.status)
		}
		x := c.do("DELETE", "/api/x%2Fy?b=2&a=1", nil, "X-Forwarded-For", "9.9.9.9", "Forwarded", "for=9.9.9.9", "X-Real-Ip", "9.9.9.9", "X-Forwarded-Host", "evil", "X-Custom", "kept")
		var e struct {
			Method, URI, Host string
			Header            http.Header
		}
		json.Unmarshal([]byte(x.body), &e)
		if e.Method != "DELETE" || e.URI != "/api/x%2Fy?b=2&a=1" || e.Host != canonical || e.Header.Get("X-Custom") != "kept" {
			t.Errorf("请求没有原样到达: %+v", e)
		}
		if strings.Contains(fmt.Sprint(e.Header), "9.9.9.9") || strings.Contains(fmt.Sprint(e.Header), "evil") {
			t.Errorf("客户端自报的转发头到达了 dsh: %v", e.Header)
		}
	}
}

func TestHostAndOrigin(t *testing.T) {
	r := newRig(t)
	c := r.loggedIn("a", "")
	before := len(r.dsh.seen())
	if x := c.get("/api/x", "Host", "192.168.0.122:13080"); x.status != 421 {
		t.Errorf("主机名: %d", x.status)
	}
	if x := c.get("//evil.example/api/x"); x.status != 421 { // 绝对地址形式：以地址里的主机名为准
		t.Errorf("绝对地址形式: %d", x.status)
	}
	for _, o := range []string{"https://evil.example", "null", "http://" + canonical} {
		if x := c.do("POST", "/api/x", nil, "Origin", o); x.status != 403 {
			t.Errorf("Origin %s: %d", o, x.status)
		}
		if x := c.do("POST", "/__gw/api/logout", nil, "Origin", o); x.status != 403 {
			t.Errorf("退出接口 Origin %s: %d", o, x.status)
		}
	}
	if len(r.dsh.seen()) != before {
		t.Error("被拒请求到达了 dsh")
	}
	if x := c.do("POST", "/api/x", nil, "Origin", "https://"+canonical); x.status != 200 {
		t.Errorf("同源: %d", x.status)
	}
}

func TestLoopbackRequiresProxyHeader(t *testing.T) {
	r := newRig(t)
	c := r.loggedIn("a", "203.0.113.50:1")
	if !strings.Contains(r.log.String(), `"source":"203.0.113.50"`) {
		t.Error("审计日志里没有真实来源地址")
	}
	// 本机入口不带头
	bare := *c
	conn := must((&bareDialer{r.run.loopback}).dial())
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(2 * time.Second))
	if err := tls.Client(conn, bare.tlsConfig()).Handshake(); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
		t.Errorf("没有 PROXY 头也建立了 TLS，或没有被断开: %v", err)
	}
	// 静默连接会在时限内断开
	silent := must((&bareDialer{r.run.loopback}).dial())
	defer silent.Close()
	silent.SetReadDeadline(time.Now().Add(proxyHeaderTimeout + 2*time.Second))
	if _, err := silent.Read(make([]byte, 1)); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
		t.Errorf("静默连接没有被断开: %v", err)
	}
	// 局域网入口不解析该头：伪造来源得不到 TLS
	lan := must((&bareDialer{r.run.lan}).dial())
	defer lan.Close()
	lan.SetDeadline(time.Now().Add(2 * time.Second))
	lan.Write(proxyHeaderBytes("9.9.9.9:1"))
	if err := tls.Client(lan, bare.tlsConfig()).Handshake(); err == nil {
		t.Error("局域网入口接受了 PROXY 头")
	}
}

func TestCertificateRenewal(t *testing.T) {
	r := newRig(t)
	c := r.loggedIn("a", "")
	if x := c.do("POST", "/__gw/api/renew", nil); x.status != 409 || x.code() != "not_due" {
		t.Errorf("还早: %+v", x)
	}
	advance(deviceValidity - 30*24*time.Hour)
	c.cookie = ""
	if x := c.do("POST", "/__gw/api/renew", nil); x.status != 401 {
		t.Errorf("没有会话不能换发: %+v", x)
	}
	if s := c.login(c.code()); s != 200 {
		t.Fatal(s)
	}
	if x := c.get("/__gw/api/status"); !strings.Contains(x.body, `"renew_due":true`) {
		t.Errorf("status: %s", x.body)
	}
	x := c.do("POST", "/__gw/api/renew", nil)
	var v struct {
		CertChain []string `json:"cert_chain"`
	}
	json.Unmarshal([]byte(x.body), &v)
	if x.status != 200 || len(v.CertChain) != 2 {
		t.Fatalf("换发: %+v", x)
	}
	if s := c.get("/api/x").status; s != 200 {
		t.Errorf("新证书启用前旧证书应继续可用: %d", s)
	}
	renewed := *c
	renewed.cert = must(tls.X509KeyPair([]byte(v.CertChain[0]), must(marshalKey(c.cert.PrivateKey))))
	restore, seen := r.blockExport(), len(r.dsh.seen())
	if x := renewed.get("/api/x"); x.status != 503 || x.code() != "state_unavailable" || len(r.dsh.seen()) != seen {
		t.Errorf("切换无法存盘时应 503 且不访问 dsh: %+v", x)
	}
	if s := c.get("/api/x").status; s != 200 {
		t.Errorf("切换没成功，旧证书应继续可用: %d", s)
	}
	restore()
	if s := renewed.get("/api/x").status; s != 200 {
		t.Errorf("新证书加原会话应可用: %d", s)
	}
	if b := string(must(os.ReadFile(filepath.Join(r.state, exportDir, devicesFile)))); strings.Count(b, `"sha256"`) != 1 || !strings.Contains(b, fingerprint(renewed.cert.Certificate[0])) {
		t.Errorf("切换后名单里应只剩新证书: %s", b)
	}
	if x := c.get("/api/x"); x.status != 403 || x.code() != "device_unknown" {
		t.Errorf("新证书启用后旧证书应失效: %+v", x)
	}
	advance(60 * 24 * time.Hour)
	if s := renewed.login(renewed.code()); s != 200 {
		t.Errorf("原到期日之后新证书应可用: %d", s)
	}
}

func TestLoginPageForBrowsers(t *testing.T) {
	r := newRig(t)
	c := r.addDevice(`<b>pc</b>`)
	x := c.get("/__gw/login?next=/chat")
	if x.status != 200 || strings.Contains(x.body, "<b>pc") || strings.Contains(x.body, "<script") || !strings.Contains(x.body, `value="/chat"`) {
		t.Errorf("登录页: %d %s", x.status, x.body)
	}
	for h, want := range map[string]string{"X-Frame-Options": "DENY", "Cache-Control": "no-store", "Referrer-Policy": "same-origin"} {
		if x.header.Get(h) != want {
			t.Errorf("%s=%q", h, x.header.Get(h))
		}
	}
	form := func(code, next string) result {
		return c.do("POST", "/__gw/login", strings.NewReader("code="+code+"&next="+next), "Content-Type", "application/x-www-form-urlencoded", "Origin", "https://"+canonical)
	}
	if x := form("000000", "/chat"); x.status != 401 || !strings.Contains(x.body, loginFailText) {
		t.Errorf("错码: %+v", x.status)
	}
	if x := form(c.code(), "//evil.example"); x.status != 303 || x.header.Get("Location") != "/" || x.header.Get("Set-Cookie") == "" {
		t.Errorf("登录: %d %v", x.status, x.header)
	}
}

func TestLogsNeverContainSecrets(t *testing.T) {
	r := newRig(t)
	c, x := r.enrollDevice("phone", "y")
	if x.err != nil {
		t.Fatal(x.err)
	}
	code := c.code()
	if c.login(code) != 200 {
		t.Fatal("登录失败")
	}
	c.get("/api/bot/workspace-media?token=QUERY-SECRET")
	c.get("/?token=QUERY-SECRET")
	r.dsh.expireLogins()
	c.get("/api/x")
	c.do("POST", "/__gw/api/login", strings.NewReader(`{"code":"918273"}`))
	r.dsh.Close()
	c.get("/api/x?q=QUERY-SECRET")
	r.control(controlRequest{Op: "revoke", ID: c.id})
	log := r.log.String()
	for name, s := range map[string]string{"动态码": code, "错误的码": "918273", "密钥": encodeSecret(c.secret), "密钥(b64)": b64(c.secret), "会话": c.cookie, "启动 token": "LAUNCH-TOKEN",
		"查询串": "QUERY-SECRET", "注册码": x.token, "dsh 登录": "v1.login"} {
		if s == "" || strings.Contains(log, s) {
			t.Errorf("日志含有%s，或测试没有取到它", name)
		}
	}
	for _, ev := range []string{"enroll_enrolled", "login", "login_failed", "device_revoked", "upstream_error"} {
		if !strings.Contains(log, `"msg":"`+ev+`"`) {
			t.Errorf("缺少审计事件 %s", ev)
		}
	}
}

func TestExportsFollowDeviceChanges(t *testing.T) {
	r := newRig(t)
	st := r.run.gw.st
	pc := device{ID: "pc", SSH: true, TOTPSecret: newTOTPSecret(), Certs: []deviceCert{{strings.Repeat("ab", 32), nowFunc().Add(time.Hour)}}}
	st.addDevice(pc)
	phone := r.addDevice("phone")
	read := func(n string) string { return string(must(os.ReadFile(filepath.Join(r.state, exportDir, n)))) }
	lines := strings.Split(strings.TrimSpace(read(sshAllowFile)), "\n")
	if !strings.HasPrefix(lines[0], "#") || !slices.Equal(lines[1:], []string{pc.Certs[0].SHA256}) {
		t.Errorf("只有允许 SSH 的设备应在名单里: %q", lines)
	}
	r.control(controlRequest{Op: "revoke", ID: "pc"})
	if strings.Contains(read(sshAllowFile), pc.Certs[0].SHA256) {
		t.Error("吊销后仍在 SSH 名单里")
	}
	var v struct {
		Schema  string
		Devices []exportedDevice
	}
	if err := json.Unmarshal([]byte(read(devicesFile)), &v); err != nil || v.Schema != devicesExportSchema || len(v.Devices) != 2 {
		t.Fatalf("%v %+v", err, v)
	}
	if v.Devices[0].Status != statusRevoked || v.Devices[1].Status != statusActive || v.Devices[1].DeviceID != phone.id {
		t.Errorf("%+v", v.Devices)
	}
	if strings.Contains(read(devicesFile), "phone") || strings.Contains(read(devicesFile), "totp") {
		t.Error("导出文件不应含设备名或密钥")
	}
}

func TestExportFailureIsReported(t *testing.T) {
	r := newRig(t)
	c := r.loggedIn("a", "")
	flow := c.stream()
	if _, err := r.control(controlRequest{Op: "revoke"}); !strings.Contains(fmt.Sprint(err), errNoDevice.Error()) || closedWithin(flow, 100*time.Millisecond) {
		t.Errorf("空的设备 ID 不应影响任何设备: %v", err)
	}
	restore := r.blockExport()
	if _, err := r.control(controlRequest{Op: "revoke", ID: c.id}); err == nil {
		t.Error("名单写不出去时吊销不应报成功")
	}
	if !closedWithin(flow, time.Second) || c.get("/api/x").code() != "device_revoked" {
		t.Error("即使写盘失败也要当场断开并拒绝")
	}
	if err := r.run.gw.st.addDevice(device{ID: "x", Certs: []deviceCert{{strings.Repeat("cd", 32), nowFunc().Add(time.Hour)}}}); err == nil {
		t.Error("名单写不出去时登记不应成功")
	}
	if b := string(must(os.ReadFile(filepath.Join(r.state, stateFile)))); strings.Contains(b, "cdcd") {
		t.Error("登记失败的设备留在了状态文件里，重启后会生效")
	}
	restore()
	if _, err := r.control(controlRequest{Op: "revoke", ID: c.id}); err != nil {
		t.Errorf("恢复后重试应成功: %v", err)
	}
	if b := string(must(os.ReadFile(filepath.Join(r.state, exportDir, devicesFile)))); !strings.Contains(b, statusRevoked) || strings.Contains(b, "cdcd") {
		t.Errorf("名单: %s", b)
	}
}

// 握手时要告诉客户端接受哪个 CA，浏览器与 Android 才能挑出正确的证书。
func TestHandshakeNamesDeviceCA(t *testing.T) {
	r := newRig(t)
	c := r.addDevice("a")
	conf := c.tlsConfig()
	var offered [][]byte
	conf.Certificates = nil
	conf.GetClientCertificate = func(i *tls.CertificateRequestInfo) (*tls.Certificate, error) {
		offered = i.AcceptableCAs
		return &c.cert, nil
	}
	conn := tls.Client(must(c.dial(context.Background())), conf)
	defer conn.Close()
	if err := conn.Handshake(); err != nil {
		t.Fatal(err)
	}
	if len(offered) != 1 || !bytes.Equal(offered[0], r.run.gw.ca.cert.RawSubject) {
		t.Errorf("CA 提示: %d 项", len(offered))
	}
}

// 换证切换写到一半失败：三个文件都要回到切换前，重启后旧证书仍可用。
func TestCertificateSwitchRollsBack(t *testing.T) {
	for name, block := range map[string]func(*rig) func(){"名单写不进": (*rig).blockExport, "状态写不进": (*rig).blockState} {
		t.Run(name, func(t *testing.T) {
			r := newRig(t)
			c := r.loggedIn("a", "")
			st := r.run.gw.st
			st.mu.Lock()
			st.find(c.id).SSH = true
			st.mu.Unlock()
			advance(deviceValidity - 30*24*time.Hour)
			c.cookie = ""
			if s := c.login(c.code()); s != 200 {
				t.Fatal(s)
			}
			c.get("/api/x") // 先把 dsh 登录存好，免得之后的保存掩盖没有恢复的文件
			x := c.do("POST", "/__gw/api/renew", nil)
			var v struct {
				CertChain []string `json:"cert_chain"`
			}
			if json.Unmarshal([]byte(x.body), &v); x.status != 200 || len(v.CertChain) != 2 {
				t.Fatalf("换发: %+v", x)
			}
			renewed := *c
			renewed.cert = must(tls.X509KeyPair([]byte(v.CertChain[0]), must(marshalKey(c.cert.PrivateKey))))
			before := r.onDisk()
			restore := block(r)
			if x := renewed.get("/api/x"); x.status != 503 || x.code() != "state_unavailable" {
				t.Errorf("应 503: %+v", x)
			}
			for n, want := range before {
				if got := r.onDisk()[n]; got != want {
					t.Errorf("%s 没有恢复:\n%s\n应为:\n%s", n, got, want)
				}
			}
			restore()
			r.stop()
			r.restart()
			if x := c.get("/api/x"); x.status != 200 {
				t.Errorf("重启后旧证书应仍可用: %+v", x)
			}
			if s := renewed.get("/api/x").status; s != 200 {
				t.Errorf("恢复后切换应成功: %d", s)
			}
			if x := c.get("/api/x"); x.code() != "device_unknown" {
				t.Errorf("切换后旧证书应失效: %+v", x)
			}
		})
	}
}

// 登记与换发失败同样要恢复全部文件；吊销则相反，失败也不恢复设备。
func TestFailedWritesLeaveNoTrace(t *testing.T) {
	for name, block := range map[string]func(*rig) func(){"名单写不进": (*rig).blockExport, "状态写不进": (*rig).blockState} {
		t.Run(name, func(t *testing.T) {
			r := newRig(t)
			st := r.run.gw.st
			old := deviceCert{strings.Repeat("ab", 32), nowFunc().Add(time.Hour)}
			if err := st.addDevice(device{ID: "pc", SSH: true, TOTPSecret: newTOTPSecret(), Certs: []deviceCert{old}}); err != nil {
				t.Fatal(err)
			}
			before := r.onDisk()
			restore := block(r)
			fresh := deviceCert{strings.Repeat("cd", 32), nowFunc().Add(time.Hour)}
			if st.addDevice(device{ID: "new", SSH: true, Certs: []deviceCert{fresh}}) == nil || st.addCert("pc", fresh) == nil {
				t.Error("写失败时登记与换发都应报错")
			}
			for n, want := range before {
				if got := r.onDisk()[n]; got != want {
					t.Errorf("%s 没有恢复:\n%s", n, got)
				}
			}
			if _, s := st.lookup(fresh.SHA256); s != deviceUnknown {
				t.Errorf("失败的证书仍被承认: %v", s)
			}
			// 吊销：报错，但当场生效，恢复后重试即落盘
			if _, err := r.control(controlRequest{Op: "revoke", ID: "pc"}); err == nil || !strings.Contains(err.Error(), "重试") {
				t.Errorf("吊销写失败应报错并提示重试: %v", err)
			}
			if _, s := st.lookup(old.SHA256); s != deviceRevoked {
				t.Errorf("吊销失败后设备又可用了: %v", s)
			}
			restore()
			if _, err := r.control(controlRequest{Op: "revoke", ID: "pc"}); err != nil {
				t.Fatal(err)
			}
			r.stop()
			r.restart()
			if _, s := r.run.gw.st.lookup(old.SHA256); s != deviceRevoked {
				t.Errorf("重试成功后重启: %v", s)
			}
		})
	}
}

// 过期证书留在两个名单里，由读取方按有效期判断。
func TestExportsKeepExpiredCertificates(t *testing.T) {
	r := newRig(t)
	fp := strings.Repeat("ab", 32)
	if err := r.run.gw.st.addDevice(device{ID: "pc", SSH: true, Certs: []deviceCert{{fp, nowFunc().Add(time.Hour)}}}); err != nil {
		t.Fatal(err)
	}
	advance(2 * time.Hour)
	r.addDevice("other") // 触发重新生成
	var v struct{ Devices []exportedDevice }
	files := r.onDisk()
	json.Unmarshal([]byte(files[exportDir+"/"+devicesFile]), &v)
	if !strings.Contains(files[exportDir+"/"+sshAllowFile], fp) || len(v.Devices) != 2 || v.Devices[0].SHA256 != fp || v.Devices[0].Status != statusActive || v.Devices[0].NotAfter.After(nowFunc()) {
		t.Errorf("%+v\n%s", v, files[exportDir+"/"+sshAllowFile])
	}
}
