package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"net"
	"strings"
	"testing"
	"time"
)

// 同机直连入口 127.0.0.1:13085：不带 PROXY 头，其余准入与局域网入口完全一样。
// [req:access-gateway#real-source-address]
// [req:access-gateway#device-certificate-required]

func newDirectRig(t *testing.T) *rig {
	return newRigWith(t, func(cfg *serveConfig) { cfg.direct = "127.0.0.1:0" })
}

// directDevice 是走同机直连入口的设备。
func (r *rig) directDevice(label string) *client {
	c := r.addDevice(label)
	c.direct = true
	return c
}

func directWarned(r *rig) bool {
	return strings.Contains(r.log.String(), `"msg":"loopback_direct_unavailable"`)
}

// othersServe 确认局域网入口与带 PROXY 头的本机入口都能登录并访问 dsh。
func othersServe(t *testing.T, r *rig) {
	t.Helper()
	for _, src := range []string{"", "203.0.113.7:1"} {
		if x := r.loggedIn("其他入口"+src, src).get("/api/x"); x.status != 200 {
			t.Errorf("来源=%q 的入口不能用: %+v", src, x)
		}
	}
}

func TestLoopbackDirectListensOnlyOnLoopbackAndServesDsh(t *testing.T) {
	r := newDirectRig(t)
	if host, _, err := net.SplitHostPort(r.run.direct); err != nil || host != "127.0.0.1" {
		t.Fatalf("实际监听在 %q", r.run.direct)
	}
	if !strings.Contains(r.log.String(), `"entry":"loopback_direct"`) || directWarned(r) {
		t.Errorf("启动日志不对: %s", r.log.String())
	}
	c := r.directDevice("a")
	if s := c.login(c.code()); s != 200 {
		t.Fatalf("登录: %d", s)
	}
	if x := c.get("/api/x"); x.status != 200 || !strings.Contains(x.body, `"uri":"/api/x"`) {
		t.Errorf("没有到达 dsh: %+v", x)
	}
	// 主机名判定与其他入口相同
	if x, lan := c.get("/api/x", "Host", "127.0.0.1:13085"), r.loggedIn("b", "").get("/api/x", "Host", "127.0.0.1:13085"); x.status == 200 || x.status != lan.status || x.code() != lan.code() {
		t.Errorf("别的主机名: 直连 %+v，局域网 %+v", x, lan)
	}
	// 13081 仍然必须带 PROXY 头
	conn := must((&bareDialer{r.run.loopback}).dial())
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(2 * time.Second))
	if err := tls.Client(conn, c.tlsConfig()).Handshake(); err == nil {
		t.Error("13081 不带 PROXY 头也建立了 TLS")
	}
	othersServe(t, r)

	// 不是 IPv4 回环的地址一律不绑定，其他入口照常
	_, port, _ := net.SplitHostPort(freePort())
	for _, host := range []string{"0.0.0.0", "", "[::1]", "localhost"} {
		r := newRigWith(t, func(cfg *serveConfig) { cfg.direct = host + ":" + port })
		if r.run.direct != "" || !directWarned(r) {
			t.Errorf("%q: 监听在 %q，日志 %s", host, r.run.direct, r.log.String())
		}
		for _, at := range []string{"127.0.0.1:" + port, "[::1]:" + port} {
			if conn, err := net.DialTimeout("tcp", at, time.Second); err == nil {
				conn.Close()
				t.Errorf("%q: %s 可以连上", host, at)
			}
		}
		othersServe(t, r)
		r.stop()
	}

	// 没有配置时安静地不开
	if r := newRig(t); r.run.direct != "" || directWarned(r) {
		t.Errorf("未配置时监听在 %q，日志 %s", r.run.direct, r.log.String())
	}
}

func TestLoopbackDirectRequiresDeviceCertAndTotp(t *testing.T) {
	r := newDirectRig(t)
	c := r.directDevice("a")
	key := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	mk := func(ca *deviceCA, eku x509.ExtKeyUsage) tls.Certificate {
		tmpl := &x509.Certificate{SerialNumber: randomSerial(), Subject: pkix.Name{CommonName: c.id}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
			KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{eku}}
		return tls.Certificate{Certificate: [][]byte{must(x509.CreateCertificate(rand.Reader, tmpl, ca.cert, &key.PublicKey, ca.key))}, PrivateKey: key}
	}
	for name, cert := range map[string]tls.Certificate{"无证书": {}, "别的 CA": mk(must(newDeviceCA(time.Now())), x509.ExtKeyUsageClientAuth), "用途不对": mk(r.run.gw.ca, x509.ExtKeyUsageServerAuth)} {
		for _, v := range []uint16{tls.VersionTLS12, tls.VersionTLS13} {
			bad := *c
			bad.cert, bad.maxTLS = cert, v
			if x := bad.get("/__gw/api/status"); x.err == nil {
				t.Errorf("%s TLS=%x: 收到了 HTTP %d", name, v, x.status)
			}
		}
	}
	stray := *c
	stray.cert = mk(r.run.gw.ca, x509.ExtKeyUsageClientAuth)
	if x := stray.get("/"); x.status != 403 || x.code() != "device_unknown" {
		t.Errorf("未登记设备: %+v", x)
	}

	// 有证书、没有或用错动态码：不放行
	bad := "000000"
	if bad == c.code() {
		bad = "111111"
	}
	if x := c.get("/api/x"); x.status != 401 || x.code() != "login_required" {
		t.Errorf("未登录: %+v", x)
	}
	if s := c.login(bad); s != 401 {
		t.Errorf("错误的动态码: %d", s)
	}
	if x := c.get("/api/x"); x.status != 401 {
		t.Errorf("动态码错误之后: %+v", x)
	}
	if seen := r.dsh.seen(); len(seen) != 0 {
		t.Errorf("dsh 收到了请求: %v", seen)
	}

	// 登录后会话各入口通用，同一个码不能在别的入口再用
	code := c.code()
	if s := c.login(code); s != 200 {
		t.Fatalf("登录: %d", s)
	}
	lan := *c
	lan.direct, lan.source = false, ""
	if x := lan.get("/api/x"); x.status != 200 {
		t.Errorf("会话在局域网入口不可用: %+v", x)
	}
	if s := lan.login(code); s != 401 {
		t.Errorf("同一个码在局域网入口又能用: %d", s)
	}
	if _, err := r.control(controlRequest{Op: "revoke", ID: c.id}); err != nil {
		t.Fatal(err)
	}
	if x := c.get("/api/x"); x.status != 403 || x.code() != "device_revoked" {
		t.Errorf("吊销后: %+v", x)
	}
}

func TestLoopbackDirectUsesConnectionSourceAndSameLimits(t *testing.T) {
	r := newDirectRig(t)
	a := r.directDevice("a")
	// 不解析 PROXY 头：带了头反而握不了手，也就无法自报来源
	conn := must((&bareDialer{r.run.direct}).dial())
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(2 * time.Second))
	conn.Write(proxyHeaderBytes("9.9.9.9:1"))
	if err := tls.Client(conn, a.tlsConfig()).Handshake(); err == nil {
		t.Error("同机直连入口接受了 PROXY 头")
	}
	x := a.do("POST", "/__gw/api/login", strings.NewReader(`{"code":"`+a.code()+`"}`), "X-Forwarded-For", "9.9.9.9", "X-Real-IP", "9.9.9.9")
	if x.status != 200 {
		t.Fatalf("登录: %+v", x)
	}
	if log := r.log.String(); !strings.Contains(log, `"msg":"login","device_id":"`+a.id+`","source":"127.0.0.1"`) || strings.Contains(log, "9.9.9.9") {
		t.Errorf("审计来源不对: %s", log)
	}

	b := r.directDevice("b")
	bad := "000000"
	if bad == b.code() {
		bad = "111111"
	}
	for i := range failLimit {
		if s := b.login(bad); s != 401 {
			t.Fatalf("第 %d 次: %d", i, s)
		}
	}
	if x := b.do("POST", "/__gw/api/login", strings.NewReader(`{"code":"`+b.code()+`"}`)); x.status != 429 || x.header.Get("Retry-After") == "" {
		t.Errorf("锁定期内正确的码也应 429: %+v", x)
	}
	// 按来源 127.0.0.1 限流：同机的另一台设备也要等，别处来的不受影响
	if c := r.directDevice("c"); c.login(c.code()) != 429 {
		t.Error("同一来源应被锁定")
	}
	d := r.addDevice("d")
	d.source = "203.0.113.8:1"
	if s := d.login(d.code()); s != 200 {
		t.Errorf("其他来源受到影响: %d", s)
	}
}

func TestLoopbackDirectBindFailureKeepsOtherEntries(t *testing.T) {
	busy := must(net.Listen("tcp4", "127.0.0.1:0"))
	defer busy.Close()
	r := newRigWith(t, func(cfg *serveConfig) { cfg.direct = busy.Addr().String() })
	if r.run.direct != "" || !directWarned(r) || strings.Contains(r.log.String(), `"entry":"loopback_direct"`) {
		t.Errorf("端口被占用时监听在 %q，日志 %s", r.run.direct, r.log.String())
	}
	othersServe(t, r)
}
