# home-route-manual-selection per-change 回归摘要（脱敏）

- 日期：2026-12-30（Asia/Shanghai）
- worktree：`~/Code/.worktrees/dsh-anywhere-home-route-manual-selection`（分支 `feat/home-route-manual-selection`，基点 dev `69a587db`）
- 被测提交：`035333fdcd062e3031bf7901b06e7086599d3428`
- 命令：`tasks.yaml` 的 `per-change-regression` 原样执行（`cd` 之后 590B，sha256 前缀 `b151f051`）
- 退出码：**0**（一次通过，用时 5 分 36 秒）
- 原始日志：仓外 `~/.local/share/dsh-handoff/home-route-manual-selection/evidence/regression.log`（0600，不入库）

| 阶段 | 结果 |
|---|---|
| vitest（`npm run test:coverage`） | **Test Files 186 passed (186)**；**Tests 2665 passed (2665)**（上一单合入后 185 / 2631） |
| 行覆盖率（All files） | **90.01% Lines**（门槛 80%） |
| Android core | **154 个文件、1584 条、0 失败**（上一单 1575）；BUILD SUCCESSFUL in 1m 44s |
| Go 5 项 | `ok diagfix 6.206s`、`ok diagserve 13.183s`、`ok dsh-relay 9.197s`、`ok dsh-authgw 33.733s`、`ok dsh-access 24.046s` |
| 像素 6 项 | 令牌、图集、场景规格与夹具、原型图、未本地化中文扫描（138 个文件）、入口可达性扫描（155/158）全部通过 |

## 定向 e2e

`pixel-preload-closed-list-sync` 的 4 个 spec：**30 passed**，0 failed（`targeted-e2e.log`）。
另补跑未改动的 `e2e/home-access.spec.ts`：**8 passed**。

未跑完整 e2e：按 `ci-regression` 的 `per-change-no-full-e2e`，留到发版前。

## 顺带修正的偶发失败

`src/main/home/runtime.test.ts` 的「失败时清除，说明里不含配对码」（上一单新增）偶发超时：配对码先于登记请求显示，测试可能在请求到达之前就作答。
基线 `69a587db` 并行重复 48 次失败 16 次；补一步「等登记请求到达」后同样 48 次失败 0 次。断言没有改动，生产代码没有涉及。
