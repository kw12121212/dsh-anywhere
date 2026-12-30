package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func runCLI(args ...string) (int, string, string) {
	var out, errOut bytes.Buffer
	code := runMain(args, strings.NewReader(""), &out, &errOut)
	return code, out.String(), errOut.String()
}

func TestHelpHasNoSideEffects(t *testing.T) {
	t.Chdir(t.TempDir())
	t.Setenv("HOME", must(os.Getwd()))
	for _, args := range [][]string{{}, {"-h"}, {"--help"}, {"init", "-h"}, {"serve", "-h"}, {"onboard", "--help"}, {"device", "-h"}, {"device", "list", "-h"}, {"device", "revoke", "-h"}, {"sessions", "-h"}, {"sessions", "revoke", "-h"}, {"enroll", "-h"}, {"wrap", "-h"}} {
		if code, out, errOut := runCLI(args...); code != exitOK || !strings.Contains(out, "用法") || errOut != "" {
			t.Errorf("%v: code=%d stderr=%q", args, code, errOut)
		}
	}
	if es := must(os.ReadDir(".")); len(es) != 0 {
		t.Errorf("帮助产生了文件: %v", es)
	}
}

func TestUsageErrors(t *testing.T) {
	state := t.TempDir()
	serve := func(lan, line string) []string {
		return []string{"serve", "--state", state, "--lan", lan, "--host", "h:1", "--tls-cert", "a", "--tls-key", "b", "--upstream-ca", "c", "--launch-url", "d", "--config-line", line}
	}
	line := "dsh1;origin=https://h:1;lan=192.168.0.2:1"
	for _, args := range [][]string{
		{"nope"}, {"serve"}, {"onboard"}, {"onboard", "--label", "x", "--yes"}, {"onboard", "--label", " "}, {"device"}, {"device", "drop"}, {"device", "revoke"}, {"device", "list", "x"},
		{"sessions"}, {"sessions", "revoke"}, {"sessions", "revoke", "--all", "--device", "x"}, {"enroll", "--code", "x"}, {"wrap", "--launch-url", "f"}, {"wrap", "--", "true"},
		serve("0.0.0.0:13080", line), serve("203.0.113.5:13080", line), serve("127.0.0.1", line), serve("192.168.0.2:13080", "dsh2"), serve("192.168.0.2:13080", line+";enroll=x"),
	} {
		if code, _, errOut := runCLI(args...); code != exitUsage || errOut == "" {
			t.Errorf("%v: code=%d stderr=%q", args, code, errOut)
		}
	}
	if code, _, errOut := runCLI("device", "list", "--state", state); code != exitFailure || !strings.Contains(errOut, "init") {
		t.Errorf("未初始化: %d %q", code, errOut)
	}
	if loopbackListen != "127.0.0.1:13081" || loopbackDirectListen != "127.0.0.1:13085" || upstreamAddr != "127.0.0.1:13080" {
		t.Error("固定地址变了：中转 agent、桌面端与部署文档依赖它们")
	}
	// serve 用的是真实端口，测试里不能启动；只确认同机直连入口接上了
	if !strings.Contains(string(must(os.ReadFile("main.go"))), "direct: loopbackDirectListen,") {
		t.Error("serve 没有打开同机直连入口")
	}
}

func TestInitCommand(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "s")
	if code, _, e := runCLI("init", "--state", dir); code != exitOK {
		t.Fatal(e)
	}
	before := must(os.ReadFile(filepath.Join(dir, caKeyFile)))
	if code, _, _ := runCLI("init", "--state", dir); code != exitFailure || !bytes.Equal(before, must(os.ReadFile(filepath.Join(dir, caKeyFile)))) {
		t.Error("重复 init 不应覆盖设备 CA")
	}
	must(loadDeviceCA(filepath.Join(dir, caCertFile), filepath.Join(dir, caKeyFile)))
}

func TestRepositoryLayout(t *testing.T) {
	read := func(p ...string) string { return string(must(os.ReadFile(filepath.Join(p...)))) }
	ignore := read("..", "..", ".gitignore")
	for _, p := range []string{"tools/dsh-authgw/dsh-authgw", "tools/dsh-authgw/dsh-authgw.exe"} {
		if !strings.Contains(ignore, p+"\n") {
			t.Errorf(".gitignore 应忽略 %s", p)
		}
		if _, err := os.Stat(filepath.Base(p)); err == nil {
			t.Errorf("残留编译产物 %s", p)
		}
	}
	if strings.Contains(read("..", "..", "package.json"), "dsh-authgw") {
		t.Error("package.json 不应引用本工具")
	}
	if u := read("deploy", "dsh-authgw.service"); strings.Contains(u, "0.0.0.0") || !strings.Contains(u, "UMask=0077") {
		t.Error("单元文件应只绑定局域网地址并收紧文件权限")
	}
}
