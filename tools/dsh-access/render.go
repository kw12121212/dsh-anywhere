package main

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"text/template"
)

//go:embed units templates
var files embed.FS

type site struct {
	Host          string `json:"host"`
	LANIP         string `json:"lan_ip"`
	LANCIDR       string `json:"lan_cidr"`
	RelayIP       string `json:"relay_ip"`
	RelaySSH      string `json:"relay_ssh"`
	HomeTailnetIP string `json:"home_tailnet_ip"`
	BinSrc        string `json:"bin_src"`
	TailnetPorts  []int  `json:"tailnet_ports"`
}

var (
	hostRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$`)
	sshRe  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]*(@[A-Za-z0-9][A-Za-z0-9.-]*)?$`)
	pathRe = regexp.MustCompile(`^/[A-Za-z0-9_./-]+$`)

	tailnetRange = netip.MustParsePrefix("100.64.0.0/10")
	// 从公网主机必须连不到的家里端口。
	homePorts = []int{13080, 13084, 18791, 2222}
)

// loadSite 的错误只点名哪一项有问题，不回显原值。
func loadSite(path string) (site, error) {
	var s site
	b, err := os.ReadFile(path)
	if err != nil {
		return s, err
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&s); err != nil {
		return s, fmt.Errorf("配置无法解析: %w", err)
	}
	if _, err := dec.Token(); err != io.EOF {
		return s, errors.New("配置后面还有多余的内容")
	}
	ip4 := func(v string) netip.Addr {
		a, err := netip.ParseAddr(v)
		if err != nil || !a.Is4() {
			return netip.Addr{}
		}
		return a
	}
	lan, relay, tail := ip4(s.LANIP), ip4(s.RelayIP), ip4(s.HomeTailnetIP)
	cidr, cidrErr := netip.ParsePrefix(s.LANCIDR)
	ports := true
	for _, p := range s.TailnetPorts {
		ports = ports && p > 0 && p < 65536
	}
	for _, c := range []struct {
		ok   bool
		what string
	}{
		{hostRe.MatchString(s.Host), "host 必须是小写的完整主机名"},
		{lan.IsValid() && lan.IsPrivate(), "lan_ip 必须是私有网段的 IPv4 地址"},
		{cidrErr == nil && cidr.Masked() == cidr && cidr.Addr().IsPrivate() && cidr.Bits() >= 16 && cidr.Bits() <= 30, "lan_cidr 必须是 /16 到 /30 的私有网段"},
		{cidrErr == nil && cidr.Contains(lan), "lan_ip 不在 lan_cidr 里"},
		{relay.IsValid() && relay.IsGlobalUnicast() && !relay.IsPrivate() && !tailnetRange.Contains(relay), "relay_ip 必须是公网 IPv4 地址"},
		{sshRe.MatchString(s.RelaySSH), "relay_ssh 必须是 ssh 配置里的主机名"},
		{tail.IsValid() && tailnetRange.Contains(tail), "home_tailnet_ip 必须是 Tailscale 的 IPv4 地址"},
		{pathRe.MatchString(s.BinSrc) && filepath.Clean(s.BinSrc) == s.BinSrc, "bin_src 必须是不含空格和特殊字符的绝对路径"},
		{ports, "tailnet_ports 必须是端口号"},
	} {
		if !c.ok {
			return s, errors.New(c.what)
		}
	}
	return s, nil
}

func (s site) probePorts() []int { return append(append([]int{}, homePorts...), s.TailnetPorts...) }

func (s site) Ports() string { return strings.Trim(fmt.Sprint(s.probePorts()), "[]") }

func (s site) DenyList() string {
	var l []string
	for _, p := range s.probePorts() {
		l = append(l, fmt.Sprintf(`      "%s:%d"`, s.HomeTailnetIP, p))
	}
	return strings.Join(l, ",\n")
}

const certDir = "%h/.config/dsh-access/certs/"

// unitValues 给出各单元模板里尖括号的实际值。
func (s site) unitValues(name string) *strings.Replacer {
	cert := map[string]string{"dsh-authgw.service": "gateway", "diagserve-public.conf": "discovery", "dsh-relay-agent-ssh.conf": "ssh"}[name]
	return strings.NewReplacer(
		"<局域网IP>", s.LANIP, "<家里局域网IP>", s.LANIP, "<规范主机名>", s.Host, "<规范域名>", s.Host,
		"<公网IP>", s.RelayIP, "<公网中转IP>", s.RelayIP, "<LAN CA.pem>", "%h/.dsh/tls/root-ca.pem",
		"<网关证书链.pem>", certDir+cert+".pem", "<网关私钥.pem>", certDir+cert+"-key.pem",
		"<服务端证书.pem>", certDir+cert+".pem", "<服务端私钥.pem>", certDir+cert+"-key.pem",
	)
}

// wrapUnit 里的原命令要到执行时才从现有单元读出，所以不单独生成文件，只把前半段放进 70-dsh-web-wrap。
const wrapUnit = "dsh-web-wrap.conf"

func (s site) WrapHead() (string, error) {
	b, err := files.ReadFile("units/" + wrapUnit)
	if err != nil {
		return "", err
	}
	_, body, ok := strings.Cut(string(b), "\n[Service]\n")
	head, ok2 := strings.CutSuffix(strings.TrimSpace(body), "<原命令>")
	if !ok || !ok2 || strings.ContainsAny(head, "'<>") {
		return "", errors.New(wrapUnit + " 的格式变了")
	}
	return "[Service]\n" + head, nil
}

var leftover = regexp.MustCompile(`<[^<>\n]*\p{Han}[^<>\n]*>|@[A-Za-z_]+@`)

func renderCmd(f map[string]string, _ io.Reader, out io.Writer) error {
	s, err := loadSite(f["config"])
	if err != nil {
		return err
	}
	err = newDir(f["out"], func(tmp string) error { return s.render(tmp) })
	if err == nil {
		fmt.Fprintf(out, "已生成到 %s。先看 steps 里的脚本：不带参数运行只打印，不会改动任何东西\n", f["out"])
	}
	return err
}

func (s site) render(dir string) error {
	put := func(rel string, body []byte, mode os.FileMode) error {
		if m := leftover.Find(body); m != nil {
			return fmt.Errorf("%s 里还有没填的 %s", rel, m)
		}
		p := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			return err
		}
		return writeAtomic(p, body, mode)
	}
	units, err := files.ReadDir("units")
	if err != nil {
		return err
	}
	for _, u := range units {
		if u.Name() == wrapUnit {
			continue
		}
		b, err := files.ReadFile("units/" + u.Name())
		if err != nil {
			return err
		}
		if err := put("units/"+u.Name(), []byte(s.unitValues(u.Name()).Replace(string(b))), 0o600); err != nil {
			return err
		}
	}
	steps, err := files.ReadDir("templates/steps")
	if err != nil {
		return err
	}
	for _, e := range steps {
		name := strings.TrimSuffix(e.Name(), ".sh")
		body, err := s.expand(name, "templates/lib.sh", "templates/steps/"+e.Name(), "templates/main.sh")
		if err != nil {
			return err
		}
		if err := put("steps/"+e.Name(), body, 0o700); err != nil {
			return err
		}
	}
	for _, x := range []struct{ from, to, prefix string }{
		{"templates/remote/relay-server.sh", "remote/relay-server.sh", ""}, {"templates/remote/probe-home.sh", "remote/probe-home.sh", ""},
		{"templates/firewall.ps1", "firewall.ps1", "\ufeff"}, {"templates/tailscale-policy.md", "tailscale-policy.md", ""}, {"templates/dsh-url", "bin/dsh-url", ""},
	} {
		body, err := s.expand("", x.from)
		if err != nil {
			return err
		}
		if err := put(x.to, append([]byte(x.prefix), body...), 0o700); err != nil {
			return err
		}
	}
	return nil
}

func (s site) expand(step string, parts ...string) ([]byte, error) {
	var b bytes.Buffer
	for _, p := range parts {
		t, err := template.New(filepath.Base(p)).Option("missingkey=error").ParseFS(files, p)
		if err != nil {
			return nil, err
		}
		if err := t.Execute(&b, struct {
			site
			Step string
		}{s, step}); err != nil {
			return nil, err
		}
	}
	return b.Bytes(), nil
}

type serveStatus struct {
	TCP map[string]struct {
		HTTPS         bool
		TCPForward    string
		TerminateTLS  string
		ProxyProtocol int
	}
	Web map[string]struct {
		Handlers map[string]struct{ Proxy string }
	}
}

func parseMapping(r io.Reader, host, port string) (string, error) {
	var st serveStatus
	if err := json.NewDecoder(r).Decode(&st); err != nil {
		return "", errors.New("读不懂 tailscale serve 的状态")
	}
	t, ok := st.TCP[port]
	h := st.Web[host+":"+port].Handlers
	switch {
	case !ok && len(h) == 0:
		return "none", nil
	case t.HTTPS && len(h) == 1 && h["/"].Proxy != "":
		return "https " + h["/"].Proxy, nil
	case t.TCPForward != "" && t.TerminateTLS == "" && t.ProxyProtocol == 2:
		return "tcp+proxy2 " + t.TCPForward, nil
	case t.TCPForward != "" && t.TerminateTLS == "" && t.ProxyProtocol == 0:
		return "tcp " + t.TCPForward, nil
	}
	return "other", nil
}

func mappingCmd(f map[string]string, in io.Reader, out io.Writer) error {
	m, err := parseMapping(in, f["host"], f["port"])
	if err == nil {
		fmt.Fprintln(out, m)
	}
	return err
}
