package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math/big"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

const (
	tHost, tLAN, tRelay, tTail = "home.example.ts.net", "192.168.77.10", "203.0.113.10", "100.64.0.7"
)

var toolDir string // 放着真实的 dsh-access 和假命令程序，供生成的脚本调用

func TestMain(m *testing.M) {
	if w := os.Getenv("FAKE_WORLD"); w != "" {
		os.Exit(fakeCommand(w, filepath.Base(os.Args[0]), os.Args[1:]))
	}
	d, err := os.MkdirTemp("", "dsh-access-test-")
	if err != nil {
		panic(err)
	}
	toolDir = d
	if b, err := exec.Command("go", "build", "-o", filepath.Join(d, "dsh-access"), ".").CombinedOutput(); err != nil {
		panic(string(b))
	}
	// 假命令用不带竞态检测的单独一份，否则每次调用都很慢。
	if b, err := exec.Command("go", "test", "-c", "-o", filepath.Join(d, "fake"), ".").CombinedOutput(); err != nil {
		panic(string(b))
	}
	code := m.Run()
	os.RemoveAll(d)
	os.Exit(code)
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func cli(args ...string) (int, string) {
	var b bytes.Buffer
	code := runMain(args, strings.NewReader(""), &b, &b)
	return code, b.String()
}

func mustCLI(t *testing.T, args ...string) string {
	t.Helper()
	code, out := cli(args...)
	if code != 0 {
		t.Fatalf("%v 退出 %d：%s", args, code, out)
	}
	return out
}

func at(t *testing.T, now time.Time) {
	old := nowFunc
	nowFunc = func() time.Time { return now }
	t.Cleanup(func() { nowFunc = old })
}

func writePEM(path, typ string, der []byte, mode os.FileMode) {
	check(os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: typ, Bytes: der}), mode))
}

// lanCA 仿照现有 root-ca.pem：openssl 生成的 EC 私钥是 SEC1 格式。
func lanCA(dir string, notAfter time.Time) (cert, key string) {
	k := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	tm := &x509.Certificate{SerialNumber: big.NewInt(time.Now().UnixNano()), Subject: pkix.Name{CommonName: "test LAN CA"}, NotBefore: time.Now().Add(-time.Hour),
		NotAfter: notAfter, IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	cert, key = filepath.Join(dir, "root-ca.pem"), filepath.Join(dir, "root-ca-key.pem")
	writePEM(cert, "CERTIFICATE", must(x509.CreateCertificate(rand.Reader, tm, tm, &k.PublicKey, k)), 0o644)
	writePEM(key, "EC PRIVATE KEY", must(x509.MarshalECPrivateKey(k)), 0o600)
	return
}

func parseCert(path string) *x509.Certificate {
	b, _ := pem.Decode(must(os.ReadFile(path)))
	return must(x509.ParseCertificate(b.Bytes))
}

func read(path string) string { return string(must(os.ReadFile(path))) }

func siteConfig(dir string, change func(map[string]any)) string {
	m := map[string]any{"host": tHost, "lan_ip": tLAN, "lan_cidr": "192.168.77.0/24", "relay_ip": tRelay, "relay_ssh": "relayhost",
		"home_tailnet_ip": tTail, "bin_src": filepath.Join(dir, "dist")}
	if change != nil {
		change(m)
	}
	p := filepath.Join(dir, "site.json")
	check(os.WriteFile(p, must(json.Marshal(m)), 0o600))
	return p
}

func tree(dir string) map[string]string {
	m := map[string]string{}
	check(filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel := must(filepath.Rel(dir, p))
		m[rel] = read(p)
		return nil
	}))
	return m
}

func rendered(t *testing.T) string {
	t.Helper()
	d := t.TempDir()
	out := filepath.Join(d, "out")
	mustCLI(t, "render", "--config", siteConfig(d, nil), "--out", out)
	return out
}

// ── 假的外部命令：记录每次调用，并维护一个小世界（单元状态、Tailscale 映射）──

type unitState struct{ Enabled, Active bool }

type world struct {
	Units     map[string]unitState
	Serve     map[string]any
	Isolation string
	Hour      string
	Fail      string
	Journal   string
	SSHD      string
	Cgroup    string
	Listen    string // 额外占着的监听地址
}

func loadWorld(w string) (s world) {
	check(json.Unmarshal(must(os.ReadFile(filepath.Join(w, "world.json"))), &s))
	return
}

func (s world) save(w string) {
	check(os.WriteFile(filepath.Join(w, "world.json"), must(json.Marshal(s)), 0o600))
}

func https(backend, port string) (map[string]any, map[string]any) {
	return map[string]any{"HTTPS": true}, map[string]any{"Handlers": map[string]any{"/": map[string]any{"Proxy": backend}}}
}

func (s *world) serveHTTPS(port, backend string) {
	tcp, web := https(backend, port)
	s.Serve["TCP"].(map[string]any)[port], s.Serve["Web"].(map[string]any)[tHost+":"+port] = tcp, web
}

func (s *world) serveOff(port string) {
	delete(s.Serve["TCP"].(map[string]any), port)
	delete(s.Serve["Web"].(map[string]any), tHost+":"+port)
}

func fakeCommand(w, name string, args []string) int {
	line := name + " " + strings.Join(args, " ")
	f := must(os.OpenFile(filepath.Join(w, "calls"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600))
	fmt.Fprintln(f, line)
	f.Close()
	s := loadWorld(w)
	defer func() { s.save(w) }()
	if s.Fail != "" && strings.Contains(line, s.Fail) {
		return 1
	}
	home := os.Getenv("HOME")
	switch name {
	case "scp":
		_, dir, _ := strings.Cut(args[len(args)-1], ":")
		for _, f := range args {
			if filepath.IsAbs(f) {
				check(os.WriteFile(filepath.Join(dir, filepath.Base(f)), must(os.ReadFile(f)), 0o600))
			}
		}
	case "sleep", "useradd", "chgrp", "loginctl":
		if name == "loginctl" {
			fmt.Println("yes")
		}
	case "date":
		if len(args) == 1 && args[0] == "+%H" {
			fmt.Println(s.Hour)
		} else {
			fmt.Println("1700000000")
		}
	case "sudo":
		args = slices.DeleteFunc(args, func(a string) bool { return a == "-n" })
		if len(args) == 0 || args[0] == "true" {
			return 0
		}
		c := exec.Command(args[0], args[1:]...)
		c.Stdin, c.Stdout, c.Stderr = os.Stdin, os.Stdout, os.Stderr
		s.save(w)
		err := c.Run()
		s = loadWorld(w)
		if err != nil {
			return 1
		}
	case "sshd":
		fmt.Print(s.SSHD)
	case "cat": // 只用来假冒 /proc/self/cgroup
		if len(args) == 1 && args[0] == "/proc/self/cgroup" {
			fmt.Println(s.Cgroup)
			return 0
		}
		c := exec.Command("/bin/cat", args...)
		c.Stdin, c.Stdout, c.Stderr = os.Stdin, os.Stdout, os.Stderr
		if c.Run() != nil {
			return 1
		}
	case "curl":
		if strings.Contains(line, "18793/api/diagnostics") {
			fmt.Print("404")
		} else {
			fmt.Print("200")
		}
	case "journalctl":
		if strings.Contains(line, "dsh-relay-agent") {
			fmt.Println(`{"level":"INFO","msg":"online","agent_id":"agent-gamepc"}`)
		} else {
			fmt.Print(s.Journal)
		}
	case "dsh-url":
		fmt.Println("https://" + tHost + ":13080/?token=secret-launch")
	case "dsh-relay":
		dir := args[slices.Index(args, "--dir")+1]
		check(os.MkdirAll(dir, 0o700))
		for _, n := range []string{"relay-ca.pem", "relay-ca-key.pem", "server.pem", "server-key.pem", "agent.pem", "agent-key.pem"} {
			check(os.WriteFile(filepath.Join(dir, n), []byte("x"), 0o600))
		}
	case "dsh-authgw":
		if args[0] == "init" {
			check(os.MkdirAll(filepath.Join(home, ".config/dsh-authgw/export"), 0o700))
			check(os.WriteFile(filepath.Join(home, ".config/dsh-authgw/state.json"), []byte(`{"schema":1}`), 0o600))
			check(os.WriteFile(filepath.Join(home, ".config/dsh-authgw/device-ca.pem"), []byte("x"), 0o600))
		}
	case "ss":
		show := func(addr, owner string) {
			fmt.Printf("LISTEN 0 128 %s 0.0.0.0:* users:((\"%s\",pid=1,fd=3))\n", addr, owner)
		}
		u := s.Units
		show("127.0.0.1:18791", "diagserve")
		if s.Listen != "" {
			show(s.Listen, "other")
		}
		if u["frps.service"].Active {
			show("0.0.0.0:7000", "frps")
		}
		if u["dsh-lan.socket"].Active {
			show(tLAN+":13080", "systemd")
		} else if u["dsh-authgw.service"].Active {
			show(tLAN+":13080", "dsh-authgw")
		}
		if u["dsh-authgw.service"].Active {
			show("127.0.0.1:13081", "dsh-authgw")
		}
		if _, err := os.Stat(filepath.Join(home, ".config/systemd/user/diagserve.service.d/public.conf")); err == nil && u["diagserve.service"].Active {
			show("127.0.0.1:18792", "diagserve")
			show("127.0.0.1:18793", "diagserve")
			show(tLAN+":18791", "diagserve")
		}
	case "ssh":
		b, _ := os.ReadFile("/dev/stdin")
		switch {
		case strings.Contains(string(b), "/dev/tcp/"):
			fmt.Println(s.Isolation)
		case strings.Contains(line, "mktemp"):
			dir := must(os.MkdirTemp("/tmp", "dsh-access."))
			// 登记到 fake world，由 newLab 的 t.Cleanup 删除：脚本断言路径须形如 /tmp/dsh-access.XXXXXX，不能建到别处。
			f := must(os.OpenFile(filepath.Join(w, "mktemp-created"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600))
			fmt.Fprintln(f, dir)
			f.Close()
			fmt.Println(dir)
		case slices.Contains(args, "bash"): // 在假的公网主机上真正运行送过来的脚本
			c := exec.Command("bash", args[slices.Index(args, "bash")+1:]...)
			c.Env = append(os.Environ(), "FAKE_WORLD="+w+"/remote", "HOME="+w+"/remote/home", "DSH_ACCESS_ROOT="+w+"/remote/root")
			c.Stdin, c.Stdout, c.Stderr = bytes.NewReader(b), os.Stdout, os.Stderr
			if c.Run() != nil {
				return 1
			}
		}
	case "tailscale":
		if len(args) > 1 && args[1] == "status" {
			fmt.Println(string(must(json.Marshal(s.Serve))))
			return 0
		}
		port, isTCP := "", false
		for _, a := range args {
			if v, ok := strings.CutPrefix(a, "--https="); ok {
				port = v
			}
			if v, ok := strings.CutPrefix(a, "--tcp="); ok {
				port, isTCP = v, true
			}
		}
		last := args[len(args)-1]
		cur, _ := s.Serve["TCP"].(map[string]any)[port].(map[string]any)
		switch {
		case last == "off":
			if cur == nil || (cur["HTTPS"] == true) == isTCP {
				return 1
			}
			s.serveOff(port)
		case cur != nil && (cur["HTTPS"] == true) == isTCP: // 真实 CLI 不允许同一端口直接换类型
			return 1
		case isTCP:
			h := map[string]any{"TCPForward": strings.TrimPrefix(last, "tcp://")}
			if slices.Contains(args, "--proxy-protocol=2") {
				h["ProxyProtocol"] = 2
			}
			s.Serve["TCP"].(map[string]any)[port] = h
		default:
			s.serveHTTPS(port, last)
		}
	case "systemctl":
		args = slices.DeleteFunc(args, func(a string) bool { return a == "--user" || a == "--quiet" })
		now := slices.Contains(args, "--now")
		args = slices.DeleteFunc(args, func(a string) bool { return a == "--now" })
		op := args[0]
		if op == "daemon-reload" {
			return 0
		}
		for _, u := range args[1:] {
			if strings.HasPrefix(u, "-") || u == "InvocationID" {
				continue
			}
			if !strings.Contains(u, ".") {
				u += ".service"
			}
			st, known := s.Units[u]
			file := filepath.Join(home, ".config/systemd/user", u)
			_, err := os.Stat(file)
			exists := err == nil
			switch op {
			case "show":
				fmt.Println("abc123")
				return 0
			case "cat":
				if !exists {
					return 1
				}
				fmt.Print(read(file))
				return 0
			case "is-enabled":
				switch {
				case !exists:
					fmt.Println("not-found")
					return 4
				case st.Enabled:
					fmt.Println("enabled")
					return 0
				}
				fmt.Println("disabled")
				return 1
			case "is-active":
				if known && st.Active {
					fmt.Println("active")
					return 0
				}
				fmt.Println("inactive")
				return 3
			}
			if !exists {
				return 5
			}
			switch op {
			case "enable":
				st.Enabled = true
				st.Active = st.Active || now
			case "disable":
				st.Enabled = false
				st.Active = st.Active && !now
			case "start", "restart":
				st.Active = u != "dsh-access-renew.service" // 一次性任务，跑完就结束
			case "stop":
				st.Active = false
			}
			s.Units[u] = st
			if op == "restart" || op == "start" {
				if u == "dsh-authgw.service" || op == "restart" && u == "dsh-authgw.service" {
					exportDevices(home)
				}
				if u == "dsh-web.service" {
					if _, err := os.Stat(file + ".d/wrap.conf"); err == nil {
						d := filepath.Join(os.Getenv("XDG_RUNTIME_DIR"), "dsh-authgw")
						check(os.MkdirAll(d, 0o700))
						check(os.WriteFile(filepath.Join(d, "dsh-web-url"), []byte("u"), 0o600))
						s.Journal = "dsh web: https://x/?token=***\n"
					}
				}
			}
			if op == "enable" && now && u == "dsh-authgw.service" {
				exportDevices(home)
			}
		}
	default:
		fmt.Fprintln(os.Stderr, "没有假命令", name)
		return 127
	}
	return 0
}

func exportDevices(home string) {
	d := filepath.Join(home, ".config/dsh-authgw/export")
	check(os.MkdirAll(d, 0o700))
	check(os.WriteFile(filepath.Join(d, "devices.json"), []byte(`{"schema":"dsh-devices/1","devices":[{"status":"active"}]}`), 0o600))
	check(os.WriteFile(filepath.Join(d, "ssh-allow"), nil, 0o600))
}

type lab struct {
	t               *testing.T
	home, w, out    string
	env             []string
	initial         map[string]string
	initialServeStr string
}

// newLab 模拟上线前的家里主机。
func newLab(t *testing.T) *lab {
	t.Helper()
	d := t.TempDir()
	l := &lab{t: t, home: filepath.Join(d, "home"), w: filepath.Join(d, "world"), out: filepath.Join(d, "out")}
	bin, dist, units := filepath.Join(d, "bin"), filepath.Join(d, "dist"), filepath.Join(l.home, ".config/systemd/user")
	for _, p := range []string{l.home, l.w, bin, dist, units, filepath.Join(d, "run"), filepath.Join(l.home, ".local/bin")} {
		check(os.MkdirAll(p, 0o700))
	}
	self := filepath.Join(toolDir, "fake")
	// PATH 里只有假命令和下面这些无害的程序：漏配一个假命令时会报找不到，而不会用上本机真正的 sudo。
	for _, n := range []string{"bash", "sh", "env", "install", "mkdir", "mv", "rm", "cp", "chmod", "dirname", "basename", "awk", "sed", "grep", "tail", "id", "mktemp",
		"sha256sum", "stat", "readlink", "cmp", "timeout", "python3"} {
		check(os.Symlink(must(exec.LookPath(n)), filepath.Join(bin, n)))
	}
	for _, n := range []string{"systemctl", "tailscale", "ssh", "scp", "sudo", "ss", "sleep", "date", "loginctl", "journalctl", "curl", "sshd", "cat", "useradd", "chgrp"} {
		check(os.Symlink(self, filepath.Join(bin, n)))
	}
	for _, n := range []string{"dsh-authgw", "dsh-relay"} {
		check(os.Symlink(self, filepath.Join(dist, n)))
	}
	check(os.WriteFile(filepath.Join(dist, "diagserve"), []byte("#!/bin/sh\necho new\n"), 0o755))
	check(os.WriteFile(filepath.Join(l.home, ".local/bin/diagserve"), []byte("#!/bin/sh\necho old\n"), 0o755))
	check(os.Symlink(self, filepath.Join(l.home, ".local/bin/dsh-url")))
	check(os.WriteFile(filepath.Join(dist, "dsh-access"), must(os.ReadFile(filepath.Join(toolDir, "dsh-access"))), 0o755))
	for u, body := range map[string]string{"dsh-web.service": "[Service]\nExecStart=/opt/dsh web --port 13080\n", "dsh-lan.socket": "[Socket]\n", "dsh-lan.service": "[Service]\n",
		"diagserve.service": "[Service]\nExecStart=old\n", "frpc.service": "[Service]\n"} {
		check(os.WriteFile(filepath.Join(units, u), []byte(body), 0o644))
	}
	ca, key := lanCA(d, time.Now().AddDate(12, 0, 0))
	check(os.MkdirAll(filepath.Join(l.home, ".dsh/tls"), 0o700))
	check(os.WriteFile(filepath.Join(l.home, ".dsh/tls/root-ca.pem"), must(os.ReadFile(ca)), 0o644))
	mustCLI(t, "certs", "issue", "--dir", filepath.Join(l.home, ".config/dsh-access/certs"), "--ca", ca, "--ca-key", key, "--host", tHost)
	s := world{Units: map[string]unitState{"dsh-web.service": {true, true}, "dsh-lan.socket": {true, true}, "diagserve.service": {true, true}, "frpc.service": {true, true}},
		Serve:     map[string]any{"TCP": map[string]any{}, "Web": map[string]any{}},
		Isolation: "BLOCKED", Hour: "14", SSHD: "permitrootlogin no\nallowusers me\nlogingracetime 20\n", Cgroup: "0::/user.slice/app.slice/other.scope"}
	s.serveHTTPS("13080", "https+insecure://127.0.0.1:13080")
	s.serveHTTPS("18791", "http://127.0.0.1:18791")
	s.serveHTTPS("9119", "http://127.0.0.1:9119")
	s.save(l.w)
	// 假的公网主机：系统单元目录与 frps 都在，中转还没装过。
	r := filepath.Join(l.w, "remote")
	for _, p := range []string{"home/.config/systemd/user", "root/etc/systemd", "root/usr/local/bin", "root/usr/local/frp", "root/root"} {
		check(os.MkdirAll(filepath.Join(r, p), 0o755))
	}
	check(os.Symlink(filepath.Join(r, "home/.config/systemd/user"), filepath.Join(r, "root/etc/systemd/system")))
	check(os.WriteFile(filepath.Join(r, "home/.config/systemd/user/frps.service"), []byte("[Service]\n"), 0o644))
	check(os.WriteFile(filepath.Join(r, "root/usr/local/frp/frps.yml"), []byte("secret\n"), 0o644))
	world{Units: map[string]unitState{"frps.service": {true, true}}}.save(r)
	mustCLI(t, "render", "--config", siteConfig(d, nil), "--out", l.out)
	l.env = []string{"HOME=" + l.home, "PATH=" + bin + ":" + filepath.Join(l.home, ".local/bin"), "FAKE_WORLD=" + l.w, "XDG_RUNTIME_DIR=" + filepath.Join(d, "run"), "USER=me", "LANG=C.UTF-8"}
	// 假 mktemp 建在全局 /tmp（见 fakeCommand），不在 t.TempDir 内：只删本 lab 登记过、且前缀正确的目录。
	t.Cleanup(func() {
		b, err := os.ReadFile(filepath.Join(l.w, "mktemp-created"))
		if err != nil {
			return
		}
		for p := range strings.Lines(string(b)) {
			if p = strings.TrimSpace(p); strings.HasPrefix(p, "/tmp/dsh-access.") {
				os.RemoveAll(p)
			}
		}
	})
	return l
}

func editWorld(dir string, change func(*world)) world {
	s := loadWorld(dir)
	if change != nil {
		change(&s)
		s.save(dir)
	}
	return s
}

func (l *lab) world(change func(*world)) world { return editWorld(l.w, change) }

// remote 是公网主机那一边。
func (l *lab) remote(change func(*world)) world {
	return editWorld(filepath.Join(l.w, "remote"), change)
}

func (l *lab) run(step string, args ...string) (int, string) {
	c := exec.Command("bash", append([]string{filepath.Join(l.out, "steps", step+".sh")}, args...)...)
	c.Env = l.env
	b, err := c.CombinedOutput()
	if err != nil && c.ProcessState == nil {
		l.t.Fatal(err)
	}
	return c.ProcessState.ExitCode(), string(b)
}

func (l *lab) ok(step string, args ...string) string {
	l.t.Helper()
	code, out := l.run(step, args...)
	if code != 0 {
		l.t.Fatalf("%s %v 退出 %d：\n%s", step, args, code, out)
	}
	return out
}

func (l *lab) calls() []string {
	b, _ := os.ReadFile(filepath.Join(l.w, "calls"))
	return strings.Split(strings.TrimSpace(string(b)), "\n")
}

func (l *lab) reset() { os.Remove(filepath.Join(l.w, "calls")) }

var mutating = regexp.MustCompile(`^(sudo -n (tailscale serve --|systemctl)|tailscale serve --|systemctl --user (daemon-reload|start|stop|restart|enable|disable)|scp|ssh .*(install|remove|frp-st|mktemp))`)

func (l *lab) mutations() (m []string) {
	for _, c := range l.calls() {
		if mutating.MatchString(c) {
			m = append(m, c)
		}
	}
	return
}

// snapshot 是可比较的现网状态：两边的单元、单元目录和程序，以及映射；不含步骤自己的保存目录和证书状态。
func (l *lab) snapshot() string {
	s, r := l.world(nil), l.remote(nil)
	for _, units := range []map[string]unitState{s.Units, r.Units} {
		for u, st := range units {
			if st == (unitState{}) {
				delete(units, u)
			}
		}
	}
	files := ""
	for _, d := range []string{"home/.config/systemd/user", "home/.local/bin", "world/remote/home/.config/systemd/user", "world/remote/root/usr", "world/remote/root/etc/dsh-relay"} {
		p := filepath.Join(filepath.Dir(l.home), d)
		if _, err := os.Stat(p); err != nil {
			continue
		}
		m := tree(p)
		keys := []string{}
		for k := range m {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		for _, k := range keys {
			files += fmt.Sprintf("%s/%s %d %x\n", d, k, len(m[k]), m[k][:min(len(m[k]), 40)])
		}
	}
	return string(must(json.MarshalIndent([]any{s.Units, r.Units, s.Serve}, "", " "))) + files
}
