package main

import (
	"encoding/json"
	"io"
	"os"
	"strings"
	"testing"
	"time"
)

func TestPairCommitMatchesSharedVectors(t *testing.T) {
	var v struct {
		Cases []struct{ Name, Token, Code, Commit string }
	}
	must(0, json.Unmarshal(must(os.ReadFile("../../testdata/enroll-pair-vectors.json")), &v))
	if len(v.Cases) < 3 {
		t.Fatal("夹具太少")
	}
	for _, c := range v.Cases {
		if got := pairCommit(c.Token, c.Code); got != c.Commit || !pairCommitPattern.MatchString(got) {
			t.Errorf("%s: %s，应为 %s", c.Name, got, c.Commit)
		}
	}
}

// [req:access-gateway#remote-enrollment-pairing]
func TestRemotePairingPreflightDoesNotConsumeToken(t *testing.T) {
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
	for range 2 {
		if s, body, err := d.preflight(token); err != nil || s != 200 || body != `{"label":"phone","ok":true}`+"\n" {
			t.Fatalf("预检: %d %q %v", s, body, err)
		}
	}
	source := proxyHeaderBytes(phoneSource)
	stolen := newRemoteDevice(r).signed(token)
	stolen.SPKI = b64(d.spki)
	if s, body, _ := d.preflight(strings.Repeat("0", 32)); s != 403 || errorCode(body) != "bad_token" {
		t.Errorf("注册码不对的预检: %d %s", s, body)
	}
	if s, body, _ := d.send(source, "POST", "/enroll/preflight", stolen); s != 400 || errorCode(body) != "bad_proof" {
		t.Errorf("没有私钥的预检: %d %s", s, body)
	}
	if s, _, _ := d.send(source, "GET", "/enroll/preflight", nil); s != 404 {
		t.Errorf("预检只接受 POST: %d", s)
	}
	if s, _, err := d.send(nil, "POST", "/enroll/preflight", d.signed(token)); err == nil {
		t.Errorf("没有 PROXY 头的预检应在 TLS 前断开，却得到 %d", s)
	}
	if len(asked) != 0 || len(r.run.gw.st.list()) != 0 {
		t.Error("预检不应打扰终端或签发")
	}
	s, body, err := d.submit(token)
	if err != nil || s != 200 {
		t.Fatalf("预检后仍应能登记: %d %s %v", s, body, err)
	}
	d.settle(token, body)
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	// 本机登记没有预检，也不要配对码
	lan := newRemoteDevice(r)
	token, result = r.window(t.Context(), false, func(e controlEvent) string {
		if e.Event != "confirm" {
			t.Errorf("局域网登记多了一步: %s", e.Event)
		}
		return "n"
	})
	if s, _, _ := lan.sendTo(r.enroll, nil, "POST", "/enroll/preflight", lan.signed(token)); s != 404 {
		t.Errorf("局域网登记口不应有预检: %d", s)
	}
	if s, body, _ := lan.sendTo(r.enroll, nil, "POST", "/enroll", lan.signed(token)); s != 403 || errorCode(body) != "declined" {
		t.Errorf("局域网登记应直接到人工确认: %d", s)
	}
	if err := <-result; err == nil {
		t.Error("终端拒绝后应报错")
	}
	if names, _ := r.enrollEvents(); !strings.HasSuffix(strings.Join(names, " "), "enroll_open enroll_attempt enroll_attempt enroll_declined enroll_closed") {
		t.Errorf("局域网登记的事件变了: %v", names)
	}
}

// [req:access-gateway#remote-enrollment-pairing]
func TestRemotePairingRequiredAndBadCommit(t *testing.T) {
	r := newRig(t)
	d := newRemoteDevice(r)
	asked := make(chan string, 9)
	_, token, result := r.remoteWindow(t.Context(), func(e controlEvent) string { asked <- e.Event; return "y" })
	good := pairCommit(token, pairCode)
	for name, pair := range map[string]string{"没有承诺": "", "明文码": pairCode, "太短": good[1:], "太长": good + "0", "大写": strings.ToUpper(good), "不是十六进制": strings.Repeat("g", 64), "带换行": good + "\n"} {
		s, body, err := d.send(proxyHeaderBytes(phoneSource), "POST", "/enroll", d.requestWith(token, pair))
		if err != nil || s != 400 || errorCode(body) != "bad_pair" {
			t.Errorf("%s: %d %s %v", name, s, body, err)
		}
	}
	if names, _ := r.enrollEvents(); strings.Contains(strings.Join(names, " "), "pair_prompt") || len(asked) != 0 || len(r.run.gw.st.list()) != 0 {
		t.Error("不合格的承诺不应打扰终端或签发")
	}
	s, body, err := d.submit(token)
	if err != nil || s != 200 {
		t.Errorf("注册码不应被用掉: %d %s %v", s, body, err)
	}
	d.settle(token, body)
	<-result
}

// [req:access-gateway#remote-enrollment-pairing]
func TestRemotePairingWrongThreeTimesCloses(t *testing.T) {
	r := newRig(t)
	d := newRemoteDevice(r)
	attempts := make(chan int, 9)
	_, token, result := r.remoteWindowRaw(t.Context(), func(token string, e controlEvent) string {
		if e.Event != "pair" {
			t.Error("配对码没有通过就请人确认")
			return "y"
		}
		attempts <- e.Attempt
		return []string{pairCommit(token, "000000"), pairCode, "y"}[e.Attempt-1] // 错码、明文码、其他内容都不算对
	})
	s, body, err := d.submit(token)
	if err != nil || s != 403 || errorCode(body) != "pair_failed" || strings.Contains(body, "cert_chain") {
		t.Errorf("挂起的请求: %d %s %v", s, body, err)
	}
	if err := <-result; err == nil || err.Error() != errPairFailed.Error() {
		t.Errorf("命令应说明配对码错满次数: %v", err)
	}
	if !portClosed(r.remote) || len(r.run.gw.st.list()) != 0 {
		t.Error("错满次数后应关口且不签发")
	}
	if len(attempts) != 3 || <-attempts != 1 || <-attempts != 2 || <-attempts != 3 {
		t.Error("应正好提示 3 次")
	}
	names, events := r.enrollEvents()
	if got := strings.Join(names, " "); got != "enroll_open enroll_attempt"+strings.Repeat(" enroll_pair_prompt enroll_pair_rejected", 3)+" enroll_closed" || events[7]["attempt"] != 3.0 || events[8]["result"] != "pair_failed" {
		t.Errorf("审计不对: %s %v", got, events)
	}
	// 上个窗口的注册码与承诺在新窗口里无效
	_, _, result = r.remoteWindow(t.Context(), func(controlEvent) string { return "n" })
	if s, body, _ := d.submit(token); s != 403 || errorCode(body) != "bad_token" {
		t.Errorf("旧注册码: %d %s", s, body)
	}
	r.stop()
	<-result
	// 等配对码时窗口到时：作废，手机收到同一个原因
	r = newRig(t)
	remoteEnrollWindow = 500 * time.Millisecond
	defer func() { remoteEnrollWindow = 10 * time.Minute }()
	d = newRemoteDevice(r)
	_, token, result = r.remoteWindowRaw(t.Context(), func(string, controlEvent) string { time.Sleep(time.Second); return "" })
	if s, body, err := d.submit(token); err != nil || s != 403 || errorCode(body) != "pair_failed" {
		t.Errorf("超时: %d %s %v", s, body, err)
	}
	if err := <-result; err == nil || !portClosed(r.remote) || len(r.run.gw.st.list()) != 0 {
		t.Errorf("超时后应报错、关口、不签发: %v", err)
	}
}

// [req:access-gateway#remote-enrollment-pairing]
func TestRemotePairingCorrectThenConfirm(t *testing.T) {
	r := newRig(t)
	d := newRemoteDevice(r)
	order, reuse := make(chan controlEvent, 9), make(chan string, 1)
	_, token, result := r.remoteWindowRaw(t.Context(), func(token string, e controlEvent) string {
		order <- e
		if e.Event == "pair" && e.Attempt == 1 {
			return pairCommit(token, "999999")
		}
		if e.Event == "pair" {
			return pairCommit(token, pairCode)
		}
		_, body, _ := newRemoteDevice(r).submit(token)
		_, again, _ := d.preflight(token)
		reuse <- errorCode(body) + " " + errorCode(again)
		if len(r.run.gw.st.list()) != 0 {
			t.Error("按 y 之前就签发了")
		}
		return "y"
	})
	s, body, err := d.submit(token)
	if err != nil || s != 200 {
		t.Fatalf("登记失败: %d %s %v", s, body, err)
	}
	d.settle(token, body)
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	if len(order) != 3 {
		t.Fatalf("应有两次配对码与一次确认，实际 %d 个事件", len(order))
	}
	first, second, third := <-order, <-order, <-order
	if first.Attempt != 1 || second.Attempt != 2 || third.Event != "confirm" || first.Fingerprint+first.Source+first.Code+first.Message != "" {
		t.Errorf("顺序不对，或配对码通过前就给了设备信息: %+v %+v %+v", first, second, third)
	}
	if third.Source != phonePeer || third.Fingerprint != fingerprint(d.spki) {
		t.Errorf("确认时的来源或指纹不对: %+v", third)
	}
	if got := <-reuse; got != "token_used token_used" {
		t.Errorf("等确认时注册码不能再用: %s", got)
	}
	if c := d.client(body); c.login(c.code()) != 200 || c.get("/api/x").status != 200 {
		t.Error("设备应能登录并使用")
	}
}

// [req:access-gateway#remote-enrollment-source]
func TestRemotePairingAnySourceSameChecks(t *testing.T) {
	for _, source := range []string{"100.64.0.8", "100.127.1.2", "192.168.0.9", "127.0.0.1"} {
		r := newRig(t)
		d := newRemoteDevice(r)
		_, token, result := r.remoteWindow(t.Context(), func(e controlEvent) string {
			if e.Source != source {
				t.Errorf("终端看到的来源 %s，应为 %s", e.Source, source)
			}
			return "y"
		})
		header := proxyHeaderBytes(source + ":40000")
		stolen := d.request(token)
		stolen.Proof = newRemoteDevice(r).signed(token).Proof
		for name, tc := range map[string]struct {
			body remoteEnrollRequest
			code string
		}{"注册码": {d.request(strings.Repeat("0", 32)), "bad_token"}, "私钥证明": {stolen, "bad_proof"}, "配对码": {d.requestWith(token, ""), "bad_pair"}} {
			if s, body, err := d.send(header, "POST", "/enroll", tc.body); err != nil || s == 200 || errorCode(body) != tc.code {
				t.Errorf("%s 缺%s: %d %s %v", source, name, s, body, err)
			}
		}
		s, body, err := d.send(header, "POST", "/enroll", d.request(token))
		if err != nil || s != 200 {
			t.Errorf("%s 各项齐全时应受理: %d %s %v", source, s, body, err)
		}
		id := deviceIDOf(body)
		for _, step := range [][2]string{{"/enroll/ack", ackDomain}, {"/enroll/receipt", receiptDomain}} {
			if s, body, err := d.send(header, "POST", step[0], d.confirmation(step[1], token, id)); err != nil || s != 200 {
				t.Errorf("%s 的 %s 应受理: %d %s %v", source, step[0], s, body, err)
			}
		}
		<-result
		_, events := r.enrollEvents()
		for _, e := range events[1 : len(events)-1] {
			if e["source"] != source {
				t.Errorf("审计没有记下来源: %v", e)
			}
		}
	}
}

// [req:access-gateway#enrollment-audit]
func TestRemotePairingAuditHasNoSecrets(t *testing.T) {
	r := newRig(t)
	d := newRemoteDevice(r)
	const wrong = "865309"
	code, token, result := r.remoteWindowRaw(t.Context(), func(token string, e controlEvent) string {
		if e.Event == "pair" && e.Attempt == 1 {
			return pairCommit(token, wrong)
		} else if e.Event == "pair" {
			return pairCommit(token, pairCode)
		}
		return "y"
	})
	d.preflight(token)
	d.send(proxyHeaderBytes(phoneSource), "POST", "/enroll", d.requestWith(token, pairCode))
	_, body, err := d.submit(token)
	if err != nil {
		t.Fatal(err)
	}
	d.settle(token, body)
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	names, events := r.enrollEvents()
	if got := strings.Join(names, " "); got != "enroll_open enroll_preflight enroll_attempt enroll_attempt enroll_pair_prompt enroll_pair_rejected enroll_pair_prompt enroll_pair_verified enroll_confirm enroll_pending enroll_ack enroll_activated enroll_receipt enroll_closed" {
		t.Fatalf("事件顺序: %s", got)
	}
	if events[5]["attempt"] != 1.0 || events[7]["attempt"] != 2.0 || events[7]["fingerprint"] != shortFingerprint(fingerprint(d.spki)) || events[7]["mode"] != "remote" {
		t.Errorf("事件缺少尝试次数、指纹或模式: %v", events)
	}
	c, log := d.client(body), r.log.String()
	for name, s := range map[string]string{"注册码": token, "合一码": code, "配对码": pairCode, "录错的配对码": wrong, "承诺": pairCommit(token, pairCode), "录错的承诺": pairCommit(token, wrong),
		"动态码密钥": encodeSecret(c.secret), "证书": "BEGIN CERTIFICATE", "公钥": b64(d.spki), "私钥": "PRIVATE KEY"} {
		if s == "" || strings.Contains(log, s) {
			t.Errorf("日志含有%s，或测试没有取到它", name)
		}
	}
}

// [req:access-gateway#remote-enrollment-pairing] [req:access-gateway#enrollment-audit]
func TestOnboardRemotePairingFlow(t *testing.T) {
	r, f := newRig(t), newFakeTailnet(t, otherMappings)
	o := r.onboardRemote(true)
	d := newRemoteDevice(r)
	_, _, token, _ := parseCode(o.code)
	status := d.submitAsync(r.remote, token)
	o.waitFor(t, "请输入老板私聊发来的手机屏幕配对码（第 1/3 次）")
	// 格式不对只在本地重新提示，不算一次
	bad := []string{"", "12345", "1234567", "12 345", "１２３４５６", "abcdef", "y"}
	io.WriteString(o.stdin, strings.Join(bad, "\n")+"\n111222\n")
	o.waitFor(t, "（第 2/3 次）")
	if n := strings.Count(o.out.String(), "（第 1/3 次）"); n != len(bad)+1 {
		t.Errorf("格式不对时应重新提示同一次: %d", n)
	}
	if strings.Contains(o.out.String(), "公钥指纹") {
		t.Error("配对码通过前不应显示指纹")
	}
	io.WriteString(o.stdin, "  "+pairCode+" \r\n")
	o.waitFor(t, "[y/N]")
	out := o.out.String()
	if !strings.Contains(out, "来源地址："+phonePeer) || !strings.Contains(out, shortFingerprint(fingerprint(d.spki))) || !strings.Contains(out, "新设备：手机") {
		t.Errorf("通过后应显示设备名、来源与指纹:\n%s", out)
	}
	io.WriteString(o.stdin, "y\n")
	if s, code := <-status, o.wait(t); s != 200 || code != exitOK {
		t.Errorf("设备 %d，命令 %d: %s", s, code, o.errOut)
	}
	_, events := r.enrollEvents()
	prompts := 0
	for _, e := range events {
		if e["msg"] == "enroll_pair_prompt" {
			prompts++
		}
	}
	_, changes, calls := f.snapshot()
	if prompts != 2 || len(changes) != 2 {
		t.Errorf("网关应只看到 2 次录入: %d；映射命令 %q", prompts, changes)
	}
	all := o.out.String() + o.errOut.String() + r.log.String() + strings.Join(calls, " ")
	for _, s := range []string{pairCode, "111222", "1234567", pairCommit(token, pairCode), pairCommit(token, "111222")} {
		if strings.Contains(all, s) {
			t.Errorf("输出、日志或命令里出现了配对码或承诺: %s", s)
		}
	}
}

// [req:access-gateway#remote-enrollment-pairing]
func TestOnboardRemotePairWrongThreeTimes(t *testing.T) {
	r, f := newRig(t), newFakeTailnet(t, otherMappings)
	o := r.onboardRemote(true)
	_, _, token, _ := parseCode(o.code)
	reply := make(chan string, 1)
	go func() { _, body, _ := newRemoteDevice(r).submit(token); reply <- errorCode(body) }()
	for _, n := range []string{"1", "2", "3"} {
		o.waitFor(t, "（第 "+n+"/3 次）")
		io.WriteString(o.stdin, "11111"+n+"\n")
	}
	if code := o.wait(t); code != exitFailure || !strings.Contains(o.errOut.String(), "已作废") || strings.Contains(o.out.String(), "公钥指纹") || strings.Contains(o.out.String(), "[y/N]") {
		t.Errorf("应失败并说明已作废: %d %s\n%s", code, o.errOut, o.out)
	}
	if got := <-reply; got != "pair_failed" {
		t.Errorf("手机收到 %q", got)
	}
	if state, changes, _ := f.snapshot(); state != normalized(otherMappings) || len(changes) != 2 || !portClosed(r.remote) || len(r.run.gw.st.list()) != 0 {
		t.Errorf("应撤销映射、关口、不签发: %s %q", state, changes)
	}
}
