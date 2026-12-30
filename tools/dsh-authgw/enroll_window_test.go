package main

import (
	"io"
	"strings"
	"testing"
	"time"
)

// 在任何测试运行之前取下源码里的默认值：别的测试改短窗口后会写回固定时长，之后再读就验不出默认值被改。
var defaultEnrollWindow, defaultRemoteEnrollWindow = enrollWindow, remoteEnrollWindow

// [req:access-gateway#home-only-enrollment]
func TestEnrollWindowDefaults(t *testing.T) {
	if defaultEnrollWindow != 5*time.Minute || defaultRemoteEnrollWindow != 10*time.Minute {
		t.Errorf("默认窗口应为局域网 5 分钟、远程 10 分钟: %v %v", defaultEnrollWindow, defaultRemoteEnrollWindow)
	}
	if !strings.Contains(onboardUsage, "局域网登记最长 5 分钟，远程登记最长 10 分钟") {
		t.Error("帮助没有分别写明两种登记的最长时间")
	}
}

// 两种登记各用各的窗口：把对方的窗口改得很短，过了那个时间仍能照常完成；提示的时长也各写各的。
//
// [req:access-gateway#home-only-enrollment]
func TestEnrollWindowsAreIndependent(t *testing.T) {
	const short = 50 * time.Millisecond
	for _, tc := range []struct {
		name   string
		remote bool
		ready  string
	}{
		{"远程不受局域网窗口限制", true, "远程一次性登记已打开（10 分钟内有效"},
		{"局域网不受远程窗口限制", false, "新设备登记已打开（5 分钟内有效"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newRig(t)
			newFakeTailnet(t, otherMappings)
			addr := r.enroll
			if tc.remote {
				addr = r.remote
				enrollWindow = short
				defer func() { enrollWindow = 5 * time.Minute }()
			} else {
				remoteEnrollWindow = short
				defer func() { remoteEnrollWindow = 10 * time.Minute }()
			}
			in, stdin := io.Pipe()
			t.Cleanup(func() { stdin.Close() })
			o := r.onboardWith(in, tc.remote)
			if !strings.Contains(o.out.String(), tc.ready) {
				t.Errorf("终端应提示 %q:\n%s", tc.ready, strings.ReplaceAll(o.out.String(), o.token(), "***"))
			}
			select {
			case code := <-o.exit:
				t.Fatalf("登记被另一种登记的窗口提前关闭: 退出码 %d %s", code, o.errOut)
			case <-time.After(6 * short):
			}
			got := newRemoteDevice(r).submitAsync(addr, o.token())
			if tc.remote {
				o.waitFor(t, "第 1/3 次")
				io.WriteString(stdin, pairCode+"\n")
			}
			o.waitFor(t, "[y/N]")
			io.WriteString(stdin, "y\n")
			if s, code := <-got, o.wait(t); s != 200 || code != exitOK {
				t.Errorf("应照常完成登记: 设备 %d，退出码 %d %s", s, code, o.errOut)
			}
		})
	}
}
