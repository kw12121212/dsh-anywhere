package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	sessionCookie = "__Host-dsh_gw_session"
	ownPrefix     = "/__gw"
	loginFailText = "验证码无效或已过期"
)

var codePattern = regexp.MustCompile(`^[0-9]{6}$`)

// liveRequest 是一条正在进行的转发，吊销或退出时据此断开。
type liveRequest struct {
	device, session string
	cancel          context.CancelFunc
}

type gateway struct {
	host    string // 规范主机名:端口
	ca      *deviceCA
	st      *store
	proxy   http.Handler
	log     *slog.Logger
	devices *throttle
	sources *throttle

	mu   sync.Mutex
	next int
	live map[int]liveRequest
}

func newGateway(host string, ca *deviceCA, st *store, up *upstream, log *slog.Logger) *gateway {
	return &gateway{host: host, ca: ca, st: st, proxy: up.proxy(), log: log,
		devices: newThrottle(deviceLocks...), sources: newThrottle(ipLock), live: map[int]liveRequest{}}
}

// tlsConfig：任何客户端证书都要先过签发者与用途检查；设备状态留给逐请求检查（design: status-per-request）。
func (g *gateway) tlsConfig(cert func() (*tls.Certificate, error)) *tls.Config {
	return &tls.Config{
		MinVersion:     tls.VersionTLS12, // Android 9 系统库默认不启用 TLS 1.3
		GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return cert() },
		ClientAuth:     tls.RequireAnyClientCert,
		ClientCAs:      g.ca.pool(), // 只用来提示客户端该出示哪张证书，校验在 VerifyConnection
		NextProtos:     []string{"http/1.1"},
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errors.New("缺少设备证书")
			}
			return g.ca.verify(cs.PeerCertificates[0])
		},
	}
}

func newHTTPServer(h http.Handler) *http.Server {
	return &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 10 * time.Second, // 同时约束 TLS 握手
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
		TLSNextProto:      map[string]func(*http.Server, *tls.Conn, http.Handler){}, // 只提供 HTTP/1.1
		ErrorLog:          slog.NewLogLogger(slog.DiscardHandler, slog.LevelError),
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	h := w.Header()
	h.Set("Content-Type", "application/json; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]any{"ok": false, "code": code, "error": msg})
}

type pathVerdict int

const (
	pathProxy pathVerdict = iota
	pathOwn
	pathBlocked
	pathInvalid
)

// judgePath 决定一个请求目标的去向。先拒绝 dsh 会作不同解释的写法：dsh 用 WHATWG URL 解析，
// 会规范化点段（含 %2e）、把反斜杠当斜杠、把开头的 // 当主机名。
func judgePath(u *url.URL) pathVerdict {
	raw := u.EscapedPath()
	if !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") || strings.Contains(u.RawPath, `\`) { // EscapedPath 会把原样反斜杠编码掉，要看 RawPath
		return pathInvalid
	}
	for seg := range strings.SplitSeq(raw, "/") {
		if s := strings.ReplaceAll(strings.ToLower(seg), "%2e", "."); s == "." || s == ".." {
			return pathInvalid
		}
	}
	p := strings.ToLower(u.Path)
	switch {
	case p == ownPrefix || strings.HasPrefix(p, ownPrefix+"/"):
		return pathOwn
	case p == "/connect" || strings.HasPrefix(p, "/connect/"):
		return pathBlocked
	case u.Path == "/" && hasTokenParam(u.RawQuery):
		return pathBlocked
	}
	return pathProxy
}

func hasTokenParam(rawQuery string) bool {
	for pair := range strings.SplitSeq(rawQuery, "&") {
		name, _, _ := strings.Cut(pair, "=")
		if dec, err := url.QueryUnescape(name); err == nil {
			name = dec
		}
		if strings.EqualFold(strings.TrimSpace(name), "token") {
			return true
		}
	}
	return false
}

func sourceIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// ServeHTTP 是唯一入口：设备状态、来源与路径检查都在任何分支之前完成。
func (g *gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.TLS == nil || len(r.TLS.PeerCertificates) == 0 {
		writeError(w, http.StatusForbidden, deviceUnknown.code(), "缺少设备证书")
		return
	}
	leaf := r.TLS.PeerCertificates[0]
	dev, st := g.st.lookup(fingerprint(leaf.Raw))
	if st != deviceOK {
		g.log.Warn("device_refused", "code", st.code(), "device_id", dev.ID, "source", sourceIP(r))
		refuseDevice(w, st)
		return
	}
	if !strings.EqualFold(r.Host, g.host) {
		writeError(w, http.StatusMisdirectedRequest, "wrong_host", "主机名不符")
		return
	}
	if o := r.Header.Values("Origin"); len(o) > 0 && (len(o) > 1 || !strings.EqualFold(o[0], "https://"+g.host)) {
		writeError(w, http.StatusForbidden, "wrong_origin", "来源不符")
		return
	}
	verdict := judgePath(r.URL)
	if verdict == pathInvalid || r.Method == http.MethodConnect {
		writeError(w, http.StatusBadRequest, "bad_path", "请求路径不合法")
		return
	}
	token := ""
	if c, err := r.Cookie(sessionCookie); err == nil {
		token = c.Value
	}
	sess, authed := g.st.session(token, dev.ID)
	if verdict == pathOwn {
		g.serveOwn(w, r, dev, leaf, token, authed)
		return
	}
	if verdict == pathBlocked {
		writeError(w, http.StatusBadRequest, "token_blocked", "网关不接受 dsh token")
		return
	}
	if !authed {
		if wantsPage(r) {
			http.Redirect(w, r, ownPrefix+"/login?next="+url.QueryEscape(r.URL.RequestURI()), http.StatusSeeOther)
			return
		}
		writeError(w, http.StatusUnauthorized, "login_required", "需要重新验证")
		return
	}
	// 会话满 30 天时，正在进行的长连接也要断开；吊销与注销经 cancel 立即断开。
	ctx, cancel := context.WithTimeout(r.Context(), sess.CreatedAt.Add(sessionMax).Sub(g.st.now()))
	defer cancel()
	defer g.track(liveRequest{dev.ID, sess.Hash, cancel})()
	// 登记之后再查一次，补上「查完状态、登记之前」被吊销或退出的空隙。
	if _, st := g.st.lookup(fingerprint(leaf.Raw)); st != deviceOK {
		refuseDevice(w, st)
		return
	}
	if _, ok := g.st.session(token, dev.ID); !ok {
		writeError(w, http.StatusUnauthorized, "login_required", "需要重新验证")
		return
	}
	g.proxy.ServeHTTP(w, r.WithContext(context.WithValue(ctx, deviceKey{}, dev.ID)))
}

func refuseDevice(w http.ResponseWriter, st deviceStatus) {
	if st == deviceUnsaved {
		writeError(w, http.StatusServiceUnavailable, st.code(), "家里网关暂时无法保存状态，请稍后重试")
		return
	}
	writeError(w, http.StatusForbidden, st.code(), "本机证书不可用，请回家重新绑定")
}

func wantsPage(r *http.Request) bool {
	return (r.Method == http.MethodGet || r.Method == http.MethodHead) && r.Header.Get("Upgrade") == "" &&
		!strings.HasPrefix(r.URL.Path, "/api/") && strings.Contains(r.Header.Get("Accept"), "text/html")
}

func (g *gateway) track(l liveRequest) (done func()) {
	g.mu.Lock()
	defer g.mu.Unlock()
	n := g.next
	g.next++
	g.live[n] = l
	return func() {
		g.mu.Lock()
		defer g.mu.Unlock()
		delete(g.live, n)
	}
}

// disconnect 断开某台设备（为空则全部）某个会话（为空则全部）正在进行的请求，返回条数。
func (g *gateway) disconnect(device, session string) (n int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, l := range g.live {
		if (device == "" || l.device == device) && (session == "" || l.session == session) {
			l.cancel()
			n++
		}
	}
	return n
}

func setSessionCookie(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: value, Path: "/", MaxAge: maxAge, HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode})
}

// serveOwn 处理网关自己的地址。这里的任何请求都不会转给 dsh。
func (g *gateway) serveOwn(w http.ResponseWriter, r *http.Request, dev device, leaf *x509.Certificate, token string, authed bool) {
	switch r.Method + " " + r.URL.Path {
	case "GET /__gw/api/status":
		writeJSON(w, http.StatusOK, map[string]any{"authenticated": authed, "device": dev.Label,
			"cert_not_after": leaf.NotAfter.UTC(), "renew_due": g.renewDue(leaf)})
	case "POST /__gw/api/login":
		var body struct {
			Code string `json:"code"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 1024)).Decode(&body) != nil {
			writeError(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
			return
		}
		if status, wait := g.login(w, r, dev, body.Code); status != http.StatusOK {
			failLogin(w, status, wait)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	case "POST /__gw/api/logout", "POST /__gw/logout":
		if authed {
			err := g.st.logout(token)
			g.disconnect(dev.ID, sessionHash(token))
			if err != nil {
				writeError(w, http.StatusInternalServerError, "internal", "网关内部错误")
				return
			}
			g.log.Info("logout", "device_id", dev.ID, "source", sourceIP(r))
		}
		setSessionCookie(w, "", -1)
		if r.URL.Path == "/__gw/logout" {
			http.Redirect(w, r, "/__gw/login", http.StatusSeeOther)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	case "POST /__gw/api/renew":
		g.renew(w, r, dev, leaf, authed)
	case "GET /__gw/login":
		writeLoginPage(w, http.StatusOK, dev.Label, safeNext(r.URL.Query().Get("next")), "")
	case "POST /__gw/login":
		r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
		next := safeNext(r.PostFormValue("next"))
		status, wait := g.login(w, r, dev, r.PostFormValue("code"))
		if status != http.StatusOK {
			msg := loginFailText
			if wait > 0 {
				w.Header().Set("Retry-After", retrySeconds(wait))
				msg = "尝试次数过多，请 " + retrySeconds(wait) + " 秒后再试"
			}
			writeLoginPage(w, status, dev.Label, next, msg)
			return
		}
		http.Redirect(w, r, next, http.StatusSeeOther)
	default:
		writeError(w, http.StatusNotFound, "not_found", "没有这个地址")
	}
}

func failLogin(w http.ResponseWriter, status int, wait time.Duration) {
	switch status {
	case http.StatusTooManyRequests:
		w.Header().Set("Retry-After", retrySeconds(wait))
		writeError(w, status, "too_many_attempts", "尝试次数过多，请稍后再试")
	case http.StatusUnauthorized:
		writeError(w, status, "invalid_code", loginFailText)
	default:
		writeError(w, status, "internal", "网关内部错误")
	}
}

// login 校验动态码并建立会话。重复使用的码与错码返回同样结果，但不计入失败次数。
func (g *gateway) login(w http.ResponseWriter, r *http.Request, dev device, code string) (status int, wait time.Duration) {
	now, src := g.st.now(), sourceIP(r)
	if wait := max(g.devices.wait(dev.ID, now), g.sources.wait(src, now)); wait > 0 {
		return http.StatusTooManyRequests, wait
	}
	token, res, err := "", totpWrong, error(nil)
	if codePattern.MatchString(code) {
		token, res, err = g.st.login(dev.ID, code)
	}
	switch {
	case err != nil:
		g.log.Error("state_write_failed")
		return http.StatusInternalServerError, 0
	case res == totpOK:
		g.devices.reset(dev.ID)
		g.sources.reset(src)
		setSessionCookie(w, token, int(sessionMax.Seconds()))
		g.log.Info("login", "device_id", dev.ID, "source", src)
		return http.StatusOK, 0
	case res == totpReplay:
		g.log.Info("login_replay", "device_id", dev.ID, "source", src)
	default:
		locked := g.devices.fail(dev.ID, now)
		locked = g.sources.fail(src, now) || locked
		g.log.Warn("login_failed", "device_id", dev.ID, "source", src, "locked", locked)
	}
	return http.StatusUnauthorized, 0
}

func (g *gateway) renewDue(leaf *x509.Certificate) bool {
	return leaf.NotAfter.Sub(g.st.now()) < renewBefore
}

// renew 为同一把设备公钥换发新证书。设备状态已在入口检查过。
func (g *gateway) renew(w http.ResponseWriter, r *http.Request, dev device, leaf *x509.Certificate, authed bool) {
	switch {
	case !authed:
		writeError(w, http.StatusUnauthorized, "login_required", "需要重新验证")
		return
	case !g.renewDue(leaf):
		writeError(w, http.StatusConflict, "not_due", "证书还没到换发时间")
		return
	}
	pub, err := parseDeviceKey(leaf.RawSubjectPublicKeyInfo)
	if err == nil {
		var cert *x509.Certificate
		if cert, err = g.ca.issue(dev.ID, pub, g.st.now()); err == nil {
			if err = g.st.addCert(dev.ID, deviceCert{fingerprint(cert.Raw), cert.NotAfter}); err == nil {
				g.log.Info("certificate_renewed", "device_id", dev.ID, "source", sourceIP(r))
				writeJSON(w, http.StatusOK, map[string]any{"ok": true, "cert_chain": g.ca.chain(cert)})
				return
			}
		}
	}
	g.log.Error("renew_failed", "device_id", dev.ID)
	writeError(w, http.StatusInternalServerError, "internal", "网关内部错误")
}

func (ca *deviceCA) chain(leaf *x509.Certificate) []string {
	return []string{string(certPEM(leaf.Raw)), string(certPEM(ca.cert.Raw))}
}

// safeNext 只允许跳回本站的普通路径。
func safeNext(next string) string {
	u, err := url.Parse(next)
	if err != nil || u.IsAbs() || u.Host != "" || judgePath(u) != pathProxy {
		return "/"
	}
	return u.RequestURI()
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

func loadPool(path string) (*x509.CertPool, error) {
	b, err := readFile(path)
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	if block, _ := pem.Decode(b); block == nil || !pool.AppendCertsFromPEM(b) {
		return nil, fmt.Errorf("%s 中没有可用的证书", path)
	}
	return pool, nil
}
