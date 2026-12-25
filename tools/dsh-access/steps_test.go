package main

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

const approve = "--owner-approved-dsh-web-restart"

func runArgs(step, op string) []string {
	if step == "70-dsh-web-wrap" {
		return []string{op, approve}
	}
	return []string{op}
}

func (l *lab) upTo(last string) {
	l.t.Helper()
	for _, s := range stepNames {
		l.ok(s, runArgs(s, "run")...)
		if s == last {
			return
		}
	}
}

// [req:access-operations#steps-print-by-default]
func TestStepsPrintByDefault(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	before := l.snapshot()
	home := tree(l.home)
	for _, s := range stepNames {
		out := l.ok(s)
		if !strings.Contains(out, "+ ") || !strings.Contains(out, "rollback") {
			t.Errorf("%s 没有列出命令与回退：%s", s, out)
		}
		for _, u := range regexp.MustCompile(`记下原状态：(\S+)`).FindAllStringSubmatch(out, -1) { // 回退里的启停命令也要逐条看得到
			_, undo, _ := strings.Cut(out, "回退（rollback）")
			for _, op := range []string{"disable --now ", "enable ", "restart "} {
				if !strings.Contains(undo, "+ systemctl --user "+op+u[1]) {
					t.Errorf("%s 的回退没有列出 %s%s：%s", s, op, u[1], undo)
				}
			}
		}
		if code, _ := l.run(s, "go"); code != 2 {
			t.Errorf("%s 不认识的参数应退出 2，得到 %d", s, code)
		}
		if code, _ := l.run(s, "run", "extra"); code != 2 {
			t.Errorf("%s 多余参数应退出 2，得到 %d", s, code)
		}
		sha := strings.Repeat("a", 64)
		for _, args := range [][]string{{"upgrade"}, {"upgrade", "abc"}, {"upgrade", sha + "a"}, {"upgrade", sha, sha}, {"upgrade-rollback", sha}, {"run", sha}, {"rollback", sha}} {
			if code, _ := l.run(s, args...); code != 2 {
				t.Errorf("%s %q 应退出 2，得到 %d", s, args, code)
			}
		}
		if s == "20-gateway" { // 只有这一步能升级，用法和命令都要列出来
			if usage := l.ok(s, "-h"); !strings.Contains(usage, "upgrade 新程序的SHA-256") || !strings.Contains(usage, "upgrade-rollback") {
				t.Errorf("用法没有列出升级：%s", usage)
			}
			_, up, _ := strings.Cut(out, "升级（upgrade")
			if !strings.Contains(up, "+ mv ") || !strings.Contains(up, "撤销升级（upgrade-rollback）") {
				t.Errorf("没有列出升级的命令：%s", out)
			}
			continue
		}
		for _, args := range [][]string{{"upgrade", sha}, {"upgrade-rollback"}} {
			if code, _ := l.run(s, args...); code != 2 {
				t.Errorf("%s 没有升级操作，%q 应退出 2，得到 %d", s, args, code)
			}
		}
	}
	if c := l.calls(); len(c) != 1 || c[0] != "" {
		t.Errorf("打印模式调用了系统命令：%v", c)
	}
	if l.snapshot() != before || len(tree(l.home)) != len(home) {
		t.Error("打印模式改了文件")
	}
}

// [req:access-operations#steps-reversible] [req:access-operations#tailnet-isolation] [req:access-operations#renewal-timer]
func TestStepsRestore(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	snaps := []string{}
	for _, s := range stepNames {
		snaps = append(snaps, l.snapshot())
		l.ok(s, runArgs(s, "run")...)
		l.ok(s, runArgs(s, "run")...) // 重复执行不得覆盖原始保存
	}
	w := l.world(nil)
	if !w.Units["dsh-access-renew.timer"].Active || !w.Units["dsh-access-renew.timer"].Enabled {
		t.Error("续期定时器没有启用")
	}
	if w.Units["frpc.service"].Active || l.remote(nil).Units["frps.service"].Active {
		t.Error("frp 没有停")
	}
	if m := w.Serve["TCP"].(map[string]any)["13080"].(map[string]any); m["TCPForward"] != "127.0.0.1:13081" || m["ProxyProtocol"] != 2.0 {
		t.Errorf("前门映射 %v", m)
	}
	if !strings.Contains(read(filepath.Join(l.home, ".local/bin/diagserve")), "new") {
		t.Error("发现服务没有更新")
	}
	for i := len(stepNames) - 1; i >= 0; i-- {
		s := stepNames[i]
		l.ok(s, runArgs(s, "rollback")...)
		if s == "80-front-door" { // 中转按规定保持停止，之后比较时忽略它
			if l.world(nil).Units["dsh-relay-agent.service"].Active {
				t.Error("回退前门后中转应保持停止")
			}
			l.world(func(w *world) { w.Units["dsh-relay-agent.service"] = unitState{true, true} })
		}
		if got := l.snapshot(); got != snaps[i] {
			t.Errorf("%s 回退后不一致\n原来 %s\n现在 %s", s, snaps[i], got)
		}
		l.ok(s, runArgs(s, "rollback")...) // 重复回退不报错
	}
	if !l.remote(nil).Units["frps.service"].Active || !l.world(nil).Units["frpc.service"].Active {
		t.Error("frp 没有恢复")
	}
}

// [req:access-operations#steps-guarded]
func TestStepsStopOnFailure(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.upTo("20-gateway")
	l.reset()
	l.world(func(w *world) { w.Fail = "systemctl --user restart diagserve" })
	code, out := l.run("30-discovery", "run")
	if code == 0 || !strings.Contains(out, "30-discovery.sh rollback") {
		t.Errorf("退出 %d：%s", code, out)
	}
	for _, c := range l.mutations() {
		if strings.Contains(c, "tailscale serve --") {
			t.Errorf("失败后仍执行了 %s", c)
		}
	}
	l.world(func(w *world) { w.Fail = "" })
	l.ok("30-discovery", "rollback")
	// 前提不满足时不提示回退，也不留下保存
	l2 := newLab(t)
	if code, out := l2.run("30-discovery", "run"); code == 0 || len(l2.mutations()) > 0 || !strings.Contains(out, "没有做任何改动") {
		t.Errorf("退出 %d %v：%s", code, l2.mutations(), out)
	}
}

// [req:access-operations#steps-guarded] [req:access-operations#steps-reversible]
func TestStepsTimeWindow(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	for _, h := range []string{"04", "05", "07"} {
		l.world(func(w *world) { w.Hour = h })
		if code, _ := l.run("10-cert-timer", "run"); code == 0 || len(l.mutations()) > 0 {
			t.Errorf("%s 点应拒绝", h)
		}
	}
	for _, h := range []string{"03", "08"} {
		l.world(func(w *world) { w.Hour = h })
		l.ok("10-cert-timer", "run")
	}
	l.world(func(w *world) { w.Hour = "05" })
	l.ok("10-cert-timer", "rollback")
}

// [req:access-operations#steps-guarded]
func TestWrapNeedsApproval(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.upTo("60-tailnet-test")
	l.reset()
	restarts := func() (n int) {
		for _, c := range l.mutations() {
			if strings.Contains(c, "restart dsh-web") {
				n++
			}
		}
		return
	}
	if code, out := l.run("70-dsh-web-wrap", "run"); code == 0 || len(l.mutations()) > 0 || !strings.Contains(out, approve) {
		t.Errorf("未批准应拒绝：%d %s", code, out)
	}
	l.ok("70-dsh-web-wrap", "run", approve)
	if restarts() != 1 {
		t.Errorf("应只重启一次，得到 %d", restarts())
	}
	wrap := read(filepath.Join(l.home, ".config/systemd/user/dsh-web.service.d/wrap.conf"))
	if !strings.Contains(wrap, "-- /opt/dsh web --port 13080\n") {
		t.Errorf("没有保留原命令：%s", wrap)
	}
	l.reset()
	if code, _ := l.run("70-dsh-web-wrap", "rollback"); code == 0 || len(l.mutations()) > 0 {
		t.Error("回退也要批准")
	}
	l.ok("70-dsh-web-wrap", "rollback", approve)
	if restarts() != 1 {
		t.Error("回退应重启一次")
	}
	// 包装后日志仍有 token：核对必须失败，且不把 token 打出来
	l3 := newLab(t)
	l3.upTo("20-gateway")
	l3.world(func(w *world) { w.Fail = "restart dsh-web"; w.Journal = "dsh web: https://x/?token=leaky\n" })
	if code, out := l3.run("70-dsh-web-wrap", "run", approve); code == 0 || strings.Contains(out, "leaky") {
		t.Errorf("%d %s", code, out)
	}
}

// [req:access-operations#steps-guarded]
func TestWrapRefusesInsideDshWeb(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.upTo("20-gateway")
	l.reset()
	l.world(func(w *world) {
		w.Cgroup = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/dsh-web.service"
	})
	code, out := l.run("70-dsh-web-wrap", "run", approve)
	if code == 0 || len(l.mutations()) > 0 || !strings.Contains(out, "systemd-run --user") {
		t.Errorf("%d %s", code, out)
	}
}

// [req:access-operations#tailnet-isolation]
func TestDiscoveryNeedsIsolation(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.upTo("20-gateway")
	l.reset()
	for _, answer := range []string{"REACHABLE 18791", "", "UNKNOWN"} {
		l.world(func(w *world) { w.Isolation = answer })
		if code, out := l.run("30-discovery", "run"); code == 0 || len(l.mutations()) > 0 || !strings.Contains(out, "Tailscale 策略") {
			t.Errorf("%q: %d %s", answer, code, out)
		}
	}
	l.world(func(w *world) { w.Isolation = "BLOCKED" })
	l.ok("30-discovery", "run")
	// 回退时隔离已失效：不得把管理接口重新放到 tailnet
	l.world(func(w *world) { w.Isolation = "REACHABLE 18791" })
	l.ok("30-discovery", "rollback")
	if m, ok := l.world(nil).Serve["TCP"].(map[string]any)["18791"]; ok {
		t.Errorf("隔离失效时不应恢复旧映射：%v", m)
	}
}

// [req:access-operations#never-expose-dsh-web]
func TestFrontDoorRollbackOrder(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.upTo("80-front-door")
	l.reset()
	l.ok("80-front-door", "rollback")
	m := l.mutations()
	first := func(s string) int { return slices.IndexFunc(m, func(c string) bool { return strings.Contains(c, s) }) }
	stop, socket, serve := first("disable --now dsh-relay-agent"), first("start dsh-lan.socket"), first("tailscale serve --bg --https=13080")
	if stop != 0 || socket < stop || serve < stop || socket < 0 || serve < 0 {
		t.Errorf("顺序不对：%v", m)
	}
	// 中转停不下来时，旧入口一个都不能恢复
	l2 := newLab(t)
	l2.upTo("80-front-door")
	l2.reset()
	l2.world(func(w *world) { w.Fail = "disable --now dsh-relay-agent" })
	if code, _ := l2.run("80-front-door", "rollback"); code == 0 {
		t.Error("应失败")
	}
	if w := l2.world(nil); w.Units["dsh-lan.socket"].Active || w.Serve["TCP"].(map[string]any)["13080"].(map[string]any)["HTTPS"] == true {
		t.Error("中转未停就恢复了旧入口")
	}
}

// [req:access-operations#steps-guarded]
func TestFrontDoorPrerequisites(t *testing.T) {
	t.Parallel()
	for name, breakIt := range map[string]func(*lab){
		"网关没运行": func(l *lab) { l.world(func(w *world) { w.Units["dsh-authgw.service"] = unitState{} }) },
		"没有登记过的设备": func(l *lab) {
			check(os.WriteFile(filepath.Join(l.home, ".config/dsh-authgw/export/devices.json"), []byte(`{"devices":[]}`), 0o600))
		},
		"映射不是预期的": func(l *lab) { l.world(func(w *world) { w.serveHTTPS("13080", "http://127.0.0.1:9999") }) },
	} {
		l := newLab(t)
		l.upTo("70-dsh-web-wrap")
		breakIt(l)
		l.reset()
		if code, out := l.run("80-front-door", "run"); code == 0 || len(l.mutations()) > 0 || !strings.Contains(out, "没有做任何改动") {
			t.Errorf("%s: %d %v %s", name, code, l.mutations(), out)
		}
	}
	// SSH 门要求 sshd 已加固
	l := newLab(t)
	l.upTo("50-relay-agent")
	l.reset()
	for _, c := range []string{"permitrootlogin without-password\nallowusers me\nlogingracetime 20\n", "permitrootlogin no\nlogingracetime 20\n",
		"permitrootlogin no\nallowusers me\nlogingracetime 120\n", "permitrootlogin no\nallowusers me\nlogingracetime 0\n"} {
		l.world(func(w *world) { w.SSHD = c })
		if code, _ := l.run("90-ssh", "run"); code == 0 || len(l.mutations()) > 0 {
			t.Errorf("sshd 未加固应拒绝：%q", c)
		}
	}
}

// [req:access-operations#steps-reversible]
func TestRollbackOrderHint(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.upTo("80-front-door")
	l.reset()
	code, out := l.run("20-gateway", "rollback")
	if code == 0 || len(l.mutations()) > 0 || !strings.Contains(out, "80-front-door") {
		t.Errorf("%d %v %s", code, l.mutations(), out)
	}
}

// 核对项一直不成立时，步骤必须以失败结束，并给出回退命令。
// [req:access-operations#steps-guarded]
func TestExpectStops(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.ok("10-cert-timer", "run")
	check(os.Remove(filepath.Join(filepath.Dir(l.home), "bin", "ss"))) // 看不到监听状态
	check(os.WriteFile(filepath.Join(filepath.Dir(l.home), "bin", "ss"), []byte("#!/bin/sh\nexit 0\n"), 0o755))
	code, out := l.run("20-gateway", "run")
	if code == 0 || !strings.Contains(out, "核对未通过") || !strings.Contains(out, "20-gateway.sh rollback") {
		t.Errorf("%d %s", code, out)
	}
}

// 包装没有生效、日志里仍有 token 时，不能算完成，也不能把 token 打出来。
// [req:access-operations#steps-guarded]
func TestJournalClean(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.upTo("20-gateway")
	jc := filepath.Join(filepath.Dir(l.home), "bin", "journalctl")
	check(os.Remove(jc))
	check(os.WriteFile(jc, []byte("#!/bin/sh\necho 'dsh web: https://x/?token=***'\necho 'again https://x/?token=leaky'\n"), 0o755))
	code, out := l.run("70-dsh-web-wrap", "run", approve)
	if code == 0 || !strings.Contains(out, "日志里没有 token") || strings.Contains(out, "leaky") {
		t.Errorf("%d %s", code, out)
	}
}

// 测试绝不能碰到本机真正的系统命令。
func TestFakeWorldIsClosed(t *testing.T) {
	l := newLab(t)
	path := strings.Split(strings.TrimPrefix(l.env[1], "PATH="), ":")
	for _, d := range path {
		if !strings.HasPrefix(d, filepath.Dir(l.home)) {
			t.Fatalf("PATH 含有本机目录 %s", d)
		}
	}
	for _, n := range []string{"sudo", "tailscale", "systemctl", "ssh", "scp", "journalctl", "loginctl"} {
		if to := must(os.Readlink(filepath.Join(path[0], n))); to != filepath.Join(toolDir, "fake") {
			t.Errorf("%s 指向 %s", n, to)
		}
	}
}

// [req:access-operations#steps-print-by-default]
func TestApprovalRejectsExtraArgs(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.upTo("70-dsh-web-wrap")
	l.reset()
	before := l.snapshot()
	for _, args := range [][]string{{"run", approve, "typo"}, {"rollback", approve, "typo"}, {"run", approve, approve}, {"run", "typo", approve}, {"run", approve, ""}} {
		if code, out := l.run("70-dsh-web-wrap", args...); code != 2 || !strings.Contains(out, "用法") {
			t.Errorf("%q 应退出 2，得到 %d：%s", args, code, out)
		}
	}
	if len(l.mutations()) > 0 || l.snapshot() != before {
		t.Errorf("参数不对时改动了东西：%v", l.mutations())
	}
}

var unitStates = []unitState{{false, false}, {true, false}, {false, true}, {true, true}}

// 回退要回到原来的启用与运行状态，而不是一律启用。
// [req:access-operations#steps-reversible]
func TestRollbackKeepsUnitStates(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name, after, step string
		set               func(*lab, unitState)
	}{
		{"relay", "30-discovery", "40-relay-server", func(l *lab, st unitState) {
			check(os.WriteFile(filepath.Join(l.w, "remote/home/.config/systemd/user/dsh-relay-server.service"), []byte("[Service]\nExecStart=old\n"), 0o644))
			l.remote(func(w *world) { w.Units["dsh-relay-server.service"] = st })
		}},
		{"front", "70-dsh-web-wrap", "80-front-door", func(l *lab, st unitState) {
			l.world(func(w *world) { w.Units["dsh-lan.socket"] = st })
		}},
		{"frp-same", "90-ssh", "95-frp-down", func(l *lab, st unitState) {
			l.world(func(w *world) { w.Units["frpc.service"] = st })
			l.remote(func(w *world) { w.Units["frps.service"] = st })
		}},
		{"frp-mixed", "90-ssh", "95-frp-down", func(l *lab, st unitState) { // 两边状态不同，不能互相套用
			l.world(func(w *world) { w.Units["frpc.service"] = st })
			l.remote(func(w *world) { w.Units["frps.service"] = unitState{!st.Enabled, !st.Active} })
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			l := newLab(t)
			l.upTo(c.after)
			for _, st := range unitStates {
				c.set(l, st)
				before := l.snapshot()
				l.ok(c.step, "run")
				l.ok(c.step, "run")
				l.ok(c.step, "rollback")
				if c.step == "80-front-door" { // 中转按规定保持停止
					l.world(func(w *world) { w.Units["dsh-relay-agent.service"] = unitState{true, true} })
				}
				if got := l.snapshot(); got != before {
					t.Errorf("%+v 回退后不一致\n原来 %s\n现在 %s", st, before, got)
				}
			}
		})
	}
}

// 第一次执行前映射就已经是新的，回退也不能改成旧的。
// [req:access-operations#steps-reversible]
func TestRollbackKeepsMappings(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.upTo("20-gateway")
	toGateway := map[string]any{"TCPForward": "127.0.0.1:13081", "ProxyProtocol": 2}
	for _, c := range []struct {
		step string
		set  func(*world)
	}{
		{"30-discovery", func(w *world) { w.serveHTTPS("18791", "http://127.0.0.1:18793") }},
		{"60-tailnet-test", func(w *world) { w.Serve["TCP"].(map[string]any)["13084"] = toGateway }},
		{"80-front-door", func(w *world) { w.serveOff("13080"); w.Serve["TCP"].(map[string]any)["13080"] = toGateway }},
	} {
		l.world(c.set)
		before := l.snapshot()
		l.ok(c.step, "run")
		l.ok(c.step, "rollback")
		if got := l.snapshot(); got != before {
			t.Errorf("%s 回退后不一致\n原来 %s\n现在 %s", c.step, before, got)
		}
	}
}

// 只要后面还有步骤靠它工作，就不能先退它；退掉网关程序会让套了包装的 dsh-web 起不来。
// [req:access-operations#steps-reversible]
func TestRollbackNeedsDependentsFirst(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	saved := func(step string) string { return filepath.Join(l.home, ".local/state/dsh-access", step, "saved") }
	for _, c := range [][2]string{{"20-gateway", "70-dsh-web-wrap"}, {"30-discovery", "50-relay-agent"}, {"40-relay-server", "50-relay-agent"}, {"70-dsh-web-wrap", "80-front-door"}} {
		for _, s := range c {
			check(os.MkdirAll(saved(s), 0o700))
		}
		code, out := l.run(c[0], runArgs(c[0], "rollback")...)
		if code != 1 || !strings.Contains(out, "请先回退 "+c[1]) || len(l.mutations()) > 0 {
			t.Errorf("%v: %d %v %s", c, code, l.mutations(), out)
		}
		check(os.RemoveAll(filepath.Join(l.home, ".local/state/dsh-access")))
	}
}

// 回退会重启 dsh-web，所以它原来必须就在运行。
// [req:access-operations#steps-guarded]
func TestWrapNeedsRunningDshWeb(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.upTo("20-gateway")
	l.reset()
	l.world(func(w *world) { w.Units["dsh-web.service"] = unitState{true, false} })
	if code, out := l.run("70-dsh-web-wrap", "run", approve); code != 1 || len(l.mutations()) > 0 || !strings.Contains(out, "没有做任何改动") {
		t.Errorf("%d %v %s", code, l.mutations(), out)
	}
}

// 公网主机上 frps 停了、7000 也没有人监听，才算完成。
// [req:access-operations#steps-guarded]
func TestFrpDownChecksRelayHost(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.upTo("90-ssh")
	l.remote(func(w *world) { w.Listen = "0.0.0.0:7000" })
	if code, out := l.run("95-frp-down", "run"); code != 1 || !strings.Contains(out, "核对未通过") || !strings.Contains(out, "7000") {
		t.Errorf("%d %s", code, out)
	}
	l.remote(func(w *world) { w.Listen = "" })
	l.ok("95-frp-down", "run")
}
