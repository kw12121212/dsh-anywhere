# T6 完整回归摘要（fix-android-collapse-hitarea）

- 命令：从 `.strict-spec-driven/config.yaml` 的 `review_evidence.project_regression.command` 读取并原样 `bash -c` 执行。
- 门禁断言：命令 497 字节，sha256 `d5ed5f2bfb94c3974a7e108469314c756386c724e72698eaec49caeeeca40eca`，不含 `dsh-regression-android`（无临时豁免）→ 输出 `T6_STRICT_GATE_OK`。
- `bash -n` 通过后原样执行：退出码 0（`T6_REGRESSION_EXIT=0`、`T6_MARKERS_OK`、外层 `T6_SCRIPT_EXIT=0`），耗时约 15 分钟。
- 结果：
  - vitest：`Test Files 144 passed (144)`、`Tests 2065 passed (2065)`（含新增 `scripts/android-collapse-toggle-hitarea.test.mts` 2 条结构断言）。
  - 覆盖率：`All files | 86.68 | 79.86 | 84.2 | 88.96`（行覆盖率 88.96% ≥ 80%）。
  - e2e：`212 passed (8.4m)`。
  - Android core（严格门禁）：`BUILD SUCCESSFUL in 52s`，无失败。
  - diagfix：`ok 6.170s`；diagserve：`ok 0.690s`。
  - 6 项像素校验全部通过：像素令牌校验通过、像素图集校验通过、场景规格与夹具校验通过、原型图校验通过、未本地化中文扫描通过（扫描 135 个文件）、入口可达性扫描通过（入口 5 个，可达 133/135）。
- 失败/失败用例扫描：0 命中；日志脱敏扫描无凭据/真实主机。
- 现场：worktree 干净未改；完成后 porcelain 0（证据与 tasks 另行按路径提交）。不影响主仓 main/tag/发版。
- 脱敏扫描说明：`Authorization` 1 处命中为 e2e 用例名文字（"请求零 Cookie / Authorization"），无常量凭据值；其余无主机/凭据命中。
