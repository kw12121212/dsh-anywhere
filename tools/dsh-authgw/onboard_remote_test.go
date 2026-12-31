package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

const (
	cmdStatus = "tailscale serve status --json"
	cmdMap    = "sudo -n tailscale serve --bg --tcp=13083 --proxy-protocol=2 tcp://127.0.0.1:13083"
	cmdUnmap  = "sudo -n tailscale serve --tcp=13083 off"

	otherMappings = `{"TCP":{"13080":{"HTTPS":true},"8642":{"TCPForward":"127.0.0.1:8642"}},"Web":{"home.example:13080":{"Handlers":{"/":{"Proxy":"https+insecure://127.0.0.1:13080"}}}}}`
)

// fakeTailnet 代替 sudo 与 tailscale，保存一份映射状态并记下全部命令。
type fakeTailnet struct {
	mu        sync.Mutex
	state     map[string]any
	calls     []string
	failMap   bool
	failUnmap int                  // 前几次撤销失败
	afterMap  func(map[string]any) // 新增之后额外的变化
}

func newFakeTailnet(t *testing.T, state string) *fakeTailnet {
	f := &fakeTailnet{}
	must(0, json.Unmarshal([]byte(state), &f.state))
	real, pause := runCommand, retryPause
	runCommand, retryPause = f.run, time.Millisecond
	t.Cleanup(func() { runCommand, retryPause = real, pause })
	return f
}

func (f *fakeTailnet) run(_ context.Context, name string, args ...string) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	line := strings.Join(append([]string{name}, args...), " ")
	f.calls = append(f.calls, line)
	tcp, _ := f.state["TCP"].(map[string]any)
	switch line {
	case cmdStatus:
		return json.MarshalIndent(f.state, "", "  ")
	case cmdMap:
		if f.failMap {
			return nil, errors.New("exit status 1")
		}
		if tcp == nil {
			tcp = map[string]any{}
			f.state["TCP"] = tcp
		}
		tcp["13083"] = map[string]any{"TCPForward": "127.0.0.1:13083", "ProxyProtocol": 2}
		if f.afterMap != nil {
			f.afterMap(f.state)
		}
		return nil, nil
	case cmdUnmap:
		if f.failUnmap > 0 {
			f.failUnmap--
			return nil, errors.New("exit status 1")
		}
		delete(tcp, "13083")
		if len(tcp) == 0 {
			delete(f.state, "TCP")
		}
		return nil, nil
	}
	return nil, errors.New("不允许的命令")
}

func (f *fakeTailnet) snapshot() (state string, changes, all []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, c := range f.calls {
		if c != cmdStatus {
			changes = append(changes, c)
		}
	}
	return string(must(json.Marshal(f.state))), changes, slices.Clone(f.calls)
}

func normalized(s string) string {
	var v any
	must(0, json.Unmarshal([]byte(s), &v))
	return string(must(json.Marshal(v)))
}

// onboarding 是一次正在运行的远程登记命令。
type onboarding struct {
	r      *rig
	code   string
	stdin  *io.PipeWriter
	out    *syncBuffer
	errOut *syncBuffer
	exit   chan int
}

func (o *onboarding) wait(t *testing.T) int {
	t.Helper()
	select {
	case code := <-o.exit:
		return code
	case <-time.After(15 * time.Second):
		t.Fatalf("命令没有退出\n%s\n%s", o.out, o.errOut)
		return -1
	}
}

func (o *onboarding) waitFor(t *testing.T, text string) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); !strings.Contains(o.out.String(), text); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("没有等到 %q\n%s\n%s\n设备结果: %s", text, o.out, o.errOut, o.r.deviceDiag())
		}
	}
}

// onboardRemote 运行真实命令行；opened 为真时等到注册码打印出来。
func (r *rig) onboardRemote(opened bool) *onboarding {
	r.t.Helper()
	in, stdin := io.Pipe()
	r.t.Cleanup(func() { stdin.Close() })
	o := r.startOnboard(in, true)
	o.stdin = stdin
	if opened {
		o.waitOpened(r.t)
	}
	return o
}

// onboardWith 用给定的输入运行登记命令，等到注册码打印出来。
func (r *rig) onboardWith(in io.Reader, remote bool) *onboarding {
	r.t.Helper()
	o := r.startOnboard(in, remote)
	o.waitOpened(r.t)
	return o
}

func (r *rig) startOnboard(in io.Reader, remote bool) *onboarding {
	o := &onboarding{r: r, out: &syncBuffer{}, errOut: &syncBuffer{}, exit: make(chan int, 1)}
	args := []string{"--label", "手机", "--text", "--state", r.state}
	if remote {
		args = append(args, "--remote")
	}
	go func() { o.exit <- cli{in, o.out, o.errOut}.onboard(args) }()
	return o
}

func (o *onboarding) waitOpened(t *testing.T) {
	t.Helper()
	o.waitFor(t, "等待新设备提交")
	for sc := bufio.NewScanner(strings.NewReader(o.out.String())); sc.Scan(); {
		if strings.HasPrefix(sc.Text(), "dsh1;") {
			o.code = sc.Text()
		}
	}
}

func (o *onboarding) token() string { return must(cutToken(o.code)) }

// [req:access-gateway#remote-enrollment-source] [req:access-gateway#home-only-enrollment]
func TestOnboardRemoteAddsAndRemovesMapping(t *testing.T) {
	raise := func(sig os.Signal) func(*testing.T, *rig, *onboarding) {
		return func(t *testing.T, _ *rig, _ *onboarding) {
			if err := must(os.FindProcess(os.Getpid())).Signal(sig); err != nil {
				t.Skip("这个平台不能给自己发信号")
			}
		}
	}
	// ask 让设备提交登记，等终端出现确认提示。
	ask := func(t *testing.T, r *rig, o *onboarding) (*remoteDevice, chan int) {
		d := newRemoteDevice(r)
		_, _, token, _ := parseCode(o.code)
		status := d.submitAsync(r.remote, token)
		o.waitFor(t, "第 1/3 次")
		if strings.Contains(o.out.String(), "公钥指纹") {
			t.Error("配对码通过前不应显示指纹")
		}
		io.WriteString(o.stdin, pairCode+"\n")
		o.waitFor(t, "[y/N]")
		return d, status
	}
	// pairing 让设备提交登记，停在录入配对码那一步。
	pairing := func(t *testing.T, r *rig, o *onboarding) {
		_, _, token, _ := parseCode(o.code)
		go newRemoteDevice(r).submit(token)
		o.waitFor(t, "第 1/3 次")
	}
	answer := func(line string, status int) func(*testing.T, *rig, *onboarding) {
		return func(t *testing.T, r *rig, o *onboarding) {
			d, got := ask(t, r, o)
			if out := o.out.String(); !strings.Contains(out, "来源地址："+phonePeer) || !strings.Contains(out, shortFingerprint(fingerprint(d.spki))) || !strings.Contains(out, "手机") {
				t.Errorf("终端没有显示设备名、来源与指纹:\n%s", out)
			}
			io.WriteString(o.stdin, line+"\n")
			if s := <-got; s != status {
				t.Errorf("设备得到 %d，应为 %d", s, status)
			}
		}
	}
	for _, tc := range []struct {
		name    string
		window  time.Duration
		act     func(*testing.T, *rig, *onboarding)
		exit    int
		devices int
	}{
		{"终端同意", 0, answer("y", 200), exitOK, 1},
		{"终端拒绝", 0, answer("n", 403), exitFailure, 0},
		{"没有设备提交，超时", 300 * time.Millisecond, nil, exitFailure, 0},
		{"等人作答时超时", 800 * time.Millisecond, func(t *testing.T, r *rig, o *onboarding) { ask(t, r, o) }, exitFailure, 0},
		{"等人作答时中断", 0, func(t *testing.T, r *rig, o *onboarding) { ask(t, r, o); raise(os.Interrupt)(t, r, o) }, exitFailure, 0},
		{"等配对码时超时", 800 * time.Millisecond, func(t *testing.T, r *rig, o *onboarding) { pairing(t, r, o) }, exitFailure, 0},
		{"等配对码时中断", 0, func(t *testing.T, r *rig, o *onboarding) { pairing(t, r, o); raise(os.Interrupt)(t, r, o) }, exitFailure, 0},
		{"等配对码时输入结束", 0, func(t *testing.T, r *rig, o *onboarding) { pairing(t, r, o); o.stdin.Close() }, exitFailure, 0},
		{"配对码错满次数", 0, func(t *testing.T, r *rig, o *onboarding) {
			pairing(t, r, o)
			io.WriteString(o.stdin, "111111\n222222\n333333\n")
		}, exitFailure, 0},
		{"SIGINT", 0, raise(os.Interrupt), exitFailure, 0},
		{"SIGTERM", 0, raise(syscall.SIGTERM), exitFailure, 0},
		{"终端关闭", 0, raise(syscall.SIGHUP), exitFailure, 0},
		{"网关停止", 0, func(_ *testing.T, r *rig, _ *onboarding) { r.stop() }, exitFailure, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r, f := newRig(t), newFakeTailnet(t, otherMappings)
			if tc.window > 0 {
				remoteEnrollWindow = tc.window
				defer func() { remoteEnrollWindow = 10 * time.Minute }()
			}
			o := r.onboardRemote(true)
			if _, changes, calls := f.snapshot(); !slices.Equal(changes, []string{cmdMap}) || calls[0] != cmdStatus {
				t.Errorf("打印注册码前的命令不对: %q", calls)
			}
			if tc.act != nil {
				tc.act(t, r, o)
			}
			if code := o.wait(t); code != tc.exit {
				t.Errorf("退出码 %d，应为 %d: %s", code, tc.exit, o.errOut)
			}
			state, changes, calls := f.snapshot()
			if !slices.Equal(changes, []string{cmdMap, cmdUnmap}) || calls[len(calls)-1] != cmdStatus {
				t.Errorf("会改系统的命令只能是一次新增和一次撤销，并在最后核对: %q", calls)
			}
			if state != normalized(otherMappings) || !strings.Contains(o.out.String(), "其他映射与执行前一致") {
				t.Errorf("没有回到执行前: %s\n%s", state, o.out)
			}
			if !portClosed(r.remote) {
				t.Error("命令退出后登记口仍开着")
			}
			if n := len(r.run.gw.st.list()); n != tc.devices {
				t.Errorf("登记了 %d 台设备，应为 %d", n, tc.devices)
			}
			_, _, token, _ := parseCode(o.code)
			if n := strings.Count(o.out.String(), token); n != 1 || strings.Contains(o.errOut.String()+r.log.String()+strings.Join(calls, " "), token) {
				t.Errorf("注册码应只在终端打印一次，不进日志与外部命令: %d 次", n)
			}
		})
	}
}

// 新增或撤销出问题时：不留下映射，留下了也要说清楚。
func TestOnboardRemoteMappingFailures(t *testing.T) {
	t.Run("新增失败", func(t *testing.T) {
		r, f := newRig(t), newFakeTailnet(t, otherMappings)
		f.failMap = true
		o := r.onboardRemote(false)
		if o.wait(t) != exitFailure || strings.Contains(o.out.String(), "enroll=") {
			t.Errorf("应失败且不打印注册码: %s", o.out)
		}
		if state, changes, _ := f.snapshot(); state != normalized(otherMappings) || !slices.Equal(changes, []string{cmdMap}) || !portClosed(r.remote) {
			t.Errorf("状态或命令不对: %s %q", state, changes)
		}
	})
	t.Run("新增后其他映射变了", func(t *testing.T) {
		r, f := newRig(t), newFakeTailnet(t, otherMappings)
		f.afterMap = func(m map[string]any) { m["TCP"].(map[string]any)["9999"] = map[string]any{"HTTPS": true} }
		o := r.onboardRemote(false)
		if o.wait(t) != exitFailure || strings.Contains(o.out.String(), "enroll=") || !strings.Contains(o.errOut.String(), "人工核对") {
			t.Errorf("应失败并要求人工核对: %s %s", o.out, o.errOut)
		}
		if state, _, _ := f.snapshot(); strings.Contains(state, "13083") || !strings.Contains(state, "9999") {
			t.Errorf("只应撤销自己的映射: %s", state)
		}
	})
	t.Run("撤销先失败后成功", func(t *testing.T) {
		r, f := newRig(t), newFakeTailnet(t, `{}`)
		f.failUnmap = 2
		o := r.onboardRemote(true)
		r.stop()
		o.wait(t)
		if state, changes, _ := f.snapshot(); state != "{}" || len(changes) != 4 || !strings.Contains(o.out.String(), "与执行前一致") {
			t.Errorf("应重试到撤销: %s %q %s", state, changes, o.errOut)
		}
	})
	t.Run("撤销一直失败", func(t *testing.T) {
		r, f := newRig(t), newFakeTailnet(t, otherMappings)
		f.failUnmap = 99
		o := r.onboardRemote(true)
		_, _, token, _ := parseCode(o.code)
		newRemoteDevice(r).submitAsync(r.remote, token)
		o.waitFor(t, "第 1/3 次")
		io.WriteString(o.stdin, pairCode+"\n")
		o.waitFor(t, "[y/N]")
		io.WriteString(o.stdin, "y\n")
		if o.wait(t) != exitFailure || !strings.Contains(o.errOut.String(), cmdUnmap) {
			t.Errorf("登记成功但映射残留时也要报错并给出手工命令: %s", o.errOut)
		}
	})
	t.Run("网关没有运行", func(t *testing.T) {
		r, f := newRig(t), newFakeTailnet(t, otherMappings)
		r.stop()
		if o := r.onboardRemote(false); o.wait(t) != exitFailure {
			t.Error("应失败")
		}
		if _, changes, _ := f.snapshot(); len(changes) != 0 {
			t.Errorf("不应改动映射: %q", changes)
		}
	})
	t.Run("网关是旧版", func(t *testing.T) {
		f, dir := newFakeTailnet(t, otherMappings), must(os.MkdirTemp("", "gw"))
		defer os.RemoveAll(dir)
		ln := must(net.Listen("unix", filepath.Join(dir, socketFile)))
		defer ln.Close()
		go func() {
			c, err := ln.Accept()
			if err == nil {
				json.NewEncoder(c).Encode(controlEvent{Event: "ready", Code: "dsh1;origin=https://home.example:18791;lan=192.0.2.1:18791;enroll=" + strings.Repeat("a", 32)})
				io.Copy(io.Discard, c)
				c.Close()
			}
		}()
		o := (&rig{t: t, state: dir}).onboardRemote(false)
		if o.wait(t) != exitFailure || !strings.Contains(o.errOut.String(), "不支持远程登记") || strings.Contains(o.out.String(), "enroll=") {
			t.Errorf("旧网关应被识别: %s %s", o.out, o.errOut)
		}
		if _, changes, _ := f.snapshot(); len(changes) != 0 {
			t.Errorf("不应改动映射: %q", changes)
		}
	})
}

// [req:access-gateway#remote-enrollment-source]
func TestOnboardRemoteRefusesOccupiedMapping(t *testing.T) {
	r := newRig(t)
	for name, state := range map[string]string{
		"上次残留":  `{"TCP":{"13083":{"TCPForward":"127.0.0.1:13083","ProxyProtocol":2}}}`,
		"别的去向":  `{"TCP":{"13083":{"HTTPS":true}},"Web":{"home.example:13083":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:1"}}}}}`,
		"前台会话里": `{"Foreground":{"abc":{"TCP":{"13083":{"HTTPS":true}}}}}`,
	} {
		f := newFakeTailnet(t, state)
		o := r.onboardRemote(false)
		if o.wait(t) != exitFailure || !strings.Contains(o.errOut.String(), "已有映射") || o.out.String() != "" {
			t.Errorf("%s: 应拒绝运行: %s %s", name, o.out, o.errOut)
		}
		if after, _, calls := f.snapshot(); after != normalized(state) || !slices.Equal(calls, []string{cmdStatus}) {
			t.Errorf("%s: 不应改动任何映射: %q", name, calls)
		}
	}
	if names, _ := r.enrollEvents(); len(names) != 0 || !portClosed(r.remote) {
		t.Errorf("拒绝运行时不应打开登记口: %v", names)
	}
}

// 不再需要预先知道节点：--remote 单独使用，--peer 是未知参数。
func TestOnboardRemoteNoPeerFlag(t *testing.T) {
	r, f := newRig(t), newFakeTailnet(t, otherMappings)
	for _, args := range [][]string{{"--peer", phonePeer}, {"--remote", "--peer", phonePeer}} {
		var out, errOut bytes.Buffer
		code := cli{strings.NewReader("y\n"), &out, &errOut}.onboard(append(args, "--label", "x", "--state", r.state))
		if code != exitUsage || !strings.Contains(errOut.String(), "not defined: -peer") || out.Len() != 0 {
			t.Errorf("%q: 应为用法错误: %d %s", args, code, errOut.String())
		}
	}
	// 仍然必须在终端里运行
	pr, pw := must2(os.Pipe())
	defer pr.Close()
	pw.Close()
	var errOut bytes.Buffer
	if code := runMain([]string{"onboard", "--remote", "--label", "x", "--state", r.state}, pr, io.Discard, &errOut); code != exitUsage || !strings.Contains(errOut.String(), "终端") {
		t.Errorf("标准输入不是终端时应拒绝: %d %s", code, errOut.String())
	}
	if strings.Contains(onboardUsage, "peer") {
		t.Error("帮助仍提到 --peer")
	}
	if _, _, calls := f.snapshot(); len(calls) != 0 {
		t.Errorf("用法错误时不应运行外部命令: %q", calls)
	}
}

// [req:home-route-selection#one-line-config]
func TestRemoteEnrollCodeCarriesEnrollHost(t *testing.T) {
	r := newRig(t)
	f := newFakeTailnet(t, otherMappings)
	o := r.onboardRemote(true)
	base, rest, _ := strings.Cut(o.code, ";enroll=")
	token, host, _ := strings.Cut(rest, ";enrollhost=")
	if base != "dsh1;origin=https://home.example:18791;lan=127.0.0.1:18791" || len(token) != 32 || host != "home.example:13083" {
		t.Errorf("远程合一码不对: %s", strings.Replace(o.code, token, "***", 1))
	}
	// 电脑的 enroll 命令不接受远程码，也不发起连接
	if code, _, errOut := enrollCLI("", "--code", o.code, "--ca", r.caFile, "--out", t.TempDir()); code != exitFailure || !strings.Contains(errOut, "手机") {
		t.Errorf("enroll 应说明不支持远程码: %d %s", code, errOut)
	}
	r.stop()
	o.wait(t)
	// 本机登记的合一码不变，也不碰 tailnet
	r.restart()
	_, _, before := f.snapshot()
	code := make(chan string, 1)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	go controlCall(ctx, r.state, controlRequest{Op: "enroll", Label: "x"}, func(e controlEvent) string { code <- e.Code; return "" })
	if c := <-code; strings.Contains(c, "enrollhost") {
		t.Error("本机登记的合一码不应带 enrollhost")
	}
	if _, _, after := f.snapshot(); len(after) != len(before) {
		t.Error("本机登记不应运行外部命令")
	}
}
