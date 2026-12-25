package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// [req:access-operations#runbook-complete]
func TestRunbook(t *testing.T) {
	doc := read("../../docs/public-access-runbook.md")
	for _, s := range stepNames {
		if !strings.Contains(doc, s) {
			t.Errorf("手册没有步骤 %s", s)
		}
	}
	for _, m := range regexp.MustCompile(`\b\d\d-[a-z][a-z-]+`).FindAllString(doc, -1) {
		if !strings.Contains(strings.Join(stepNames, " ")+" ", m+" ") {
			t.Errorf("手册提到不存在的步骤 %s", m)
		}
	}
	for _, want := range []string{"P0", "P1", "P2", "P2b", "P3", "P4", "P5", "P6", "P7", "P7b", "P8", "root-ca-key.pem", "device-ca-key.pem", "relay-ca-key.pem", "backup-root-key.pem",
		"dsh-authgw init", "dsh-relay pki", "注销旧", "回退演练", "云安全组", approve, "firewall.ps1", "tailscale-policy.md", "27422", "老板确认",
		"20-gateway.sh upgrade ", "20-gateway.sh upgrade-rollback"} {
		if !strings.Contains(doc, want) {
			t.Errorf("手册缺 %s", want)
		}
	}
	if strings.Contains(doc, "再执行对应步骤的 `run`") {
		t.Error("手册仍让人用 run 升级")
	}
	for _, m := range regexp.MustCompile(`dsh-access ((?:certs|roots|render|check|mapping)(?: (?:issue|renew|status|backup|bundle))?)((?: +--[a-z-]+(?: +[^\s-][^\s]*)?)*)`).FindAllStringSubmatch(doc, -1) {
		code, usage := cli(append(strings.Fields(m[1]), "-h")...)
		if code != 0 {
			t.Errorf("手册里的命令不存在：%s", m[0])
		}
		for _, f := range regexp.MustCompile(`--[a-z-]+`).FindAllString(m[2], -1) {
			if !strings.Contains(usage, f) {
				t.Errorf("%s 没有参数 %s", m[1], f)
			}
		}
		if m[2] != "" { // 带了参数就是给人照抄的命令，必填的一个都不能少
			for _, f := range commands[m[1]].flags {
				if !strings.Contains(m[2]+" ", " --"+f+" ") {
					t.Errorf("手册里的命令缺 --%s：%s", f, m[0])
				}
			}
		}
	}
	for _, r := range []string{"dsh-relay", "dsh-authgw", "diagserve"} {
		if !strings.Contains(read(filepath.Join("..", r, "RUNBOOK.md")), "docs/public-access-runbook.md") {
			t.Errorf("%s 的手册没有指向统一手册", r)
		}
	}
}

// 公网主机上的安装脚本：在假的根目录里装两遍、再卸掉，应回到原样。
// [req:access-operations#steps-reversible] [req:access-operations#hardened-units]
func TestRemoteRelayServer(t *testing.T) {
	l := newLab(t)
	root, up := filepath.Join(t.TempDir(), "root"), t.TempDir()
	units := filepath.Join(l.home, ".config/systemd/user")
	for _, d := range []string{"usr/local/bin", "etc/systemd", "usr/local/frp", "root"} {
		check(exec.Command("mkdir", "-p", filepath.Join(root, d)).Run())
	}
	check(exec.Command("ln", "-s", units, filepath.Join(root, "etc/systemd/system")).Run())
	check(exec.Command("sh", "-c", "echo old > "+root+"/usr/local/bin/dsh-relay; echo secret > "+root+"/usr/local/frp/frps.yml; chmod 644 "+root+"/usr/local/frp/frps.yml").Run())
	run := func(args ...string) (string, error) {
		for _, f := range []string{"dsh-relay", "dsh-relay-server.service", "server.pem", "server-key.pem", "relay-ca.pem"} {
			check(exec.Command("sh", "-c", "mkdir -p "+up+"; echo new > "+filepath.Join(up, f)).Run())
		}
		c := exec.Command("bash", append([]string{filepath.Join(l.out, "remote", "relay-server.sh")}, args...)...)
		c.Env = append(l.env, "DSH_ACCESS_ROOT="+root)
		b, err := c.CombinedOutput()
		return string(b), err
	}
	before := tree(filepath.Join(root, "usr"))
	for range 2 {
		if out, err := run("install", up); err != nil {
			t.Fatalf("%v %s", err, out)
		}
	}
	if out := string(must(exec.Command("stat", "-c", "%a", filepath.Join(root, "etc/dsh-relay/server-key.pem")).Output())); out != "640\n" {
		t.Errorf("私钥权限 %s", out)
	}
	if !l.world(nil).Units["dsh-relay-server.service"].Active {
		t.Error("没有启动")
	}
	if _, err := run("frp-stop"); err == nil {
		t.Error("没有 frps 单元时应报错")
	}
	if out, err := run("remove"); err != nil {
		t.Fatalf("%v %s", err, out)
	}
	after := tree(filepath.Join(root, "usr"))
	if after["local/bin/dsh-relay"] != before["local/bin/dsh-relay"] {
		t.Error("没有恢复原程序")
	}
	if l.world(nil).Units["dsh-relay-server.service"].Active {
		t.Error("没有停止")
	}
	if _, err := os.Stat(filepath.Join(root, "etc", "dsh-relay")); err == nil {
		t.Error("证书与私钥没有清掉")
	}
	if out, err := run("nope"); err == nil {
		t.Errorf("未知操作应失败 %s", out)
	}
}
