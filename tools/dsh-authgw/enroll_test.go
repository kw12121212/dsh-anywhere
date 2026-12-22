package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	mrand "math/rand/v2"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type bareDialer struct{ addr string }

func (d *bareDialer) dial() (net.Conn, error) { return net.Dial("tcp4", d.addr) }

func marshalKey(k any) ([]byte, error) {
	der, err := x509.MarshalPKCS8PrivateKey(k)
	return pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), err
}

type enrollOutcome struct {
	token       string
	fingerprint string // 家里终端看到的指纹
	err         error  // 设备一侧的结果
	cliErr      error  // 终端命令的结果
}

// window 发起一次登记命令，返回注册码、终端回答通道和命令结果通道。
func (r *rig) window(ctx context.Context, ssh bool, answer func(controlEvent) string) (token string, result chan error) {
	r.t.Helper()
	code, result := make(chan string, 1), make(chan error, 1)
	go func() {
		result <- controlCall(ctx, r.state, controlRequest{Op: "enroll", Label: "phone", SSH: ssh}, func(e controlEvent) string {
			switch e.Event {
			case "ready":
				code <- e.Code
			case "confirm":
				return answer(e)
			}
			return ""
		})
	}()
	select {
	case c := <-code:
		_, _, token, err := parseCode(c)
		if err != nil || len(token) != 32 {
			r.t.Fatalf("合一码 %q: %v", c, err)
		}
		return token, result
	case err := <-result:
		r.t.Fatalf("登记窗口没有打开: %v", err)
	}
	return "", nil
}

func (r *rig) enrollDevice(label, answer string) (*client, enrollOutcome) {
	r.t.Helper()
	var out enrollOutcome
	token, result := r.window(context.Background(), false, func(e controlEvent) string { out.fingerprint = e.Fingerprint; return answer })
	out.token = token
	shown := ""
	key, resp, err := requestEnrollment(context.Background(), r.enroll, "home.example", token, r.web.pool, func(fp string) { shown = fp })
	out.err, out.cliErr = err, <-result
	if shown == "" || shown != out.fingerprint {
		r.t.Errorf("两侧显示的指纹不同: %q %q", shown, out.fingerprint)
	}
	if err != nil {
		return nil, out
	}
	secret := must(base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(resp.TOTP.Secret))
	cert := must(tls.X509KeyPair([]byte(strings.Join(resp.CertChain, "")), must(marshalKey(key))))
	return &client{t: r.t, r: r, id: resp.DeviceID, secret: secret, cert: cert}, out
}

func (r *rig) enrollClosed() bool {
	c, err := net.DialTimeout("tcp4", r.enroll, time.Second)
	if err == nil {
		c.Close()
	}
	return err != nil
}

func TestEnrollThenUse(t *testing.T) {
	r := newRig(t)
	if !r.enrollClosed() {
		t.Fatal("没有登记命令时注册口不应打开")
	}
	c, x := r.enrollDevice("phone", "y")
	if x.err != nil || x.cliErr != nil {
		t.Fatalf("%v / %v", x.err, x.cliErr)
	}
	if !r.enrollClosed() {
		t.Error("登记完成后注册口没有关闭")
	}
	if len(c.secret) != totpSecretBytes || c.login(c.code()) != 200 || c.get("/api/x").status != 200 {
		t.Error("新设备应能登录并使用")
	}
	leaf := must(x509.ParseCertificate(c.cert.Certificate[0]))
	if d := leaf.NotAfter.Sub(leaf.NotBefore); d > 366*24*time.Hour || leaf.Subject.CommonName != c.id || strings.Contains(string(leaf.Raw), "phone") {
		t.Errorf("证书有效期或内容不对: %v %v", d, leaf.Subject)
	}
	if b := must(os.ReadFile(filepath.Join(r.state, exportDir, sshAllowFile))); bytes.Contains(b, []byte(fingerprint(leaf.Raw))) {
		t.Error("未加 --ssh 的设备不应获得 SSH 权限")
	}
}

func TestEnrollDeclined(t *testing.T) {
	r := newRig(t)
	for _, answer := range []string{"n", "yes", "Y ES", "-"} {
		_, x := r.enrollDevice("phone", answer)
		if x.err == nil || x.cliErr == nil {
			t.Errorf("回答 %q 应拒绝: %v / %v", answer, x.err, x.cliErr)
		}
	}
	if n := len(r.run.gw.st.list()); n != 0 {
		t.Errorf("拒绝后留下了 %d 台设备", n)
	}
	if !r.enrollClosed() {
		t.Error("拒绝后注册口没有关闭")
	}
}

func TestEnrollRejectsBadSubmissions(t *testing.T) {
	r := newRig(t)
	asked := make(chan struct{}, 9)
	release := make(chan string)
	token, result := r.window(context.Background(), false, func(controlEvent) string { asked <- struct{}{}; return <-release })
	key := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	spki := must(x509.MarshalPKIXPublicKey(&key.PublicKey))
	other := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	p384 := must(ecdsa.GenerateKey(elliptic.P384(), rand.Reader))
	spki384 := must(x509.MarshalPKIXPublicKey(&p384.PublicKey))
	sign := func(k *ecdsa.PrivateKey, tok string, s []byte) string {
		return b64(must(ecdsa.SignASN1(rand.Reader, k, proofMessage(tok, s))))
	}
	post := func(method, path string, v any) (int, string) {
		body := must(json.Marshal(v))
		c := http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: r.web.pool, ServerName: "home.example"}, DisableKeepAlives: true}}
		resp, err := c.Do(must(http.NewRequest(method, "https://"+r.enroll+path, bytes.NewReader(body))))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var e struct{ Code string }
		json.NewDecoder(resp.Body).Decode(&e)
		return resp.StatusCode, e.Code
	}
	good := enrollRequest{token, b64(spki), sign(key, token, spki)}
	for name, tc := range map[string]struct {
		method, path string
		req          enrollRequest
		status       int
	}{
		"注册码不对":    {"POST", "/enroll", enrollRequest{strings.Repeat("0", 32), good.SPKI, good.Proof}, 403},
		"注册码为空":    {"POST", "/enroll", enrollRequest{"", good.SPKI, good.Proof}, 403},
		"别人的私钥签的":  {"POST", "/enroll", enrollRequest{token, good.SPKI, sign(other, token, spki)}, 400},
		"证明没绑定注册码": {"POST", "/enroll", enrollRequest{token, good.SPKI, sign(key, "other", spki)}, 400},
		"曲线不对":     {"POST", "/enroll", enrollRequest{token, b64(spki384), sign(p384, token, spki384)}, 400},
		"方法不对":     {"GET", "/enroll", good, 404},
		"路径不对":     {"POST", "/", good, 404},
	} {
		if s, _ := post(tc.method, tc.path, tc.req); s != tc.status {
			t.Errorf("%s: %d，应为 %d", name, s, tc.status)
		}
	}
	select {
	case <-asked:
		t.Fatal("不合法的提交打扰了终端")
	default:
	}
	first := make(chan int, 1)
	go func() { s, _ := post("POST", "/enroll", good); first <- s }()
	<-asked
	if s, code := post("POST", "/enroll", good); s != 409 || code != "token_used" {
		t.Errorf("注册码第二次使用: %d %s", s, code)
	}
	// 同一时间只有一个登记窗口
	if _, err := r.control(controlRequest{Op: "enroll", Label: "x"}); err == nil {
		t.Error("应拒绝第二个登记窗口")
	}
	release <- "y"
	if s := <-first; s != 200 {
		t.Errorf("第一次提交: %d", s)
	}
	if err := <-result; err != nil {
		t.Error(err)
	}
}

func TestEnrollWindowClosesWithCommand(t *testing.T) {
	r := newRig(t)
	ctx, interrupt := context.WithCancel(context.Background())
	_, result := r.window(ctx, false, func(controlEvent) string { return "y" })
	interrupt()
	<-result
	time.Sleep(200 * time.Millisecond)
	if !r.enrollClosed() {
		t.Error("命令中断后注册口仍开着")
	}
	// 设备等待期间命令中断：设备得不到证书
	ctx, interrupt = context.WithCancel(context.Background())
	token, result := r.window(ctx, false, func(controlEvent) string { interrupt(); time.Sleep(200 * time.Millisecond); return "y" })
	if _, _, err := requestEnrollment(context.Background(), r.enroll, "home.example", token, r.web.pool, func(string) {}); err == nil {
		t.Error("命令中断后设备仍拿到了证书")
	}
	<-result
	if n := len(r.run.gw.st.list()); n != 0 {
		t.Errorf("留下了 %d 台设备", n)
	}
}

func TestEnrollRequiresHomeCertificate(t *testing.T) {
	r := newRig(t)
	token, _ := r.window(t.Context(), false, func(controlEvent) string { return "y" })
	if _, _, err := requestEnrollment(context.Background(), r.enroll, "home.example", token, newWebCA().pool, func(string) {}); err == nil || !strings.Contains(err.Error(), "证书校验失败") {
		t.Errorf("服务端证书不可信时不应提交: %v", err)
	}
}

func TestControlSocketIsPrivateAndOfflineEditsWork(t *testing.T) {
	r := newRig(t)
	if m := must(os.Stat(filepath.Join(r.state, socketFile))).Mode().Perm(); m != 0o600 {
		t.Errorf("控制 socket 权限 %o", m)
	}
	c := r.loggedIn("a", "")
	r.stop()
	if e, err := r.control(controlRequest{Op: "list"}); err != nil || len(e.Devices) != 1 || e.Devices[0].Sessions != 1 {
		t.Errorf("网关没运行时应能列出: %+v %v", e, err)
	}
	if _, err := r.control(controlRequest{Op: "enroll", Label: "x"}); err == nil {
		t.Error("网关没运行时不能登记")
	}
	if _, err := r.control(controlRequest{Op: "revoke", ID: c.id}); err != nil {
		t.Fatal(err)
	}
	r.restart()
	if x := c.get("/api/x"); x.code() != "device_revoked" {
		t.Errorf("离线吊销应在启动后生效: %+v", x)
	}
}

// 登记过程由真实命令行走一遍：终端提示、二维码、文件输出。
func TestOnboardAndEnrollCommands(t *testing.T) {
	r := newRig(t)
	pr, pw := must2(os.Pipe())
	defer pr.Close()
	var errOut bytes.Buffer
	if code := runMain([]string{"onboard", "--label", "pc", "--state", r.state}, pr, &bytes.Buffer{}, &errOut); code != exitUsage || !strings.Contains(errOut.String(), "终端") {
		t.Errorf("标准输入不是终端时应拒绝: %d %s", code, errOut.String())
	}
	pw.Close()
	outR, outW := must2(os.Pipe())
	done := make(chan int, 1)
	go func() {
		done <- cli{strings.NewReader("y\n"), outW, &errOut}.onboard([]string{"--label", "办公电脑", "--ssh", "--state", r.state})
		outW.Close()
	}()
	br := bufio.NewReader(outR)
	var token string
	var qrLines int
	for token == "" {
		line, err := br.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		if strings.HasPrefix(line, "dsh1;") {
			_, _, token, _ = parseCode(line)
		} else if strings.ContainsAny(line, "█▀▄") {
			qrLines++
		}
	}
	if qrLines < 15 {
		t.Errorf("没有画出二维码: %d 行", qrLines)
	}
	if _, _, err := requestEnrollment(context.Background(), r.enroll, "home.example", token, r.web.pool, func(string) {}); err != nil {
		t.Fatal(err)
	}
	rest := new(bytes.Buffer)
	rest.ReadFrom(br)
	if code := <-done; code != exitOK || !strings.Contains(rest.String(), "办公电脑") || !strings.Contains(rest.String(), "[y/N]") {
		t.Errorf("code=%d\n%s\n%s", code, rest, errOut.String())
	}
	if b := string(must(os.ReadFile(filepath.Join(r.state, exportDir, sshAllowFile)))); strings.Count(b, "\n") != 2 {
		t.Errorf("--ssh 应写入 SSH 名单: %q", b)
	}
	var out bytes.Buffer
	if code := runMain([]string{"device", "list", "--state", r.state}, nil, &out, &errOut); code != exitOK || !strings.Contains(out.String(), "办公电脑") {
		t.Errorf("list: %d %s", code, out.String())
	}
	id := r.run.gw.st.list()[0].ID
	out.Reset()
	if code := runMain([]string{"device", "totp-qr", id, "--state", r.state}, nil, &out, &errOut); code != exitOK || !strings.ContainsAny(out.String(), "█") {
		t.Errorf("totp-qr: %d", code)
	}
	if code := runMain([]string{"device", "revoke", id, "--state", r.state}, nil, &out, &errOut); code != exitOK {
		t.Errorf("revoke: %d %s", code, errOut.String())
	}
}

// enrollRig 把注册口放在 enroll 命令固定使用的端口上，用随机的回环地址避免互相冲突。
func enrollRig(t *testing.T) (*rig, string) {
	host := fmt.Sprintf("127.0.0.%d", 2+mrand.IntN(250))
	return newRigWith(t, func(c *serveConfig) {
		c.enroll = net.JoinHostPort(host, enrollPort)
		c.configLine = "dsh1;origin=https://home.example:18791;lan=" + host + ":18791"
	}), host
}

func enrollCLI(stdin string, args ...string) (int, string, string) {
	var out, errOut bytes.Buffer
	code := runMain(append([]string{"enroll"}, args...), strings.NewReader(stdin), &out, &errOut)
	return code, out.String(), errOut.String()
}

func dirNames(dir string) (names []string) {
	es, _ := os.ReadDir(dir)
	for _, e := range es {
		names = append(names, e.Name())
	}
	return
}

// 电脑申请证书：真实命令行，从粘贴整行到用写出的文件通过网关校验。
func TestEnrollCommand(t *testing.T) {
	r, host := enrollRig(t)
	seen := ""
	open := func(answer string) (string, chan error) {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second) // 命令没提交时不必等满 5 分钟
		t.Cleanup(cancel)
		token, result := r.window(ctx, true, func(e controlEvent) string { seen = e.Fingerprint; return answer })
		return "dsh1;origin=https://home.example:18791;lan=" + host + ":18791;enroll=" + token, result
	}
	for i, viaStdin := range []bool{false, true} {
		dir := filepath.Join(t.TempDir(), "new", "dir")
		line, result := open("y")
		arg, stdin := line, ""
		if viaStdin {
			arg, stdin = "-", line+"\n"
		}
		code, out, errOut := enrollCLI(stdin, "--code", arg, "--ca", r.caFile, "--out", dir)
		if err := <-result; code != exitOK || err != nil {
			t.Fatalf("code=%d %s %v", code, errOut, err)
		}
		if !strings.Contains(out, shortFingerprint(seen)) {
			t.Errorf("屏幕上的指纹与终端不一致: %s / %s", out, seen)
		}
		certPath, keyPath := filepath.Join(dir, "device.pem"), filepath.Join(dir, "device-key.pem")
		if m := must(os.Stat(keyPath)).Mode().Perm(); m != 0o600 {
			t.Errorf("私钥权限 %o", m)
		}
		if n := dirNames(dir); len(n) != 2 {
			t.Errorf("多出了文件: %v", n)
		}
		pair, err := tls.LoadX509KeyPair(certPath, keyPath)
		if err != nil || len(pair.Certificate) != 2 || !bytes.Equal(pair.Certificate[1], r.run.gw.ca.cert.Raw) {
			t.Fatalf("应是设备证书在前、设备 CA 在后: %v", err)
		}
		c := &client{t: t, r: r, cert: pair}
		if x := c.get("/__gw/api/status"); x.status != 200 {
			t.Errorf("写出的证书不能通过网关: %+v", x)
		}
		if b := string(must(os.ReadFile(filepath.Join(r.state, exportDir, sshAllowFile)))); strings.Count(b, fingerprint(pair.Certificate[0])) != 1 {
			t.Errorf("第 %d 台没有进入 SSH 名单: %q", i, b)
		}
		// 再来一次：不覆盖，也不消耗注册码
		before := must(os.ReadFile(keyPath))
		if code, _, errOut := enrollCLI("", "--code", line, "--ca", r.caFile, "--out", dir); code != exitFailure || !strings.Contains(errOut, "已存在") || !bytes.Equal(before, must(os.ReadFile(keyPath))) {
			t.Errorf("已有文件时应拒绝: %d %s", code, errOut)
		}
	}
	// 家里拒绝
	dir := t.TempDir()
	line, result := open("n")
	if code, _, errOut := enrollCLI("", "--code", line, "--ca", r.caFile, "--out", dir); code != exitFailure || errOut == "" || len(dirNames(dir)) != 0 {
		t.Errorf("被拒绝后: %d %s %v", code, errOut, dirNames(dir))
	}
	<-result
	// 服务端证书不可信：注册码不发出，窗口仍可用
	otherCA := filepath.Join(t.TempDir(), "other.pem")
	os.WriteFile(otherCA, certPEM(newWebCA().cert.Raw), 0o600)
	line, result = open("y")
	if code, _, errOut := enrollCLI("", "--code", line, "--ca", otherCA, "--out", dir); code != exitFailure || !strings.Contains(errOut, "证书校验失败") || len(dirNames(dir)) != 0 {
		t.Errorf("对方不可信: %d %s %v", code, errOut, dirNames(dir))
	}
	if code, _, errOut := enrollCLI("", "--code", line, "--ca", r.caFile, "--out", dir); code != exitOK {
		t.Errorf("注册码应还没被用掉: %d %s", code, errOut)
	}
	<-result
	// 只有地址、没有注册码
	empty := t.TempDir()
	noToken, _, _ := strings.Cut(line, ";enroll=")
	if code, _, errOut := enrollCLI("", "--code", noToken, "--ca", r.caFile, "--out", empty); code != exitFailure || !strings.Contains(errOut, "没有注册码") || len(dirNames(empty)) != 0 {
		t.Errorf("没有注册码: %d %s", code, errOut)
	}
}

// 对方返回的证书与本机密钥不符，或不是所附 CA 签发时，什么都不写。
func TestEnrollRejectsMismatchedCertificate(t *testing.T) {
	web := newWebCA()
	ca, stranger := must(newDeviceCA(time.Now())), must(newDeviceCA(time.Now()))
	otherKey := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	var reply func(pub *ecdsa.PublicKey) []string
	var sent []byte // 对方收到的完整提交内容
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		raw := must(io.ReadAll(q.Body))
		sent = raw
		var req enrollRequest
		json.Unmarshal(raw, &req)
		pub := must(parseDeviceKey(must(base64.StdEncoding.DecodeString(req.SPKI))))
		writeJSON(w, 200, enrollResponse{OK: true, DeviceID: "x", CertChain: reply(pub)})
	}))
	host := fmt.Sprintf("127.0.0.%d", 2+mrand.IntN(250))
	srv.Listener.Close()
	srv.Listener = must(net.Listen("tcp4", net.JoinHostPort(host, enrollPort)))
	srv.TLS = &tls.Config{Certificates: []tls.Certificate{web.leaf("home.example")}}
	srv.StartTLS()
	defer srv.Close()
	caFile := filepath.Join(t.TempDir(), "ca.pem")
	os.WriteFile(caFile, certPEM(web.cert.Raw), 0o600)
	line := "dsh1;origin=https://home.example:1;lan=" + host + ":1;enroll=" + strings.Repeat("0", 32)
	for name, tc := range map[string]struct {
		reply func(*ecdsa.PublicKey) []string
		code  int
	}{
		"正常":      {func(p *ecdsa.PublicKey) []string { return ca.chain(must(ca.issue("x", p, time.Now()))) }, exitOK},
		"别人的公钥":   {func(*ecdsa.PublicKey) []string { return ca.chain(must(ca.issue("x", &otherKey.PublicKey, time.Now()))) }, exitFailure},
		"不是所附 CA": {func(p *ecdsa.PublicKey) []string { return ca.chain(must(stranger.issue("x", p, time.Now()))) }, exitFailure},
		"没有证书":    {func(*ecdsa.PublicKey) []string { return nil }, exitFailure},
		"内容无法解析":  {func(*ecdsa.PublicKey) []string { return []string{"x", "y"} }, exitFailure},
	} {
		reply = tc.reply
		dir := t.TempDir()
		if code, _, errOut := enrollCLI("", "--code", line, "--ca", caFile, "--out", dir); code != tc.code || (code != exitOK && len(dirNames(dir)) != 0) {
			t.Errorf("%s: %d %s %v", name, code, errOut, dirNames(dir))
		}
		// 私钥不离开本机：提交内容只有三项，且不含私钥的任何常见写法
		var fields map[string]string
		if err := json.Unmarshal(sent, &fields); err != nil || len(fields) != 3 || fields["token"] == "" || fields["spki"] == "" || fields["proof"] == "" {
			t.Errorf("%s: 提交了多余内容 %q %v", name, sent, err)
		}
		if tc.code == exitOK {
			block, _ := pem.Decode(must(os.ReadFile(filepath.Join(dir, "device-key.pem"))))
			d := must(must(x509.ParsePKCS8PrivateKey(block.Bytes)).(*ecdsa.PrivateKey).Bytes())
			for _, f := range []string{fields["token"], fields["spki"], fields["proof"], string(sent)} {
				dec, _ := base64.StdEncoding.DecodeString(f)
				if bytes.Contains(dec, d) || strings.Contains(f, b64(d)) || strings.Contains(f, hex.EncodeToString(d)) {
					t.Fatal("提交内容里有私钥")
				}
			}
		}
	}
}

func TestLANPrefixFollowsInterface(t *testing.T) {
	if p := lanPrefix(netip.MustParseAddr("127.0.0.1")); p.String() != "127.0.0.0/8" {
		t.Errorf("应采用网卡自己的网段: %v", p)
	}
	if p := lanPrefix(netip.MustParseAddr("203.0.113.9")); p.String() != "203.0.113.0/24" {
		t.Errorf("找不到网卡时按 /24: %v", p)
	}
}

func must2[A, B any](a A, b B, err error) (A, B) {
	if err != nil {
		panic(err)
	}
	return a, b
}

func TestWrap(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("需要 sh")
	}
	dir := t.TempDir()
	file := filepath.Join(dir, "run", "url")
	script := `echo "before"
echo "dsh web: https://127.0.0.1:13080/?token=abc_DEF-123"
echo "GET /x?a=1&Token=zzz&b=2 done" >&2
head -c 1500000 /dev/zero | tr '\0' x; echo "token=hidden-in-long-line"
printf "no newline token=tail"
exit 7`
	var out, errOut bytes.Buffer
	code := runMain([]string{"wrap", "--launch-url", file, "--", "sh", "-c", script}, nil, &out, &errOut)
	if code != 7 {
		t.Errorf("退出码 %d", code)
	}
	want := "before\ndsh web: https://127.0.0.1:13080/?token=***\n" + redactedLongLine + "no newline token=***"
	if out.String() != want {
		t.Errorf("输出:\n%.300q", out.String())
	}
	if errOut.String() != "GET /x?a=1&Token=***&b=2 done\n" {
		t.Errorf("错误输出: %q", errOut.String())
	}
	if b := string(must(os.ReadFile(file))); b != "https://127.0.0.1:13080/?token=abc_DEF-123\n" {
		t.Errorf("文件: %q", b)
	}
	if m := must(os.Stat(file)).Mode().Perm(); m != 0o600 {
		t.Errorf("权限 %o", m)
	}
}
