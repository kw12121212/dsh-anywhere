package main

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const fakeBanner = "SSH-2.0-FakeHome\r\n"

type sshRig struct {
	*rig
	webCA, devCA keyPair
	webCAFile    string
	allow        string
	hits         *atomic.Int32
}

func newSSHRig(t *testing.T) *sshRig {
	lim := defaultLimits()
	lim[serviceSSH] = limits{Total: 100, PerIP: 100, Rate: 1000, Burst: 1000}
	s := &sshRig{rig: newRig(t, lim), webCA: must(newCA("web CA")), devCA: must(newCA("device CA")), allow: filepath.Join(t.TempDir(), "ssh-allow")}
	s.webCAFile, _ = savePair(t, s.webCA, "web-ca")
	cert, key := savePair(t, must(newLeaf(s.webCA, "gw", x509.ExtKeyUsageServerAuth, nil, []string{"home.example"}, time.Hour)), "gw")
	var addr string
	addr, s.hits = target(t, func(c *net.TCPConn) {
		fmt.Fprint(c, fakeBanner)
		io.Copy(c, c)
	})
	pool := x509.NewCertPool()
	pool.AddCert(s.devCA.cert)
	s.startAgent(map[byte]string{serviceSSH: addr}, &sshGate{certFile: cert, keyFile: key, deviceCAs: pool, allowFile: s.allow, recheck: 50 * time.Millisecond, handshake: time.Second})
	return s
}

func (s *sshRig) device(ca keyPair, validity time.Duration) (conf *tls.Config, fp string) {
	p := must(newLeaf(ca, "laptop", x509.ExtKeyUsageClientAuth, nil, nil, validity))
	cert, key := savePair(s.t, p, "device")
	return must(clientSideTLS(s.webCAFile, cert, key, "home.example", sshALPN)), fingerprint(p.cert)
}

func (s *sshRig) setAllow(content string) {
	if err := os.WriteFile(s.allow, []byte(content), 0o600); err != nil {
		s.t.Fatal(err)
	}
}

// try 用 connect 连一次并立刻结束输入，返回收到的内容。
func (s *sshRig) try(conf *tls.Config) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var out strings.Builder
	err := connect(ctx, s.data[serviceSSH], conf, strings.NewReader("hi"), &out)
	return out.String(), err
}

func TestSSHAllowedDevice(t *testing.T) {
	s := newSSHRig(t)
	conf, fp := s.device(s.devCA, time.Hour)
	s.setAllow("# laptop\n" + strings.ToUpper(fp) + "\n")
	got, err := s.try(conf)
	if err != nil || got != fakeBanner+"hi" { // sshd 不应收到 PROXY 头，否则会被回显出来
		t.Fatalf("got=%q err=%v", got, err)
	}
}

func TestSSHRefusals(t *testing.T) {
	s := newSSHRig(t)
	good, fp := s.device(s.devCA, time.Hour)
	expired, expiredFP := s.device(s.devCA, time.Minute)
	foreign, foreignFP := s.device(must(newCA("other")), time.Hour)
	noCert := good.Clone()
	noCert.Certificates = nil
	for _, tc := range []struct {
		name  string
		conf  *tls.Config
		allow *string
	}{
		{"允许文件缺失", good, nil},
		{"允许文件为空", good, new("")},
		{"指纹不在文件", good, new(strings.Repeat("00", 32) + "\n")},
		{"文件有坏行", good, new(fp + "\nnot-a-fingerprint\n")},
		{"无证书", noCert, new(fp + "\n")},
		{"已过期", expired, new(expiredFP + "\n")},
		{"别的 CA", foreign, new(foreignFP + "\n")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			os.Remove(s.allow)
			if tc.allow != nil {
				s.setAllow(*tc.allow)
			}
			if got, err := s.try(tc.conf); err == nil || got != "" {
				t.Fatalf("应被拒绝：got=%q err=%v", got, err)
			}
		})
	}
	t.Run("直接用 SSH 连", func(t *testing.T) {
		s.setAllow(fp + "\n")
		c := dial(t, s.data[serviceSSH])
		fmt.Fprint(c, "SSH-2.0-OpenSSH_9.6\r\n")
		if got, _ := io.ReadAll(c); strings.Contains(string(got), "SSH-") {
			t.Fatalf("泄露了 sshd 横幅: %q", got)
		}
	})
	if n := s.hits.Load(); n != 0 {
		t.Fatalf("被拒的来访仍然连到了 sshd，共 %d 次", n)
	}
}

// 用默认的 ssh 限额：静默连接占满单 IP 名额时只影响 ssh，且会在握手时限后让出。
func TestSilentSSHVisitorsOnlyBlockSSHBriefly(t *testing.T) {
	r := newRig(t, nil)
	echo, _ := target(t, func(c *net.TCPConn) { parseProxyV2(t, c); io.Copy(c, c) })
	cert, key := savePair(t, must(newLeaf(r.ca, "gw", x509.ExtKeyUsageServerAuth, nil, []string{"home.example"}, time.Hour)), "gw")
	r.startAgent(map[byte]string{serviceDsh: echo, serviceSSH: "127.0.0.1:1"}, &sshGate{
		certFile: cert, keyFile: key, deviceCAs: x509.NewCertPool(), allowFile: "none", recheck: time.Second, handshake: time.Second})
	var silent []*net.TCPConn
	for range services[2].limits.PerIP {
		silent = append(silent, dial(t, r.data[serviceSSH]))
	}
	active := func() int {
		l := r.srv.limiters[serviceSSH]
		l.mu.Lock()
		defer l.mu.Unlock()
		return l.active
	}
	eventually(t, "ssh 名额占满", func() bool { return active() == len(silent) })
	closedFast(t, r.data[serviceSSH])
	c := dial(t, r.data[serviceDsh])
	fmt.Fprint(c, "ping")
	b := make([]byte, 4)
	if _, err := io.ReadFull(c, b); err != nil || string(b) != "ping" {
		t.Fatalf("ssh 占满影响了 dsh: %q %v", b, err)
	}
	for _, c := range silent {
		c.SetReadDeadline(time.Now().Add(3 * time.Second))
		if _, err := c.Read(b); err != io.EOF {
			t.Fatalf("静默连接没有在握手时限后关闭: %v", err)
		}
		c.Close()
	}
	eventually(t, "ssh 名额让出", func() bool { return active() == 0 })
}

func TestSSHRevocation(t *testing.T) {
	s := newSSHRig(t)
	conf, fp := s.device(s.devCA, time.Hour)
	conf.ClientSessionCache = tls.NewLRUClientSessionCache(4) // 会话恢复不得绕过吊销
	s.setAllow(fp + "\n")
	c := tls.Client(dial(t, s.data[serviceSSH]), conf)
	br := bufio.NewReader(c)
	if line, err := br.ReadString('\n'); err != nil || line != fakeBanner {
		t.Fatalf("line=%q err=%v", line, err)
	}
	s.setAllow("")
	c.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, err := br.ReadByte(); err == nil || os.IsTimeout(err) {
		t.Fatalf("吊销后会话没有断开: %v", err)
	}
	before := s.hits.Load()
	if got, err := s.try(conf); err == nil || got != "" || s.hits.Load() != before {
		t.Fatalf("吊销后仍能重连：got=%q err=%v", got, err)
	}
}

func TestConnectRejectsImpostor(t *testing.T) {
	s := newSSHRig(t)
	conf, fp := s.device(s.devCA, time.Hour)
	s.setAllow(fp + "\n")
	conf.ServerName = "someone-else.example"
	if _, err := s.try(conf); err == nil || !strings.Contains(err.Error(), "证书校验失败") {
		t.Fatalf("主机名不符时应明确报错: %v", err)
	}
}

// 允许列表必须在会话恢复时也生效：这里直接打开会话票据，只检验 VerifyConnection 这一层。
func TestAllowListSurvivesSessionResumption(t *testing.T) {
	ca := must(newCA("ca"))
	caFile, _ := savePair(t, ca, "ca")
	sc, sk := savePair(t, must(newLeaf(ca, "srv", x509.ExtKeyUsageServerAuth, nil, []string{"srv.example"}, time.Hour)), "srv")
	cc, ck := savePair(t, must(newLeaf(ca, "dev", x509.ExtKeyUsageClientAuth, nil, nil, time.Hour)), "dev")
	var revoked atomic.Bool
	conf := serverSideTLS(sc, sk, must(loadPool(caFile)), "x", func(*x509.Certificate) error {
		if revoked.Load() {
			return errNotAllowed
		}
		return nil
	})
	if !conf.SessionTicketsDisabled {
		t.Error("生产配置应关闭会话票据")
	}
	conf.SessionTicketsDisabled = false
	ln := must(tls.Listen("tcp4", "127.0.0.1:0", conf))
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() { defer c.Close(); fmt.Fprint(c, "ok"); io.Copy(io.Discard, c) }()
		}
	}()
	client := must(clientSideTLS(caFile, cc, ck, "srv.example", "x"))
	client.ClientSessionCache = tls.NewLRUClientSessionCache(4)
	once := func() (string, bool) {
		c := tls.Client(dial(t, ln.Addr().String()), client)
		b := make([]byte, 2)
		n, _ := io.ReadFull(c, b)
		defer c.Close()
		return string(b[:n]), c.ConnectionState().DidResume
	}
	once()
	if got, resumed := once(); got != "ok" || !resumed {
		t.Fatalf("前提不成立：未发生会话恢复 got=%q resumed=%v", got, resumed)
	}
	revoked.Store(true)
	if got, _ := once(); got != "" {
		t.Fatal("吊销后仍可经会话恢复收到数据")
	}
}
