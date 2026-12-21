# T5 完整回归摘要（fix-pixel-mode-entry-crash）

- 执行时间：2026-12-21 12:29–12:44（Asia/Shanghai）
- worktree：`/home/wx766/Code/.worktrees/dsh-anywhere-fix-pixel-mode-entry-crash`；执行前 HEAD `fed35163`（工作区 porcelain 0）
- 命令：从 tasks.yaml 的 `full-regression-and-evidence` 原样提取（`t5-command.sh`）：先校验 `.strict-spec-driven/config.yaml` 的 `review_evidence.project_regression.command` 为 497 字节严格命令（sha256 `d5ed5f2bfb94c3974a7e108469314c756386c724e72698eaec49caeeeca40eca`，不含 `dsh-regression-android`），打印 `T5_STRICT_GATE_OK`，`bash -n` 后 `bash -c "$(cat /tmp/p0-t5/cmd.txt)" > /tmp/p0-t5/regression.log 2>&1`；不额外包装、不改门禁。
- 退出码：命令退出 0；外层输出 `T5_STRICT_GATE_OK`、`T5_REGRESSION_EXIT=0`、`T5_MARKERS_OK`、`T5_SCRIPT_EXIT=0`。

## 回归结果

- `npm ci` / `npm run typecheck` / `npm run build`：通过（命令链继续）。
- Vitest（`npm run test:coverage`）：
  - `Test Files  143 passed (143)`
  - `Tests  2042 passed (2042)`
  - 覆盖率 `All files | 86.59 | 79.63 | 84.05 | 88.83`（% Lines 88.83）
- e2e（`xvfb-run -a npm run test:e2e`）：`211 passed (7.6m)`。
- Android core（`android/gradlew -p android/core test`，严格模式无豁免）：`BUILD SUCCESSFUL in 38s`，日志无 `FAILED`/失败用例（1.24.0 起 `c92be8a1` 恢复严格门禁，golden 已由 android-pixel-scene-golden-parity 补齐）。
- `tools/diagfix`：`ok diagfix 4.851s`；`tools/diagserve`：`ok diagserve 0.569s`。
- 6 项像素校验：
  - `像素令牌校验通过`
  - `像素图集校验通过`
  - `场景规格与夹具校验通过`
  - `原型图校验通过`
  - `未本地化中文扫描通过（扫描 135 个文件）`
  - `入口可达性扫描通过（入口 5 个，可达 133/135）`

## 脱敏

- 回归日志已扫描 `ts.net` / 真实主机关键字 / `token=...` 形态，0 命中；不含凭据或真实主机。
