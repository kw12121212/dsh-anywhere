package main

import (
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// network 把「地址:端口」接到本机的假服务；没有登记的地址按 refused 或 timeout 处理。
type network struct {
	mu      sync.Mutex
	targets map[string]string
	other   error
}

func fakeNet(t *testing.T, other error) *network {
	n := &network{targets: map[string]string{}, other: other}
	oldDial, oldTimeout, oldRun := dialTCP, dialTimeout, runCommand
	dialTimeout = 400 * time.Millisecond
	dialTCP = func(addr string) (net.Conn, error) {
		n.mu.Lock()
		defer n.mu.Unlock()
		if to, ok := n.targets[addr]; ok {
			return net.Dial("tcp4", to)
		}
		return nil, n.other
	}
	t.Cleanup(func() { dialTCP, dialTimeout, runCommand = oldDial, oldTimeout, oldRun })
	return n
}

func (n *network) serve(t *testing.T, addr string, conf *tls.Config, h http.Handler) {
	ln := must(net.Listen("tcp4", "127.0.0.1:0"))
	n.targets[addr] = ln.Addr().String()
	if conf != nil {
		ln = tls.NewListener(ln, conf)
	}
	s := &http.Server{Handler: h, ErrorLog: nil}
	s.ErrorLog = nil
	go s.Serve(ln)
	t.Cleanup(func() { s.Close() })
}

func (n *network) raw(t *testing.T, addr, banner string) {
	ln := must(net.Listen("tcp4", "127.0.0.1:0"))
	n.targets[addr] = ln.Addr().String()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			io.WriteString(c, banner)
			c.Close()
		}
	}()
	t.Cleanup(func() { ln.Close() })
}

type checkRig struct {
	dir, cfg, ca  string
	strict, loose *tls.Config
}

func newCheckRig(t *testing.T) checkRig {
	certs, ca, _ := issued(t)
	d := t.TempDir()
	pair := must(tls.LoadX509KeyPair(filepath.Join(certs, "gateway.pem"), filepath.Join(certs, "gateway-key.pem")))
	return checkRig{d, siteConfig(d, nil), ca, &tls.Config{Certificates: []tls.Certificate{pair}, ClientAuth: tls.RequireAnyClientCert}, &tls.Config{Certificates: []tls.Certificate{pair}}}
}

func (r checkRig) check(at string) (int, string) {
	return cli("check", "--config", r.cfg, "--at", at, "--lan-ca", r.ca, "--out", filepath.Join(r.dir, "evidence"))
}

var hello = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "hi") })

func line(out, id string) string {
	for _, l := range strings.Split(out, "\n") {
		if strings.Contains(l, " "+id+" ") {
			return l
		}
	}
	return ""
}

func expectLine(t *testing.T, out, id, verdict string) {
	t.Helper()
	if l := line(out, id); !strings.HasPrefix(l, verdict) {
		t.Errorf("%s 应为 %s，得到 %q\n%s", id, verdict, l, out)
	}
}

// [req:access-operations#readonly-check]
func TestCheckPublic(t *testing.T) {
	r := newCheckRig(t)
	setup := func(t *testing.T) *network {
		n := fakeNet(t, syscall.ECONNREFUSED)
		for _, p := range []string{"13080", "18791", "27443"} {
			n.serve(t, tRelay+":"+p, r.strict, hello)
		}
		n.raw(t, tRelay+":27422", "")
		return n
	}
	setup(t)
	if code, out := r.check("public"); code != 0 || !strings.Contains(out, "失败 0，") {
		t.Fatalf("%d %s", code, out)
	}
	t.Run("无证书也能拿到数据", func(t *testing.T) {
		n := setup(t)
		n.serve(t, tRelay+":13080", r.loose, hello)
		code, out := r.check("public")
		if code != 1 {
			t.Error(code)
		}
		expectLine(t, out, "public-13080", "失败")
	})
	t.Run("明文服务", func(t *testing.T) {
		n := setup(t)
		n.serve(t, tRelay+":18791", nil, hello)
		_, out := r.check("public")
		expectLine(t, out, "public-18791", "失败")
	})
	t.Run("不是家里的证书", func(t *testing.T) {
		n := setup(t)
		n.serve(t, tRelay+":13080", newCheckRig(t).strict, hello)
		_, out := r.check("public")
		expectLine(t, out, "public-13080", "失败")
	})
	t.Run("裸 SSH", func(t *testing.T) {
		n := setup(t)
		n.raw(t, tRelay+":27422", "SSH-2.0-OpenSSH\r\n")
		_, out := r.check("public")
		expectLine(t, out, "public-27422", "失败")
	})
	t.Run("多开了端口", func(t *testing.T) {
		n := setup(t)
		n.raw(t, tRelay+":18792", "")
		code, out := r.check("public")
		if code != 1 {
			t.Error(code)
		}
		expectLine(t, out, "public-closed-18792", "失败")
		n.raw(t, tRelay+":13084", "")
		_, out = r.check("public")
		expectLine(t, out, "public-closed-13084", "失败")
	})
}

// [req:access-operations#two-firewalls] [req:access-operations#readonly-check]
func TestCheckLAN(t *testing.T) {
	r := newCheckRig(t)
	n := fakeNet(t, os.ErrDeadlineExceeded)
	n.serve(t, tLAN+":13080", r.strict, hello)
	disc := func(updates int) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
			switch {
			case q.URL.Path == "/api/discovery/v1":
			case strings.HasPrefix(q.URL.Path, "/dsh-updates/"):
				w.WriteHeader(updates)
			default:
				w.WriteHeader(404)
			}
		})
	}
	n.serve(t, tLAN+":18791", r.loose, disc(401))
	if code, out := r.check("lan"); code != 0 {
		t.Fatalf("%d %s", code, out)
	}
	n.serve(t, tLAN+":18791", r.loose, disc(200))
	code, out := r.check("lan")
	if code != 1 {
		t.Error(code)
	}
	expectLine(t, out, "lan-updates-need-certificate", "失败")
	delete(n.targets, tLAN+":13080")
	_, out = r.check("lan")
	expectLine(t, out, "lan-13080", "失败")
}

// [req:access-operations#tailnet-isolation]
func TestCheckRelayHost(t *testing.T) {
	r := newCheckRig(t)
	n := fakeNet(t, os.ErrDeadlineExceeded)
	runCommand = func(string, ...string) (string, error) { return "", nil }
	if code, out := r.check("relay-host"); code != 0 {
		t.Fatalf("%d %s", code, out)
	}
	// 被拒绝也说明能到达家里主机
	n.other = syscall.ECONNREFUSED
	code, out := r.check("relay-host")
	if code != 1 {
		t.Error(code)
	}
	expectLine(t, out, "home-tailnet-18791", "失败")
	// Tailscale 没在运行时，超时不能证明隔离有效
	n.other = os.ErrDeadlineExceeded
	runCommand = func(string, ...string) (string, error) { return "", errors.New("stopped") }
	code, out = r.check("relay-host")
	if code != 1 {
		t.Errorf("结果不明必须算未通过：%d", code)
	}
	expectLine(t, out, "tailscale-running", "失败")
}

func homeRig(t *testing.T) (checkRig, *network, *string) {
	l := newLab(t)
	l.upTo("80-front-door")
	for k, v := range map[string]string{"HOME": l.home, "XDG_RUNTIME_DIR": filepath.Join(filepath.Dir(l.home), "run")} {
		t.Setenv(k, v)
	}
	r := newCheckRig(t)
	r.ca = filepath.Join(filepath.Dir(l.home), "root-ca.pem") // 家里证书真正的签发者
	n := fakeNet(t, syscall.ECONNREFUSED)
	n.raw(t, "127.0.0.1:13081", "")
	n.raw(t, "127.0.0.1:18792", "")
	admin := func(code int) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
			if strings.HasPrefix(q.URL.Path, "/api/diagnostics/") {
				w.WriteHeader(code)
			}
		})
	}
	n.serve(t, "127.0.0.1:18791", nil, admin(200))
	n.serve(t, "127.0.0.1:18793", nil, admin(404))
	journal := "dsh web: https://x/?token=***\n"
	runCommand = func(name string, args ...string) (string, error) {
		switch name {
		case "journalctl":
			return journal, nil
		case "tailscale":
			return string(must(json.Marshal(l.world(nil).Serve))), nil
		case "systemctl":
			if args[1] == "show" {
				return "abc123\n", nil
			}
			return "active\n", nil
		}
		return "", errors.New("unexpected " + name)
	}
	return r, n, &journal
}

// [req:access-operations#readonly-check]
func TestCheckHome(t *testing.T) {
	r, n, journal := homeRig(t)
	code, out := r.check("home")
	if code != 0 {
		t.Fatalf("%d %s", code, out)
	}
	expectLine(t, out, "lan-firewall", "未验证")
	*journal = "dsh web: https://x/?token=s3cretvalue\n"
	n.serve(t, "127.0.0.1:18793", nil, hello)
	code, out = r.check("home")
	if code != 1 || strings.Contains(out, "s3cret") {
		t.Errorf("%d %s", code, out)
	}
	expectLine(t, out, "journal-no-token", "失败")
	expectLine(t, out, "tailnet-entry-hides-admin", "失败")
	for f, body := range tree(filepath.Join(r.dir, "evidence")) {
		if strings.Contains(body, "s3cret") {
			t.Errorf("%s 泄露 token", f)
		}
	}
	check(os.Chmod(filepath.Join(os.Getenv("XDG_RUNTIME_DIR"), "dsh-authgw", "dsh-web-url"), 0o644))
	_, out = r.check("home")
	expectLine(t, out, "launch-file-private", "失败")
}

// 本机证书要核对签发者、主机名和有效期。
// [req:access-operations#readonly-check]
func TestCheckHomeCertificates(t *testing.T) {
	r, _, _ := homeRig(t)
	certs := filepath.Join(os.Getenv("HOME"), ".config/dsh-access/certs")
	failed := func(name, want string) {
		t.Helper()
		code, out := r.check("home")
		if code != 1 {
			t.Errorf("%s 应退出 1，得到 %d", name, code)
		}
		for _, n := range serviceNames {
			expectLine(t, out, "certificate-"+n, "失败")
			if !strings.Contains(line(out, "certificate-"+n), want) {
				t.Errorf("%s 应说明「%s」：%s", name, want, line(out, "certificate-"+n))
			}
		}
	}
	right := r.ca
	other, _ := lanCA(t.TempDir(), time.Now().AddDate(12, 0, 0))
	r.ca = other
	failed("另一套 CA", "签发")
	reissue := func(ca, key, host string) {
		check(os.RemoveAll(certs))
		mustCLI(t, "certs", "issue", "--dir", certs, "--ca", ca, "--ca-key", key, "--host", host)
	}
	r.ca = right
	reissue(right, filepath.Join(filepath.Dir(right), "root-ca-key.pem"), "other.example.ts.net")
	failed("别的主机名", "主机名")
	reissue(right, filepath.Join(filepath.Dir(right), "root-ca-key.pem"), tHost)
	if code, out := r.check("home"); code != 0 {
		t.Fatalf("%d %s", code, out)
	}
	at(t, time.Now().AddDate(0, 0, 801))
	failed("过期", "已过期")
}

// [req:access-operations#readonly-check]
func TestCheckEvidence(t *testing.T) {
	old := syscall.Umask(0)
	defer syscall.Umask(old)
	r := newCheckRig(t)
	fakeNet(t, os.ErrDeadlineExceeded)
	runCommand = func(string, ...string) (string, error) { return "", nil }
	r.check("relay-host")
	r.check("relay-host") // 同一秒再查一次也不覆盖
	dir := filepath.Join(r.dir, "evidence")
	if m := must(os.Stat(dir)).Mode().Perm(); m != 0o700 {
		t.Errorf("目录 %o", m)
	}
	files := must(os.ReadDir(dir))
	if len(files) != 2 {
		t.Errorf("应有 2 份证据，得到 %d", len(files))
	}
	for _, f := range files {
		p := filepath.Join(dir, f.Name())
		if m := must(os.Stat(p)).Mode().Perm(); m != 0o600 {
			t.Errorf("文件 %o", m)
		}
		if b := read(p); !strings.Contains(b, `"at": "relay-host"`) || strings.Contains(b, tTail) || strings.Contains(b, tHost) {
			t.Errorf("证据内容不对：%s", b)
		}
	}
	if code, _ := cli("check", "--config", r.cfg, "--at", "moon", "--lan-ca", r.ca, "--out", dir); code != 2 {
		t.Error("未知位置应退出 2")
	}
}
