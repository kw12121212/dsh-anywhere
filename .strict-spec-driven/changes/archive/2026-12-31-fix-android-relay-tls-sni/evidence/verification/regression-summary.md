# fix-android-relay-tls-sni per-change 回归摘要（脱敏）

- 日期：2026-12-31（Asia/Shanghai）
- worktree：`~/Code/.worktrees/dsh-anywhere-fix-android-relay-tls-sni`（分支 `fix-android-relay-tls-sni`，基点 dev `7ad70c44`）
- 被测提交：`b72f407c46b8ec54236064471f8e3958ade719ec`，开始与结束时工作树都干净
- 命令：`tasks.yaml` 的 `per-change-regression` 原样执行（`cd` 之后 590B，sha256 前缀 `b151f0513cd0164a`）
- 退出码：**0**（只跑一次，17:27:45–17:32:34，289 秒）
- 原始日志：仓外 `~/.local/share/dsh-handoff/fix-android-relay-tls-sni/evidence/`（0600，不入库）：`regression.log`、`go-uncached.log`、`mutation-drill.log`

| 阶段 | 结果 |
|---|---|
| vitest（`npm run test:coverage`） | **Test Files 190 passed (190)**；**Tests 2717 passed (2717)**（基线 189 / 2710，新增 1 个文件 7 条） |
| 行覆盖率（All files） | **90.12% Lines**（16691/18520；门槛 80%） |
| Android core | **157 个文件、1611 条、0 失败、0 跳过**（基线 156 / 1603，新增 1 个文件 8 条）；BUILD SUCCESSFUL in 1m 43s |
| Go 5 项 | `diagfix 4.815s`、`dsh-authgw 34.930s`、`dsh-access 20.532s` 实跑通过；`diagserve`、`dsh-relay` 在回归里是缓存结果，另用 `-count=1` 实跑通过（diagserve 12.800s；dsh-relay 9.058s） |
| 像素 6 项 | 令牌、图集、场景规格与夹具、原型图、未本地化中文扫描（138 个文件）、入口可达性扫描（156/159）全部通过 |

日志的 vitest 段里有「缺失」「生成失败」字样，是校验脚本负向用例的预期输出。

未跑完整 e2e：留到 1.28.1 发版前。未在 Android 真机或模拟器、受拦截的蜂窝网络上验证：见 design 的 `pre-release-android-device-gate`，是 1.28.1 候选报批前的必过项。
