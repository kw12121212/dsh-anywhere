package main

import (
	"bufio"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	pass       = "通过"
	fail       = "失败"
	unverified = "未验证"
)

type result struct {
	ID      string `json:"id"`
	Verdict string `json:"verdict"`
	Note    string `json:"note"` // 只用固定文字：不含地址、日志原文、错误原文
}

type checker struct {
	s       site
	ca      *x509.Certificate
	roots   *x509.CertPool
	results []result
}

func (c *checker) add(id string, ok bool, good, bad string) {
	if ok {
		c.results = append(c.results, result{id, pass, good})
	} else {
		c.results = append(c.results, result{id, fail, bad})
	}
}

func (c *checker) skip(id, why string) { c.results = append(c.results, result{id, unverified, why}) }

func checkCmd(f map[string]string, _ io.Reader, out io.Writer) error {
	run, ok := map[string]func(*checker){"home": (*checker).home, "lan": (*checker).lan, "public": (*checker).public, "relay-host": (*checker).relayHost}[f["at"]]
	if !ok {
		return errUsage("--at 只能是 home、lan、public 或 relay-host")
	}
	s, err := loadSite(f["config"])
	if err != nil {
		return err
	}
	ca, err := readCert(f["lan-ca"])
	if err != nil {
		return err
	}
	c := &checker{s: s, ca: ca, roots: x509.NewCertPool()}
	c.roots.AddCert(ca)
	run(c)
	count := map[string]int{}
	for _, r := range c.results {
		count[r.Verdict]++
		fmt.Fprintf(out, "%s %s  %s\n", r.Verdict, r.ID, r.Note)
	}
	path, err := writeEvidence(f["out"], f["at"], c.results)
	if err != nil {
		return err
	}
	fmt.Fprintf(out, "通过 %d，失败 %d，未验证 %d；证据 %s\n", count[pass], count[fail], count[unverified], path)
	if count[fail] > 0 {
		return errors.New("检查未通过")
	}
	return nil
}

func writeEvidence(dir, at string, results []result) (string, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return "", err
	}
	now := nowFunc()
	b, err := json.MarshalIndent(struct {
		At      string    `json:"at"`
		Time    time.Time `json:"time"`
		Results []result  `json:"results"`
	}{at, now, results}, "", "  ")
	if err != nil {
		return "", err
	}
	for i := 0; ; i++ {
		path := filepath.Join(dir, fmt.Sprintf("%s-%s-%d.json", at, now.Format("20060102-150405"), i))
		w, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		_, err = w.Write(append(b, '\n'))
		return path, errors.Join(err, w.Close())
	}
}

func addr(ip string, port int) string { return net.JoinHostPort(ip, strconv.Itoa(port)) }

type probe struct {
	connected bool // TCP 连上了
	ours      bool // 对方出示了由 LAN CA 签发、主机名正确的证书
	data      int  // 没有设备证书时收到的应用数据字节数
}

// tlsProbe 不带客户端证书连接并发一个请求。TLS 1.3 下服务端的拒绝在握手之后才到，所以要再读一次。
func (c *checker) tlsProbe(address string) (p probe) {
	conn, err := dialTCP(address)
	if err != nil {
		return
	}
	defer conn.Close()
	p.connected = true
	_ = conn.SetDeadline(time.Now().Add(2 * dialTimeout))
	t := tls.Client(conn, &tls.Config{ServerName: c.s.Host, RootCAs: c.roots, MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"},
		VerifyConnection: func(tls.ConnectionState) error { p.ours = true; return nil }})
	if t.Handshake() != nil {
		return
	}
	fmt.Fprintf(t, "GET / HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n", c.s.Host)
	p.data, _ = io.ReadFull(t, make([]byte, 1))
	return
}

// rawProbe 连上后只听不说，返回收到的明文字节数。
func rawProbe(address string) (connected bool, n int) {
	conn, err := dialTCP(address)
	if err != nil {
		return false, 0
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(dialTimeout))
	n, _ = io.ReadFull(conn, make([]byte, 1))
	return true, n
}

// get 返回状态码；0 表示没有得到响应。
func (c *checker) get(address, path string, secure bool) int {
	conn, err := dialTCP(address)
	if err != nil {
		return 0
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(2 * dialTimeout))
	if secure {
		conn = tls.Client(conn, &tls.Config{ServerName: c.s.Host, RootCAs: c.roots, MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"}})
	}
	req, err := http.NewRequest(http.MethodGet, "http://"+c.s.Host+path, nil)
	if err != nil {
		return 0
	}
	req.Close = true
	if req.Write(conn) != nil {
		return 0
	}
	res, err := http.ReadResponse(bufio.NewReader(conn), req)
	if err != nil {
		return 0
	}
	res.Body.Close()
	return res.StatusCode
}

func (c *checker) gated(id, address string) {
	p := c.tlsProbe(address)
	switch {
	case !p.connected:
		c.add(id, false, "", "连不上")
	case !p.ours:
		c.add(id, false, "", "对方没有出示家里的证书；可能没有接到家里，或不是 TLS")
	default:
		c.add(id, p.data == 0, "确实是家里的服务，没有设备证书拿不到数据", "没有设备证书也收到了数据")
	}
}

func (c *checker) public() {
	c.gated("public-13080", addr(c.s.RelayIP, 13080))
	c.gated("public-18791", addr(c.s.RelayIP, 18791))
	if up, n := rawProbe(addr(c.s.RelayIP, 27422)); !up {
		c.add("public-27422", true, "端口没有开放", "")
	} else {
		c.add("public-27422", n == 0, "没有设备证书看不到 SSH", "没有设备证书就收到了数据")
	}
	p := c.tlsProbe(addr(c.s.RelayIP, 27443))
	c.add("public-27443", p.connected && p.data == 0, "控制口可达，不给陌生人数据", "控制口连不上，或给了陌生人数据")
	for _, port := range []int{80, 443, 7400, 13082, 13084, 18792, 18793} {
		up, _ := rawProbe(addr(c.s.RelayIP, port))
		c.add(fmt.Sprintf("public-closed-%d", port), !up, "没有开放", "不该开放的端口可以连上")
	}
	c.skip("frps-7000", "frp 下线并撤掉云安全组后，再手动确认 7000 连不上")
}

func (c *checker) lan() {
	c.gated("lan-13080", addr(c.s.LANIP, 13080))
	disc := addr(c.s.LANIP, 18791)
	c.add("lan-18791", c.get(disc, "/api/discovery/v1", true) == 200, "发现接口可用，两道防火墙都已放行", "发现接口不可用；检查两道防火墙和发现服务")
	c.add("lan-updates-need-certificate", c.get(disc, "/dsh-updates/latest.json", true) == 401, "没有设备证书时拒绝", "没有按预期要求设备证书")
	code := c.get(disc, "/api/diagnostics/issues", true)
	c.add("lan-hides-admin", code == 401 || code == 403 || code == 404, "管理接口不可用", "管理接口可能能从局域网打开")
}

// timedOut 不能用 os.ErrDeadlineExceeded 判断：net.Dial 的超时错误不匹配它。
func timedOut(err error) bool {
	var n net.Error
	return errors.As(err, &n) && n.Timeout()
}

func (c *checker) relayHost() {
	_, err := runCommand("tailscale", "status", "--peers=false")
	c.add("tailscale-running", err == nil, "本机 Tailscale 正在运行", "本机 Tailscale 没有运行，下面的结果不能证明隔离有效")
	for _, port := range c.s.probePorts() {
		conn, err := dialTCP(addr(c.s.HomeTailnetIP, port))
		if err == nil {
			conn.Close()
		}
		// 只有超时才说明被访问策略拦下；「被拒绝」说明数据包已经到了家里主机。
		c.add(fmt.Sprintf("home-tailnet-%d", port), timedOut(err), "连不到家里", "能到达家里主机，访问策略没有生效")
	}
}

var leakedToken = regexp.MustCompile(`token=[^*\s]`)

func private(path string, want os.FileMode) bool {
	st, err := os.Stat(path)
	return err == nil && st.Mode().Perm() == want
}

func (c *checker) home() {
	home, _ := os.UserHomeDir()
	conf := func(p ...string) string { return filepath.Join(append([]string{home, ".config"}, p...)...) }
	for _, n := range serviceNames {
		_, problem := certProblem(conf("dsh-access", "certs"), n, c.ca, c.s.Host, nowFunc())
		c.add("certificate-"+n, problem == "", "证书正常", problem)
	}
	for _, u := range []string{"dsh-web.service", "dsh-authgw.service", "diagserve.service", "dsh-access-renew.timer"} {
		s, err := runCommand("systemctl", "--user", "is-active", u)
		c.add("unit-"+strings.TrimSuffix(strings.TrimSuffix(u, ".service"), ".timer"), err == nil && strings.TrimSpace(s) == "active", "正在运行", "没有运行")
	}
	for id, port := range map[string]int{"gateway-entry": 13081, "relay-discovery-entry": 18792} {
		up, n := rawProbe(addr("127.0.0.1", port))
		c.add(id, up && n == 0, "可达，没有来源头和证书时不给数据", "连不上，或直接给了数据")
	}
	c.add("admin-entry", c.get(addr("127.0.0.1", 18791), "/api/diagnostics/issues", false) == 200, "本机管理接口可用", "本机管理接口不可用")
	c.add("tailnet-entry-hides-admin", c.get(addr("127.0.0.1", 18793), "/api/diagnostics/issues", false) == 404, "Tailscale 入口没有管理接口", "Tailscale 入口可能暴露了管理接口")
	serve, err := runCommand("tailscale", "serve", "status", "--json")
	for port, want := range map[string]string{"13080": "tcp+proxy2 127.0.0.1:13081", "18791": "https http://127.0.0.1:18793"} {
		got, perr := parseMapping(strings.NewReader(serve), c.s.Host, port)
		c.add("tailnet-mapping-"+port, err == nil && perr == nil && got == want, "指向受保护的入口", "没有指向受保护的入口")
	}
	// 只看这次启动以来的日志：旧日志里的 token 在重启后已失效。
	id, err1 := runCommand("systemctl", "--user", "show", "-p", "InvocationID", "--value", "dsh-web.service")
	log, err2 := runCommand("journalctl", "--user", "-o", "cat", "--no-pager", "_SYSTEMD_INVOCATION_ID="+strings.TrimSpace(id))
	c.add("journal-no-token", err1 == nil && err2 == nil && strings.TrimSpace(id) != "" && !leakedToken.MatchString(log), "dsh-web 日志里没有 token", "dsh-web 日志里有 token，或读不到日志")
	c.add("launch-file-private", private(filepath.Join(os.Getenv("XDG_RUNTIME_DIR"), "dsh-authgw", "dsh-web-url"), 0o600), "启动地址只有本人可读", "启动地址文件缺失，或对别人可读")
	c.add("state-private", private(conf("dsh-authgw"), 0o700), "网关状态目录只有本人可读", "网关状态目录缺失，或对别人开放")
	c.skip("lan-firewall", "要在局域网里另一台设备上用 --at lan 检查")
	c.skip("public-entry", "要在公网用 --at public 检查")
	c.skip("tailnet-isolation", "要在公网主机上用 --at relay-host 检查")
}
