# authgw-remote-enroll-10min per-change 回归摘要（脱敏）

- 日期：2026-12-30（Asia/Shanghai）
- worktree：`~/Code/.worktrees/dsh-anywhere-authgw-remote-enroll-10min`（分支 `feat/authgw-remote-enroll-10min`）
- 被测提交：`e5aecab1eb7eabbb2a671c1b783af0dff619c63a`
- 命令：`tasks.yaml` 的 `per-change-regression` 原样执行（590B，sha256 前缀 `b151f051`；即完整回归命令去掉完整 e2e 段）
- 退出码：**0**
- 原始日志：仓外 `~/.local/share/dsh-handoff/authgw-remote-enroll-10min/evidence/regression.log`（0600，不入库）

| 阶段 | 结果 |
|---|---|
| vitest（`npm run test:coverage`） | **Test Files 183 passed (183)**；**Tests 2595 passed (2595)** |
| 行覆盖率（All files） | **89.9% Lines**（门槛 80%） |
| Android core | **154 个文件、1570 条、0 失败**；BUILD SUCCESSFUL in 1m 26s |
| Go 5 项 | `ok diagfix 4.929s`、`ok diagserve`（cached）、`ok dsh-relay`（cached）、`ok dsh-authgw 27.297s`、`ok dsh-access 20.245s` |
| 像素 6 项 | 令牌、图集、场景规格与夹具、原型图、未本地化中文扫描（137 个文件）、入口可达性扫描（155/158）全部通过 |

未跑完整 e2e：按 `ci-regression` 的 `per-change-no-full-e2e`，留到发版前。

## 归档前重跑

- 被测提交：`a3a2c9f6c20b720f12047b5a16d5ba3d092f111d`（基点仍是最新 dev `932b9ef1`，没有前移）
- 同一条命令，退出码：**0**；原始日志：仓外 `evidence/regression-archive.log`（0600，不入库）
- vitest 183 个文件、2595 条，行覆盖 89.9%；Android core 154 个文件、1570 条、0 失败，BUILD SUCCESSFUL in 1m 28s；Go 5 项 ok（源码未变，均为 cached）；像素 6 项通过
