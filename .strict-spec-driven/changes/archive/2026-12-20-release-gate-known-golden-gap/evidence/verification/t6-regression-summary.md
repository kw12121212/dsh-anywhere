# T6 完整回归摘要（release-gate-known-golden-gap）

- 执行时间：2026-12-20 15:14–15:30（Asia/Shanghai）
- worktree：`/home/wx766/Code/.worktrees/dsh-anywhere-release-gate-known-golden-gap`；执行前 HEAD `1198ce4d`（实现 `4951de39` 已提交，工作区 porcelain 0）
- 命令：从 `tasks.yaml` 的 `full-regression-verbatim` 原样提取并执行（脚本见 `t6-command.sh`）：读取 `.strict-spec-driven/config.yaml` 的 `review_evidence.project_regression.command`（1468 字节，sha256 `16ed854f7293a9aecbdd82b2e92aee632bdc7f02d6650410f10147b78371c965`），`bash -n` 通过后 `bash -c "$(cat /tmp/relgate-t6/cmd.txt)" > /tmp/relgate-t6/regression.log 2>&1`；不额外包装、不加任何人工豁免。
- 退出码：命令退出 0；外层输出 `T6_REGRESSION_EXIT=0`、`T6_MARKERS_OK`、`T6_SCRIPT_EXIT=0`。

## 回归结果

- `npm ci` / `npm run typecheck` / `npm run build`：通过（命令链继续）。
- Vitest（`npm run test:coverage`）：
  - `Test Files  143 passed (143)`
  - `Tests  2027 passed (2027)`
  - 覆盖率 `All files | 86.52 | 79.53 | 83.98 | 88.78`（% Lines 88.78）
- e2e（`xvfb-run -a npm run test:e2e`）：`211 passed (7.6m)`。
- 新 Android core 门（config 内联段）：
  - `1014 tests completed, 2 failed`；
  - `ANDROID_CORE_TOTAL=1014 FAILS=['work.keepwriting.core.PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields()', 'work.keepwriting.core.PixelSceneTest.astarMatchesFrozenShortestPathGolden()'] KNOWN_GAP_ONLY=True`；
  - 由门内 python3 校验新鲜 JUnit、testcase 总数 >0、失败集仅落在两条登记缺口内（本 change 未改 android/core、golden 或测试）。
- `tools/diagfix`：`ok diagfix 4.855s`；`tools/diagserve`：`ok diagserve 0.555s`。
- 6 项像素校验：
  - `像素令牌校验通过`
  - `像素图集校验通过`
  - `场景规格与夹具校验通过`
  - `原型图校验通过`
  - `未本地化中文扫描通过（扫描 135 个文件）`
  - `入口可达性扫描通过（入口 5 个，可达 133/135）`

## 脱敏

- 回归日志已扫描 `ts.net` / 真实主机关键字 / `token=...` 形态，0 命中；不含凭据或真实主机。
