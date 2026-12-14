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
  diagfix round [flags]          执行一轮诊断流水线
  diagfix reconcile [flags]      对账 state 分支记录与 git 真实状态

子命令:
  round       采集 diagserve open 诊断、按堆栈指纹聚簇、分诊、单次串行恰选 0 或 1 个 issue、
              幂等准备 worktree 与短分支、产出报告并推送飞书日报；round 内读 state 后自动对账
  reconcile   遍历 state 分支记录做末端提交三级解析，判已合入自动置 approved、补 merged_at
              （默认只读打印对账计划，--write 才落盘）

约定:
  -h, --help    打印用法后退出 0，零副作用
  修复合并永远由老板批准后人工执行；本工具不实现任何 merge/push/tag 能力
`

const roundUsage = `diagfix round — 执行一轮诊断流水线

用法:
  diagfix round [--dry-run] [--repo <path>] [--diagserve-bin <path>] [--rules <path>] [--from-snapshot <path>] [--notify-force] [--no-notify]

流程:
  collect → cluster → triage → reconcile → select → prepare → report → notify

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

const reconcileUsage = `diagfix reconcile — 对账 state 分支记录与 git 真实状态

用法:
  diagfix reconcile [--repo <path>] [--write]

说明:
  遍历 state.json 的分支记录做末端提交三级解析（branch_tip → refs/heads 末端 →
  dev 上消息含「pca <短号>」「diagserve <短号>」或「fix/diag-<短号>」且触及
  app 代码目录的提交），判已合入自动置 approved=true、补 merged_at；refs 不在且
  未判出已合入的分支单列为已放弃（供防回退守卫放行）。round 内读 state 后自动
  对账，不依赖本子命令。

参数:
  --repo     仓库路径（默认 /home/wx766/Code/dsh-anywhere）
  --write    应用对账结果并落盘（默认只读，跑后 state 文件字节不变）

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
	case "reconcile":
		opts, code, help := parseReconcileFlags(args[1:])
		if code != 0 {
			return code
		}
		if help {
			return 0 // -h 已打印用法，直接退出 0，零副作用
		}
		if err := runReconcile(opts); err != nil {
			fmt.Fprintf(os.Stderr, "diagfix reconcile: %v\n", err)
			return 1
		}
		return 0
	default:
		fmt.Fprintf(os.Stderr, "未知子命令: %s\n", args[0])
		fmt.Fprint(os.Stderr, usageText)
		return 2
	}
}
