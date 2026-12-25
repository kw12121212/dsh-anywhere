package main

import (
	"crypto/sha256"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const gateway = "20-gateway"

func (l *lab) gwBin() string { return filepath.Join(l.home, ".local/bin/dsh-authgw") }
func (l *lab) gwUnit() string {
	return filepath.Join(l.home, ".config/systemd/user/dsh-authgw.service")
}
func (l *lab) gwState() string {
	return filepath.Join(l.home, ".config/dsh-authgw/state.json")
}
func (l *lab) stepDir(step string) string {
	return filepath.Join(l.home, ".local/state/dsh-access", step)
}
func (l *lab) saved(step string) string { return filepath.Join(l.stepDir(step), "saved") }
func (l *lab) remoteRoot() string       { return filepath.Join(l.w, "remote/root") }

// marks 列出目录里每一项的类型、权限和内容，符号链接只看目标。
func marks(dir string) string {
	var b strings.Builder
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		body := ""
		switch {
		case d.Type()&fs.ModeSymlink != 0:
			body = must(os.Readlink(p))
		case !d.IsDir():
			body = fmt.Sprintf("%x", sha256.Sum256(must(os.ReadFile(p))))
		}
		fmt.Fprintf(&b, "%s %s %s\n", must(filepath.Rel(dir, p)), must(d.Info()).Mode(), body)
		return nil
	})
	if err != nil && !os.IsNotExist(err) {
		panic(err)
	}
	return b.String()
}

// everything 是拒绝之后必须一点不变的全部内容，包括保存、网关状态和公网主机。
func (l *lab) everything() string {
	return read(filepath.Join(l.w, "world.json")) + read(filepath.Join(l.w, "remote/world.json")) +
		marks(l.home) + marks(l.remoteRoot()) + marks(filepath.Join(l.w, "remote/home"))
}

// refuses 要求命令失败、说清原因，并且什么都没有改。
func (l *lab) refuses(why, step string, args []string, want string) {
	l.t.Helper()
	before := l.everything()
	l.reset()
	code, out := l.run(step, args...)
	if code == 0 || !strings.Contains(out, want) {
		l.t.Errorf("%s：%s %q 应拒绝并提到「%s」，退出 %d：%s", why, step, args, want, code, out)
	}
	for _, c := range l.mutations() {
		if !strings.HasPrefix(c, "ssh ") { // 公网主机要先连上去才能校验，它有没有改动看下面的比较
			l.t.Errorf("%s：拒绝前执行了 %s", why, c)
		}
	}
	if got := l.everything(); got != before {
		l.t.Errorf("%s：拒绝后有改动\n原来 %s\n现在 %s", why, before, got)
	}
}

// damaged 在 dir 被 change 弄坏时跑 try，再把 dir 原样放回去。
func damaged(dir string, change, try func()) {
	keep := dir + ".keep"
	check(exec.Command("cp", "-a", dir, keep).Run())
	change()
	check(os.Rename(keep, filepath.Join(filepath.Dir(filepath.Dir(dir)), "keep"))) // 挪开，别混进被检查的目录
	try()
	check(os.RemoveAll(dir))
	check(os.Rename(filepath.Join(filepath.Dir(filepath.Dir(dir)), "keep"), dir))
}

// release 换掉待安装的网关程序和单元，返回新程序的 SHA-256。
func (l *lab) release(v string) string {
	p := filepath.Join(filepath.Dir(l.home), "dist/dsh-authgw")
	body := append(must(os.ReadFile(filepath.Join(toolDir, "fake"))), "\n#bin-"+v...)
	check(os.Remove(p))
	check(os.WriteFile(p, body, 0o755))
	u := filepath.Join(l.out, "units/dsh-authgw.service")
	base, _, _ := strings.Cut(read(u), "#unit-")
	check(os.WriteFile(u, []byte(base+"#unit-"+v+"\n"), 0o600))
	return fmt.Sprintf("%x", sha256.Sum256(body))
}

func (l *lab) isVersion(v string) {
	l.t.Helper()
	bin, unit := readIf(l.gwBin()), readIf(l.gwUnit())
	if !strings.HasSuffix(bin, "#bin-"+v) || !strings.HasSuffix(unit, "#unit-"+v+"\n") {
		l.t.Errorf("程序或单元不是 %s（长度 %d、%d）", v, len(bin), len(unit))
	}
	if st := l.world(nil).Units["dsh-authgw.service"]; !st.Active {
		l.t.Errorf("网关没有运行：%+v", st)
	}
}

// eachLineLost 给清单的每一行加一个「这行丢了」的用例。
func (l *lab) eachLineLost(manifest string, cases map[string]func()) {
	l.t.Helper()
	b, err := os.ReadFile(manifest)
	if err != nil {
		l.t.Errorf("保存里没有清单：%v", err)
		return
	}
	lines := strings.SplitAfter(string(b), "\n")
	for i, line := range lines[:len(lines)-1] {
		cases["清单缺一行 "+strings.TrimSpace(line)] = func() {
			check(os.WriteFile(manifest, []byte(strings.Join(lines[:i], "")+strings.Join(lines[i+1:], "")), 0o600))
		}
	}
}

func readIf(p string) string {
	b, _ := os.ReadFile(p)
	return string(b)
}

// legacy 把保存变成旧版脚本留下的样子：没有清单，原来没有的文件也不留记录。
func (l *lab) legacy(step string) {
	check(os.RemoveAll(filepath.Join(l.saved(step), "manifest")))
}

// 一个 systemctl 之类的命令失败时，网关往往已经停了。
func (l *lab) stopGateway() {
	l.world(func(w *world) { w.Units["dsh-authgw.service"] = unitState{Enabled: true} })
}

// [req:access-operations#rollback-requires-verifiable-save]
func TestStepRollbackRequiresVerifiableSave(t *testing.T) {
	t.Parallel()
	const refusal = "保存不完整"
	rollback := []string{"rollback"}

	t.Run("gateway", func(t *testing.T) {
		t.Parallel()
		l := newLab(t)
		l.release("v0")
		l.ok(gateway, "run")
		check(os.RemoveAll(l.saved(gateway))) // v0 当作本来就有的网关
		l.release("v1")
		check(os.Remove(l.gwBin())) // 换成别的程序也算本来就有的
		check(os.WriteFile(l.gwBin(), []byte("old program"), 0o750))
		before := l.snapshot()
		l.ok(gateway, "run")
		dir := l.saved(gateway)
		in := func(n string) string { return filepath.Join(dir, n) }
		remove := func(names ...string) func() {
			return func() {
				for _, n := range names {
					check(os.RemoveAll(in(n)))
				}
			}
		}
		cases := map[string]func(){
			"旧格式":        remove("manifest"),
			"旧格式且只有单元状态": remove("manifest", "file-0", "file-1"),
			"清单是空的":      func() { check(os.WriteFile(in("manifest"), nil, 0o600)) },
			"清单版本不认识": func() {
				check(os.WriteFile(in("manifest"), []byte(strings.Replace(readIf(in("manifest")), "/1", "/2", 1)), 0o600))
			},
			"丢了程序备份":  remove("file-0"),
			"丢了单元备份":  remove("file-1"),
			"两份备份都丢了": remove("file-0", "file-1"),
			"丢了启用状态":  remove("enabled-dsh-authgw.service"),
			"丢了运行状态":  remove("active-dsh-authgw.service"),
			"备份内容变了":  func() { check(os.WriteFile(in("file-0"), []byte("other"), 0o750)) },
			"状态内容变了":  func() { check(os.WriteFile(in("active-dsh-authgw.service"), []byte("inactive\n"), 0o600)) },
			"备份权限变了":  func() { check(os.Chmod(in("file-0"), 0o755)) },
			"备份变成链接": func() {
				check(os.Rename(in("file-0"), in("moved")))
				check(os.Symlink("moved", in("file-0")))
			},
			"备份变成目录": func() {
				check(os.Remove(in("file-0")))
				check(os.Mkdir(in("file-0"), 0o750))
			},
		}
		l.eachLineLost(in("manifest"), cases)
		for name, change := range cases {
			damaged(dir, change, func() { l.refuses(name, gateway, rollback, refusal) })
		}
		l.ok(gateway, "rollback")
		if got := l.snapshot(); got != before {
			t.Errorf("完整的保存应能恢复\n原来 %s\n现在 %s", before, got)
		}
		if m := must(os.Stat(l.gwBin())).Mode().Perm(); m != 0o750 {
			t.Errorf("原程序的权限没有恢复：%o", m)
		}
	})

	t.Run("symlink", func(t *testing.T) {
		t.Parallel()
		l := newLab(t)
		real := filepath.Join(l.home, "real-authgw")
		check(os.WriteFile(real, []byte("old program"), 0o755))
		check(os.Symlink(real, l.gwBin()))
		check(os.Symlink("/nowhere/old.service", l.gwUnit())) // 指向不存在的文件也要记得
		l.release("v1")
		l.ok(gateway, "run")
		link := filepath.Join(l.saved(gateway), "file-1")
		damaged(l.saved(gateway), func() {
			check(os.Remove(link))
			check(os.Symlink("/nowhere/else", link))
		}, func() { l.refuses("链接目标变了", gateway, rollback, refusal) })
		l.ok(gateway, "rollback")
		if to, err := os.Readlink(l.gwBin()); err != nil || to != real || read(real) != "old program" {
			t.Errorf("没有恢复成原来的链接：%q %v", to, err)
		}
		if to, err := os.Readlink(l.gwUnit()); err != nil || to != "/nowhere/old.service" {
			t.Errorf("没有恢复悬空的链接：%q %v", to, err)
		}
	})

	t.Run("absent", func(t *testing.T) {
		t.Parallel()
		l := newLab(t)
		before := l.snapshot()
		l.ok(gateway, "run")
		if m := readIf(filepath.Join(l.saved(gateway), "manifest")); strings.Count(m, " absent\n") != 2 {
			t.Errorf("原来没有的文件要留记录：%s", m)
		}
		l.ok(gateway, "rollback")
		if got := l.snapshot(); got != before {
			t.Errorf("原来 %s\n现在 %s", before, got)
		}
	})

	// 每一步都要拒绝旧格式，放回清单后又能正常回退。
	t.Run("every step", func(t *testing.T) {
		t.Parallel()
		l := newLab(t)
		l.upTo(stepNames[len(stepNames)-1])
		for i := len(stepNames) - 1; i >= 0; i-- {
			s := stepNames[i]
			args := runArgs(s, "rollback")
			damaged(l.saved(s), func() { l.legacy(s) }, func() { l.refuses("旧格式", s, args, refusal) })
			if s == "60-tailnet-test" {
				damaged(l.saved(s), func() { check(os.Remove(filepath.Join(l.saved(s), "mapping-13084"))) },
					func() { l.refuses("丢了映射", s, args, refusal) })
			}
			l.ok(s, args...)
		}
	})
}

// [req:access-operations#gateway-upgrade-rollback]
func TestGatewayUpgradeRollback(t *testing.T) {
	t.Parallel()
	deployed := func(t *testing.T) *lab {
		t.Parallel()
		l := newLab(t)
		l.release("v1")
		l.ok(gateway, "run")
		l.reset()
		return l
	}
	undo := []string{"upgrade-rollback"}
	upgrades := func(l *lab) string { return filepath.Join(l.stepDir(gateway), "upgrades") }
	names := func(l *lab) (n []string) {
		es, _ := os.ReadDir(upgrades(l))
		for _, e := range es {
			n = append(n, e.Name())
		}
		return
	}

	t.Run("two upgrades undone one by one", func(t *testing.T) {
		l := deployed(t)
		saved, v1 := marks(l.saved(gateway)), l.snapshot()
		l.ok(gateway, "upgrade", l.release("v2"))
		l.isVersion("v2")
		v2 := l.snapshot()
		l.ok(gateway, "upgrade", strings.ToUpper(l.release("v3")))
		l.isVersion("v3")
		if n := names(l); len(n) != 2 {
			t.Errorf("每次升级要各留一份快照：%v", n)
		}
		// 升级之后登记、吊销的结果必须留下
		state := `{"schema":1,"devices":[{"id":"new","schema":9},{"id":"revoked"}]}`
		check(os.WriteFile(l.gwState(), []byte(state), 0o600))
		l.refuses("还有升级没撤销", gateway, []string{"rollback"}, "upgrade-rollback")
		l.ok(gateway, undo...)
		if got := l.snapshot(); got != v2 {
			t.Errorf("应回到 v2\n原来 %s\n现在 %s", v2, got)
		}
		l.ok(gateway, undo...)
		if got := l.snapshot(); got != v1 {
			t.Errorf("应回到 v1\n原来 %s\n现在 %s", v1, got)
		}
		if read(l.gwState()) != state {
			t.Error("撤销升级改了 state.json")
		}
		if marks(l.saved(gateway)) != saved || len(names(l)) != 0 {
			t.Errorf("保存变了，或快照没有清掉：%v", names(l))
		}
		before := l.everything()
		l.ok(gateway, undo...) // 没有升级可撤销
		if l.everything() != before {
			t.Error("没有快照时不应改动")
		}
		l.ok(gateway, "rollback")
		if _, err := os.Stat(l.gwBin()); err == nil {
			t.Error("升级都撤销后，整步回退应回到第一次执行前")
		}
	})

	t.Run("bad input", func(t *testing.T) {
		l := deployed(t)
		sha := l.release("v2")
		l.refuses("哈希不符", gateway, []string{"upgrade", strings.Repeat("0", 64)}, "SHA-256")
		l.world(func(w *world) { w.Fail = "dsh-authgw -h" })
		l.refuses("新程序跑不起来", gateway, []string{"upgrade", sha}, "能运行")
		l.world(func(w *world) { w.Fail = "" })
		for _, s := range []string{"", "not json", "[]", `{}`, `{"schema":true}`, `{"schema":"1"}`, `{"schema":1.0}`, `{"nested":{"schema":1}}`} {
			check(os.WriteFile(l.gwState(), []byte(s), 0o600))
			l.refuses("读不出 schema："+s, gateway, []string{"upgrade", sha}, "schema")
		}
		check(os.Remove(l.gwState()))
		l.refuses("没有 state.json", gateway, []string{"upgrade", sha}, "schema")
		check(os.WriteFile(l.gwState(), []byte(`{"schema":1}`), 0o600))
		py := filepath.Join(filepath.Dir(l.home), "bin/python3")
		check(os.Rename(py, py+".off"))
		l.refuses("没有 python3", gateway, []string{"upgrade", sha}, "schema")
		check(os.Rename(py+".off", py))
		l.stopGateway()
		l.refuses("网关没有运行", gateway, []string{"upgrade", sha}, "正在运行")

		l2 := newLab(t)
		l2.refuses("没有部署过", gateway, []string{"upgrade", l2.release("v2")}, "已部署")
	})

	t.Run("legacy saved", func(t *testing.T) {
		l := deployed(t)
		l.legacy(gateway) // 与现网一样，只剩 active 和 enabled
		saved := marks(l.saved(gateway))
		l.ok(gateway, "upgrade", l.release("v2"))
		l.isVersion("v2")
		l.ok(gateway, undo...)
		l.isVersion("v1")
		if marks(l.saved(gateway)) != saved {
			t.Error("升级或撤销动了旧的保存")
		}
		l.refuses("旧格式仍不能整步回退", gateway, []string{"rollback"}, "保存不完整")
	})

	t.Run("snapshot must match", func(t *testing.T) {
		l := deployed(t)
		l.ok(gateway, "upgrade", l.release("v2"))
		check(os.WriteFile(l.gwState(), []byte(`{"schema":2}`), 0o600))
		l.refuses("schema 变了", gateway, undo, "schema")
		if t.Failed() {
			return // 快照已经被用掉了
		}
		check(os.WriteFile(l.gwState(), []byte(`{"schema":1}`), 0o600))
		dir := filepath.Join(upgrades(l), names(l)[0])
		for _, n := range []string{"manifest", "file-0", "file-1", "schema", "enabled-dsh-authgw.service", "active-dsh-authgw.service"} {
			damaged(dir, func() { check(os.Remove(filepath.Join(dir, n))) }, func() { l.refuses("快照缺 "+n, gateway, undo, "快照不完整") })
			damaged(dir, func() { check(os.WriteFile(filepath.Join(dir, n), []byte("x"), 0o600)) }, func() { l.refuses("快照坏了 "+n, gateway, undo, "快照不完整") })
		}
		l.ok(gateway, undo...)
		l.isVersion("v1")
	})

	t.Run("run", func(t *testing.T) {
		l := deployed(t)
		l.ok(gateway, "run") // 内容相同照常通过
		bin, unit := read(l.gwBin()), read(l.gwUnit())
		check(os.WriteFile(l.gwUnit(), []byte("changed"), 0o644))
		l.refuses("只有单元不同", gateway, []string{"run"}, "upgrade")
		check(os.Remove(l.gwUnit())) // 第一次执行停在一半：单元还没装上
		l.ok(gateway, "run")
		l.isVersion("v1")
		check(os.Remove(l.gwBin()))
		l.ok(gateway, "run")
		if read(l.gwBin()) != bin || read(l.gwUnit()) != unit {
			t.Error("没有补齐")
		}
		l.release("v2")
		l.refuses("换了版本", gateway, []string{"run"}, "upgrade")
	})

	t.Run("restart fails", func(t *testing.T) {
		l := deployed(t)
		v1, sha := l.snapshot(), l.release("v2")
		l.world(func(w *world) { w.Fail = "systemctl --user restart dsh-authgw.service" })
		code, out := l.run(gateway, "upgrade", sha)
		if code == 0 || !strings.Contains(out, gateway+".sh upgrade-rollback") || strings.Contains(out, gateway+".sh rollback") {
			t.Errorf("失败提示要指向撤销升级，退出 %d：%s", code, out)
		}
		l.stopGateway()
		if code, out := l.run(gateway, undo...); code == 0 || !strings.Contains(out, gateway+".sh upgrade-rollback") || len(names(l)) != 1 {
			t.Errorf("撤销没做完时要保留快照并提示重跑，退出 %d %v：%s", code, names(l), out)
		}
		l.world(func(w *world) { w.Fail = "" })
		l.ok(gateway, undo...)
		if got := l.snapshot(); got != v1 {
			t.Errorf("原来 %s\n现在 %s", v1, got)
		}
	})

	t.Run("interrupted between files", func(t *testing.T) {
		l := deployed(t)
		v1, sha := l.snapshot(), l.release("v2")
		mv := filepath.Join(filepath.Dir(l.home), "bin/mv")
		check(os.Rename(mv, mv+".real"))
		check(os.WriteFile(mv, []byte("#!/bin/sh\ncase \"$*\" in *systemd/user/dsh-authgw.service) exit 1 ;; esac\nexec "+mv+".real \"$@\"\n"), 0o755))
		if code, out := l.run(gateway, "upgrade", sha); code == 0 {
			t.Fatalf("没有造出中断：%s", out)
		}
		if !strings.HasSuffix(read(l.gwBin()), "#bin-v2") || !strings.HasSuffix(read(l.gwUnit()), "#unit-v1\n") {
			t.Fatal("没有停在两个文件之间，用例无效")
		}
		check(os.Rename(mv+".real", mv))
		l.stopGateway()
		l.ok(gateway, undo...)
		l.isVersion("v1")
		if got := l.snapshot(); got != v1 {
			t.Errorf("原来 %s\n现在 %s", v1, got)
		}
	})

	t.Run("incomplete snapshot", func(t *testing.T) {
		l := deployed(t)
		half := filepath.Join(upgrades(l), ".partial-0001")
		check(os.MkdirAll(half, 0o700))
		check(os.WriteFile(filepath.Join(half, "file-0"), []byte("half"), 0o600))
		before := l.everything()
		l.ok(gateway, undo...)
		if l.everything() != before {
			t.Error("只有没写完的快照时不应改动")
		}
		l.ok(gateway, "upgrade", l.release("v2"))
		if n := names(l); len(n) != 1 || strings.HasPrefix(n[0], ".") {
			t.Errorf("没写完的快照没有清掉：%v", n)
		}
		l.ok(gateway, undo...)
		l.isVersion("v1")
		// 写快照失败：什么都没换，也不算有快照
		sha := l.release("v3")
		cp := filepath.Join(filepath.Dir(l.home), "bin/cp")
		check(os.Rename(cp, cp+".real"))
		check(os.WriteFile(cp, []byte("#!/bin/sh\nexit 1\n"), 0o755))
		v1 := l.snapshot()
		if code, out := l.run(gateway, "upgrade", sha); code == 0 || l.snapshot() != v1 {
			t.Errorf("写不了快照应停在改动前，退出 %d：%s", code, out)
		}
		check(os.Rename(cp+".real", cp))
		l.ok(gateway, undo...)
		l.isVersion("v1")
	})

	t.Run("time window", func(t *testing.T) {
		l := deployed(t)
		l.ok(gateway, "upgrade", l.release("v2"))
		sha := l.release("v3")
		l.world(func(w *world) { w.Hour = "05" })
		l.refuses("凌晨", gateway, []string{"upgrade", sha}, "04:00")
		l.ok(gateway, undo...)
		l.isVersion("v1")
	})
}

// [req:access-operations#rollback-requires-verifiable-save]
func TestRelayRollbackRequiresManifest(t *testing.T) {
	t.Parallel()
	const relay = "40-relay-server"
	rollback := []string{"rollback"}

	t.Run("relay", func(t *testing.T) {
		t.Parallel()
		l := newLab(t)
		l.upTo("30-discovery")
		root := l.remoteRoot()
		bin, conf := filepath.Join(root, "usr/local/bin/dsh-relay"), filepath.Join(root, "etc/dsh-relay")
		check(os.WriteFile(bin, []byte("old relay"), 0o755))
		check(os.WriteFile(filepath.Join(l.w, "remote/home/.config/systemd/user/dsh-relay-server.service"), []byte("[Service]\nExecStart=old\n"), 0o644))
		l.remote(func(w *world) { w.Units["dsh-relay-server.service"] = unitState{true, true} })
		check(os.MkdirAll(filepath.Join(conf, "sub dir/empty"), 0o700))
		for n, m := range map[string]os.FileMode{"server.pem": 0o640, ".hidden": 0o600, "sub dir/old.pem": 0o644} {
			check(os.WriteFile(filepath.Join(conf, n), []byte("old "+n), m))
		}
		check(os.Symlink("server.pem", filepath.Join(conf, "link")))
		before := l.snapshot() + marks(conf)
		l.ok(relay, "run")
		if marks(conf) == before {
			t.Fatal("没有改动，用例无效")
		}
		dir := filepath.Join(root, "root/dsh-access-before/relay")
		in := func(n string) string { return filepath.Join(dir, n) }
		cases := map[string]func(){
			"整个备份都没了": func() { check(os.RemoveAll(dir)) },
			"目录里多了一项": func() { check(os.WriteFile(in("conf/extra"), nil, 0o600)) },
			"目录权限变了":  func() { check(os.Chmod(in("conf/sub dir"), 0o755)) },
			"私钥内容变了":  func() { check(os.WriteFile(in("conf/server.pem"), []byte("x"), 0o640)) },
			"链接目标变了": func() {
				check(os.Remove(in("conf/link")))
				check(os.Symlink("else", in("conf/link")))
			},
		}
		for _, n := range []string{"manifest", "bin", "unit", "conf", "enabled", "active", "conf/.hidden", "conf/sub dir/old.pem", "conf/sub dir/empty", "conf/link"} {
			cases["缺 "+n] = func() { check(os.RemoveAll(in(n))) }
		}
		l.eachLineLost(in("manifest"), cases)
		for name, change := range cases {
			damaged(dir, change, func() { l.refuses(name, relay, rollback, "公网主机") })
		}
		l.ok(relay, "rollback")
		if got := l.snapshot() + marks(conf); got != before {
			t.Errorf("原来 %s\n现在 %s", before, got)
		}
	})

	t.Run("nothing installed", func(t *testing.T) { // 上传就失败，公网主机上什么都没有，可以正常回退
		t.Parallel()
		l := newLab(t)
		l.upTo("30-discovery")
		before := l.snapshot()
		l.world(func(w *world) { w.Fail = "scp " })
		if code, _ := l.run(relay, "run"); code == 0 {
			t.Fatal("没有造出失败")
		}
		l.world(func(w *world) { w.Fail = "" })
		l.ok(relay, "rollback")
		if got := l.snapshot(); got != before {
			t.Errorf("原来 %s\n现在 %s", before, got)
		}
	})

	t.Run("frp", func(t *testing.T) {
		t.Parallel()
		const frp = "95-frp-down"
		l := newLab(t)
		l.upTo("90-ssh")
		before := l.snapshot()
		l.ok(frp, "run")
		dir := filepath.Join(l.remoteRoot(), "root/dsh-access-before/frp")
		for _, n := range []string{"", "manifest", "enabled", "active", "frps.yml"} {
			damaged(dir, func() { check(os.RemoveAll(filepath.Join(dir, n))) }, func() { l.refuses("frp 缺 "+n, frp, rollback, "公网主机") })
		}
		l.ok(frp, "rollback")
		if got := l.snapshot(); got != before {
			t.Errorf("原来 %s\n现在 %s", before, got)
		}
		// 公网主机还没动过就失败：frps 仍在运行，家里的 frpc 要能恢复
		l.world(func(w *world) { w.Fail = "frp-stop" })
		if code, _ := l.run(frp, "run"); code == 0 {
			t.Fatal("没有造出失败")
		}
		l.world(func(w *world) { w.Fail = "" })
		l.ok(frp, "rollback")
		if got := l.snapshot(); got != before {
			t.Errorf("原来 %s\n现在 %s", before, got)
		}
	})
}
