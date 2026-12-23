package main

import (
	"os"
	"path/filepath"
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
	l := newLab(t)
	before := l.snapshot()
	home := tree(l.home)
	for _, s := range stepNames {
		out := l.ok(s)
		if !strings.Contains(out, "+ ") || !strings.Contains(out, "rollback") {
			t.Errorf("%s 没有列出命令与回退：%s", s, out)
		}
		if code, _ := l.run(s, "go"); code != 2 {
			t.Errorf("%s 不认识的参数应退出 2，得到 %d", s, code)
		}
		if code, _ := l.run(s, "run", "extra"); code != 2 {
			t.Errorf("%s 多余参数应退出 2，得到 %d", s, code)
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
	if w.Units["frpc.service"].Active || w.Remote["frps"].Active {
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
	if w := l.world(nil); !w.Remote["frps"].Active || !w.Units["frpc.service"].Active {
		t.Error("frp 没有恢复")
	}
}

// [req:access-operations#steps-guarded]
func TestStepsStopOnFailure(t *testing.T) {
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
	l.world(func(w *world) { w.SSHD = "permitrootlogin without-password\nlogingracetime 120\n" })
	if code, _ := l.run("90-ssh", "run"); code == 0 || len(l.mutations()) > 0 {
		t.Error("sshd 未加固应拒绝")
	}
}

// [req:access-operations#steps-reversible]
func TestRollbackOrderHint(t *testing.T) {
	l := newLab(t)
	l.upTo("80-front-door")
	l.reset()
	code, out := l.run("20-gateway", "rollback")
	if code == 0 || len(l.mutations()) > 0 || !strings.Contains(out, "80-front-door") {
		t.Errorf("%d %v %s", code, l.mutations(), out)
	}
}
