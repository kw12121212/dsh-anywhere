// dsh-authgw — 家庭认证网关：放在本机 dsh-web 前面，要求设备证书加每设备独立动态码，
// 并代管 dsh 启动 token。新设备只能在家里终端登记。
package main

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"text/tabwriter"
	"time"

	"rsc.io/qr"
)

const (
	exitOK      = 0
	exitFailure = 1
	exitUsage   = 2

	// 固定地址：不提供参数，避免把网关绑到公网或指向别的上游。
	loopbackListen       = "127.0.0.1:13081"
	loopbackDirectListen = "127.0.0.1:13085"
	upstreamAddr         = "127.0.0.1:13080"
	lanRetry             = 5 * time.Second
)

var nowFunc = time.Now

const rootUsage = `dsh-authgw — 家庭认证网关

用法:
  dsh-authgw <子命令> [参数]

子命令:
  init              建立状态目录与设备 CA（只需一次）
  serve             运行网关
  onboard           登记新设备：打印二维码，核对指纹后按 y
  device list       列出设备
  device revoke     吊销一台设备，立即断开
  device totp-qr    显示某台设备的动态码二维码（备份用，等于多一份密钥）
  sessions revoke   注销某台或全部设备的会话
  enroll            在电脑上申请设备证书（私钥在本机生成，用于 SSH）
  wrap              包住 dsh web 的启动命令，保存启动地址并给日志脱敏

约定:
  -h, --help    打印用法后退出 0，零副作用
  --state       状态目录，默认 ~/.config/dsh-authgw
  退出码: 0 成功；1 运行失败；2 参数不合法（wrap 返回被包住程序的退出码）
`

const initUsage = `dsh-authgw init — 建立状态目录、设备 CA 与空状态

用法:
  dsh-authgw init [--state <目录>]

目录里已有状态或 CA 时报错退出，不覆盖。
`

const serveUsage = `dsh-authgw serve — 运行网关

用法:
  dsh-authgw serve --lan <局域网IP:端口> --host <规范主机名:端口> --tls-cert <pem> --tls-key <pem>
                   --upstream-ca <pem> --launch-url <文件> --config-line <一行配置> [--state <目录>]

参数:
  --lan           局域网入口，例如 192.168.77.1:13080；登记口用同一 IP 的 13082
  --host          客户端使用的规范主机名与端口，也是 dsh 核对的 Host
  --tls-cert, --tls-key   网关出示的服务端证书与私钥；每次握手重读
  --upstream-ca   校验本机 dsh-web 证书的 CA
  --launch-url    wrap 写出的 dsh 启动地址文件
  --config-line   给新设备的地址配置，例如 dsh1;origin=https://…:18791;lan=…:18791;relay=…:18791

固定地址: 本机入口 127.0.0.1:13081（必须带 PROXY protocol v2 头），
          同机直连入口 127.0.0.1:13085（不带 PROXY 头，仅回环；监听失败不影响其他入口），
          上游 127.0.0.1:13080
`

const onboardUsage = `dsh-authgw onboard — 登记一台新设备

用法:
  dsh-authgw onboard --label <设备名> [--ssh] [--text] [--state <目录>]
  dsh-authgw onboard --remote --label <设备名> [--text] [--state <目录>]

参数:
  --label   设备名，显示在列表里
  --ssh     允许这台设备经公网中转使用 SSH（默认不允许）；不能与 --remote 同用
  --text    只打印文字，不画二维码；桌面端和 enroll 命令粘贴用

  --remote  远程一次性登记：手机不在家时用，凭手机屏幕上的 6 位配对码确认是本人的手机

登记口只在本命令运行期间打开：局域网登记最长 5 分钟，远程登记最长 10 分钟。必须在终端里核对指纹并输入 y，没有跳过的选项。
指纹显示之前键入或粘贴的内容会被丢弃，不算确认。

远程登记先录入设备主人报来的配对码（不显示键入内容，格式不对不计次），最多错 3 次，用尽即作废；
通过后才显示设备名、来源与指纹并等待 y。来源地址只供核对与审计。
远程登记须等手机确认并签收后才会显示登记完成；手机未确认则报错退出、不签发设备。按 y 之后最多等 2 分钟，
期间不要关闭终端；手机已确认但没有签收时，会撤销这台设备并报错退出。

远程登记期间会临时新增一条 tailnet 映射（13083 → 127.0.0.1:13083，需要 sudo 免密），命令结束时撤销，
并核对其他映射与执行前一致；13083 已被占用时拒绝运行。命令被强行杀死时可能残留，手工撤销：
  sudo -n tailscale serve --tcp=13083 off
`

const deviceUsage = `dsh-authgw device — 管理设备

用法:
  dsh-authgw device list [--state <目录>]
  dsh-authgw device revoke <设备ID> [--state <目录>]
  dsh-authgw device totp-qr <设备ID> [--state <目录>]
`

const sessionsUsage = `dsh-authgw sessions — 注销会话

用法:
  dsh-authgw sessions revoke (--all | --device <设备ID>) [--state <目录>]
`

const enrollUsage = `dsh-authgw enroll — 在这台电脑上申请设备证书

用法:
  dsh-authgw enroll --code <登记命令打印的整行，或 - 表示从标准输入读> --ca <家里 LAN CA 证书> --out <目录>

在家里终端先运行 dsh-authgw onboard --label <设备名> --ssh --text。
写出 device.pem 与 device-key.pem，供 dsh-relay connect 使用。目录里已有同名文件时不覆盖。
`

const wrapUsage = `dsh-authgw wrap — 包住 dsh web 的启动命令

用法:
  dsh-authgw wrap --launch-url <文件> -- <命令> [参数]...

把输出中的启动地址写入文件（权限 0600），并把输出里的 token 值替换为 ***。返回该命令的退出码。
`

func main() { os.Exit(runMain(os.Args[1:], os.Stdin, os.Stdout, os.Stderr)) }

func defaultState() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", "dsh-authgw")
}

type cli struct {
	in       io.Reader
	out, err io.Writer
}

func runMain(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	c := cli{stdin, stdout, stderr}
	if len(args) == 0 {
		args = []string{"-h"}
	}
	rest := args[1:]
	switch args[0] {
	case "", "-h", "--help", "help":
		fmt.Fprint(stdout, rootUsage)
		return exitOK
	case "init":
		return c.init(rest)
	case "serve":
		return c.serve(rest)
	case "onboard":
		return c.onboard(rest)
	case "device":
		return c.device(rest)
	case "sessions":
		return c.sessions(rest)
	case "enroll":
		return c.enroll(rest)
	case "wrap":
		return c.wrap(rest)
	}
	fmt.Fprintf(stderr, "dsh-authgw: 未知子命令 %q\n%s", args[0], rootUsage)
	return exitUsage
}

func (c cli) fail(name string, err error) int {
	fmt.Fprintf(c.err, "dsh-authgw %s: %v\n", name, err)
	return exitFailure
}

func (c cli) usage(name, msg string) int {
	fmt.Fprintf(c.err, "dsh-authgw %s: %s\n", name, msg)
	return exitUsage
}

// parse 处理 -h、未知参数、位置参数个数与必填项。done 为真时直接返回 code。
func (c cli) parse(fs *flag.FlagSet, usage string, args []string, positional int, required ...string) (code int, done bool) {
	fs.SetOutput(io.Discard)
	fs.Usage = func() {}
	if err := fs.Parse(args); errors.Is(err, flag.ErrHelp) {
		fmt.Fprint(c.out, usage)
		return exitOK, true
	} else if err != nil {
		return c.usage(fs.Name(), err.Error()), true
	}
	if positional >= 0 && fs.NArg() != positional {
		return c.usage(fs.Name(), fmt.Sprintf("需要 %d 个位置参数，收到 %d 个", positional, fs.NArg())), true
	}
	for _, name := range required {
		if fs.Lookup(name).Value.String() == "" {
			return c.usage(fs.Name(), "缺少 --"+name), true
		}
	}
	return exitOK, false
}

func newFlags(name string) (*flag.FlagSet, *string) {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	return fs, fs.String("state", defaultState(), "")
}

func signalContext() (context.Context, context.CancelFunc) {
	return signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
}

func (c cli) init(args []string) int {
	fs, state := newFlags("init")
	if code, done := c.parse(fs, initUsage, args, 0, "state"); done {
		return code
	}
	if err := initState(*state, nowFunc()); err != nil {
		return c.fail("init", err)
	}
	fmt.Fprintf(c.out, "已建立 %s；%s 只留在家里，请离线备份\n", *state, caKeyFile)
	return exitOK
}

type serveConfig struct {
	lan, enroll, remoteEnroll         string
	loopback, direct, upstream        string // direct 为空时不开同机直连入口
	host, tlsCert, tlsKey, upstreamCA string
	launchURL, configLine, state      string
}

func (c cli) serve(args []string) int {
	fs, state := newFlags("serve")
	s := func(name string) *string { return fs.String(name, "", "") }
	lan, host, cert, key := s("lan"), s("host"), s("tls-cert"), s("tls-key")
	upCA, launch, line := s("upstream-ca"), s("launch-url"), s("config-line")
	if code, done := c.parse(fs, serveUsage, args, 0, "state", "lan", "host", "tls-cert", "tls-key", "upstream-ca", "launch-url", "config-line"); done {
		return code
	}
	lanIP, _, err := net.SplitHostPort(*lan)
	if ip := net.ParseIP(lanIP); err != nil || ip == nil || ip.To4() == nil || !ip.IsPrivate() {
		return c.usage("serve", "--lan 必须是私有网段的 IPv4 地址加端口")
	}
	if _, _, err := net.SplitHostPort(*host); err != nil {
		return c.usage("serve", "--host 必须是 主机名:端口")
	}
	if _, _, token, err := parseCode(*line); err != nil || token != "" {
		return c.usage("serve", "--config-line 必须是含 origin 与 lan 的 dsh1 配置，且不含注册码")
	}
	ctx, stop := signalContext()
	defer stop()
	err = runGateway(ctx, serveConfig{lan: *lan, enroll: net.JoinHostPort(lanIP, enrollPort), remoteEnroll: remoteEnrollListen, loopback: loopbackListen, direct: loopbackDirectListen, upstream: upstreamAddr,
		host: *host, tlsCert: *cert, tlsKey: *key, upstreamCA: *upCA, launchURL: *launch, configLine: *line, state: *state},
		slog.New(slog.NewJSONHandler(c.err, nil)), nil)
	if err != nil {
		return c.fail("serve", err)
	}
	return exitOK
}

type running struct {
	loopback, lan string
	direct        string // 空表示同机直连入口没有打开
	gw            *gateway
}

// listenDirect 打开同机直连入口。只绑 IPv4 回环：它不经局域网入口，绑错地址就多出一个对外入口。
func listenDirect(addr string) (net.Listener, error) {
	ap, err := netip.ParseAddrPort(addr)
	if err != nil || !ap.Addr().Is4() || !ap.Addr().IsLoopback() {
		return nil, errors.New("不是 IPv4 回环地址")
	}
	return net.Listen("tcp4", addr)
}

// runGateway 运行到 ctx 取消。ready 供测试取得实际监听地址。
func runGateway(ctx context.Context, cfg serveConfig, log *slog.Logger, ready func(running)) error {
	st, err := openStore(cfg.state, nowFunc)
	if err != nil {
		return err
	}
	ca, err := loadDeviceCA(filepath.Join(cfg.state, caCertFile), filepath.Join(cfg.state, caKeyFile))
	if err != nil {
		return err
	}
	roots, err := loadPool(cfg.upstreamCA)
	if err != nil {
		return err
	}
	cert := certLoader(cfg.tlsCert, cfg.tlsKey)
	if _, err := cert(); err != nil {
		return errors.New("服务端证书或私钥无法读取")
	}
	g := newGateway(cfg.host, ca, st, newUpstream(cfg.host, cfg.upstream, cfg.launchURL, roots, st, log), log)
	en := &enroller{addr: cfg.enroll, remoteAddr: cfg.remoteEnroll, configLine: cfg.configLine, g: g, cert: cert}
	ctx, cancel := context.WithCancel(ctx)
	defer func() { cancel(); en.waitIdle(settleTimeout) }()
	ctl := &controlServer{st: st, g: g, en: en}
	sock, err := ctl.listen(cfg.state)
	if err != nil {
		return err
	}
	defer sock.Close()
	if err := st.export(); err != nil {
		return errors.New("无法写出允许名单")
	}
	loop, err := net.Listen("tcp4", cfg.loopback)
	if err != nil {
		return errors.New("无法监听本机入口")
	}
	srv := newHTTPServer(g)
	defer srv.Close()
	failed := make(chan error, 3) // 每个入口一个：退出时没有人再读，容量不够会卡住 goroutine
	serve := func(ln net.Listener, requireProxy bool) {
		go func() { failed <- srv.Serve(tls.NewListener(newEdgeListener(ln, requireProxy), g.tlsConfig(cert))) }()
	}
	serve(loop, true)
	// 同一台 Windows 上的桌面端连不到 WSL 的局域网地址，走这里；准入与局域网入口完全相同。
	direct := ""
	if cfg.direct != "" {
		if ln, err := listenDirect(cfg.direct); err != nil {
			log.Warn("loopback_direct_unavailable", "error", err.Error())
		} else {
			direct = ln.Addr().String()
			log.Info("listening", "entry", "loopback_direct")
			serve(ln, false)
		}
	}
	go ctl.serve(ctx, sock)
	// 开机时局域网地址可能还没就绪：反复尝试，不影响本机入口。
	lanUp := make(chan string, 1)
	go func() {
		for warned := false; ctx.Err() == nil; {
			ln, err := net.Listen("tcp4", cfg.lan)
			if err == nil {
				log.Info("listening", "entry", "lan")
				serve(ln, false)
				lanUp <- ln.Addr().String()
				return
			}
			if !warned {
				log.Warn("lan_address_unavailable")
				warned = true
			}
			select {
			case <-time.After(lanRetry):
			case <-ctx.Done():
			}
		}
	}()
	log.Info("listening", "entry", "loopback")
	if ready != nil {
		ready(running{loopback: loop.Addr().String(), lan: <-lanUp, direct: direct, gw: g})
	}
	select {
	case <-ctx.Done():
		g.disconnect("", "") // 长连接不会自己结束
		sctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(sctx)
		return nil
	case err := <-failed:
		if ctx.Err() != nil || errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return errors.New("监听意外停止")
	}
}

func (c cli) onboard(args []string) int {
	fs, state := newFlags("onboard")
	label, ssh, text := fs.String("label", "", ""), fs.Bool("ssh", false, ""), fs.Bool("text", false, "")
	remote := fs.Bool("remote", false, "")
	if code, done := c.parse(fs, onboardUsage, args, 0, "state", "label"); done {
		return code
	}
	if _, err := checkLabel(*label); err != nil {
		return c.usage("onboard", err.Error())
	}
	if *remote && *ssh {
		return c.usage("onboard", errRemoteSSH.Error())
	}
	if f, ok := c.in.(*os.File); ok {
		if fi, err := f.Stat(); err != nil || fi.Mode()&os.ModeCharDevice == 0 {
			return c.usage("onboard", "必须在终端里运行，登记需要人核对指纹")
		}
	}
	ctx, stop := signalContext()
	defer stop()
	var mapping tailnetMapping
	if *remote {
		// 终端关闭或输出管道断开也要走到撤销映射
		var stopHangup context.CancelFunc
		ctx, stopHangup = signal.NotifyContext(ctx, syscall.SIGHUP, syscall.SIGPIPE, syscall.SIGQUIT)
		defer stopHangup()
		if err := mapping.check(); err != nil {
			return c.fail("onboard", err)
		}
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var aborted atomic.Pointer[error] // 作答在另一个 goroutine 里
	abort := func(err error) { aborted.Store(&err); cancel() }
	in := bufio.NewReader(c.in)
	echo := newTerminalEcho(c.in)
	defer echo.close()
	var token string // 只用来在本地计算配对码承诺
	var loopback *enrollmentLoopback
	defer func() { loopback.Close() }()
	err := controlCall(ctx, *state, controlRequest{Op: "enroll", Label: *label, SSH: *ssh, Remote: *remote}, func(e controlEvent) string {
		switch e.Event {
		case "ready":
			if *remote {
				// 旧版网关不认识远程登记，会打开局域网注册口
				if !strings.Contains(e.Code, ";enrollhost=") {
					abort(errors.New("运行中的网关不支持远程登记，请先更新并重启网关"))
					return ""
				}
				var err error
				if _, _, token, err = parseCode(e.Code); err == nil {
					err = mapping.add()
				}
				if err != nil {
					abort(err)
					return ""
				}
				fmt.Fprintf(c.out, "远程一次性登记已打开（10 分钟内有效；已临时新增 tailnet 映射 %s）\n", remoteEnrollPort)
				fmt.Fprintln(c.out, "下面这一行含一次性注册码：只经安全通道交给设备主人，不要发到群聊或写进日志。")
			} else {
				loopback = c.openLoopback(e.Code)
				context.AfterFunc(ctx, loopback.Close) // 中断后还要等网关说明结果，回环先关
				fmt.Fprintln(c.out, "新设备登记已打开（5 分钟内有效，只在家里局域网可用）")
			}
			if !*text {
				printQR(c.out, e.Code)
			}
			fmt.Fprintf(c.out, "%s\n等待新设备提交…（Ctrl+C 取消）\n", e.Code)
		case "pair":
			if e.Attempt == 1 {
				fmt.Fprintln(c.out, "\n有设备提交了登记。只接受老板本人私聊发来的、手机上正在显示的配对码；键入时不显示。")
			}
			echo.off()
			code, err := readPairCode(in, c.out, e.Attempt)
			echo.on()
			if err != nil {
				abort(err)
				return ""
			}
			return pairCommit(token, code)
		case "confirm":
			// 提前键入或随配对码一起粘贴的内容都丢掉：只有看过指纹之后的输入才算确认
			if _, err := in.Discard(in.Buffered()); err != nil || !echo.discardTyped() {
				abort(errors.New("无法清空终端里提前键入的内容，已取消"))
				return ""
			}
			fmt.Fprintf(c.out, "\n新设备：%s\n来源地址：%s\n公钥指纹：%s\n", *label, e.Source, shortFingerprint(e.Fingerprint))
			if *remote {
				fmt.Fprintln(c.out, "把来源地址与公钥指纹私聊发给设备主人；对方确认与手机显示完全一致后才能输入 y。")
			}
			fmt.Fprint(c.out, "允许这台设备绑定吗？[y/N] ")
			line, _ := in.ReadString('\n')
			a := strings.TrimSpace(line)
			if a == "" {
				return "n"
			}
			if *remote && (a == "y" || a == "Y") {
				fmt.Fprintln(c.out, "等待手机确认并签收，最多 2 分钟；看到登记完成之前不要关闭终端…")
			}
			return a
		case "done":
			fmt.Fprintln(c.out, e.Message)
		}
		return ""
	})
	if err == nil {
		loopback.CloseGraceful(enrollmentLoopbackDrain)
	}
	if reason := aborted.Load(); reason != nil {
		err = *reason
	}
	if *remote {
		if failed := mapping.remove(c.out); failed != nil {
			fmt.Fprintf(c.err, "dsh-authgw onboard: %v\n", failed)
			if err == nil {
				return exitFailure // 设备已经登记成功，但收尾没有完成
			}
		}
	}
	if err != nil {
		return c.fail("onboard", err)
	}
	return exitOK
}

// openLoopback 为同一台主机上的 Windows 桌面端打开回环中继（见 enrollmentLoopback），只用于本机登记。
// 登记码里的局域网地址不是私有 IPv4 时不打开；打不开时只提示，局域网里的设备照常登记。
func (c cli) openLoopback(code string) *enrollmentLoopback {
	lanHost, _, _, err := parseCode(code)
	ip := net.ParseIP(lanHost)
	if err != nil || ip == nil || ip.To4() == nil || !ip.IsPrivate() || ip.IsLoopback() {
		return nil
	}
	l, err := startEnrollmentLoopback(enrollmentLoopbackAddrs(lanHost))
	if err != nil {
		fmt.Fprintf(c.err, "dsh-authgw onboard: 无法监听 %s，同一台电脑上的 Windows 桌面端可能连不上；局域网登记不受影响\n", enrollmentLoopbackListen)
		return nil
	}
	return l
}

// shortFingerprint 取前 16 个十六进制字符分组显示，便于和手机屏幕核对。
func shortFingerprint(fp string) string {
	s := strings.ToUpper(fp)
	return s[0:4] + " " + s[4:8] + " " + s[8:12] + " " + s[12:16]
}

// printQR 用半高方块画二维码，四周留白。
func printQR(w io.Writer, text string) {
	code, err := qr.Encode(text, qr.M)
	if err != nil {
		return
	}
	const quiet = 2
	for y := -quiet; y < code.Size+quiet; y += 2 {
		var b strings.Builder
		for x := -quiet; x < code.Size+quiet; x++ {
			// 深色终端为主：亮块代表白色模块。
			switch top, bottom := !code.Black(x, y), !code.Black(x, y+1); {
			case top && bottom:
				b.WriteRune('█')
			case top:
				b.WriteRune('▀')
			case bottom:
				b.WriteRune('▄')
			default:
				b.WriteByte(' ')
			}
		}
		fmt.Fprintln(w, b.String())
	}
}

func (c cli) device(args []string) int {
	if len(args) == 0 {
		return c.usage("device", "缺少操作：list、revoke 或 totp-qr")
	}
	op := args[0]
	n := map[string]int{"list": 0, "revoke": 1, "totp-qr": 1, "-h": 0, "--help": 0}
	want, ok := n[op]
	if !ok {
		return c.usage("device", fmt.Sprintf("未知操作 %q", op))
	}
	if strings.HasPrefix(op, "-") {
		fmt.Fprint(c.out, deviceUsage)
		return exitOK
	}
	fs, state := newFlags("device " + op)
	rest := args[1:]
	id := ""
	if want == 1 && len(rest) > 0 && !strings.HasPrefix(rest[0], "-") { // 允许 ID 写在参数前面
		id, rest, want = rest[0], rest[1:], 0
	}
	if code, done := c.parse(fs, deviceUsage, rest, want, "state"); done {
		return code
	}
	if id == "" {
		id = fs.Arg(0)
	}
	req := map[string]controlRequest{"list": {Op: "list"}, "revoke": {Op: "revoke", ID: id}, "totp-qr": {Op: "totp", ID: id}}[op]
	err := controlCall(context.Background(), *state, req, func(e controlEvent) string {
		switch {
		case e.Event == "totp":
			fmt.Fprintln(c.out, "用认证器扫下面的码。这会在设备之外多存一份动态码密钥。")
			printQR(c.out, e.Code)
		case op == "list" && e.Event == "done":
			printDevices(c.out, e.Devices)
		case e.Message != "":
			fmt.Fprintln(c.out, e.Message)
		}
		return ""
	})
	if err != nil {
		return c.fail("device "+op, err)
	}
	return exitOK
}

func printDevices(w io.Writer, list []deviceInfo) {
	if len(list) == 0 {
		fmt.Fprintln(w, "还没有登记任何设备")
		return
	}
	status := map[string]string{statusActive: "有效", statusRevoked: "已吊销", "expired": "已过期"}
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\t设备名\t状态\tSSH\t证书到期\t最近使用\t会话")
	for _, d := range list {
		last, ssh := "从未", "否"
		if !d.LastSeen.IsZero() {
			last = d.LastSeen.Local().Format("2006-01-02 15:04")
		}
		if d.SSH {
			ssh = "是"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%d\n", d.ID, d.Label, status[d.Status], ssh, d.NotAfter.Local().Format("2006-01-02"), last, d.Sessions)
	}
	tw.Flush()
}

func (c cli) sessions(args []string) int {
	if len(args) > 0 && (args[0] == "-h" || args[0] == "--help") {
		fmt.Fprint(c.out, sessionsUsage)
		return exitOK
	}
	if len(args) == 0 || args[0] != "revoke" {
		return c.usage("sessions", "缺少操作：revoke")
	}
	fs, state := newFlags("sessions revoke")
	all, id := fs.Bool("all", false, ""), fs.String("device", "", "")
	if code, done := c.parse(fs, sessionsUsage, args[1:], 0, "state"); done {
		return code
	}
	if *all == (*id != "") {
		return c.usage("sessions revoke", "--all 与 --device 必须且只能给一个")
	}
	err := controlCall(context.Background(), *state, controlRequest{Op: "sessions-revoke", ID: *id}, func(e controlEvent) string {
		fmt.Fprintln(c.out, e.Message)
		return ""
	})
	if err != nil {
		return c.fail("sessions revoke", err)
	}
	return exitOK
}

func (c cli) enroll(args []string) int {
	fs := flag.NewFlagSet("enroll", flag.ContinueOnError)
	code, ca, out := fs.String("code", "", ""), fs.String("ca", "", ""), fs.String("out", "", "")
	if code, done := c.parse(fs, enrollUsage, args, 0, "code", "ca", "out"); done {
		return code
	}
	if *code == "-" {
		*code, _ = bufio.NewReader(io.LimitReader(c.in, 4<<10)).ReadString('\n')
	}
	ctx, stop := signalContext()
	defer stop()
	ctx, cancel := context.WithTimeout(ctx, enrollWindow)
	defer cancel()
	id, err := enrollToFiles(ctx, *code, *ca, *out, func(fp string) {
		fmt.Fprintf(c.out, "本机公钥指纹：%s\n请在家里终端核对后按 y…\n", shortFingerprint(fp))
	})
	if err != nil {
		return c.fail("enroll", err)
	}
	fmt.Fprintf(c.out, "登记完成，设备 ID：%s\n证书与私钥已写入 %s\n", id, *out)
	return exitOK
}

func (c cli) wrap(args []string) int {
	fs := flag.NewFlagSet("wrap", flag.ContinueOnError)
	file := fs.String("launch-url", "", "")
	if code, done := c.parse(fs, wrapUsage, args, -1, "launch-url"); done {
		return code
	}
	if fs.NArg() == 0 {
		return c.usage("wrap", "缺少要运行的命令")
	}
	code, err := wrap(*file, fs.Args(), c.in, c.out, c.err)
	if err != nil {
		return c.fail("wrap", errors.New("无法启动被包住的命令"))
	}
	return code
}
