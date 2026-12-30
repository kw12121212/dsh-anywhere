# authgw-enroll-two-sided-confirm per-change 回归摘要（脱敏）

- 日期：2026-12-30（Asia/Shanghai）
- worktree：`~/Code/.worktrees/dsh-anywhere-authgw-enroll-two-sided-confirm`（分支 `fix/authgw-enroll-two-sided-confirm`，基点 dev `831b3276`）
- 被测提交：`3fa56d5c62f076b8618222a7427aebfa8d25f695`
- 命令：`tasks.yaml` 的 `per-change-regression` 原样执行（590B，sha256 前缀 `b151f051`；即完整回归命令去掉完整 e2e 段）
- 退出码：**0**
- 原始日志：仓外 `~/.local/share/dsh-handoff/authgw-enroll-two-sided-confirm/evidence/regression.log`（0600，不入库）

| 阶段 | 结果 |
|---|---|
| vitest（`npm run test:coverage`） | **Test Files 183 passed (183)**；**Tests 2595 passed (2595)** |
| 行覆盖率（All files） | **89.9% Lines**（门槛 80%） |
| Android core | **154 个文件、1575 条、0 失败**；BUILD SUCCESSFUL in 1m 32s |
| Go 5 项 | `ok diagfix 4.913s`、`ok diagserve 12.897s`、`ok dsh-relay 9.059s`、`ok dsh-authgw 32.701s`、`ok dsh-access 19.827s` |
| 像素 6 项 | 令牌、图集、场景规格与夹具、原型图、未本地化中文扫描（137 个文件）、入口可达性扫描（155/158）全部通过 |

Android app 单元测试不在这条命令里，由 `android-two-sided-confirm` 任务单独执行：2 个文件、38 条、0 失败。

未跑完整 e2e：按 `ci-regression` 的 `per-change-no-full-e2e`，留到发版前。

## 归档前重跑

- 被测提交：`653f509743b2282f0fc8dda0d39a7cf715fa60fd`（基点仍是最新 dev `831b3276`，没有前移）
- 同一条命令，退出码：**0**；原始日志：仓外 `evidence/regression-archive.log`（0600，不入库）
- vitest 183 个文件、2595 条，行覆盖 89.9%；Android core 154 个文件、1575 条、0 失败，BUILD SUCCESSFUL in 1m 30s；Go 5 项 ok（源码未变，均为 cached）；像素 6 项通过
