package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

var stepNames = []string{"10-cert-timer", "20-gateway", "30-discovery", "40-relay-server", "50-relay-agent", "60-tailnet-test", "70-dsh-web-wrap", "80-front-door", "90-ssh", "95-frp-down"}

// [req:access-operations#render-from-one-config]
func TestRenderAll(t *testing.T) {
	out := rendered(t)
	if m := must(os.Stat(out)).Mode().Perm(); m != 0o700 {
		t.Errorf("目录权限 %o", m)
	}
	files := tree(out)
	for _, n := range stepNames {
		if _, ok := files["steps/"+n+".sh"]; !ok {
			t.Errorf("缺少步骤 %s", n)
		}
	}
	placeholder := regexp.MustCompile(`<[^<>\n]*\p{Han}[^<>\n]*>|\{\{|\}\}|<no value>|@[A-Za-z_]+@`)
	for f, body := range files {
		if m := placeholder.FindString(body); m != "" {
			t.Errorf("%s 有占位符 %s", f, m)
		}
		if strings.Contains(body, "PRIVATE KEY") || regexp.MustCompile(`token=[A-Za-z0-9]`).MatchString(body) {
			t.Errorf("%s 含敏感内容", f)
		}
	}
	gw := files["units/dsh-authgw.service"]
	for _, want := range []string{"--lan " + tLAN + ":13080", "--host " + tHost + ":13080", "lan=" + tLAN + ":18791;relay=" + tRelay + ":18791", "/.config/dsh-access/certs/gateway.pem"} {
		if !strings.Contains(gw, want) {
			t.Errorf("网关单元缺 %s", want)
		}
	}
	if code, _ := cli("render", "--config", siteConfig(t.TempDir(), nil), "--out", out); code != 1 {
		t.Error("输出目录非空时应拒绝，避免新旧文件混在一起")
	}
}

// [req:access-operations#render-from-one-config]
func TestRenderRejectsUnsafe(t *testing.T) {
	for name, c := range map[string]struct {
		key string
		v   any
	}{
		"引号": {"host", `a"b.example`}, "换行": {"host", "a.example\nExecStart=x"}, "命令替换": {"host", "$(id).example"}, "缺主机名": {"host", ""},
		"公网当局域网": {"lan_ip", "8.8.8.8"}, "不在网段内": {"lan_ip", "192.168.78.1"}, "网段过大": {"lan_cidr", "0.0.0.0/0"}, "私有地址当公网": {"relay_ip", "192.168.77.9"},
		"IPv6": {"relay_ip", "2001:db8::1"}, "ssh 选项注入": {"relay_ssh", "-oProxyCommand=x"}, "不是 Tailscale 地址": {"home_tailnet_ip", "10.0.0.1"},
		"相对路径": {"bin_src", "dist"}, "路径含空格": {"bin_src", "/a b"}, "未知字段": {"typo", "x"},
	} {
		d := t.TempDir()
		out := filepath.Join(d, "out")
		code, msg := cli("render", "--config", siteConfig(d, func(m map[string]any) { m[c.key] = c.v }), "--out", out)
		if code != 1 || !strings.Contains(msg, c.key) {
			t.Errorf("%s: 退出 %d %s", name, code, msg)
		}
		if _, err := os.Stat(out); err == nil {
			t.Errorf("%s: 留下了输出", name)
		}
	}
}

// [req:access-operations#render-from-one-config]
func TestRenderRejectsTrailing(t *testing.T) {
	for _, tail := range []string{"{}", `{"host":"other.example"}`, "x", "]"} {
		d := t.TempDir()
		cfg, out := siteConfig(d, nil), filepath.Join(d, "out")
		check(os.WriteFile(cfg, []byte(read(cfg)+"\n"+tail), 0o600))
		if code, _ := cli("render", "--config", cfg, "--out", out); code != 1 {
			t.Errorf("配置后面多出 %q 应拒绝，得到 %d", tail, code)
		}
		if _, err := os.Stat(out); err == nil {
			t.Errorf("%q: 留下了输出", tail)
		}
	}
	d := t.TempDir()
	cfg := siteConfig(d, nil)
	check(os.WriteFile(cfg, []byte(read(cfg)+"\n \n"), 0o600))
	mustCLI(t, "render", "--config", cfg, "--out", filepath.Join(d, "out"))
}

// 内嵌的单元模板必须与各组件 deploy/ 里的一致。
func TestUnitTemplatesMatchComponents(t *testing.T) {
	for _, f := range []string{"dsh-relay/deploy/dsh-relay-server.service", "dsh-relay/deploy/dsh-relay-agent.service", "dsh-relay/deploy/dsh-relay-agent-ssh.conf",
		"dsh-authgw/deploy/dsh-authgw.service", "dsh-authgw/deploy/dsh-web-wrap.conf", "diagserve/deploy/diagserve-public.conf"} {
		src, err := os.ReadFile(filepath.Join("..", f))
		if err != nil {
			t.Error(err)
			continue
		}
		if got, err := os.ReadFile(filepath.Join("units", filepath.Base(f))); err != nil || string(got) != string(src) {
			t.Errorf("units/%s 与 %s 不一致", filepath.Base(f), f)
		}
	}
}

// [req:access-operations#hardened-units]
func TestUnitsHardened(t *testing.T) {
	files := tree(rendered(t))
	server := files["units/dsh-relay-server.service"]
	for _, l := range []string{"User=dsh-relay", "ProtectSystem=strict", "ProtectHome=yes", "CapabilityBoundingSet=", "AmbientCapabilities=", "MemoryMax=512M", "TasksMax=256", "NoNewPrivileges=yes"} {
		if !strings.Contains(server, "\n"+l+"\n") {
			t.Errorf("公网中转单元缺 %s", l)
		}
	}
	for _, f := range []string{"dsh-authgw.service", "dsh-relay-agent.service", "diagserve-public.conf", "dsh-access-renew.service"} {
		if !strings.Contains(files["units/"+f], "\nNoNewPrivileges=yes\n") {
			t.Errorf("%s 缺 NoNewPrivileges", f)
		}
	}
	for f, body := range files {
		if strings.HasPrefix(f, "units/") && strings.Contains(body, "User=root") {
			t.Errorf("%s 以 root 运行", f)
		}
	}
}

// [req:access-operations#two-firewalls]
func TestFirewallScripts(t *testing.T) {
	ps := tree(rendered(t))["firewall.ps1"]
	if !strings.HasPrefix(ps, "\ufeff") {
		t.Error("Windows PowerShell 5.1 需要 BOM 才能正确读中文")
	}
	ports := regexp.MustCompile(`\$Ports = @\(([^)]*)\)`).FindStringSubmatch(ps)
	if ports == nil || ports[1] != "13080, 18791, 13082" {
		t.Errorf("端口 %v", ports)
	}
	for _, want := range []string{"New-NetFirewallRule", "New-NetFirewallHyperVRule", "'192.168.77.0/24'"} {
		if !strings.Contains(ps, want) {
			t.Errorf("缺 %s", want)
		}
	}
	for _, bad := range []string{"DefaultInboundAction", "Set-NetFirewall", "-RemoteAddress Any"} {
		if strings.Contains(ps, bad) {
			t.Errorf("不应出现 %s", bad)
		}
	}
}

// [req:access-operations#two-firewalls]
func TestFirewallPowerShell(t *testing.T) {
	if _, err := exec.LookPath("pwsh"); err != nil {
		t.Skip("没有 pwsh")
	}
	f := filepath.Join(rendered(t), "firewall.ps1")
	run := func(args string) string {
		stub := `$global:n=@(); function New-NetFirewallRule { $global:n += "host+" }; function New-NetFirewallHyperVRule { $global:n += "hv+" };
function Remove-NetFirewallRule { param($Name) $global:n += "host-$Name" }; function Remove-NetFirewallHyperVRule { param($Name) $global:n += "hv-$Name" };
function Get-NetFirewallRule { param($Name,$ErrorAction) if ($env:HAVE) { 1 } }; function Get-NetFirewallHyperVRule { param($Name,$ErrorAction) if ($env:HAVE) { 1 } };
. '` + f + `' ` + args + ` | Out-Null; "CALLS=" + ($global:n -join ",")`
		c := exec.Command("pwsh", "-NoProfile", "-Command", stub)
		c.Env = append(os.Environ(), "DSH_ACCESS_SKIP_ADMIN_CHECK=1")
		if strings.Contains(args, "remove") {
			c.Env = append(c.Env, "HAVE=1")
		}
		b, err := c.CombinedOutput()
		if err != nil {
			t.Fatalf("%v\n%s", err, b)
		}
		_, calls, _ := strings.Cut(string(b), "CALLS=")
		return strings.TrimSpace(calls)
	}
	if got := run("add"); got != "" {
		t.Errorf("默认应只打印，却调用了 %s", got)
	}
	if got := run("add -Run"); got != "host+,hv+,host+,hv+,host+,hv+" {
		t.Errorf("add 调用 %s", got)
	}
	got := run("remove -Run")
	if strings.Count(got, "dsh-access-") != 6 || strings.Count(got, ",") != 5 {
		t.Errorf("remove 只应删自己的六条规则：%s", got)
	}
}

// [req:access-operations#never-expose-dsh-web]
func TestNeverPointsRelayAtDshWeb(t *testing.T) {
	files := tree(rendered(t))
	allowed := map[string]bool{"steps/80-front-door.sh": true} // 只有恢复 Tailscale 旧入口时出现
	for f, body := range files {
		if strings.Contains(body, "127.0.0.1:13080") && !allowed[f] {
			t.Errorf("%s 指向了 dsh-web", f)
		}
	}
	for _, l := range strings.Split(files["steps/80-front-door.sh"], "\n") {
		if strings.Contains(l, "127.0.0.1:13080") && !strings.Contains(l, "OLD=") {
			t.Errorf("80-front-door 意外指向 dsh-web：%s", l)
		}
	}
}

func TestRenderedLint(t *testing.T) {
	for _, tool := range []string{"shellcheck", "systemd-analyze"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skip("没有 " + tool)
		}
	}
	out := rendered(t)
	n := 0
	for f := range tree(out) {
		if strings.HasSuffix(f, ".sh") {
			n++
			if b, err := exec.Command("shellcheck", "-S", "warning", filepath.Join(out, f)).CombinedOutput(); err != nil {
				t.Errorf("%s:\n%s", f, b)
			}
		}
	}
	if n < 12 {
		t.Errorf("只检查了 %d 个脚本", n)
	}
	// systemd-analyze 会核对程序是否存在，所以换成一个肯定存在的程序。
	d := t.TempDir()
	exe := regexp.MustCompile(`(?m)^ExecStart=\S+`)
	put := func(name, body string) string {
		p := filepath.Join(d, name)
		check(os.MkdirAll(filepath.Dir(p), 0o700))
		check(os.WriteFile(p, []byte(exe.ReplaceAllString(body, "ExecStart=/bin/true")), 0o600))
		return p
	}
	units := []string{put("dsh-relay-server.service", read(out+"/units/dsh-relay-server.service")), put("dsh-authgw.service", read(out+"/units/dsh-authgw.service")),
		put("dsh-relay-agent.service", read(out+"/units/dsh-relay-agent.service")), put("dsh-access-renew.service", read(out+"/units/dsh-access-renew.service")),
		put("dsh-access-renew.timer", read(out+"/units/dsh-access-renew.timer")),
		put("diagserve.service", "[Service]\nExecStart=/bin/true\n"+read(out+"/units/diagserve-public.conf"))}
	b, err := exec.Command("systemd-analyze", append([]string{"verify", "--man=no"}, units...)...).CombinedOutput()
	if err != nil || strings.Contains(string(b), d) {
		t.Errorf("systemd-analyze: %v\n%s", err, b)
	}
}

// [req:access-operations#tailnet-isolation]
func TestTailscalePolicy(t *testing.T) {
	md := tree(rendered(t))["tailscale-policy.md"]
	for _, want := range []string{`"src": "tag:public-relay"`, `"deny": [`, tTail + ":13080", tTail + ":18791", tTail + ":2222", "autogroup:member"} {
		if !strings.Contains(md, want) {
			t.Errorf("缺 %s", want)
		}
	}
}

func TestLayout(t *testing.T) {
	if _, err := os.Stat("go.mod"); err != nil {
		t.Error(err)
	}
	ignore := read("../../.gitignore")
	for _, p := range []string{"tools/dsh-access/dsh-access\n", "tools/dsh-access/dsh-access.exe\n"} {
		if !strings.Contains(ignore, p) {
			t.Errorf(".gitignore 应忽略 %s", p)
		}
	}
	if !strings.Contains(read("../../.strict-spec-driven/config.yaml"), "(cd tools/dsh-access && go test ./...)") {
		t.Error("没有接入完整回归")
	}
	for _, sub := range [][]string{{}, {"certs"}, {"certs", "issue"}, {"certs", "renew"}, {"certs", "status"}, {"roots"}, {"roots", "backup"}, {"roots", "bundle"}, {"render"}, {"check"}, {"mapping"}} {
		for _, h := range []string{"-h", "--help"} {
			if code, out := cli(append(append([]string{}, sub...), h)...); code != 0 || !strings.Contains(out, "用法") {
				t.Errorf("%v %s 退出 %d", sub, h, code)
			}
		}
	}
	if code, _ := cli("nope"); code != 2 {
		t.Error("未知子命令应退出 2")
	}
}
