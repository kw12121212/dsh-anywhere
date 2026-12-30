package main

import (
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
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
	id, _ := d.submitCapable(token)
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
