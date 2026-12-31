package main

import (
	"bytes"
	"context"
	"io"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func cutToken(code string) (string, error) {
	_, _, token, err := parseCode(code)
	return token, err
}

// submitAsync 在后台提交登记（带正确的配对码承诺），返回设备得到的状态码；没有响应时为 0。
// 远程登记得到同意后接着回执并签收；这两步成不成由命令的结果与设备名单判断。
// 设备侧得到的 status、正文与 err 记在 rig 上（recordDeviceResult），失败输出用 deviceDiag 追加。
func (d *remoteDevice) submitAsync(addr, token string) chan int {
	got := make(chan int, 1)
	var prefix []byte
	var body any = d.signed(token)
	if addr == d.r.remote {
		prefix, body = proxyHeaderBytes(phoneSource), d.request(token)
	}
	go func() {
		s, text, err := d.sendTo(addr, prefix, "POST", "/enroll", body)
		d.r.recordDeviceResult(s, text, err)
		if addr == d.r.remote && s == 200 {
			d.ack(token, deviceIDOf(text))
			d.receipt(token, deviceIDOf(text))
		}
		got <- s
	}()
	return got
}

// confirmsOnlyFreshInput：指纹显示时没有任何排队的输入被当成确认，之后新输入的 y 才签发。
func (o *onboarding) confirmsOnlyFreshInput(t *testing.T, r *rig, got chan int, yes func()) {
	t.Helper()
	o.waitFor(t, "[y/N]")
	select {
	case s := <-got:
		t.Fatalf("指纹刚显示就有了结果 %d，登记了 %d 台设备：提前的输入被当成确认\n%s\n设备结果: %s", s, len(r.run.gw.st.list()), o.out, r.deviceDiag())
	case <-time.After(300 * time.Millisecond):
	}
	if n := len(r.run.gw.st.list()); n != 0 {
		t.Fatalf("没有人确认就登记了 %d 台设备\n设备结果: %s", n, r.deviceDiag())
	}
	yes()
	if s, code := <-got, o.wait(t); s != 200 || code != exitOK || len(r.run.gw.st.list()) != 1 {
		t.Errorf("新输入的 y 应完成登记: %d 退出码 %d %s\n设备结果: %s", s, code, o.errOut, r.deviceDiag())
	}
}

// 一次粘贴「配对码、换行、y」，多出来的部分已经读进程序的缓冲。
func TestOnboardConfirmIgnoresBufferedInput(t *testing.T) {
	r := newRig(t)
	newFakeTailnet(t, otherMappings)
	o := r.onboardRemote(true)
	got := newRemoteDevice(r).submitAsync(r.remote, o.token())
	o.waitFor(t, "第 1/3 次")
	io.WriteString(o.stdin, pairCode+"\ny\ny\n")
	o.confirmsOnlyFreshInput(t, r, got, func() { io.WriteString(o.stdin, "y\n") })
}

// issueHook 让测试停在「y 已接受、正在签发」：设好之后，下一次签发取时间时先执行它。
func issueHook(t *testing.T) *atomic.Pointer[func()] {
	var hook atomic.Pointer[func()]
	real := nowFunc
	nowFunc = func() time.Time {
		if f := hook.Swap(nil); f != nil {
			(*f)()
		}
		return real()
	}
	t.Cleanup(func() { nowFunc = real })
	return &hook
}

// 开始签发之后窗口到期或命令中断：命令、审计与设备名单都以实际结果为准。
// 本机登记照常完成；远程登记窗口到期也照常完成，命令中断则因为手机还没有确认而作废。
func TestEnrollResultFollowsIssuance(t *testing.T) {
	const window = 400 * time.Millisecond
	for _, tc := range []struct {
		name   string
		expire bool
		during func(cancelCommand context.CancelFunc)
	}{
		{"窗口到期", true, func(context.CancelFunc) { time.Sleep(2 * window) }},
		{"命令中断", false, func(cancel context.CancelFunc) { cancel(); time.Sleep(window) }},
	} {
		for _, remote := range []bool{false, true} {
			t.Run(tc.name+map[bool]string{false: "/本机", true: "/远程"}[remote], func(t *testing.T) {
				hook := issueHook(t)
				r := newRig(t)
				if tc.expire && remote {
					remoteEnrollWindow = window
					defer func() { remoteEnrollWindow = 10 * time.Minute }()
				} else if tc.expire {
					enrollWindow = window
					defer func() { enrollWindow = 5 * time.Minute }()
				}
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				yes := func(controlEvent) string {
					during := func() { tc.during(cancel) }
					hook.Store(&during)
					return "y"
				}
				d := newRemoteDevice(r)
				var got chan int
				var result chan error
				var token string
				if remote {
					_, token, result = r.remoteWindow(ctx, yes)
					got = d.submitAsync(r.remote, token)
				} else {
					token, result = r.window(ctx, false, yes)
					got = d.submitAsync(r.enroll, token)
				}
				devices, events, outcome := 1, "enroll_confirm enroll_enrolled enroll_closed", "enrolled"
				if remote {
					events = "enroll_confirm enroll_pending enroll_ack enroll_activated enroll_receipt enroll_closed"
				}
				if remote && !tc.expire {
					devices, events, outcome = 0, "enroll_confirm enroll_pending enroll_rolled_back enroll_closed", "not_confirmed"
				}
				if err := <-result; (err == nil) != (devices == 1) {
					t.Errorf("命令的结果与实际不符: %v", err)
				}
				if s := <-got; s != 200 {
					t.Errorf("设备得到 %d", s)
				}
				if n := len(r.run.gw.st.list()); n != devices {
					t.Errorf("登记了 %d 台设备，应为 %d", n, devices)
				}
				r.stop() // 等日志写完
				names, all := r.enrollEvents()
				// 作废之后迟到的回执只会再留下一条拒绝
				seen := strings.Replace(strings.Join(names, " "), "enroll_rolled_back enroll_ack", "enroll_rolled_back", 1)
				if !strings.HasSuffix(seen, events) || strings.Contains(seen, "timeout") || all[len(all)-1]["result"] != outcome {
					t.Errorf("审计与实际不符: %s %v", seen, all[len(all)-1])
				}
			})
		}
	}
}

// 签发之前窗口已经关闭：迟到的 y 不签发，命令报失败。
func TestEnrollLateYesDoesNotIssue(t *testing.T) {
	for _, cause := range []string{"窗口到期", "命令中断"} {
		t.Run(cause, func(t *testing.T) {
			r := newRig(t)
			en := &enroller{addr: r.enroll, remoteAddr: r.remote, configLine: "dsh1;origin=https://home.example:18791;lan=127.0.0.1:18791", g: r.run.gw,
				cert: certLoader(r.serverCert())}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			if cause == "窗口到期" {
				enrollWindow = 300 * time.Millisecond
				defer func() { enrollWindow = 5 * time.Minute }()
			}
			answered := make(chan struct{})
			var got chan int
			_, err := en.run(ctx, enrollOptions{label: "x",
				ready: func(code string) error {
					got = newRemoteDevice(r).submitAsync(r.enroll, must(cutToken(code)))
					return nil
				},
				confirm: func(ctx context.Context, _, _ string) bool {
					defer close(answered)
					if cause == "命令中断" {
						cancel()
					}
					<-ctx.Done()
					return true
				}})
			if err == nil {
				t.Error("窗口已关闭，应报失败")
			}
			<-answered
			if s := <-got; s == 200 {
				t.Error("设备不应得到证书")
			}
			if names, _ := r.enrollEvents(); len(r.run.gw.st.list()) != 0 || strings.Contains(strings.Join(names, " "), "enrolled") {
				t.Errorf("迟到的确认签发了设备: %v", names)
			}
		})
	}
}

// 按下 y 之后马上 Ctrl+C：手机还没有确认，命令等到作废的结果再退出，照常撤销映射。
func TestOnboardInterruptedWhileIssuing(t *testing.T) {
	hook := issueHook(t)
	r, f := newRig(t), newFakeTailnet(t, otherMappings)
	o := r.onboardRemote(true)
	got := newRemoteDevice(r).submitAsync(r.remote, o.token())
	o.waitFor(t, "第 1/3 次")
	io.WriteString(o.stdin, pairCode+"\n")
	o.waitFor(t, "[y/N]")
	interrupt := func() {
		if must(os.FindProcess(os.Getpid())).Signal(os.Interrupt) != nil {
			t.Error("不能给自己发信号")
		}
		time.Sleep(300 * time.Millisecond)
	}
	hook.Store(&interrupt)
	io.WriteString(o.stdin, "y\n")
	code := o.wait(t)
	if s, n := <-got, len(r.run.gw.st.list()); s != 200 || n != 0 || code != exitFailure || strings.Contains(o.out.String(), "登记完成，设备 ID") || !strings.Contains(o.errOut.String(), errEnrollNotConfirmed.Error()) {
		t.Errorf("设备 %d，名单 %d 台，退出码 %d，三者应一致: %s", s, n, code, o.errOut)
	}
	if state, _, _ := f.snapshot(); state != normalized(otherMappings) {
		t.Errorf("映射没有撤销: %s", state)
	}
}

// 远程登记不能顺带给 SSH 权限；本机登记不变。
func TestRemoteEnrollRefusesSSH(t *testing.T) {
	r, f := newRig(t), newFakeTailnet(t, otherMappings)
	var out, errOut bytes.Buffer
	if code := (cli{strings.NewReader("y\n"), &out, &errOut}).onboard([]string{"--remote", "--ssh", "--label", "x", "--state", r.state}); code != exitUsage || !strings.Contains(errOut.String(), "--ssh") || out.Len() != 0 {
		t.Errorf("应为用法错误: %d %s", code, errOut.String())
	}
	if _, _, calls := f.snapshot(); len(calls) != 0 {
		t.Errorf("用法错误时不应运行外部命令: %q", calls)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	err := controlCall(ctx, r.state, controlRequest{Op: "enroll", Label: "x", Remote: true, SSH: true}, func(e controlEvent) string {
		if e.Event == "ready" {
			t.Error("控制口打开了登记窗口")
			cancel()
		}
		return ""
	})
	if err == nil || !strings.Contains(err.Error(), "SSH") {
		t.Errorf("控制口应拒绝: %v", err)
	}
	if names, _ := r.enrollEvents(); len(names) != 0 {
		t.Errorf("被拒绝的请求不应打开窗口: %v", names)
	}
	token, result := r.window(t.Context(), true, func(controlEvent) string { return "y" })
	if s := <-newRemoteDevice(r).submitAsync(r.enroll, token); s != 200 {
		t.Errorf("本机登记: %d", s)
	}
	if err := <-result; err != nil || !r.run.gw.st.list()[0].SSH {
		t.Errorf("本机 --ssh 应照常可用: %v", err)
	}
}
