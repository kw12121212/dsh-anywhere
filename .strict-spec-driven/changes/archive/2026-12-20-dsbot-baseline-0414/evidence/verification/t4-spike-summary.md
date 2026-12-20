# T4 真实 DS-Bot 0.4.14 只读 runSpike 复跑摘要（dsbot-baseline-0414）

- 执行时间：2026-12-20（Asia/Shanghai）
- 执行前状态：worktree HEAD `edf48b21` + T2 常量修改提交后（`DsbotVersions.kt` 与 `hello.ts` 均为 `0.4.14` / `0.3.0-rc.1`）；目标地址仅经环境变量 `DSH_SPIKE_TARGET` 传入（`dsh-url` 输出），不回显、不落盘。
- 命令：`export JAVA_HOME=$HOME/.sdkman/candidates/java/21.0.12+1.1-tem; DSH_SPIKE_TARGET="$(dsh-url)" android/gradlew -p android/core runSpike > /tmp/base0414-spike-post.log 2>&1`
- 退出码：`T4_SPIKE_EXIT=0`
- 计数：`^PASS ` 行数 `155`；`^FAIL` 行数 `0`；命令内断言 `grep -q '^PASS c047-update-check'`、`^PASS version-update-check`、`DS-Bot value.current=0.4.14`、`value.dsh.current=0.3.0-rc.1`、PASS=155 全部退出 0。

关键输出（已脱敏，无目标主机/地址）：

```
PASS version-update-check — DS-Bot value.current=0.4.14；dsh 版本 value.dsh.current=0.3.0-rc.1
PASS c047-update-check — current=0.4.14（与已测基准一致）dsh.current=0.3.0-rc.1
```

- 改前（架构师 2026-12-20 实跑，基线 0.4.12）：`PASS=154 / FAIL=1`，唯一 FAIL 为 `c047-update-check`（`current=0.4.14 ≠ 基准 0.4.12`）；常量升至 0.4.14 后本次复跑 `PASS=155 / FAIL=0`。
- 原始 spike 日志含真实目标主机，按方案不入库、不提交；本文件仅为脱敏摘要。
