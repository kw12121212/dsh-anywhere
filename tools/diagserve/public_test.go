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
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	mrand "math/rand/v2"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

const testHost = "home.example"

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}
func (l *lockedBuffer) String() string { l.mu.Lock(); defer l.mu.Unlock(); return l.b.String() }

type testCA struct {
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
}

func newTestCA(name string) *testCA {
	key := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	t := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: name}, NotBefore: time.Now().Add(-400 * 24 * time.Hour),
		NotAfter: time.Now().Add(time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	return &testCA{must(x509.ParseCertificate(must(x509.CreateCertificate(rand.Reader, t, t, &key.PublicKey, key)))), key}
}

func (ca *testCA) issue(cn string, notAfter time.Time, eku x509.ExtKeyUsage) tls.Certificate {
	key := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	t := &x509.Certificate{SerialNumber: must(rand.Int(rand.Reader, big.NewInt(1<<62))), Subject: pkix.Name{CommonName: cn}, NotBefore: notAfter.Add(-300 * 24 * time.Hour), NotAfter: notAfter,
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{eku}}
	if eku == x509.ExtKeyUsageServerAuth {
		t.DNSNames = []string{cn}
	}
	return tls.Certificate{Certificate: [][]byte{must(x509.CreateCertificate(rand.Reader, t, ca.cert, &key.PublicKey, ca.key))}, PrivateKey: key}
}

func pemFile(path, kind string, der []byte) string {
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: der}), 0o600); err != nil {
		panic(err)
	}
	return path
}

func fp(c tls.Certificate) string {
	s := sha256.Sum256(c.Certificate[0])
	return hex.EncodeToString(s[:])
}

type listEntry struct {
	SHA256   string    `json:"sha256"`
	DeviceID string    `json:"device_id"`
	Status   string    `json:"status"`
	NotAfter time.Time `json:"not_after"`
}

type publicRig struct {
	t         *testing.T
	webCA     *testCA
	deviceCA  *testCA
	updates   string
	storePath string
	devices   string
	cfg       publicConfig
	at        listening
	log       *lockedBuffer
	list      []listEntry
	stop      func()
	start     func()
}

func newPublicRig(t *testing.T, adjust ...func(*publicConfig)) *publicRig {
	t.Helper()
	dir := t.TempDir()
	r := &publicRig{t: t, webCA: newTestCA("web"), deviceCA: newTestCA("device"), updates: filepath.Join(dir, "updates"),
		storePath: filepath.Join(dir, "store.json"), devices: filepath.Join(dir, "devices.json"), log: &lockedBuffer{}}
	must(0, os.Mkdir(r.updates, 0o700))
	r.asset("latest.json", []byte(`{"version_name":"1.14.0"}`))
	r.asset("DSH-Anywhere-1.14.0.apk", []byte("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"))
	r.asset("secret.txt", []byte("SECRET"))
	r.writeList()
	leaf := r.webCA.issue(testHost, time.Now().Add(time.Hour), x509.ExtKeyUsageServerAuth)
	r.cfg = publicConfig{host: testHost, lan: "192.168.0.122", relay: "203.0.113.10", devices: r.devices,
		tlsCert:   pemFile(filepath.Join(dir, "web.pem"), "CERTIFICATE", leaf.Certificate[0]),
		tlsKey:    pemFile(filepath.Join(dir, "web-key.pem"), "PRIVATE KEY", must(x509.MarshalPKCS8PrivateKey(leaf.PrivateKey))),
		deviceCA:  pemFile(filepath.Join(dir, "device-ca.pem"), "CERTIFICATE", r.deviceCA.cert.Raw),
		lanListen: "127.0.0.1:0", relayListen: "127.0.0.1:0", tailnetListen: "127.0.0.1:0", idle: downloadIdle}
	for _, f := range adjust {
		f(&r.cfg)
	}
	r.start = func() {
		ctx, cancel := context.WithCancel(context.Background())
		up, done := make(chan listening, 1), make(chan error, 1)
		go func() {
			done <- serveContext(ctx, serveOptions{listen: "127.0.0.1:0", store: r.storePath, updates: r.updates, public: &r.cfg},
				slog.New(slog.NewJSONHandler(r.log, nil)), func(l listening) { up <- l })
		}()
		select {
		case r.at = <-up:
		case err := <-done:
			t.Fatalf("服务没有启动: %v", err)
		}
		r.stop = sync.OnceFunc(func() { cancel(); <-done })
	}
	r.start()
	t.Cleanup(func() { r.stop() })
	return r
}

func (r *publicRig) asset(name string, b []byte) {
	must(0, os.WriteFile(filepath.Join(r.updates, name), b, 0o600))
}

// writeList 与 dsh-authgw 一样用重命名整体替换名单。
func (r *publicRig) writeList() {
	b := must(json.Marshal(map[string]any{"schema": "dsh-devices/1", "devices": append([]listEntry{}, r.list...)}))
	must(0, os.WriteFile(r.devices+".tmp", b, 0o600))
	must(0, os.Rename(r.devices+".tmp", r.devices))
}

func (r *publicRig) device(status string, notAfter time.Time) tls.Certificate {
	c := r.deviceCA.issue("dev", notAfter, x509.ExtKeyUsageClientAuth)
	if status != "" {
		r.list = append(r.list, listEntry{fp(c), fmt.Sprintf("dev%d", len(r.list)+1), status, notAfter})
		r.writeList()
	}
	return c
}

func (r *publicRig) good() tls.Certificate { return r.device("active", time.Now().Add(time.Hour)) }

func proxyBytes(src string) []byte {
	ap := netip.MustParseAddrPort(src)
	b := append([]byte("\r\n\r\n\x00\r\nQUIT\n"), 0x21, 0x11, 0, 12)
	b = append(b, ap.Addr().AsSlice()...)
	b = append(b, 127, 0, 0, 1)
	b = binary.BigEndian.AppendUint16(b, ap.Port())
	return binary.BigEndian.AppendUint16(b, 18792)
}

const defaultSource = "203.0.113.7:4000"

// dial 连到某个入口；公网中转入口先写来源地址头，两个 HTTPS 入口完成 TLS 握手。
func (r *publicRig) dial(entry string, cert *tls.Certificate, source string) (net.Conn, error) {
	addr := map[string]string{"management": r.at.management, "lan": r.at.lan, "relay": r.at.relay, "tailnet": r.at.tailnet}[entry]
	c, err := net.DialTimeout("tcp4", addr, 3*time.Second)
	if err != nil {
		return nil, err
	}
	r.t.Cleanup(func() { c.Close() })
	_ = c.SetDeadline(time.Now().Add(8 * time.Second))
	if entry == "relay" && source != "" {
		c.Write(proxyBytes(source))
	}
	if entry != "lan" && entry != "relay" {
		return c, nil
	}
	conf := &tls.Config{RootCAs: x509.NewCertPool(), ServerName: testHost}
	conf.RootCAs.AddCert(r.webCA.cert)
	if cert != nil {
		conf.GetClientCertificate = func(*tls.CertificateRequestInfo) (*tls.Certificate, error) { return cert, nil }
	}
	tc := tls.Client(c, conf)
	return tc, tc.Handshake()
}

type reply struct {
	status int
	header http.Header
	body   string
	err    error
}

func (x reply) code() string {
	var v struct {
		OK   *bool
		Code string
	}
	if json.Unmarshal([]byte(x.body), &v) != nil || v.OK == nil || *v.OK {
		return ""
	}
	return v.Code
}

// raw 原样发送请求行，不经过会规范化路径的客户端。
func raw(c net.Conn, method, target, body string, header ...string) reply {
	var b strings.Builder
	fmt.Fprintf(&b, "%s %s HTTP/1.1\r\nHost: %s:18791\r\n", method, target, testHost)
	for i := 0; i < len(header); i += 2 {
		fmt.Fprintf(&b, "%s: %s\r\n", header[i], header[i+1])
	}
	if body != "" {
		fmt.Fprintf(&b, "Content-Length: %d\r\n", len(body))
	}
	if _, err := io.WriteString(c, b.String()+"\r\n"+body); err != nil {
		return reply{err: err}
	}
	resp, err := http.ReadResponse(bufio.NewReader(c), &http.Request{Method: method})
	if err != nil {
		return reply{err: err}
	}
	defer resp.Body.Close()
	rb, err := io.ReadAll(resp.Body)
	return reply{resp.StatusCode, resp.Header, string(rb), err}
}

func (r *publicRig) do(entry string, cert *tls.Certificate, method, target, body string, header ...string) reply {
	r.t.Helper()
	c, err := r.dial(entry, cert, defaultSource)
	if err != nil {
		return reply{err: err}
	}
	defer c.Close()
	return raw(c, method, target, body, append(header, "Connection", "close")...)
}

func reportBody(id int) string {
	return string(must(json.Marshal(submitRequest{Reports: []Report{testReport(fixedUUID(id), PlatformDshAndroid, KindCrash, "2026-12-08T10:00:00Z", "1.14.0", "boom", "")}})))
}

func (r *publicRig) issueCount() int {
	r.t.Helper()
	x := r.do("management", nil, "GET", "/api/diagnostics/issues", "")
	var v struct{ Issues []json.RawMessage }
	if x.status != 200 || json.Unmarshal([]byte(x.body), &v) != nil {
		r.t.Fatalf("管理入口读问题列表: %+v", x)
	}
	return len(v.Issues)
}

const (
	pathDiscovery = "/api/discovery/v1"
	pathLatest    = "/dsh-updates/latest.json"
	pathReports   = "/api/diagnostics/reports"
)

// 覆盖 entry-permissions：入口 × 证书状态 × 全部接口的权限矩阵。
func TestPublicPermissionMatrix(t *testing.T) {
	r := newPublicRig(t)
	good := r.good()
	revoked := r.device("revoked", time.Now().Add(time.Hour))
	expired := r.device("active", time.Now().Add(-time.Hour))
	unknown := r.device("", time.Now().Add(time.Hour))
	for _, tc := range []struct {
		name, entry        string
		cert               *tls.Certificate
		discovery, gated   int
		code               string
		managementExpected int
	}{
		{"局域网无证书", "lan", nil, 200, 401, "device_certificate_required", 401},
		{"局域网有效证书", "lan", &good, 200, 200, "", 404},
		{"局域网已吊销", "lan", &revoked, 200, 403, "device_revoked", 403},
		{"局域网已过期", "lan", &expired, 200, 403, "device_expired", 403},
		{"局域网未登记", "lan", &unknown, 200, 403, "device_unknown", 403},
		{"中转有效证书", "relay", &good, 200, 200, "", 404},
		{"中转已吊销", "relay", &revoked, 403, 403, "device_revoked", 403},
		{"中转已过期", "relay", &expired, 403, 403, "device_expired", 403},
		{"中转未登记", "relay", &unknown, 403, 403, "device_unknown", 403},
		{"Tailscale", "tailnet", nil, 200, 200, "", 404},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := r.issueCount()
			for _, m := range []string{"GET", "HEAD"} {
				if x := r.do(tc.entry, tc.cert, m, pathDiscovery, ""); x.err != nil || x.status != tc.discovery {
					t.Errorf("%s 发现内容: %+v", m, x)
				}
				if x := r.do(tc.entry, tc.cert, m, pathLatest, ""); x.err != nil || x.status != tc.gated || (m == "GET" && x.code() != tc.code) {
					t.Errorf("%s 更新: %+v", m, x)
				}
			}
			if x := r.do(tc.entry, tc.cert, "POST", pathReports, reportBody(900+before), "Content-Type", "application/json"); x.status != tc.gated || x.code() != tc.code {
				t.Errorf("上报: %+v", x)
			}
			if got := r.issueCount(); (tc.gated != 200 && got != before) || (tc.gated == 200 && got == 0) {
				t.Errorf("问题数 %d → %d", before, got)
			}
			for _, x := range [][2]string{{"GET", "/healthz"}, {"GET", "/api/diagnostics/issues"}, {"GET", "/api/diagnostics/issues/x"},
				{"POST", "/api/diagnostics/issues/x/status"}, {"POST", "/api/diagnostics/import"}, {"GET", "/"}, {"GET", "/dsh-updates/"}, {"GET", "/dsh-updates/secret.txt"}} {
				if y := r.do(tc.entry, tc.cert, x[0], x[1], ""); y.status != tc.managementExpected {
					t.Errorf("%s %s: %d，应为 %d", x[0], x[1], y.status, tc.managementExpected)
				}
			}
		})
	}
	if x := r.do("management", nil, "GET", "/healthz", ""); x.status != 200 {
		t.Errorf("管理入口应保留原有接口: %+v", x)
	}
}

// 没有证书或证书不是本家签发时，中转入口在 TLS 阶段就拒绝；局域网入口拒绝别家证书。
func TestForeignCertificatesFailInTLS(t *testing.T) {
	r := newPublicRig(t)
	foreign := newTestCA("other").issue("dev", time.Now().Add(time.Hour), x509.ExtKeyUsageClientAuth)
	wrongUse := r.deviceCA.issue(testHost, time.Now().Add(time.Hour), x509.ExtKeyUsageServerAuth)
	for name, tc := range map[string]struct {
		entry string
		cert  *tls.Certificate
	}{"中转无证书": {"relay", nil}, "中转别家证书": {"relay", &foreign}, "中转用途不对": {"relay", &wrongUse}, "局域网别家证书": {"lan", &foreign}, "局域网用途不对": {"lan", &wrongUse}} {
		if x := r.do(tc.entry, tc.cert, "GET", pathDiscovery, ""); x.err == nil {
			t.Errorf("%s: 收到了 HTTP %d", name, x.status)
		}
	}
}

// 覆盖 device-status-enforced：名单变化对已打开的连接立即生效，恢复会话不能绕过，名单出问题时拒绝。
func TestDeviceListIsCheckedPerRequest(t *testing.T) {
	r := newPublicRig(t)
	dev := r.good()
	conn := must(r.dial("lan", &dev, ""))
	if x := raw(conn, "GET", pathLatest, ""); x.status != 200 {
		t.Fatalf("%+v", x)
	}
	r.list[0].Status = "revoked"
	r.writeList()
	if x := raw(conn, "GET", pathLatest, ""); x.status != 403 || x.code() != "device_revoked" {
		t.Errorf("同一连接上吊销应立即生效: %+v", x)
	}
	r.list[0].Status = "active"
	r.writeList()
	broken := map[string]string{"截断": `{"schema":"dsh-devices/1","devices":[{"sha`, "版本不符": `{"schema":"dsh-devices/2","devices":[]}`, "状态不认识": `{"schema":"dsh-devices/1","devices":[{"sha256":"` + fp(dev) + `","device_id":"d","status":"maybe"}]}`, "空文件": "", "缺失": "-",
		"没有 devices": `{"schema":"dsh-devices/1"}`, "devices 为 null": `{"schema":"dsh-devices/1","devices":null}`, "没有到期时间": `{"schema":"dsh-devices/1","devices":[{"sha256":"` + fp(dev) + `","device_id":"d","status":"active"}]}`,
		"指纹是大写":   `{"schema":"dsh-devices/1","devices":[{"sha256":"` + strings.ToUpper(fp(dev)) + `","device_id":"d","status":"active","not_after":"2030-01-01T00:00:00Z"}]}`,
		"重复条目":    `{"schema":"dsh-devices/1","devices":[{"sha256":"` + fp(dev) + `","device_id":"d","status":"active","not_after":"2030-01-01T00:00:00Z"},{"sha256":"` + fp(dev) + `","device_id":"d","status":"revoked","not_after":"2030-01-01T00:00:00Z"}]}`,
		"后面有多余内容": `{"schema":"dsh-devices/1","devices":[]} x`}
	for name, content := range broken {
		if x := r.do("relay", &dev, "GET", pathLatest, ""); x.status != 200 {
			t.Fatalf("%s 之前应可用: %+v", name, x)
		}
		if content == "-" {
			os.Remove(r.devices)
		} else {
			os.WriteFile(r.devices, []byte(content), 0o600)
		}
		for _, entry := range []string{"lan", "relay"} {
			if x := r.do(entry, &dev, "GET", pathLatest, ""); x.status != 503 || x.code() != "device_list_unavailable" {
				t.Errorf("名单%s时 %s 应 503: %+v", name, entry, x)
			}
		}
		if r.do("tailnet", nil, "GET", pathLatest, "").status != 200 || r.do("lan", nil, "GET", pathDiscovery, "").status != 200 || r.do("management", nil, "GET", "/healthz", "").status != 200 {
			t.Errorf("名单%s不应影响不依赖它的入口", name)
		}
		r.writeList()
	}
	// 原地改写、长度与修改时间都不变，也要立即生效
	if x := r.do("lan", &dev, "GET", pathLatest, ""); x.status != 200 {
		t.Fatalf("%+v", x)
	}
	info := must(os.Stat(r.devices))
	b := must(os.ReadFile(r.devices))
	must(0, os.WriteFile(r.devices, bytes.Replace(b, []byte(fp(dev)[:4]), []byte("0000"), 1), 0o600))
	must(0, os.Chtimes(r.devices, info.ModTime(), info.ModTime()))
	if x := r.do("lan", &dev, "GET", pathLatest, ""); x.status != 403 || x.code() != "device_unknown" {
		t.Errorf("原地改写后: %+v", x)
	}
	r.writeList()
	if s := r.log.String(); strings.Count(s, "设备名单不可用") != len(broken) || strings.Count(s, "设备名单已恢复") != len(broken) {
		t.Errorf("名单不可用与恢复应各记 %d 次:\n%s", len(broken), s)
	}
	// TLS 会话恢复
	cache := tls.NewLRUClientSessionCache(4)
	for i, want := range []int{200, 403} {
		if i == 1 {
			r.list[0].Status = "revoked"
			r.writeList()
		}
		c := must(net.Dial("tcp4", r.at.lan))
		c.SetDeadline(time.Now().Add(5 * time.Second))
		conf := &tls.Config{RootCAs: x509.NewCertPool(), ServerName: testHost, Certificates: []tls.Certificate{dev}, ClientSessionCache: cache}
		conf.RootCAs.AddCert(r.webCA.cert)
		tc := tls.Client(c, conf)
		x := raw(tc, "GET", pathLatest, "", "Connection", "close")
		tc.Close()
		if x.status != want || (i == 1 && !tc.ConnectionState().DidResume) {
			t.Errorf("第 %d 次: %+v resumed=%v", i, x, tc.ConnectionState().DidResume)
		}
	}
}

type discoveryDoc struct {
	Schema      string    `json:"schema"`
	GeneratedAt time.Time `json:"generated_at"`
	TTL         int       `json:"cache_ttl_seconds"`
	Services    map[string]struct {
		URL    string
		Auth   string
		Routes []struct{ Kind, Dial string }
	} `json:"services"`
}

// 覆盖 discovery-document。
func TestDiscoveryDocument(t *testing.T) {
	r := newPublicRig(t)
	x := r.do("lan", nil, "GET", pathDiscovery, "", "Origin", "https://evil.example")
	var d discoveryDoc
	dec := json.NewDecoder(strings.NewReader(x.body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&d); err != nil {
		t.Fatalf("%v\n%s", err, x.body)
	}
	if d.Schema != "dsh-discovery/1" || d.TTL != 300 || d.GeneratedAt.IsZero() || len(d.Services) != 3 {
		t.Errorf("%+v", d)
	}
	for name, want := range map[string][3]string{"dsh": {"https://home.example:13080", "mtls+totp", "13080"},
		"updates": {"https://home.example:18791/dsh-updates/", "mtls", "18791"}, "diagnostics": {"https://home.example:18791/api/diagnostics/reports", "mtls", "18791"}} {
		s := d.Services[name]
		routes := fmt.Sprint(s.Routes)
		if s.URL != want[0] || s.Auth != want[1] || routes != fmt.Sprintf("[{lan 192.168.0.122:%[1]s} {relay 203.0.113.10:%[1]s} {tailscale home.example:%[1]s}]", want[2]) {
			t.Errorf("%s: %+v", name, s)
		}
	}
	for _, bad := range []string{"127.0.0.1", "localhost", "18792", "18793", "13081", "token", "secret"} {
		if strings.Contains(x.body, bad) {
			t.Errorf("发现内容不应出现 %q", bad)
		}
	}
	if x.header.Get("Cache-Control") != "public, max-age=300" || !strings.HasPrefix(x.header.Get("Content-Type"), "application/json") {
		t.Errorf("响应头: %v", x.header)
	}
	for k := range x.header {
		if strings.HasPrefix(k, "Access-Control-") {
			t.Errorf("不应带跨域许可头 %s", k)
		}
	}
	tag := x.header.Get("Etag")
	if h := r.do("lan", nil, "HEAD", pathDiscovery, ""); h.status != 200 || h.body != "" || h.header.Get("Etag") != tag || tag == "" {
		t.Errorf("HEAD: %+v", h)
	}
	r.stop()
	time.Sleep(1100 * time.Millisecond) // generated_at 精确到秒
	r.start()
	if y := r.do("lan", nil, "GET", pathDiscovery, "", "If-None-Match", tag); y.status != 304 || y.body != "" {
		t.Errorf("地址没变，重启后仍应 304: %+v", y)
	}
	if y := r.do("management", nil, "GET", pathDiscovery, ""); y.status != 200 {
		t.Errorf("管理入口也应能查看发现内容: %+v", y)
	}
	r.stop()
	r.cfg.relay = ""
	r.start()
	y := r.do("lan", nil, "GET", pathDiscovery, "", "If-None-Match", tag)
	if y.status != 200 || strings.Contains(y.body, "relay") || strings.Count(y.body, `"tailscale"`) != 3 {
		t.Errorf("没有公网中转时不应列出该路线，且 ETag 应变化: %+v", y)
	}
}

// 覆盖 exact-public-paths：原始字节发送各种写法，只能是 404，绝无重定向。
func TestPublicPathVariantsAre404(t *testing.T) {
	r := newPublicRig(t)
	dev := r.good()
	must(0, os.Mkdir(filepath.Join(r.updates, "nested"), 0o700))
	r.asset("nested/latest.json", []byte("NESTED"))
	must(0, os.Symlink(filepath.Join(r.updates, "secret.txt"), filepath.Join(r.updates, "DSH-Anywhere-9.9.9.apk")))
	must(0, os.Mkdir(filepath.Join(r.updates, "DSH-Anywhere-8.8.8.apk"), 0o700))
	for _, target := range []string{
		"/dsh-updates/../api/diagnostics/issues", "/dsh-updates/./latest.json", "/dsh-updates/%2e%2e/store.json", "/dsh-updates/..%2fstore.json", "/dsh-updates/%252e%252e/store.json",
		`/dsh-updates/..\store.json`, `/dsh-updates\latest.json`, "/dsh-updates/%5c..%5cstore.json", "/dsh-updates//latest.json", "//dsh-updates/latest.json", "//api/discovery/v1", "/api//discovery/v1",
		"/api/discovery/v1/", "/api/discovery/v1/..", "/api/discovery/../diagnostics/issues", "/api/%64iscovery/v1", "/dsh-updates/%6catest.json", "/dsh-updates/latest%2ejson", "/API/discovery/v1",
		"/dsh-updates", "/dsh-updates/", "/dsh-updates/nested/latest.json", "/dsh-updates/store.json", "/dsh-updates/DSH-Anywhere-9.9.9.apk", "/dsh-updates/DSH-Anywhere-8.8.8.apk", "/dsh-updates/DSH-Anywhere-7.7.7.apk",
		"/api/diagnostics/reports/", "/api/diagnostics", "/index.html", "/healthz?x=/api/discovery/v1", "/%2fapi/discovery/v1",
	} {
		for entry, cert := range map[string]*tls.Certificate{"relay": &dev, "tailnet": nil} {
			if x := r.do(entry, cert, "GET", target, ""); x.err != nil || x.status != 404 || x.header.Get("Location") != "" || strings.Contains(x.body, "SECRET") {
				t.Errorf("%s %s: %+v", entry, target, x)
			}
		}
	}
	// 诊断提交地址的各种写法
	for _, target := range []string{"/api/diagnostics//reports", "/api//diagnostics/reports", "//api/diagnostics/reports", "/api/diagnostics/./reports", "/api/diagnostics/x/../reports", "/api/diagnostics/reports/.",
		"/api/diagnostics/reports/..", "/api/diagnostics/%72eports", "/api/diagnostics%2freports", "/api/diagnostics/%2e/reports", "/api/diagnostics/%2572eports", `/api/diagnostics\reports`, "/api/diagnostics/%5creports", "/api/diagnostics/Reports", "/api/diagnostics/reports;x"} {
		for entry, cert := range map[string]*tls.Certificate{"relay": &dev, "tailnet": nil} {
			if x := r.do(entry, cert, "POST", target, reportBody(600)); x.err != nil || x.status != 404 || x.code() != "not_found" || x.header.Get("Location") != "" {
				t.Errorf("%s POST %s: %+v", entry, target, x)
			}
		}
	}
	if n := r.issueCount(); n != 0 {
		t.Errorf("变体写法存进了 %d 个问题", n)
	}
	// 拒绝响应都是同一种 JSON
	const missing, present = "/dsh-updates/DSH-Anywhere-7.7.7.apk", "/dsh-updates/DSH-Anywhere-1.14.0.apk"
	for _, tc := range []struct {
		target, code string
		status       int
		header       []string
	}{{missing, "not_found", 404, nil}, {missing, "not_found", 404, []string{"Range", "bytes=0-1"}}, {"/dsh-updates/DSH-Anywhere-9.9.9.apk", "not_found", 404, nil},
		{present, "range_not_satisfiable", 416, []string{"Range", "bytes=999999-"}}, {present, "precondition_failed", 412, []string{"If-Match", `"other"`}}} {
		x := r.do("tailnet", nil, "GET", tc.target, "", tc.header...)
		if x.status != tc.status || x.code() != tc.code || !strings.HasPrefix(x.header.Get("Content-Type"), "application/json") || x.header.Get("Etag") != "" {
			t.Errorf("%s %v: %+v", tc.target, tc.header, x)
		}
		if h := r.do("tailnet", nil, "HEAD", tc.target, "", tc.header...); h.err != nil || h.status != tc.status || h.body != "" {
			t.Errorf("HEAD %s %v: %+v", tc.target, tc.header, h)
		}
	}
	if x := r.do("tailnet", nil, "POST", pathReports, `{"reports":[]}`); x.status != 400 || !strings.Contains(x.body, `"message"`) {
		t.Errorf("上报校验错误应保持原格式: %+v", x)
	}
	for _, tc := range []struct{ method, path, allow string }{{"POST", pathDiscovery, "GET, HEAD"}, {"DELETE", pathLatest, "GET, HEAD"}, {"OPTIONS", pathReports, "POST"}, {"GET", pathReports, "POST"}} {
		if x := r.do("tailnet", nil, tc.method, tc.path, ""); x.status != 405 || x.header.Get("Allow") != tc.allow {
			t.Errorf("%s %s: %+v", tc.method, tc.path, x)
		}
	}
	// 查询串不影响匹配
	if x := r.do("tailnet", nil, "GET", pathLatest+"?t=1", ""); x.status != 200 {
		t.Errorf("%+v", x)
	}
}

func FuzzPublicPath(f *testing.F) {
	for _, s := range []string{pathDiscovery, pathLatest, pathReports, "/dsh-updates/../healthz", "/dsh-updates/%2e%2e/x", "//x", `/\x`, "/healthz", "*"} {
		f.Add(s)
	}
	dir := f.TempDir()
	os.WriteFile(filepath.Join(dir, "latest.json"), []byte("{}"), 0o600)
	st := must(OpenStore(filepath.Join(f.TempDir(), "store.json"), discardLogger()))
	h := newPublicHandler(entryTailnet, NewHandler(st, discardLogger()).WithUpdatesDir(dir), publicConfig{host: testHost, lan: "192.168.0.122", idle: time.Second}, nil)
	h.limits = nil // 这里只看路径
	f.Fuzz(func(t *testing.T, target string) {
		u, err := url.ParseRequestURI(target)
		if err != nil {
			return
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, &http.Request{Method: "GET", URL: u, Header: http.Header{}, RemoteAddr: "127.0.0.1:1", Body: http.NoBody, Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1})
		path, _, _ := strings.Cut(target, "?")
		if u.Host != "" || u.Opaque != "" {
			return
		}
		want := map[string]int{pathDiscovery: 200, pathLatest: 200, pathReports: 405}[path]
		if want == 0 {
			want = 404
		}
		if w.Code != want || w.Header().Get("Location") != "" {
			t.Errorf("%q: %d，应为 %d", target, w.Code, want)
		}
	})
}

// 覆盖 resume-after-replacement 与条件请求。
func TestUpdatesETagAndResume(t *testing.T) {
	r := newPublicRig(t)
	const apk = "/dsh-updates/DSH-Anywhere-1.14.0.apk"
	for _, entry := range []string{"tailnet", "management"} {
		r.asset("DSH-Anywhere-1.14.0.apk", []byte("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"))
		x := r.do(entry, nil, "GET", apk, "", "Range", "bytes=0-15")
		tag := x.header.Get("Etag")
		if x.status != 206 || x.body != "0123456789ABCDEF" || tag == "" {
			t.Fatalf("%+v", x)
		}
		if y := r.do(entry, nil, "GET", apk, "", "Range", "bytes=16-", "If-Range", tag); y.status != 206 || y.body != "GHIJKLMNOPQRSTUVWXYZ" {
			t.Errorf("续传: %+v", y)
		}
		if y := r.do(entry, nil, "GET", apk, "", "If-None-Match", tag); y.status != 304 {
			t.Errorf("If-None-Match: %+v", y)
		}
		// 最难识别的替换：长度相同，修改时间也被保留（例如 cp -p）
		file := filepath.Join(r.updates, "DSH-Anywhere-1.14.0.apk")
		info := must(os.Stat(file))
		time.Sleep(10 * time.Millisecond)
		r.asset("DSH-Anywhere-1.14.0.apk", []byte("zyxwvutsrqponmlkjihgfedcba9876543210"))
		must(0, os.Chtimes(file, info.ModTime(), info.ModTime()))
		if y := r.do(entry, nil, "GET", apk, "", "Range", "bytes=16-", "If-Range", tag); y.status != 200 || y.body != "zyxwvutsrqponmlkjihgfedcba9876543210" {
			t.Errorf("同名同长度的文件被替换后不能拼接: %+v", y)
		}
		if y := r.do(entry, nil, "GET", pathLatest, ""); y.header.Get("Cache-Control") != "no-cache" {
			t.Errorf("latest.json 不应被缓存: %v", y.header)
		}
	}
}

// 覆盖 public-limits。
func TestPublicLimits(t *testing.T) {
	r := newPublicRig(t, func(c *publicConfig) { c.idle = 700 * time.Millisecond })
	dev := r.good()
	get := func(source, method, path, body string) reply {
		c, err := r.dial("relay", &dev, source)
		if err != nil {
			return reply{err: err}
		}
		defer c.Close()
		return raw(c, method, path, body, "Connection", "close", "X-Forwarded-For", "198.51.100.1")
	}
	limited := func(source, method, path string, body func(int) string, burst int) {
		t.Helper()
		// 用同一条连接发，避免先撞上连接数限制
		c := must(r.dial("relay", &dev, source))
		defer c.Close()
		seen := 0
		for i := range burst + 40 {
			x := raw(c, method, path, body(i))
			if x.status == 429 {
				if x.code() != "too_many_requests" || x.header.Get("Retry-After") == "" || x.header.Get("Retry-After") == "0" {
					t.Errorf("429 响应: %+v", x)
				}
				break
			}
			if x.err != nil || x.status != 200 {
				t.Fatalf("第 %d 次: %+v", i, x)
			}
			seen++
		}
		if seen < burst || seen > burst+20 {
			t.Errorf("%s %s 放行了 %d 次，上限约 %d", method, path, seen, burst)
		}
	}
	none := func(int) string { return "" }
	limited("198.51.100.20:1", "GET", pathDiscovery, none, requestBurst)
	if x := get("198.51.100.20:2", "GET", pathDiscovery, ""); x.status != 429 {
		t.Errorf("换连接不应绕过: %+v", x)
	}
	if x := get("198.51.100.21:1", "GET", pathDiscovery, ""); x.status != 200 {
		t.Errorf("其他来源不应受影响: %+v", x)
	}
	limited("198.51.100.22:1", "POST", pathReports, func(i int) string { return reportBody(1000 + i) }, reportBurst)
	if x := get("198.51.100.22:2", "GET", pathDiscovery, ""); x.status != 200 {
		t.Errorf("上报过多不应影响读取发现内容: %+v", x)
	}

	// 同时下载：每来源与总数上限；不读数据的连接会因空闲被断开并释放名额
	r.asset("DSH-Anywhere-2.0.0.apk", make([]byte, 64<<20))
	const big = "/dsh-updates/DSH-Anywhere-2.0.0.apk"
	stall := func(source string) (int, net.Conn) {
		c := must(r.dial("relay", &dev, source))
		fmt.Fprintf(c, "GET %s HTTP/1.1\r\nHost: %s\r\n\r\n", big, testHost)
		resp, err := http.ReadResponse(bufio.NewReaderSize(c, 16), nil)
		if err != nil {
			t.Fatal(err)
		}
		return resp.StatusCode, c
	}
	for i := range downloadsPerSource {
		if s, _ := stall("198.51.100.30:1"); s != 200 {
			t.Fatalf("第 %d 个下载: %d", i, s)
		}
	}
	if s, _ := stall("198.51.100.30:1"); s != 429 {
		t.Errorf("同一来源第 %d 个下载应 429: %d", downloadsPerSource+1, s)
	}
	if x := get("198.51.100.30:1", "GET", pathLatest, ""); x.status != 200 {
		t.Errorf("清单不占下载名额: %+v", x)
	}
	deadline := time.Now().Add(6 * time.Second)
	for {
		s, c := stall("198.51.100.30:1")
		c.Close()
		if s == 200 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("空闲连接一直占着下载名额")
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// 慢但一直在读的下载不会被空闲时限掐断。
func TestSlowDownloadIsNotCut(t *testing.T) {
	r := newPublicRig(t, func(c *publicConfig) { c.idle = 600 * time.Millisecond })
	want := make([]byte, 24<<20)
	rand.Read(want)
	r.asset("DSH-Anywhere-2.0.0.apk", want)
	c := must(r.dial("tailnet", nil, ""))
	c.SetDeadline(time.Now().Add(30 * time.Second))
	fmt.Fprintf(c, "GET /dsh-updates/DSH-Anywhere-2.0.0.apk HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
	resp := must(http.ReadResponse(bufio.NewReader(c), nil))
	h, buf := sha256.New(), make([]byte, 1<<20)
	start := time.Now()
	for {
		n, err := io.ReadFull(resp.Body, buf)
		h.Write(buf[:n])
		if err != nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if sum := sha256.Sum256(want); !bytes.Equal(h.Sum(nil), sum[:]) || time.Since(start) < 2*time.Second {
		t.Errorf("慢速下载不完整，用时 %v", time.Since(start))
	}
}

func TestDownloadTotalIsBounded(t *testing.T) {
	l := newPublicLimits()
	var release []func()
	for i := range downloadsTotal {
		f, ok := l.download(netip.MustParseAddr(fmt.Sprintf("10.0.0.%d", i+1)))
		if !ok {
			t.Fatalf("第 %d 个应放行", i+1)
		}
		release = append(release, f)
	}
	if _, ok := l.download(netip.MustParseAddr("10.0.1.1")); ok {
		t.Error("超过总数仍放行")
	}
	release[0]()
	if _, ok := l.download(netip.MustParseAddr("10.0.1.1")); !ok {
		t.Error("释放后应放行")
	}
	now := time.Unix(1000, 0)
	for i := range 3 * maxSources {
		l.requests.take(netip.AddrFrom4([4]byte{10, byte(i >> 16), byte(i >> 8), byte(i)}), now)
	}
	if n := len(l.requests.m); n > maxSources {
		t.Errorf("来源表没有上限: %d", n)
	}
}

// 覆盖 relay-source-address。
func TestRelayRequiresSourceHeader(t *testing.T) {
	r := newPublicRig(t)
	dev := r.good()
	start := time.Now()
	if c, err := r.dial("relay", &dev, ""); err == nil {
		t.Errorf("没有来源地址头也完成了握手: %v", c.RemoteAddr())
	}
	if time.Since(start) > 5*time.Second {
		t.Errorf("断开太慢: %v", time.Since(start))
	}
	c := must(net.Dial("tcp4", r.at.lan))
	defer c.Close()
	c.SetDeadline(time.Now().Add(3 * time.Second))
	c.Write(proxyBytes(defaultSource))
	conf := &tls.Config{InsecureSkipVerify: true}
	if tls.Client(c, conf).Handshake() == nil {
		t.Error("局域网入口不应接受来源地址头")
	}
	r.do("relay", &dev, "GET", pathDiscovery, "", "X-Forwarded-For", "198.51.100.99", "X-Real-Ip", "198.51.100.98")
	if s := r.log.String(); !strings.Contains(s, `"source":"203.0.113.7"`) || strings.Contains(s, "198.51.100") {
		t.Errorf("日志里的来源地址应取自头部: %s", s)
	}
}

// 来源地址头的解析与连接限制和认证网关共用同一份代码：只改一边会在这里报红。
func TestProxyParserMatchesGateway(t *testing.T) {
	if !bytes.Equal(must(os.ReadFile("proxyproto.go")), must(os.ReadFile(filepath.Join("..", "dsh-authgw", "proxyproto.go")))) {
		t.Error("proxyproto.go 与 tools/dsh-authgw/proxyproto.go 不一致，请同步")
	}
}

// 覆盖 public-log-hygiene。
func TestPublicLogs(t *testing.T) {
	r := newPublicRig(t)
	dev := r.good()
	r.do("tailnet", nil, "GET", "/secret-token-abc?token=xyz123", "", "Authorization", "Bearer hdr456")
	r.do("relay", &dev, "GET", pathDiscovery+"?token=xyz123", "")
	r.do("relay", &dev, "POST", pathReports, reportBody(700), "Authorization", "Bearer hdr456")
	r.do("lan", nil, "GET", pathLatest, "")
	bad := testReport(fixedUUID(701), PlatformDshAndroid, "SECRET-KIND", "2026-12-08T10:00:00Z", "1.14.0", "m", "")
	badPlatform := testReport(fixedUUID(702), "SECRET-PLATFORM", KindCrash, "2026-12-08T10:00:00Z", "1.14.0", "m", "")
	lines := strings.Count(r.log.String(), "\n")
	for i, body := range []string{string(must(json.Marshal(submitRequest{Reports: []Report{bad}}))), string(must(json.Marshal(submitRequest{Reports: []Report{badPlatform}}))),
		`{"SECRET-FIELD":1}`, `{"reports": SECRET-JUNK`, `{"reports":[]} SECRET-TAIL`} {
		if x := r.do("relay", &dev, "POST", pathReports, body); x.status != 400 {
			t.Errorf("第 %d 个应被拒绝: %+v", i, x)
		}
	}
	if x := r.do("relay", &dev, "POST", pathReports, strings.Repeat(" ", MaxSubmitBytes+1)); x.err == nil && x.status != 413 {
		t.Errorf("超长上报: %+v", x)
	}
	s := r.log.String()
	if n := strings.Count(s, "\n") - lines; n != 6 {
		t.Errorf("6 个请求写了 %d 条日志:\n%s", n, s)
	}
	for _, bad := range []string{"secret-token-abc", "xyz123", "hdr456", "boom", "SECRET"} {
		if strings.Contains(s, bad) {
			t.Errorf("日志里出现了 %q", bad)
		}
	}
	for _, want := range []string{`"entry":"tailnet","method":"GET","route":"unknown","status":404`, `"entry":"relay","method":"GET","route":"discovery","status":200`, `"route":"reports"`, `"device_id":"dev1"`, `"entry":"lan","method":"GET","route":"updates","status":401`} {
		if !strings.Contains(s, want) {
			t.Errorf("日志缺少 %s:\n%s", want, s)
		}
	}
}

// 覆盖 management-local-only：对外参数要么完整有效，要么报错退出。
func TestPublicFlagValidation(t *testing.T) {
	r := newPublicRig(t)
	r.stop()
	full := map[string]string{"public-host": testHost, "public-lan": "192.168.0.122", "public-relay": "203.0.113.10", "tls-cert": r.cfg.tlsCert, "tls-key": r.cfg.tlsKey, "device-ca": r.cfg.deviceCA, "devices": r.devices}
	run := func(change map[string]string) (int, string) {
		args := []string{"serve", "--listen", "127.0.0.1:0", "--store", r.storePath, "--updates-dir", r.updates}
		for k, v := range full {
			if n, ok := change[k]; ok {
				v = n
			}
			if v != "" {
				args = append(args, "--"+k, v)
			}
		}
		errOut, done := &lockedBuffer{}, make(chan int, 1)
		go func() { done <- runMain(args, io.Discard, errOut) }()
		select {
		case code := <-done:
			return code, errOut.String()
		case <-time.After(5 * time.Second):
			t.Fatalf("%v 应报错退出，却启动了服务", change)
			return 0, ""
		}
	}
	for name, tc := range map[string]struct {
		change map[string]string
		code   int
		want   string
	}{
		"缺主机名":          {map[string]string{"public-host": ""}, exitUsage, "--public-host"},
		"缺局域网地址":        {map[string]string{"public-lan": ""}, exitUsage, "--public-lan"},
		"缺证书":           {map[string]string{"tls-cert": ""}, exitUsage, "--tls-cert"},
		"缺私钥":           {map[string]string{"tls-key": ""}, exitUsage, "--tls-key"},
		"缺设备 CA":        {map[string]string{"device-ca": ""}, exitUsage, "--device-ca"},
		"缺名单":           {map[string]string{"devices": ""}, exitUsage, "--devices"},
		"只给中转地址":        {map[string]string{"public-host": "", "public-lan": "", "tls-cert": "", "tls-key": "", "device-ca": "", "devices": ""}, exitUsage, "--public-host"},
		"主机名带端口":        {map[string]string{"public-host": testHost + ":18791"}, exitUsage, "--public-host"},
		"主机名是地址":        {map[string]string{"public-host": "192.168.0.122"}, exitUsage, "--public-host"},
		"局域网是公网地址":      {map[string]string{"public-lan": "203.0.113.5"}, exitUsage, "--public-lan"},
		"局域网是通配地址":      {map[string]string{"public-lan": "0.0.0.0"}, exitUsage, "--public-lan"},
		"局域网是回环":        {map[string]string{"public-lan": "127.0.0.1"}, exitUsage, "--public-lan"},
		"局域网带端口":        {map[string]string{"public-lan": "192.168.0.122:18791"}, exitUsage, "--public-lan"},
		"中转是回环":         {map[string]string{"public-relay": "127.0.0.1"}, exitUsage, "--public-relay"},
		"中转是 localhost": {map[string]string{"public-relay": "localhost"}, exitUsage, "--public-relay"},
		"中转是私网":         {map[string]string{"public-relay": "192.168.0.9"}, exitUsage, "--public-relay"},
		"中转带端口":         {map[string]string{"public-relay": "203.0.113.10:18791"}, exitUsage, "--public-relay"},
		"证书主机名不符":       {map[string]string{"public-host": "other.example"}, exitFailure, "主机名"},
		"设备 CA 不是证书":    {map[string]string{"device-ca": r.devices}, exitFailure, "设备 CA"},
		"证书读不到":         {map[string]string{"tls-cert": r.devices + ".none"}, exitFailure, "证书"},
	} {
		if code, errOut := run(tc.change); code != tc.code || !strings.Contains(errOut, tc.want) {
			t.Errorf("%s: code=%d %s", name, code, errOut)
		}
	}
	if fixedPorts("192.168.0.122") != [3]string{"192.168.0.122:18791", "127.0.0.1:18792", "127.0.0.1:18793"} {
		t.Error("固定端口变了：中转 agent 与部署文档依赖它们")
	}
}

// 不带对外参数时只有管理入口。
func TestServeWithoutPublicFlags(t *testing.T) {
	dir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	up, done := make(chan listening, 1), make(chan error, 1)
	go func() {
		done <- serveContext(ctx, serveOptions{listen: "127.0.0.1:0", store: filepath.Join(dir, "s.json"), updates: dir}, discardLogger(), func(l listening) { up <- l })
	}()
	at := <-up
	if at.management == "" || at.lan+at.relay+at.tailnet != "" {
		t.Errorf("%+v", at)
	}
	if resp := must(http.Get("http://" + at.management + pathDiscovery)); resp.StatusCode != 404 {
		t.Errorf("没有启用时不应有发现内容: %d", resp.StatusCode)
	}
	cancel()
	if err := <-done; err != nil {
		t.Error(err)
	}
}

// 开机时局域网地址可能还没就绪：其他入口先工作。
func TestLANAddressMayComeLater(t *testing.T) {
	busy := must(net.Listen("tcp4", "127.0.0.1:0"))
	old := lanRetry
	lanRetry = 50 * time.Millisecond
	defer func() { lanRetry = old }()
	r := newPublicRig(t, func(c *publicConfig) { c.lanListen = busy.Addr().String() })
	defer r.stop()
	if r.at.lan != "" || r.do("tailnet", nil, "GET", pathDiscovery, "").status != 200 {
		t.Errorf("%+v", r.at)
	}
	r.at.lan = busy.Addr().String()
	busy.Close()
	deadline := time.Now().Add(5 * time.Second)
	for r.do("lan", nil, "GET", pathDiscovery, "").status != 200 {
		if time.Now().After(deadline) {
			t.Fatal("地址就绪后局域网入口没有打开")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// 任何一个入口打不开都要报错退出，并且不留下其他监听。
func TestStartFailureReleasesEverything(t *testing.T) {
	r := newPublicRig(t)
	r.stop()
	for _, which := range []string{"relay", "tailnet"} {
		busy := must(net.Listen("tcp4", "127.0.0.1:0"))
		cfg, free := r.cfg, freeAddr()
		cfg.relayListen, cfg.tailnetListen = free, busy.Addr().String()
		if which == "relay" {
			cfg.relayListen, cfg.tailnetListen = busy.Addr().String(), free
		}
		manage := freeAddr()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		err := serveContext(ctx, serveOptions{listen: manage, store: r.storePath, updates: r.updates, public: &cfg}, discardLogger(), nil)
		if err == nil || ctx.Err() != nil {
			t.Errorf("%s 端口被占应立即报错: %v", which, err)
		}
		cancel()
		busy.Close()
		for _, a := range []string{manage, free} {
			ln, err := net.Listen("tcp4", a)
			if err != nil {
				t.Errorf("%s 失败后 %s 仍被占用: %v", which, a, err)
				continue
			}
			ln.Close()
		}
	}
}

// 局域网地址还没就绪时停止服务：重试必须一起停下，之后不能再打开入口。
func TestStopCancelsLANRetry(t *testing.T) {
	busy := must(net.Listen("tcp4", "127.0.0.1:0"))
	old := lanRetry
	lanRetry = 30 * time.Millisecond
	defer func() { lanRetry = old }()
	r := newPublicRig(t, func(c *publicConfig) { c.lanListen = busy.Addr().String() })
	r.stop()
	busy.Close()
	time.Sleep(300 * time.Millisecond)
	if ln, err := net.Listen("tcp4", busy.Addr().String()); err != nil {
		t.Errorf("停止后局域网入口又被打开: %v", err)
	} else {
		ln.Close()
	}
}

// freeAddr 避开系统临时端口段，免得被并发测试的出站连接占走。
func freeAddr() string {
	for {
		ln, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", 20000+mrand.IntN(10000)))
		if err == nil {
			defer ln.Close()
			return ln.Addr().String()
		}
	}
}

func TestDeployFiles(t *testing.T) {
	conf := string(must(os.ReadFile(filepath.Join("deploy", "diagserve-public.conf"))))
	for _, f := range []string{"--listen 127.0.0.1:18791", "--public-host", "--public-lan", "--public-relay", "--tls-cert", "--tls-key", "--device-ca", "--devices", "ExecStart=\n"} {
		if !strings.Contains(conf, f) {
			t.Errorf("附加配置缺少 %s", f)
		}
	}
	book := string(must(os.ReadFile("RUNBOOK.md")))
	if !strings.Contains(book, "http://127.0.0.1:18793") || slices.ContainsFunc(strings.Split(book, "\n"), func(l string) bool {
		return strings.Contains(l, "tailscale serve") && strings.Contains(l, "127.0.0.1:18791")
	}) {
		t.Error("手册里 tailscale serve 只能指向 18793，不能指向管理入口")
	}
}
