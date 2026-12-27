# dsh-040-dsbot-0415-compat 完整回归摘要（脱敏）

- 日期：2026-12-27（Asia/Shanghai）
- worktree：`~/Code/.worktrees/dsh-anywhere-dsh-040-dsbot-0415-compat`（分支 `feat/dsh-040-dsbot-0415-compat`）
- 命令：`.strict-spec-driven/config.yaml` 的 `review_evidence.project_regression.command` 原样执行（仅前置 `cd` 到 worktree）
- 退出码：**0**
- 完整原始回归日志：仓外 `~/.local/share/dsh-handoff/dsh-040-dsbot-0415-compat/evidence/regression.log`（0600，未入库，含本机路径/主机信息故不提交）

## 关键数字

| 阶段 | 结果 |
|---|---|
| vitest 单元测试（`npm run test:coverage`） | **Test Files 180 passed (180)**；**Tests 2582 passed (2582)** |
| 行覆盖率（All files） | **89.9% Lines**（Statements 87.66 / Branches 81.09 / Functions 85.2；门槛 80%） |
| e2e（`xvfb-run -a npm run test:e2e`） | **226 passed (11.3m)** |
| Android core（`android/gradlew -p android/core test`） | **BUILD SUCCESSFUL in 1m 32s** |
| Go 5 项 | `ok diagfix`（cached）、`ok diagserve`（cached）、`ok dsh-relay`（cached）、`ok dsh-authgw`（cached）、`ok dsh-access 27.190s` |
| 像素 6 项 | 像素令牌校验通过；像素图集校验通过；场景规格与夹具校验通过；原型图校验通过；未本地化中文扫描通过（扫描 137 个文件）；入口可达性扫描通过（入口 5 个，可达 155/158） |

## 重试记录（非代码/测试问题）

- 第 1 次运行：外层 shell 误设 `umask 077`，导致 `dsh-access` 的 `TestStepRollbackRequiresVerifiableSave` 夹具文件权限变成 700（`rollback_upgrade_test.go:201: 原程序的权限没有恢复：700`），`dsh-access` FAIL、整条命令退出 1；其余阶段此前均已通过（vitest 180/2582、e2e 226、Android core、Go 前 4 项 ok）。失败原始日志保留在仓外 `~/.local/share/dsh-handoff/dsh-040-dsbot-0415-compat/evidence/regression-failed-1-umask.log`（0600）。
- 第 2 次运行：不设 `umask`（默认 022）原样重跑同一条命令，退出码 **0**，全部阶段通过（上表数字）。回归过程未改任何无关测试或放宽门禁；回归后未再改代码/测试。
