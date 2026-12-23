package main

import (
	"crypto/ecdsa"
	"crypto/tls"
	"crypto/x509"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var leafNames = []string{"gateway", "discovery", "ssh"}

func issued(t *testing.T) (dir, ca, key string) {
	d := t.TempDir()
	ca, key = lanCA(d, time.Now().AddDate(12, 0, 0))
	dir = filepath.Join(d, "certs")
	mustCLI(t, "certs", "issue", "--dir", dir, "--ca", ca, "--ca-key", key, "--host", tHost)
	return
}

// [req:access-operations#service-certificates]
func TestCertsIssue(t *testing.T) {
	dir, ca, _ := issued(t)
	pool := x509.NewCertPool()
	pool.AddCert(parseCert(ca))
	keys := map[string]bool{}
	for _, n := range leafNames {
		c := parseCert(filepath.Join(dir, n+".pem"))
		if _, err := c.Verify(x509.VerifyOptions{Roots: pool, DNSName: tHost, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}); err != nil {
			t.Errorf("%s: %v", n, err)
		}
		if life := c.NotAfter.Sub(c.NotBefore); life > 800*24*time.Hour || life < 700*24*time.Hour {
			t.Errorf("%s 有效期 %v", n, life)
		}
		pub := c.PublicKey.(*ecdsa.PublicKey)
		keys[pub.X.String()] = true
		k := filepath.Join(dir, n+"-key.pem")
		if m := must(os.Stat(k)).Mode().Perm(); m != 0o600 {
			t.Errorf("%s 私钥权限 %o", n, m)
		}
		if _, err := tls.LoadX509KeyPair(filepath.Join(dir, n+".pem"), k); err != nil {
			t.Errorf("%s 不配对: %v", n, err)
		}
	}
	if len(keys) != 3 {
		t.Errorf("应有三把不同私钥，得到 %d", len(keys))
	}
	if m := must(os.Stat(dir)).Mode().Perm(); m != 0o700 {
		t.Errorf("目录权限 %o", m)
	}
}

// [req:access-operations#service-certificates]
func TestCertsRenewDue(t *testing.T) {
	d := t.TempDir()
	ca, key := lanCA(d, time.Now().AddDate(12, 0, 0))
	dir := filepath.Join(d, "certs")
	old, fresh := filepath.Join(d, "old"), filepath.Join(d, "fresh")
	at(t, time.Now().AddDate(0, 0, -720)) // 剩余约 80 天
	mustCLI(t, "certs", "issue", "--dir", old, "--ca", ca, "--ca-key", key, "--host", tHost)
	at(t, time.Now().AddDate(0, 0, -700)) // 剩余约 100 天
	mustCLI(t, "certs", "issue", "--dir", fresh, "--ca", ca, "--ca-key", key, "--host", tHost)
	check(os.Rename(fresh, dir))
	for _, f := range []string{"gateway.pem", "gateway-key.pem"} {
		check(os.WriteFile(filepath.Join(dir, f), []byte(read(filepath.Join(old, f))), 0o600))
	}
	before := tree(dir)
	at(t, time.Now())
	mustCLI(t, "certs", "renew", "--dir", dir, "--ca", ca, "--ca-key", key)
	after := tree(dir)
	for f := range before {
		if changed := before[f] != after[f]; changed != (f == "gateway.pem") {
			t.Errorf("%s 变化=%v", f, changed)
		}
	}
	c := parseCert(filepath.Join(dir, "gateway.pem"))
	if time.Until(c.NotAfter) < 700*24*time.Hour || c.VerifyHostname(tHost) != nil {
		t.Errorf("续期结果不对: %v", c.NotAfter)
	}
	if _, err := tls.LoadX509KeyPair(filepath.Join(dir, "gateway.pem"), filepath.Join(dir, "gateway-key.pem")); err != nil {
		t.Error(err)
	}
	mustCLI(t, "certs", "renew", "--dir", dir, "--ca", ca, "--ca-key", key)
	if !maps.Equal(after, tree(dir)) {
		t.Error("未到期时再次续期不应改文件")
	}
}

// [req:access-operations#service-certificates]
func TestCertsRejectBadCA(t *testing.T) {
	dir, ca, key := issued(t)
	before := tree(dir)
	other := t.TempDir()
	_, wrongKey := lanCA(other, time.Now().AddDate(12, 0, 0))
	soon := t.TempDir()
	shortCA, shortKey := lanCA(soon, time.Now().AddDate(0, 0, 1000)) // 750 天后仍有效，但不够再签 800 天
	at(t, time.Now().AddDate(0, 0, 750))
	for name, a := range map[string][2]string{"不是一对": {ca, wrongKey}, "CA 快到期": {shortCA, shortKey}} {
		if code, out := cli("certs", "renew", "--dir", dir, "--ca", a[0], "--ca-key", a[1]); code != 1 || !strings.Contains(out, "CA") {
			t.Errorf("%s: 退出 %d %s", name, code, out)
		}
		fresh := filepath.Join(t.TempDir(), "new")
		if code, _ := cli("certs", "issue", "--dir", fresh, "--ca", a[0], "--ca-key", a[1], "--host", tHost); code != 1 {
			t.Errorf("%s: issue 应失败", name)
		}
		if _, err := os.Stat(fresh); err == nil && len(tree(fresh)) > 0 {
			t.Errorf("%s: 留下了文件", name)
		}
	}
	if !maps.Equal(before, tree(dir)) {
		t.Error("失败时改动了原文件")
	}
	_ = key
}

// [req:access-operations#service-certificates]
func TestCertsKeepExisting(t *testing.T) {
	dir, ca, key := issued(t)
	before := tree(dir)
	if code, _ := cli("certs", "issue", "--dir", dir, "--ca", ca, "--ca-key", key, "--host", tHost); code != 1 {
		t.Error("已有证书时应拒绝")
	}
	if !maps.Equal(before, tree(dir)) {
		t.Error("覆盖了原证书")
	}
}

// [req:access-operations#renewal-timer]
func TestCertsStatus(t *testing.T) {
	dir, ca, _ := issued(t)
	status := func(ca, host string) (int, string) {
		return cli("certs", "status", "--dir", dir, "--ca", ca, "--host", host)
	}
	if code, out := status(ca, tHost); code != 0 || strings.Count(out, "正常") != 3 {
		t.Errorf("退出 %d %s", code, out)
	}
	other, _ := lanCA(t.TempDir(), time.Now().AddDate(12, 0, 0))
	if code, out := status(other, tHost); code != 1 || strings.Contains(out, "正常") {
		t.Errorf("另一套 CA：退出 %d %s", code, out)
	}
	if code, out := status(ca, "other.example.ts.net"); code != 1 || strings.Contains(out, "正常") {
		t.Errorf("别的主机名：退出 %d %s", code, out)
	}
	at(t, time.Now().AddDate(0, 0, 780)) // 剩 20 天：定时器早该续了
	if code, out := status(ca, tHost); code != 1 || !strings.Contains(out, "该续期") {
		t.Errorf("退出 %d %s", code, out)
	}
	at(t, time.Now())
	check(os.Chmod(filepath.Join(dir, "ssh-key.pem"), 0o644))
	if code, _ := status(ca, tHost); code != 1 {
		t.Error("私钥对别人可读时应失败")
	}
}

// [req:access-operations#backup-root]
func TestRootsBundle(t *testing.T) {
	d := t.TempDir()
	ca, key := lanCA(d, time.Now().AddDate(12, 0, 0))
	off, out := filepath.Join(d, "offline"), filepath.Join(d, "home-roots.pem")
	mustCLI(t, "roots", "backup", "--dir", off)
	b := parseCert(filepath.Join(off, "backup-root.pem"))
	if !b.IsCA || b.KeyUsage&x509.KeyUsageCertSign == 0 || b.CheckSignatureFrom(b) != nil {
		t.Error("备用根不是可用的 CA")
	}
	if m := must(os.Stat(filepath.Join(off, "backup-root-key.pem"))).Mode().Perm(); m != 0o600 {
		t.Errorf("私钥权限 %o", m)
	}
	mustCLI(t, "roots", "bundle", "--root", ca, "--backup", filepath.Join(off, "backup-root.pem"), "--out", out)
	text := read(out)
	if strings.Count(text, "BEGIN CERTIFICATE") != 2 || strings.Contains(text, "PRIVATE KEY") {
		t.Error(text)
	}
	os.Remove(out)
	leafDir, _, _ := issued(t)
	for name, bad := range map[string]string{"私钥": key, "叶证书": filepath.Join(leafDir, "gateway.pem"), "同一张": ca} {
		if code, _ := cli("roots", "bundle", "--root", ca, "--backup", bad, "--out", out); code != 1 {
			t.Errorf("%s 应拒绝", name)
		}
		if _, err := os.Stat(out); err == nil {
			t.Errorf("%s 时写出了文件", name)
		}
	}
}

// [req:access-operations#backup-root]
func TestRootsKeepExisting(t *testing.T) {
	off := filepath.Join(t.TempDir(), "offline")
	mustCLI(t, "roots", "backup", "--dir", off)
	before := tree(off)
	if code, _ := cli("roots", "backup", "--dir", off); code != 1 {
		t.Error("应拒绝覆盖")
	}
	if !maps.Equal(before, tree(off)) {
		t.Error("备用根被改动")
	}
}
