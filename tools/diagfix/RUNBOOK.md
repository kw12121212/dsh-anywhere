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

**location 只能写主仓（dev）已存在的文件行位**（2026-12-07 首轮实测教训）：校验按主仓查
文件存在性，本修复新增的文件写进 location 会被整单判为未尝试（结论降为「建议观察」）；
新增文件放 changed_files。修正后重跑 `diagfix round --notify-force` 刷新结论与推送。

## 档位（diag-fix-default-level 定档结论，2026-12-07 定）

- 无人值守产出的修复 change **默认走 L1**：已复现、约 50 行内、不改接口的 bugfix，由程序员按 `/strict-spec-bugfix` 实施（角色分工见下节）。
- 预估超界（改接口、超行数、跨模块）**立即停下**，报告改为待人工派档，不继续实现。
- 副脑实现评审安排在次日人工时段补做；合并**永远等老板批准**，批准后由程序员走 `/strict-spec-archive` 并推 dev。

## 无人值守角色分工（2026-12-07 老板定：巡检只控流程，不写业务代码）

1. **巡检**：环境确认 → 准备轮（`--no-notify`）→ 取出选中的 issue、worktree 路径、工作单要求。
2. **巡检**：delegate_work 给**程序员**，写明 issue id、worktree 路径、分支名、RUNBOOK 要求、L1 边界（已复现 / 约 50 行 / 不改接口）、测试与验证要求（三层口径）、证据格式（按 RUNBOOK 字段回填 fix-attempt.json，location 只写主仓已有文件行位）。
3. **程序员**：实现 + 测试 + 回填 fix-attempt.json + 按三层口径验证（api31 模拟器 → Redmi → 原机），交证据。
4. **巡检**：收结果 → 跑最终轮（`vault_shell` 推送，命令须点名 webhook 密钥变量）→ 群发【待你审批】+【发布建议】。
5. **副脑**：实现评审（L1 次日人工时段补做；当日可用则当日做）。
6. 老板批准 → **程序员**归档并合 dev、推远端；巡检不碰合并。

红线：**巡检不写业务代码、不自己 commit 修复、不合并**。过渡例外（2026-12-07 第二轮 fix-276b4910）由巡检直接实现，其结论已声明未经标准流程复核，须程序员独立复核 + 副脑评审通过后方可批准合并。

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

### 验证口径三层（2026-12-07 运维实测后定）

1. **同版本模拟器为主**：Windows 侧现成 AVD `api31`（`system-images/android-31/google_apis/x86_64`，4.3G；emulator 37.2.12；WHPX 加速实测可用），零安装、全程约 2 分钟；1.13.0 APK 全 ABI 含 x86_64，可直接装。
2. **Redmi Note 5 真机异机型兜底**（`427076ea`，Android 9 / API 28）。
3. **原机 PLR-AL50 无线 adb 最终确认**（Android 12 / API 31；当前离线，待用户开无线调试）。

模拟器验证结论必须标注：**「模拟器 API 31 / ABI x86_64，与原机 arm64 不同，逻辑验证有效、渲染路径有差异」**。

五步命令序列（运维 2026-12-07 实测跑通）：

```bash
# 1) 起（后台，headless）
/mnt/c/Users/wx766/AppData/Local/Android/Sdk/emulator/emulator.exe -avd api31 \
  -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot &
# 2) 等 boot（轮询到 =1）
~/.local/bin/adb -s emulator-5554 shell getprop sys.boot_completed
# 3) 装包（先 cp APK 到 /mnt/c/Users/wx766/AppData/Local/Temp/，用完删）
~/.local/bin/adb -s emulator-5554 install -r 'C:\Users\wx766\AppData\Local\Temp\DSH-Anywhere-<版本>.apk'
~/.local/bin/adb -s emulator-5554 shell am start -n work.keepwriting.dshanywhere/.MainActivity
~/.local/bin/adb -s emulator-5554 logcat -d -b crash
# 收尾
~/.local/bin/adb -s emulator-5554 emu kill
```

实测基线：headless 冷启动到 `sys.boot_completed` 约 40 秒；`install -r` Success 5.9 秒；启动后 6 秒进程存活、crash buffer 空；`emu kill` 干净退出、Windows Temp 临时 APK 用完即删。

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

## 每日 9:30 无人值守流水（通道 B，两阶段时序）

执行 Bot 在自己会话里建 DSH 定时任务（如每天 09:30）。**日报分两阶段：只有最终轮才推送，全天群里只收到一份最终日报。**

### ① 准备轮（不推送）

```
diagfix round --no-notify
```

落盘报告与状态、备好 worktree 与分支，**不推飞书**。此轮报告里被选中那条显示「建议观察 / 已备 worktree 等待修复」是**中间态**，不是最终结论——真正结论在 ③ 的最终轮。

### ② 按工作单修复并回填

有选中 issue 且定位成功 → 进 worktree（`~/Code/dsh-anywhere-diag/worktrees/fix-<id前8位>`）按 `fix-attempt.json` 模板走 `/strict-spec-bugfix`（默认 L1；预估超界立即停下，报告改为待人工派档）。修完把根因、改动摘要、先失败后通过的测试证据、风险、真机验证标注回填 `fix-attempt.json`。

### ③ 最终轮（推送一次，含真结论）

```
diagfix round
```

**最终轮必须走 `vault_shell` 执行**：飞书 webhook 密钥只在 vault 注入，普通 bash 子进程读不到 `DSH_SECRET_*`——报告会正常生成但推送那步失败退出，老板什么都收不到。

重跑一轮：本轮回填的有效 fix-attempt 会产出「**建议合并**」（含全部证据与真机标注），report.md 与飞书卡片刷新并推送当日日报。**只推这一份。** 若当天多次跑最终轮，当日默认只推第一次；确需重发用 `--notify-force`。

### ④ 修不成或超界：仍要跑 ③ 把原因写实

修不成、复现不了、预估超界：**不许让报告停在「待修复」**——照跑最终轮 `diagfix round`，报告会把该簇结论落成「建议观察」并显式写明未尝试原因（或 fix-attempt 校验拒绝的具体原因），老板在日报里看到的是原因而不是悬案。

### ⑤ 冷却行为（实测口径）

- **只准备未修复**的簇（worktree 已建、无回填）：状态记 `suggest-observe`，**不进 7 天冷却**——次日 9:30 会重新选中并复用同一 worktree 继续修，不会卡住。
- **定位失败**的簇（归一化帧映射不到仓库内文件）：记 `not-attempted`，**进 7 天冷却**（期间不再选中，防止每天撞同一堵墙）；回填有效 fix-attempt 或冷却期满自动解除。
- **已建议合并**的簇：等老板批准期间不再重复流转（避免占配额）；老板批准合并后该簇若又报新事件才记 `recurring` 重新入池。

### ⑥ 批准与合并

修复经老板批准后，由执行人自己走 `/strict-spec-archive` 并推 dev。合并永远人工执行：不合并、不 push、不打 tag。

### ⑦ 群汇报与「待你审批」区块（2026-12-07 定）

每轮结束在群「维护dsh-anywhere」发消息，过程消息尽量合并成一条、别刷屏；**最后一条必须是固定格式的「待你审批」区块**：

```
【待你审批】<issue id 前 8 位>（<block/普通>）
- 修了什么：一句话说清现象与根因
- 怎么改的：改了哪几处、源码净行数、有没有接口变化
- 证据：改前失败→改后通过的测试、单测总数、真机结果（写明是否异机型、原机有没有复现）
- 风险：没验到的部分，别藏
- 分支：fix/diag-xxxx @ commit 短号
- 建议：批准合并 / 先别合（并说明理由）
- 你要做的：回「批」或「不批」
```

没有可审批的东西时，只发一行：「本轮无需你审批」+ 一句原因。

### ⑧ 发布建议口径（2026-12-07 定）

「待你审批」区块之后紧跟固定格式的【发布建议】：

```
【发布建议】现在发 / 再攒攒（一句话理由）
- 基线：v<package.json 版本>（上次发版提交 <短号>）
- 未发布的用户可见修复：N 条（逐条列：短号 + 一句话）；仅统计 app 路径
  （android/、macos/、windows/、src/ 等），tools/、.strict-spec-driven/、文档类一律不计
- 建议版本：<版本号>（patch/minor/major 按 AGENTS.md 语义化规则给）
```

判定判据（写死）：

1. 有已合并未发布的 **block 级修复** → 建议发。
2. 累计 ≥3 条已合并未发布的**普通修复** → 建议发。
3. 距上次发版 **≥14 天**且至少 1 条用户可见修复 → 建议发。
4. 以上都不满足 → 建议再攒攒，并说明在等什么。

判定基线：`package.json` 的 `version` + 最近一次 `chore(release): 升版 X` 提交。
**不要用 `git describe --tags --abbrev=0`**——release tag 打在 main 的合并提交上，dev 历史里不一定可达。

红线：发版动作**永远由老板拍板、Chief 指名单人执行**；流水线只给建议，不许自己升版本、不许合 main、不许打 tag。
