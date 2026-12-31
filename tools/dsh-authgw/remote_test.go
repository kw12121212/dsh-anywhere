package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base32"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

const (
	phonePeer   = "100.64.0.7" // 夹具地址，不是真实节点
	phoneSource = phonePeer + ":40000"
	pairCode    = "042917" // 夹具手机屏幕上的配对码
)

// remoteDevice 是一台经 tailnet 映射提交登记的设备。
type remoteDevice struct {
	r    *rig
	key  *ecdsa.PrivateKey
	spki []byte
}

func newRemoteDevice(r *rig) *remoteDevice {
	key := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	return &remoteDevice{r, key, must(x509.MarshalPKIXPublicKey(&key.PublicKey))}
}

func (d *remoteDevice) signed(token string) enrollRequest {
	return enrollRequest{token, b64(d.spki), b64(must(ecdsa.SignASN1(rand.Reader, d.key, proofMessage(token, d.spki))))}
}

// request 是带配对码承诺的登记请求。
func (d *remoteDevice) request(token string) remoteEnrollRequest {
	return d.requestWith(token, pairCommit(token, pairCode))
}

// requestWith 与新版 App 一样声明支持两段确认，承诺由调用方给出。
func (d *remoteDevice) requestWith(token, pair string) remoteEnrollRequest {
	return remoteEnrollRequest{d.signed(token), pair, remoteConfirmCapability}
}

func (d *remoteDevice) preflight(token string) (int, string, error) {
	return d.send(proxyHeaderBytes(phoneSource), "POST", "/enroll/preflight", d.requestWith(token, ""))
}

// send 先写 prefix（通常是 PROXY 头）再握手。err 不为 nil 表示没有得到 HTTP 响应。
func (d *remoteDevice) send(prefix []byte, method, path string, body any) (int, string, error) {
	return d.sendTo(d.r.remote, prefix, method, path, body)
}

func (d *remoteDevice) sendTo(addr string, prefix []byte, method, path string, body any) (int, string, error) {
	tr := &http.Transport{DisableKeepAlives: true, TLSClientConfig: &tls.Config{RootCAs: d.r.web.pool, ServerName: "home.example"},
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			c, err := (&net.Dialer{}).DialContext(ctx, "tcp4", addr)
			if err == nil {
				_, err = c.Write(prefix)
			}
			return c, err
		}}
	resp, err := (&http.Client{Transport: tr, Timeout: 10 * time.Second}).Do(must(http.NewRequest(method, "https://home.example"+path, bytes.NewReader(must(json.Marshal(body))))))
	if err != nil {
		return 0, "", err
	}
	defer resp.Body.Close()
	return resp.StatusCode, string(must(io.ReadAll(resp.Body))), nil
}

func (d *remoteDevice) submit(token string) (int, string, error) {
	return d.send(proxyHeaderBytes(phoneSource), "POST", "/enroll", d.request(token))
}

// settle 走完手机一侧剩下的两步：确认并保存后回执，收到激活成功后签收。
func (d *remoteDevice) settle(token, body string) {
	d.r.t.Helper()
	id := deviceIDOf(body)
	if s, text, err := d.ack(token, id); err != nil || s != 200 {
		d.r.t.Errorf("回执: %d %s %v", s, text, err)
	}
	if s, text, err := d.receipt(token, id); err != nil || s != 200 {
		d.r.t.Errorf("签收: %d %s %v", s, text, err)
	}
}

func deviceIDOf(body string) string {
	var resp enrollResponse
	_ = json.Unmarshal([]byte(body), &resp)
	return resp.DeviceID
}

// client 用登记得到的内容组成一台可以登录的设备。
func (d *remoteDevice) client(body string) *client {
	var resp enrollResponse
	must(0, json.Unmarshal([]byte(body), &resp))
	return &client{t: d.r.t, r: d.r, id: resp.DeviceID, source: phoneSource,
		secret: must(base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(resp.TOTP.Secret)),
		cert:   must(tls.X509KeyPair([]byte(strings.Join(resp.CertChain, "")), must(marshalKey(d.key))))}
}

// recordDeviceResult 记下设备侧一次登记提交得到的 status、响应正文与 err（成功失败都记）。
// submitAsync 在 goroutine 里写、失败的测试线程读，所以要加锁。
func (r *rig) recordDeviceResult(status int, text string, err error) {
	r.devMu.Lock()
	defer r.devMu.Unlock()
	r.devStatus, r.devText, r.devErr, r.devRecorded = status, text, err, true
}

// deviceDiag 是追加到失败输出里的设备侧现场：最近一次提交的 status、正文（超长截断）与 err。
// 还没有记录时说明请求在途或尚未发出。它只读记录、不等待，所以 t.Fatalf 时仍可安全调用。
func (r *rig) deviceDiag() string {
	r.devMu.Lock()
	defer r.devMu.Unlock()
	if !r.devRecorded {
		return "设备侧提交尚未返回（请求在途，或还没发出）"
	}
	full, note := []rune(r.devText), ""
	if len(full) > 120 {
		note = fmt.Sprintf("（正文截断，全文 %d 字符）", len(full))
		full = full[:120]
	}
	return fmt.Sprintf("status=%d text=%q err=%v%s", r.devStatus, string(full), r.devErr, note)
}

// remoteWindow 打开远程登记窗口，返回合一码整行。终端自动录入正确的配对码，answer 只收到确认事件。
func (r *rig) remoteWindow(ctx context.Context, answer func(controlEvent) string) (code, token string, result chan error) {
	r.t.Helper()
	return r.remoteWindowRaw(ctx, func(token string, e controlEvent) string {
		if e.Event == "pair" {
			return pairCommit(token, pairCode)
		}
		return answer(e)
	})
}

// remoteWindowRaw 把配对码与确认两种事件都交给 answer。
func (r *rig) remoteWindowRaw(ctx context.Context, answer func(token string, e controlEvent) string) (code, token string, result chan error) {
	r.t.Helper()
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second) // 出错时不必等满窗口
	r.t.Cleanup(cancel)
	codes, result := make(chan string, 1), make(chan error, 1)
	go func() {
		var token string
		result <- controlCall(ctx, r.state, controlRequest{Op: "enroll", Label: "phone", Remote: true}, func(e controlEvent) string {
			switch e.Event {
			case "ready":
				_, _, token, _ = parseCode(e.Code)
				codes <- e.Code
			case "pair", "confirm":
				return answer(token, e)
			}
			return ""
		})
	}()
	select {
	case code = <-codes:
	case err := <-result:
		r.t.Fatalf("远程登记窗口没有打开: %v", err)
	}
	_, _, token, err := parseCode(code)
	if err != nil || len(token) != 32 {
		r.t.Fatalf("合一码不对: %v", err)
	}
	return code, token, result
}

func portClosed(addr string) bool {
	for deadline := time.Now().Add(time.Second); ; time.Sleep(20 * time.Millisecond) {
		c, err := net.DialTimeout("tcp4", addr, time.Second)
		if err != nil {
			return true
		}
		c.Close()
		if time.Now().After(deadline) {
			return false
		}
	}
}

// events 取出网关日志里各登记事件，按顺序排列。
func (r *rig) enrollEvents() (names []string, all []map[string]any) {
	for _, line := range strings.Split(r.log.String(), "\n") {
		var m map[string]any
		if json.Unmarshal([]byte(line), &m) == nil && strings.HasPrefix(m["msg"].(string), "enroll_") {
			names, all = append(names, m["msg"].(string)), append(all, m)
		}
	}
	return
}

// [req:access-gateway#home-only-enrollment]
func TestRemoteEnrollApprovedWithProxy(t *testing.T) {
	r := newRig(t)
	if !portClosed(r.remote) {
		t.Fatal("没有登记命令时远程登记口不应打开")
	}
	d := newRemoteDevice(r)
	var asked controlEvent
	_, token, result := r.remoteWindow(t.Context(), func(e controlEvent) string { asked = e; return "y" })
	if !r.enrollClosed() {
		t.Error("远程登记不应打开局域网注册口")
	}
	status, body, err := d.submit(token)
	if err != nil || status != 200 {
		t.Fatalf("登记失败: %d %s %v", status, body, err)
	}
	d.settle(token, body)
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	if asked.Source != phonePeer || asked.Fingerprint != fingerprint(d.spki) {
		t.Errorf("终端看到的来源或指纹不对: %+v", asked)
	}
	if !portClosed(r.remote) {
		t.Error("登记完成后远程登记口没有关闭")
	}
	c := d.client(body)
	if c.login(c.code()) != 200 || c.get("/api/x").status != 200 {
		t.Error("远程登记的设备应能登录并使用")
	}
}

// [req:access-gateway#remote-enrollment-source]
func TestRemoteEnrollRejectsMissingProxy(t *testing.T) {
	r := newRig(t)
	d := newRemoteDevice(r)
	asked := make(chan struct{}, 9)
	_, token, result := r.remoteWindow(t.Context(), func(controlEvent) string { asked <- struct{}{}; return "y" })
	good, allowed := d.request(token), proxyHeaderBytes(phoneSource)
	for name, prefix := range map[string][]byte{"没有 PROXY 头": nil, "v1 文本头": []byte("PROXY TCP4 100.64.0.7 127.0.0.1 40000 13083\r\n"),
		"LOCAL 命令": append(append([]byte{}, proxySignature...), 0x20, 0x11, 0, 12, 100, 64, 0, 7, 127, 0, 0, 1, 1, 1, 1, 1)} {
		if s, _, err := d.send(prefix, "POST", "/enroll", good); err == nil {
			t.Errorf("%s: 应在 TLS 前断开，却得到 HTTP %d", name, s)
		}
	}
	bad := good
	bad.Token = strings.Repeat("0", 32)
	stolen := good
	stolen.Proof = b64(must(ecdsa.SignASN1(rand.Reader, must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader)), proofMessage(token, d.spki))))
	for name, tc := range map[string]struct {
		prefix       []byte
		method, path string
		body         remoteEnrollRequest
		status       int
		code         string
	}{
		"注册码不对":        {allowed, "POST", "/enroll", bad, 403, "bad_token"},
		"注册码对但不是自己的钥匙": {allowed, "POST", "/enroll", stolen, 400, "bad_proof"},
		"方法不对":         {allowed, "GET", "/enroll", good, 404, "not_found"},
		"路径不对":         {allowed, "POST", "/__gw/api/status", good, 404, "not_found"},
	} {
		s, body, err := d.send(tc.prefix, tc.method, tc.path, tc.body)
		if err != nil || s != tc.status || errorCode(body) != tc.code || strings.Contains(body, "cert_chain") {
			t.Errorf("%s: %d %s %v，应为 %d %s", name, s, body, err, tc.status, tc.code)
		}
	}
	if len(asked) != 0 {
		t.Error("不合格的请求打扰了终端")
	}
	if n := len(r.run.gw.st.list()); n != 0 {
		t.Errorf("不合格的请求留下了 %d 台设备", n)
	}
	// 上面的拒绝都没有用掉注册码
	s, body, err := d.submit(token)
	if err != nil || s != 200 {
		t.Errorf("合格的请求应成功: %d %s %v", s, body, err)
	}
	d.settle(token, body)
	if err := <-result; err != nil {
		t.Error(err)
	}
}

func errorCode(body string) string { return result{body: body}.code() }

// [req:access-gateway#home-only-enrollment]
func TestRemoteEnrollOneTokenAndWindow(t *testing.T) {
	r := newRig(t)
	d := newRemoteDevice(r)
	asked, release := make(chan struct{}), make(chan string)
	_, token, result := r.remoteWindow(t.Context(), func(controlEvent) string { asked <- struct{}{}; return <-release })
	first := make(chan int, 1)
	go func() { s, _, _ := d.submit(token); first <- s }()
	<-asked
	if s, body, _ := newRemoteDevice(r).submit(token); s != 409 || errorCode(body) != "token_used" {
		t.Errorf("注册码第二次使用: %d %s", s, body)
	}
	if _, err := r.control(controlRequest{Op: "enroll", Label: "x"}); err == nil {
		t.Error("远程窗口打开时应拒绝另一个登记窗口")
	}
	release <- "n"
	if s := <-first; s != 403 {
		t.Errorf("终端拒绝后设备得到 %d", s)
	}
	if err := <-result; err == nil || !portClosed(r.remote) {
		t.Errorf("拒绝后应报错并关口: %v", err)
	}
	// 上一个窗口的注册码在新窗口里无效；命令中断后关口
	ctx, interrupt := context.WithCancel(t.Context())
	_, _, result = r.remoteWindow(ctx, func(controlEvent) string { return "y" })
	if s, body, _ := d.submit(token); s != 403 || errorCode(body) != "bad_token" {
		t.Errorf("旧注册码: %d %s", s, body)
	}
	interrupt()
	<-result
	if !portClosed(r.remote) {
		t.Error("命令中断后远程登记口仍开着")
	}
	// 到时间后关口，正在等确认的设备也得不到证书
	remoteEnrollWindow = 500 * time.Millisecond
	defer func() { remoteEnrollWindow = 10 * time.Minute }()
	_, token, result = r.remoteWindow(t.Context(), func(controlEvent) string { time.Sleep(time.Second); return "y" })
	if s, _, _ := d.submit(token); s == 200 {
		t.Error("超时后设备仍拿到了证书")
	}
	if err := <-result; err == nil || !portClosed(r.remote) {
		t.Errorf("超时后应报错并关口: %v", err)
	}
	if n := len(r.run.gw.st.list()); n != 0 {
		t.Errorf("留下了 %d 台设备", n)
	}
	names, _ := r.enrollEvents()
	if got := strings.Join(names, " "); !strings.Contains(got, "enroll_declined enroll_closed") || !strings.HasSuffix(got, "enroll_timeout enroll_closed") {
		t.Errorf("拒绝与超时的审计事件不对: %s", got)
	}
}

// [req:access-gateway#enrollment-audit]
func TestRemoteEnrollAuditHasNoSecrets(t *testing.T) {
	r := newRig(t)
	d := newRemoteDevice(r)
	code, token, result := r.remoteWindow(t.Context(), func(controlEvent) string { return "y" })
	d.preflight(token)
	_, body, err := d.submit(token)
	if err != nil {
		t.Fatal(err)
	}
	d.settle(token, body)
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	names, events := r.enrollEvents()
	if got := strings.Join(names, " "); got != "enroll_open enroll_preflight enroll_attempt enroll_pair_prompt enroll_pair_verified enroll_confirm enroll_pending enroll_ack enroll_activated enroll_receipt enroll_closed" {
		t.Fatalf("事件顺序: %s", got)
	}
	shown := shortFingerprint(fingerprint(d.spki))
	for i, e := range events {
		if e["window"] == "" || e["window"] != events[0]["window"] || e["mode"] != "remote" {
			t.Errorf("事件缺少窗口标识或模式: %v", e)
		}
		if i >= 1 && i <= 9 && (e["source"] != phonePeer || e["fingerprint"] != shown) {
			t.Errorf("事件缺少来源或指纹: %v", e)
		}
	}
	c := d.client(body)
	if events[1]["result"] != "ok" || events[2]["result"] != "accepted" || events[6]["device_id"] != c.id || events[8]["device_id"] != c.id || events[10]["result"] != "enrolled" {
		t.Errorf("事件内容不对: %v", events)
	}
	log := r.log.String()
	for name, s := range map[string]string{"注册码": token, "合一码": code, "动态码密钥": encodeSecret(c.secret), "动态码密钥(b64)": b64(c.secret),
		"证书(PEM)": "BEGIN CERTIFICATE", "证书(b64)": b64(c.cert.Certificate[0])[:60], "公钥": b64(d.spki), "私钥": "PRIVATE KEY", "持有证明": "proof\":"} {
		if s == "" || strings.Contains(log, s) {
			t.Errorf("日志含有%s，或测试没有取到它", name)
		}
	}
	// 本机登记同样留下审计
	r.enrollDevice("phone", "y")
	if _, events = r.enrollEvents(); events[len(events)-1]["mode"] != "lan" || events[len(events)-1]["result"] != "enrolled" {
		t.Errorf("局域网登记没有审计: %v", events[len(events)-1])
	}
}
