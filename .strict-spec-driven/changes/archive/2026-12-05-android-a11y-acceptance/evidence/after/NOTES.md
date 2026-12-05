# android-a11y-acceptance 证据说明

采集环境：api31 模拟器（emulator-5554，与里程碑全部既有证据同设备保证对照可比）；mock 13081
（--manage --v043 --dock --rich --reader --chat-bars --read-state --notices --outbox --delay 1000，
含 setLiveSync 激活的 working 群与未读 tail）。

## 矩阵截图（22 张）

文件名 `<page>-<light|dark>-<zh|en>.png`，同页同态成组：

| 页面 | light-zh | light-en | dark-zh | dark-en |
|---|---|---|---|---|
| team 团队页 | ✓ | ✓ | ✓ | ✓ |
| bot-chat 私聊（含停靠区） | ✓ | ✓ | ✓ | ✓ |
| group-chat 群聊 | ✓ | ✓ | ✓ | ✓ |
| inbox 收件箱 | ✓ | ✓ | ✓ | ✓ |
| settings-overview 设置总览 | ✓ | ✓ | ✓ | ✓ |
| first-run 首次设置 | — | ✓ | — | ✓ |

与里程碑各变更归档 before 的对照：team ← android-team-home/evidence/before（按钮行/无头像时间列），
bot-chat/group-chat ← android-chat-polish 与更早 dsbot043-chat 系列 before，inbox ← 2026-12-03
dsbot043-inbox before，settings-overview ← android-settings-polish before，first-run ←
android-shell-scaffold before（均在 `.strict-spec-driven/changes/archive/` 对应目录）。

## 如实记录的限制与事实（含评审修复）

- **深色实现方式**：矩阵 dark 态经 App 内 设置→外观→Dark 采集。首次尝试经 `cmd uimode night yes`
  （系统级）切换会把 activity 杀回桌面（config change），所拍 12 张全部作废并已重采——App 内外观
  设置与系统深色走同一主题，视觉等价；first-run-dark-en 为系统 uimode 深色下首启页（无 app 内设置可切）。
- **first-run 的 zh 态缺失**：首启页语言跟随系统 activity 配置；`settings put system system_locales zh-CN`
  直写不刷新 activity configuration（实测启动仍为英文，未将英文截图冒充 zh 归档），标准系统语言切换
  流程超出本验收手段，如实缺 2 张。
- **dock（停靠区）不设独立文件**：停靠区（待处理 3 项、审批 bash 允许/拒绝卡、连接器请求、邮件发送、
  后台任务）是私聊页首屏组成部分，聊天内容不足一屏无法滚动分离；bot-chat 四图已含完整停靠区
  （视觉确认：审批卡与允许/拒绝按钮均可见），单独 dock 截图与 bot-chat 逐字节相同，故不保留重复文件。
- **语言与外观切换均即时生效**：语言经设置页（简体中文/English），四态成组拍摄前经 dump 抽查确认
  （如 zh 态顶栏为「需要你处理/概览」，en 态为 Needs you/Overview）。

## 语义树无障碍走查（TalkBack 不可用，等价断言）

api31 模拟器为 AOSP/generic 镜像，**无 Google TalkBack 包**（pm list 确认）。按 design 决策
talkback-or-equivalent 退化为 uiautomator 语义树断言：对 团队页 / 私聊首屏 / 私聊停靠区 / 群聊 /
收件箱 / 设置总览 / 设置页 七个页面 dump，断言全部 clickable=true 节点自身或子树有非空 text 或
content-desc（TalkBack 朗读的输入面）。结果：**7 页全部 PASS**（共 52 个可点节点，0 个无朗读名；
停靠区 21 个可点节点含 允许/拒绝 全部达标）。

主流程行为走查（等价导航）：打开聊天 → 输入并发送消息（walkthrough-send 上屏确认）→ 停靠区审批卡
（允许/拒绝按钮语义可达）→ 返回团队页，链路完成。

## 触控目标与状态形状修复（实现对应证据）

- **ChatViewers 附件移除按钮（评审 MUST 修复）**：原 `IconButton(modifier = Modifier.size(28.dp))`
  以 size 压掉 material3 默认最小交互强化，触控区 28dp；已去除 size、图标 20dp，恢复组件默认 48dp 交互区。
- ColorDot 色点：视觉 36dp 不变，可点调用外层交互区 48dp；纯展示调用不再带可点包装（BotManagePages.kt）。
- FabMenuItem 小 FAB：显式 `minimumInteractiveComponentSize()`（经评审核实 material3 Surface 默认已有
  最小交互强化，此调用为冗余但无害的显式保证；真正的违规是上述 size 压缩与自定义无强化元素）。
- 工作/空闲状态点：工作中=实心圆+同心描边环、空闲=空心圆，双语朗读名（实机 dump 见 Idle/工作中
  语义节点；team-light-zh.png 中项目群 working 与空闲行两形状并存）。
- 设置总览 needsKey 角标（评审 SHOULD 修复）：新增双语朗读名「需要密钥/Needs key」，不再是纯颜色状态。
  该角标为条件渲染（bot.needsKey），当前 mock 默认不产生该状态，修复经编译与代码审查验证，未实拍。
- CameraIcon 在附件面板的调用传 desc=null（相邻文字标签「拍照」承载语义，避免合并语义重复朗读）。
