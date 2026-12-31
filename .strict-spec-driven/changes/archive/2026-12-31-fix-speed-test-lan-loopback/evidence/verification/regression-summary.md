# fix-speed-test-lan-loopback per-change 回归摘要（脱敏）

- 日期：2026-12-31（Asia/Shanghai）
- worktree：`~/Code/.worktrees/dsh-anywhere-fix-speed-test-lan-loopback`（分支 `fix-speed-test-lan-loopback`，基点 dev `30635613`）
- 被测提交：`3c7a720f495e62a05c1c06557950d8667a530372`
- 命令：`tasks.yaml` 的 `per-change-regression` 原样执行（`cd` 之后 590B，sha256 前缀 `b151f0513cd0164a`）
- 退出码：**0**（第 2 次；21:11:14 到 21:15:45）
- 原始日志：仓外 `~/.local/share/dsh-handoff/fix-speed-test-lan-loopback/evidence/regression.log`（0600，不入库）

| 阶段 | 结果 |
|---|---|
| vitest（`npm run test:coverage`） | **Test Files 190 passed (190)**；**Tests 2733 passed (2733)**（基线 190 / 2717，净增 16 条） |
| 行覆盖率（All files） | **90.18% Lines**（基线 90.12%，门槛 80%） |
| Android core | **157 个文件、1611 条、0 失败、0 跳过**；BUILD SUCCESSFUL in 1m 47s |
| Go 5 项 | 全部 ok；`dsh-access 27.023s` 实跑，其余 4 项是 Go 的缓存结果（输入没有变化） |
| 像素 6 项 | 令牌、图集、场景规格与夹具、原型图、未本地化中文扫描（138 个文件）、入口可达性扫描（156/159）全部通过 |

## 第 1 次退出码 1

第 1 次只有 `dsh-access` 的 `TestStepRollbackRequiresVerifiableSave/gateway` 失败（「原程序的权限没有恢复：700」），像素 6 项没有跑到。
原因是执行者启动命令前设了 `umask 077`，与 lesson `umask-077-dsh-access-umask-a67055` 相同，不是本变更引起的。
改回默认 umask（022）后单跑该用例通过，再原样重跑整条命令得到上表结果；代码没有改动。失败日志保留为同目录的 `regression-failed-1-umask.log`。

日志的 vitest 段里有「像素图集校验失败」「原型图不一致」字样，是校验脚本负向用例的预期输出。

未跑完整 e2e：留到 1.28.2 发版前。没有在真实的 Windows 同机环境验证。

## 合入最新 dev 后重跑（归档前）

- 被测提交：`eb1b6ee953ac4b3a288f7384c52e5dd4cade8fe2`，即本分支合入 dev `47ac595f`（`fix-android-anchor-quick-bottom`）后的合并提交，合并无冲突，本单仍是 16 个文件
- 命令：同一条 590B 命令（sha256 前缀 `b151f0513cd0164a`），默认 umask；21:24:20 到 21:28:47，**退出码 0**，只跑一次，前后工作树干净
- vitest 190 个文件、2733 条全过，行覆盖 90.18%；Android core BUILD SUCCESSFUL，157 个文件、1611 条、0 失败；Go 5 项 ok（均为缓存结果，输入没有变化）；像素 6 项通过
- 原始日志：仓外 `~/.local/share/dsh-handoff/fix-speed-test-lan-loopback/evidence/regression-after-dev-merge.log`（0600，不入库）
