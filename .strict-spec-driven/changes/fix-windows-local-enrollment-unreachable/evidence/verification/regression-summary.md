# fix-windows-local-enrollment-unreachable per-change 回归摘要（脱敏）

- 日期：2026-12-30（Asia/Shanghai）
- worktree：`~/Code/.worktrees/dsh-anywhere-fix-windows-local-enrollment-unreachable`（分支 `fix/windows-local-enrollment-unreachable`，基点 dev `0f55dc28`）
- 被测提交：`fac7b06c46dc4bea0a4e16f6915b7bd12dbf904f`
- 命令：`tasks.yaml` 的 `per-change-regression` 原样执行（590B，sha256 前缀 `b151f0513cd0164a`；已核对等于 config.yaml 完整回归命令去掉完整 e2e 段）
- 退出码：**0**（317 秒）
- 原始日志：仓外 `~/.local/share/dsh-handoff/fix-windows-local-enrollment-unreachable/evidence/regression.log`（0600，不入库）

| 阶段 | 结果 |
|---|---|
| vitest（`npm run test:coverage`） | **Test Files 187 passed (187)**；**Tests 2674 passed (2674)**（基线 186 / 2665，本单新增 1 个文件、9 条） |
| 行覆盖率（All files） | **90.02% Lines**（门槛 80%）；`enroll.ts` 行覆盖 100% |
| Android core | **154 个文件、1584 条、0 失败**；BUILD SUCCESSFUL in 2m 11s |
| Go 5 项 | `ok diagfix 5.424s`、`ok diagserve 12.987s`、`ok dsh-relay 9.073s`、`ok dsh-authgw`（cached，同一源码在变异复原后以 `-count=1` 实跑 35.290s 通过）、`ok dsh-access 22.269s` |
| 像素 6 项 | 令牌、图集、场景规格与夹具、原型图、未本地化中文扫描（138 个文件）、入口可达性扫描（155/158）全部通过 |

未跑完整 e2e：按 `ci-regression` 的 `per-change-no-full-e2e`，留到 1.28.0 发版前。没有在真实的 Windows + WSL 同机环境上登记过。
