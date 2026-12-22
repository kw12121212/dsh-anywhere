package main

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	discoveryPath    = "/api/discovery/v1"
	reportsPath      = "/api/diagnostics/reports"
	updatesPrefix    = "/dsh-updates/"
	discoverySchema  = "dsh-discovery/1"
	discoveryTTL     = 300
	dshPort          = "13080"
	publicPort       = "18791"
	downloadIdle     = 60 * time.Second
	codeNoDeviceList = "device_list_unavailable"
)

var lanRetry = 5 * time.Second

// publicConfig 是对外入口的全部设置。监听地址由 fixedPorts 决定，不提供参数；测试可以替换。
type publicConfig struct {
	host, lan, relay                      string
	tlsCert, tlsKey, deviceCA, devices    string
	lanListen, relayListen, tailnetListen string
	idle                                  time.Duration
}

// fixedPorts 返回局域网、公网中转、Tailscale 三个入口的监听地址。
func fixedPorts(lan string) [3]string {
	return [3]string{net.JoinHostPort(lan, publicPort), "127.0.0.1:18792", "127.0.0.1:18793"}
}

var hostnameRe = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])?$`)

// newPublicConfig 校验命令行参数；全部为空表示不启用。
func newPublicConfig(c publicConfig) (*publicConfig, error) {
	if c == (publicConfig{}) {
		return nil, nil
	}
	for _, f := range [][2]string{{"--public-host", c.host}, {"--public-lan", c.lan}, {"--tls-cert", c.tlsCert}, {"--tls-key", c.tlsKey}, {"--device-ca", c.deviceCA}, {"--devices", c.devices}} {
		if f[1] == "" {
			return nil, fmt.Errorf("启用对外入口时缺少 %s", f[0])
		}
	}
	if !hostnameRe.MatchString(c.host) {
		return nil, errors.New("--public-host 必须是小写域名，不含端口")
	}
	if ip, err := netip.ParseAddr(c.lan); err != nil || !ip.Is4() || !ip.IsPrivate() {
		return nil, errors.New("--public-lan 必须是私有网段的 IPv4 地址，不含端口")
	}
	if ip, err := netip.ParseAddr(c.relay); c.relay != "" && !hostnameRe.MatchString(c.relay) &&
		(err != nil || !ip.Is4() || !ip.IsGlobalUnicast() || ip.IsPrivate()) {
		return nil, errors.New("--public-relay 必须是公网 IPv4 地址或域名，不含端口")
	}
	p := fixedPorts(c.lan)
	c.lanListen, c.relayListen, c.tailnetListen, c.idle = p[0], p[1], p[2], downloadIdle
	return &c, nil
}

type discoveryRoute struct {
	Kind string `json:"kind"`
	Dial string `json:"dial"`
}

type discoveryService struct {
	URL    string           `json:"url"`
	Auth   string           `json:"auth"`
	Routes []discoveryRoute `json:"routes"`
}

// discoveryDocument 返回发现内容与 ETag。ETag 不含生成时间，重启后内容没变就不变。
func (c publicConfig) discoveryDocument(now time.Time) (body []byte, etag string) {
	service := func(port, path, auth string) discoveryService {
		routes := []discoveryRoute{{"lan", net.JoinHostPort(c.lan, port)}}
		if c.relay != "" {
			routes = append(routes, discoveryRoute{"relay", net.JoinHostPort(c.relay, port)})
		}
		return discoveryService{"https://" + net.JoinHostPort(c.host, port) + path, auth, append(routes, discoveryRoute{"tailscale", net.JoinHostPort(c.host, port)})}
	}
	services := map[string]discoveryService{
		"dsh":         service(dshPort, "", "mtls+totp"),
		"updates":     service(publicPort, updatesPrefix, "mtls"),
		"diagnostics": service(publicPort, reportsPath, "mtls"),
	}
	stable, _ := json.Marshal(services)
	sum := sha256.Sum256(append([]byte(discoverySchema), stable...))
	body, _ = json.Marshal(map[string]any{"schema": discoverySchema, "generated_at": now.UTC().Truncate(time.Second),
		"cache_ttl_seconds": discoveryTTL, "services": services})
	return append(body, '\n'), `W/"` + hex.EncodeToString(sum[:12]) + `"`
}

// deviceList 读取认证网关导出的设备名单。文件一变就重读；读不出来就报错，不沿用旧内容。
type deviceList struct {
	path string

	mu   sync.Mutex
	info os.FileInfo
	byFP map[string]deviceEntry
}

type deviceEntry struct {
	SHA256   string `json:"sha256"`
	DeviceID string `json:"device_id"`
	Status   string `json:"status"`
}

func (l *deviceList) find(fingerprint string) (deviceEntry, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	fi, err := os.Stat(l.path)
	if err != nil {
		l.info = nil
		return deviceEntry{}, err
	}
	if l.info == nil || !os.SameFile(l.info, fi) || !l.info.ModTime().Equal(fi.ModTime()) || l.info.Size() != fi.Size() {
		l.info = nil
		if l.byFP, err = readDeviceList(l.path); err != nil {
			return deviceEntry{}, err
		}
		l.info = fi
	}
	return l.byFP[fingerprint], nil
}

func readDeviceList(path string) (map[string]deviceEntry, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var v struct {
		Schema  string        `json:"schema"`
		Devices []deviceEntry `json:"devices"`
	}
	if err := json.Unmarshal(b, &v); err != nil {
		return nil, errors.New("设备名单不是合法的 JSON")
	}
	m := map[string]deviceEntry{}
	for _, d := range v.Devices {
		if len(d.SHA256) != 64 || d.DeviceID == "" || (d.Status != "active" && d.Status != "revoked") {
			return nil, errors.New("设备名单里有不认识的条目")
		}
		m[d.SHA256] = d
	}
	if v.Schema != "dsh-devices/1" || len(m) != len(v.Devices) {
		return nil, errors.New("设备名单版本不符或有重复条目")
	}
	return m, nil
}

type entryKind string

const (
	entryLAN     entryKind = "lan"
	entryRelay   entryKind = "relay"
	entryTailnet entryKind = "tailnet"
)

// publicHandler 是一个对外入口。它只认识三类地址，与管理入口不共享路由表
// （tech/diagnostics 规则 diagserve-tailnet-exposure-only、public-routes-exact-match）。
type publicHandler struct {
	entry     entryKind
	base      *Handler
	devices   *deviceList
	limits    *publicLimits
	discovery http.HandlerFunc
	idle      time.Duration
}

func newPublicHandler(entry entryKind, base *Handler, cfg publicConfig, devices *deviceList) *publicHandler {
	return &publicHandler{entry: entry, base: base, devices: devices, limits: newPublicLimits(), discovery: cfg.serveDiscovery(time.Now()), idle: cfg.idle}
}

func (c publicConfig) serveDiscovery(now time.Time) http.HandlerFunc {
	body, etag := c.discoveryDocument(now)
	return func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Type", "application/json; charset=utf-8")
		h.Set("Cache-Control", fmt.Sprintf("public, max-age=%d", discoveryTTL))
		h.Set("ETag", etag)
		http.ServeContent(w, r, "", time.Time{}, strings.NewReader(string(body)))
	}
}

type publicRoute struct {
	name    string
	methods string
}

// matchPublic 按未经解码的原样路径逐字匹配，任何编码或点段写法都自然不匹配。
func matchPublic(path string) publicRoute {
	switch name, ok := strings.CutPrefix(path, updatesPrefix); {
	case path == discoveryPath:
		return publicRoute{"discovery", "GET, HEAD"}
	case path == reportsPath:
		return publicRoute{"reports", "POST"}
	case ok && isAllowedUpdateAsset(name):
		return publicRoute{"updates", "GET, HEAD"}
	}
	return publicRoute{name: "unknown"}
}

func gateError(w http.ResponseWriter, status int, code, msg string) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, status, map[string]any{"ok": false, "code": code, "error": msg})
}

func (h *publicHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
	route := matchPublic(r.URL.EscapedPath())
	src := sourceAddr(r)
	device := h.serve(rec, r, route, src)
	h.base.logger.Info("public_request", "entry", string(h.entry), "method", r.Method, "route", route.name, "status", rec.status,
		"duration_ms", time.Since(start).Milliseconds(), "source", src.String(), "device_id", device)
}

func sourceAddr(r *http.Request) netip.Addr {
	ap, _ := netip.ParseAddrPort(r.RemoteAddr)
	return ap.Addr().Unmap()
}

// serve 依次检查：频率 → 设备证书 → 地址 → 方法，最后才进入业务处理。返回设备 ID 供日志使用。
func (h *publicHandler) serve(w http.ResponseWriter, r *http.Request, route publicRoute, src netip.Addr) (device string) {
	if h.limits != nil && !limit(w, h.limits.requests, src) {
		return ""
	}
	if h.entry == entryRelay || (h.entry == entryLAN && route.name != "discovery") {
		var ok bool
		if device, ok = h.admit(w, r); !ok {
			return device
		}
	}
	if route.methods == "" {
		gateError(w, http.StatusNotFound, "not_found", "没有这个地址")
		return device
	}
	if !strings.Contains(", "+route.methods+", ", ", "+r.Method+", ") {
		w.Header().Set("Allow", route.methods)
		gateError(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持这个方法")
		return device
	}
	switch route.name {
	case "discovery":
		h.discovery(w, r)
	case "reports":
		if h.limits == nil || limit(w, h.limits.reports, src) {
			h.base.submit(w, r)
		}
	case "updates":
		h.download(w, r, src)
	}
	return device
}

func limit(w http.ResponseWriter, l *rateLimiter, src netip.Addr) bool {
	wait := l.take(src, time.Now())
	if wait > 0 {
		tooMany(w, wait)
	}
	return wait <= 0
}

// admit 检查设备证书与名单。证书的签发者与用途已在 TLS 握手时检查过。
func (h *publicHandler) admit(w http.ResponseWriter, r *http.Request) (device string, ok bool) {
	if r.TLS == nil || len(r.TLS.PeerCertificates) == 0 {
		gateError(w, http.StatusUnauthorized, "device_certificate_required", "需要设备证书，请先在家里登记")
		return "", false
	}
	leaf := r.TLS.PeerCertificates[0]
	sum := sha256.Sum256(leaf.Raw)
	d, err := h.devices.find(hex.EncodeToString(sum[:]))
	const rebind = "本机证书不可用，请回家重新绑定"
	switch {
	case err != nil:
		h.base.logger.Error("设备名单不可用", "error", err.Error())
		gateError(w, http.StatusServiceUnavailable, codeNoDeviceList, "家里暂时无法核对设备，请稍后重试")
	case d.DeviceID == "":
		gateError(w, http.StatusForbidden, "device_unknown", rebind)
	case d.Status != "active":
		gateError(w, http.StatusForbidden, "device_revoked", rebind)
	case !time.Now().Before(leaf.NotAfter):
		gateError(w, http.StatusForbidden, "device_expired", rebind)
	default:
		return d.DeviceID, true
	}
	return d.DeviceID, false
}

// download 分发更新文件。安装包占用下载名额，清单与校验文件不占。
func (h *publicHandler) download(w http.ResponseWriter, r *http.Request, src netip.Addr) {
	name := strings.TrimPrefix(r.URL.Path, updatesPrefix)
	if h.limits != nil && r.Method == http.MethodGet && name != updateLatestName && !strings.HasSuffix(name, ".sha256") {
		release, ok := h.limits.download(src)
		if !ok {
			tooMany(w, downloadRetry)
			return
		}
		defer release()
	}
	h.base.serveAsset(&idleWriter{ResponseWriter: w, rc: http.NewResponseController(w), idle: h.idle}, r, name)
}

// idleWriter 每次写出都把截止时间往后推：慢速下载不受总时长限制，停住的连接会被断开。
type idleWriter struct {
	http.ResponseWriter
	rc   *http.ResponseController
	idle time.Duration
}

func (w *idleWriter) Write(p []byte) (int, error) {
	if err := w.rc.SetWriteDeadline(time.Now().Add(w.idle)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		return 0, err
	}
	return w.ResponseWriter.Write(p)
}

// deviceVerifier 只检查签发者与用途；过期留给逐请求检查，以便返回明确的错误码。
func deviceVerifier(caFile string) (*x509.CertPool, func(tls.ConnectionState) error, error) {
	bad := errors.New("设备 CA 证书无法读取")
	b, err := os.ReadFile(caFile)
	if err != nil {
		return nil, nil, bad
	}
	block, _ := pem.Decode(b)
	if block == nil || block.Type != "CERTIFICATE" {
		return nil, nil, bad
	}
	ca, err := x509.ParseCertificate(block.Bytes)
	if err != nil || !ca.IsCA {
		return nil, nil, bad
	}
	roots := x509.NewCertPool()
	roots.AddCert(ca)
	return roots, func(cs tls.ConnectionState) error {
		if len(cs.PeerCertificates) == 0 {
			return nil // 是否必须出示由 ClientAuth 决定
		}
		leaf := cs.PeerCertificates[0]
		_, err := leaf.Verify(x509.VerifyOptions{Roots: roots, CurrentTime: leaf.NotAfter.Add(-time.Second), KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}})
		return err
	}, nil
}

// certLoader 每次握手重读证书文件，续期后无需重启；读取失败时沿用上一次成功的结果。
func certLoader(certFile, keyFile string) func() (*tls.Certificate, error) {
	var mu sync.Mutex
	var last *tls.Certificate
	return func() (*tls.Certificate, error) {
		c, err := tls.LoadX509KeyPair(certFile, keyFile)
		mu.Lock()
		defer mu.Unlock()
		if err == nil {
			last = &c
		} else if last == nil {
			return nil, err
		}
		return last, nil
	}
}

// startPublic 打开三个对外入口。局域网地址可能晚于开机就绪，所以后台反复尝试，不影响其他入口。
func startPublic(ctx context.Context, cfg publicConfig, base *Handler, serve func(net.Listener, http.Handler), log *slog.Logger) (lan, relay, tailnet string, err error) {
	roots, verify, err := deviceVerifier(cfg.deviceCA)
	if err != nil {
		return "", "", "", err
	}
	load := certLoader(cfg.tlsCert, cfg.tlsKey)
	cert, err := load()
	if err != nil {
		return "", "", "", errors.New("服务端证书或私钥无法读取")
	}
	if leaf, err := x509.ParseCertificate(cert.Certificate[0]); err != nil || leaf.VerifyHostname(cfg.host) != nil {
		return "", "", "", errors.New("服务端证书与 --public-host 的主机名不符")
	}
	tlsConfig := func(auth tls.ClientAuthType) *tls.Config {
		return &tls.Config{MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"}, ClientAuth: auth, ClientCAs: roots, VerifyConnection: verify,
			GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return load() }}
	}
	devices := &deviceList{path: cfg.devices}
	if _, err := devices.find(""); err != nil {
		log.Warn("设备名单暂不可用，需要证书的请求会返回 503", "error", err.Error())
	}
	relayLn, err := net.Listen("tcp4", cfg.relayListen)
	if err != nil {
		return "", "", "", fmt.Errorf("监听公网中转入口失败: %w", err)
	}
	tailLn, err := net.Listen("tcp4", cfg.tailnetListen)
	if err != nil {
		relayLn.Close()
		return "", "", "", fmt.Errorf("监听 Tailscale 入口失败: %w", err)
	}
	serve(tls.NewListener(newEdgeListener(relayLn, true), tlsConfig(tls.RequireAnyClientCert)), newPublicHandler(entryRelay, base, cfg, devices))
	serve(newEdgeListener(tailLn, false), newPublicHandler(entryTailnet, base, cfg, devices))

	openLAN := func() (string, bool) {
		ln, err := net.Listen("tcp4", cfg.lanListen)
		if err != nil {
			return "", false
		}
		serve(tls.NewListener(newEdgeListener(ln, false), tlsConfig(tls.RequestClientCert)), newPublicHandler(entryLAN, base, cfg, devices))
		log.Info("局域网入口已打开")
		return ln.Addr().String(), true
	}
	lan, ok := openLAN()
	if !ok {
		log.Warn("局域网地址暂不可用，稍后重试")
		retry := lanRetry
		go func() {
			for {
				select {
				case <-ctx.Done():
					return
				case <-time.After(retry):
				}
				if _, ok := openLAN(); ok {
					return
				}
			}
		}()
	}
	return lan, relayLn.Addr().String(), tailLn.Addr().String(), nil
}
