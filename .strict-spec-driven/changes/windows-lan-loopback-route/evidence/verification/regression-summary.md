# windows-lan-loopback-route per-change 回归摘要（脱敏）

- 日期：2026-12-31（Asia/Shanghai）
- worktree：`~/Code/.worktrees/dsh-anywhere-windows-lan-loopback-route`（分支 `windows-lan-loopback-route`，基点 dev `a7b3de02`）
- 被测提交：`f55ba2ecbb4bcede0d38fa7b9d61c0a97b6ecb88`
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
