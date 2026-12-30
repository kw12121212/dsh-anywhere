# home-route-speed-test per-change 回归摘要（脱敏）

- 日期：2026-12-30（Asia/Shanghai）
- worktree：`~/Code/.worktrees/dsh-anywhere-home-route-speed-test`（分支 `home-route-speed-test`，基点 dev `716c815d`）
- 被测提交：`4955cfc297dce9ee93e782e0f2996c02e4e872b5`
- 命令：`tasks.yaml` 的 `per-change-regression` 原样执行（`cd` 之后 590B，sha256 前缀 `b151f0513cd0164a`；已核对等于 config.yaml 完整回归命令去掉完整 e2e 段）
- 退出码：第 1 次 **1**（292 秒，见下）；第 2 次在同一提交上原样重跑 **0**（297 秒）
- 原始日志：仓外 `~/.local/share/dsh-handoff/home-route-speed-test/evidence/`（0600，不入库）：`regression.log`（第 2 次）、`regression-attempt1-failed.log`（第 1 次）

| 阶段 | 结果（第 2 次） |
|---|---|
| vitest（`npm run test:coverage`） | **Test Files 188 passed (188)**；**Tests 2701 passed (2701)**（上一单 187 / 2674） |
| 行覆盖率（All files） | **90.11% Lines**（门槛 80%）；`speed-test.ts` 行覆盖 100% |
| Android core | **155 个文件、1591 条、0 失败**（上一单 154 / 1584）；BUILD SUCCESSFUL in 1m 42s |
| Go 5 项 | `ok dsh-authgw 34.355s`、`ok dsh-access 21.339s`；`diagfix`、`diagserve`、`dsh-relay` 为 cached，第 1 次实跑通过（5.174s / 12.861s / 9.039s） |
| 像素 6 项 | 令牌、图集、场景规格与夹具、原型图、未本地化中文扫描（138 个文件）、入口可达性扫描（156/159）全部通过 |

## 第 1 次失败的原因

`tools/dsh-authgw` 的 `TestExportFailureIsReported`（`gateway_test.go:825`、`:832`）失败，与本 change 无关：本 change 没有改动 `tools/`。
这条用例用「文件里不含 `cdcd`」判断登记失败的假设备（指纹为重复的 `cd`）没有残留，而随机生成的真设备指纹这次恰好含有 `cdcd`。
每个 SHA-256 十六进制指纹约有千分之一的概率撞上。单独重复 150 次全部通过。`tools/` 在本 change 的禁改范围内，没有修改，留待另行处理。

## 定向 e2e

`pixel-preload-e2e-sync` 的 4 个 spec：**30 passed**，0 failed（`targeted-e2e.log`）。

未跑完整 e2e：按 `ci-regression` 的 `per-change-no-full-e2e`，留到 1.28.0 发版前。没有在真机上、也没有对真实的三条路线测过速。

## 合并前在新基线上重跑

- 分支 rebase 到 dev `9b80492e`（`fix-e2e-stream-stringdecoder`），无冲突；`git range-diff` 显示 18 个提交的补丁逐个等同。上文的 `4955cfc2` 对应 rebase 后的 `f45f56ea`
- 被测提交：`7162174a3bc233edac59599df702042ca4b95cd8`；`strict-spec-cli verify` 退出 0（valid、9/9、0 pending、0 open）
- 同一条 590B 命令：退出码 **0**（233 秒），日志 `regression-rebased.log`

| 阶段 | 结果 |
|---|---|
| vitest | **188 个文件 / 2701 条全部通过**，行覆盖率 **90.11%** |
| Android core | **155 个文件、1591 条、0 失败**；BUILD SUCCESSFUL in 1m 43s |
| Go 5 项 | 全部 ok，均为 cached（源码与上文实跑时相同） |
| 像素 6 项 | 全部通过 |
| 定向 e2e（4 个 spec，命令同 `pixel-preload-e2e-sync`） | 退出码 **0**，**30 passed**，日志 `targeted-e2e-rebased.log` |
