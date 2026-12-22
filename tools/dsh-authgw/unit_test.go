package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// RFC 6238 附录 B 的 SHA-1 向量（取 8 位结果的后 6 位）。
func TestTOTPVectors(t *testing.T) {
	secret := []byte("12345678901234567890")
	for ts, want := range map[int64]string{59: "287082", 1111111109: "081804", 1111111111: "050471", 1234567890: "005924", 2000000000: "279037", 20000000000: "353130"} {
		if got := totpCode(secret, totpStep(time.Unix(ts, 0))); got != want {
			t.Errorf("t=%d: %s，应为 %s", ts, got, want)
		}
	}
}

func TestTOTPWindow(t *testing.T) {
	secret, now := []byte("12345678901234567890"), time.Unix(3000000, 0)
	cur := totpStep(now)
	for off, want := range map[int64]totpResult{-2: totpWrong, -1: totpOK, 0: totpOK, 1: totpOK, 2: totpWrong} {
		if res, step := checkTOTP(secret, totpCode(secret, cur+off), now, 0); res != want || (want == totpOK && step != cur+off) {
			t.Errorf("偏移 %d: %v %d", off, res, step)
		}
	}
	if res, _ := checkTOTP(secret, totpCode(secret, cur), now, cur); res != totpReplay {
		t.Errorf("用过的码应判为重复使用: %v", res)
	}
	if res, _ := checkTOTP(secret, totpCode(secret, cur-1), now, cur); res != totpReplay {
		t.Errorf("更早的码应判为重复使用: %v", res)
	}
}

func TestThrottleSchedule(t *testing.T) {
	th, now := newThrottle(deviceLocks...), time.Unix(1000, 0)
	for i, want := range []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, time.Hour, time.Hour} {
		for n := range failLimit {
			if locked := th.fail("a", now); locked != (n == failLimit-1) {
				t.Fatalf("第 %d 轮第 %d 次: locked=%v", i, n, locked)
			}
		}
		if got := th.wait("a", now); got != want {
			t.Fatalf("第 %d 轮锁定 %v，应为 %v", i, got, want)
		}
		if th.wait("b", now) != 0 {
			t.Fatal("影响了其他键")
		}
		now = now.Add(want)
		if th.wait("a", now) != 0 {
			t.Fatal("到期后仍锁定")
		}
	}
	th.reset("a")
	for range failLimit {
		th.fail("a", now)
	}
	if th.wait("a", now) != time.Minute {
		t.Error("成功后应从头计算")
	}
	// 分散在窗口外的失败不累计
	for range 20 {
		now = now.Add(failWindow / (failLimit - 1))
		if th.fail("c", now) {
			t.Fatal("窗口外的失败被累计")
		}
	}
}

// 来源再多，表也不会超过上限；正在锁定的键最后才淘汰。
func TestThrottleIsBounded(t *testing.T) {
	th, now := newThrottle(ipLock), time.Unix(1000, 0)
	for range failLimit {
		th.fail("locked", now)
	}
	for i := range 2 * maxThrottle {
		th.fail(fmt.Sprint(i), now)
	}
	if len(th.m) > maxThrottle || th.wait("locked", now) == 0 {
		t.Errorf("条目 %d，锁定剩余 %v", len(th.m), th.wait("locked", now))
	}
}

func TestProxyHeader(t *testing.T) {
	good := proxyHeaderBytes("203.0.113.7:4000")
	r := bytes.NewReader(append(bytes.Clone(good), "REST"...))
	got, err := readProxyHeader(r)
	rest, _ := io.ReadAll(r)
	if err != nil || got.String() != "203.0.113.7:4000" || string(rest) != "REST" {
		t.Fatalf("%v %v %q", got, err, rest)
	}
	withTLV := append(bytes.Clone(good), 3, 0, 1, 9)
	binary.BigEndian.PutUint16(withTLV[14:], 16)
	if got, err := readProxyHeader(bytes.NewReader(withTLV)); err != nil || got.Port() != 4000 {
		t.Errorf("带附加字段: %v %v", got, err)
	}
	mut := func(i int, v byte) []byte { b := bytes.Clone(good); b[i] = v; return b }
	for name, b := range map[string][]byte{
		"签名不对": mut(0, 'X'), "LOCAL 命令": mut(12, 0x20), "UDP": mut(13, 0x12), "未知地址族": mut(13, 0), "长度太短": mut(15, 11),
		"长度过大": mut(14, 0xff), "截断": good[:20], "TLS 握手": {0x16, 3, 1, 2, 0, 1, 0, 1, 0xfc, 3, 3, 0, 0, 0, 0, 0}, "v1 文本": []byte("PROXY TCP4 1.2.3.4 5.6.7.8 1 2\r\n"),
	} {
		if _, err := readProxyHeader(bytes.NewReader(b)); err == nil {
			t.Errorf("%s: 应拒绝", name)
		}
	}
}

func TestJudgePath(t *testing.T) {
	for uri, want := range map[string]pathVerdict{
		"/": pathProxy, "/?a=token": pathProxy, "/index.html?token=x": pathProxy, "/api/bot/workspace-media?token=abc&download=1": pathProxy,
		"/connections": pathProxy, "/api/connect": pathProxy, "/a..b/c": pathProxy, "/a//b": pathProxy, "/__gwx": pathProxy, "/%25%32%65%25%32%65/x": pathProxy,
		"/?token=x": pathBlocked, "/?TOKEN=x": pathBlocked, "/?%74oken=x": pathBlocked, "/?a=1&token": pathBlocked, "/?a=%zz&token=x": pathBlocked, "/?a;b&token=x": pathBlocked,
		"/connect": pathBlocked, "/connect/": pathBlocked, "/connect?token=x": pathBlocked, "/CONNECT": pathBlocked, "/%63onnect": pathBlocked, "/connect/x": pathBlocked,
		"/__gw": pathOwn, "/__gw/": pathOwn, "/__GW/api/login": pathOwn, "/%5f%5fgw/x": pathOwn,
		"//connect": pathInvalid, "//evil/?token=x": pathInvalid, "/./connect": pathInvalid, "/x/../connect": pathInvalid, "/x/%2e%2E/connect": pathInvalid, "/x/.%2e/connect": pathInvalid, "/%2e/": pathInvalid, `/x\..\connect`: pathInvalid, "/..": pathInvalid,
	} {
		u, err := url.ParseRequestURI(uri)
		if err != nil {
			t.Fatalf("%s: %v", uri, err)
		}
		if got := judgePath(u); got != want {
			t.Errorf("%s: %v，应为 %v", uri, got, want)
		}
	}
}

func TestSafeNext(t *testing.T) {
	for in, want := range map[string]string{"/chat?a=1": "/chat?a=1", "": "/", "https://evil.example/": "/", "//evil.example": "/", `/\evil.example`: "/", "/__gw/login": "/", "javascript:alert(1)": "/", "/?token=x": "/"} {
		if got := safeNext(in); got != want {
			t.Errorf("%q -> %q，应为 %q", in, got, want)
		}
	}
}

func TestParseCode(t *testing.T) {
	lan, origin, token, err := parseCode("dsh1;origin=https://home.example:18791;lan=192.168.0.122:18791;relay=203.0.113.9:18791;enroll=abc\n")
	if err != nil || lan != "192.168.0.122" || origin != "home.example" || token != "abc" {
		t.Fatalf("%q %q %q %v", lan, origin, token, err)
	}
	for _, s := range []string{"", "dsh2;origin=https://a:1;lan=b:1", "dsh1;origin=http://a:1;lan=b:1", "dsh1;origin=https://a:1", "dsh1;origin=https://a:1;lan=b:1;lan=c:1", "dsh1;origin=https://a:1;lan="} {
		if _, _, _, err := parseCode(s); err == nil {
			t.Errorf("%q 应被拒绝", s)
		}
	}
}

func TestStateFilesArePrivateAndFailClosed(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "s")
	if err := initState(dir, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := initState(dir, time.Now()); err == nil {
		t.Error("重复初始化应报错")
	}
	st := must(openStore(dir, time.Now))
	if err := st.export(); err != nil {
		t.Fatal(err)
	}
	for p, want := range map[string]os.FileMode{"": 0o700, exportDir: 0o700, stateFile: 0o600, caKeyFile: 0o600, exportDir + "/" + sshAllowFile: 0o600, exportDir + "/" + devicesFile: 0o600} {
		if m := must(os.Stat(filepath.Join(dir, p))).Mode().Perm(); m != want {
			t.Errorf("%q 权限 %o，应为 %o", p, m, want)
		}
	}
	keyPath := filepath.Join(dir, caKeyFile)
	os.Chmod(keyPath, 0o644)
	if _, err := loadDeviceCA(filepath.Join(dir, caCertFile), keyPath); err == nil || !strings.Contains(err.Error(), "权限") {
		t.Errorf("设备 CA 私钥权限过宽应拒绝: %v", err)
	}
	os.Chmod(keyPath, 0o600)
	os.Chmod(dir, 0o755)
	if _, err := openStore(dir, time.Now); err == nil || !strings.Contains(err.Error(), "权限") {
		t.Errorf("状态目录权限过宽应拒绝: %v", err)
	}
	os.Chmod(dir, 0o700)
	path := filepath.Join(dir, stateFile)
	os.Chmod(path, 0o644)
	if _, err := openStore(dir, time.Now); err == nil {
		t.Error("权限过宽应拒绝启动")
	}
	os.Chmod(path, 0o600)
	os.WriteFile(path, []byte(`{"schema":1,"devi`), 0o600)
	if _, err := openStore(dir, time.Now); err == nil {
		t.Error("状态损坏应拒绝启动，不能当作空状态")
	}
	os.Remove(path)
	if _, err := openStore(dir, time.Now); err == nil || !strings.Contains(err.Error(), "init") {
		t.Errorf("状态缺失应提示先初始化: %v", err)
	}
}

func TestSessionsPerDeviceAreBounded(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "s")
	initState(dir, time.Now())
	now := time.Now()
	st := must(openStore(dir, func() time.Time { return now }))
	secret := newTOTPSecret()
	st.addDevice(device{ID: "a", TOTPSecret: secret, Certs: []deviceCert{{"fp", now.Add(time.Hour)}}})
	var tokens []string
	for range maxSessionsPerDev + 3 {
		now = now.Add(totpPeriod * time.Second)
		tok, res, err := st.login("a", totpCode(secret, totpStep(now)))
		if res != totpOK || err != nil {
			t.Fatal(res, err)
		}
		tokens = append(tokens, tok)
	}
	if n := len(st.data.Sessions); n != maxSessionsPerDev {
		t.Errorf("会话数 %d", n)
	}
	if _, ok := st.session(tokens[0], "a"); ok {
		t.Error("最旧的会话应被淘汰")
	}
	if _, ok := st.session(tokens[len(tokens)-1], "a"); !ok {
		t.Error("最新的会话应有效")
	}
	if b := must(os.ReadFile(filepath.Join(dir, stateFile))); bytes.Contains(b, []byte(tokens[len(tokens)-1])) {
		t.Error("状态文件里存了会话明文")
	}
}

func FuzzProxyHeader(f *testing.F) {
	f.Add(proxyHeaderBytes("203.0.113.7:4000"))
	f.Fuzz(func(t *testing.T, b []byte) {
		got, err := readProxyHeader(bytes.NewReader(b))
		if err == nil && (!got.IsValid() || !bytes.HasPrefix(b, proxySignature) || got.Addr() == (netip.Addr{})) {
			t.Fatalf("接受了不合法的头 %x -> %v", b, got)
		}
	})
}

// FuzzPathPolicy：凡放行给 dsh 的路径，按 WHATWG 规则规范化后都不得是 /connect 或带 token 的根路径。
func FuzzPathPolicy(f *testing.F) {
	for _, s := range []string{"/x/%2e%2e/connect", "/?a&%54oken=1", `/\connect`, "//connect", "/a/./b?token=1"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, s string) {
		u, err := url.ParseRequestURI(s)
		if err != nil || judgePath(u) != pathProxy {
			return
		}
		raw := strings.ReplaceAll(u.EscapedPath(), `\`, "/")
		if strings.HasPrefix(raw, "//") {
			t.Fatalf("放行了会被当作主机名的路径 %q", s)
		}
		var out []string
		for seg := range strings.SplitSeq(strings.TrimPrefix(raw, "/"), "/") {
			switch strings.ReplaceAll(strings.ToLower(seg), "%2e", ".") {
			case ".":
			case "..":
				out = out[:max(0, len(out)-1)]
			default:
				out = append(out, seg)
			}
		}
		path := "/" + strings.Join(out, "/")
		q, _ := url.ParseQuery(u.RawQuery)
		if path == "/connect" || (path == "/" && q.Has("token")) {
			t.Fatalf("放行了 %q（规范化后 %q）", s, path)
		}
	})
}
