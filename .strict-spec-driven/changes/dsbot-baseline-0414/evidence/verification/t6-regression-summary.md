# T6 完整回归摘要（dsbot-baseline-0414）

- 执行时间：2026-12-20 14:34–14:49（Asia/Shanghai）
- worktree：`/home/wx766/Code/.worktrees/dsh-anywhere-dsbot-baseline-0414`；执行前 HEAD `32a86318`（工作区 porcelain 0）
- 命令：按 `tasks.yaml` 的 `baseline-regression-evidence` 存储命令原样执行（脚本见 `t6-command.sh`）：读取 `.strict-spec-driven/config.yaml` 的 `review_evidence.project_regression.command`（497 字节，含 `xvfb-run -a npm run test:e2e`），仅将 `android/gradlew -p android/core test` 段包成 `( android/gradlew -p android/core test || true )`，跑完清空并解析 `android/core/build/test-results/test/*.xml`，断言失败集合恰为两条登记缺口，再校验 scope 白名单。
- 总退出码：`T6_SCRIPT_EXIT=0`；外层输出：`T6_REGRESSION_EXIT=0`、`T6_ANDROID_JUNIT 1014 ['work.keepwriting.core.PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields()', 'work.keepwriting.core.PixelSceneTest.astarMatchesFrozenShortestPathGolden()']`、`T6_KNOWN_GAP_OK`、`T6_SCOPE_OK`。

## 回归结果

- `npm ci` / `npm run typecheck` / `npm run build`：通过（命令链继续）。
- Vitest（`npm run test:coverage`）：
  - `Test Files  143 passed (143)`
  - `Tests  2027 passed (2027)`
  - 覆盖率 `All files | 86.52 | 79.53 | 83.98 | 88.78`（% Lines 88.78）
- e2e（`xvfb-run -a npm run test:e2e`）：`211 passed (7.7m)`。
- Android core（`android/gradlew -p android/core test`）：`1014 tests completed, 2 failed`，`BUILD FAILED`（失败仅两条登记缺口，由 JUnit 断言精确核对集合相等、total=1014；其余 1012 条通过）。
  - `work.keepwriting.core.PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields()`
  - `work.keepwriting.core.PixelSceneTest.astarMatchesFrozenShortestPathGolden()`
- `tools/diagfix`：`ok diagfix 4.881s`；`tools/diagserve`：`ok diagserve 0.565s`。
- 6 项像素校验：
  - `像素令牌校验通过`
  - `像素图集校验通过`
  - `场景规格与夹具校验通过`
  - `原型图校验通过`
  - `未本地化中文扫描通过（扫描 135 个文件）`
  - `入口可达性扫描通过（入口 5 个，可达 133/135）`
- scope 白名单断言（`git diff --name-only $(git merge-base HEAD dev)` 过滤允许路径后为空）退出 0（`T6_SCOPE_OK`）。

## 已知豁免说明

仅豁免 Chief 2026-12-16 裁定 B / `docs/pixel-office-must-disposition.md` 第 267–276 行登记的 `pixel-town-scene-spec` 两条既有过渡缺口（`PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields` 与 `PixelSceneTest.astarMatchesFrozenShortestPathGolden`，归里程碑 android-pixel-parity 的 android-pixel-scene-golden-parity 补齐）。本 change 未改 `android/core` 布局/golden、`config.yaml` 或 e2e 假服务器；未使用 evidence-run（config 未设 `require_cli_evidence`）。除上述两条外，所有回归步骤与测试均退出 0/通过，未新增任何其它豁免。
