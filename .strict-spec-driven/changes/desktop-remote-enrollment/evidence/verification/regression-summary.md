# desktop-remote-enrollment per-change 回归摘要（脱敏）

- 日期：2026-12-30（Asia/Shanghai）
- worktree：`~/Code/.worktrees/dsh-anywhere-desktop-remote-enrollment`（分支 `feat/desktop-remote-enrollment`，基点 dev `bf5bdf75`）
- 被测提交：`bf377ffe1c34b6b9ffab9e047b2443863fd7f68c`
- 命令：`tasks.yaml` 的 `per-change-regression` 原样执行（`cd` 之后 590B，sha256 前缀 `b151f051`；与 `config.yaml` 完整回归命令去掉完整 e2e 段逐字一致）
- 退出码：**0**
- 原始日志：仓外 `~/.local/share/dsh-handoff/desktop-remote-enrollment/evidence/regression.log`（0600，不入库）

| 阶段 | 结果 |
|---|---|
| vitest（`npm run test:coverage`） | **Test Files 185 passed (185)**；**Tests 2631 passed (2631)**（基线 183 / 2595） |
| 行覆盖率（All files） | **89.97% Lines**（门槛 80%） |
| Android core | **154 个文件、1575 条、0 失败**；BUILD SUCCESSFUL in 1m 31s |
| Go 5 项 | `ok diagfix`、`ok diagserve`、`ok dsh-relay`、`ok dsh-authgw`（源码未变，cached；第一次执行分别为 5.211s、12.891s、9.143s、32.691s）、`ok dsh-access 19.852s` |
| 像素 6 项 | 令牌、图集、场景规格与夹具、原型图、未本地化中文扫描（137 个文件）、入口可达性扫描（155/158）全部通过 |

## 第一次执行失败，原因在执行环境

第一次执行退出码 1：`dsh-access` 的 `TestStepRollbackRequiresVerifiableSave/gateway` 报「原程序的权限没有恢复：700」。原因是执行用的包装脚本为保护日志设了 `umask 077`，测试建出的 0750 文件因此变成 0700。单独对照：`umask 077` 失败，`umask 022` 通过；本次变更没有改 `tools/dsh-access`。去掉包装脚本里的 umask 后，整条命令重新执行，结果如上。失败日志留在仓外 `evidence/regression-attempt1-umask077.log`（0600）。

未跑完整 e2e：按 `ci-regression` 的 `per-change-no-full-e2e`，留到发版前。
