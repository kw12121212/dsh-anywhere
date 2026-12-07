# diagfix 执行手册（RUNBOOK）

dsh-anywhere 诊断自动修复流水线的操作手册。流水线本体是确定性 CLI（`~/.local/bin/diagfix`），
智能段（根因判断与最小修复）由人或 DSH 会话按本手册在已备 worktree 内执行。

## 三种入口

| 入口 | 调用 | 说明 |
| --- | --- | --- |
| 人 | `diagfix round` | 交互式跑一轮；`--dry-run` 只看计划 |
| 定时器 | `diagfix round`（无人值守） | 通道 B：由执行 Bot 在自己会话里建 DSH 自带定时任务（每天 09:30），本工具不建任务、不碰 systemd timer |
| DSH 会话 | `diagfix round` | 会话内直接跑；并发由 `round.lock` 非阻塞锁防护，抢锁失败立即退出 |

一轮 round 做完：pca 只读采集 → 堆栈指纹聚簇 → 分诊（噪音/历史无复现/平台外/缺陷候选）→
单次串行恰选 0 或 1 个 issue（当日配额：block ≤3、普通 ≤1，记 state.json）→
幂等备好 worktree 与短分支 `fix/diag-<id前8位>`（定位失败不建分支，簇记 not-attempted）→
产出 `~/Code/dsh-anywhere-diag/reports/<日期>/`（report.json / report.md / summary-group.md / feishu-card.json）→
经 notify-feishu 推日报（当日一次，`--notify-force` 重发）。

演练与测试一律 `--dry-run` 或 `--from-snapshot`；dry-run 全程只读零副作用。

## 修复尝试工作单（fix-attempt.json）

选中 issue 的 worktree（`~/Code/dsh-anywhere-diag/worktrees/fix-<id前8位>`）内回填 `fix-attempt.json`：

```json
{
  "diag_id": "<pca issue id>",
  "location": [{"file": "android/app/src/.../RoomChatPage.kt", "line": 140, "frame": "work.keepwriting.dshanywhere.RoomChatPageKt#RoomChatPage"}],
  "root_cause": "<根因判断>",
  "change_summary": "<最小修复改动摘要>",
  "test_evidence": {
    "before_fail": {"command": "<改前失败的命令原文>", "output": "<真实输出>"},
    "after_pass": {"command": "<改后通过的命令原文>", "output": "<真实输出>"}
  },
  "risk": "<风险与影响面>",
  "changed_files": ["<仓库内相对路径>"],
  "device_verification": {
    "verifier_model": "Redmi Note 5", "verifier_api": 28,
    "origin_model": "PLR-AL50", "origin_api": 31,
    "cross_model_note": "异机型验证（验证机 Redmi Note 5 / API 28 vs 原机 PLR-AL50 / API 31），原机未复现",
    "origin_reproduced": false,
    "steps": "<可执行真机步骤>"
  }
}
```

**强制字段：文件行定位 + 先失败后通过的测试证据。** 填不齐（定位不到仓库内真实文件行、
复现不了）就保持 not-attempted 并写明原因——只出报告、禁止盲改。缺定位或缺证据的
fix-attempt.json 在下一轮 round 会被校验拒绝，不得产出「建议合并」。

## 档位（diag-fix-default-level 定档结论，2026-12-07 定）

- 无人值守产出的修复 change **默认走 L1**：已复现、约 50 行内、不改接口的 bugfix，自走 `/strict-spec-bugfix`。
- 预估超界（改接口、超行数、跨模块）**立即停下**，报告改为待人工派档，不继续实现。
- 副脑实现评审安排在次日人工时段补做；合并**永远等老板批准**，批准后由执行人自己走 `/strict-spec-archive` 并推 dev。

## 红线（不可违背）

1. **绝不合并、不碰 main、不打 tag**：CLI 物理上无 merge/push/tag 子命令；合并只由老板批准后由人执行。
2. 单次串行只做一个 issue（一 worktree 一短分支），当日配额按严重度 block ≤ 3、普通 ≤ 1。
3. 只有代码缺陷才改代码，且必须文件行定位 + 先失败后通过测试，否则只出报告。
4. 不消音：报告每条目必填结论与四态（新出现/复发/已修待观察/观察中 N 天），不许静默丢弃。
5. 环境噪音固定「建议不修」；降噪须单独成类单独评审。
6. 提交只暂存本 change 涉及的文件，**禁用 `git add -A`**；开工遇他人脏树（主仓 git status 不干净）停手报 Chief，不许清理不许 stash。
7. 活跃 change ≤ 2 且同时仅 1 个在实施，超出即停手报 Chief。
8. 修复经老板批准后由执行人自己走 `/strict-spec-archive` 并推 dev；发布（合 main + tag）归 Chief 指定单人。
9. 超过 3 天未获批准的分支在报告单列待处置，由老板决定删留，不自动删除。

## 测试诚实性

- 纯索引或边界逻辑下沉 `android/core` 写 JVM 单测时，报告必须显式声明：JVM 单测仅覆盖纯逻辑边界、**未覆盖 Compose UI 渲染竞态**。
- 凡改动触及 `android/app`、`macos/App`、`windows/App`，`needs_device_verification` 强制 true（填 false 校验失败）并附可执行真机步骤。

## 真机验证（设备事实：运维 2026-12-07 实测查清）

- `~/.local/bin/adb` 是 wrapper（9 行脚本，exec Windows 侧 adb.exe，链路由 android-link.timer 守护）。
- 唯一在线验证机：**Redmi Note 5**（序列 `427076ea`，Android 9 / API 28，whyred，已装 dsh-anywhere 1.11.0）。命令：`~/.local/bin/adb -s 427076ea <子命令>`。
- 崩溃原机：**PLR-AL50**（Android 12 / API 31），tailnet 节点 `dsh-anywhere-android-10`，当前离线且未插 USB，仅可无线 adb，需用户开无线调试配对码才能连；另有 19 天离线旧节点 `plr-al50`，不用管。
- **异机型验证必须标注**：验证机与原机型号或 API 不一致时，报告与工作单必须写明「异机型验证（验证机型号/API vs 原机型号/API）与原机未复现」，缺标注即校验失败。原机复现待用户开无线调试后补做。

## worktree 前置检查（教训 wsl-worktree-android-tailnet-keystore-aar-90484d、android-gradlew-gradle-aead55）

在 worktree 里跑 Android 构建前依次确认：

1. **tailnet 可达**：`~/.local/bin/adb` wrapper 依赖 Windows 侧 adb.exe 与 android-link.timer 守护；连不上先查 timer 状态与 Windows 侧 adb，不要在 WSL 里另装 adb。
2. **gradle 环境**：JDK 17+（`~/.sdkman` 下的 JDK 需显式 JAVA_HOME）；`android/gradlew -p android/core test` 只需 JDK。`:app` 构建另需 Android SDK 与 `~/.config/dsh-anywhere/keys/` 下的 release keystore（不入库；缺 keystore 出包任务会失败并提示）。
3. worktree 是独立目录：构建产物、缓存不回流主仓；`git -C <worktree> status --porcelain` 有未提交改动时，round 拒绝覆盖。

## 状态与产物（仓库外）

全部落 `~/Code/dsh-anywhere-diag/`（不污染仓库工作树与 git status）：

- `round.lock`：非阻塞 flock（DSH 定时会话与人工撞车防护）。
- `state.json`：簇状态表（四态）、当日配额、分支登记（创建时间）、当日通知记录；临时文件 + rename 原子写。
- `reports/<日期>/`：四件报告产物；出站三件（report.md / summary-group.md / feishu-card.json）统一过脱敏层（token 参数、URL 凭据、Authorization、dsb_ 令牌、DSH_SECRET_、ts.net 主机、私有 IP 100.64/10、邮箱），仅本地 report.json 保留原值。
- `worktrees/fix-<id前8位>`：修复尝试工作区，短分支 `fix/diag-<id前8位>` 基于 dev。

## 每日 9:30 无人值守流水（通道 B）

执行 Bot 在自己会话里建 DSH 定时任务（如每天 09:30），任务内容：

1. `diagfix round`（活 pca 只读采集；失败即报，不硬撑）。
2. 读当日 report.md：有选中 issue 且定位成功 → 进 worktree 按 `fix-attempt.json` 模板走 `/strict-spec-bugfix`（默认 L1；预估超界停下报告待人工派档）。
3. 修复完成、测试通过、回填 fix-attempt.json 后，**停在等待状态**：等老板批准（日报里给足 context 与建议），不合并、不 push、不打 tag。
4. 老板批准后：执行人自己走 `/strict-spec-archive` 并推 dev。
