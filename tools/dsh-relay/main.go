// dsh-relay — dsh-anywhere 的公网窄中转：公网主机只按端口搬密文，家里 agent 主动出站注册，
// 只连接三个写死的本机目标。它不是认证边界；只有 ssh 服务由 agent 自己校验设备证书。
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	exitOK      = 0
	exitFailure = 1
	exitUsage   = 2

	controlPort    = 27443
	defaultAgentID = "agent-gamepc"
	sshRecheck     = 5 * time.Second
)

const rootUsage = `dsh-relay — dsh-anywhere 公网中转

用法:
  dsh-relay <子命令> [参数]

子命令:
  server    公网主机：接受家里 agent 注册，按端口转发三个服务
  agent     家里主机：主动连到 server，把请求接到写死的本机目标
  connect   在外面的电脑：作为 SSH 的 ProxyCommand，出示设备证书后连到家里 sshd
  pki       生成中转专用 CA 与 server、agent 证书

约定:
  -h, --help    打印用法后退出 0，零副作用
  退出码: 0 成功；1 运行失败；2 参数不合法
`

const serverUsage = `dsh-relay server — 公网中转服务端（只搬字节，不终结业务 TLS，不提供 HTTP）

用法:
  dsh-relay server --cert <pem> --key <pem> --ca <pem> [--bind <IPv4>] [--agent-id <名字>] [--limit <服务>=<限额>]...

参数:
  --cert, --key   server 证书与私钥（由中转 CA 签发）
  --ca            中转 CA 公开证书，用来校验 agent
  --bind          监听地址（默认 0.0.0.0）；端口固定：控制 27443，dsh 13080，discovery 18791，ssh 27422
  --agent-id      允许注册的 agent 证书名字（默认 agent-gamepc）
  --limit         覆盖某服务的限额，格式 总并发/单IP并发/每秒新建/突发，例如 dsh=192/48/20/60；可重复。
                  三个服务的总并发之和不能超过 512（agent 的上限）
`

const agentUsage = `dsh-relay agent — 家里一侧，主动出站注册并转发到写死的本机目标

用法:
  dsh-relay agent --server <IP:端口> --cert <pem> --key <pem> --ca <pem> [--agent-id <名字>]
                  [--ssh-cert <pem> --ssh-key <pem> --device-ca <pem> --ssh-allow <文件>]

参数:
  --server        公网中转控制口，例如 203.0.113.10:27443
  --cert, --key   agent 证书与私钥（由中转 CA 签发）
  --ca            中转 CA 公开证书，用来校验 server
  --agent-id      本 agent 的名字，须与证书名字一致（默认 agent-gamepc）
  --ssh-cert, --ssh-key   ssh 服务对外出示的服务端证书与私钥
  --device-ca     设备 CA 公开证书，用来校验来访设备
  --ssh-allow     允许使用 SSH 的设备证书指纹文件，每行一个 SHA-256
                  四个 ssh 参数要么全给，要么全不给；不给则拒绝所有 ssh 请求

本机目标写死且不能修改：dsh 127.0.0.1:13081，discovery 127.0.0.1:18792，ssh 127.0.0.1:2222
`

const connectUsage = `dsh-relay connect — 作为 SSH 的 ProxyCommand，出示设备证书后连到家里 sshd

用法:
  dsh-relay connect --addr <IP:27422> --server-name <家里证书主机名> --ca <pem> --cert <pem> --key <pem>

ssh_config 示例:
  Host home
    User <用户名>
    ProxyCommand dsh-relay connect --addr 203.0.113.10:27422 --server-name home.example --ca ca.pem --cert device.pem --key device-key.pem

参数:
  --addr          公网中转的 ssh 数据口
  --server-name   家里 ssh 接入证书上的主机名
  --ca            签发家里证书的 CA 公开证书
  --cert, --key   本机的设备证书与私钥
`

const pkiUsage = `dsh-relay pki — 生成中转专用 CA 与 server、agent 证书

用法:
  dsh-relay pki --dir <目录> --server-ip <公网 IP> [--agent-id <名字>] [--renew]

参数:
  --dir         输出目录（不存在则以 0700 创建；私钥 0600）
  --server-ip   写入 server 证书的公网 IP
  --agent-id    agent 证书名字（默认 agent-gamepc）
  --renew       沿用已有 CA，只重签两张叶证书；不加时目录中已有任何证书就报错退出

relay-ca-key.pem 只留在家里，不要拷到公网主机。
`

func main() { os.Exit(runMain(os.Args[1:], os.Stdin, os.Stdout, os.Stderr)) }

func runMain(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprint(stdout, rootUsage)
		return exitOK
	}
	switch args[0] {
	case "", "-h", "--help", "help":
		fmt.Fprint(stdout, rootUsage)
		return exitOK
	case "server":
		return serverCmd(args[1:], stdout, stderr)
	case "agent":
		return agentCmd(args[1:], stdout, stderr)
	case "connect":
		return connectCmd(args[1:], stdin, stdout, stderr)
	case "pki":
		return pkiCmd(args[1:], stdout, stderr)
	}
	fmt.Fprintf(stderr, "dsh-relay: 未知子命令 %q\n%s", args[0], rootUsage)
	return exitUsage
}

// parse 统一处理 -h、未知参数与必填项。done 为真时调用方直接返回 code。
func parse(fs *flag.FlagSet, usage string, args []string, required []string, stdout, stderr io.Writer) (code int, done bool) {
	fs.SetOutput(io.Discard)
	fs.Usage = func() {}
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(stdout, usage)
			return exitOK, true
		}
		fmt.Fprintf(stderr, "dsh-relay %s: %v\n", fs.Name(), err)
		return exitUsage, true
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "dsh-relay %s: 不接受位置参数\n", fs.Name())
		return exitUsage, true
	}
	for _, name := range required {
		if fs.Lookup(name).Value.String() == "" {
			fmt.Fprintf(stderr, "dsh-relay %s: 缺少 --%s\n", fs.Name(), name)
			return exitUsage, true
		}
	}
	return exitOK, false
}

func newLogger(w io.Writer) *slog.Logger { return slog.New(slog.NewJSONHandler(w, nil)) }

func signalContext() (context.Context, context.CancelFunc) {
	return signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
}

type limitFlag map[byte]limits

func (f limitFlag) String() string { return "" }

func (f limitFlag) Set(v string) error {
	name, spec, _ := strings.Cut(v, "=")
	for _, s := range services {
		if s.name == name {
			l, err := parseLimits(spec)
			if err == nil {
				f[s.id] = l
			}
			return err
		}
	}
	return fmt.Errorf("未知服务 %q，只能是 %s", name, strings.Join(serviceNames(), "、"))
}

func (f limitFlag) total() (n int) {
	for _, l := range f {
		n += l.Total
	}
	return n
}

func defaultLimits() limitFlag {
	m := limitFlag{}
	for _, s := range services {
		m[s.id] = s.limits
	}
	return m
}

func serverFlags() (fs *flag.FlagSet, cert, key, ca, bind, id *string, lim limitFlag) {
	fs = flag.NewFlagSet("server", flag.ContinueOnError)
	cert, key, ca = fs.String("cert", "", ""), fs.String("key", "", ""), fs.String("ca", "", "")
	bind, id = fs.String("bind", "0.0.0.0", ""), fs.String("agent-id", defaultAgentID, "")
	lim = defaultLimits()
	fs.Var(lim, "limit", "")
	return
}

func serverCmd(args []string, stdout, stderr io.Writer) int {
	fs, cert, key, ca, bind, id, lim := serverFlags()
	if code, done := parse(fs, serverUsage, args, []string{"cert", "key", "ca", "bind", "agent-id"}, stdout, stderr); done {
		return code
	}
	fail := func(err error) int {
		fmt.Fprintf(stderr, "dsh-relay server: %v\n", err)
		return exitFailure
	}
	if ip := net.ParseIP(*bind); ip == nil || ip.To4() == nil {
		fmt.Fprintln(stderr, "dsh-relay server: --bind 必须是 IPv4 地址")
		return exitUsage
	}
	if n := lim.total(); n > maxAgentStreams {
		fmt.Fprintf(stderr, "dsh-relay server: 三个服务的总并发之和为 %d，超过 agent 上限 %d\n", n, maxAgentStreams)
		return exitUsage
	}
	pool, err := loadPool(*ca)
	if err != nil {
		return fail(err)
	}
	conf := serverSideTLS(*cert, *key, pool, controlALPN, allowNames([]string{*id}))
	if _, err := conf.GetCertificate(nil); err != nil {
		return fail(err)
	}
	listen := func(port uint16) (net.Listener, error) {
		return net.Listen("tcp4", net.JoinHostPort(*bind, strconv.Itoa(int(port))))
	}
	control, err := listen(controlPort)
	if err != nil {
		return fail(err)
	}
	defer control.Close()
	data := map[byte]net.Listener{}
	for _, s := range services {
		ln, err := listen(s.port)
		if err != nil {
			return fail(err)
		}
		defer ln.Close()
		data[s.id] = ln
	}
	ctx, stop := signalContext()
	defer stop()
	log := newLogger(stderr)
	for _, s := range services {
		log.Info("listening", "service", s.name, "port", s.port, "limits", lim[s.id].String())
	}
	err = newServer(conf, lim, log).serve(ctx, control, data)
	if ctx.Err() != nil {
		return exitOK
	}
	return fail(err)
}

type agentOptions struct {
	server, cert, key, ca, id           *string
	sshCert, sshKey, deviceCA, sshAllow *string
}

func agentFlags() (*flag.FlagSet, agentOptions) {
	fs := flag.NewFlagSet("agent", flag.ContinueOnError)
	s := func(name, def string) *string { return fs.String(name, def, "") }
	return fs, agentOptions{
		server: s("server", ""), cert: s("cert", ""), key: s("key", ""), ca: s("ca", ""), id: s("agent-id", defaultAgentID),
		sshCert: s("ssh-cert", ""), sshKey: s("ssh-key", ""), deviceCA: s("device-ca", ""), sshAllow: s("ssh-allow", ""),
	}
}

func agentCmd(args []string, stdout, stderr io.Writer) int {
	fs, o := agentFlags()
	if code, done := parse(fs, agentUsage, args, []string{"server", "cert", "key", "ca", "agent-id"}, stdout, stderr); done {
		return code
	}
	fail := func(err error) int {
		fmt.Fprintf(stderr, "dsh-relay agent: %v\n", err)
		return exitFailure
	}
	host, _, err := net.SplitHostPort(*o.server)
	if err != nil {
		fmt.Fprintln(stderr, "dsh-relay agent: --server 必须是 IP:端口")
		return exitUsage
	}
	set := 0
	for _, v := range []*string{o.sshCert, o.sshKey, o.deviceCA, o.sshAllow} {
		if *v != "" {
			set++
		}
	}
	var gate *sshGate
	switch set {
	case 0:
	case 4:
		pool, err := loadPool(*o.deviceCA)
		if err != nil {
			return fail(err)
		}
		gate = &sshGate{certFile: *o.sshCert, keyFile: *o.sshKey, deviceCAs: pool, allowFile: *o.sshAllow, recheck: sshRecheck, handshake: handshakeTimeout}
	default:
		fmt.Fprintln(stderr, "dsh-relay agent: --ssh-cert、--ssh-key、--device-ca、--ssh-allow 要么全给，要么全不给")
		return exitUsage
	}
	conf := func() (*tls.Config, error) { return clientSideTLS(*o.ca, *o.cert, *o.key, host, controlALPN) }
	if _, err := conf(); err != nil {
		return fail(err)
	}
	ctx, stop := signalContext()
	defer stop()
	newAgent(*o.server, *o.id, conf, productionTargets(), gate, newLogger(stderr)).run(ctx)
	return exitOK
}

func connectCmd(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("connect", flag.ContinueOnError)
	addr, name := fs.String("addr", "", ""), fs.String("server-name", "", "")
	ca, cert, key := fs.String("ca", "", ""), fs.String("cert", "", ""), fs.String("key", "", "")
	if code, done := parse(fs, connectUsage, args, []string{"addr", "server-name", "ca", "cert", "key"}, stdout, stderr); done {
		return code
	}
	conf, err := clientSideTLS(*ca, *cert, *key, *name, sshALPN)
	if err == nil {
		ctx, stop := signalContext()
		defer stop()
		err = connect(ctx, *addr, conf, stdin, stdout)
	}
	if err != nil {
		fmt.Fprintf(stderr, "dsh-relay connect: %v\n", err)
		return exitFailure
	}
	return exitOK
}

func pkiCmd(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("pki", flag.ContinueOnError)
	dir, ip := fs.String("dir", "", ""), fs.String("server-ip", "", "")
	id, renew := fs.String("agent-id", defaultAgentID, ""), fs.Bool("renew", false, "")
	if code, done := parse(fs, pkiUsage, args, []string{"dir", "server-ip", "agent-id"}, stdout, stderr); done {
		return code
	}
	addr := net.ParseIP(*ip)
	if addr == nil {
		fmt.Fprintln(stderr, "dsh-relay pki: --server-ip 不是合法 IP")
		return exitUsage
	}
	if err := makePKI(*dir, addr, *id, *renew); err != nil {
		fmt.Fprintf(stderr, "dsh-relay pki: %v\n", err)
		return exitFailure
	}
	fmt.Fprintf(stdout, "证书已写入 %s；relay-ca-key.pem 只留在家里\n", *dir)
	return exitOK
}
