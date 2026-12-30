package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// 登记窗口的最长时间；只有测试会改短。
var (
	enrollWindow       = 5 * time.Minute  // 家里局域网登记，以及电脑端 enroll 命令的等待
	remoteEnrollWindow = 10 * time.Minute // 远程登记：要留出转交注册码、报配对码与核对指纹的时间

	// 远程登记按 y 之后，等手机确认、保存并签收的最长时间；从按 y 起另算，不看窗口还剩多少
	enrollFinalizeTimeout = 2 * time.Minute
)

// remoteConfirmCapability 是手机声明支持两段确认的写法；没有声明的旧版 App 在用掉注册码之前就被拒绝。
const remoteConfirmCapability = "ack-v1"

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
	errRemoteSSH      = errors.New("远程登记不能同时允许 SSH（--ssh），需要 SSH 请回家登记")

	errEnrollNotConfirmed = errors.New("手机没有确认保存，登记未生效；请重新运行登记命令")
	errEnrollNoReceipt    = errors.New("手机没有完成最终签收，登记已撤销；请重新运行登记命令")
)

type enrollRequest struct {
	Token string `json:"token"`
	SPKI  string `json:"spki"`  // 公钥 DER 的标准 base64
	Proof string `json:"proof"` // 对 proofMessage 的 ECDSA 签名（ASN.1）的标准 base64
}

// remoteEnrollRequest 是远程登记的请求，多一个配对码承诺（见 pairCommit，预检时不带）和两段确认的能力声明。
type remoteEnrollRequest struct {
	enrollRequest
	Pair    string `json:"pair,omitempty"`
	Confirm string `json:"confirm,omitempty"`
}

// confirmRequest 是按 y 之后手机发来的回执（/enroll/ack）或签收（/enroll/receipt）；Proof 是对 confirmMessage 的签名。
type confirmRequest struct {
	enrollRequest
	DeviceID string `json:"device_id"`
}

type enrollResponse struct {
	OK        bool     `json:"ok"`
	DeviceID  string   `json:"device_id"`
	CertChain []string `json:"cert_chain"`
	TOTP      totpInfo `json:"totp"`
	Pending   bool     `json:"pending,omitempty"` // 远程登记：设备还没有生效，要等手机回执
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
	remote  bool
	ready   func(code string) error                                          // 注册口已打开
	confirm func(ctx context.Context, fingerprint, source string) (yes bool) // 阻塞到终端作答或 ctx 结束
	pair    func(ctx context.Context, attempt int) (commit string, ok bool)  // 同上，只在远程登记时调用；ok 为假表示没有作答
}

// waitIdle 等正在进行的登记收尾，最多 limit：网关退出前要把已激活但没有签收的设备撤销掉。
func (e *enroller) waitIdle(limit time.Duration) {
	for end := time.Now().Add(limit); e.busy.Load() && time.Now().Before(end); {
		time.Sleep(5 * time.Millisecond)
	}
}

// run 打开注册口，直到登记完成、被拒绝、超时或 parent 取消；返回时注册口必定已关闭。
func (e *enroller) run(parent context.Context, o enrollOptions) (string, error) {
	if !e.busy.CompareAndSwap(false, true) {
		return "", errEnrollBusy
	}
	defer e.busy.Store(false)
	addr, mode, window := e.addr, "lan", enrollWindow
	if o.remote {
		addr, mode, window = e.remoteAddr, "remote", remoteEnrollWindow
	}
	ctx, cancel := context.WithTimeout(parent, window)
	defer cancel()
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
	h := &enrollHandler{e: e, o: o, token: token, parent: parent, ctx: ctx, log: log,
		finish: func(id string, err error) { done <- result{id, err} }}
	if !o.remote {
		h.lan = lanPrefix(bound)
	}
	srv := newHTTPServer(h)
	edge := newEdgeListener(ln, o.remote)
	go srv.Serve(tls.NewListener(edge, &tls.Config{MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"},
		GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return e.cert() }}))
	outcome := "interrupted"
	log.Info("enroll_open", "label", o.label)
	defer func() {
		srv.Close()
		log.Info("enroll_closed", "result", outcome)
	}()
	code := e.configLine + ";enroll=" + token
	if o.remote {
		_, host, _, err := parseCode(e.configLine)
		if err != nil {
			return "", err
		}
		code += ";enrollhost=" + net.JoinHostPort(host, remoteEnrollPort)
	}
	if err := o.ready(code); err != nil {
		return "", err
	}
	var r result
	select {
	case r = <-done:
	case <-ctx.Done():
		if h.settled.CompareAndSwap(false, true) { // 还没开始签发，从此不会再签发
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				outcome = "timeout"
				log.Info("enroll_timeout")
			}
			if o.remote { // 监听立即关闭，再给挂起的请求一点时间把结果送到手机
				sctx, stop := context.WithTimeout(context.Background(), 800*time.Millisecond)
				defer stop()
				_ = srv.Shutdown(sctx)
			}
			return "", errEnrollTimeout
		}
		r = <-done // 已经开始签发：以实际结果为准；远程登记另有时限，见 hold
	}
	switch {
	case r.err == nil:
		outcome = "enrolled"
	case errors.Is(r.err, errEnrollDeclined):
		outcome = "declined"
	case errors.Is(r.err, errEnrollTimeout):
		outcome = "timeout"
	case errors.Is(r.err, errPairFailed):
		outcome = "pair_failed"
	case errors.Is(r.err, errEnrollNotConfirmed):
		outcome = "not_confirmed"
	case errors.Is(r.err, errEnrollNoReceipt):
		outcome = "no_receipt"
	default:
		outcome = "failed"
	}
	// 让最后一个响应送达后再关闭。
	sctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	_ = srv.Shutdown(sctx)
	return r.id, r.err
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
	parent context.Context // 命令中断或网关停止
	ctx    context.Context // 同上，外加登记窗口到时
	log    *slog.Logger    // 带窗口标识与模式；注册码、配对码及其承诺、密钥与证书从不写入
	lan    netip.Prefix    // 本机登记只收这个网段；远程登记的来源只记审计，不作判断
	used   atomic.Bool
	// 「开始签发」与「窗口关闭」只有先到的一个生效，另一个随之作罢
	settled atomic.Bool
	finish  func(id string, err error) // 只能调用一次；远程登记按 y 之后由 held 的状态保证

	held heldDevice
}

func (h *enrollHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	src := sourceIP(r)
	preflight := h.o.remote && r.URL.Path == "/enroll/preflight"
	event := "enroll_attempt"
	if preflight {
		event = "enroll_preflight"
	}
	attempt := func(result string, more ...any) {
		h.log.Info(event, append([]any{"source", src, "result", result}, more...)...)
	}
	if ip, err := netip.ParseAddr(src); !h.o.remote && (err != nil || !h.lan.Contains(ip.Unmap())) {
		attempt("source_rejected")
		writeError(w, http.StatusForbidden, "not_lan", "只能在家里局域网登记")
		return
	}
	if h.o.remote && r.Method == http.MethodPost && (r.URL.Path == "/enroll/ack" || r.URL.Path == "/enroll/receipt") {
		h.serveConfirm(w, r, src, r.URL.Path == "/enroll/receipt")
		return
	}
	if r.Method != http.MethodPost || r.URL.Path != "/enroll" && !preflight {
		attempt("not_found")
		writeError(w, http.StatusNotFound, "not_found", "没有这个地址")
		return
	}
	var req remoteEnrollRequest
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
	if h.o.remote && req.Confirm != remoteConfirmCapability {
		attempt("client_update_required", "fingerprint", shown)
		writeError(w, http.StatusUpgradeRequired, "client_update_required", "手机上的 App 版本过旧，请更新后再登记")
		return
	}
	if h.o.remote && !preflight && !pairCommitPattern.MatchString(req.Pair) {
		attempt("bad_pair", "fingerprint", shown)
		writeError(w, http.StatusBadRequest, "bad_pair", "缺少配对码承诺或格式不正确")
		return
	}
	// 预检只看注册码是否还能用，不占用它
	if preflight && !h.used.Load() {
		attempt("ok", "fingerprint", shown)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "label": h.o.label})
		return
	}
	if preflight || !h.used.CompareAndSwap(false, true) {
		attempt("token_used", "fingerprint", shown)
		writeError(w, http.StatusConflict, "token_used", "注册码已被使用")
		return
	}
	attempt("accepted", "fingerprint", shown)
	g := h.e.g
	ctx, cancel := context.WithCancel(h.ctx)
	defer cancel()
	defer context.AfterFunc(r.Context(), cancel)()
	if h.o.remote {
		if err := h.pair(ctx, req.Pair, src, shown); err != nil {
			writeError(w, http.StatusForbidden, "pair_failed", "配对码不正确或已作废")
			h.finish("", err)
			return
		}
	}
	if !h.o.confirm(ctx, fp, src) || ctx.Err() != nil || !h.settled.CompareAndSwap(false, true) {
		err := h.stopped(src, shown)
		writeError(w, http.StatusForbidden, "declined", "家里电脑没有同意这次登记")
		h.finish("", err)
		return
	}
	h.log.Info("enroll_confirm", "source", src, "fingerprint", shown)
	id := randomHex(deviceIDBytes)
	secret := newTOTPSecret()
	cert, err := g.ca.issue(id, pub, g.st.now())
	var dev device
	if err == nil {
		dev = device{ID: id, Label: h.o.label, SSH: h.o.ssh, TOTPSecret: secret, Certs: []deviceCert{{fingerprint(cert.Raw), cert.NotAfter}}}
		if !h.o.remote {
			err = g.st.addDevice(dev)
		}
	}
	if err != nil {
		h.log.Error("enroll_failed", "source", src, "fingerprint", shown)
		writeError(w, http.StatusInternalServerError, "internal", "网关内部错误")
		h.finish("", errors.New("登记失败：状态无法写入"))
		return
	}
	reply := enrollResponse{OK: true, DeviceID: id, CertChain: g.ca.chain(cert), TOTP: totpInfo{encodeSecret(secret), "SHA1", totpDigits, totpPeriod}}
	if h.o.remote {
		h.log.Info("enroll_pending", "device_id", id, "source", src, "fingerprint", shown)
		h.hold(dev, spki, src, shown)
		reply.Pending = true
		writeJSON(w, http.StatusOK, reply)
		return
	}
	h.log.Info("enroll_enrolled", "device_id", id, "source", src, "fingerprint", shown, "ssh", h.o.ssh)
	writeJSON(w, http.StatusOK, reply)
	h.finish(id, nil)
}

// heldStage 是远程登记按 y 之后的进度；heldClosed 之后什么都不再改变。
type heldStage int

const (
	heldNone      heldStage = iota // 还没有按 y
	heldPending                    // 等手机回执；设备只在内存里
	heldActivated                  // 已登记，等手机签收
	heldDone                       // 已签收
	heldClosed                     // 已丢弃或撤销
)

// heldDevice 是已同意、尚未得到手机最终确认的设备。mu 覆盖每次状态变化连同它的写盘：
// 到时或中断不会与回执交错，也就不会在丢弃之后又写入设备。
type heldDevice struct {
	mu         sync.Mutex
	stage      heldStage
	dev        device
	spki       []byte
	src, shown string
	release    func() // 停掉时限与中断的监视
}

// hold 暂存这台设备，等手机回执与签收；enrollFinalizeTimeout 到时、命令中断或网关停止时收回。
func (h *enrollHandler) hold(dev device, spki []byte, src, shown string) {
	d := &h.held
	d.mu.Lock()
	defer d.mu.Unlock()
	d.stage, d.dev, d.spki, d.src, d.shown = heldPending, dev, spki, src, shown
	timer := time.AfterFunc(enrollFinalizeTimeout, func() { h.rollback(false) })
	unwatch := context.AfterFunc(h.parent, func() { h.rollback(true) })
	d.release = func() { timer.Stop(); unwatch() }
}

// rollback 在没有等到最终确认时收回：没有回执的丢弃，已登记但没有签收的撤销。
func (h *enrollHandler) rollback(cancelled bool) {
	d := &h.held
	d.mu.Lock()
	defer d.mu.Unlock()
	log := h.log.With("device_id", d.dev.ID, "source", d.src, "fingerprint", d.shown)
	reason := func(timeout string) string {
		if cancelled {
			return "cancelled"
		}
		return timeout
	}
	switch d.stage {
	case heldPending:
		d.close(heldClosed)
		log.Info("enroll_rolled_back", "reason", reason("no_ack"))
		h.finish("", errEnrollNotConfirmed)
	case heldActivated:
		d.close(heldClosed)
		result, err := errEnrollNoReceipt, h.e.g.st.revoke(d.dev.ID)
		h.e.g.disconnect(d.dev.ID, "")
		log.Info("enroll_rolled_back", "reason", reason("no_receipt"), "revoked", err == nil)
		if err != nil {
			result = fmt.Errorf("%w。吊销没有完整保存，请运行 dsh-authgw device revoke %s", errEnrollNoReceipt, d.dev.ID)
		}
		h.finish("", result)
	}
}

// close 进入最后的状态，并忘掉动态码密钥。
func (d *heldDevice) close(stage heldStage) {
	d.stage, d.dev.TOTPSecret = stage, nil
	d.release()
}

// confirmMessage 是回执与签收的签名内容：绑定用途、注册码、设备编号与公钥（DER）。
func confirmMessage(domain, token, id string, spki []byte) []byte {
	sum := sha256.Sum256(append([]byte(domain+"\x00"+token+"\x00"+id+"\x00"), spki...))
	return sum[:]
}

// serveConfirm 处理手机的回执（设备随即生效）与签收（命令随即完成）。重复发来的按已处理答复，不再改变什么。
func (h *enrollHandler) serveConfirm(w http.ResponseWriter, r *http.Request, src string, receipt bool) {
	event, domain := "enroll_ack", "dsh-enroll-ack-v1"
	if receipt {
		event, domain = "enroll_receipt", "dsh-enroll-receipt-v1"
	}
	reject := func(status int, code, msg string) {
		h.log.Info(event, "source", src, "result", "rejected", "code", code)
		writeError(w, status, code, msg)
	}
	var req confirmRequest
	if json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(&req) != nil {
		reject(http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}
	if subtle.ConstantTimeCompare([]byte(req.Token), []byte(h.token)) != 1 {
		reject(http.StatusForbidden, "bad_token", "注册码无效或已过期")
		return
	}
	d := &h.held
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.stage == heldNone || d.stage == heldClosed {
		reject(http.StatusGone, "closed", "这次登记已经结束")
		return
	}
	spki, err1 := base64.StdEncoding.DecodeString(req.SPKI)
	proof, err2 := base64.StdEncoding.DecodeString(req.Proof)
	pub, err3 := parseDeviceKey(d.spki)
	if errors.Join(err1, err2, err3) != nil || req.DeviceID != d.dev.ID || !bytes.Equal(spki, d.spki) ||
		!ecdsa.VerifyASN1(pub, confirmMessage(domain, h.token, d.dev.ID, d.spki), proof) {
		reject(http.StatusForbidden, "bad_proof", "设备编号、公钥或持有证明不正确")
		return
	}
	log := h.log.With("device_id", d.dev.ID, "source", src, "fingerprint", d.shown)
	if receipt {
		if d.stage == heldPending {
			reject(http.StatusConflict, "not_activated", "设备还没有生效")
			return
		}
		if d.stage == heldActivated {
			d.close(heldDone)
			log.Info(event, "result", "accepted")
			defer h.finish(d.dev.ID, nil) // 先把答复写出去，再让命令收尾
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	if d.stage == heldPending {
		if err := h.e.g.st.addDevice(d.dev); err != nil {
			log.Error("enroll_failed")
			writeError(w, http.StatusInternalServerError, "internal", "网关内部错误")
			return
		}
		d.stage = heldActivated
		log.Info(event, "result", "accepted")
		log.Info("enroll_activated")
	} else {
		log.Info(event, "result", "retry")
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "activated": true, "device_id": d.dev.ID})
}

// pair 等终端录入配对码。只比较承诺；错满次数、窗口关闭或对方断开都使本次登记作废。
func (h *enrollHandler) pair(ctx context.Context, want, src, shown string) error {
	for n := 1; n <= pairAttempts; n++ {
		h.log.Info("enroll_pair_prompt", "source", src, "fingerprint", shown, "attempt", n)
		got, ok := h.o.pair(ctx, n)
		if !ok || ctx.Err() != nil {
			return h.stopped(src, shown)
		}
		if subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1 {
			h.log.Info("enroll_pair_verified", "source", src, "fingerprint", shown, "attempt", n)
			return nil
		}
		h.log.Info("enroll_pair_rejected", "source", src, "fingerprint", shown, "attempt", n)
	}
	return errPairFailed
}

// stopped 记下没有等到同意的原因。
func (h *enrollHandler) stopped(src, shown string) error {
	if errors.Is(h.ctx.Err(), context.DeadlineExceeded) {
		h.log.Info("enroll_timeout", "source", src, "fingerprint", shown)
		return errEnrollTimeout
	}
	h.log.Info("enroll_declined", "source", src, "fingerprint", shown)
	return errEnrollDeclined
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
