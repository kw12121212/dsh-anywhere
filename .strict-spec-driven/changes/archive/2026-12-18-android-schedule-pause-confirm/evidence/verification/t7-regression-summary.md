# T7 完整回归摘要（android-schedule-pause-confirm，rebase 后重跑）

- 执行时间：2026-12-18 22:18–22:27（Asia/Shanghai）
- worktree：`/home/wx766/Code/.worktrees/dsh-anywhere-android-schedule-pause-confirm`
- 基线：已 rebase 到最新 `dev=25f7cbe`（`feat/android-schedule-pause-confirm` 重放 7 个提交，执行时 HEAD=`ab3c44d9ef83080acdf1db11018f2db220c99115`，工作区 porcelain 0）。
- 命令：按 `tasks.yaml` 的 `regression-evidence` 存储命令原样执行（脚本见 `t7-command.sh`）：从 `.strict-spec-driven/config.yaml` 读取 `review_evidence.project_regression.command`（497 字节，含 `xvfb-run -a npm run test:e2e`），仅将 `android/gradlew -p android/core test` 段包成 `( android/gradlew -p android/core test || true )`，整条命令日志见 `t7-regression.log`，外层输出见 `t7-command-output.txt`。
- 总退出码：`T7_SCRIPT_EXIT=0`；外层输出：`T7_REGRESSION_EXIT=0`、`T7_ANDROID_JUNIT 950 ['work.keepwriting.core.PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields()', 'work.keepwriting.core.PixelSceneTest.astarMatchesFrozenShortestPathGolden()']`、`T7_KNOWN_GAP_OK`。

## 回归结果（rebase 后本次实跑）

- `npm ci` / `npm run typecheck` / `npm run build`：通过（命令链继续）。
- Vitest（`npm run test:coverage`）：
  - `Test Files  132 passed (132)`
  - `Tests  1669 passed (1669)`
  - 覆盖率 `All files | 85.18 | 77.66 | 81.62 | 87.47`（% Lines 87.47）
- e2e（`xvfb-run -a npm run test:e2e`）：`173 passed (5.7m)`。
- Android core（`android/gradlew -p android/core test`）：`950 tests completed, 2 failed`，`BUILD FAILED`（失败仅此 2 条登记缺口，JUnit 断言失败集合精确等于：
  `work.keepwriting.core.PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields()` 与
  `work.keepwriting.core.PixelSceneTest.astarMatchesFrozenShortestPathGolden()`；其余 948 条通过，total=950）。
- `tools/diagfix`：`ok diagfix (cached)`；`tools/diagserve`：`ok diagserve (cached)`。
- 6 项像素校验：
  - `像素令牌校验通过`
  - `像素图集校验通过`
  - `场景规格与夹具校验通过`
  - `原型图校验通过`
  - `未本地化中文扫描通过（扫描 112 个文件）`
  - `入口可达性扫描通过（入口 5 个，可达 118/120）`

## 已知豁免说明

本次仅豁免 Chief 裁定 B（见 `docs/pixel-office-must-disposition.md` 第 267–276 行、design `known-android-core-gap-exemption`）登记的 `pixel-town-scene-spec` 既有过渡缺口两条：`PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields` 与 `PixelSceneTest.astarMatchesFrozenShortestPathGolden`（android/core 尚未实现小镇布局，将在里程碑 android-pixel-parity 的 `android-pixel-scene-golden-parity` 补齐）。本 change 未改 `android/core`、golden 或 `config.yaml`；除这两条外所有回归步骤与测试均退出 0/通过。

## 历史记录（非本次有效证据）

- rebase 前在 `e7685c5`（基于 `4f6345b`）的 T7 曾实跑通过：vitest 131 文件/1643 条、% Lines 87.29、e2e `168 passed (5.4m)`、Android core 950/2 failed（同两条）。那次日志已被本次 rebase 后运行的日志覆盖，此条仅作沿革说明。
- 更早 `strict-spec-cli evidence-run`（在 `a3da300`，未 rebase）因上述两条既有失败退出 1（`passed:false, exitStatus:1, treeChangedDuringRun:false`）；其遗留未跟踪 `evidence.yaml` 已由架构师在方案修订中清除，此后按裁定不再使用 evidence-run。
