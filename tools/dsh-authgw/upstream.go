package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	upstreamCookiePrefix = "dsh-auth-"
	upstreamDialTimeout  = 700 * time.Millisecond // 本机回环；见经验条目：WSL 下未监听端口会挂起
	exchangeTimeout      = 10 * time.Second
	exchangeBackoff      = 5 * time.Second
	reject401Wait        = 5 * time.Second // 等 401 正文的上限
)

var (
	errLaunchURL = errors.New("读不到 dsh 启动地址")
	errExchange  = errors.New("dsh 没有接受启动 token")
)

type deviceKey struct{}

// upstream 负责到本机 dsh-web 的全部请求：为每台设备保管一份独立登录，并在失效时更换。
type upstream struct {
	host      string // 规范主机名:端口，同时是 dsh 核对的 Host
	addr      string
	urlFile   string
	st        *store
	log       *slog.Logger
	transport *http.Transport

	mu    sync.Mutex
	locks map[string]*exchangeState
}

type exchangeState struct {
	sync.Mutex
	failedAt time.Time
}

func newUpstream(host, addr, urlFile string, roots *x509.CertPool, st *store, log *slog.Logger) *upstream {
	name, _, _ := net.SplitHostPort(host)
	d := &net.Dialer{Timeout: upstreamDialTimeout}
	return &upstream{host: host, addr: addr, urlFile: urlFile, st: st, log: log, locks: map[string]*exchangeState{},
		transport: &http.Transport{
			DialContext:         func(ctx context.Context, _, _ string) (net.Conn, error) { return d.DialContext(ctx, "tcp4", addr) },
			TLSClientConfig:     &tls.Config{RootCAs: roots, ServerName: name, MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"}},
			TLSHandshakeTimeout: 5 * time.Second,
			MaxIdleConnsPerHost: 32,
			IdleConnTimeout:     4 * time.Second, // dsh 的 keep-alive 为 5 秒，先于它关闭
			DisableCompression:  true,            // 原样传递，不替客户端解压
		}}
}

func (u *upstream) launchToken() (string, error) {
	b, err := os.ReadFile(u.urlFile)
	if err != nil {
		return "", errLaunchURL
	}
	parsed, err := url.Parse(strings.TrimSpace(string(b)))
	if err != nil || parsed.Query().Get("token") == "" {
		return "", errLaunchURL
	}
	return parsed.Query().Get("token"), nil
}

func (u *upstream) lockFor(id string) *exchangeState {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.locks[id] == nil {
		u.locks[id] = &exchangeState{}
	}
	return u.locks[id]
}

// login 返回该设备可用的 dsh 登录。stale 是刚被 dsh 拒绝的登录值，空表示正常取用。
func (u *upstream) login(ctx context.Context, id, stale, userAgent string) (*upstreamLogin, error) {
	usable := func() *upstreamLogin {
		l, now := u.st.upstream(id), u.st.now()
		if l == nil || l.Value == stale || !now.Before(l.Expires) {
			return nil
		}
		return l
	}
	// 剩余不足一成有效期时提前换；换失败但旧的仍有效就继续用旧的。
	renewSoon := func(l *upstreamLogin) bool {
		return u.st.now().After(l.Expires.Add(-l.Expires.Sub(l.IssuedAt) / 10))
	}
	if l := usable(); l != nil && !renewSoon(l) {
		return l, nil
	}
	lock := u.lockFor(id)
	lock.Lock()
	defer lock.Unlock()
	old := usable()
	if old != nil && !renewSoon(old) {
		return old, nil
	}
	if time.Since(lock.failedAt) < exchangeBackoff {
		if old != nil {
			return old, nil
		}
		return nil, errExchange
	}
	l, err := u.exchange(ctx, old, userAgent)
	if err != nil {
		if ctx.Err() == nil { // 客户端自己断开不算失败
			lock.failedAt = time.Now()
			u.log.Warn("upstream_login_failed", "device_id", id, "reason", err.Error())
		}
		if old != nil {
			return old, nil
		}
		return nil, err
	}
	if err := u.st.setUpstream(id, *l); err != nil {
		return nil, err
	}
	u.log.Info("upstream_login", "device_id", id)
	return l, nil
}

func (u *upstream) exchange(ctx context.Context, old *upstreamLogin, userAgent string) (*upstreamLogin, error) {
	token, err := u.launchToken()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, exchangeTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+u.host+"/?token="+url.QueryEscape(token), nil)
	if err != nil {
		return nil, errExchange
	}
	req.Header.Set("User-Agent", userAgent) // dsh 据此在设备列表里显示
	if old != nil {
		req.Header.Set("Cookie", old.Name+"="+old.Value) // 带旧登录换新，dsh 视为同一台设备续期
	}
	resp, err := u.transport.RoundTrip(req)
	if err != nil {
		return nil, errors.New("连不上 dsh") // 原始错误可能带地址与 token，不外传
	}
	defer resp.Body.Close()
	now := u.st.now()
	for _, c := range resp.Cookies() {
		if resp.StatusCode == http.StatusSeeOther && strings.HasPrefix(c.Name, upstreamCookiePrefix) && c.Value != "" && c.MaxAge > 0 {
			return &upstreamLogin{Name: c.Name, Value: c.Value, IssuedAt: now, Expires: now.Add(time.Duration(c.MaxAge) * time.Second)}, nil
		}
	}
	return nil, errExchange
}

// loginRejected 判断 401 是否来自 dsh 的登录校验（两种固定正文），并保证正文仍可被完整读取。
// 其他 401 是业务结果，要原样交给客户端。
func loginRejected(resp *http.Response) bool {
	if resp.StatusCode != http.StatusUnauthorized {
		return false
	}
	const api, page = "unauthorized", "dsh web authentication required"
	body := resp.Body
	defer time.AfterFunc(reject401Wait, func() { body.Close() }).Stop()
	// 逐段读，一旦看出不是这两种正文就停，不等业务响应写完。
	var head []byte
	var err error
	buf := make([]byte, 128)
	for err == nil && len(head) < len(page) && (strings.HasPrefix(api, string(head)) || strings.HasPrefix(page, string(head))) {
		var n int
		n, err = body.Read(buf)
		head = append(head, buf[:n]...)
	}
	rest := io.Reader(body)
	if err != nil {
		rest = errReader{err} // 已读到的结尾或错误照样交给后面的读取方
	}
	resp.Body = struct {
		io.Reader
		io.Closer
	}{io.MultiReader(bytes.NewReader(head), rest), body}
	return (string(head) == api && err == io.EOF) || strings.HasPrefix(string(head), page)
}

type errReader struct{ err error }

func (r errReader) Read([]byte) (int, error) { return 0, r.err }

// RoundTrip 注入该设备的 dsh 登录；登录失效时只对没有正文的请求换新后重试一次。
func (u *upstream) RoundTrip(req *http.Request) (*http.Response, error) {
	id, _ := req.Context().Value(deviceKey{}).(string)
	send := func(l *upstreamLogin, method string) (*http.Response, error) {
		r := req.Clone(req.Context())
		r.Method = method
		r.Header.Set("Cookie", l.Name+"="+l.Value)
		return u.transport.RoundTrip(r)
	}
	// HEAD 的 401 没有正文可看：用同一份登录对同一地址补一次 GET 来分辨（design: head-401-probe）。
	rejected := func(resp *http.Response, l *upstreamLogin) (bool, error) {
		if resp.StatusCode != http.StatusUnauthorized || req.Method != http.MethodHead {
			return loginRejected(resp), nil
		}
		probe, err := send(l, http.MethodGet)
		if err != nil {
			return false, err
		}
		defer probe.Body.Close()
		return loginRejected(probe), nil
	}
	l, err := u.login(req.Context(), id, "", req.UserAgent())
	if err != nil {
		closeBody(req)
		return nil, err
	}
	resp, err := send(l, req.Method)
	if err != nil {
		return nil, err
	}
	bad, err := rejected(resp, l)
	if err == nil && !bad {
		return resp, nil
	}
	resp.Body.Close()
	if err != nil {
		return nil, err
	}
	fresh, err := u.login(req.Context(), id, l.Value, req.UserAgent())
	if err != nil {
		return nil, err
	}
	if req.Body != nil && req.Body != http.NoBody {
		return nil, errors.New("dsh 登录已更换，带正文的请求需要客户端重发")
	}
	if resp, err = send(fresh, req.Method); err != nil {
		return nil, err
	}
	if bad, err = rejected(resp, fresh); err == nil && !bad {
		return resp, nil
	}
	resp.Body.Close()
	return nil, errors.Join(err, errExchange) // 刚换的登录也不被接受：不把 dsh 的未登录响应交给客户端
}

func closeBody(r *http.Request) {
	if r.Body != nil {
		r.Body.Close()
	}
}

// proxy 原样转发，只替换 Host、去掉两侧 Cookie。Rewrite 模式下标准库会先去掉客户端自报的转发头。
func (u *upstream) proxy() http.Handler {
	return &httputil.ReverseProxy{
		Rewrite: func(p *httputil.ProxyRequest) {
			p.Out.URL.Scheme, p.Out.URL.Host, p.Out.Host = "https", u.host, u.host
			p.Out.URL.RawQuery = p.In.URL.RawQuery // 标准库会清理解析不了的参数，这里要求原样
			for _, h := range []string{"Cookie", "X-Real-Ip", "X-Forwarded-Port", "X-Forwarded-Server", "Via"} {
				p.Out.Header.Del(h)
			}
			if _, ok := p.In.Header["User-Agent"]; !ok {
				p.Out.Header.Set("User-Agent", "")
			}
		},
		Transport:     u,
		FlushInterval: -1,
		ErrorLog:      slog.NewLogLogger(slog.DiscardHandler, slog.LevelError), // 标准库的错误文本带完整地址
		ModifyResponse: func(resp *http.Response) error {
			resp.Header.Del("Set-Cookie")
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if r.Context().Err() != nil {
				panic(http.ErrAbortHandler) // 客户端已断开，或设备被吊销
			}
			id, _ := r.Context().Value(deviceKey{}).(string)
			u.log.Warn("upstream_error", "device_id", id)
			writeError(w, http.StatusBadGateway, "upstream_unavailable", "dsh 暂时不可用，请稍后重试")
		},
	}
}
