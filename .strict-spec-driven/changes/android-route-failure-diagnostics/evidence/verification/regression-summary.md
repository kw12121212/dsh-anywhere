# android-route-failure-diagnostics per-change 回归摘要（脱敏）

- 日期：2026-12-30（Asia/Shanghai）
- worktree：`~/Code/.worktrees/dsh-anywhere-android-route-failure-diagnostics`（分支 `android-route-failure-diagnostics`，基点 dev `fd95db48`）
- 被测提交：`b0a1f31a9523fcc164726f4bc8946c12cc433e86`
- 命令：`tasks.yaml` 的 `per-change-regression` 原样执行（`cd` 之后 590B，sha256 前缀 `b151f0513cd0164a`；已核对等于 config.yaml 完整回归命令去掉完整 e2e 段）
- 退出码：**0**（一次通过，339 秒）
- 原始日志：仓外 `~/.local/share/dsh-handoff/android-route-failure-diagnostics/evidence/regression.log`（0600，不入库）

| 阶段 | 结果 |
|---|---|
| vitest（`npm run test:coverage`） | **Test Files 188 passed (188)**；**Tests 2701 passed (2701)**（与基线相同，本单不改桌面端） |
| 行覆盖率（All files） | **90.11% Lines**（门槛 80%） |
| Android core | **156 个文件、1603 条、0 失败、0 跳过**（基线 155 / 1591，新增 12 条）；BUILD SUCCESSFUL in 1m 47s |
| Go 5 项 | 全部实跑通过：`diagfix 5.160s`、`diagserve 12.878s`、`dsh-relay 9.208s`、`dsh-authgw 34.147s`、`dsh-access 19.070s` |
| 像素 6 项 | 令牌、图集、场景规格与夹具、原型图、未本地化中文扫描（138 个文件）、入口可达性扫描（156/159）全部通过 |

日志的 vitest 段里有「像素图集校验失败」「原型图不一致」字样，是校验脚本负向用例的预期输出。

app 单测不在这条命令里，由任务 `app-route-failure-diagnostics` 跑过：5 个文件、44 条、0 失败。

未跑完整 e2e：按 `ci-regression` 的 `per-change-no-full-e2e`，留到 1.28.0 发版前。没有在真机上验证，也还没有取到真实的公网中转失败报告。
