# T7 完整回归摘要（android-schedule-pause-confirm）

- 执行时间：2026-12-18 22:03–22:12（Asia/Shanghai）
- worktree：`/home/wx766/Code/.worktrees/dsh-anywhere-android-schedule-pause-confirm`
- 执行前 HEAD：`b20f0947c9f47df127342590f06641b3095ddf37`（工作区 porcelain 0）
- 命令：按 `tasks.yaml` 的 `regression-evidence` 存储命令原样执行（脚本见 `t7-command.sh`）：从 `.strict-spec-driven/config.yaml` 读取 `review_evidence.project_regression.command`（497 字节，含 `xvfb-run -a npm run test:e2e`），仅将 `android/gradlew -p android/core test` 段包成 `( android/gradlew -p android/core test || true )`，整条命令日志见 `t7-regression.log`，外层输出见 `t7-command-output.txt`。
- 总退出码：`T7_SCRIPT_EXIT=0`；外层输出：`T7_REGRESSION_EXIT=0`、`T7_ANDROID_JUNIT 950 ['work.keepwriting.core.PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields()', 'work.keepwriting.core.PixelSceneTest.astarMatchesFrozenShortestPathGolden()']`、`T7_KNOWN_GAP_OK`。

## 回归结果

- `npm ci` / `npm run typecheck` / `npm run build`：通过（命令链继续）。
- Vitest（`npm run test:coverage`）：
  - `Test Files  131 passed (131)`
  - `Tests  1643 passed (1643)`
  - 覆盖率 `All files | 85 | 77.34 | 81.51 | 87.29`（% Lines 87.29）
- e2e（`xvfb-run -a npm run test:e2e`）：`168 passed (5.4m)`。
- Android core（`android/gradlew -p android/core test`）：`950 tests completed, 2 failed`，`BUILD FAILED`（构建失败仅此 2 条登记缺口，已由 JUnit 断言集合精确核对：失败恰为
  `work.keepwriting.core.PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields()` 与
  `work.keepwriting.core.PixelSceneTest.astarMatchesFrozenShortestPathGolden()`，其余 948 条通过，total=950）。
- `tools/diagfix`：`ok diagfix 5.052s`；`tools/diagserve`：`ok diagserve 0.560s`。
- 6 项像素校验：
  - `像素令牌校验通过`
  - `像素图集校验通过`
  - `场景规格与夹具校验通过`
  - `原型图校验通过`
  - `未本地化中文扫描通过（扫描 110 个文件）`
  - `入口可达性扫描通过（入口 5 个，可达 117/119）`

## 已知豁免说明

本次仅豁免 Chief 裁定 B（见 `docs/pixel-office-must-disposition.md` 第 267–276 行、design `known-android-core-gap-exemption`）登记的 `pixel-town-scene-spec` 既有过渡缺口两条：`PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields` 与 `PixelSceneTest.astarMatchesFrozenShortestPathGolden`（android/core 尚未实现小镇布局，将在里程碑 android-pixel-parity 的 `android-pixel-scene-golden-parity` 补齐）。本 change 未改 `android/core`、golden 或 `config.yaml`；除这两条外所有回归步骤与测试均退出 0/通过。

## 备注

前一轮 `strict-spec-cli evidence-run android-schedule-pause-confirm`（在 `a3da300`）因上述两条既有失败已成功复现并停手回报：vitest 131/1643、e2e 168、core 950/2 failed、`exitStatus:1`、`treeChangedDuringRun:false`；其遗留的未跟踪 `evidence.yaml` 已由架构师在 `b20f094` 清除。按裁定本次不再使用 evidence-run。
