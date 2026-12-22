// diagserve — dsh-anywhere 专用诊断接收服务与查询 CLI（纯标准库单文件二进制）。
//
// 仅接收 dsh_android / dsh_desktop / dsh_office 平台脱敏诊断报告。管理接口只监听本机地址；
// 可选的三个对外入口只提供发现内容、更新下载与诊断上报。诊断数据不进入任何导出或备份。
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
)

const (
	exitOK      = 0
	exitFailure = 1
	exitUsage   = 2
)

const (
	defaultListenAddr = "127.0.0.1:18791"
	defaultServerURL  = "http://127.0.0.1:18791"
	defaultPcaURL     = "http://127.0.0.1:18790"
)

const rootUsage = `diagserve — dsh-anywhere 专用诊断接收服务与查询 CLI

用法:
  diagserve <子命令> [flags]

子命令:
  serve     启动接收服务（管理接口只在本机；可选开启对外入口）
  list      列出聚合 issue（支持 --status / --platform / --json）
  show      查看单个 issue 及其保留的事件明细（支持 --json）
  status    变更单个 issue 状态（open / resolved）
  import    经 pca CLI 只读导出 dsh 两平台历史条目并按原 id 一次性导入

约定:
  -h, --help    打印用法后退出 0，零副作用
  退出码: 0 成功；1 运行失败；2 参数不合法
`

const serveUsage = `diagserve serve — 启动诊断接收、应用更新分发与路线发现服务

用法:
  diagserve serve [--listen <loopback:port>] [--store <path>] [--updates-dir <dir>]
                  [--public-host <域名> --public-lan <局域网IP> [--public-relay <公网IP或域名>]
                   --tls-cert <pem> --tls-key <pem> --device-ca <pem> --devices <devices.json>]

参数:
  --listen       本机监听地址，必须为 loopback（默认 $DIAGSERVE_LISTEN 或 127.0.0.1:18791）
  --store        JSON 存储文件路径（默认 $DIAGSERVE_STORE 或 ~/.local/share/dsh-diagserve/store.json）
  --updates-dir  /dsh-updates/ 只读更新分发目录（默认 $DIAGSERVE_UPDATES_DIR 或 ~/.local/share/dsh-diagserve/updates）

对外入口（都不给则不开启；除 --public-relay 外要么全给，要么全不给）:
  --public-host    客户端使用的规范域名，服务端证书必须包含它
  --public-lan     家里局域网 IPv4；在它的 18791 端口开 HTTPS 入口
  --public-relay   公网中转地址，只写进发现内容；省略则不列出这条路线
  --tls-cert, --tls-key   服务端证书与私钥；每次握手重读，续期后不用重启
  --device-ca      设备 CA 证书（dsh-authgw 状态目录里的 device-ca.pem）
  --devices        设备名单（dsh-authgw 导出的 export/devices.json），每次请求检查是否有变化

固定地址: 公网中转入口 127.0.0.1:18792（必须带 PROXY protocol v2 头与设备证书），
          Tailscale 入口 127.0.0.1:18793（HTTP，只能放在 tailscale serve 后面）
对外入口只提供发现内容、更新下载与诊断上报，不提供管理接口。

退出码:
  0 优雅退出；1 运行失败；2 参数不合法
`

const listUsage = `diagserve list — 列出聚合 issue

用法:
  diagserve list [--status open|resolved|all] [--platform dsh_android|dsh_desktop|dsh_office|all] [--cursor <cursor>] [--limit <n>] [--server <url> | --store <path>] [--json]

参数:
  --status      状态筛选：open、resolved 或 all（默认 all）
  --platform    平台筛选：dsh_android、dsh_desktop、dsh_office 或 all（默认 all）
  --cursor      分页游标
  --limit       每页条数（1..200；不传 --limit 与 --cursor 时自动翻页返回全量，仅单页分页默认 50）
  --server      已运行 serve 的本机基地址（默认 $DIAGSERVE_URL 或 http://127.0.0.1:18791）
  --store       直接只读指定 JSON 存储文件（与 --server 互斥）
  --json        以 JSON 输出（契约与 diagfix 消费格式字节级一致）

退出码:
  0 成功；1 运行失败；2 参数不合法
`

const showUsage = `diagserve show — 查看单个 issue 及其保留事件

用法:
  diagserve show <issue-id> [--server <url> | --store <path>] [--json]

参数:
  --server    已运行 serve 的本机基地址（默认 $DIAGSERVE_URL 或 http://127.0.0.1:18791）
  --store     直接只读指定 JSON 存储文件（与 --server 互斥）
  --json      以 JSON 输出（契约与 diagfix 消费格式字节级一致）

退出码:
  0 成功；1 运行失败；2 参数不合法
`

const statusUsage = `diagserve status — 变更单个 issue 状态

用法:
  diagserve status <issue-id> <open|resolved> [--version <n>] [--server <url> | --store <path>] [--json]

参数:
  --version   乐观锁版本号（>0 时校验版本一致，不传则按当前版本更新）
  --server    已运行 serve 的本机基地址（默认 $DIAGSERVE_URL 或 http://127.0.0.1:18791）
  --store     直接读写指定 JSON 存储文件（与 --server 互斥；离线用）
  --json      以 JSON 输出更新后的 issue

退出码:
  0 成功；1 运行失败；2 参数不合法
`

const importUsage = `diagserve import — 从 pca 只读导出 dsh 两平台历史条目并按原 id 一次性导入

用法:
  diagserve import [--pca-bin <path>] [--pca-server <url>] [--server <url> | --store <path>] [--json]

参数:
  --pca-bin     pca 可执行路径（默认 ~/.local/bin/pca，缺失时兜底 PATH）
  --pca-server  pca 本机 loopback 基地址（仅 CLI 导出失败时三级兜底，默认 http://127.0.0.1:18790）
  --server      写入已运行 diagserve 的本机基地址（默认 $DIAGSERVE_URL 或 http://127.0.0.1:18791）
  --store       直接写入指定 JSON 存储文件（与 --server 互斥；冷启动前导入用）
  --json        以 JSON 输出导入与核对摘要

退出码:
  0 成功；1 运行失败；2 参数不合法
`

func main() {
	os.Exit(runMain(os.Args[1:], os.Stdout, os.Stderr))
}

func runMain(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprint(stdout, rootUsage)
		return exitOK
	}
	switch args[0] {
	case "-h", "--help", "help":
		fmt.Fprint(stdout, rootUsage)
		return exitOK
	case "serve":
		return runServeCmd(args[1:], stdout, stderr)
	case "list":
		return runListCmd(args[1:], stdout, stderr)
	case "show":
		return runShowCmd(args[1:], stdout, stderr)
	case "status":
		return runStatusCmd(args[1:], stdout, stderr)
	case "import":
		return runImportCmd(args[1:], stdout, stderr)
	default:
		fmt.Fprintf(stderr, "diagserve: 未知子命令 %q\n", args[0])
		fmt.Fprint(stderr, rootUsage)
		return exitUsage
	}
}

// wantsHelp 在不产生任何副作用的前提下判断参数列表中是否请求帮助（支持位置参数前后任意位置的 -h/--help）。
func wantsHelp(args []string, valueFlags map[string]bool) bool {
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			return false
		}
		if a == "-h" || a == "--help" {
			return true
		}
		if len(a) > 1 && a[0] == '-' {
			name := a[1:]
			if len(name) > 0 && name[0] == '-' {
				name = name[1:]
			}
			// --flag=value 形式自带值，不消耗下一个参数
			hasEq := false
			for j := 0; j < len(name); j++ {
				if name[j] == '=' {
					hasEq = true
					break
				}
			}
			if !hasEq && valueFlags[name] {
				i++
			}
		}
	}
	return false
}

// extractPositionals 从参数列表分离位置参数与 flag 参数，使 <id> 可写在 flags 之前或之后。
func extractPositionals(args []string, valueFlags map[string]bool) (pos []string, flagArgs []string) {
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		if len(a) > 1 && a[0] == '-' {
			flagArgs = append(flagArgs, a)
			name := a[1:]
			if len(name) > 0 && name[0] == '-' {
				name = name[1:]
			}
			hasEq := false
			for j := 0; j < len(name); j++ {
				if name[j] == '=' {
					hasEq = true
					break
				}
			}
			if !hasEq && valueFlags[name] && i+1 < len(args) {
				i++
				flagArgs = append(flagArgs, args[i])
			}
			continue
		}
		pos = append(pos, a)
	}
	return pos, flagArgs
}

var serveValueFlags = map[string]bool{"listen": true, "store": true, "updates-dir": true, "public-host": true, "public-lan": true, "public-relay": true,
	"tls-cert": true, "tls-key": true, "device-ca": true, "devices": true}

func runServeCmd(args []string, stdout, stderr io.Writer) int {
	if wantsHelp(args, serveValueFlags) {
		fmt.Fprint(stdout, serveUsage)
		return exitOK
	}
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() { fmt.Fprint(stderr, serveUsage) }
	listen := fs.String("listen", "", "本机监听地址（必须 loopback）")
	storePath := fs.String("store", "", "JSON 存储文件路径")
	updatesDir := fs.String("updates-dir", "", "只读更新分发目录")
	var pub publicConfig
	fs.StringVar(&pub.host, "public-host", "", "规范域名")
	fs.StringVar(&pub.lan, "public-lan", "", "局域网 IPv4")
	fs.StringVar(&pub.relay, "public-relay", "", "公网中转地址")
	fs.StringVar(&pub.tlsCert, "tls-cert", "", "服务端证书")
	fs.StringVar(&pub.tlsKey, "tls-key", "", "服务端私钥")
	fs.StringVar(&pub.deviceCA, "device-ca", "", "设备 CA 证书")
	fs.StringVar(&pub.devices, "devices", "", "设备名单")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return exitOK
		}
		return exitUsage
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "diagserve serve: 不接受位置参数 %v\n", fs.Args())
		return exitUsage
	}
	public, err := newPublicConfig(pub)
	if err != nil {
		fmt.Fprintf(stderr, "diagserve serve: %v\n", err)
		return exitUsage
	}
	return runServe(serveOptions{listen: *listen, store: *storePath, updates: *updatesDir, public: public}, stderr)
}

func runListCmd(args []string, stdout, stderr io.Writer) int {
	valueFlags := map[string]bool{"status": true, "platform": true, "cursor": true, "limit": true, "server": true, "store": true}
	if wantsHelp(args, valueFlags) {
		fmt.Fprint(stdout, listUsage)
		return exitOK
	}
	fs := flag.NewFlagSet("list", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() { fmt.Fprint(stderr, listUsage) }
	status := fs.String("status", "all", "状态筛选")
	platform := fs.String("platform", "all", "平台筛选")
	cursor := fs.String("cursor", "", "分页游标")
	limit := fs.Int("limit", 0, "每页条数")
	server := fs.String("server", "", "服务基地址")
	storePath := fs.String("store", "", "本地存储文件路径")
	asJSON := fs.Bool("json", false, "以 JSON 输出")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return exitOK
		}
		return exitUsage
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "diagserve list: 不接受位置参数 %v\n", fs.Args())
		return exitUsage
	}
	return execList(*status, *platform, *cursor, *limit, *server, *storePath, *asJSON, stdout, stderr)
}

func runShowCmd(args []string, stdout, stderr io.Writer) int {
	valueFlags := map[string]bool{"server": true, "store": true}
	if wantsHelp(args, valueFlags) {
		fmt.Fprint(stdout, showUsage)
		return exitOK
	}
	pos, flagArgs := extractPositionals(args, valueFlags)
	fs := flag.NewFlagSet("show", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() { fmt.Fprint(stderr, showUsage) }
	server := fs.String("server", "", "服务基地址")
	storePath := fs.String("store", "", "本地存储文件路径")
	asJSON := fs.Bool("json", false, "以 JSON 输出")
	if err := fs.Parse(flagArgs); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return exitOK
		}
		return exitUsage
	}
	if len(pos) != 1 {
		fmt.Fprintln(stderr, "diagserve show: 需要且仅需要 1 个 issue id")
		fmt.Fprint(stderr, showUsage)
		return exitUsage
	}
	return execShow(pos[0], *server, *storePath, *asJSON, stdout, stderr)
}

func runStatusCmd(args []string, stdout, stderr io.Writer) int {
	valueFlags := map[string]bool{"version": true, "server": true, "store": true}
	if wantsHelp(args, valueFlags) {
		fmt.Fprint(stdout, statusUsage)
		return exitOK
	}
	pos, flagArgs := extractPositionals(args, valueFlags)
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() { fmt.Fprint(stderr, statusUsage) }
	version := fs.Int64("version", 0, "乐观锁版本号")
	server := fs.String("server", "", "服务基地址")
	storePath := fs.String("store", "", "本地存储文件路径")
	asJSON := fs.Bool("json", false, "以 JSON 输出")
	if err := fs.Parse(flagArgs); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return exitOK
		}
		return exitUsage
	}
	if len(pos) != 2 {
		fmt.Fprintln(stderr, "diagserve status: 需要 <issue-id> 与 <open|resolved>")
		fmt.Fprint(stderr, statusUsage)
		return exitUsage
	}
	return execStatus(pos[0], pos[1], *version, *server, *storePath, *asJSON, stdout, stderr)
}

func runImportCmd(args []string, stdout, stderr io.Writer) int {
	valueFlags := map[string]bool{"pca-bin": true, "pca-server": true, "server": true, "store": true}
	if wantsHelp(args, valueFlags) {
		fmt.Fprint(stdout, importUsage)
		return exitOK
	}
	fs := flag.NewFlagSet("import", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() { fmt.Fprint(stderr, importUsage) }
	pcaBin := fs.String("pca-bin", "", "pca 可执行路径")
	pcaServer := fs.String("pca-server", "", "pca 本机基地址")
	server := fs.String("server", "", "diagserve 服务基地址")
	storePath := fs.String("store", "", "本地存储文件路径")
	asJSON := fs.Bool("json", false, "以 JSON 输出")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return exitOK
		}
		return exitUsage
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "diagserve import: 不接受位置参数 %v\n", fs.Args())
		return exitUsage
	}
	return runImport(*pcaBin, *pcaServer, *server, *storePath, *asJSON, defaultImportDeps(), stdout, stderr)
}
