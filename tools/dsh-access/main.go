// dsh-access — 公网接入的上线工具：签发服务证书、生成上线文件与步骤脚本、只读检查。
// 它自己不改服务、防火墙或 Tailscale 设置；那些动作都在生成的脚本里，先看后执行。
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"strings"
	"time"
)

const (
	exitOK      = 0
	exitFailure = 1
	exitUsage   = 2
)

var (
	nowFunc     = time.Now
	dialTimeout = 3 * time.Second
	dialTCP     = func(addr string) (net.Conn, error) { return net.DialTimeout("tcp4", addr, dialTimeout) }
	runCommand  = func(name string, args ...string) (string, error) {
		b, err := exec.Command(name, args...).Output()
		return string(b), err
	}
)

const rootUsage = `dsh-access — 公网接入的上线工具

用法:
  dsh-access <子命令> [参数]

子命令:
  certs issue | renew | status   家里网关、发现服务、SSH 门的服务端证书
  roots backup | bundle          离线备用根，以及打进安装包的公开根证书文件
  render                         按一份配置生成单元、防火墙脚本和上线步骤脚本
  check                          只读检查，并写出证据
  mapping                        从标准输入读 tailscale 的映射状态，打印某个端口指向哪里

约定:
  -h, --help    打印用法后退出 0，零副作用
  退出码: 0 成功；1 失败或检查未通过；2 参数不合法
  本工具不改动任何服务、防火墙或 Tailscale 设置。
`

const certsUsage = `dsh-access certs — 家里的服务端证书（gateway、discovery、ssh 三张）

用法:
  dsh-access certs issue  --dir <目录> --ca <LAN CA 证书> --ca-key <LAN CA 私钥> --host <规范主机名>
  dsh-access certs renew  --dir <目录> --ca <LAN CA 证书> --ca-key <LAN CA 私钥>
  dsh-access certs status --dir <目录> --ca <LAN CA 证书> --host <规范主机名>

issue 在目录里已有证书时报错，不覆盖。有效期 800 天。
renew 只换剩余不足 90 天的证书，沿用原私钥；各服务在下次握手时自动用上，不用重启。
status 有证书该续期、已过期、不配对、不是该 CA 签发、主机名不对或私钥对别人可读时退出 1。
`

const rootsUsage = `dsh-access roots — 根证书

用法:
  dsh-access roots backup --dir <离线目录>
  dsh-access roots bundle --root <在用的根证书> --backup <备用根证书> --out <文件>

backup 生成备用根；backup-root-key.pem 必须转到离线介质，不要留在本机。已有时不覆盖。
bundle 把两张公开证书合成一个文件，供打包 App 与桌面端时内置。
`

const renderUsage = `dsh-access render — 生成全部上线文件

用法:
  dsh-access render --config <site.json> --out <新目录>

配置项（全部必填，tailnet_ports 除外）:
  host             规范主机名
  lan_ip, lan_cidr 家里局域网地址与网段
  relay_ip         公网主机的公网 IPv4
  relay_ssh        公网主机在 ssh 配置里的名字
  home_tailnet_ip  家里主机的 Tailscale 地址
  bin_src          放着 dsh-access、dsh-authgw、dsh-relay、diagserve 四个新程序的目录（绝对路径）
  tailnet_ports    家里另外还有哪些 Tailscale 端口要确认公网主机连不到（可选）

任何一项有问题都不生成文件。
`

const checkUsage = `dsh-access check — 只读检查

用法:
  dsh-access check --config <site.json> --at <位置> --lan-ca <LAN CA 证书> --out <证据目录>

位置:
  home         家里主机
  lan          家里局域网中的另一台设备
  public       公网（不在家里网络，也不开 Tailscale）
  relay-host   公网主机

结论有三种：通过、失败、未验证。未验证表示从这个位置无法确认，不算通过。
有失败时退出 1。证据只有检查项、结论和时间，没有地址、日志原文或密钥。
`

const mappingUsage = `dsh-access mapping — 打印 tailscale serve 某个端口的去向

用法:
  tailscale serve status --json | dsh-access mapping --host <规范主机名> --port <端口>

输出 none、https <后端>、tcp <后端>、tcp+proxy2 <后端> 或 other。
`

func main() { os.Exit(runMain(os.Args[1:], os.Stdin, os.Stdout, os.Stderr)) }

type command struct {
	usage string
	flags []string

	run func(f map[string]string, in io.Reader, out io.Writer) error
}

var commands = map[string]command{
	"certs issue":  {certsUsage, []string{"dir", "ca", "ca-key", "host"}, issueCmd},
	"certs renew":  {certsUsage, []string{"dir", "ca", "ca-key"}, renewCmd},
	"certs status": {certsUsage, []string{"dir", "ca", "host"}, statusCmd},
	"roots backup": {rootsUsage, []string{"dir"}, backupCmd},
	"roots bundle": {rootsUsage, []string{"root", "backup", "out"}, bundleCmd},
	"render":       {renderUsage, []string{"config", "out"}, renderCmd},
	"check":        {checkUsage, []string{"config", "at", "lan-ca", "out"}, checkCmd},
	"mapping":      {mappingUsage, []string{"host", "port"}, mappingCmd},
}

// errUsage 表示参数值不合法，退出码为 2。
type errUsage string

func (e errUsage) Error() string { return string(e) }

func runMain(args []string, in io.Reader, out, errOut io.Writer) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprint(out, rootUsage)
		return exitOK
	}
	name, rest := args[0], args[1:]
	if group := map[string]string{"certs": certsUsage, "roots": rootsUsage}[name]; group != "" {
		if len(rest) > 0 && (rest[0] == "-h" || rest[0] == "--help") {
			fmt.Fprint(out, group)
			return exitOK
		}
		if len(rest) > 0 {
			name, rest = name+" "+rest[0], rest[1:]
		}
	}
	c, ok := commands[name]
	if !ok {
		fmt.Fprintf(errOut, "dsh-access: 未知子命令 %q\n%s", name, rootUsage)
		return exitUsage
	}
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.Usage = func() {}
	vals := map[string]*string{}
	for _, f := range c.flags {
		vals[f] = fs.String(f, "", "")
	}
	bad := func(msg string) int {
		fmt.Fprintf(errOut, "dsh-access %s: %s\n", name, msg)
		return exitUsage
	}
	if err := fs.Parse(rest); errors.Is(err, flag.ErrHelp) {
		fmt.Fprint(out, c.usage)
		return exitOK
	} else if err != nil {
		return bad(err.Error())
	}
	if fs.NArg() > 0 {
		return bad("不接受位置参数")
	}
	f := map[string]string{}
	for _, n := range c.flags {
		if *vals[n] == "" {
			return bad("缺少 --" + n)
		}
		f[n] = strings.TrimSuffix(*vals[n], "/")
	}
	err := c.run(f, in, out)
	var u errUsage
	switch {
	case errors.As(err, &u):
		return bad(u.Error())
	case err != nil:
		fmt.Fprintf(errOut, "dsh-access %s: %v\n", name, err)
		return exitFailure
	}
	return exitOK
}
