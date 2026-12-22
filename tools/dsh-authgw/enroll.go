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
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync/atomic"
	"time"
)

const (
	enrollWindow = 5 * time.Minute
	enrollPort   = "13082"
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

// enroller 在登记命令存续期间打开局域网注册口。
type enroller struct {
	addr       string // 局域网地址:13082
	configLine string
	g          *gateway
	cert       func() (*tls.Certificate, error)
	busy       atomic.Bool
}

type enrollOptions struct {
	label   string
	ssh     bool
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
	ln, err := net.Listen("tcp4", e.addr)
	if err != nil {
		return "", errors.New("无法打开局域网注册口")
	}
	bound := ln.Addr().(*net.TCPAddr).AddrPort().Addr()
	token := randomHex(16)
	type result struct {
		id  string
		err error
	}
	done := make(chan result, 1)
	h := &enrollHandler{e: e, o: o, token: token, ctx: ctx, lan: lanPrefix(bound),
		finish: func(id string, err error) { done <- result{id, err} }}
	srv := newHTTPServer(h)
	edge := newEdgeListener(ln, false)
	go srv.Serve(tls.NewListener(edge, &tls.Config{MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"},
		GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return e.cert() }}))
	defer srv.Close()
	if err := o.ready(e.configLine + ";enroll=" + token); err != nil {
		return "", err
	}
	select {
	case r := <-done:
		// 让最后一个响应送达后再关闭。
		sctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		_ = srv.Shutdown(sctx)
		return r.id, r.err
	case <-ctx.Done():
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
	e      *enroller
	o      enrollOptions
	token  string
	ctx    context.Context
	lan    netip.Prefix
	used   atomic.Bool
	finish func(id string, err error)
}

func (h *enrollHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	src := sourceIP(r)
	if ip, err := netip.ParseAddr(src); err != nil || !h.lan.Contains(ip.Unmap()) {
		writeError(w, http.StatusForbidden, "not_lan", "只能在家里局域网登记")
		return
	}
	if r.Method != http.MethodPost || r.URL.Path != "/enroll" {
		writeError(w, http.StatusNotFound, "not_found", "没有这个地址")
		return
	}
	var req enrollRequest
	if json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(&req) != nil {
		writeError(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}
	if subtle.ConstantTimeCompare([]byte(req.Token), []byte(h.token)) != 1 {
		writeError(w, http.StatusForbidden, "bad_token", "注册码无效或已过期")
		return
	}
	spki, err1 := base64.StdEncoding.DecodeString(req.SPKI)
	proof, err2 := base64.StdEncoding.DecodeString(req.Proof)
	pub, err3 := parseDeviceKey(spki)
	if errors.Join(err1, err2, err3) != nil || !ecdsa.VerifyASN1(pub, proofMessage(req.Token, spki), proof) {
		writeError(w, http.StatusBadRequest, "bad_proof", "公钥或持有证明不正确")
		return
	}
	if !h.used.CompareAndSwap(false, true) {
		writeError(w, http.StatusConflict, "token_used", "注册码已被使用")
		return
	}
	g := h.e.g
	ctx, cancel := context.WithCancel(h.ctx)
	defer cancel()
	defer context.AfterFunc(r.Context(), cancel)()
	if !h.o.confirm(ctx, fingerprint(spki), src) || ctx.Err() != nil {
		g.log.Info("enroll_declined", "source", src)
		writeError(w, http.StatusForbidden, "declined", "家里电脑没有同意这次登记")
		h.finish("", errEnrollDeclined)
		return
	}
	id := randomHex(deviceIDBytes)
	secret := newTOTPSecret()
	cert, err := g.ca.issue(id, pub, g.st.now())
	if err == nil {
		err = g.st.addDevice(device{ID: id, Label: h.o.label, SSH: h.o.ssh, TOTPSecret: secret,
			Certs: []deviceCert{{fingerprint(cert.Raw), cert.NotAfter}}})
	}
	if err != nil {
		g.log.Error("enroll_failed")
		writeError(w, http.StatusInternalServerError, "internal", "网关内部错误")
		h.finish("", errors.New("登记失败：状态无法写入"))
		return
	}
	g.log.Info("enrolled", "device_id", id, "source", src, "ssh", h.o.ssh)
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

func checkLabel(s string) (string, error) {
	s = strings.TrimSpace(s)
	if s == "" || len([]rune(s)) > maxLabelRunes || strings.ContainsFunc(s, func(r rune) bool { return r < 0x20 || r == 0x7f }) {
		return "", errors.New("--label 不能为空、不能含控制字符，最长 40 个字")
	}
	return s, nil
}
