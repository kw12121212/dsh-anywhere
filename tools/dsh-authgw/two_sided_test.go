package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

const (
	ackDomain     = "dsh-enroll-ack-v1"
	receiptDomain = "dsh-enroll-receipt-v1"
)

// confirmation 是手机在按 y 之后发给家里的签名消息；domain 区分回执与签收。
func (d *remoteDevice) confirmation(domain, token, id string) map[string]string {
	sum := sha256.Sum256(append([]byte(domain+"\x00"+token+"\x00"+id+"\x00"), d.spki...))
	return map[string]string{"token": token, "spki": b64(d.spki), "device_id": id, "proof": b64(must(ecdsa.SignASN1(rand.Reader, d.key, sum[:])))}
}

// ack 告诉家里：手机已经确认并保存。
func (d *remoteDevice) ack(token, id string) (int, string, error) {
	return d.send(proxyHeaderBytes(phoneSource), "POST", "/enroll/ack", d.confirmation(ackDomain, token, id))
}

// receipt 告诉家里：手机已经收到激活成功。
func (d *remoteDevice) receipt(token, id string) (int, string, error) {
	return d.send(proxyHeaderBytes(phoneSource), "POST", "/enroll/receipt", d.confirmation(receiptDomain, token, id))
}

// submitCapable 提交登记并声明支持两段确认，返回家里给的设备编号与整个答复。
func (d *remoteDevice) submitCapable(token string) (id string, reply map[string]any) {
	d.r.t.Helper()
	body := map[string]string{"token": token, "spki": b64(d.spki), "proof": d.signed(token).Proof, "pair": pairCommit(token, pairCode), "confirm": "ack-v1"}
	s, text, err := d.send(proxyHeaderBytes(phoneSource), "POST", "/enroll", body)
	if err != nil || s != 200 {
		d.r.t.Fatalf("登记请求: %d %s %v", s, text, err)
	}
	must(0, json.Unmarshal([]byte(text), &reply))
	id, _ = reply["device_id"].(string)
	return id, reply
}

// stillWaiting 确认命令还没有结束、登记口还开着。
func (r *rig) stillWaiting(result chan error, when string) {
	r.t.Helper()
	select {
	case err := <-result:
		r.t.Fatalf("%s，命令就结束了: %v", when, err)
	case <-time.After(300 * time.Millisecond):
	}
	if s, _, err := newRemoteDevice(r).preflight(strings.Repeat("0", 32)); err != nil || s != 403 {
		r.t.Fatalf("%s，登记口就关了: %d %v", when, s, err)
	}
}

// 按 y 之后、手机回执之前：设备不在任何名单里，命令没有结束，登记口还开着。
//
// [req:access-gateway#home-only-enrollment]
func TestRemoteTwoSidedPendingUntilAck(t *testing.T) {
	r := newRig(t)
	before := r.onDisk()
	d := newRemoteDevice(r)
	_, token, result := r.remoteWindow(t.Context(), func(controlEvent) string { return "y" })
	id, reply := d.submitCapable(token)
	if n := len(r.run.gw.st.list()); n != 0 {
		t.Errorf("手机还没确认就登记了 %d 台设备", n)
	}
	for name, content := range r.onDisk() {
		if content != before[name] || strings.Contains(content, id) {
			t.Errorf("手机还没确认就改了 %s", name)
		}
	}
	if reply["pending"] != true || reply["cert_chain"] == nil || reply["totp"] == nil || len(id) != 2*deviceIDBytes {
		t.Errorf("答复应标明待确认，并带设备编号、证书与动态码参数: pending=%v", reply["pending"])
	}
	r.stillWaiting(result, "手机还没确认")
}

// 回执之后设备才生效；签收之后命令才报完成并关口。
//
// [req:access-gateway#home-only-enrollment]
func TestRemoteTwoSidedAckActivatesAndCliWaitsReceipt(t *testing.T) {
	r := newRig(t)
	d := newRemoteDevice(r)
	_, token, result := r.remoteWindow(t.Context(), func(controlEvent) string { return "y" })
	id, reply := d.submitCapable(token)
	s, body, err := d.ack(token, id)
	var got struct {
		OK        bool   `json:"ok"`
		Activated bool   `json:"activated"`
		DeviceID  string `json:"device_id"`
	}
	json.Unmarshal([]byte(body), &got)
	if err != nil || s != 200 || !got.OK || !got.Activated || got.DeviceID != id {
		t.Fatalf("回执应得到激活成功: %d %s %v", s, body, err)
	}
	if l := r.run.gw.st.list(); len(l) != 1 || l[0].ID != id || l[0].Status != statusActive {
		t.Errorf("回执后设备应已登记: %+v", l)
	}
	if c := d.client(string(must(json.Marshal(reply)))); c.login(c.code()) != 200 || c.get("/api/x").status != 200 {
		t.Error("回执后设备应能登录")
	}
	r.stillWaiting(result, "手机还没签收")
	if s, body, err := d.receipt(token, id); err != nil || s != 200 {
		t.Fatalf("签收: %d %s %v", s, body, err)
	}
	if err := <-result; err != nil {
		t.Errorf("签收后命令应成功: %v", err)
	}
	if !portClosed(r.remote) {
		t.Error("签收后登记口没有关闭")
	}
	if b := string(must(os.ReadFile(r.state + "/" + exportDir + "/" + devicesFile))); !strings.Contains(b, id) {
		t.Error("设备没有写进导出名单")
	}
}

// finalizeIn 改短按 y 之后的时限。
func finalizeIn(t *testing.T, d time.Duration) {
	old := enrollFinalizeTimeout
	enrollFinalizeTimeout = d
	t.Cleanup(func() { enrollFinalizeTimeout = old })
}

// endedWith 等命令报出 want，并确认登记口已关、审计以 events 结尾；返回审计的全部内容。
func (r *rig) endedWith(result chan error, want error, events string) []map[string]any {
	r.t.Helper()
	select {
	case err := <-result:
		if err == nil || !strings.Contains(err.Error(), want.Error()) {
			r.t.Errorf("命令的结果是 %v，应为 %v", err, want)
		}
	case <-time.After(5 * time.Second):
		r.t.Fatal("命令没有结束")
	}
	if !portClosed(r.remote) {
		r.t.Error("登记口没有关闭")
	}
	r.stop() // 等日志写完
	names, all := r.enrollEvents()
	if got := strings.Join(names, " "); !strings.HasSuffix(got, events) {
		r.t.Errorf("审计: %s，应以 %s 结尾", got, events)
	}
	return all
}

// 不是这台手机、这次登记的回执一律不生效，也不影响随后的正确回执；收回之后再来的回执得到「已结束」。
//
// [req:access-gateway#home-only-enrollment]
func TestRemoteTwoSidedBadAckRejected(t *testing.T) {
	r := newRig(t)
	before := r.onDisk()
	d, other := newRemoteDevice(r), newRemoteDevice(r)
	ctx, interrupt := context.WithCancel(t.Context())
	defer interrupt()
	_, token, result := r.remoteWindow(ctx, func(controlEvent) string { return "y" })
	if s, body, err := d.ack(token, "0123456789abcdef"); err != nil || s != 410 || errorCode(body) != "closed" {
		t.Errorf("还没有待确认的设备: %d %s %v", s, body, err)
	}
	id, _ := d.submitCapable(token)
	with := func(change func(m map[string]string)) map[string]string {
		m := d.confirmation(ackDomain, token, id)
		change(m)
		return m
	}
	for name, tc := range map[string]struct {
		path   string
		body   any
		status int
		code   string
	}{
		"签名是别的内容的": {"/enroll/ack", with(func(m map[string]string) { m["proof"] = d.signed(token).Proof }), 403, "bad_proof"},
		"拿签收当回执":   {"/enroll/ack", d.confirmation(receiptDomain, token, id), 403, "bad_proof"},
		"设备编号不对":   {"/enroll/ack", d.confirmation(ackDomain, token, "0123456789abcdef"), 403, "bad_proof"},
		"别人的公钥与签名": {"/enroll/ack", other.confirmation(ackDomain, token, id), 403, "bad_proof"},
		"只换公钥":     {"/enroll/ack", with(func(m map[string]string) { m["spki"] = b64(other.spki) }), 403, "bad_proof"},
		"注册码不对":    {"/enroll/ack", d.confirmation(ackDomain, strings.Repeat("0", 32), id), 403, "bad_token"},
		"格式不对":     {"/enroll/ack", []int{1}, 400, "bad_request"},
		"没回执就签收":   {"/enroll/receipt", d.confirmation(receiptDomain, token, id), 409, "not_activated"},
	} {
		s, body, err := d.send(proxyHeaderBytes(phoneSource), "POST", tc.path, tc.body)
		if err != nil || s != tc.status || errorCode(body) != tc.code {
			t.Errorf("%s: %d %s %v，应为 %d %s", name, s, body, err, tc.status, tc.code)
		}
	}
	for name, content := range r.onDisk() {
		if content != before[name] {
			t.Errorf("不合格的回执改了 %s", name)
		}
	}
	if n := len(r.run.gw.st.list()); n != 0 {
		t.Errorf("不合格的回执登记了 %d 台设备", n)
	}
	r.stillWaiting(result, "回执都不合格")
	if s, body, err := d.ack(token, id); err != nil || s != 200 {
		t.Errorf("正确的回执仍应生效: %d %s %v", s, body, err)
	}
	interrupt()
	<-result

	h, d, finished := heldHandler(r)
	h.rollback(false)
	if s, body := confirmTo(h, "/enroll/ack", d.confirmation(ackDomain, h.token, vectorID)); s != 410 || errorCode(body) != "closed" {
		t.Errorf("收回之后的回执: %d %s", s, body)
	}
	if err := <-finished; !errors.Is(err, errEnrollNotConfirmed) || r.run.gw.st.find(vectorID) != nil {
		t.Errorf("收回后不应留下设备: %v", err)
	}
}

// 与手机端测试（DeviceEnrollmentTest）写的是同一组固定值；注册码与公钥取自 testdata/device-auth-vectors.json 的 enroll_proof。
const (
	vectorToken   = "0123456789abcdef0123456789abcdef"
	vectorID      = "0123456789abcdef"
	vectorSPKI    = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEaxfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpZP40Li/hp/m47n60p8D54WK84zV2sxXs7LtkBoN79R9Q=="
	vectorAck     = "1d73cc26eb0786f5db49bf33b42185df1ff086bf280a5cd9c0a675fcea7c404f"
	vectorReceipt = "df7a40d39f2584a92f35b397b6608dd2ba9915670dcc222c5640bbf3e3e6f974"
)

// heldHandler 是一个已按 y、正等 vectorID 这台设备回执的登记口，不经网络。
func heldHandler(r *rig) (*enrollHandler, *remoteDevice, chan error) {
	d, finished := newRemoteDevice(r), make(chan error, 9)
	h := &enrollHandler{e: &enroller{g: r.run.gw}, o: enrollOptions{remote: true}, token: vectorToken, parent: r.t.Context(), ctx: r.t.Context(),
		log: r.run.gw.log, finish: func(_ string, err error) { finished <- err }}
	h.hold(device{ID: vectorID, Label: "phone", TOTPSecret: newTOTPSecret(), Certs: []deviceCert{{"夹具", nowFunc().Add(time.Hour)}}}, d.spki, phonePeer, "夹具")
	r.t.Cleanup(func() { h.rollback(true) })
	return h, d, finished
}

func confirmTo(h *enrollHandler, path string, body any) (int, string) {
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(string(must(json.Marshal(body)))))
	h.ServeHTTP(w, req)
	return w.Code, w.Body.String()
}

// 签名原文与手机端逐字节一致，并且用途、注册码、设备编号、公钥都绑在签名里。
//
// [req:access-gateway#home-only-enrollment]
func TestRemoteTwoSidedAckSignatureVector(t *testing.T) {
	spki := must(base64.StdEncoding.DecodeString(vectorSPKI))
	for domain, want := range map[string]string{ackDomain: vectorAck, receiptDomain: vectorReceipt} {
		if got := hex.EncodeToString(confirmMessage(domain, vectorToken, vectorID, spki)); got != want {
			t.Errorf("%s 的摘要 = %s", domain, got)
		}
	}
	r := newRig(t)
	h, d, _ := heldHandler(r)
	for _, step := range []struct{ path, domain, other string }{{"/enroll/ack", ackDomain, receiptDomain}, {"/enroll/receipt", receiptDomain, ackDomain}} {
		for name, signed := range map[string]map[string]string{
			"用途":   d.confirmation(step.other, vectorToken, vectorID),
			"注册码":  d.confirmation(step.domain, strings.Repeat("0", 32), vectorID),
			"设备编号": d.confirmation(step.domain, vectorToken, "fedcba9876543210"),
			"公钥":   (&remoteDevice{r, d.key, spki}).confirmation(step.domain, vectorToken, vectorID),
		} {
			body := d.confirmation(step.domain, vectorToken, vectorID)
			body["proof"] = signed["proof"] // 其余字段都对，只有签名绑的是别的
			if s, text := confirmTo(h, step.path, body); s != 403 || errorCode(text) != "bad_proof" {
				t.Errorf("%s 换了%s: %d %s", step.path, name, s, text)
			}
		}
		if s, text := confirmTo(h, step.path, d.confirmation(step.domain, vectorToken, vectorID)); s != 200 {
			t.Errorf("%s 正确的签名: %d %s", step.path, s, text)
		}
	}
}

// 答复在路上丢了，手机会重发：重发的回执与签收都照常答复，但设备只登记一台、事件只记一次。
//
// [req:access-gateway#home-only-enrollment]
func TestRemoteTwoSidedAckRetryIsIdempotent(t *testing.T) {
	r := newRig(t)
	d := newRemoteDevice(r)
	_, token, result := r.remoteWindow(t.Context(), func(controlEvent) string { return "y" })
	id, _ := d.submitCapable(token)
	for range 2 {
		if s, body, err := d.ack(token, id); err != nil || s != 200 || !strings.Contains(body, `"activated":true`) {
			t.Fatalf("回执: %d %s %v", s, body, err)
		}
	}
	if n := len(r.run.gw.st.list()); n != 1 {
		t.Errorf("登记了 %d 台设备", n)
	}
	if s, body, err := d.receipt(token, id); err != nil || s != 200 {
		t.Fatalf("签收: %d %s %v", s, body, err)
	}
	if err := <-result; err != nil {
		t.Error(err)
	}
	names, _ := r.enrollEvents()
	if got := strings.Join(names, " "); strings.Count(got, "enroll_activated") != 1 || !strings.HasSuffix(got, "enroll_ack enroll_activated enroll_ack enroll_receipt enroll_closed") {
		t.Errorf("审计: %s", got)
	}

	h, d, finished := heldHandler(r)
	confirmTo(h, "/enroll/ack", d.confirmation(ackDomain, vectorToken, vectorID))
	for range 2 {
		if s, body := confirmTo(h, "/enroll/receipt", d.confirmation(receiptDomain, vectorToken, vectorID)); s != 200 {
			t.Errorf("签收: %d %s", s, body)
		}
	}
	h.rollback(false) // 完成之后到时不再收回
	if len(finished) != 1 || <-finished != nil {
		t.Error("重复签收应只完成一次")
	}
	if l := r.run.gw.st.list(); len(l) != 2 || l[1].Status != statusActive {
		t.Errorf("已签收的设备不应受影响: %+v", l)
	}
	again, _ := r.enrollEvents()
	if got := strings.Join(again[len(names):], " "); got != "enroll_ack enroll_activated enroll_receipt" {
		t.Errorf("重复签收的审计: %s", got)
	}
}

// 按 y 之后、手机回执之前中断命令：什么设备都不留下，命令报失败。
//
// [req:access-gateway#home-only-enrollment]
func TestRemoteTwoSidedCancelBeforeAckLeavesNoDevice(t *testing.T) {
	r := newRig(t)
	before := r.onDisk()
	d := newRemoteDevice(r)
	ctx, interrupt := context.WithCancel(t.Context())
	_, token, result := r.remoteWindow(ctx, func(controlEvent) string { return "y" })
	id, _ := d.submitCapable(token)
	interrupt()
	if err := <-result; err == nil {
		t.Error("中断的命令不应报成功")
	}
	if !portClosed(r.remote) {
		t.Error("登记口没有关闭")
	}
	if s, _, err := d.ack(token, id); err == nil {
		t.Errorf("迟到的回执得到 %d", s)
	}
	r.stop()
	for name, content := range r.onDisk() {
		if content != before[name] {
			t.Errorf("中断后改了 %s", name)
		}
	}
	names, all := r.enrollEvents()
	if got := strings.Join(names, " "); !strings.HasSuffix(got, "enroll_pending enroll_rolled_back enroll_closed") {
		t.Errorf("审计: %s", got)
	}
	if e := all[len(all)-2]; e["reason"] != "cancelled" || e["device_id"] != id || all[len(all)-1]["result"] != "not_confirmed" {
		t.Errorf("审计没有写明原因: %v %v", e, all[len(all)-1])
	}
}

// 手机一直不回执：到时丢弃，命令报失败。
//
// [req:access-gateway#home-only-enrollment]
func TestRemoteTwoSidedNoAckTimesOut(t *testing.T) {
	finalizeIn(t, 300*time.Millisecond)
	r := newRig(t)
	before := r.onDisk()
	d := newRemoteDevice(r)
	_, token, result := r.remoteWindow(t.Context(), func(controlEvent) string { return "y" })
	d.submitCapable(token)
	all := r.endedWith(result, errEnrollNotConfirmed, "enroll_pending enroll_rolled_back enroll_closed")
	if e := all[len(all)-2]; e["reason"] != "no_ack" {
		t.Errorf("审计没有写明原因: %v", e)
	}
	for name, content := range r.onDisk() {
		if content != before[name] {
			t.Errorf("没有回执却改了 %s", name)
		}
	}
}

// 已回执但没有签收：到时撤销这台设备，命令报失败。
//
// [req:access-gateway#home-only-enrollment]
func TestRemoteTwoSidedMissingReceiptRevokesDevice(t *testing.T) {
	finalizeIn(t, time.Second)
	r := newRig(t)
	d := newRemoteDevice(r)
	_, token, result := r.remoteWindow(t.Context(), func(controlEvent) string { return "y" })
	id, reply := d.submitCapable(token)
	if s, body, err := d.ack(token, id); err != nil || s != 200 {
		t.Fatalf("回执: %d %s %v", s, body, err)
	}
	c := d.client(string(must(json.Marshal(reply))))
	if c.login(c.code()) != 200 {
		t.Fatal("回执后设备应能登录")
	}
	if err := <-result; err == nil || !strings.Contains(err.Error(), errEnrollNoReceipt.Error()) {
		t.Errorf("命令的结果是 %v", err)
	}
	if l := r.run.gw.st.list(); len(l) != 1 || l[0].Status != statusRevoked {
		t.Errorf("没有签收的设备应已吊销: %+v", l)
	}
	if x := c.do("GET", "/api/x", nil); x.err == nil && x.status == 200 {
		t.Error("吊销后原来的会话仍可用")
	}
	if !portClosed(r.remote) {
		t.Error("登记口没有关闭")
	}
	names, all := r.enrollEvents()
	if got := strings.Join(names, " "); !strings.HasSuffix(got, "enroll_activated enroll_rolled_back enroll_closed") {
		t.Errorf("审计: %s", got)
	}
	if e := all[len(all)-2]; e["reason"] != "no_receipt" || e["revoked"] != true || e["device_id"] != id {
		t.Errorf("审计没有写明原因: %v", e)
	}
}

// 已回执、还没签收时网关停止：先把这台设备撤销并写盘，重新启动后它也不能用。
//
// [req:access-gateway#home-only-enrollment]
func TestRemoteTwoSidedGatewayStopRevokesUnreceipted(t *testing.T) {
	r := newRig(t)
	d := newRemoteDevice(r)
	_, token, _ := r.remoteWindow(t.Context(), func(controlEvent) string { return "y" })
	id, _ := d.submitCapable(token)
	if s, body, err := d.ack(token, id); err != nil || s != 200 {
		t.Fatalf("回执: %d %s %v", s, body, err)
	}
	r.stop()
	r.restart()
	if l := r.run.gw.st.list(); len(l) != 1 || l[0].ID != id || l[0].Status != statusRevoked {
		t.Errorf("网关停止后没有撤销未签收的设备: %+v", l)
	}
}

// 按 y 之后另算时限：原窗口到了也不打断手机确认。
//
// [req:access-gateway#home-only-enrollment]
func TestRemoteTwoSidedFinalizeOutlivesWindow(t *testing.T) {
	old := remoteEnrollWindow
	remoteEnrollWindow = 500 * time.Millisecond
	defer func() { remoteEnrollWindow = old }()
	finalizeIn(t, 5*time.Second)
	r := newRig(t)
	d := newRemoteDevice(r)
	_, token, result := r.remoteWindow(t.Context(), func(controlEvent) string { return "y" })
	id, _ := d.submitCapable(token)
	time.Sleep(700 * time.Millisecond)
	r.stillWaiting(result, "原窗口到时")
	if s, body, err := d.ack(token, id); err != nil || s != 200 {
		t.Errorf("回执: %d %s %v", s, body, err)
	}
	if s, body, err := d.receipt(token, id); err != nil || s != 200 {
		t.Errorf("签收: %d %s %v", s, body, err)
	}
	if err := <-result; err != nil || len(r.run.gw.st.list()) != 1 {
		t.Errorf("应正常完成: %v", err)
	}
}

// 旧版 App 在用掉注册码之前就被拒绝，同一个注册码留给更新后的 App；终端不受打扰。
//
// [req:access-gateway#remote-enrollment-pairing]
func TestRemoteTwoSidedOldClientRefusedBeforeTokenUse(t *testing.T) {
	r := newRig(t)
	d := newRemoteDevice(r)
	asked := make(chan string, 9)
	_, token, result := r.remoteWindowRaw(t.Context(), func(token string, e controlEvent) string {
		asked <- e.Event
		if e.Event == "pair" {
			return pairCommit(token, pairCode)
		}
		return "y"
	})
	for _, path := range []string{"/enroll/preflight", "/enroll"} {
		for name, confirm := range map[string]string{"没有声明": "", "声明的是别的": "ack-v0"} {
			req := d.request(token)
			req.Confirm = confirm
			s, body, err := d.send(proxyHeaderBytes(phoneSource), "POST", path, req)
			if err != nil || s != 426 || errorCode(body) != "client_update_required" || strings.Contains(body, "cert_chain") {
				t.Errorf("%s %s: %d %s %v", path, name, s, body, err)
			}
		}
	}
	if len(asked) != 0 || len(r.run.gw.st.list()) != 0 {
		t.Error("旧版 App 的请求打扰了终端或留下了设备")
	}
	if s, body, err := d.preflight(token); err != nil || s != 200 {
		t.Errorf("注册码应还能预检: %d %s %v", s, body, err)
	}
	s, body, err := d.submit(token)
	if err != nil || s != 200 {
		t.Fatalf("注册码应还能登记: %d %s %v", s, body, err)
	}
	d.settle(token, body)
	if err := <-result; err != nil {
		t.Error(err)
	}
}

// 成功与失败的审计都能按发生顺序说明经过，且不含任何敏感内容。
//
// [req:access-gateway#enrollment-audit]
func TestRemoteTwoSidedAuditOrder(t *testing.T) {
	const until = "enroll_open enroll_preflight enroll_attempt enroll_pair_prompt enroll_pair_verified enroll_confirm enroll_pending "
	for _, tc := range []struct {
		name         string
		ack, receipt bool
		events       string
		outcome      string
	}{
		{"完成", true, true, "enroll_ack enroll_activated enroll_receipt enroll_closed", "enrolled"},
		{"没有回执", false, false, "enroll_rolled_back enroll_closed", "not_confirmed"},
		{"没有签收", true, false, "enroll_ack enroll_activated enroll_rolled_back enroll_closed", "no_receipt"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if !tc.receipt {
				finalizeIn(t, 500*time.Millisecond)
			}
			r := newRig(t)
			d := newRemoteDevice(r)
			_, token, result := r.remoteWindow(t.Context(), func(controlEvent) string { return "y" })
			d.preflight(token)
			id, reply := d.submitCapable(token)
			secrets := []string{token, pairCode, pairCommit(token, pairCode), "BEGIN ", b64(d.spki), reply["totp"].(map[string]any)["secret"].(string)}
			if tc.ack {
				d.ack(token, id)
			}
			if tc.receipt {
				d.receipt(token, id)
			}
			if err := <-result; (err == nil) != tc.receipt {
				t.Errorf("命令的结果: %v", err)
			}
			names, all := r.enrollEvents()
			if got := strings.Join(names, " "); got != until+tc.events {
				t.Errorf("审计: %s", got)
			}
			for i, e := range all {
				if e["window"] != all[0]["window"] || i >= 6 && i < len(all)-1 && (e["device_id"] != id || e["source"] != phonePeer || e["fingerprint"] == nil) {
					t.Errorf("事件缺少窗口、设备、来源或指纹: %v", e)
				}
			}
			if all[len(all)-1]["result"] != tc.outcome {
				t.Errorf("结果: %v", all[len(all)-1])
			}
			for i, secret := range secrets {
				if strings.Contains(r.log.String(), secret) {
					t.Errorf("日志里有第 %d 项敏感内容", i)
				}
			}
		})
	}
}
