package main

import (
	"bytes"
	"crypto/x509"
	"flag"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func run(args ...string) (int, string, string) {
	var out, errOut bytes.Buffer
	code := runMain(args, strings.NewReader(""), &out, &errOut)
	return code, out.String(), errOut.String()
}

func TestHelpHasNoSideEffects(t *testing.T) {
	t.Chdir(t.TempDir())
	for _, args := range [][]string{{}, {"-h"}, {"--help"}, {"server", "-h"}, {"agent", "--help"}, {"connect", "-h"}, {"pki", "-h"}, {"pki", "--dir", "x", "--server-ip", "203.0.113.1", "-h"}} {
		if code, out, errOut := run(args...); code != exitOK || !strings.Contains(out, "用法") || errOut != "" {
			t.Errorf("%v: code=%d stderr=%q", args, code, errOut)
		}
	}
	if es := must(os.ReadDir(".")); len(es) != 0 {
		t.Errorf("帮助产生了文件: %v", es)
	}
}

func TestUsageErrors(t *testing.T) {
	for _, args := range [][]string{
		{"nope"}, {"server"}, {"agent", "--server", "203.0.113.1:27443"}, {"connect", "--addr", "x"}, {"pki", "--dir", "x"},
		{"server", "--cert", "a", "--key", "b", "--ca", "c", "--bind", "::1"},
		{"server", "--cert", "a", "--key", "b", "--ca", "c", "--limit", "web=1/1/1/1"},
		{"server", "--cert", "a", "--key", "b", "--ca", "c", "--limit", "dsh=0/1/1/1"},
		{"server", "--cert", "a", "--key", "b", "--ca", "c", "--limit", "dsh=500/48/20/60"},
		{"agent", "--server", "203.0.113.1:27443", "--cert", "a", "--key", "b", "--ca", "c", "--ssh-cert", "only-one"},
		{"agent", "--server", "203.0.113.1:27443", "--cert", "a", "--key", "b", "--ca", "c", "--dsh-target", "127.0.0.1:13080"},
	} {
		if code, _, errOut := run(args...); code != exitUsage || errOut == "" {
			t.Errorf("%v: code=%d stderr=%q", args, code, errOut)
		}
	}
}

// relay-security/relay-targets-hardcoded：目标写死，且没有任何参数能改。
func TestTargetsAreHardcoded(t *testing.T) {
	want := map[byte]string{serviceDsh: "127.0.0.1:13081", serviceDisc: "127.0.0.1:18792", serviceSSH: "127.0.0.1:2222"}
	if got := productionTargets(); !reflect.DeepEqual(got, want) {
		t.Fatalf("目标表 = %v", got)
	}
	fs, _ := agentFlags()
	var names []string
	fs.VisitAll(func(f *flag.Flag) { names = append(names, f.Name) })
	if want := []string{"agent-id", "ca", "cert", "device-ca", "key", "server", "ssh-allow", "ssh-cert", "ssh-key"}; !reflect.DeepEqual(names, want) {
		t.Fatalf("agent 参数集变了，确认没有引入目标类参数: %v", names)
	}
	ports := map[string]uint16{}
	for _, s := range services {
		ports[s.name] = s.port
	}
	if !reflect.DeepEqual(ports, map[string]uint16{"dsh": 13080, "discovery": 18791, "ssh": 27422}) || controlPort != 27443 {
		t.Fatalf("公网端口与云安全组放行清单不一致: %v", ports)
	}
}

func TestPKI(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "pki")
	args := []string{"pki", "--dir", dir, "--server-ip", "203.0.113.10"}
	if code, _, e := run(args...); code != exitOK {
		t.Fatal(e)
	}
	read := func(n string) string { return string(must(os.ReadFile(filepath.Join(dir, n)))) }
	for _, n := range []string{"relay-ca-key.pem", "server-key.pem", "agent-key.pem"} {
		if m := must(os.Stat(filepath.Join(dir, n))).Mode().Perm(); m != 0o600 {
			t.Errorf("%s 权限 %o", n, m)
		}
	}
	ca := must(loadCA(filepath.Join(dir, "relay-ca.pem"), filepath.Join(dir, "relay-ca-key.pem")))
	pool := x509.NewCertPool()
	pool.AddCert(ca.cert)
	srv := must(loadCA(filepath.Join(dir, "server.pem"), filepath.Join(dir, "server-key.pem"))).cert
	if _, err := srv.Verify(x509.VerifyOptions{Roots: pool, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}); err != nil || !srv.IPAddresses[0].Equal(net.ParseIP("203.0.113.10")) {
		t.Errorf("server 证书: %v %v", err, srv.IPAddresses)
	}
	if _, err := srv.Verify(x509.VerifyOptions{Roots: pool, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}}); err == nil {
		t.Error("server 证书不应能冒充 agent")
	}
	if _, err := loadCA(filepath.Join(dir, "relay-ca.pem"), filepath.Join(dir, "agent-key.pem")); err == nil {
		t.Error("证书与私钥不成对时应报错")
	}
	caBefore, agentBefore := read("relay-ca.pem"), read("agent.pem")
	if code, _, e := run(args...); code != exitFailure || !strings.Contains(e, "已存在") || read("agent.pem") != agentBefore {
		t.Errorf("重复生成应报错且不改动: %d %s", code, e)
	}
	if code, _, e := run(append(args, "--renew")...); code != exitOK || read("relay-ca.pem") != caBefore || read("agent.pem") == agentBefore {
		t.Errorf("续期应只换叶证书: %d %s", code, e)
	}
}

func TestRepositoryLayout(t *testing.T) {
	ignore := string(must(os.ReadFile(filepath.Join("..", "..", ".gitignore"))))
	for _, p := range []string{"tools/dsh-relay/dsh-relay", "tools/dsh-relay/dsh-relay.exe"} {
		if !strings.Contains(ignore, p+"\n") {
			t.Errorf(".gitignore 应忽略 %s", p)
		}
		if _, err := os.Stat(filepath.Base(p)); err == nil {
			t.Errorf("残留编译产物 %s", p)
		}
	}
	if strings.Contains(string(must(os.ReadFile(filepath.Join("..", "..", "package.json")))), "dsh-relay") {
		t.Error("package.json 不应引用本工具")
	}
	server := string(must(os.ReadFile(filepath.Join("deploy", "dsh-relay-server.service"))))
	for _, banned := range []string{"root-ca", "device-ca", "relay-ca-key", "13081", "18792"} {
		if strings.Contains(server, banned) {
			t.Errorf("公网单元不应出现 %s", banned)
		}
	}
}
