package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/subtle"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync/atomic"
	"time"
)

var enrollWindow = 5 * time.Minute // 只有测试会改短

const (
	enrollPort = "13082"

	// 远程登记口：只在 onboard --remote 期间监听本机，经同端口的临时 tailnet 映射到达。
	remoteEnrollPort   = "13083"
	remoteEnrollListen = "127.0.0.1:" + remoteEnrollPort
)

var (
	errEnrollBusy     = errors.New("已有一个登记窗口在进行")
	errEnrollDeclined = errors.New("已拒绝，注册码作废")
	errEnrollTimeout  = errors.New("登记窗口已关闭")
)

type enrollRequest struct {
	Token string `json:"token"`
	SPKI  string `json:"spki"`  // 公钥 DER 的标准 base64
	Proof string `json:"proof"` // 对 proofMessage 的 ECDSA 签名（ASN.1）的标准 base64
}

type enrollResponse struct {
	OK        bool     `json:"ok"`
	DeviceID  string   `json:"device_id"`
	CertChain []string `json:"cert_chain"`
	TOTP      totpInfo `json:"totp"`
}

type totpInfo struct {
	Secret    string `json:"secret"`
	Algorithm string `json:"algorithm"`
	Digits    int    `json:"digits"`
	Period    int    `json:"period"`
}

// enroller 在登记命令存续期间打开注册口：默认在局域网，显式远程登记时在本机等 tailnet 映射转来。
type enroller struct {
	addr       string // 局域网地址:13082
	remoteAddr string // 127.0.0.1:13083
	configLine string
	g          *gateway
	cert       func() (*tls.Certificate, error)
	busy       atomic.Bool
}

type enrollOptions struct {
	label   string
	ssh     bool
	peer    netip.Addr                                                       // 有效时为远程登记，只放行这个 tailnet 地址
	ready   func(code string) error                                          // 注册口已打开
	confirm func(ctx context.Context, fingerprint, source string) (yes bool) // 阻塞到终端作答或 ctx 结束
}

// run 打开注册口，直到登记完成、被拒绝、超时或 ctx 取消；返回时注册口必定已关闭。
func (e *enroller) run(ctx context.Context, o enrollOptions) (string, error) {
	if !e.busy.CompareAndSwap(false, true) {
		return "", errEnrollBusy
	}
	defer e.busy.Store(false)
	ctx, cancel := context.WithTimeout(ctx, enrollWindow)
	defer cancel()
	remote := o.peer.IsValid()
	addr, mode := e.addr, "lan"
	if remote {
		addr, mode = e.remoteAddr, "remote"
	}
	ln, err := net.Listen("tcp4", addr)
	if err != nil {
		return "", errors.New("无法打开注册口")
	}
	bound := ln.Addr().(*net.TCPAddr).AddrPort().Addr()
	token := randomHex(16)
	type result struct {
		id  string
		err error
	}
	done := make(chan result, 1)
	log := e.g.log.With("window", randomHex(8), "mode", mode)
	h := &enrollHandler{e: e, o: o, token: token, ctx: ctx, log: log,
		finish: func(id string, err error) { done <- result{id, err} }}
	if remote {
		h.allowed = func(ip netip.Addr) bool { return ip == o.peer }
	} else {
		h.allowed = lanPrefix(bound).Contains
	}
	srv := newHTTPServer(h)
	edge := newEdgeListener(ln, remote)
	go srv.Serve(tls.NewListener(edge, &tls.Config{MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"},
		GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return e.cert() }}))
	outcome := "interrupted"
	open := []any{"label", o.label}
	if remote {
		open = append(open, "peer", o.peer.String())
	}
	log.Info("enroll_open", open...)
	defer func() {
		srv.Close()
		log.Info("enroll_closed", "result", outcome)
	}()
	code := e.configLine + ";enroll=" + token
	if remote {
		_, host, _, err := parseCode(e.configLine)
		if err != nil {
			return "", err
		}
		code += ";enrollhost=" + net.JoinHostPort(host, remoteEnrollPort)
	}
	if err := o.ready(code); err != nil {
		return "", err
	}
	select {
	case r := <-done:
		switch {
		case r.err == nil:
			outcome = "enrolled"
		case errors.Is(r.err, errEnrollDeclined):
			outcome = "declined"
		case errors.Is(r.err, errEnrollTimeout):
			outcome = "timeout"
		default:
			outcome = "failed"
		}
		// 让最后一个响应送达后再关闭。
		sctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		_ = srv.Shutdown(sctx)
		return r.id, r.err
	case <-ctx.Done():
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			outcome = "timeout"
			log.Info("enroll_timeout")
		}
		return "", errEnrollTimeout
	}
}

// lanPrefix 取绑定地址所在网卡的网段；找不到时按 /24。
func lanPrefix(bound netip.Addr) netip.Prefix {
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		if p, err := netip.ParsePrefix(a.String()); err == nil && p.Addr().Unmap() == bound {
			return p.Masked()
		}
	}
	return netip.PrefixFrom(bound, 24).Masked()
}

type enrollHandler struct {
	e       *enroller
	o       enrollOptions
	token   string
	ctx     context.Context
	log     *slog.Logger                 // 带窗口标识与模式；注册码、密钥与证书从不写入
	allowed func(source netip.Addr) bool // 只用于拒绝，不能代替注册码、私钥证明与终端确认
	used    atomic.Bool
	finish  func(id string, err error)
}

func (h *enrollHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	src := sourceIP(r)
	attempt := func(result string, more ...any) {
		h.log.Info("enroll_attempt", append([]any{"source", src, "result", result}, more...)...)
	}
	if ip, err := netip.ParseAddr(src); err != nil || !h.allowed(ip.Unmap()) {
		attempt("source_rejected")
		if h.o.peer.IsValid() {
			writeError(w, http.StatusForbidden, "not_allowed", "这台设备不在本次登记范围内")
		} else {
			writeError(w, http.StatusForbidden, "not_lan", "只能在家里局域网登记")
		}
		return
	}
	if r.Method != http.MethodPost || r.URL.Path != "/enroll" {
		attempt("not_found")
		writeError(w, http.StatusNotFound, "not_found", "没有这个地址")
		return
	}
	var req enrollRequest
	if json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(&req) != nil {
		attempt("bad_request")
		writeError(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}
	if subtle.ConstantTimeCompare([]byte(req.Token), []byte(h.token)) != 1 {
		attempt("bad_token")
		writeError(w, http.StatusForbidden, "bad_token", "注册码无效或已过期")
		return
	}
	spki, err1 := base64.StdEncoding.DecodeString(req.SPKI)
	proof, err2 := base64.StdEncoding.DecodeString(req.Proof)
	pub, err3 := parseDeviceKey(spki)
	if errors.Join(err1, err2, err3) != nil || !ecdsa.VerifyASN1(pub, proofMessage(req.Token, spki), proof) {
		attempt("bad_proof")
		writeError(w, http.StatusBadRequest, "bad_proof", "公钥或持有证明不正确")
		return
	}
	fp := fingerprint(spki)
	shown := shortFingerprint(fp) // 与终端、设备屏幕上的写法一致
	if !h.used.CompareAndSwap(false, true) {
		attempt("token_used", "fingerprint", shown)
		writeError(w, http.StatusConflict, "token_used", "注册码已被使用")
		return
	}
	attempt("accepted", "fingerprint", shown)
	g := h.e.g
	ctx, cancel := context.WithCancel(h.ctx)
	defer cancel()
	defer context.AfterFunc(r.Context(), cancel)()
	if !h.o.confirm(ctx, fp, src) || ctx.Err() != nil {
		err := errEnrollDeclined
		if errors.Is(h.ctx.Err(), context.DeadlineExceeded) {
			err = errEnrollTimeout
			h.log.Info("enroll_timeout", "source", src, "fingerprint", shown)
		} else {
			h.log.Info("enroll_declined", "source", src, "fingerprint", shown)
		}
		writeError(w, http.StatusForbidden, "declined", "家里电脑没有同意这次登记")
		h.finish("", err)
		return
	}
	h.log.Info("enroll_confirm", "source", src, "fingerprint", shown)
	id := randomHex(deviceIDBytes)
	secret := newTOTPSecret()
	cert, err := g.ca.issue(id, pub, g.st.now())
	if err == nil {
		err = g.st.addDevice(device{ID: id, Label: h.o.label, SSH: h.o.ssh, TOTPSecret: secret,
			Certs: []deviceCert{{fingerprint(cert.Raw), cert.NotAfter}}})
	}
	if err != nil {
		h.log.Error("enroll_failed", "source", src, "fingerprint", shown)
		writeError(w, http.StatusInternalServerError, "internal", "网关内部错误")
		h.finish("", errors.New("登记失败：状态无法写入"))
		return
	}
	h.log.Info("enroll_enrolled", "device_id", id, "source", src, "fingerprint", shown, "ssh", h.o.ssh)
	writeJSON(w, http.StatusOK, enrollResponse{OK: true, DeviceID: id, CertChain: g.ca.chain(cert),
		TOTP: totpInfo{encodeSecret(secret), "SHA1", totpDigits, totpPeriod}})
	h.finish(id, nil)
}

// parseCode 拆开合一码，返回一行配置里的 lan 主机与一次性注册码。
func parseCode(code string) (lanHost, originHost, token string, err error) {
	bad := errors.New("注册码格式不正确")
	parts := strings.Split(strings.TrimSpace(code), ";")
	if parts[0] != "dsh1" {
		return "", "", "", bad
	}
	kv := map[string]string{}
	for _, p := range parts[1:] {
		k, v, ok := strings.Cut(p, "=")
		if _, dup := kv[k]; !ok || dup || v == "" {
			return "", "", "", bad
		}
		kv[k] = v
	}
	lanHost, _, err1 := net.SplitHostPort(kv["lan"])
	originHost, _, err2 := net.SplitHostPort(strings.TrimPrefix(kv["origin"], "https://"))
	if err1 != nil || err2 != nil || !strings.HasPrefix(kv["origin"], "https://") {
		return "", "", "", bad
	}
	return lanHost, originHost, kv["enroll"], nil
}

// checkPeer 接受一个可作为 tailnet 来源的 IPv4 地址。
func checkPeer(s string) (netip.Addr, error) {
	ip, err := netip.ParseAddr(s)
	if err != nil || !ip.Is4() || ip.IsUnspecified() || ip.IsLoopback() || ip.IsMulticast() || ip == netip.AddrFrom4([4]byte{255, 255, 255, 255}) {
		return netip.Addr{}, errors.New("--peer 必须是要登记的那台设备的 Tailscale IPv4 地址")
	}
	return ip, nil
}

func checkLabel(s string) (string, error) {
	s = strings.TrimSpace(s)
	if s == "" || len([]rune(s)) > maxLabelRunes || strings.ContainsFunc(s, func(r rune) bool { return r < 0x20 || r == 0x7f }) {
		return "", errors.New("--label 不能为空、不能含控制字符，最长 40 个字")
	}
	return s, nil
}
