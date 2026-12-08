// diagfix — dsh-anywhere 诊断分诊与修复候选流水线（确定性 CLI）。
//
// 一条 round 命令完成：collect → cluster → triage → select → prepare → report → notify。
// 本工具永不合并、永不 push、永不打 tag：修复合并只由老板批准后由人执行。
package main

import (
	"fmt"
	"os"
)

const usageText = `diagfix — dsh-anywhere 诊断分诊与修复候选流水线

用法:
  diagfix round [flags]    执行一轮诊断流水线

子命令:
  round    采集 diagserve open 诊断、按堆栈指纹聚簇、分诊、单次串行恰选 0 或 1 个 issue、
           幂等准备 worktree 与短分支、产出报告并推送飞书日报

约定:
  -h, --help    打印用法后退出 0，零副作用
  修复合并永远由老板批准后人工执行；本工具不实现任何 merge/push/tag 能力
`

const roundUsage = `diagfix round — 执行一轮诊断流水线

用法:
  diagfix round [--dry-run] [--repo <path>] [--diagserve-bin <path>] [--rules <path>] [--from-snapshot <path>] [--notify-force] [--no-notify]

流程:
  collect → cluster → triage → select → prepare → report → notify

参数:
  --dry-run          只读模式：不取锁、不落盘、不发消息，stdout 输出计划 JSON
  --repo             仓库路径（默认 /home/wx766/Code/dsh-anywhere）
  --diagserve-bin    diagserve 可执行路径（默认 ~/.local/bin/diagserve，缺失时兜底 PATH 查找）
  --rules            外部 rules.json，覆盖内嵌默认规则
  --from-snapshot    离线夹具路径，替代真实 diagserve 采集（测试与演练用）
  --notify-force     当日已通知也强制重发飞书日报
  --no-notify        准备轮：只落盘报告与状态，不推送飞书（修复后最终轮不带它推一次；与 --notify-force 互斥）

退出码:
  0 成功；1 运行失败；2 参数不合法
`

func main() {
	os.Exit(runMain(os.Args[1:]))
}

func runMain(args []string) int {
	if len(args) == 0 {
		fmt.Print(usageText)
		return 0
	}
	switch args[0] {
	case "-h", "--help", "help":
		fmt.Print(usageText)
		return 0
	case "round":
		opts, code, help := parseRoundFlags(args[1:])
		if code != 0 {
			return code
		}
		if help {
			return 0 // -h 已打印用法，直接退出 0，零副作用
		}
		if err := runRound(opts); err != nil {
			fmt.Fprintf(os.Stderr, "diagfix round: %v\n", err)
			return 1
		}
		return 0
	default:
		fmt.Fprintf(os.Stderr, "未知子命令: %s\n", args[0])
		fmt.Fprint(os.Stderr, usageText)
		return 2
	}
}
