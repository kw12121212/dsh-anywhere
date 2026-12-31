# windows-lan-loopback-route per-change 回归摘要（脱敏）

- 日期：2026-12-31（Asia/Shanghai）
- worktree：`~/Code/.worktrees/dsh-anywhere-windows-lan-loopback-route`（分支 `windows-lan-loopback-route`，基点 dev `a7b3de02`）
- 被测提交（rebase 前）：`f55ba2ecbb4bcede0d38fa7b9d61c0a97b6ecb88`
- 命令：`tasks.yaml` 的 `per-change-regression` 原样执行（`cd` 之后 590B，sha256 前缀 `b151f0513cd0164a`；已核对等于 config.yaml 完整回归命令去掉完整 e2e 段）
- 退出码：**0**（第 3 次，281 秒；前两次退出 1，见下）
- 原始日志：仓外 `~/.local/share/dsh-handoff/windows-lan-loopback-route/evidence/`（0600，不入库）：`regression.log`、`regression-attempt1-failed.log`、`regression-attempt2-failed.log`、`authgw-uncached.log`

| 阶段 | 结果 |
|---|---|
| vitest（`npm run test:coverage`） | **Test Files 189 passed (189)**；**Tests 2710 passed (2710)**（基线 188 / 2701，新增 1 个文件 9 条） |
| 行覆盖率（All files） | **90.12% Lines**（门槛 80%） |
| Android core | **156 个文件、1603 条、0 失败、0 跳过**（与基线相同，本单不改 Android）；BUILD SUCCESSFUL in 1m 45s |
| Go 5 项 | `diagfix 5.174s`、`diagserve 12.919s`、`dsh-relay 9.081s`、`dsh-access 21.811s` 实跑通过；`dsh-authgw` 在回归里是缓存结果，另用 `-count=1` 实跑通过（35.147s） |
| 像素 6 项 | 令牌、图集、场景规格与夹具、原型图、未本地化中文扫描（138 个文件）、入口可达性扫描（156/159）全部通过 |

日志的 vitest 段里有「校验失败」「生成失败」字样，是校验脚本负向用例的预期输出。

## 前两次为什么失败

- 第 1 次：Android core 4 条计时用例失败（`HomeConnectorTest` 3 条、`HomeDirectoryTest` 1 条）。原因是变异演练 M8a 的第一版让测试进程无限循环，超时后只结束了外层命令，子进程残留并占用约 22 GB 内存，机器负载升到 80 以上。残留进程已结束。
- 第 2 次：`SettingsPanel.test.tsx` 的「偏好页音效区块监听 storage 事件」1 条失败。启动时上面的负载还没有完全回落；本单不改 `src/renderer/`，同一文件随后单独重复 9 遍全过。推断是高负载下的偶发，没有另外证实。

未跑完整 e2e：按 `ci-regression` 的 `per-change-no-full-e2e`，留到 1.28.0 发版前。没有在真实的 Windows + WSL 同机环境验证：要等网关与桌面端都更新后才能做。

## 归档前：最新 dev 上重跑

- 新基点：dev `cc0d913b13437519b1d1761642a3d791e447c6f0`；rebase 无冲突，12 个补丁内容不变；被测提交 `1014505334dc9c17c0c685d6cccc59821cb6ee9c`
- `strict-spec-cli verify windows-lan-loopback-route`：退出 0，`valid:true`，任务 6/6，未决问题 0
- 同一条 590B 命令（sha256 前缀 `b151f0513cd0164a`）：退出码 **0**，292 秒，一次通过；1 分钟负载跑前 3.77、跑后 3.47
- 日志：仓外 `regression-rebased.log`、`go-others-uncached-rebased.log`（0600）

| 阶段 | 结果 |
|---|---|
| vitest | 189 个文件、2710 条全部通过；行覆盖率 90.12% |
| Android core | 156 个文件、1603 条、0 失败、0 跳过；BUILD SUCCESSFUL in 2m 2s |
| Go 5 项 | `dsh-authgw` 在回归里就是实跑（36.214s，非缓存）；其余 4 项是缓存，另用 `-count=1` 实跑：`diagfix 6.900s`、`diagserve 8.508s`、`dsh-relay 9.323s`、`dsh-access 24.315s`，均通过 |
| 像素 6 项 | 全部通过 |

`dsh-access` 另行实跑的第一次失败了 1 条（`TestStepRollbackRequiresVerifiableSave/gateway`，权限得到 700、期望 750）。原因是当时的 shell 为写 0600 日志设了 `umask 077`：同一条用例对照跑，077 失败、022 通过；022 下整个模块退出 0。本单没有改 `tools/dsh-access`。

## 归档说明

- 实现评审（Gate 2）：0 阻塞、0 SHOULD FIX。两条后续观察本单不修：同机回退没有记忆，每次都要先等主尝试；回退也失败时，不保留主尝试的失败原因。
- 事故：变异演练残留的测试进程在 00:03–00:27 占满内存与负载，影响了同机的其他服务和任务，已结束并上报；教训已写入教训库。
- 未验证：没有在真实的 Windows + WSL 同机环境实测；网关与桌面端都没有部署或发布；完整 e2e 没有跑。
