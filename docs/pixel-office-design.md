# 像素办公室（Pixel Office）详细设计

> 状态：设计文档（已按两轮 review 结论修订；修订 4 于 2026-12-12 把像素办公室改投 Electron，见 §0.1 与文末修订记录）。像素办公室在 `.strict-spec-driven/roadmap/` 的里程碑现为 pixel-office-assets、windows-pixel-office（只剩退役变更 windows-pixel-retire）、electron-office-foundation、electron-office-chat、electron-office-manage、electron-office-release 与 android-pixel-office，macos-pixel-office 已删除；本文与 roadmap、spec、tech 标准不一致时以它们为准。
> 本文不是 `.strict-spec-driven/` 规范；后续要立 spec / tech 标准时一律用 `strict-spec-cli` 生成，不手改 YAML。
> 基线：DS-Bot 0.4.7 / dsh 0.2.2-rc.3，端点与字段以 `.strict-spec-driven/tech/dsbot-api.yaml` 登记的清单为唯一依据。
> 与既有规范的对齐与例外登记见 §3，既有 MUST 逐条处置表与双界面交付规则见 §3.3；修订记录见文末。

## 0. 一句话

把 DS-Bot 的团队（Bot、群、分组、任务、审批）画成一栋像素公司：每个 Bot 是一个会走路的像素小人，每个群是一个像素房间，每个分组是一层楼；能在楼层里看谁在干活、谁在等你处理，点进房间就是完整聊天与看板。

## 0.1 修订 4：改投 Electron（2026-12-12）

- **桌面像素载体**：Electron 像素版（产品名 DSH Office，appId `work.keepwriting.dsh-office`）是唯一的桌面像素载体，Windows、macOS、Linux 三平台以独立身份发布，与原生经典版并存。它启动即像素办公室，不提供经典界面，也不提供切换；它完全替换远程 DSH 网页：渲染页在本地，经主进程直接对接 DS-Bot API。
- **原生桌面**：Windows 与 macOS 原生只保留经典界面。Windows 已落地的像素代码与规格由 windows-pixel-retire 整体下线，macOS 像素办公室不再立项。
- **Android**：按原计划不变，Kotlin 原生，设置开关双界面；移植的行为基线与 golden 来源改为 Electron 像素版，在 electron-office-chat 完成后开始。
- **参考实现**：Electron 的 TypeScript 场景逻辑（electron-office-scene-core、electron-office-walk）是场景规格的参考实现，完整 golden 集在 electron-office-walk 验收时冻结。
- **管理与设置**：原由远程网页承载的 Bot/群/Agent/记忆管理、浏览器查看器与各类设置，在 Electron 本地自建（electron-office-manage 里程碑与 electron-office-about-update）。
- **离线**：Electron 新增本地存储（主进程离线读应答缓存、媒体缓存、离线搜索与发送队列，electron-office-offline）；Android 仍复用既有存储。
- **Linux**：只发像素版，切换在 electron-office-cutover 完成。
- **Agent 呈现**：团队的 DSH Agent（`state.agents`）在开放工位区呈现为一个 Agent 小人，坐在开放区 Bot 之后的工位，不走动不串门，状态只分工作中与空闲（规格 `pixel-office-floor-semantics`，场景规格 `model-agent-sprite` 等规则）。
- **双界面规则**：扩展为跨产品，并写明建设期口径（见 §3.3）。
- 下文与本节冲突的表述以本节与 roadmap 为准；直接冲突的行已就地改写。

## 1. 需求确认结论

| 主题 | 结论 |
|---|---|
| 房间语义 | 群 `state.rooms[]` = 房间；分组 `state.sections[]` = 楼层；未归组 / 私聊 Bot 进「开放工位区」 |
| 平台 | Electron 像素版（DSH Office，Windows / macOS / Linux）+ Android APK；Windows 与 macOS 原生只保留经典界面（修订 4） |
| 交付顺序 | 先 Electron（electron-office-foundation → electron-office-chat → electron-office-manage → electron-office-release）→ 后 Android；Android 在 electron-office-chat 完成后开始（修订 4） |
| 入口 | Electron 像素版启动即像素办公室，不提供经典界面与切换；Android 由设置开关切换主界面；Windows 与 macOS 原生没有像素办公室入口（修订 4） |
| 连接 | Android 的像素办公室与经典界面共享同一 harness 会话与 feed 订阅，切换不重连、不闪断；Electron 像素版由主进程持有会话与订阅 |
| 写操作 | v1 全功能：聊天、看板、管控、审批四类全要 |
| 面板实现 | 聊天 / 审批 / 看板面板**像素风重写**，不复用既有经典界面组件；唯一例外是沙箱 HTML 卡的内容：Android 沿用既有沙箱 WebView 宿主与隔离要求，Electron 像素版在满足同等隔离要求的隔离宿主中显示 |
| 外壳能力 | 与经典界面等价：搜索、「需要你」汇总入口、本机未读已读状态、应用内提醒横幅、既有桌面命令与快捷键；命令到像素办公室入口的映射表在 spec 定稿 |
| 待处理漏项 | 电脑操作请求、模型失败修复卡、邮件发送确认、群进度、群公告条全部保留，不作豁免 |
| 聊天完整度 | v1 **全量对等**，对等以既有 MUST 逐条处置表为准（见 §3.3）：历史分页、接收图片与附件、发送图片与附件、@提及、引用其他聊天摘要、排队插话、show_view 卡片全部段类型（含图表段）、Markdown 表格、工具步骤折叠、分段切换与新建分段、运行统计、Bot 间消息、Side chat 旁路与 btw 卡、沙箱 HTML 卡、长消息阅读全文；私聊同为完整聊天 |
| 审批作答 | 在像素办公室里弹卡片直接作答，含密钥请求（输入保护见 §3） |
| 远端范围 | **只做 DS-Bot 0.4.7**；不为 0.4.3 及更早远端实现旧形态端点（处理方式见 §3 例外登记） |
| 手动串门 | 不需要；小人只按数据（委派、工作目标房间、群成员变化）自己走 |
| 房间内容 | 默认聊天消息；白板 / 便签墙 / 目标条 / 成员 点击才出现 |
| 任务进度 | 仅房间内可见（白板任务看板、群目标阶段条）；楼层与总览不显示进度 |
| 楼层内标记 | 小人头顶只显示状态图标（形状 + 颜色双重区分），不显示进度条与气泡；说话气泡只在房间内 |
| 缩略总览 | 显示房间名与成员数、等待处理角标；不显示进度线与小人状态点；单层 >12 房间转横向滚动，不做分页 |
| 导航 | 三级：整栋楼缩略总览 → 楼层视图 → 房间内部；每级有面包屑 / 返回，楼层内可滚动 |
| 房间布局 | 像素场景占主区域，聊天面板固定在右侧 |
| 像素风格 | 3/4 俯视 RPG 风；瓦片 16px，小人 32×48 |
| 小人来源 | 纯代码像素绘制（无 AI 生图）；PNG atlas 由脚本从中性像素定义生成并入库；**不使用 `avatar` 字段** |
| 场景配色 | 登记 `testdata/design/tokens.json` 的 `pixel` 段为唯一来源；场景固定色板不随明暗切换，小人主色取 `botColors` 的 light 套；HUD 与面板跟随主题 |
| 外观派生 | `bot.color` 定主色 + `botId` 哈希定发型与肤色 + `role`/`capabilities` 定服装道具 + 主 Bot 专属造型 |
| 小人动作 | 行走与待机、工作与等待姿态、说话气泡、异常与完成提示 |
| 规模 | 软上限：单层 >12 房间时缩略总览转横向滚动；楼层内滚动、只画可见区域；不做分页 |
| 楼层名 | 直接用分组名；不需要公司名 |
| 音效 | 要；代码合成 8-bit，不存音频文件；静音开关放设置页 |
| 离线 | Android **复用既有离线读应答缓存**（`OfflineStore`）与离线发送队列，不新增存储；Electron 像素版新增主进程本地存储，行为对齐 windows-app 的离线规格（electron-office-offline，修订 4） |
| 失败处理 | **沿用 chat-outbox 语义**：发送中 → 已发送等待确认 → 未发送点按重试；**从不自动重发**；手动重试只发一次并复用同一 `requestId`；业务类失败提示原因 + 手动重试；离线查看时发送的消息按 `offline-outbox` 的规格进入本地发送队列、联网后补发（以该变更归档后的规格为准） |
| 只读宿主 | 写入口禁用并提示「此 DSH 为只读」，能看不能改 |
| 语言 | 中英双语，对齐现有各端 I18n；**从 M1 起就走 I18n**，不做收尾项 |
| 主题 / 无障碍 | **最小合规**：状态不只靠颜色、系统「减少动态效果」时停动画、仅图标按钮与状态给可读名称、English 模式无未本地化中文；**豁免**「键盘遍历像素场景内的房间与小人」（见 §3 例外登记）；无障碍与 I18n 作为每个计划变更的验收项，不做收尾项 |
| 性能 | 事件驱动重绘（仅在动画或数据变化时重绘）+ 窗口不可见 / 后台时暂停；渲染循环在各端的第一个计划变更建立，收尾只做复核 |
| 像素资源读取 | 生成脚本产出 PNG 预览、调色板索引的原始位图与帧清单；Electron 与 Android **只读原始位图，不解码 PNG**（各端口径一致；Android 运行时也没有 `javax.imageio`） |
| 图片显示 | 聊天内缩略图，点击弹出大图 |
| 跨端一致性 | **共享场景规格 + golden test**：同一份输入夹具 + 同一份期望场景快照，输出不一致即挂回归；M0 只定规格、输入夹具与少量可手算的期望快照，完整 golden 集在 electron-office-walk 验收时冻结，Electron 的 TS 场景逻辑为参考实现，Android 断言同一份快照（修订 4） |
| 双界面规则 | **跨产品、同一变更、同时交付**：改动 Windows 或 macOS 原生经典版、Android 经典界面的聊天、待处理、房间对象、管理或主外壳能力的变更，默认在同一变更内让 Electron 像素版（与 Android 像素办公室）达到同一能力；滞后是例外，必须显式登记能力缺口；建设期口径见 §3.3（修订 4） |
| 发布 | 进现有打包 / 发布流程与完整回归命令 |

## 2. 范围与非目标

**范围内**

- Electron 像素版（DSH Office）与 Android 各一个像素办公室界面，共用一份场景规格、像素资源与 golden 夹具（修订 4）。
- 像素风重写的聊天 / 审批 / 看板面板，v1 与经典界面能力对等。
- 只读同步 + v1 全量写操作（聊天、看板、管控、审批）。
- 离线查看（复用既有缓存）、只读宿主降级、中英双语文案。

**明确不做**

- Windows 与 macOS 原生不提供像素办公室（修订 4）。
- 不做手动拖拽串门。
- 不做键盘遍历像素场景内的房间与小人（登记例外，见 §3）；其余无障碍项按最小合规做。
- 像素场景色板不随明暗主题切换（色值来自 `tokens.pixel` 段，不在视图层硬编码）。
- 不为 DS-Bot 0.4.3 及更早远端实现旧形态端点。
- Android 不新增本地存储（离线复用既有读应答缓存）；Electron 像素版的离线存储是新增的（修订 4）。
- 不新增 DS-Bot 端点；全部能力来自既有登记端点与 `state` / `live` / `feed`。
- 不把沙箱 HTML 卡的内容做像素风重绘：Android 沿用既有沙箱 WebView 宿主与隔离要求，Electron 像素版在满足同等隔离要求的隔离宿主中显示。
- Android 不为像素办公室复制业务逻辑：与经典界面共享同一会话、控制器与 core，差异只在视图层；Electron 像素版没有经典界面，业务逻辑只在主进程保留一份。

## 3. 与既有规范的对齐与例外登记

像素办公室作为设置开关可切换的主界面，一上线就落入下列既有规范覆盖范围。立 tech 标准时按下表逐条登记；下表只列关键条目，完整的逐条处置表见 §3.3。

### 3.1 对齐项

| 既有规范 | 强度 | 像素办公室的处理 |
|---|---|---|
| `specs/android-dsbot.yaml` → `chat-outbox` | MUST | 沿用：发送后输入框立即清空，本地行「发送中」→ 服务端消息出现后由正式消息取代、不重复；请求成功但未对上时「已发送，等待确认」可删除；失败显示「未发送，点按重试」与「删除」，点按重试只发一次（重试中不可再点）；未送达与等待确认的消息按聊天保留，切走再回来仍在；失败消息若实际已送达，服务端消息出现后本地行同样消失；聊天里早前已有的相同文字不被误判为新消息的确认；**应用从不自动重发**。0.4.7 的 `requestId` 幂等键用于手动重试防重放 |
| `specs/windows-app.yaml` → `windows-commands-a11y-and-l10n` | MUST | 两半都保留：（1）与 macOS 对齐的 Ctrl 快捷键命令集——既有命令表（Dsh.Core 的 `WindowsCommands`）逐条在像素办公室下给出等价入口，快捷键、工具提示与 Ctrl+/ 快捷键一览保持可用，命令到像素办公室入口的映射表写进 spec；（2）最小合规——全部仅图标按钮与状态指示具备 `AutomationProperties.Name`，状态不只靠颜色表达，English 模式下所有可见文案为英文、无未本地化中文，新增的 ContentDialog 统一设置 `DefaultButton` 与 `CloseButtonText`。无障碍与 I18n 作为每个计划变更的验收项，不做收尾项 |
| `tech/android-client.yaml` → `a11y-touch-desc-shape` | SHOULD | 沿用：仅图标可点元素带 `contentDescription`（双语经 `tr`），装饰性图形 desc 为 null；可点元素交互区不小于 48dp，不得以 `Modifier.size()` 压掉 material3 默认强化，自定义可点元素用 `minimumInteractiveComponentSize` 或 48dp 容器补足；状态点需形状差异并带朗读名 |
| `specs/android-dsbot.yaml` → `work-phrase` / `shell-topbar` / `state-feedback` / `haptics-unified` | MUST / SHOULD | 沿用：系统开启减少动态效果时，像素场景停掉行走动画、气泡跳动与镜头推近，骨架占位静态不闪烁，页面直接切换无过渡；发送成功、待处理项作答成功与失败给可区分的触感反馈 |
| `tech/design-tokens.yaml` → `design-tokens-single-source` | MUST | 像素调色板登记为 `testdata/design/tokens.json` 的 `pixel` 段；各端 core 暴露强类型常量并以纯逻辑单测逐项锁定；不在视图层散落与令牌漂移的硬编码色值 |
| `specs/windows-app.yaml` → `windows-design-tokens-and-team-palette` | MUST | 场景色板固定不随明暗切换（小人主色取 `botColors` 的 light 套）；HUD、聊天面板与卡片跟随团队主题 / 强调色 / 明暗与 `layout` / `motion` 偏好；系统高对比度模式下 HUD 与面板回退系统色保证可读，场景保持像素色板 |
| `specs/windows-app.yaml` → `windows-offline-viewing` | MUST | 复用既有离线读应答缓存，不新增存储：按 harness 源（`scheme://host:port`，不含 token）分别保存；不保存 cookie 与任何写操作的应答；条数与字节数上限并淘汰最旧；换源后不再显示上一源缓存并清除；恢复在线后用最新数据整份替换离线内容 |
| `tech/state-persistence.yaml` → `database-cache-tolerant-open` | MUST | 复用既有 SQLite 缓存：独立数据库文件、写入经事务；打开时把缺失 / 无法打开 / 损坏 / 校验失败一律当作没有缓存，删除旧库后重建空库并回退为无缓存，不阻断启动、不抛到界面 |
| `tech/security-secrets.yaml` → `android-sensitive-input` | SHOULD | 密钥请求在像素办公室作答时用不回显 `SecretField`（密码变换、密码键盘、关闭自动更正），表单显示期间以 `SecureWhileShown` 加 FLAG_SECURE；App 主动复制的敏感文本经 `SensitiveClipboard`；值只进请求体，不写日志与诊断上报 |
| `tech/security-secrets.yaml` → `one-time-secret-display` | SHOULD | 一次性下发的明文凭据只在页面级内存状态显示，禁止 `rememberSaveable` 与任何持久化，离开页面即丢弃；显示期间 FLAG_SECURE，复制经 `SensitiveClipboard`；core 包装类型覆盖 `toString` |
| `tech/security-secrets.yaml` → `no-input-echo-errors` | MUST | 返回给界面或写入日志的错误不含原始用户输入与可能带凭据的 URL；需要记录地址时先经 `redact` |
| `tech/dsbot-api.yaml` → `version-baseline-and-degrade` | MUST | 连接时以 `POST /api/bot update-check` 读取远端版本（DS-Bot 取 `value.current`、dsh 取 `value.dsh.current`）；与基准（DS-Bot 0.4.7 / dsh 0.2.2-rc.3）不一致时显示提示；未知端点与未知字段降级显示而不是失败 |
| `tech/dsbot-api.yaml` → `endpoint-inventory-source` | MUST | 端点、请求/响应字段与 feed 事件格式以登记清单为唯一依据；登记区分「实测」与「源码核对」，只有源码核对的形态由首个消费它的变更先对真实服务实测并补夹具 |
| `tech/dsbot-api.yaml` → `hello-capabilities` | MUST | 未实测可用的能力经 capabilities 门控；0.4.3+ 的提问、暂停、队列插话、暂存附件等在 hello capabilities 里**没有**对应能力名，按 `state` / `live` 字段存在门控 |
| `tech/dsbot-api.yaml` → `exact-path-construction` | MUST | 基准地址先去尾部斜杠再拼子路径；把 `405` + `Allow: GET, HEAD` 的响应形态识别为路径构造缺陷 |
| `tech/dsbot-api.yaml` → `auth-cookie-and-host` | MUST | Host 与 harness trusted-host 一致且不带跨站 Origin；`dsh-auth` cookie 只存 App 私有存储，不出现在日志、dump 或诊断上报 |
| `tech/dsbot-api.yaml` → `incremental-sync` | MUST | feed 的 `revision` / `live` 事件之后以 `state` 的 `since` = 当前 revision 与 live 键做增量补齐；`unchanged` 不触发全量刷新 |
| `tech/dsbot-api.yaml` → `fixtures-sanitized` | MUST | core 测试夹具来自真实响应的脱敏副本：token、cookie、密钥字段替换占位值、对话内容为合成文本、结构与字段形态原样保留；脱敏须命中内容键后递归进内容区 |
| `tech/dsbot-api.yaml` → `spike-write-probes-non-mutating` | MUST | 对真实 dsh 取证时，写类端点只用不存在的 id 或无效参数取错误形态，不改动真实团队、会话、记忆或日程 |
| `specs/windows-app.yaml` → `windows-commands-and-shortcuts` / `windows-sidebar-search-and-needs-you` / `windows-team-sidebar-and-read-state` / `windows-in-app-notice-banner` | MUST | 搜索（Ctrl+K 聚焦）、「需要你」汇总入口、按 harness 主机隔离持久化的本机未读已读状态（`read-state.json`）、应用内提醒横幅、重新加载与设置等命令在像素办公室下保留等价入口；既有桌面命令与快捷键表逐条映射，映射表写进 spec |
| `specs/windows-app.yaml` → `windows-bot-chat-controls-and-cache` / `windows-side-chat-and-btw` / `windows-group-chat-collaboration` / `windows-chat-status-bars` | MUST | 分段切换与新建分段、运行统计、Bot 间消息、Side chat 旁路与 btw 卡、引用其他聊天摘要与群进度、电脑操作请求与模型失败修复卡全部保留 |
| `specs/windows-app.yaml` → `windows-native-charts-and-sandbox-html` / `windows-secrets-connectors-mail` | MUST | show_view 图表段按数据绘制、超限或畸形降级为只读摘要；沙箱 HTML 卡沿用隔离的 WebView2，不重绘内容；密钥卡按 delivery 呈现（vault 用 `PasswordBox`，ref/file 多行原样提交且 file 按原长 ≤16384 校验，值不回显不进日志）；待发邮件确认 `mail-send-answer` |
| `specs/macos-app.yaml` → `macos-l10n-and-a11y` / `macos-app-menus-and-shortcuts` / `macos-team-sidebar-shell` | MUST | App 源码中用户可见中文一律经 `I18n.tr`（仓库内扫描测试随完整回归运行）；仅图标按钮提供辅助功能标签，状态指示具有形状或文字；既有菜单与快捷键（⌘K 搜索、⌃⌘↑/↓ 切换聊天等）在像素办公室下保留等价入口；未读以侧栏条目选中为已读条件 |
| `specs/macos-app.yaml` → `macos-side-chat-shell` / `macos-cards-dock-shell` / `macos-secrets-connectors` | MUST | Side chat（side-new、side-ask、side-cancel、side-close）、图表按数据绘制与降级、沙箱 HTML 卡禁网隔离全部保留；密钥卡按交付方式作答（存储交付单行安全输入去空白，ref/file 多行原样提交），值不回显不写日志 |
| `specs/android-dsbot.yaml` → `team-read-state` / `side-chat` / `computer-use-request` / `model-repair-card` / `mail-send-card` / `pending-dock` | MUST | 平台无关的已读规则、旁路、电脑操作请求（deny / once / always 与 computer-stop）、模型失败修复卡、邮件发送卡与待处理排序语义；像素办公室在 Android 上照此实现 |

### 3.2 例外登记（立 tech 标准时须显式写入）

1. **豁免「键盘遍历像素场景内的房间与小人」**。像素场景是位图直写的自绘画面，房间与小人不是可聚焦控件。等价替代：缩略总览的房间列表与房间内的成员列表是原生列表，可用键盘与读屏遍历，承载与场景相同的信息与入口。范围仅限像素场景内的键盘遍历，**不豁免** HUD、聊天面板、卡片与列表。
2. **不为 0.4.3 及更早远端实现旧形态端点**，与 `version-baseline-and-degrade` 的「尽力可用」存在张力。处理：仍做 `update-check` 与版本提示；旧远端上缺失的能力按「此远端版本不支持」提示，不实现 `state.questions` / `answer-question` / `dismiss-question` 等 0.3.10 形态。
3. **像素场景色板不随明暗主题切换**。色值来自 `tokens.pixel` 段（不违反 `design-tokens-single-source` 的「禁止视图层硬编码」），但与「跟随主题」的预期不同。处理：场景固定色板，HUD 与面板跟随主题；语义色的浅/深对比度 ≥ 4.5:1 校验只对 HUD 与面板生效。

### 3.3 既有 MUST 逐条处置表、未登记端点与双界面交付规则

2026-12-10 第二轮 review 的结论，随计划变更 `pixel-specs-and-tech` 落档。

**处置表。** §3.1 的对齐表最初是手工枚举的，对照 `specs/windows-app.yaml` 漏掉了 Side chat 旁路、电脑操作请求与模型失败修复卡、邮件发送确认、沙箱 HTML 卡与 show_view 图表段、分段切换与运行统计与 Bot 间消息、群进度、未读已读状态、搜索与「需要你」汇总、桌面命令与快捷键。需求方确认这些漏项**全部补入，不作豁免**。此后「与经典界面对等」不再靠手工清单判定：`pixel-specs-and-tech` 产出一张**既有 MUST 逐条处置表**，把 `specs/windows-app.yaml`、`specs/macos-app.yaml`、`specs/android-dsbot.yaml` 中聊天、待处理与主外壳的每条 MUST 登记为保留、等价替代或显式豁免；豁免只允许经原规格的 delta 显式登记，新立的 tech 标准不改写既有 spec；新增需求先落表再实现。macOS 与 Android 经典界面的部分 MUST 表述与 Windows 不同（例如独立的「需要你」汇总页在 macOS 与 Android 已被行内提示取代），移植以 Windows 像素办公室为行为基线（修订 4 改为 Electron 像素版），冲突项在表中逐条登记。

**未登记端点。** `side-new`、`side-ask`、`side-cancel`、`side-close`、`bot-open-part`、`run-stats`、`room-progress`、Bot 间消息与沙箱 HTML 卡的数据来源在 specs 与三端代码中使用，但按名称在 `tech/dsbot-api.yaml` 中检索不到登记。按 `endpoint-inventory-source`，在 `pixel-specs-and-tech` 内逐项核对并补登记（区分实测与源码核对，写类端点只用不存在的 id 或无效参数取证）；补登记完成前后续变更不得消费这些端点。

**双界面交付规则。** 像素风重写且 v1 全量对等意味着每个平台长期维护两套完整界面。需求方授权在本次 review 定下规则，随 `pixel-specs-and-tech` 写入 tech 标准：

1. 像素办公室与经典界面共享同一会话、控制器与 core；差异只允许在视图层（布局、绘制与交互），不得为像素办公室复制业务逻辑。
2. v1 之后，改动经典界面聊天、待处理、房间对象或主外壳的变更，默认在**同一变更内**让像素办公室达到同一能力并一起验收，不默认滞后。
3. 确需滞后时，必须在该变更的 `proposal.yaml` 显式登记像素办公室的能力缺口，并在对应平台的像素办公室里程碑（或新里程碑）立计划变更补齐；未登记的滞后按范围违规处理。
4. 对等的判定以处置表为准。

**修订 5（2026-12-15，随 `desktop-native-retire` 落档）。** 旧 Windows 与 macOS 原生桌面端已退役：本文中提到「Windows 与 macOS 原生」的段落是退役前的设计记录，现行桌面实现只有 Electron（经典版与像素办公室双模式）。

**修订 4（2026-12-12，随 `pixel-retarget-specs` 落档）。** 处置表在 windows-app 一节新增「Electron 像素版」列，以 `specs/windows-app.yaml`（Windows 原生经典版）为对等基线逐行登记承接方式与承接变更；macOS 一节转为历史记录。双界面交付规则扩展为跨产品：

1. 规则 1 只约束 Android；Electron 像素版没有经典界面，业务逻辑只在主进程保留一份。
2. 改动 Windows 或 macOS 原生经典版、Android 经典界面的聊天、待处理、房间对象、管理或主外壳能力的变更，默认在同一变更内让 Electron 像素版（与 Android 像素办公室）达到同一能力并一起验收；确需滞后时在该变更的 `proposal.yaml` 显式登记能力缺口，并在路线图立计划变更或把补齐内容追加到对应 electron-office-* 或 android-pixel-* 计划变更的 details；未登记的滞后按范围违规处理。
3. 建设期口径：规则自 `pixel-retarget-specs` 归档起生效。Electron 对应能力所在的计划变更尚未归档时视为必然滞后，按第 2 条登记并追加；对应计划变更已归档的能力严格同一变更交付，不得以建设期为由滞后。以 tech 标准 `pixel-office-exceptions` 的 `dual-ui-same-change-delivery` 为准。

## 4. 数据契约

### 4.1 连接与鉴权

- 复用各端既有的 harness 地址配置与会话 cookie，不引入第二个地址来源。
- 请求一律 `POST /api/bot`，请求体 `{"endpoint": …, "payload": …}`，应答 `{"ok":true,"value":…}` 或 `{"ok":false,"error":{code,message,details}}`。
- 路径按 `exact-path-construction` 构造：基准地址先去尾部斜杠再拼子路径，禁止手写拼接（双斜杠会被 dsh 前缀路由静默失配，落静态兜底后回 `405` + `Allow: GET, HEAD`）。
- Host 必须是受信主机；不得带跨站 `Origin`；`401` 判会话失效、`403` 判 Host / Origin 被拒。
- token 只用于换取会话；cookie 只存 App 私有存储，不进日志、诊断上报、探针输出与未脱敏夹具。
- **版本基线**：连接时以 `update-check` 读取远端版本，与基准（DS-Bot 0.4.7 / dsh 0.2.2-rc.3）不一致时显示提示但尽力可用。

### 4.2 同步机制

- `GET /api/bot/feed`（SSE，`event:` / `data:` 帧）：`hello` / `revision` / `live` 触发取 `state`；`message` / `stream` / `room` / `notice` 作为聊天与提醒增量。
- `state` 走 `since`（revision）+ `live`（liveKey）增量询问，服务端 `unchanged` 时零负载。
- 0.4.3 起 SSE 帧带 id（`boot:seq`）用于续传；服务端轮换时立即重连且不闪「正在重连」。
- 断线指数退避（上限 60s，成功归零）；新连接周期不续传。
- `hello` 握手协商 api 版本与 capabilities 名单，作为新能力的唯一门控来源；0.4.7 的 api 仍为 1、CAPABILITIES 名单与 feed SSE 协议相对 0.4.3 不变。

### 4.3 场景只读字段清单

| 用途 | 字段 |
|---|---|
| 小人 | `state.bots[]`：`id` `name` `role` `color` `capabilities` `model` `appliedModel` `sessionId` `sectionId` `blocked` `failures` `sessionMissing` `cleanParts?`。**不使用 `avatar{shape,image}`**（小人纯代码绘制；聊天面板里的成员头像沿用各端既有头像规则） |
| 主 Bot | `state.mainBotId` / `state.mainBotIds` |
| 房间 | `state.rooms[]`：`id` `name` `members[]` `admin` `mode` `notice` `seq` `preview` `sectionId` `idlePaused` `goal{title,status,stages,current}` `todos[]` `tasks{}` `cleanParts?` |
| 楼层 | `state.sections[]`：`id` `name` `collapsed` `color`（blue / orange / green / violet / rose）；归属看 bots / rooms 的 `sectionId` |
| 工作中 | `live.work.bots{botId→{since,tool,said,note,target,roomId}}`、`live.work.rooms{roomId→[{botId,tool,said,note,target,speaking}]}`、`live.work.activeRooms[]` |
| 串门 | `live.work.delegations{[roomId]:[{id,botId,status,startedAt,finishedAt,resultSeq}]}`、`work.bots[].roomId` |
| 暂停 | `live.work.paused[]{id,ref?,from?,fromName?,to?,toName?,reason,kind,goal?,question?,bounces?,rounds?,roomId?,at?}`、`rooms[].idlePaused` |
| 等你处理 | `live.inbox{count,counts{decide,fix,suggest},items[]}`、`live.userQuestions[]`（门控看 `state.userQuestions` 字段存在）、`live.work.approvals[]`、`state.secretRequests`、`state.connectorRequests`、`live.learning`、`live.browserHolds`、`state.views{会话id→{id,callId?,title,view,askedAt}}` |
| 气泡与角标 | `live.botTails{botId→{lastAt,preview,lastBotAt,latestTurn}}`、feed `notice` 事件、`POST /api/bot notices {boot,since}` |
| 聊天 | `room-chat {roomId, after?}`（群，0.4.3 支持 tip 增量快路径，失败 fail-closed 退回整页）、`chat`（私聊）、`session-mentions {sessionId,seqs≤64}`、`earlier`（0.4.7 增 `deliverables` 参数）；条目 `mentionRefs[{start,end,botId}]`（UTF-16 code unit） |
| 附件 | 聊天条目 `imageRefs[]` / `files[]`、`markdown-image {mime,bytes,size,rev}`、`file-download`（512 KiB 分块）、`state.imageLimits{maxImageBytes,maxFileBytes,maxBatchBytes,mediaTypes?}`（0.4.7：`maxFileBytes` 改 64MB，新增可选 `maxImagesPerMessage` / `maxMessageImageBytes`） |
| 门控 | `state.readOnly`、`hello` capabilities、`state.imageLimits` 字段存在、`state.userQuestions` 字段存在 |

### 4.4 v1 写端点清单

| 类别 | 端点 |
|---|---|
| 聊天 | `send {sessionId,text,images?,files?,requestId?,mode?}`、群文字经 `session/prompt`（dsh unary RPC，`client-request` / `server-response` 信封）、`bot-steer-queue {sessionId,ids?}`、`session-queue-update`（不可用时降级为 `bot-steer-queue`） |
| 附件发送 | `stage-image {mediaType,data,name?}`、`stage-file {name,data}` + `send`；0.4.7 可用时走 `POST /api/bot/upload`（头 `x-upload-kind=image\|file`、`x-file-name`、`x-media-type\|content-type`、可选 `x-session-id`；file ≤64MB 流式直传、image ≤16MB base64 暂存；与 `/api/bot` 同源 cookie 与受信 Host）。上限以 `state.imageLimits` 为准 |
| 看板 | `room-todo {roomId,id,done?}` / `{roomId,id,action:remove}` / `{roomId,action:clear}`、`task-note {roomId,id,text}`（≤500 字，成功后服务端以用户身份向群发「@成员名 备注」）、`task-cancel {roomId,id}` |
| 管控 | `stop-member-work {roomId,botId}`（群内必须带真实群 id，私聊才用空串或省略）、`stop-room-work {roomId}`、`resume-work`、`cancel-work`、`resume-room-pause` |
| 审批 | `session-question-answer {sessionId,requestId,answers[{id,selected[],custom?}]}`、`session-question-dismiss`、`approval-answer {id,choice:allow\|reject}`、`secret-set {requestId,value}` / `secret-allow {requestId}` / `secret-cancel {requestId}`、`connector-request-cancel {requestId}`、`learning-answer {id,approve}`、`browser-give-back {botId,outcome}` |
| show_view 卡片 | `dismiss-view {sessionId}`（关闭）、`view-reply {sessionId,viewId,action,values}`（富渲染作答，参数与 `validateViewAnswer` 一致） |
| 旁路 | `side-new`、`side-ask`（`recent:true`）、`side-cancel`、`side-close`；btw 卡删除 `btw-delete {sessionId, cardId}` |
| 会话与统计 | 分段切换与新建分段 `bot-open-part` / `bot-new-part`、运行统计 `run-stats`、Bot 间消息（exchange）；溢出修复 `new-part`（仅 Unknown endpoint 时降级 `bot-new-part`）、找回会话 `recover-session`、重试 `resume` |
| 看板 | 群进度 `room-progress` |
| 电脑操作 | `computer-app-answer`（deny / once / always）、`computer-stop` |
| 邮件 | 待发邮件确认 `mail-send-answer {requestId, choice, fields}` |

写操作纪律：

- 发送走 chat-outbox 语义，**从不自动重发**；手动重试只发一次并复用同一 `requestId`（0.4.7 起为幂等键，重放去重；`bot/unavailable`「The message could not be confirmed saved to disk. Retry with the same requestId.」按 `details.requestId` 同 id 重试）。
- `task-cancel` 前二次确认；勾选待办发送明确的 `done` 目标值而非依赖翻转。
- 状态以 feed 推送的 `state` 为准刷新，不本地乐观改写。
- 上表中旁路、分段、运行统计、群进度与 Bot 间消息各端点的参数形态尚未在 `tech/dsbot-api.yaml` 登记，以 `pixel-specs-and-tech` 的补登记结果为准（见 §3.3）。
- 其余写端点（待办、任务、管控、审批）失败一律不自动重试，提示原因并提供手动重试。

### 4.5 降级规则

- 字段缺失一律不显示，不报错。
- 懒创建字段（`rooms[].todos`、`rooms[].tasks`）不按缺失判定远端不支持：字段存在或 `hello` 握手成功（非 LEGACY）即显示入口，缺失按空状态呈现；仅 LEGACY 且缺失时隐藏。
- 未知端点（`bot/not-found` 且 message 含 Unknown endpoint）显示「此远端版本不支持」。
- 成员名称与颜色以名册 `state.bots` 为先、条目值为后备，两者都缺显示通用「某个 Bot」，不显示原始 session id。
- 群轮次 `running` / `speaking` 同时兼容布尔 + 单值与旧的数组形态。
- **0.4.7 vault 脱敏**：群消息文本 / 预览 / 文件名经 `redactGroupVault` 脱敏为 `[secret]` / `[hidden until vault unlocks]`，且改写时**删除 `mentionRefs`**。@ 高亮必须按实际下发的 `mentionRefs` 渲染，不得假定其存在或与原文等长。
- **0.4.7 提问卡 `imWithheld {reason,platform?}`**：按 withheld 呈现，不显示作答控件，只给可读原因。
- **0.4.7 密钥请求**：`secretRequests` 已过滤本地 CLI 成员群请求；`answerPending=true` 时 `status` 被改写为 `pending`，按改写后的值呈现。
- **0.4.5+ 退役端点**：`bot-move-to-background` / `bot-stop-task` / `bot-task-send` 恒回 `bot/unsupported`，`live.work.canBackground` 恒空对象，`bots[].tasks` 基本不出现 —— 像素办公室不提供后台任务入口。
- `state.imageLimits` 缺失时不显示附件入口。
- 聊天条目的待办正文、任务目标、进度、结果与备注不写入日志、诊断上报与探针输出。

## 5. 场景模型

### 5.1 层级

```
小镇（一张小镇地图）
├── 镇中心广场 = 「开放工位区」（未归组的房间、未归组的 Bot 与 DSH Agent）
└── 街区 = 分组 state.sections[]（按数组顺序沿主路从广场向右依次排开）
    └── 建筑 = 群 state.rooms[]（成员数决定建筑尺寸）
        └── 工位 = 该群成员；小人 = Bot
```

**小镇地图（修订 13，变更 pixel-town-scene-spec）**：像素场景呈现为一张小镇地图，取代「一栋楼、每层一行装箱」的布局。镇中心广场是开放工位区，位于小镇西端，主路从其右侧向右延伸，并以主路行为中轴上下居中（与已评审通过的 pixel-town-mockup-review 效果图一致）；每个分组是一个街区，按 `state.sections` 数组顺序从广场沿主路向右依次排开（没有房间的分组不占宽度、不产生街道）；每个群是所在街区的一栋建筑，建筑里的工位属于该群成员。街区内的建筑按 `roomId` 码点字典序沿水平街道上下两侧交替排列（偶数槽在北侧、奇数槽在南侧），每侧最多 6 栋、每 12 栋一条街；超过 12 栋的街区向下延长一条竖向支路并在下方依次增加街道。每栋建筑的门开在朝向所在街道的一侧外墙正中（北侧建筑在底墙、南侧建筑在顶墙）。可走格是建筑内部格、门格、主路 / 街道 / 支路格与广场开放区格；外墙、支路外的街间隔行与小镇范围外不可走。团队的 DSH Agent 坐在广场开放区 Bot 之后的工位上，不走动、不串门。

- 街区名直接取分组名；不需要小镇名。
- 一个 Bot 可属多个群，「家」按下列规则确定（保证稳定、不因数组顺序抖动；分组与群的数据归属、命名与家判定不因小镇布局改变）：
  1. 取它 `sectionId` 所在街区中含它的群；
  2. 若该街区没有含它的群，取它所属群中 `roomId` 字典序最小的那个群所在的街区；
  3. 若它不属于任何群，住「开放工位区」（广场）。
- 小人当前所在建筑 = 它正在工作的群（`work.bots[].roomId` / `delegations`），否则在家。
- 过渡期口径：`floorId` 保留为街区 / 开放区标识，每个楼层键都对应同一张小镇地图坐标网格（`scene.layouts` 的各份布局共享坐标），导航自修订 15 起收为两级（小镇全景 → 建筑内部，见 §5.2、§6.1）；`floorId` 仍是建筑内部热区与绘制过滤小人、以及镜头取景（整镇 / 广场 / 街区）所用的街区键。

### 5.2 小镇全景（原「楼层视图」）

**两级导航（修订 15，变更 pixel-town-map）**：楼层视图取消，导航只有「小镇全景 → 建筑内部」两级；小镇全景是默认视图，取代原先的缩略总览与过渡期楼层视图。

- 常驻画布：小镇全景与建筑内部共用同一个 `<main>` 与同一个画布节点，只换属性、热区与侧栏，不卸载画布（镜头 ref 不丢）；全景点建筑时镜头从全景推近，返回时拉远回原取景。
- 画什么（3/4 俯视，一张全镇位图）：地面（道路 `town-path`、广场 `town-plaza`、草地与两种杂草变体——杂草按格坐标哈希 `(x×7+y×13) mod 7` 确定性选取）、广场开放工位区的家具、建筑外观、室外小人、亮窗与「!」。建筑外观统一为屋顶在上、窗行在中、门 / 墙立面在下（不按门的朝向翻转）；屋顶瓦片按 §7.4 的编号规则取 `town-roof` / `town-roof-alt`。建筑包围盒内不画室内家具、室内地板与墙——它们只出现在建筑内部。
- 画家序：建筑与小人按底边的源像素 y 升序绘制（同 y 按 x 升序）。脚落在建筑包围盒里的小人在屋顶之下、不画，它在楼里的活动迹象由亮窗与「!」表达；街上的小人画在它上方那排建筑之前。
- 活动迹象：**建筑内的 Bot 由亮窗与「!」代表，不画在屋顶上**——落在建筑包围盒内的 Bot 不在全景里画小人，它的工作由所在建筑的亮窗表达、等待处理由建筑上方的「!」表达（规格 `pixel-office-floor-display` 的 `indoor-bots-not-drawn` 场景）；画在广场与街上的小人照常显示并带状态图标。有人工作的建筑（`workingRoomIds`：某 Bot 的 `currentRoomId` 为该房间且 `status` 为 working）窗行画亮窗 `town-window-lit`；有等待处理项的建筑（`pendingRoomIds`，与列表角标同一份判定）在包围盒顶行正上方一行、门列画 `town-alert`「!」。全景取景比布局多留顶部一行（该行保持场景外底色、不铺草地），「!」不会被视口裁掉。
- 招牌：每栋建筑一块 DOM 叠层招牌（`town-sign`，横跨包围盒居中、底边贴窗行顶边，不盖亮窗与「!」），显示群名与成员数，对读屏隐藏（可读信息由 DOM 列表承载）。
- 小人头顶只画**状态图标**（形状 + 颜色双重区分）：工作中 / 等你处理 / 暂停 / 异常 / 空闲 / 掉线。
- 不画进度条、不画气泡与名字标签（气泡与进度留给建筑内部）；叠层层常驻但在全景为空。
- 镜头：三个取景目标——整镇（布局换算源像素、顶部多留一行）、广场（开放工位区向四周各扩 1 格）、街区（该街区建筑包围盒的并集向四周各扩 1 格），都按整数倍缩放并居中于主区域；内容大于视口时可用拖拽与滚轮平移在小镇边界内滚动、Ctrl+滚轮整数倍缩放。镜头只画可见区域，状态与视口无关（scale-visible-region）。
- 动画：小镇全景里全镇小人都画在同一张地图上，帧轮播与走动重绘只计「画在全景里」的小人（在建筑里的不计）；场景 tick 仍按全部小人的走动与完成态推进，跨街区出发的首拍在相邻世界格之间照常插值。
- 昼夜与四季（修订 16，变更 `electron-office-daylight`）：全景按本机时钟取档——小时分白天 / 傍晚 / 夜晚，月份分春 / 夏 / 秋 / 冬。地面换季节草地、种确定性装饰树与路灯；傍晚 / 夜晚把非灯光场景瓦片的调色板与 `daylight` 色预混合（不另盖一层、不改画家序），亮窗、路灯的灯柱与灯头、「!」、悬停高亮、小人与状态图标保持原色，不被压暗或染色（详见 §7.5）；灯光与季节只是氛围，不承载状态信息；建筑内部不随昼夜与季节变色。

**家具层（修订 8，变更 electron-office-scene-furniture）**：小镇全景与建筑内部共用同一画布，在瓦片层之上、小人层之下加一层**装饰家具**：七种已入库家具瓦片（工位桌、显示器、白板、便签墙、目标条、沙发、绿植）按确定性摆放规则绘制，色值只取 `tokens.pixel`，不新增资产。摆放规则集中成一张表：房间内部（左上角为 (ix, iy)、宽 iw、高 ih）左上 `(ix, iy)` 画白板、右上 `(ix+iw-1, iy)` 画便签墙、右下 `(ix+iw-1, iy+ih-1)` 画绿植、左下 `(ix, iy+ih-1)` 画沙发、目标条画在门同列的内部顶行 `(door.x, iy)`（与原型的 `#W.G.S#` 一致，门前通道留空）；每个工位格正下方一格 `(seat.x, seat.y+1)` 画工位桌，显示器画在桌右侧一格 `(seat.x+1, seat.y+1)`，二者不被角色帧遮挡（角色帧 32×48 站在工位格上，只向上伸出工位格上方两格；对齐原型 `#.dmdm#` 的排布）。开放工位区只给每个开放区座位在正下方一格画工位桌、桌右侧一格画显示器，不画房间专属家具；小镇全景只画广场开放工位区的这部分家具，建筑包围盒内不画室内家具（随后被建筑外观盖住）。按绿植、沙发、目标条、便签墙、工位桌与显示器、白板的保留优先级分配格子：目标格必须落在房间内部（开放区座位须落在开放区内）且不等于门格，越界或已被更高优先级家具占用的项省略；工位桌与显示器作为一对共用一次占位检查，两格都可用才落定，任一格不可用则整对省略、不占格。因此放不下时按白板、显示器与工位桌、便签墙、目标条、沙发、绿植的顺序省略。家具瓦片本身不承载信息：画在瓦片层之上、小人层之下，不遮挡门格，不改变工位格、访客位、可走性与布局格，不改场景规格、场景纯逻辑与 golden；家具不新增可点元素，其点击入口由变更 `electron-office-scene-hit-targets` 承接（§5.3 场景内可点对象）；建筑内部白板、便签墙、目标条与显示器上的只读信息面板由需求 `pixel-office-inworld-info` 规定（变更 `electron-office-inworld-info`，§5.3 场景内只读信息面板），相关界面文案经 I18n。

**场景可点热区（修订 9，变更 electron-office-scene-hit-targets）**：小镇全景与建筑内部在画布上方叠一层透明、可聚焦的原生按钮热区，位置由镜头帧、视口与场景每帧换算，随镜头与场景实时对齐（视口外的目标不生成或裁剪到视口）。小镇全景每栋建筑一个热区（带该建筑自己的街区键），点进建筑内部；房间内部每个小人一个热区（按精灵不透明身体框锁定：横向对齐座位列宽 16 源像素，不遮挡白板、目标条、便签墙；打开该 Bot 的聊天，有待处理项时打开并聚焦对应卡片），白板、便签墙、目标条、成员名牌各一个热区（白板、便签墙、目标条打开与现有侧栏按钮相同的看板、待办、目标面板，成员名牌打开房间对象面板的成员页签，展示成员名与状态）。热区可 Tab 聚焦，带经 I18n 的双语可读名称与可见焦点框，Tab 顺序按空间顺序稳定（自上而下、自左而右）；悬停时位图缓冲给对应房间或小人画高亮框（2 源像素：外圈最暗色、内圈最亮色，两色均取自图集调色板），光标为像素指针；拖拽超过阈值不触发导航且不改变小人位置，镜头平移缩放照常可用。热区是既有入口的等价入口：保留小镇全景的建筑列表、成员列表与侧栏按钮，不扩大 `keyboard-scene-traversal-exemption` 豁免范围，不改场景逻辑与既有 MUST。

**长椅与环境生物（修订 20，变更 `electron-office-ambient-actors`）**：小镇全景新增**纯装饰**的长椅与环境生物——不进 DOM、不生成热区、不承载状态、不参与 Bot / Agent 的结算（不进占用表、不阻塞寻路），只使用既有调色板槽位（新增的母版帧与瓦片不新增令牌、色值与 Android 镜像）。**长椅**：广场开放区底行两处（`(openArea.x+1, 底行)` 与 `(openArea.x+width-2, 底行)`）画 `town-bench`，画在地面层、建筑与小人之下，与广场家具一样参与昼夜预混合；长椅格与场景逻辑共用场景规格 `ambient-anchors` 的 `benchCells` 同一公式（渲染层直接引用场景纯函数，不另写一份）。**四类生物与锚点**：广场固定有猫与鸟，每个含房间的街区再按「狗、蝴蝶」循环各有一只；猫的锚点是第一张长椅右侧一格（须在广场开放区内，否则取广场中心），鸟的锚点是距广场中心最近的树格（平局取 y 小者、再取 x 小者；没有树取广场中心），街区锚点是其左侧支路列与主路行的交点，蝴蝶的锚点是距街区锚点最近的草地格（没有草地则不派生）。**树格与路灯格公式的规格来源**：树格（镇内草地里 `(x×13+y×29) mod 17 = 0` 的格，避开「!」格）与路灯格（沿每条道路行两侧紧邻的一行、每 6 列一段取第一块非「!」、非树且未被先前路灯占用的草地）原先只写在渲染层，现在写进场景规格参数（`treeCells`、`lampCells`、`treeHashX` / `treeHashY` / `treeHashModulus`、`lampColumnStride`）；场景纯逻辑 `ambient.ts` 只读参数计算，并有一致性单测锁定它与渲染层 `townTreeCells` / `townLampCells` 逐格一致（正式代码不跨层引用，测试可跨层 import）。**行为（确定性，不读随机数与墙钟）**：猫与鸟原地停留；狗在道路、广场开放区与草地巡游（半径 6），蝴蝶在草地巡游（半径 4）——各物种的允许地形与半径均**以各自锚点为中心**（猫广场开放区半径 2、鸟草地半径 2，用于让位），允许格排除长椅、树与路灯格；巡游类每 20 tick 步进一次，方向由「生物 id:步序号」的 UTF-8 FNV-1a 32 位哈希对方向表（上、右、下、左）取模决定；目标格被任何 Bot / Agent 本拍结算格、其他生物（本拍已结算者的当前格或尚未结算者的上一拍格）、长椅、树、路灯占用，或超出允许地形时，留在原格不动；没有上一拍时落在锚点不动，同一 tick 重建原样沿用上一拍。但有两种情况**视同没有上一拍**：先落在当前锚点（朝向为默认朝向、不处于移动中），再按让位规则结算——① 上一拍格在当前布局下已过期（场景规格 `ambient-collision` 的 `staleCell`：团队规模变化后小镇重排，上一拍格既不是该生物的允许格也不等于当前锚点；该检查先于同拍守卫与常规步进），② 上一场景里没有该生物的记录（旧夹具没有 ambient 数组，或新增街区派生出新的生物）且有村民站在锚点上；因此应用启动时先以空团队建场景、真实团队到达后猫与鸟会回到长椅旁与树旁，且任何 tick 任何环境生物都不与任何 Bot / Agent 同格。**让位**：Bot / Agent 结算完成后，若某生物当前格被任一 Bot / Agent 占用，立即按上、右、下、左找第一个合法相邻格挪过去（猫、鸟同样适用，不受步长与同拍守卫限制）；四邻都没有，再在允许格内按离当前格的曼哈顿距离（平局取 y 小者、再取 x 小者）取最近的一格；全都没有则本 tick 的 `cell` 置 null（不显示），下一拍锚点合法且未被任何 Bot / Agent / 其他生物占用时回到锚点（回锚点只看占用，不套树格 / 长椅排除——鸟的锚点本身就是树格）。**绘制**：每条生物在当前格画 16×16 母版帧（猫、狗、鸟、蝴蝶各两帧），帧原点与小人同一约定（帧清单的站立基点对齐格底边中点像素，帧正好铺满当前格、不伸进邻格），不做格间插值；画在地面、广场家具与长椅之后、建筑与小人之前——在建筑与村民之下，不进建筑内部，不遮挡 Bot / Agent 与状态图标；蝴蝶只在春 / 夏显示（秋 / 冬不画，不传 `daylight` 按春），其余物种四季常显；`cell` 为 null 或落在建筑包围盒内的不画；生物用原调色板，不参与昼夜预混合（与小人口径一致）。**动画与重绘**：全景只要画着一只 `cell` 非 null 的环境生物，就算有可见动画（两帧轮换要推进相位）；场景 tick 在场景里存在狗或蝴蝶时按节拍推进（与 `cell` 是否为 null 无关，保证下一拍能回锚点），只有猫、鸟或没有环境生物时不因生物推进 tick；减少动态效果或 quiet 下恒取首帧，静态态的画面签名包含每条生物的 id 与格（`cell` 为 null 的不进签名），所以静态模式下只有生物换格也会请求重绘一帧，`moving` 变化不触发重绘。建筑内部（`drawFloor`）不画长椅与环境生物；房间视图、热区、DOM 与文案都不改。

### 5.2.1 公告栏求助

修订 23，变更 `pixel-town-bulletin-board`：把「需要你」带进小镇。公告栏立在镇中心广场开放区顶行居中两格（`x = openArea.x + floor((openArea.width - 2) / 2)`、`y = openArea.y`，右半紧邻），无待处理项时是空白公告板、存在任意待处理项时贴纸张；只在渲染层按布局画瓦片，不修改布局、可走性、寻路与占用、环境生物、场景输出与 golden，建筑内部不画。两格各是一片 16×16 小镇瓦片（`town-bulletin-left` / `right` 与 `town-bulletin-papers-left` / `right`，见 §7.4），透明底、只用既有固定色槽，与场景瓦片一起参与昼夜预混合，画在广场家具与长椅之上、环境生物与建筑村民之下。

- **热区与化身相邻**：公告栏两格上叠一个随镜头对齐、按既有热区空间顺序排入 Tab 顺序的原生可聚焦按钮热区（`bulletin-board`），建筑内部与布局缺广场时不生成，可读名称经 I18n 并含待处理总数；点击或键盘激活打开公告栏浮层。玩家化身在小镇全景（含 Bot 私聊仍画小镇全景）与公告栏任一格上下左右相邻时显示非聚焦提示「查看公告栏」，按 Enter 等效于激活热区；进入真实房间不提示。不新增全局快捷键，不扩大像素场景的键盘遍历豁免。
- **浮层与纸条**：公告栏浮层沿用像素面板（`role=dialog`，Escape 可关闭，焦点进入与回焦规则与既有面板一致），显示标题、总数、空状态与纸条列表。数据与 HUD「需要你」是同一选择器（`buildNeedsYou`：同一来源、过滤、计数、排序与分节顺序），不另建查询或数据口径；每条委托一张纸条，按分节顺序展平，显示发起村民名字、头像位（复用对话框头像的规则，缺图或失败回退像素头部或占位）、种类图标加可见种类文字，以及摘要（空摘要用种类文字；密钥请求摘要只显示请求名、不含值）。点纸条与点「需要你」条目共用同一跳转（跳到对应聊天并关面板），打开相同作答卡；不做本地乐观改写，作答后以服务端推送的最新团队快照更新卡片与公告栏计数。
- **只读宿主**：仍可打开查看全部纸条并显示「此 DSH 为只读」；纸条不禁用、照常可点并执行同一跳转，作答卡内的作答与写入口由既有审批停靠区的只读逻辑禁用，公告栏自身不发起任何写调用——与「需要你」条目行为一致。
- **双语、无障碍与静态重绘**：新增文案全部进 I18n，English 模式无未本地化中文；热区、纸条与面板标题都有可读名称与可见焦点样式，图标对读屏隐藏并旁有可见文字。公告栏「是否有待处理项」进静态态（减少动态效果或团队 motion 为 quiet）的画面签名：只有待处理有无变化时也重绘一帧，同一状态重建不重复请求。
- Android 像素办公室暂无公告栏，缺口已在里程碑 `android-pixel-parity` 的 `android-pixel-avatar` details ③ 登记，本变更不改 Android 与 roadmap。

### 5.2.2 小镇日历

修订 24，变更 `pixel-town-calendar`：广场上立一块日历牌，把既有定时日程带进小镇。日历牌立在镇中心广场开放区顶行最右一格（`x = openArea.x + openArea.width - 1`、`y = openArea.y`；缺 `openArea` 或宽小于 3 时不生成），单片 16×16 小镇瓦片 `town-calendar-board`（见 §7.4），透明底、只用既有固定色槽，恒定不随数据变（不进静态画面签名）。只由渲染层按布局绘制：在广场家具、长椅与公告栏之后，环境生物与建筑 / 村民之前，参与昼夜预混合，不画在建筑内部；不改布局、可走性、寻路 / 占用、环境生物、场景输出与任何 golden。

- **热区与化身相邻**：日历牌格上叠一个随镜头对齐、按既有热区 y / x / key 空间顺序排入 Tab 顺序的原生可聚焦按钮热区（kind 与 id 均为 `calendar-board`，动作 `open-calendar`），小镇全景（含 Bot 私聊仍画小镇全景）生成，建筑内部、缺 `openArea` 或宽小于 3 不生成；可读名称经 I18n。玩家化身在日历牌上下左右相邻时显示非聚焦提示「查看日历」，按 Enter 等效激活热区；化身相邻登记与公告栏同在全景判定下（公告栏在前）。不新增全局快捷键，不扩大像素场景的键盘遍历豁免。
- **浮层与读取**：点击或键盘激活打开日历浮层（`.pixel-panel`，`role=dialog`，含关闭按钮，Escape 可关闭；不改导航）。打开时只调用既有只读端点 `schedules {}`（入口不门控），解析沿用像素页既有读视图（`tasks` 优先于 `schedules` / `items` 或数组），按应答降级：`available:false` 显示「需在 DSH 插件页开启 Automation tasks」，`bot/not-found` 显示「此远端不支持」，其它失败显示加载失败提示且不崩溃、关闭可用。日程 `prompt` 不读取、不显示、不记录、不打印；日历不调用任何写端点。
- **月视图与日视图**：以本地 IANA 时区（测试可注入时刻与时区）显示月历，默认月与选中日为本地今天，周一起始，可前后切月（切月后选中目标月 1 日）；标出（过滤后）有启用或暂停日程的日子，有日程的日子另有可见的非颜色标记与含日期和日程数的可读名称；可按村民或建筑过滤（全部 + 团队 bots 与 rooms），过滤同时作用于月标记与日列表。日视图按时间顺序列出所选日期的日程：本地时刻、标题、所属村民或建筑（botId 优先于 roomId，带 roomId 的 Bot 任务注明群聊，未匹配归属显示未归属）、启用或暂停状态、重复规则文案与下次运行文案。「有日程」以任务 `scheduledAt`（下次运行）在本地时区的日期为准，不自行展开重复规则（经 Chief 拍板选 A）；结束 / 无效排期不列入。重复规则与下次运行文案沿用仓库既有 Schedules 时间规则与中英文案（自 Android core `Schedules.kt` 移植为渲染层纯函数 `town-calendar.ts`，注入 now 与时区，不新写规则）。
- **点日程跳设置**：点日程按钮关闭日历并打开既有系统设置面板的「集成与用量 → 定时日程」分区，定位并聚焦对应 `schedule-row-<id>` 行（目标行带 `data-target="true"`、高亮，schedules 加载后滚动到可视区并获得焦点一次；目标行缺失时设置面板照常打开；其它打开设置的入口不携带残留目标）。新建、暂停、删除仍只在既有定时任务面板完成。
- **只读、双语与无障碍**：只读宿主下日历仍可查看与点日程跳转，写控件由设置面板既有只读逻辑禁用，全程无写调用。新增文案全部进 I18n（月份、星期、日期、状态、降级、筛选、可读名称），English 无未本地化中文（日程标题与村民名是数据不翻译）；日期与日程均有可读名称与可见焦点样式，状态不只靠颜色表达。
- Android 像素办公室暂无日历，缺口已在里程碑 `android-pixel-parity` 的 `android-pixel-avatar` details ③ 登记（与公告栏一起），本变更不改 Android、场景规格、场景输出、既有 golden 与 roadmap。

### 5.3 房间内部

- 布局（修订 17，变更 `electron-office-fullscreen-scene`）：像素场景铺满主区域，没有固定侧栏；聊天是浮在场景右侧的**可收起**对话框（宽度随窗口收窄且不超过 46vw，1024 宽不横向溢出，不占文档流、不挤压场景尺寸）。镜头取景为右侧浮动列让出「列宽 + 间距」：对话框展开时建筑包围盒在对话框左侧的可用区域居中，房间内全部热区与说话气泡都不被对话框遮挡且可点击命中；收起后镜头回到整块主区域默认取景（过渡一次，减少动态效果或 quiet 直接切；审批浮层仍有待处理卡停在列顶时列继续让位）。
- 聊天对话框：标题栏显示头像与名称——群聊显示建筑招牌与成员数，Bot 私聊显示 Bot 名与像素小人头部帧；头像取 `avatar.image`（只接受 `data:image/`）或经 `avatar.imageRef` 调白名单 `avatar` 端点取图，失败、非法或加载失败都回退，头像只进对话框不改场景数据。对话框是带可读名称的区域（`role=region`），页签栏「聊天 / 成员」在对话框体内切换：成员页签显示成员列表与成员管理入口，聊天面板始终挂载、只隐藏不卸载（草稿与流式状态保留）；白板 / 待办 / 目标入口打开场景上方的居中浮层，打开时场景在周围仍可见。
- 收起与展开（需求 `pixel-office-chat-dialog-toggle`）：对话框标题的收起按钮、顶栏对话气泡按钮与快捷键 **Ctrl/Cmd+Shift+D** 都切换（房间级生效）；收起后只剩贴边把手，收起状态按 targetId（建筑或 Bot 私聊）记在本机 localStorage、默认展开；点小人热区、搜索结果、需要你条目、提醒横幅或成员名主动打开聊天时强制展开并清除该目标的收起记录，从列表、建筑热区或面包屑进入仍按记忆恢复。收起后焦点落到把手，展开后落到消息区。
- 审批浮层：存在待处理审批 / 提问卡时（沿用既有全团队待处理模型，不按当前聊天目标过滤）始终显示，停在右侧浮动列顶（对话框上方、同列同宽），不随对话框收起而隐藏；没有待处理时不渲染空壳。
- 场景内可点对象：
  - **白板** → 任务看板（`rooms[].tasks`：目标、状态、进度、受阻原因、最近一条备注；可加备注、可取消）
  - **便签墙** → 群待办（勾选、增删、清已完成）
  - **目标条** → 群目标与阶段（`goal.title` / `stages` / `current`）
  - **成员名牌 / 小人** → 成员列表与各自状态
- 场景内只读信息面板（需求 `pixel-office-inworld-info`，变更 `electron-office-inworld-info`，修订 18）：只在建筑内部取景下（小镇全景与 Bot 私聊不显示）把房间内的白板、便签墙、目标条与显示器扩展为只读信息小面板，显示的数据与点击打开的对应完整面板一致（复用完整面板的解码与排序）；只读展示，编辑仍经点击打开的完整面板与既有写端点。
  - **白板** → 开放任务卡：`rooms[].tasks` 中 active / review / blocked 任务的目标与状态，按 startedAt 升序最多 3 条，超出以「还有 N 项任务」标明溢出数量；历史任务不上白板。
  - **便签墙** → 群待办：待办正文与勾选状态，未完成在前再按 createdAt 升序最多 4 条，超出标明溢出数量。
  - **目标条** → 群目标标题、已完成阶段数 / 总阶段数、当前阶段标题与阶段状态：passed / done 计已完成，active 为当前阶段，其余待开始；`goal.current` 优先匹配阶段 id、其次阶段标题、再取首个 active。
  - **显示器** → 坐在该工位的 Bot 正在使用的工具名：取 `work.rooms[roomId]` 条目的 tool，缺失回退 `work.bots[botId].tool`，工具为空不显示。
  - 落定与几何：白板 / 便签墙 / 目标条面板只在对应家具瓦片已摆放时显示，各占该家具所在列、自房间内部顶行起高 32 源像素（仅占内部顶两行，不覆盖第三行起的工位桌、显示器与其它家具）；显示器面板 16×12 源像素，位于该显示器正下方一格行内。不改场景规格、布局与 golden；家具被省略时不显示对应面板，其余面板照常。
  - 图形与文字分层：面板图形（面板底与 1 源像素边框、任务状态形状、待办勾选框、阶段进度条分段、工具标记）作为色块层画进像素场景位图缓冲，在瓦片层与家具层之上、小人层之下，色值只取图集调色板的既有槽位（面板底 `wall.light` / `floor.light`、边框 `outline.ink`、状态色 `status.working` / `status.waiting` / `status.error` / `status.done`、未完成分段 `wall.dark`），不新增瓦片、图集、调色板、令牌或资产；文字经 DOM 叠层 `.pixel-inworld` 显示，套既有 HUD 皮肤与入库像素字体，按镜头坐标与面板世界位置定位、随镜头平移缩放与小人位移更新（每帧只改位置与宽度，数据按内容签名重建）。位图面板底取固定的场景色板、不随主题变，DOM 文字行自带 HUD 卡片底色并从位图里的形状右侧起排（对比度由 HUD 皮肤保证），单行省略。
  - 状态不只靠颜色：任务状态 active 为实心方块、review 为空心方框、blocked 为叉形，并带状态文字标签（复用房间对象面板的任务状态文案）；待办已完成为实心方块、未完成为空心方框，并带完成 / 未完成文字；阶段进度条按阶段分段，已完成分段为粗条、未完成分段为居中细线，并带已完成 / 总数与阶段状态文字。
  - 与小人和气泡的关系：DOM 信息文字层排在气泡与名字标签叠层（`floor-overlays`）之前、位于其下；面板矩形与任一当前可见小人（含访客）的身体框（精灵不透明身体框，16 源像素宽）或状态图标框相交时，该面板只保留位图图形、不显示文字。
  - 只读与降级：叠层 `pointer-events: none`，面板内没有按钮、输入框、链接或可聚焦元素，不进 Tab 顺序，不拦截热区 / 拖拽 / 滚轮，既有白板 / 便签墙 / 目标条 / 小人热区照常可点；字段缺失、空集合或畸形时不显示对应面板且不报错（空集合不画空态面板），不影响其它面板，点击对象仍可打开既有完整面板的空态。镜头 CSS 倍数（缩放倍数 ÷ 设备像素比）小于 3 时面板宽度不足，每面板只显示摘要单行（任务「N 项任务」、待办「x / y 项未完成」、目标「已完成 / 总数」、显示器始终只有工具名一行），以省略号截断，可读名称与数据属性保留。
  - 无障碍、I18n 与隐私：面板 `role=group`、条目 `role=note`，带经 I18n 的双语可读名称（面板名、任务目标与状态、待办与完成状态、溢出数量、群目标、进度与当前阶段、工具说明）；English 模式无未本地化中文；任务目标、待办正文、群目标标题、阶段标题与工具名是数据不翻译。文本只在内存流转，不写日志、诊断上报、本地存储或网络。减少动态效果或团队 motion 为 quiet 时信息照常显示且为静态画面。
- 房间内小人显示说话气泡（`work.bots[].said` / `botTails.preview`），文本只在内存流转。
  - 名字标签与说话气泡的实现口径（变更 `electron-office-speech-bubbles`）：只在真实房间内部以 DOM 叠层显示名字标签与说话气泡，小镇全景与 Bot 私聊视图不显示气泡与名字标签（全景只保留状态图标，任务进度仍只在房间内）。房间内每个小人（cell 落在房间内部，不含 Agent）显示名字标签，名字取名册、缺失用双语通用名称、不显示原始 id；speaking 为真的小人头部上方显示说话气泡（默认在状态图标上方且不遮状态图标，顶部空间不足时贴在头部一侧且留在房间视口内），文本优先级为当前房间发言轮次条目 said → `work.bots[].said` → `botTails.preview` → 空白气泡底板。气泡与名字标签按镜头坐标与精灵世界位置定位、随镜头平移缩放与小人位移更新；气泡套既有 HUD 像素皮肤（`--px-frame` / `--px-*`）与入库像素字体正文档，不新增色值资产。DOM 元素 `role=note`、带经 I18n 的双语可读名称（`speechBubbleAria` 与 `botEntry`），读屏读出发言者与内容；气泡文本是数据不是界面文案，English 无未本地化中文。叠层 `pointer-events: none`，不拦截热区 / 拖拽 / 滚轮，不增 tabIndex；文本只在内存流转，不写日志、不落盘、不写 localStorage、不发往网络。系统减少动态效果或团队 motion 为 quiet 时停止气泡跳动、小人按静态帧呈现而场景 tick 照常推进。
- 私聊与房间共用同一套像素聊天组件。

### 5.4 小人状态机

| 状态 | 触发 | 表现 |
|---|---|---|
| 空闲 | 无 work 条目 | 待机（呼吸 / 眨眼）；按场景规格 `states-idle-stroll` 偶尔踱步（见下方「空闲踱步」） |
| 行走 | 目标房间变化 | 4 方向行走帧（`moving` 为真时），沿寻路路径；空闲踱步是例外，踱步时 `moving` 为假 |
| 工作中 | `work.bots[botId]` 存在或 `delegations` active | 敲键盘；房间内带气泡 |
| 群内发言 | `work.rooms[roomId][].speaking` | 气泡 + 轻微跳动（quiet / 减少动态效果时静止） |
| 等你处理 | `inbox` / `userQuestions` / `approvals` / `secretRequests` / `learning` / `browserHolds` / `views` | 举手 + 问号图标 |
| 暂停 | `work.paused[]` / `rooms[].idlePaused` | 暂停牌 |
| 异常 | `bots[].blocked` / `failures` / `sessionMissing` | 头顶「!」，掉线置灰 |
| 完成 | 任务 `status=done` | 短暂打勾后回空闲 |

**空闲踱步（修订 19，变更 electron-office-idle-stroll；场景规格 `states-idle-stroll`）**：

- 规则：每 40 tick 为一段，段序号是 tick 除以 40 的整数商；把 botId 与段序号拼成 `botId:段序号`，按 UTF-8 做 FNV-1a 32 位哈希，哈希为偶数才在本段起步；方向取「上、右、下、左」中由哈希位段决定的一项，步数 1–3 步同样取自哈希位段；只在段内余数小于步数的那几个 tick 每拍尝试直行一格，走完留在原地等下一段。全程不读墙钟、不用随机数，同一 botId 与 tick 恒得同一结果。
- 允许格：建筑内是所在房间内部家具之间的空地板格——排除该房间全部工位、访客位所在的顶行与已摆放家具格（家具格按规格的家具参数推出，与渲染层的摆放规则由一致性单测锁定，寻路可走性不变）；广场是距自己工位曼哈顿距离不超过 2 的开放区格，排除全部开放工位（Bot 与 Agent）与广场家具；不进门格与道路，不占工位与访客位。
- 资格与结算：只有「空闲、目标未变，且上一拍在目标工位」或「上一拍在允许格、没在走（moving 为假）也没在等（waitTicks 为 0）」的小人才踱步。逐 tick 结算固定三遍：静止者、新出现的小人与 Agent 先占格并记录全部小人的上一拍位置，再踱步者（不进入别人上一拍的站位；下一格被占则本拍不动、不增等待计数、不触发错位），最后寻路者。空闲小人走回家或进群途中不会被踱步截停，由既有寻路走到并最终停在工位；同一 tick 的数据重建原样沿用上一拍的格、朝向、moving 与 waitTicks，不转寻路也不被拉回工位。
- 表现：踱步时 `moving` 为假——正常模式下每 150 毫秒跳一格、不播走路帧，姿态用状态对应的姿态、朝向取踱步方向；减少动态效果或 quiet 下同样直接显示当前格（后续若要踱步播走路动画另开 L1）。走完留原地；任一非空闲状态成立时下一 tick 由既有寻路走回工位或访客位。踱步不改 `currentRoomId`、`homeRoomId`、`targetCell` 与 `memberRoomIds`；Agent 不踱步。

系统开启「减少动态效果」时：行走动画、气泡跳动、镜头推近与打勾动效全部停掉，状态以静态帧呈现。

### 5.4.1 村民互动与朝向

修订 22，变更 `electron-office-actor-interaction`；场景规格 `interaction` 分区四条规则，朝向与位置变化进入 Scene 与 encodeScene 输出。

- **朝向优先级**（`interaction-facing-priority`）：每 tick 按固定顺序取第一个成立且有有效方向的结果——① 本 tick 的格与上一场景不同（寻路前进一格、冲突错位或空闲踱步一格）时取该位移结算给出的朝向：寻路一步取上一格指向本格，冲突错位取上一格指向错位格、不相邻时取原下一格指向错位格、仍无定义沿用上一拍，踱步取踱步方向（与原 `states-moving` 结算逐项相同）；② 同建筑有人发言时按说话规则转向；③ 本 tick 出现新委派时转向目标建筑的门；④ 沿用上一场景的 facing。上一场景不存在或没有该小人的记录时取 `states-moving` 的 defaultFacing，且不应用说话与新委派朝向；Agent 小人的朝向不变。
- **同建筑发言**（`interaction-speaking-turn`）：同建筑指 `currentRoomId` 非 null 且小人的格在该房间内部或门格。非说话的小人面向同建筑中 botId 码点字典序最小的说话者；说话者面向同建筑其他小人中人数最多的方向——每个其他小人给出一个方向（dx、dy 均非 0 时取绝对值较大的轴，两轴绝对值相等取水平轴 x 优先），人数并列按 `up,right,down,left` 取先出现的方向。目标与自身同格、没有其他小人或方向无定义时落到下一优先级。
- **新委派转向**（`interaction-delegation-turn`）：SceneBot 新增派生字段 `delegationStartedAt`（整数或 null，字段集合由 13 项增至 14 项），取该 Bot 的有效活动委派（status 不在 `done,failed,stopped` 内且目标房间存在）中 startedAt 最大、并列取 roomId 码点最小者的 startedAt，startedAt 缺失按 0，没有则为 null。本 tick 的值严格大于上一场景该小人的值（上一场景缺失或 null 按 0）即为出现新委派，本 tick 未位移、也未按说话规则转向的小人把朝向转向该委派目标房间门格的方向（主导轴 x 优先）；已站在门格或方向无定义时落到下一优先级。注意位移优先：委派目标在别处时小人同一 tick 就起步走动，看到的是位移方向；只有委派目标就是当前所在房间（或目标不可达）时才看得到转向门格。
- **等你处理的举手格**（`interaction-waiting-raise`）：状态为 waiting 的小人把目标格改为所在建筑门口内侧的举手格。候选格是该房间内部除最上一行（访客位所在行）、房间全部成员工位与已摆放家具格以外的格——家具格复用 `states-idle-stroll` 的家具参数推出（`roomFurnitureCells`，与踱步排除的是同一套，南侧建筑不会把第 3 个候选落到工位桌上）；按到门格的曼哈顿距离升序、再 y 升序、再 x 升序排列，同一房间的等待小人按 botId 码点字典序升序依次取第 1、2、3……个候选格，互不重叠。候选不足或没有所在房间（广场上的小人）时沿用原目标格。小人沿既有寻路走到举手格、状态保持 waiting（姿态用 raise），等你处理不再成立后目标格回到原工位或访客位并走回去；状态判定、优先级、数据来源与等待判定不变。
- **渲染层**：建筑内部画面里，化身与举手的小人在同一房间且不同格时，只把这个 waiting 小人的表现朝向覆盖为朝向化身的方向（同一主导轴 x 优先规则）；同格、无方向、不同房间、没有化身与小镇全景都不覆盖，格子、Scene 与 golden 快照不变。完成态（status 为 done）在正常动效下按 doneSeen 与 tick 算完成年龄，打勾图标按年龄循环上下跳动 2 源像素，并在其四周画出四粒 2×2 像素粒子（只用既有调色板槽位 `status.done`，距图标 3 加年龄乘 2 源像素向外散开）；系统开启减少动态效果或团队 motion 为 quiet 时只画静态勾图标，不跳动也不冒粒子。全程确定性，不读墙钟与随机数。
- 举手帧由只有朝下 2 帧扩为 4 方向各 2 帧（见 §7.1）；选帧先取 `dir` 恰为该朝向的帧、没有再退回布局朝向，朝左、朝右举手各取本向帧，朝左行走也不再混入翻转的右帧。姿态只是辅助，等你处理仍以状态图标的形状加颜色与可读名称表达；不新增界面文案、DOM 元素、可聚焦元素、资产、色值或令牌。全部既有冻结场景快照由参考实现重冻（只新增 `delegationStartedAt` 字段），并新增规则夹具 `rule-actor-interaction`。Android 像素办公室暂无互动朝向、举手走位与完成粒子，缺口登记在里程碑 `android-pixel-parity` 的 `android-pixel-avatar` details ②，本变更不改 Android。

### 5.5 寻路与串门

- 网格 A*（四邻接、确定性的平局打破），可走图由小镇布局决定（建筑内部、门、主路 / 街道 / 支路、广场开放区）；门是建筑↔街道的连通点。
- **跨街区串门（修订 13，变更 pixel-town-scene-spec）**：Bot 被委派到别的群、工作目标房间变化或群成员变化时，在同一张小镇地图上沿主路、街区街道与支路逐 tick 逐格走到目标建筑（或广场格）的工位并停下，不做跨层瞬移、不直接跳到入口格；它的 `floorId` 在开始走动的这一拍就切到目标街区，格子坐标沿共享地图连续。目标不可达或目标格不可走时停在原格等待并在下一 tick 重试。
- 串门触发与语义：
  - **委派**（`live.work.delegations`）：走到被委派的房间；多个 active 委派取 `startedAt` 最新的那个。
  - **工作目标房间变化**（`work.bots[].roomId`）：走到新房间。
  - **被加入群**：走到该房间并占一个工位。
  - **被移出群**：走回「家」。
  - 到达后切到该房间的工作姿态；回到「家」时走回原工位。
- **逐 tick 结算顺序（修订 19）**：先由静止者（含新出现的小人直接落目标格）与 Agent 占格并记录全部小人的上一拍位置，再由空闲踱步者按 §5.4 的规则决定走或留（不进入其他小人上一拍的站位），最后寻路者（委派、目标变化、在途者）走既有 A* 与冲突等待 / 错位。
- 不提供手动拖拽；不需要用户干预。
- 同一格冲突：小人按 `botId` 字典序优先占位，后者沿路径错开一格等待；占用表全镇一张，不同街区的小人在同一格互斥；同一建筑内工位按成员顺序固定分配，避免重叠。
- **确定性（各端 golden 一致的前提）**：场景是 `state`、`live`、上一场景与 `tick` 的纯函数，走动、等待与错位按固定节拍推进，不依赖墙钟时间；A* 的启发式、邻居展开顺序与开放集的平局打破顺序、房间装箱的处理顺序都写成唯一规则；字典序定义为按 Unicode 码点（等价于 UTF-8 字节序）逐字符比较，不使用区域敏感或规范等价比较。规格里不留「实现自定」，否则各端会产出同样合法但不同的结果。

### 5.6 玩家化身

本小节随变更 `electron-office-player-avatar` 新增（规格 `pixel-office-player-avatar`）。玩家化身是用户在像素办公室里的小人，只存在渲染层：不进 `Scene` 与 `encodeScene`、不进占用表与寻路结算、不阻塞 Bot / Agent 与环境生物，既有 golden 冻结快照零差异。

- **外观派生（固定专属造型）**：帧清单 `derivation.avatar` 登记 `seedFrom: local.avatarSeed`、`outfit: main`、`prop: null`——发型 / 肤色 / 体型由本机种子的稳定哈希派生（`fnv1a32`，按 `dimensions` 的位段取模，与 §7.3 小人同一套规则），服装固定为主 Bot 的 `main` 变体、不带道具；`seedFrom` 只支持 `local.avatarSeed`、`outfit` 须是登记变体、`prop` 须为 null 或登记道具，否则图集解析报错。种子只存本机 `localStorage`（`dsh.pixel.avatarSeed`，合法为非空且不超过 64 字符的字符串，缺失 / 非法回退 `pixel-avatar`），不进团队 prefs、不上传、不写日志。
- **状态与移动**：运行态（当前格、朝向、是否在走、所在建筑、路径队列、步起点时间）放在渲染层 `avatar.ts` 的纯函数之上。画布短按把点击反投影到格调后按既有 A*（场景规格 pathfinding 分区、邻序与路径规则同小人）寻路，目标不可走则不动；移动中再点，从队列最后一步的目标重新求路并保留正在走的一步。方向键 / WASD 单步（移动中忽略）。正常模式每步 150 毫秒，按 `requestAnimationFrame` 的进度在上一格与目标格之间插值，走动取 walk 帧、待机取 idle 帧，与小人同一画家序与叠层规则，不画状态图标。
- **事件优先级**：场景热区（建筑 / 小人 / 四类对象）与侧栏按钮优先，点它们不移动化身；拖拽平移越过阈值后的 `click` 在捕获阶段被拦下，化身不动；只有落在画布上的短按才触发酵身穿行，滚轮缩放与平移照常。
- **镜头柔跟**：化身走动时保持当前缩放倍数，每步按进度从本步起点的帧向「化身格中心居中（水平方向在扣除对话框让位的可用区内）」的目标帧线性插值后钳在当前视图目标内；内容不大于视口时居中结果与当前帧一致（全景未放大时整镇画面不动）；相机过渡中不抢镜头。
- **门格进出建筑**：完成一步后所在建筑由室外变为某栋建筑且格为该建筑门格时，进入建筑内部（与点建筑热区同一导航）；由建筑内变为室外时回到小镇全景；两者都清空剩余路径。
- **输入门控**：点击、方向键 / WASD、Enter 确认与镜头跟随只在化身画在当前取景里时生效——小镇全景（含 Bot 私聊仍画全景的情形）要求化身在室外（不在任何建筑包围盒内），建筑内部要求化身就在当前房间包围盒内；其他情况一律忽略（不移动化身、不切换导航、不移动镜头、不确认交互）。键盘另有门控：无 Ctrl / Meta / Alt、没有面板或对象页签打开、焦点不在输入框 / 按钮 / 链接 / 可编辑区 / 对话框与面板内；生效时 `preventDefault`。
- **相邻格交互（通用登记机制）**：渲染层维护「当前取景可见的村民」登记表（全景取室外 Bot 与 Agent，建筑内部取当前房间内的小人，动作与热区相同：`open-bot`），可叠加未来的交互物。化身相邻（曼哈顿距离恰为 1）时按 y 升序、x 升序、id 码点序取最小的一项，在其头顶显示非聚焦的提示条「对话」（DOM 文本层，`aria-hidden`，不接收指针、不进 Tab 顺序，随镜头定位），Enter 执行该项登记的动作；不新增热区、不新增列表。
- **本机持久化（按主机隔离）**：主进程按 harness 主机键读写 `userData/pixel-avatar.json`（`{cell, roomId}`），经两条 IPC（`pixel:avatar-get` 0 参、`pixel:avatar-save` 恰 1 参严格形状）且都沿用既有发送方校验，非法一律拒绝，不触发任何 DS-Bot 调用；文件 0600 临时文件 + rename 原子写，缺失 / 读错 / 损坏 / 主机键不符 / 值非法一律回退 null。渲染层只在到达路径终点停下、进出建筑导致所在建筑变化、减少动态效果直达后保存，失败静默。
- **就绪与布局变化回退**：首次收到团队数据（`team` 不为 null）后的布局才视为就绪——就绪前只用当前布局的广场中心默认位置，不读取恢复、不保存、不做布局回退；就绪后只读一次保存记录并按当前布局校验恢复（格越界 / 不可走 / 所在建筑不符回退广场中心与小镇全景）；之后布局变化只用当前已持有的化身重新校验，非法则回广场中心与小镇全景并保存，不重读保存记录。
- **减少动态效果 / quiet**：不播格间位移与走路帧，点击直接置为路径终点格（朝向取最后一段，进出建筑照常处理），键盘直接单步；换格 / 直达后直接请求重绘一帧（不依赖只看小人与环境生物的静态画面签名）。
- **a11y / i18n**：提示条与既有「对话」文案经 I18n（`avatarTalk`，zh「对话」/ en「Talk」），热区、键盘可达性与可读名称沿用 §5.3 / §6 的既有口径，不扩大豁免。Android 缺口登记于里程碑 `android-pixel-parity` 的 `android-pixel-avatar` details ①，本变更不改 Android。

### 5.7 农场作物模型

本小节随变更 `pixel-town-crop-model` 新增（规格 `pixel-office-farm-crops`）。农场把群任务看板上的任务卡变成一株株作物、群目标变成一棵果树、私聊任务种在农舍旁的菜园；本小节只定义「团队数据 → 作物与果树」的映射，由渲染层纯逻辑 `src/renderer/pixel/farm-crops.ts` 的 `buildFarmCrops({ rooms, bots, now })` 提供，输出 `{ plots, garden }`：`plots` 每群一垄（`{ roomId, crops, tree }`）、`garden` 是全团队的私聊作物。模块不依赖 DOM / node / Electron，不进 `src/main/scene` 与 `encodeScene`，不改场景规格与 golden；时间只取注入的 `now` 与输入里的 `startedAt` / `createdAt` / `updatedAt`，不读 `Date.now`、`Math.random`、网络，不写日志。

- **有效时间（回退顺序）**：时间字段只有有限数字才算数（NaN、Infinity、ISO 字符串与缺失都视作缺失）。有效开始时间依次取有限的 `startedAt`、有限的 `createdAt`、`now`；有效更新时间依次取有限的 `updatedAt`、有效开始时间。排队未开工、缺 `startedAt` 的任务因此是幼苗，排序也不会排到最前；`now` 非有限按 0。
- **群任务（`rooms[].tasks`）**：按 `rooms` 输入顺序每群一垄，非对象或缺非空 `id` 的房间项跳过。`tasks` 是 id → 任务的映射：条目非对象跳过，id 取非空 `obj.id` 否则取映射键（空键跳过）；`status` 缺失或不在五态按 `active`（与既有 `decodeRoomTasks` 一致）。`active` 按「`now` − 有效开始时间」分三档：不足 1 小时 `seedling`、1 小时到不足 6 小时 `sprout`、6 小时及以上 `large`；`review` 是 `heading` 且标记 `question`（等你验收）；`blocked` 是 `yellowing` 且标记 `water`（受阻缺水）；`done` 是 `mature`、无标记；`cancelled` 是 `withered`，自有效更新时间起保留 24 小时，`now` 不早于「有效更新时间 + 24 小时」即消失（相等即消失）。
- **私聊菜园（`bots[].tasks[]`）**：按 `bots` 输入顺序收集，只取 `roomId` 缺失、不是字符串或为空串的条目（带非空 `roomId` 的属于群，种在群里那一垄）；缺 id 的条目跳过。状态映射：`running` / `waiting_work` / `waiting_approval` → `active`（同三档时长）、`completed` / `done` → `done`、`failed` / `stopped` / `interrupted` / `cancelled` → `cancelled`（同样 24 小时后消失），其余状态跳过。
- **作物输出**：每株 `{ id, species, status, form, marker, labelKey, updatedAt }`。`status` 是归一化五态；`form` 为 `seedling` / `sprout` / `large` / `heading` / `mature` / `yellowing` / `withered`；`marker` 为 `question` / `water` / null；`updatedAt` 是有效更新时间（供之后的收获按完成时间入箱）。种类 `species = CROP_SPECIES[fnv1a32(id) % 6]`，固定表 `[wheat, carrot, tomato, corn, pumpkin, radish]`，哈希复用 `src/main/scene/appearance.ts` 既有的 FNV-1a，不另写。
- **果树（`rooms[].goal`）**：goal 不是对象或既没有非空 `title` 也没有非空 `objective` 时没有果树（`tree: null`）。`stages` 只保留有非空标题的项（`status` 缺省 `pending`；`passed` / `done` → done，`active` → active，其余 pending）。`complete` 是独立布尔：`goal.status` 为 `complete`，或全部阶段 done。当前阶段的解析顺序沿用既有 `goalProgressOf`：匹配 `stage.id`、匹配 `stage.title`、首个 `active`；`complete` → 满树结果；否则没有阶段时比例 0，解析到第 i 个阶段时比例 `(i + 1) / total`，都解析不到时比例 `doneCount / total`。四档：比例不足 0.25 `sapling`、不足 0.5 `leafy`、不足 0.75 `blossom`、其余 `fruiting`；`goal.status` 为 stopped / paused / drafting 等仍按同一规则计算。果树输出 `{ complete, form, labelKey }`；只有进行中的单阶段目标会显示满树结果但 `complete` 为 false，由后续显示层自行区分。
- **排序与顺序**：垄内作物与菜园都按有效开始时间升序、时间相同再按 id 的 UTF-16 码元序（与 `decodeRoomTasks` 一致）；模型不去重 id。`plots` 按输入 `rooms` 的顺序只为确定性，农场里的显示顺序按建筑顺序由 `pixel-town-farm-map` 负责。
- **缺字段与畸形**：缺失或畸形的输入一律按空降级、不抛错——没有有效 `rooms` 时 `plots` 为空、没有有效 `bots` 时 `garden` 为空、没有有效 goal 时没有果树、无效条目跳过；同样的输入与 `now` 必然得到同样的输出。
- **隐私与可读名称键**：任务的 goal、title、progress、result、备注等正文不进入输出、日志与诊断；模块只输出可读名称键 `labelKey`——作物的 `farmCropSeedling` / `farmCropSprout` / `farmCropLarge` / `farmCropHeading` / `farmCropMature` / `farmCropYellowing` / `farmCropWithered` 与果树的 `farmTreeSapling` / `farmTreeLeafy` / `farmTreeBlossom` / `farmTreeFruiting`，共 11 个。这 11 个键的中英文案由 `pixel-town-farm-map` 补进 I18n，`farm-crops.ts` 不出现中文字面量。
- **跨端对齐夹具**：`testdata/pixel-office/farm/cases.json`（schema `pixel-office-farm-cases/v1`，`cases: [{ id, now, rooms, bots }]`，必备用例 `room-statuses-and-durations`、`species-and-ordering`、`private-garden`、`goal-trees`、`missing-and-malformed`）与 `expected.json`（schema `pixel-office-farm-expected/v1`，`results: [{ id, plots, garden }]`，与用例一一对应且顺序一致）冻结了注入 `now` 的输入与期望，全部 JSON 键序按码点升序，期望只含白名单字段、不含输入正文。`scripts/pixel-scene.mts` 的 `checkFarmFixtures` 只做结构、枚举、双向对应、必备用例、覆盖与白名单校验，不重算映射（校验脚本不成为又一份实现）；映射是否正确由 `src/renderer/pixel/farm-crops.test.ts` 逐例断言参考实现等于期望，Android core 后续在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth` 实现同规则并断言同一份期望。
- **入口可达性登记**：本变更没有生产入口导入 `farm-crops.ts`，它登记在 `scripts/pixel-reachability.mts` 的 `PENDING_WIRING` 名单里，由 `pixel-town-farm-map` 接线时删除（已可达仍留在名单会被扫描报红）。渲染层后续在农场页面可见时随动画时钟每分钟最多重算一次调用它。
- **边界**：不做农场地图、瓦片、热区、任务面板与收获（后续 `pixel-town-farm-map`、`pixel-town-harvest`），不新增端点与写入口，不改场景规格 / `encodeScene` / golden、其余 `testdata/pixel-office` 夹具与 Android；Android 像素办公室的作物模型缺口登记在 `android-pixel-farm-growth`。

### 5.8 农场地图

本小节随变更 `pixel-town-farm-map` 新增（规格 `pixel-office-farm-map`）。农场是渲染侧的另一张独立地图：把 §5.7 的作物模型画成农舍、出货箱、私聊菜园与每群一垄的农田，不进 scene-spec、`Scene` / `encodeScene` 与 golden，不改小镇布局、可走性与寻路，不改 Android 与 `DesignTokens.kt`。

- **入口**：小镇全景东侧主路行最东格画单片瓦片 `town-farm-sign`（`draw-town.ts` 在日历牌之后画，参与昼夜预混合，视口外跳过；没有走廊行或该格越界时不画），同格是一个 `farm-sign` 热区（动作 `open-farm`，与公告栏、日历牌同一裁剪与空间顺序）。小镇全景的 DOM 列表始终另有「进入农场」按钮 `open-farm`；点热区、键盘激活或按钮都进入农场。
- **独立视图与隔离**：`PixelShell` 增独立 `farmView` 状态，不改两级导航的 `Level` 语义（导航仍是小镇全景）。进入后主区域只渲染农场——同一个常驻画布改画农场（画布 `farm-canvas`），不渲染小镇画布与小镇热区，侧栏换成农场列表。小镇化身不在取景里：不画、不处理方向键 / WASD / Enter（不移动、不调用 `saveAvatarState`、不激活公告栏 / 日历等相邻交互物）、不显示小镇化身提示条，回到小镇后小镇化身的格子与朝向不变；农场启用独立的农场化身（pixel-town-harvest，见 §5.8.1）。Escape 在农场里依次关闭只读私聊任务卡、出货箱面板、房间对象面板，否则留在农场、不离开。
- **面包屑与镜头**：面包屑为「小镇 › 农场」（`crumb-overview` 小镇可点回全景，`crumb-farm` 是当前页）。镜头复用 `camera.ts` 的 `fitScale` / `fitFrame` / `clampFrame` / `panBy` / `zoomBy`：整数倍 1 到 16，内容超出视口可拖拽 / 滚轮平移，沿用舞台的 pointer / wheel 处理；进入与离开农场各播一次既有镜头过渡，系统开启减少动态效果或团队偏好 motion 为 quiet 时直接切镜头。昼夜与四季复用 `daylightRef`。
- **布局几何与垄序（`src/renderer/pixel/farm-map.ts`，纯逻辑）**：`buildFarmLayout` 确定性生成农场自有网格（一格 16 源像素，与小镇坐标互不相干）——农舍在 (0, 0)、出货箱在 (2, 0)、私聊菜园固定在第 1 行（土垄至少 4 格，从最左格起连续排列），群垄从第 3 行起每群一垄、每垄占两行（垄行之后含最后一条垄之后各留一行可通行草地走道，空田位于全部垄与走道之后；pixel-town-harvest）：垄头木牌 `farm-sign` 一格、作物连续一格一株、有果树时在垄末；没有任何作物与果树时在全部垄与走道之后画一条 6 格的空田土垄。垄长随作物数增长并撑宽地图（宽度取 `max(8, 最长垄 + 1)`），高度按垄数与走道增长；取景矩形含 1 格边距。垄序由 `orderedFarmPlots(layout, farm, order)` 按建筑顺序排列：`order` 取自 `farmBuildingOrder`——街区顺序用 `townBlockOrder`（未归组房间所在的开放工位区在前，再按 `state.sections` 顺序），街区内按 `roomId` 码点升序（`codepointCompare`），与 `town.ts` 的 `buildingIndexMap` 同一口径；不能直接用 `layout.rooms` 的全局 `roomId` 序（`layoutTown` 把它全局排序，房间跨街区时与建筑顺序不同）。空任务的群仍保留一垄（只有木牌）；建筑顺序里没有、布局里却有的房间按防御规则排在已知建筑之后。
- **画法（`src/renderer/pixel/draw-farm.ts`，纯逻辑）**：按 `buildFarmLayout` 的结果用图集瓦片画位图，画家序为地面 → 土垄 → 固定景物 → 作物与果树 → 标记。地面用 `town-grass` / 杂草变体，给了季节换季节草（与小镇复用同一处地面映射）；土垄 `farm-soil`；固定景物 `farm-house` / `farm-bin` / `farm-sign`；作物按形态取 `farm-crop-{species}-{form}`（6 种 × 5 形态）或通用 `farm-crop-yellowing` / `farm-crop-withered`，果树按 `tree.form` 取 `farm-tree-sapling` / `leafy` / `blossom` / `fruiting`。地面、土垄、景物、作物与果树参与昼夜预混合（`scenePalette`）。标记（架构师 2026-12-19 裁定）：在缓冲里用内联 8×8 点阵直写，不是 DOM 叠加，不新增图标资产、瓦片或色槽——`review` 头顶画问号（与 `PixelIcon` 的 `question` 同一点阵），颜色取既有 `status.waiting`；`blocked` 头顶画水滴（顶尖底圆），颜色取既有 `status.error`；标记画在作物瓦片正上方一行、水平居中，用原调色板、不参与预混合（与小镇的状态图标同例），形状与颜色双重区分。
- **作物模型重算**：页面可见时随动画时钟最多每分钟重算一次 `buildFarmCrops` 并重绘（同一注入时钟节流；分钟内团队数据变化排到满一分钟时算一次，隐藏期间不算、恢复可见后补算）。
- **农场 DOM**：`farm-crop-list` 按建筑顺序每群一垄（垄标题显示群名与果树形态文案，无树省略），每株作物一个按钮 `farm-crop-item`（带 `data-task-id` / `data-room-id` / `data-form` / `data-status` / `data-species`，可见与可读文字含群名、形态（11 个 labelKey 经 I18n）、状态与任务目标数据——目标从 `rooms[].tasks` 按 id 取 `goal`，缺失回退任务 id）；`farm-garden` 列私聊菜园作物（行内显示标题数据与状态）；空农场显示 `farm-empty`（「Bot 接到任务后这里会长出作物」）。每条垄的垄头木牌上叠随镜头对齐、与画布同坐标投影的群名标签 `farm-plot-sign`（盖在木牌那一格上居中，像小镇的建筑招牌盖在建筑上——垄与垄之间没有间隔，放在木牌上方会盖住上一条垄的木牌；缺名用双语通用占位，不显示原始 id）；每株作物另有一个随镜头对齐的可聚焦热区（与列表同 `data-task-id`，按空间顺序投影）。农场不显示计数、完成率 / 百分比、数量或产出等数值指标（画布与农场自身 DOM 都不出现；任务目标等数据文本按原样显示）。农场界面文案中英双语，English 无未本地化中文（群名与任务目标是数据，不译）；按钮与热区有可见焦点。
- **群任务面板**：点群垄上的作物（热区或列表按钮）打开既有的 `RoomObjectsPanel`——对应 roomId、`board` 页签、只读展示（只读宿主的写控件禁用，备注 / 取消走既有端点），并经可选的 `focusTaskId` 把该任务行 `scrollIntoView` 并聚焦；进行中与历史两类任务行都带 `data-task-id` 与 `tabIndex={-1}`，找不到该行时退回原有行为，不传 `focusTaskId` 时面板行为不变。
- **只读私聊任务卡**：点私聊菜园的作物热区或 `farm-garden` 行打开小浮层 `farm-private-task-card`，只显示任务标题、归一化状态（active / done / cancelled 经 I18n）、开始时间（原始有限的 `startedAt`，否则 `createdAt`）与更新时间（原始有限的 `updatedAt`）——缺失显示占位、不回退 `now`，按本地时区格式化——与所属 Bot 的可读名（按所在 `bots[]` 条目反查，同 task id 出现在多个 Bot 时取输入顺序第一个）。带「打开私聊」（`farm-private-card-open-chat`，走既有 `openChatTarget` 并关闭浮层与农场）与关闭按钮；不显示 summary / error / result 与正文，不写日志，不调用任何写端点；缺字段给双语占位（未命名任务 / 时间未知 / 某个 Bot），不显示原始 id、不伪造 `now`。打开时焦点进卡内可聚焦控件，Escape 关闭后焦点回到触发的作物。
- **可达性**：`farm-crops.ts`、`farm-map.ts` 与 `draw-farm.ts` 都由 `PixelShell` 引用，`scripts/pixel-reachability.mts` 的 `PENDING_WIRING` 名单随之清空（已可达仍留在名单会被扫描报红）。
- **边界**：收获与入箱由 `pixel-town-harvest` 实现（§5.8.1），不新增 DS-Bot 端点与写入口，不改场景规格 / `encodeScene` / golden、瓦片色槽、`DesignTokens.kt` 与 Android；Android 像素办公室尚无农场视图，缺口登记在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth`。
#### 5.8.1 收获与出货箱（pixel-town-harvest）

本小节随变更 `pixel-town-harvest` 新增（规格 `pixel-office-farm-map` 的 MODIFIED 条款与 `pixel-office-sound-engine` 的 harvest 映射；delta-tech 同步 `electron-layout-security` 的 23 接口封闭清单与 `state-persistence` 的 `pixel-harvest-host-isolated`）。

- **走道行距**：每条群垄占两行——垄行之后（含最后一条垄之后）各留一行可通行草地走道，空田在全部垄与走道之后；宽度只随最长垄、高度随垄数与走道增长（`FARM_PLOT_STRIDE = 2`）。走道让任一作物上方都有可站立的相邻格，农场化身才能走到成熟作物旁收获。
- **农场化身**：独立于小镇化身的运行态，每次进入农场从固定走道格 (1, 2) 朝下出现，复用小镇化身的母版帧与 Appearance、以原调色板画在作物之上（不被昼夜压暗）；方向键 / WASD 在可通行格逐格移动一格（不可通行 / 越界不动，不点击寻路），不持久化、不读写 `pixel-avatar.json`、不动小镇化身。可通行格 = 地界内除农舍、出货箱、所有木牌、土垄（含作物与果树）、菜园土垄与空田之外的格子（`src/renderer/pixel/farm-harvest.ts` 的 `farmWalkable` / `farmStep`，纯逻辑、注入 now）。相邻可收获成熟作物时头顶显示非聚焦 DOM 提示「收获」（Harvest，不进 Tab），Enter 收获；相邻出货箱显示「看出货箱」（Open bin），Enter 打开出货箱面板；多个候选按 y 升序、x 升序、id 码点序。面板、私聊卡、出货箱面板开着或焦点落在控件里时不响应。
- **可收获与隐藏（`farmHarvestView`）**：done 作物未被本机标记且 `now < updatedAt + 3 天` 可收获；本机已标记、或 `now ≥ updatedAt + 3 天`（自动入箱）则从画布 / DOM / 热区隐藏，土垄格与几何保留、不重排；非 done 作物没有收获入口。清除本机标记后，未自动入箱的成熟作物恢复可收获，已自动入箱的不恢复。
- **本机已收获标记（主进程 `src/main/pixel-harvest.ts`）**：`userData/pixel-harvest.json`，形态 `{ "<hostKey>": { "<taskId>": <updatedAt> } }`，按 harness 主机键（协议//主机[:端口]）隔离，只存 task id 与数字 updatedAt（无任务标题 / 目标 / 正文 / 结果 / 备注 / 凭据）；缺失、无法读取、JSON 损坏、主机键或单条值非法按空回退且不影响其他主机、不阻断启动；读改写保留其他主机、0600 临时文件 + rename 原子写；读取与标记时淘汰 `now − updatedAt ≥ 30 天` 的记录。两条本地 IPC `pixel:harvest-get`（无参，返回当前主机保留的 id 数组，码点升序）与 `pixel:harvest-mark`（单参数恰含 `{id, updatedAt}`：id 非空且 ≤ 512 字符、updatedAt 非负有限整数，非法以固定哨兵拒绝）经 preload 的 `getHarvested` / `markHarvested` 访问，封闭清单 21 → 23，不触发任何 DS-Bot 请求、不上传、不写日志或诊断。页面进入农场时读一次，收获时乐观写入（失败仅本次会话生效）。
- **收获入口**：画布上可收获作物热区右下角叠原生可聚焦子热区 `farm-harvest-hit`（源像素约 8×8，id `harvest/<anchor.id>`，动作 `farm-harvest`），作物格其余区域仍是打开任务面板 / 私聊卡的热区；DOM 列表每株可收获作物旁一个独立原生按钮 `farm-harvest-btn`（可读名称含群名 / 菜园名与作物种类），`farm-crop-item` / `farm-garden-item` 标 `data-harvestable="true"` 并显示「可收获」（Harvestable），不只靠颜色。点击或 Enter 都只调用本机 `markHarvested({id, updatedAt})` 并立即隐藏，不调用任何 DS-Bot 写端点或离线队列；只读宿主同样可用。
- **收获动画与提示**：正常动态效果下显示 DOM `farm-harvest-effect`（作物格，约 450ms）与 `farm-bin-cue`（出货箱格的新增物提示），aria-hidden、不接收指针事件、主题变量，播完移除；减少动态效果或 quiet 直接消失、不渲染动画覆盖层。收获成功播放 `harvest` 音效（§9），遵循静音 / 音量 / 隐藏。
- **出货箱面板**：出货箱格有热区 `farm-bin-hit` 与 DOM 按钮 `farm-bin-button`，化身相邻 Enter 也可打开 `farm-bin-panel`（role dialog，带可读名称，焦点进入面板、Escape 关闭后回到触发控件 / 画布）。分「今天」「昨天」（相对注入 now 的本地日历日）按固定种类顺序 wheat / carrot / tomato / corn / pumpkin / radish 列出 count > 0 的 done 作物计数（`farm-bin-today` / `farm-bin-yesterday`，每行 `data-species` / `data-count`），空日显示空态；**不显示金额 / 货币或其它数值**。计数只由任务数据（done 作物的 species 与有效 updatedAt 的本地日）推导、不依赖本机收获标记（清除标记不变）；这是农场「不显示计数 / 百分比 / 数量」条款的唯一例外，面板外农场画布与 DOM 仍无数值指标。
- **文案与无障碍**：6 种作物名与收获 / 出货箱 / 提示 / 今日 / 昨日 / 空态 / 计数行中英双语经 ShellStrings，English 无未本地化中文（群名、任务目标、任务标题等数据不译）；收获与出货箱按钮 / 面板可仅用键盘到达与操作并有可见焦点；不新增全局快捷键、不扩大场景键盘遍历豁免。
- **不变项**：无新瓦片 / 色槽 / 令牌 / 原型 PNG（§7.4 仍定稿共 97 片），不改 `farm-crops.ts`、`RoomObjectsPanel`、scene-spec / `encodeScene` / golden、testdata 夹具与 Android；Android 缺口仍在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth`。

### 5.9 本机成长账本

本小节随变更 `pixel-town-ledger` 新增（规格 `pixel-office-town-growth` 的 ADD 条款；delta-tech 同步 `pixel-endpoints` 的 `pixel-usage-readonly-source`）。

- **纯逻辑与来源**：账本是渲染层纯逻辑 `src/renderer/pixel/town-ledger.ts`（`computeTownLedger`，注入时区与任务 updatedAt，无 UI / 文案 / 日志 / 诊断）。来源两路：① `rooms[].tasks` 里 status 为 done 的任务按 id 去重，`updatedAt` 按注入时区折算成本地日；② usage 经既有只读 `pixel:call`（端点 `usage`，请求只带 `{timeZone}`）取每 Bot 的往来日——先按 `dsbot-api/usage-endpoints` 校验 owners / models / kinds / rows 与每行的 hour / owner / model / kind 下标（任一非法即跳过该行；models 缺失或非数组按空处理、全部行跳过），再只计 owner.kind=bot 且 id 非空、kinds 为 chat/group、calls 为正整数的小时，按 hour 前 10 位日期计日并去重；usage 失败、bot/not-found 或畸形传 null 降级为只按完成任务计（交互日 0）。
- **本机缓存与合并**：按主机缓存已见的完成条目，合并时同 id 以缓存记住的为准，所以远端清理（任务被删或改状态）后仍计入，总数只增不减；删除缓存后重算只会少不会多。输出 `totalCompleted` / `byBot{completed, interactionDays}` / `byDay` 与公式版本 1；缓存版本不符或损坏整体重算（不做局部修复）。
- **主机隔离**：localStorage 键 `dsh.pixel.townLedger.<hostId>`，hostId 是主进程对 hostKey（协议//主机[:端口]）取的 SHA-256 小写十六进制（`src/main/host-id.ts` 纯逻辑；`ConnectionSnapshot.hostId` 可选字段随既有 `getSnapshot` / `onSnapshot` 携带），不含 URL / 主机 / 端口明文；默认端口、路径与大小写经 hostKey 规范化后同一主机稳定、不同主机不同。preload 仍恰 23 接口、无新 IPC。
- **缓存内容**：只存 id / botId / roomId / 本地日、版本与计数，不存任务正文（goal / summary / result / title / notes）、cookie 或令牌；键序码点升序，序列化结果未变不重写；存储不可用静默。
- **接线时机**：`PixelShell` 无界面 effect——在线且快照带 hostId 时读一次 usage（每次 hostId 变化或恢复在线重读；团队变化只重算不重读；旧应答按 hostId 与取消标记丢弃），不调用写端点、不写离线 sqlite、不改既有渲染与交互；无界面无文案。
- **夹具**：跨端对齐夹具 `testdata/pixel-office/ledger/cases.json` 与 `expected.json`（键序码点升序）由 `scripts/pixel-scene.mts` 的 `checkLedgerFixtures` 做结构校验、参考实现逐例对比。
- **不变项**：不改场景规格 / `encodeScene` / golden / Android；Android 缺口登记在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth`。


### 5.10 小镇发展与社区告示

本小节随变更 `pixel-town-development` 新增（规格 `pixel-office-town-growth` 的 MODIFIED 条款，承接本机成长账本 §5.9）。

- **项目表**：`assets/pixel/town-projects.json`（schema `pixel-office-town-projects/v1`，每项 id / nameKey / placement / threshold / tiles），经软链 `src/renderer/public/pixel/town-projects.json` 同源加载；`main.tsx` 的 `loadShellAssets` 与图集、规格、令牌并行读取第四件，缺失 / 畸形 / 请求失败时降级为空项目表（页面照常、面板显示空态），不阻断其余资产。基准六项与门槛：fountain 10（广场喷泉，plaza-bottom-center）、slabs 30（主路石板，main-road-row）、lamps 60（点亮路灯，lamp-cells）、flowerbeds 100（广场花坛，plaza-bottom-corners）、signs 150（金色招牌，building-sign-rows）、arch 250（镇口拱门，main-road-entry）。已解锁 = 账本累计数 ≥ 门槛（累计数按 `sanitizeTotalCompleted` 非有限或负数按 0、向下取整）。
- **纯逻辑与位置规则**：`src/renderer/pixel/town-development.ts`（`parseTownProjects` / `unlockedProjects` / `nextProject` / `projectProgress` / `resolveProjectTiles` / `projectBoardCell` / `projectBoardInteractables` / 已庆祝键读写）只读布局，不改布局、Scene、scene-spec、golden。六条位置规则：① plaza-bottom-center——广场开放区底行居中格（`area.x + floor((width − 1) / 2)`）；② main-road-row——主路行（第一条 corridorRow）里格子种类为走廊的全部格；③ lamp-cells——`townLampCells` 的每个灯位，白天与夜晚都画 `town-lamp-lit`，傍晚 / 夜晚光晕照常叠在灯格与四周；④ plaza-bottom-corners——广场底行左右两角；⑤ building-sign-rows——每栋建筑门列正上方一行（`room.y + room.height − 3`）叠画在屋顶之上；⑥ main-road-entry——主路行最西两格，左半 `town-arch-left`、右半 `town-arch-right`。**冲突省略**：广场格若已被公告栏、日历牌、长椅、开放工位或先解锁的喷泉占住则整条省略（不挪位、不覆盖）；建筑内部不画任何项目瓦片。
- **叠画顺序**：`resolveProjectTiles` 按项目表顺序返回全部记录，`draw-town` 顺序叠画——同格后者盖住前者、透明处露出前者（主路拱门站在石板路上：拱门透明像素露出石板；石板盖住道路；金招牌透明处露出屋顶；花坛与喷泉画在广场地面之上）。项目地面瓦片进入 1a 地面项目层，和地面一起按 daylight 预混合；路灯换片在 1b 季节装饰之前、建筑招牌在建筑层之后、告示牌在农场路牌之后。
- **社区告示牌**：静态瓦片 `town-project-board` 画在广场开放区顶行最左一格（`projectBoardCell`：openArea 宽 ≥ 1 且该格未被公告栏 / 日历牌占住，否则不画也不生成热区）。小镇全景生成原生按钮热区 kind / id `project-board`（可读名称经 I18n「社区告示」/「Community board」），随镜头换算、裁剪与放大，空间顺序按顶边再 x 升序；化身走到相邻格时出现既有机制的一次性提示（prompt `avatarProjects`），两者动作都是 `open-projects`；建筑内部不生成，Bot 私聊仍画全景时照常生成。
- **浮层**：`TownProjectsPanel`（`projects-panel`，role=dialog，沿用像素面板通用机制：打开时焦点进入、Escape 关闭并把焦点还给触发元素，面板自己不管焦点）：累计数总数（`projects-total`）、已完成列表（`projects-completed-item`：名称 · 门槛 n）或空态（`projects-empty`）、下一个项目（`projects-next`）的进度条（`projects-progress`：role=progressbar，aria-valuemin 0 / aria-valuemax 门槛 / aria-valuenow 累计数，可见文字 `projects-progress-text`「累计 / 门槛」）、全部完成时的 `projects-all-done`，关闭按钮 `projects-close`；只显示累计数与进度，不显示任何计数以外的金额。只读宿主照常打开且全程零写端点调用；中英双语文案，English 模式可见文本与可读名称无 CJK。
- **首解锁烟花**：某次渲染里「已解锁集合」比上次多出项目时，在 floor-overlays 之前渲染 `town-fireworks`（aria-hidden、`data-project-ids` 为新解锁 id、12 块粒子、无可聚焦元素），约 1200ms 后移除；同一次只播一次，团队推送未跨门槛不重复。已庆祝 id 按主机存 localStorage 键 `dsh.pixel.townCelebrated.<hostId>`（`{version: 1, projects: [...]}`，只存 id，不存正文），重启不重播；清除该键后同一累计数只重播一次且解锁状态与账本缓存不变，再次重启不再播；系统减少动态效果或团队偏好 quiet 不渲染烟花但仍写已庆祝集合（之后不补播）；两个 hostId 互不影响；存储抛错静默（会话内用内存集合防重复）。
- **静态态重绘**：`staticSignature` 加入 `projects:<unlockedKey>`（已解锁 id 以 `|` 连接），静态态（减少动态效果 / quiet）下只有跨门槛改变已解锁集合才请求一帧重绘，并把完整项目表与账本累计数传给 `draw-town`；账本重算仍只按任务签名触发（§5.9）。
- **不变项**：不改布局 / Scene / golden / Android；Android 缺口留在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth`。

### 5.11 村民好感度

本小节随变更 `pixel-town-friendship` 新增（规格 `pixel-office-town-growth` 的 MODIFIED 条款，承接本机成长账本 §5.9 与小镇发展 §5.10）。

- **唯一参数**：每完成一个任务 2 点，每个往来日 1 点，每 10 点 1 颗心，封顶 10 颗心；不衰减、不扣减，没有其它加分项。心数 = min(10, floor((一起完成的任务 × 2 + 往来天数) / 10))；计数非数值、非有限或负数按 0、向下取整。
- **只读账本，不另存**：心数只从本机成长账本的 `byBot`（§5.9）推算（`src/renderer/pixel/town-friendship.ts`），不写第二份状态、不随时间衰减；Bot 被委派到别的建筑、离线或从团队移除都不影响已计入的点数。Agent 不参与。
- **村民名片**：成员名牌点开的成员面板里，每位成员是一张名片（`member-card`）——心形图标与可见文字「n/10」合为一个 role=img 的心数（可读名称「好感度：n/10 颗心」/「Affection: n/10 hearts」），其下两行「一起完成的任务：n」与「来往天数：n」，再一行说明「数值来自本机推算」/「Figures are derived on this device」。原来的「名字 · 状态」按钮与它的行为、文字都不变；心数、两行与说明都不是可聚焦元素（不新增 Tab 停靠点）。账本里没有这位成员的记录时按 0 心与 0 计数显示。
- **私聊标题区心数**：Bot 私聊的对话框标题区在标题之后显示这位村民的心数（`chat-hearts`，同一个共享组件）；群聊标题不显示单个村民的心数。标题文字、头像、收起按钮与页签不变。
- **工位旁五档装饰**：达到某档心数解锁该档并累计（高档位时低档位一并保留）——2 心绿植 `friend-plant`、4 心相框 `friend-frame`、6 心台灯 `friend-lamp`、8 心奖杯 `friend-trophy`、10 心地毯 `friend-rug`。相对家工位格的偏移依次是 (0,+2)（下方两格）、(+1,+2)（右下两格）、(0,+3)（下方三格）、(+1,+3)（右下三格）、(0,0)（工位本格）；只保留整格落在房间 `interior` / 开放区 `openArea` 内的项，出界的档位省略、不挪位。
- **只按固定家工位绑定**：房间按布局的固定工位（`RoomBox.seats` 的 botId）、开放区按 `model.openMembers` 的索引对应的 `openAreaSeat`；Bot 被委派到其他建筑时装饰仍留在家工位旁，不跟随。
- **绘制层与漆序**：`draw-floor` 在 2a' 好感装饰层画房间内的装饰（家具之上、信息面板与小人之下——坐在工位上的小人盖住地毯）；`draw-town` 在社区告示牌之后、环境生物之前画开放区的装饰，与地面一起按 daylight 预混合。两层都经可选的 `friendship` 入参（botId → 心数）取数，缺省、空表或 0 心时不画任何装饰，既有画面逐字节不变。
- **主机归属与实时更新**：`PixelShell` 只在账本快照的主机与当前主机一致时取用账本派生心数（切换主机或离线不沿用旧主机的数值），成员名片、标题心数与工位旁装饰随账本重算实时更新。
- **静态态重绘**：`staticSignature` 加入 `friendship:<friendshipKey>`（botId 码点序的 `botId:心数` 以 `|` 连接），静态态（减少动态效果 / quiet）下心数跨档也请求一帧重绘，并把按 Bot 的心数表传给 `draw-town` / `draw-floor`。
- **不变项**：不新增 IPC / preload 接口 / 端点 / 写调用，不改账本的计算与缓存；不改布局 / Scene / golden / Android；Android 缺口留在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth`。文案中英双语，English 模式可见文本与可读名称无 CJK。

### 5.12 信箱与小镇日报

本小节随变更 `pixel-town-daily-news` 新增（规格 `pixel-office-town-growth` 的 MODIFIED 条款，承接本机成长账本 §5.9、小镇发展 §5.10 与村民好感度 §5.11）。

- **日界与日期窗口**：日键 `YYYY-MM-DD` 按本机 IANA 时区（像素页既有用量请求所带的 `timeZone`）的 0 点划分，与账本 §5.9 同一口径；「今天」取注入时钟在该时区的日期，「最近 7 天」= 今天与前 6 天、新到旧（`DAILY_NEWS_DAYS = 7`）。跨日后选中的回看日期已滚出窗口时回到今天。
- **今天四栏**（浮层 `DailyNewsPanel`，纯逻辑 `src/renderer/pixel/town-daily-news.ts`）：
  - 昨日收成：昨天完成的任务按 `botId` 分组（Bot 名取团队快照），未归属（`botId` 为空）的组排最后；每组显示完成数量，并从当前任务表取目标逐条列出，每条截到前 40 字、超出以「…」结尾；任务表里已没有的记录（远端已清理、账本缓存仍计入）与缺失 `goal` 的任务只计数量、不列目标。
  - 等你处理：与公告栏同一 `buildNeedsYou`——总数与最早一项的等待时长；时间戳取条目自身的 `at`（审批 `at`、提问 `askedAt`），没有时回落到所属分组的 `askedAt`；时长由最早一项的时刻到 now 折算为天 / 小时 / 分钟、不足 1 分钟显示「不到 1 分钟」，时刻在未来时钳到不小于 0，没有任何时间戳时不显示时长。
    时间戳来源（与 `buildNeedsYou` 同一口径）：提问取条目自身的 `askedAt`、其次 `at`，都没有时回落到所属提问分组的 `askedAt`、其次 `at`（提问分组 `at` 回落）；密钥请求与连接器请求取条目的 `askedAt`；learning、browserHolds、views 没有时间戳，不参与最早等待时长的计算。
  - 今日日程：与日历同源，打开浮层只调用一次既有只读 `schedules {}`；按 `scheduledAt` 的本地日期落在今天的任务计数，并显示距 now 最近的一条（本地 `HH:MM` + 标题，标题空白显示「未命名日程」）。加载中与 `available:false`、`bot/not-found`、其它失败、没有 `call` 时整栏隐藏，不另调、不重试、不报错。
  - 小镇新闻：昨日新解锁的小镇项目 = 账本 `byDay` 累计数在 D-2 与 D-1 的已解锁集合之差（按 §5.10 项目表顺序）；昨日新解锁的心 = 按 `ledgerTasks` 逐日 `completed` 与 `usage` 逐日往来日重算 §5.11 的心数，取 D-2 与 D-1 的前后差，只列升了心的村民与升到的心数。`usage` 不可用时隐藏心，项目表为空或没有账本时隐藏项目，两者皆无时隐藏整栏；都没有新解锁时显示空态。
- **回看**：点最近 7 天里的其它日期时，该期以所选日期为「今天」重算，只显示「昨日收成」与「小镇新闻」两栏，带注记「回看只显示昨日收成与小镇新闻」；重算只读账本与 `usage`，不另存任何一期的正文。
- **广场信箱**：信箱画在镇中心广场开放区顶行倒数第二格（`mailboxCell`：x = `openArea.x + openArea.width − 2`、y = `openArea.y`），缺开放区、开放区宽不足 2 格或高不足 1 格、该格已被公告栏 / 日历牌 / 社区告示牌占住时整块省略、不挪位；2 片 16×16 透明底瓦片 `town-mailbox`（普通）与 `town-mailbox-flag`（未读红旗），与地面一起按 daylight 预混合，不画在建筑内部，不改布局与可走性。小镇全景下该格是一个可聚焦热区（kind / id `mailbox`，动作 `open-mailbox`），按空间顺序排在公告栏与日历牌之间；化身走到相邻格时提示「查看小镇日报」/「Open town daily news」，Enter 等效激活，不改导航。
- **已读与未读**：打开日报即写本机已读键 `dsh.pixel.dailyNewsRead.<hostId>`，值 `{version: 1, day: 今日}`（hostId 为账本 §5.9 同一 SHA-256 主机标识，不含 URL 明文；键里只存版本与日期）。已读日期等于今天时不亮旗；跨日、换主机、清除该键或版本不符都回到未读；离线或快照没有主机标识时不亮旗、打开也不写。写入抛错静默；已读初值在挂载时同步读取，已读的用户首帧不闪旗标。
- **静态态重绘**：`staticSignature` 追加 `mailbox:flag|none` 段（第五个可选入参，缺省 `false` 与既有四参调用逐字节相同），静态态（减少动态效果 / quiet）下打开日报使旗标消失时也请求一帧重绘，并把未读状态经 `mailboxUnread` 传给 `draw-town`。
- **隐私**：任务目标与日程标题只在界面里显示，不写 localStorage、日志、诊断与离线 sqlite。
- **不变项**：不新增 IPC / preload 接口 / 端点 / 写调用，不改账本、好感度与项目表的计算；不改布局 / Scene / golden / Android；Android 缺口留在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth`。文案中英双语，English 模式可见文本与可读名称无 CJK（目标、日程标题与村民名是数据）；浮层是 role=dialog，四栏各是带可读名称的 `section`，日期按钮以 `aria-pressed` 标选中、今天带「今天」标注，可聚焦元素只有关闭按钮与 7 个日期按钮；只读宿主照常查看。

## 6. 交互

### 6.1 导航

两级导航（修订 15，变更 pixel-town-map）：小镇全景 → 建筑内部（原「缩略总览 → 楼层视图 → 房间内部」三级收为两级，楼层视图与楼层面包屑取消）；每级有面包屑 / 返回。

- 小镇全景：页面标题「小镇全景」；画布下方是**街区与建筑列表**——每个街区一个带可读名称的列表（`ul`），建筑是按钮，显示**群名与成员数**；有人工作的建筑亮「有人工作」徽标，有 `inbox` / 提问 / 审批 / 卡片时亮**等待处理角标**（徽标与角标都是形状加颜色双重区分，并写进按钮的可读名称）。不显示进度线与小人状态点。没有建筑的分组不单列；单街区 >12 栋建筑时该行转横向滚动，列表区自身纵向滚动，不做分页。列表、画布上的建筑招牌与亮窗 / 「!」读同一份视图模型（`town.ts` 的 `buildTownBlocks` 是唯一数据源）。画布下还有街区跳转下拉：整镇 / 广场 / 各街区，只移镜头、不离开全景。
- 进入建筑内部：点列表里的建筑、画布上的建筑热区（键盘 Tab + Enter 同样可达）或搜索命中，镜头推近到建筑包围盒，并在上方留出状态图标与小人的高度；面包屑为「小镇 › 建筑名」（分隔符对读屏隐藏，两段各有可读名称）。小镇全景与建筑内部都支持拖拽与滚轮平移、整数倍缩放（适配倍数到 16 倍）；镜头过渡只在进入或离开建筑时播一次，数据更新不重播推近；系统开启减少动态效果或团队偏好 motion 为 quiet 时直接切到目标取景、不播过渡；镜头不移动面包屑、状态灯与顶栏。
- 建筑内部：面包屑「小镇」返回小镇全景（镜头拉远回街区跳转所选的取景，未选则整镇）。
- 右侧浮动列让位（修订 17）：聊天对话框展开、或收起后审批浮层仍停在列顶时，镜头取景为整列让出「列宽 + 间距」并在左侧可用区域居中；收起且没有待处理卡时回到整块主区域默认取景。展开 / 收起按导航目标改变处理：播一次过渡（让位宽度与取景沿同一条缓动曲线插值），数据更新不重播。

### 6.2 聊天

- 群聊走 `room-chat`（0.4.3 tip 增量，失败 fail-closed 整页）；私聊走 `chat`；两者都是完整聊天，共用同一套像素聊天组件。
- **聊天对话框（修订 17，变更 `electron-office-fullscreen-scene`）**：聊天放在浮在场景右侧的可收起对话框里（布局与头像见 §5.3）。收起 / 展开三处等价入口：对话框标题的收起按钮、顶栏对话气泡按钮、快捷键 Ctrl/Cmd+Shift+D（macOS 为 ⌘⇧D；房间级生效，输入框聚焦时同样有效，小镇全景不生效）；收起状态按 targetId 记在本机 localStorage、默认展开，主动打开聊天（点小人热区、搜索结果、需要你条目、提醒横幅、成员名）强制展开并清除该目标的收起记录。对话框、把手、页签与头像都有经 I18n 的双语可读名称与快捷键提示，English 无未本地化中文。
- v1 全量对等（以 §3.3 的处置表为准）：历史分页、接收图片与附件、发送图片与附件、@提及（`mentionRefs` / `session-mentions`）、引用其他聊天摘要、忙碌时排队插话、show_view 卡片、Markdown 表格与任务列表与代码块、工具步骤折叠、分段切换与新建分段、运行统计、Bot 间消息、长消息「阅读全文」（`file-text`）、离底时的「回到最新 / N 条新消息」、发送遵循团队偏好 `enterToSend`。
- **沙箱 HTML 卡**不做像素风重绘：Android 沿用既有沙箱 WebView 宿主与隔离要求，Electron 像素版在满足同等隔离要求的隔离宿主中显示（以下为改向前登记的各端既有宿主：Windows 为独立临时用户数据目录的 WebView2，关闭宿主对象与消息桥，拦截全部网络、文件与外部导航，运行时缺失时降级为只读文本）。
- **Side chat 旁路与 btw 卡**：`/side` 指令或入口按钮打开像素风旁路面板，支持新建、附最近消息快照提问（不打断主聊天、不接受附件）、取消、关闭；聊天流中的 btw 卡可查看与删除（见 §6.6）。
- **show_view 卡片**：`state.views[sessionId].view` 是 deep-view 0.1.2 组件树，按数据像素风原生绘制文本、指标、表格、公式、进度、选择、确认、表单、滑块、数字、开关与来源段，以及折线、面积、柱、横柱与环形图表段（按数据绘制坐标与图例，不执行脚本、不访问网络，输入变化时公式值与图表即时重算）；校验不通过、超限或未知段一律降级为只读摘要，不崩溃；作答参数与 `validateViewAnswer` 一致。真实服务目前只有 `stack` / `text` / `choice` / `submit` 的样本，其余段按源码核对实现并在 FINDINGS 登记待实测。
- 图片：聊天内缩略图，点击弹出大图；大图不撑爆像素场景。
- 轮次事件（`done` / `stopped` / `working` / `approval` / `failed` / `missed` / `lookup` / `resumed` / `cut`）渲染为可见系统行；失败原因按 `failureLabel` → `text` → `code` → 未知错误回退；`failed` 事件透传的 `status`（HTTP 码）与 `requestId`（供应商请求 id）用于可读原因。
- 发送走 chat-outbox 语义（见 §3.1 与 §4.4）。
- 不为展开轮次再调 `group-rows`；不调 `group-relay-replies` 与 `changes-check`。

### 6.3 审批卡片

点小人头顶的问号 / 感叹号或角标 → 弹卡片，在像素办公室内直接作答：

- Bot 提问：按 `request.questions` 顺序覆盖全部 `question.id`，支持多选与自定义输入；`mode=blocking` 时可 dismiss；带 `imWithheld` 的卡不显示作答控件。
- 工具审批：允许 / 拒绝；`answerable=false` 的不显示作答按钮。
- 密钥请求：填值 / 允许 / 取消。输入遵循 `android-sensitive-input`：不回显 `SecretField` + `SecureWhileShown`（FLAG_SECURE）+ `SensitiveClipboard`；值只进请求体，不写日志与诊断上报。平台差异：Windows 的密钥卡按 delivery 呈现（vault 用 `PasswordBox`，ref/file 多行原样提交且 file 按原长 ≤16384 校验）；macOS 用安全输入（存储交付单行去空白，ref/file 多行原样提交）；Windows 与 macOS 经典界面没有防截屏机制，像素办公室不新增。
- 连接器请求：取消。
- 学习审批：批准。
- 浏览器交接：交还（done / skip）。
- show_view 卡片：关闭（`dismiss-view`）与富渲染作答（`view-reply`）。
- 电脑操作请求：拒绝 / 本次允许 / 总是允许（`computer-app-answer`）；Bot 正在操作电脑时提供「停止操作电脑」（`computer-stop`）；远端未返回电脑操作数据（`computerLive`）时不显示。
- 模型失败修复卡：可读原因与修复指引（余额不足附公开充值页链接），提供 `new-part`（仅 Unknown endpoint 时降级 `bot-new-part`）、换模型、重试（`resume`）与找回会话（`recover-session`，Agent 会话不触发）。
- 邮件发送确认：显示并可编辑发件账号、收件人、抄送、密送、主题、正文与附件，选择发送规则后以 `mail-send-answer` 作答（send 或 cancel 并带上所选规则）。
- 作答后以 feed 推送的 `state` 为准刷新，不本地乐观改写。
- 审批浮层（修订 17）：存在待处理审批 / 提问卡时（沿用既有全团队待处理模型）始终显示，停在右侧浮动列顶（对话框上方、同列同宽），不随聊天对话框收起而隐藏；没有待处理卡时不渲染空壳。

### 6.4 失败与只读

- 发送：沿用 chat-outbox，从不自动重发；手动重试只发一次并复用同一 `requestId`。
- 其余写操作：失败不自动重试，提示原因并提供手动重试按钮。
- 业务类失败（`bot/stale`、`bot/refused`、`bot/invalid`、`bot/read-only`、`bot/unavailable` 等）显示可读原因；`bot/unavailable` 的「Retry with the same requestId」按 `details.requestId` 同 id 手动重试。
- `state.readOnly` 为真：所有写入口（输入框、勾选、按钮）禁用并提示「此 DSH 为只读」，可看不可改。
- 会话失效（401）：走既有重新认证流程；Host / Origin 被拒（403）：提示不可达。

### 6.5 外壳能力与快捷键

像素办公室替换的是主界面的内容区，经典界面的外壳能力必须保留等价入口（对齐 `windows-sidebar-search-and-needs-you`、`windows-team-sidebar-and-read-state`、`windows-in-app-notice-banner`、`windows-commands-and-shortcuts`、`windows-commands-a11y-and-l10n`）：

- 搜索：Ctrl+K 聚焦，按名称、预览摘要与角色大小写不敏感筛选房间与 Bot。
- 聊天对话框收起 / 展开（修订 17）：Ctrl/Cmd+Shift+D（macOS 为 ⌘⇧D）；对话框标题的收起按钮与顶栏对话气泡按钮是同一动作的等价入口，可读名称与快捷键提示齐全。
- 「需要你」汇总入口（Ctrl+1）：显示当前待处理总数，点按后按类型分节列出全部待处理项并可跳转。
- 未读已读：按 harness 主机隔离持久化，打开聊天后未读点消失并跨重启保持；首次见某主机以当前 `lastAt` 打底。
- 应用内提醒横幅：开关与持久化沿用既有偏好，非当前打开聊天收到白名单提醒时弹出并可跳转。
- 桌面命令与快捷键：既有命令表（Windows 为 Dsh.Core 的 `WindowsCommands`）逐条在像素办公室下给出等价入口，快捷键、工具提示与快捷键一览保持可用；命令到像素办公室入口的映射表在 spec 定稿。
- 各端以自己的经典界面为外壳基线（macOS 为 ⌘K 搜索、⌃⌘↑/↓ 切换聊天等），与 Windows 表述不同的条目在 §3.3 的处置表登记。
- HUD 皮肤（2026-12-16 随变更 electron-office-hud-skin）：HUD、聊天面板、卡片与对话框跟随团队主题、强调色与本机外观，像素场景配色固定；在线时连接状态收成顶栏状态灯，非在线展开说明与操作；顶栏文字按钮改像素图标按钮并保留可读名称与快捷键提示；面板、卡片与对话框套像素九宫格边框与像素滚动条；面包屑缺名显示通用名称（楼层/房间/Bot）而不是原始 id；高对比度下回退系统色，对比度不低于 4.5 比 1，English 无未本地化中文。

### 6.6 Side chat 旁路

对齐 `windows-side-chat-and-btw`：私聊提供「旁路 /side」入口且输入框支持 `/side`，打开像素风 Side chat 面板；支持新建、附最近消息快照提问（标注基于目前进度回答、未运行任何工具，不打断主聊天，不接受附件）、跨聊天切换与最小化时保留进行中状态、取消、关闭；聊天流中的 btw 卡可查看与删除并与服务端同步。Windows 端由独立计划变更 `windows-pixel-side-chat` 承接。

## 7. 像素资源

### 7.1 规格

- 视角：3/4 俯视 RPG 风；光源左上；1px 深色描边；无抗锯齿、无渐变。
- 瓦片：16px。地板、墙、门、走廊、家具（工位桌、显示器、白板、便签墙、目标条、沙发、绿植）。
- 小人：32×48。动作集：4 方向 × 4 帧行走、待机 2 帧、工作 4 帧、举手 4 方向 × 2 帧（修订 22：朝上、朝左、朝右各新增 2 帧，右向用 left 布局加翻转；选帧按 `dir` 精确匹配优先，朝左、朝右举手取本向帧不翻闪）、异常 1 帧、完成 1 帧，共 32 帧。
- 图标：状态图标（工作中 / 等待 / 暂停 / 异常 / 空闲 / 掉线 / 完成）、角标、气泡底板。状态图标须形状 + 颜色双重区分并带可读名称。
- 环境生物母版帧（修订 20）：16×16，猫、狗、鸟、蝴蝶各 2 帧，定义在 `assets/pixel/ambient.json`（`kind=ambient`），帧清单带站立基点（脚底中心，对齐格底边中点）；只用既有调色板槽位（`g` 描边、`h` / `i` / `j` 发色三阶、`z` / `A` 与 `D` / `E` 屋顶色），不用状态色与小人的保留槽位——`scripts/pixel-atlas.mts` 对 `kind=ambient` 的图像校验：引用保留槽位（palette 的 `reserved`）或 `status.*` 槽位即报违例（实现评审后猫的耳内、鼻与鸟的喙、脚由保留槽位 `r` 改为发色亮阶 `j`）。
- 整数倍放大。
- **配色**：`testdata/design/tokens.json` 新增 `pixel` 段作为唯一来源，含场景固定色板（地板 / 墙 / 门 / 走廊 / 家具 / 描边）与小人主色映射（取 `botColors` 的 **light** 套）。上限 32 色。场景不随明暗主题切换；HUD 与面板跟随主题，高对比度下回退系统色。各端 core 暴露强类型常量并以单测逐项锁定与 JSON 一致。

### 7.2 定义与生成

- 仓库内放一份**中立的像素定义**（点阵 + 调色板，文本 / JSON），作为唯一真相源。
- 生成脚本（仓库根 Node，用已有 `sharp`）把定义编译为三种入库产物：**PNG atlas**（仅供预览与评审）、**调色板索引的原始位图**（每像素 1 字节）与**帧清单 JSON**。
- 客户端只读原始位图与清单，不解码 PNG、不各自绘制：`android/core` 在 Android 运行时读原始位图，桌面端像素画面由 Electron 渲染（不经 core 解码），两端画面都由同一份中立定义派生。原因：`android/core` 是纯 JVM，在 Android 运行时没有 PNG 解码器——JVM 单测虽能用 `javax.imageio`，但真机没有 `java.desktop`，会单测通过而真机失败——所以入库产物必须是已解码的原始位图而非 PNG。
- 校验脚本断言：尺寸、帧数、颜色 ⊆ 调色板、alpha 二值、原始位图与 PNG atlas 逐像素一致；校验进回归命令，不过关不入库。回归命令的字面量在 `config.yaml` 的 `review_evidence.project_regression.command`，同步点是它加上 `tech/ci-regression.yaml` 与 `AGENTS.md`、`README.md` 两份命令副本。
- 图集组合方式（预烘焙全部外观组合，或部件母版分层加运行时调色板映射）在计划变更 `pixel-atlas-pipeline` 定稿；两种方式都不需要客户端解码图片。

### 7.3 外观派生

| 维度 | 依据 |
|---|---|
| 服装主色 | `bot.color` → `tokens.pixel` 里的映射（源自 `botColors` 的 light 套，与聊天成员色同源） |
| 发型 / 肤色 / 体型 | `botId` 稳定哈希（同一 Bot 永远同一张脸，跨会话稳定） |
| 服装类型 / 手持道具 | `role` 影响服装（如财务马甲、运维帽子），`capabilities` 影响道具 |
| 主 Bot | `mainBotIds` 专属造型，一眼可辨 |
| 玩家化身（修订 21，变更 `electron-office-player-avatar`） | 发型 / 肤色 / 体型由本机种子（`dsh.pixel.avatarSeed`）按同一套 `fnv1a32` 哈希位段取模派生，服装固定 `main`、无道具（`derivation.avatar{seedFrom: local.avatarSeed, outfit: main, prop: null}`）；不读 `avatar{shape,image}` |

不使用 `avatar{shape,image}`：小人完全由代码绘制，真实头像不参与。

### 7.4 定稿小镇户外瓦片

本小节随变更 `pixel-town-tileset` 新增。定稿口径以 `assets/pixel/tiles.json`、`scripts/pixel-atlas.mts` 的 `TOWN_TILE_IDS` 与 `testdata/design/tokens.json` 的 `pixel.scene` 为准；本变更只入库瓦片、色值与规则，不改渲染层与场景逻辑，实际渲染由后续 `pixel-town-map` 与 `electron-office-daylight` 按本节规则引用。

- **目录（定稿共 50 片 = 11 室内 + 39 小镇）**：`pixel-town-mockup-review` 的 19 片草稿小镇瓦片（草地、土路、广场地砖、树、屋顶、外墙、建筑门、暗窗、亮窗、招牌、提醒标记，及四季草地与树冠 8 片）保持 id 与像素不变、直接提升为定稿；本变更补齐 20 片——`town-grass-weeds-a` / `town-grass-weeds-b`（两种杂草草地）、`town-path-bend` / `town-path-t` / `town-path-cross`（土路弯 / 丁字 / 十字）、`town-slab-straight` / `town-slab-bend` / `town-slab-t` / `town-slab-cross`（石板路直 / 弯 / 丁字 / 十字）、`town-fence`（围栏）、`town-tree-b`（松树）、`town-bush`（灌木）、`town-water` / `town-shore`（水面 / 岸边）、`town-lamp`（路灯）、`town-roof-alt`（蓝灰屋顶），以及松树的四季变体 `town-tree-b-spring` / `town-tree-b-summer` / `town-tree-b-autumn` / `town-tree-b-winter`。
- **风格**：沿 §7.1 与既有 town 瓦片——3/4 俯视、光源左上、1px 深色描边、无抗锯齿无渐变；每片 16×16，只用 `palette.json` 的槽位，不引用随小人外观替换的保留槽位（肤色与主色）。地面类瓦片（杂草草地、水面）四边可无缝平铺；岸边 `town-shore` 是规范朝向为「草地在北、水在南」的过渡瓦片（上 7 行草地、2 行沙岸、下半为水面，可旋转）；立在草地上的物件（围栏、松树、灌木、路灯）沿 `town-tree` 的做法画在草地底色上。
- **屋顶色与确定性取色规则**：`tokens.pixel.scene` 新增 `roofAlt{light,base,dark}` 三阶，作为 `roof`（陶土红）之外的第二屋顶色（蓝灰），场景色板由 22 色增至 25 色（上限 32）。全小镇建筑按街区顺序、街区内按 §5.1 的建筑排布以 `roomId` 码点升序**从 0 连续编号**（先开放工位区里未归组房间所在的街区，再按 `state.sections` 数组顺序沿主路向右的各街区）：偶数号用 `town-roof`（`roof` 色阶），奇数号用 `town-roof-alt`（`roofAlt` 色阶）。编号只取决于布局与 `roomId`，不取决于成员、状态或会话；隔街相对的两栋编号相差 1，必为不同屋顶色；同一侧并排的两栋编号相差 2、奇偶相同，故同色——即每个街区北侧一色、南侧一色，哪一侧用 `town-roof` 取决于此前各街区建筑总数的奇偶（首街区第 0 栋在北侧，故首街区北侧为 `town-roof`、南侧为 `town-roof-alt`）。
- **道路规范朝向**（后续渲染可按需旋转 90° 的整数倍）：
  - 直 = 东西向；弯 = 连接北与东；丁字 = 连接北、东、西；十字 = 四向连通。
  - 土路：`town-path` 为「直」。弯 / 丁字 / 十字三片与它一样**路面占满整格**、四边都是路面，可与直路及彼此无缝拼接，保持 §17 已评审效果图里整格土路的观感；路口以路面上的深色辙痕标示走向——弯为从北边缘到东边缘的两道弧形辙痕，丁字为北→东与北→西两道弧辙，十字为四向各止于路口中央之前的两两直辙。
  - 石板路：带 3 像素草边的窄路（路面 10 像素，灰色石板错缝砌法，受光边在左 / 上、背光边在右 / 下），按同一套规范朝向成组——`town-slab-straight`（直）、`town-slab-bend`（北 + 东）、`town-slab-t`（北 + 东 + 西）、`town-slab-cross`（四向）；接缝按受光 / 背光边对齐，旋转后可直接拼成连续的窄路。
- **四季变体位**：草地（`town-grass-spring` / `summer` / `autumn` / `winter`）与两种树（`town-leaves-*` 的树冠、`town-tree-b-*` 的松树）各有四季瓦片，供后续 `electron-office-daylight` 按季节整片替换地面与树；其余瓦片不分季节。
- **零偏离与校验**：19 片草稿瓦片、8 份已评审样例与 16 张评审通过的效果图（§17）零改动——`node scripts/pixel-prototype.mts` 校验通过，且 `testdata/pixel-office/prototype` 相对变更前零差异。`scripts/pixel-atlas.mts` 以 `EXPECTED_TILE_COUNT = 50` 与 39 片 `TOWN_TILE_IDS` 锁定目录（数量对不代表集合对）；`palette.json` 末尾只追加 `roofAlt` 三槽（字符 `C` / `D` / `E`，既有 38 槽的字符与索引不变），重生成图集后既有槽位与既有图像像素零漂移；`src/main/scene/tokens.ts` 与 `android/core` 的 `DesignTokens.kt` 同步镜像 `roofAlt`，由单测逐项锁定。
- **长椅与环境生物母版（修订 20，变更 `electron-office-ambient-actors`）**：目录末尾追加 `town-bench`（广场长椅，家具三阶槽位 `d` / `e` / `f`，不用状态色），定稿共 51 片 = 11 室内 + 40 小镇——`scripts/pixel-atlas.mts` 的 `EXPECTED_TILE_COUNT` 随之改为 51、`TOWN_TILE_IDS` 为 40 片，既有 50 片的 id 与像素不变；另新增环境生物母版帧定义 `ambient.json`（不入瓦片目录），`frames.json` 多一张 ambient 帧表（四物种各两帧、16×16、站立基点 (8, 15)）。

- **公告栏瓦片（修订 23，变更 `pixel-town-bulletin-board`）**：目录末尾追加 4 片——`town-bulletin-left`、`town-bulletin-right`（空白公告板左右半）与 `town-bulletin-papers-left`、`town-bulletin-papers-right`（贴纸张左右半）：16×16、透明底（0 槽）、只用既有固定色槽（墙浅色 `4` / 基色 `5` / 暗色 `6`、家具木色 `d` / `e`、轮廓 `g`），不引用保留槽位 r–v 与状态槽位 k–q，不新增令牌与调色板槽位；`TOWN_TILE_IDS` 44 片、`EXPECTED_TILE_COUNT` 55，定稿共 55 片 = 11 室内 + 44 小镇。既有 51 片 id 与像素零漂移（图集偏移与校验和随新增图像更新），已评审原型 PNG 零改动；`pixel-atlas.test` 只对 4 片新瓦片断言不出现 r–v 与 k–q（既有 `town-window-lit` / `town-lamp` / `town-alert` 用状态色 m / n 属既有问题，另开 tech 措辞修订，本变更不改既有瓦片）。

- **小镇日历瓦片（修订 24，变更 `pixel-town-calendar`）**：目录末尾追加 1 片 `town-calendar-board`（日历牌：木质牌身加挂页与格点）：16×16、透明底（0 槽）、只用既有固定色槽（墙浅色 `4` / 墙暗色 `6`、家具亮色 `d` / 基色 `e`、轮廓 `g`），不引用保留槽位 r–v 与状态槽位 k–q，不新增令牌与调色板槽位；`TOWN_TILE_IDS` 45 片、`EXPECTED_TILE_COUNT` 56，定稿共 56 片 = 11 室内 + 45 小镇。既有 55 片 id 与像素零漂移（图集偏移与校验和随新增图像更新），已评审原型 PNG 零改动；`pixel-atlas.test` 对公告栏 4 片与日历牌一并断言不出现 r–v 与 k–q（既有 `town-window-lit` / `town-lamp` / `town-alert` 用状态色属既有问题，本变更不改既有瓦片）。

- **农场瓦片（修订 26，变更 `pixel-town-farm-map`）**：目录末尾追加 40 片 `farm-*`——`farm-crop-{species}-{form}` 30 片（六种作物 `wheat` / `carrot` / `tomato` / `corn` / `pumpkin` / `radish` × 五形态 `seedling` / `sprout` / `large` / `heading` / `mature`，如 `farm-crop-wheat-seedling`）、通用 `farm-crop-yellowing` 与 `farm-crop-withered` 2 片、果树四档 `farm-tree-sapling` / `leafy` / `blossom` / `fruiting`、固定景物 `farm-soil` / `farm-sign` / `farm-house` / `farm-bin` 4 片——以及小镇侧的农场路牌 `town-farm-sign` 1 片（归 `TOWN_TILE_IDS`）。全部 16×16；作物、果树、木牌、农舍、出货箱与路牌是透明底（0 槽），只用既有固定色槽（草、屋顶、墙、门、地板、家具各三阶与发色亮阶、描边），不引用保留槽位 r–v 与状态槽位 k–q，不新增令牌与调色板槽位；`FARM_TILE_IDS` 40 片、`TOWN_TILE_IDS` 46 片、`EXPECTED_TILE_COUNT` 97，定稿共 97 片 = 11 室内 + 46 小镇 + 40 农场。既有 56 片 id 与像素零漂移（`tiles.json` 既有内容逐字节不变，图集偏移与校验和随新增图像更新，画布 128×188 → 128×268），已评审原型 PNG 零改动；入库顺序为室内 11 → 小镇 45 → 农场 40 → `town-farm-sign`，与 `REQUIRED_TILE_IDS` 的清单拼接顺序不同，`pixel-atlas.test` 按入库顺序断言。

- **小镇发展瓦片（修订 29，变更 `pixel-town-development`）**：目录末尾追加 7 片——`town-fountain`（广场喷泉）、`town-lamp-lit`（亮灯路灯，灯头改亮色阶）、`town-flowerbed`（广场花坛）、`town-sign-gold`（建筑金招牌）、`town-arch-left` / `town-arch-right`（主路拱门左右半，右半由左半逐行镜像）、`town-project-board`（社区告示牌）：全部 16×16、透明底（0 槽），只用既有固定色槽（草、屋顶、墙、地板、家具各三阶与轮廓），不引用保留槽位 r–v 与状态槽位 k–q，不新增令牌与调色板槽位；`TOWN_TILE_IDS` 53 片、`EXPECTED_TILE_COUNT` 104，定稿共 104 片 = 11 室内 + 53 小镇 + 40 农场。既有 97 片 id 与像素零漂移（`tiles.json` 既有内容逐字节不变，图集偏移与校验和随新增图像更新，画布 128×268 → 128×284），已评审原型 PNG 零改动；入库顺序为室内 11 → 小镇 45 → 农场 40 → town-farm-sign → 7 片新瓦片，与 `REQUIRED_TILE_IDS` 的清单拼接顺序不同，`pixel-atlas.test` 按入库顺序断言。

- **好感装饰瓦片（修订 30，变更 `pixel-town-friendship`）**：目录末尾追加 5 片 `friend-*`——`friend-plant`（绿植）、`friend-frame`（相框）、`friend-lamp`（台灯）、`friend-trophy`（奖杯）、`friend-rug`（地毯）：全部 16×16、透明底（0 槽），只用既有固定色槽（地板 / 墙 / 门色阶中的 `1`–`4` 与 `7`、家具亮色 `d` / 基色 `e` / 暗色 `f`、轮廓 `g`、草地 `w` / `x`），不引用保留槽位 r–v 与状态槽位 k–q，不新增令牌与调色板槽位；`FRIENDSHIP_TILE_IDS` 5 片、`TOWN_TILE_IDS` 53 片、`FARM_TILE_IDS` 40 片、`EXPECTED_TILE_COUNT` 109，定稿共 109 片 = 11 室内 + 53 小镇 + 40 农场 + 5 好感装饰。既有 104 片 id 与像素零漂移（`tiles.json` 既有内容逐字节不变、只在末尾追加，图集偏移与校验和随新增图像更新，画布 128×284 → 128×296），已评审原型 PNG 零改动；入库顺序为室内 11 → 小镇 45 → 农场 40 → town-farm-sign → 7 片小镇发展瓦片 → 5 片好感装饰瓦片，与 `REQUIRED_TILE_IDS` 的清单拼接顺序不同，`pixel-atlas.test` 按入库顺序断言。

- **信箱与日报瓦片（修订 31，变更 `pixel-town-daily-news`）**：目录末尾追加 2 片——`town-mailbox`（广场信箱：门色阶箱体、家具木色立柱）与 `town-mailbox-flag`（未读红旗：箱体逐行相同，多出旗杆与屋顶红的旗）：全部 16×16、透明底（0 槽），只用既有固定色槽（门色阶 `7` / `8` / `9`、家具基色 `e`、轮廓 `g`，旗标另用屋顶色阶 `z` / `A`），不引用保留槽位 r–v 与状态槽位 k–q，不新增令牌与调色板槽位；`MAILBOX_TILE_IDS` 2 片、`TOWN_TILE_IDS` 53 片、`FARM_TILE_IDS` 40 片、`FRIENDSHIP_TILE_IDS` 5 片、`EXPECTED_TILE_COUNT` 111，定稿共 111 片 = 11 室内 + 53 小镇 + 40 农场 + 5 好感装饰 + 2 信箱。既有 109 片 id 与像素零漂移（`tiles.json` 既有内容逐字节不变、只在末尾追加，图集偏移与校验和随新增图像更新，画布 128×296 → 128×298），已评审原型 PNG 零改动；入库顺序为室内 11 → 小镇 45 → 农场 40 → town-farm-sign → 7 片小镇发展瓦片 → 5 片好感装饰瓦片 → 2 片信箱瓦片，与 `REQUIRED_TILE_IDS` 的清单拼接顺序不同，`pixel-atlas.test` 按入库顺序断言。

### 7.5 昼夜与四季

本小节随变更 `electron-office-daylight` 新增。小镇全景按本机时钟呈现昼夜与四季：时段与季节在渲染层折算，色值只取 `testdata/design/tokens.json` 的 `pixel` 段；场景逻辑、布局、寻路与 golden 都不读时钟（`model-scene-purity`）。

- **档位**：时段按本地小时分三档——6–17 点白天、18–20 点傍晚、21–5 点夜晚；季节按本地月份分四季——3–5 月春、6–8 月夏、9–11 月秋、12–2 冬。档位规则是纯函数（`phaseAtHour` / `seasonAtMonth`），单测穷举 24 小时 × 12 个月。
- **色值**：`tokens.pixel.scene` 新增 `daylight{dusk=#4a4e73, night=#141833, lamp=#f2c66d}` 三色（傍晚叠加、夜晚叠加、路灯暖色），场景色板由 25 色增至 28 色（上限 32），由 `scripts/pixel-tokens.mts` 校验并同步 Android 镜像 `DesignTokens.kt` / `DesignTokensTest.kt`。渲染页不打包 testdata，`src/renderer/pixel/daylight.ts` 内嵌同一组常量，由 `src/main/pixel-daylight-tokens.test.ts` 逐项锁定零漂移（与 `hud-theme.ts` 同一套做法）。
- **叠加方式（调色板预混合）**：傍晚 / 夜晚用固定透明度（约 0.28 / 约 0.52）把 `dusk` / `night` 色与**非灯光场景瓦片**（季节地面、广场工位家具、建筑、装饰树）的调色板预混合后绘制，而不是在画面上再盖一层——效果等同于「叠加层在瓦片层之上、小人层之下」，且不改 §5.2 的画家序；场景外底色不参与；白天不混合。亮窗与路灯在叠加之后按原色重绘。
- **保持原色（可辨性）**：有人工作的亮窗 `town-window-lit`（保持窗框，不用 `lamp` 色替代）、路灯的灯柱与灯头、等待处理的「!」、悬停高亮框、所有 Bot / Agent 与头顶状态图标都用原调色板，不被压暗或染色；「!」与高亮框仍画在所有建筑与小人之后。灯光与季节只是氛围，不承载任何状态信息。
- **路灯透明底**：`town-lamp` 是自带草地底色的全不透明瓦片，底色只与夏季草地同色。画路灯时把调色板的 `grass` 三阶对路灯置透明，让已铺好的季节 / 预混合草地透出来，只保留灯柱与灯头（原调色板）；傍晚 / 夜晚在路灯格本格与四周一圈叠 `daylight.lamp` 暖色光晕（只落在小镇范围内、叠在地面之上，随后被建筑与小人盖住）。
- **季节地面与树**：草地按季节取 `town-grass-spring` / `summer` / `autumn` / `winter`（春、夏保留既有杂草哈希：0 → `town-grass-weeds-a`、1 → `town-grass-weeds-b`，其余为当季草地；秋、冬全用当季草地，冬季为静态积雪），装饰树用 `town-tree-b-<season>`；道路与广场不分季节。
- **确定性装饰（只装饰，不改布局 / 可走 / 热区 / 寻路）**：装饰树取「不可走、不在建筑包围盒、非道路 / 广场、非「!」所在格」的草地里 `(x×13+y×29) mod 17 = 0` 的格；路灯沿主路与街道行两侧紧邻的一行、每 6 列取第一块非建筑 / 非道路 / 非广场 / 非「!」所在格的草地。**灯格跳树格**：同一格已种树时路灯顺延到该 6 列段内下一块可用草地，不同格叠画。两者的具体坐标由单测锁定。
- **建筑内部**：`drawFloor` 不传 daylight，室内配色不随昼夜与季节变化。
- **时钟**：档位与季节由 `PixelShell` 用可注入时钟（默认 `Date.now`）在页面可见期间的动画时钟上每拍检查，同一分钟（`floor(now/60000)`）最多重算一次，档位或季节变化才更新并请求一帧；页面隐藏不读钟不重绘，恢复可见后第一拍按当前时间刷新；系统减少动态效果或团队 motion 为 quiet 时切档即时生效、不播过渡 / crossfade。不新增界面文案、热区、按钮或设置。
- **测试确定性**：`e2e/pixel-daylight-clock.ts` 用 `page.addInitScript` 注入按真实流逝前进的假时钟并 reload（不用 `page.clock.install`，以免劫持 150 毫秒动画时钟）；读小镇画布像素的 e2e 统一冻结到本地春季白天 `2026-04-15T12:00:00`，新增 `pixel-daylight.spec.ts` 拨遍三档 × 四季共 12 个时刻并留截图。

## 8. 渲染与性能

- 事件驱动重绘：数据变化或动画需要推进时才重绘；页面可见期间常驻低频动画时钟（150 毫秒一拍）驱动状态帧轮播与格间位移；没有任何可见动画需要推进时不重绘（小镇全景里可见动画只计画在全景里的小人——在建筑里、被屋顶盖住的不计；场景 tick 按全部小人的走动、完成态与空闲推进——只要场景里有空闲的小人，tick 就按节拍持续推进以支持空闲踱步（修订 19），没有空闲小人、也没有走动与未满的完成态时停止；没有可见动画仍不重绘；窗口隐藏或最小化时停摆并作废排队中的拍）；环境生物（修订 20）：全景只要画着一只 `cell` 非 null 的环境生物，就算有可见动画（两帧轮换要推进相位）；场景 tick 在场景里存在狗或蝴蝶时同样按节拍推进；静态态的画面签名包含每条生物的 id 与格，只有生物换格也请求重绘一帧。不可见即不耗电。
- 窗口不可见 / App 在后台时暂停动画与重绘。
- 大地图只绘制可见区域；单街区 >12 栋建筑时列表转横向滚动，不做分页。
- 数据层与动画层解耦：数据变更进队列，动画按状态机消费；live 事件高频时做合并 / 节流。
- 渲染循环在各端的第一个计划变更建立（位图直写 + 关闭插值 + 事件驱动），不放到收尾；收尾只做复核。
- 系统开启「减少动态效果」时停掉行走、气泡跳动与镜头推近动画：系统开启减少动态效果、或团队偏好 motion 为 quiet 时不播放帧轮播与格间位移，状态以首帧静态呈现，走动中的小人直接出现在目标位置，镜头过渡时直接切到目标取景，但场景 tick 照常推进、场景状态照常切换（依据场景规格 states-reduced-motion 的 affectsScene=false；位置表现依据规格 pixel-office-a11y-minimal）。
- 昼夜与四季（修订 16）：档位与时钟在渲染层按动画时钟每分钟最多重算一次（§7.5），不进场景逻辑与 golden；档位或季节变化只请求一帧，静态态（减少动态效果 / quiet）下同样直接切档；预混合在调色板里完成，不增加绘制层数。

## 9. 音效

- 代码合成 8-bit（方波 / 噪声），不存任何音频文件。
- 事件共九类（变更 electron-office-sound-engine 扩为八类；pixel-town-harvest 追加农场收获）：脚步、进入房间、界面点击、界面悬停、消息到达、任务完成、收到提问 / 审批、发送失败、农场收获。事件与提醒 kind 到音效的映射固定如下，未登记的提醒 kind 不发声。

| 触发 | 音效事件 | 触发点 |
|---|---|---|
| 脚步 | `step` | 小镇全景里全镇小人 / Agent 的格子位置变化（不按街区过滤，跨街区出发的首拍也算一步）；建筑内部里当前街区的小人 / Agent；同拍多人合并为一次，两次脚步最小间隔 120 毫秒；走进空位、从空位出现与首次快照不响 |
| 进入房间 | `enter` | 导航切到新的房间级目标（含 Bot 私聊）；重复进入同一目标、返回小镇全景不响 |
| 界面点击 | `click` | 点击任一未禁用的交互控件（按钮、`role="button"`、链接、复选框、单选、滑块、下拉、折叠标题）；落在非交互区域不响 |
| 界面悬停 | `hover` | 指针进入与上次不同的交互控件；同一控件内移动不重播。悬停只认真正的移动：真实移动是 `pointerover` 之后紧跟同坐标的 `pointermove`；指针没动、只是版面在它下方变化时浏览器补发的 `pointerover`（全景首帧后建筑热区出现在指针下、列表重排）不算悬停 |
| 消息到达 | `notice` | 提醒 kind `message` / `group` |
| 任务完成 | `done` | 提醒 kind `done`；审批 / 写操作作答成功 |
| 收到提问 / 审批 | `approval` | 提醒 kind `question` / `view` / `approval` / `secret` / `connector` / `handoff` / `learning` / `mail` / `computer` / `goal` / `paused`；待处理项数比上一份快照多 |
| 发送失败 | `error` | 聊天发送、插话（steer）与重试失败；提醒 kind `blocked` / `alert`；审批 / 写操作失败 |
| 农场收获 | `harvest` | 收获一株可收获的成熟作物（pixel-town-harvest，§5.8.1）：画布 `farm-harvest-hit`、列表 `farm-harvest-btn` 或农场化身相邻 Enter 触发成功时；固定 3 音（659 / 880 / 1175 Hz），与其它事件可区分；非可收获作物与未发生收获的点击不播；静音、音量 0 或窗口隐藏时不发声；收获另有作物消失 / 动画 / 出货箱计数等视觉提示，声音不是唯一线索 |

- 同一页面生命周期只创建一个 `AudioContext` 并复用，每个音符的增益为 0.04 × 音量 / 100；没有 `AudioContext` 或构造失败时静默降级。
- 静音、音量为 0 或窗口隐藏（`document.visibilityState` 为 `hidden`）时不发声、不调用发声宿主。
- 静音与音量（0–100，默认 70）放设置页「偏好」页签的音效区块，沿用本机偏好 `localStorage` 键 `dsh.pixel.sound.muted`（存 `1` / `0`）与 `dsh.pixel.sound.volume` 持久化；静音是全局本机设置、不按主机隔离，不进团队 set-prefs。顶栏静音快捷按钮保留，与设置页双向同步。
- 每个音效同时有视觉提示（提醒横幅、状态图标、按钮状态，或未发送 / 重试与错误横幅），声音不是唯一线索；静音与音量控件可键盘操作、带经 I18n 的双语可读名称，English 模式无未本地化中文。
- 发送失败音由聊天面板的 send / steer / 重试失败触发；输入框立即清空、未发送 / 重试、不自动重发与离线队列行为不变，离线入队成功不播失败音。
- Android 像素办公室暂无对等音效引擎与设置页静音 / 音量持久化能力，缺口由里程碑 `android-pixel-parity` 对齐；本变更不改 `android/`。
- 发送成功、待处理项作答成功与失败另给可区分的触感反馈（Android；macOS / Windows 不做触感）。

## 10. 离线

- Android **复用既有离线读应答缓存**（`OfflineStore`），像素办公室不新增本地存储；Electron 像素版新增主进程离线存储（electron-office-offline，修订 4），约束同下。
- 沿用既有约束：按 harness 源（`scheme://host:port`，不含 token）分别保存；不保存 cookie 与任何写操作的应答；条数与字节数上限并淘汰最旧；换源后不再显示上一源缓存并清除；打开失败 / 损坏时删除旧库重建空库并回退为无缓存，不阻断启动。
- 断线或 harness 不可达时保留上次画面并提示离线，恢复后用最新数据整份替换离线内容。
- 像素场景（房间布局、小人位置）由缓存的 `state` / `live` 快照实时重建，不单独落盘。
- **macOS 前提**（修订 4 后不再适用：macOS 原生不提供像素办公室）：macOS 目前没有离线查看缓存与离线发送队列（`offline-viewing` 与 `offline-outbox` 都把 macOS 列为范围外）。做 macOS 像素办公室之前先确认 macOS 原生端离线功能已交付；未交付则不开始移植。
- 离线查看时发送的消息按 `offline-outbox` 的规格进入本地发送队列、联网后补发；像素办公室复用既有队列存储，具体以该变更归档后的规格为准。

## 11. 语言

中英双语，对齐现有各端 I18n；像素办公室新增文案全部走 I18n，不硬编码。**从 M1 起就接入**，English 模式下所有可见文案为英文、无未本地化中文。

## 12. 工程落点

修订 4 起只有 Electron 与 Android 两端落像素代码；Windows 与 macOS 原生不再落像素代码。

| 端 | 纯逻辑 | UI |
|---|---|---|
| Electron | `src/` 中的 TypeScript 场景逻辑（Vitest）：场景模型、布局、寻路、状态映射、原始位图与帧清单读取；会话、同步与离线存储在主进程 | 像素办公室渲染页：Canvas 2D 位图直写、HUD、聊天与卡片（面板用 Preact 或 Lit 之一，由 electron-office-connect 选定） |
| Android | `android/core`（纯 JVM Kotlin）：同上 | `android/app`（Compose Material3 单 Activity） |

- **小镇全景的渲染层落点（修订 15，变更 pixel-town-map）**：`src/renderer/pixel/town.ts`（街区与建筑列表的视图模型、亮窗 / 「!」集合与三个取景目标，唯一数据源）、`draw-town.ts`（全景位图绘制；`draw-floor.ts` 不改，小人帧与高亮框的直写另有一份）、`PixelShell.tsx`（两级导航状态、常驻画布、街区跳转、招牌叠层）。场景规格、布局与 golden（`src/main/scene`、`testdata/pixel-office`）、图集（`assets/pixel`）、像素 preload 与 `android/` 都不动。
- **共享场景规格**：仓库放一份中立的场景规格（布局规则、寻路规则、状态→表现映射、冲突错位规则），Electron 与 Android 各自实现但语义以该规格为准。
- **golden test**：夹具放 `testdata/pixel-office/`（与 `testdata/dsbot/` 同级，Electron 与 Android 共读）。夹具分两类：形态夹具是真实响应的脱敏副本；规则夹具以真实形态为模板做合成变体，覆盖被移出群、同格冲突、跨层委派、单层超过 12 个房间等规则。M0 只固定少量可手算的期望场景快照（家的判定、简单装箱、一条最短路径）；完整 golden 集在 electron-office-walk 验收时用 Electron 的 TS 实现产出并冻结，TS 实现是场景逻辑的参考实现。此后 Electron 与 Android 的单测断言各自输出与同一份期望快照一致，输出漂移即挂回归。
- 像素定义与图集放仓库中立位置（`assets/pixel/`），两端各自打包进产物；打包接线由各端第一个用到资源的计划变更承接（Electron：随 electron-vite 构建与 electron-builder 打包带入；Android：进入 APK 的 assets，由 app 层读出字节交给 core）。

## 13. 规范与回归

- 后续按 strict-spec-driven 立 spec（只写可观察行为）与 tech 标准（像素资源流水线、场景只读/写端点清单、与既有规范的例外登记），用 `strict-spec-cli` 生成。处置表、未登记端点补登记与双界面交付规则（§3.3）随同一计划变更 `pixel-specs-and-tech` 落档。
- 回归：Electron 场景逻辑的 Vitest（`npm run test:coverage`）与 Android core 测试（`android/gradlew -p android/core test`）进现有完整回归命令，含场景 golden test 与 `tokens.pixel` 逐项锁定测试；Android UI 构建与设备验收不进回归（与现有约定一致）。
- 像素图集与 `tokens.pixel` 校验脚本进回归；回归命令字面量在 `config.yaml`，同步修改 `tech/ci-regression.yaml` 与 `AGENTS.md`、`README.md` 的命令副本（这两处副本现存落后于 `config.yaml`，缺 `tools/diagfix` 与 `tools/diagserve` 两段，同步时以 `config.yaml` 为准补齐）。
- 发布：DSH Office 三平台安装包（electron-office-dist）与 APK 走打包 / 发布流程，版本号仍只登记在根 `package.json`；旧原生桌面端已退役（desktop-native-retire）。

## 14. 里程碑

修订 4 后的路线图（以 `.strict-spec-driven/roadmap/` 为准）：

| 里程碑 | 内容 |
|---|---|
| pixel-office-assets | 已完成：像素定义、生成脚本与校验，`tokens.pixel`，场景规格与输入夹具，spec、tech 标准、处置表与未登记端点补登记，静态原型图 |
| windows-pixel-office | 已归档 windows-pixel-readonly-shell、windows-pixel-chat-core；剩 windows-pixel-retire：整体下线 Windows 原生像素代码、规格与 scene |
| electron-office-foundation | pixel-retarget-specs（本次改向）、electron-office-scene-core、electron-office-connect、electron-office-readonly-shell、electron-office-walk（验收时冻结完整 golden 集） |
| electron-office-chat | chat-core、chat-rich、chat-interaction、side-chat、view-cards、room-objects、write-approvals、offline、polish |
| electron-office-manage | manage-bots、manage-agents、manage-memory、manage-browser、settings-models、settings-integrations、settings-prefs |
| electron-office-release | cutover（改名 DSH Office、删除远程网页外壳、旧配置只读导入）、dist（三平台打包与发布）、about-update |
| android-pixel-office | android-pixel-scene、android-pixel-chat、android-pixel-write；electron-office-chat 完成后开始 |

改向前的阶段划分如下（正文与处置表中的 M 编号仍指它）：

| 里程碑 | 内容 |
|---|---|
| M0 | 像素定义 + 生成脚本（PNG 预览、原始位图、帧清单）+ 校验；`tokens.pixel` 段登记；场景规格与 golden 输入夹具（少量可手算的期望快照）；spec、tech 标准、既有 MUST 逐条处置表与未登记端点补登记；一张按手工摆放样例合成的静态原型图 |
| M1 | Windows 端只读骨架：像素资源打包接线、连接（含 `update-check` 与版本提示）、state/feed、缩略总览、楼层视图、点房间进房间；位图直写渲染与事件驱动重绘循环；外壳能力（搜索、「需要你」、未读已读、提醒横幅、快捷键映射）；**I18n 与无障碍从此里程碑起逐变更验收** |
| M2 | 走动与串门：寻路、门、委派驱动、状态图标、冲突错位规则；**验收时冻结完整 golden 集** |
| M3a | 聊天骨架：纯文本消息、历史分页、chat-outbox 与离线排队发送、轮次事件系统行、分段切换与新建分段、运行统计、Bot 间消息 |
| M3b | 富渲染：Markdown（表格 / 任务列表 / 代码块）、工具步骤折叠、图片缩略图与放大、文件 512 KiB 分块下载与阅读全文、沙箱 HTML 卡 |
| M3c | 聊天交互：@提及、排队插话、附件收发（`imageLimits` 门控） |
| M3d | show_view 卡片：deep-view 0.1.2 组件树（含图表段）像素风绘制，校验不通过降级只读摘要 |
| M3e | 房间对象：白板任务看板、便签待办、目标条、群进度、群公告条、成员列表 |
| M3f | Side chat 旁路与 btw 卡（独立计划变更 `windows-pixel-side-chat`） |
| M4 | 写操作与审批卡片：管控类、审批类、电脑操作请求、模型失败修复卡、邮件发送确认、密钥作答（输入保护）、只读宿主降级、失败处理 |
| M5 | 音效、离线查看（复用既有缓存与发送队列）、渲染与性能复核、无障碍与 I18n 最终走查 |
| M6 | macOS 端移植（含 golden test 对齐）；**不并行**，M5 完成后开始；**前提**是 macOS 原生端离线功能已交付 |
| M7 | Android 端移植（设置开关切换主界面）；**不并行**，M6 完成后开始 |

## 15. 风险与待实测

1. **只读 spike 先行**：需对真实服务实测各端 HTTP 客户端是否带 `Origin`、Host 白名单行为、只读宿主下 `feed` / `room-chat` / `notices` 的可用性，以及 0.4.7 上传路由是否经 dsh 可用。实测结果登记后再动手。**已确认（2026-12-10）**：在 M0 期间对真实 dsh 做一次非改动取证（写类端点只用不存在的 id 或无效参数），结论按 `endpoint-inventory-source` 的实测与源码核对区分登记进 `tech/dsbot-api`。
2. **端点漂移**：`/api/bot` 是内部接口、无跨版本稳定承诺；一切以 `dsbot-api` 登记清单为准，未知项降级不报错。
3. **进度来源**：0.4.5 起 `bots[].tasks` 基本退役，进度以 `rooms[].tasks` 与 `live.work.delegations` 为主。
4. **像素风重写 + v1 全量对等是最大工作量项**：各端（修订 4 后为 Electron 与 Android）各重写一套完整聊天，含 show_view 全部段类型、Markdown、图片与文件。已把 M3 拆成 M3a–M3e 五个可独立验收的子里程碑。**已确认（2026-12-10）：不允许顺延** —— M3b 富渲染与 M3d show_view 卡片都在 v1 内完成，v1 与经典界面全量对等；若进度吃紧须在 spec 里显式登记能力缺口并另立变更，不得默认顺延。第二轮 review 补入的对等漏项（Side chat、沙箱 HTML 卡、电脑操作请求与修复卡、邮件发送确认、外壳能力等）进一步扩大了 Windows 端工作量。
5. **只做 0.4.7 与 `version-baseline-and-degrade` 的张力**：按 §3.2 例外 2 处理（仍做 `update-check` 与版本提示，不实现旧形态端点）；若评审要求「尽力可用」，需补回 0.4.3- 的提问形态。
6. **无障碍最小合规**：键盘遍历像素场景已登记豁免；无障碍与 I18n 作为每个计划变更的验收项，收尾再做一次覆盖 HUD、像素场景、聊天面板、卡片与房间 / 成员列表的完整走查（Narrator / VoiceOver / TalkBack）。
7. **隐私**：预览、消息正文、待办与任务文本不进日志、诊断上报与探针输出；离线内容沿用既有缓存的私有目录与按源隔离。
8. **跨端一致性**：靠共享场景规格 + golden test，不靠各端各写；M0 就要把规格与夹具立起来。前提是规格把平局打破、装箱顺序、比较顺序与推进节拍写成确定性规则（见 §5.5），否则各端会产出同样合法但不同的结果；完整 golden 集在 electron-office-walk 验收时冻结（修订 4），移植不得早于冻结。
9. **规模软上限**：单层 >12 房间转横向滚动；极端规模下的行为待验证。
10. **未登记端点**：`side-*`、`bot-open-part`、`run-stats`、`room-progress` 等经典界面在用的端点未在 `tech/dsbot-api.yaml` 登记，补登记前不满足「以登记清单为唯一依据」，不得先行消费（见 §3.3）。
11. **双界面长期并存**：每个平台维护两套完整界面，能力会随时间漂移；靠「同一变更、同时交付」规则与处置表约束（见 §3.3）。
12. **macOS 离线功能未交付**（修订 4 后不再适用）：macOS 目前没有离线查看与离线发送队列，未交付就开始移植会让能力对等无法验收；已定为移植的前置条件。
13. **Core 没有图片解码能力**：原生 core 读不了 PNG（Android 运行时也没有 `javax.imageio`），只能读调色板索引的原始位图；图集流水线若只产出 PNG，各端都得自写解码器。Electron 虽能解码 PNG，也按同一口径只读原始位图（修订 4）。
14. **32 色上限偏紧**：`botColors` 的 light 套占 10 色，加上每种材质的明暗三阶、描边、肤色发型与状态图标色，很可能超限；`pixel-tokens` 里先用真实色板试算，超限时回报需求方决定。

## 16. 前置决策（已定稿）

以下各项在 roadmap 立项后逐条拍板（2026-12-10），已回写进对应里程碑的 `intake_questions`：

- **`tokens.pixel` 色板构成与命名**：地板 / 墙 / 门 / 走廊 / 家具 / 描边 6 组语义色 + 一张小人主色映射表（取 `botColors` 的 light 套）；键名用小写语义名，上限 32 色，色值在 M0 定稿并由校验脚本锁定。
- **场景规格载体与 golden 序列化约定**：JSON 为唯一载体，显式约定整数坐标、确定性键序与 UTF-8 无 BOM；golden 比较按规范化后的结构而非原始文本。
- **离线提示**：只在状态条与面包屑提示离线，不在像素场景内画水印；各端统一。
- **聊天面板字体**（2026-12-15 随变更 electron-office-pixel-font 重新拍板）：像素页入库缝合像素字体 Fusion Pixel 12px 比例模式 zh_hans woff2（OFL-1.1，2026.11.10），字体与许可证放 `assets/pixel/fonts` 并经软链与 vite publicDir 带入 `out/renderer/pixel/fonts` 与安装包；所有可见文案（HUD、面板、卡片、列表与表单控件）使用该字体，缺字回退系统字体；字号取 12 设备像素的整数倍：倍数 N 取 max(1, round(设备像素比))（2026-12-15 老板拍板，倍数随设备像素比取整，高 DPI 屏上文字不缩成一半），正文 12N 设备像素、标题 2 倍档 24N 设备像素，按设备像素比换算 CSS 字号使设备像素是 12 的整数倍（DPR 1/1.25/1.5/2 下 N 为 1/1/2/2，正文 CSS 12/9.6/16/12 像素，标题 CSS 24/19.2/32/24 像素）；关闭字体合成粗体（font-synthesis: none）。本决定替代 2026-12-10 pixel-office-assets 里程碑中 pixel-font「不入库像素字体」的决定（原决定为不入库像素字体、用系统等宽字体加整数倍字号、像素感交给面板皮肤）。
- **渲染方式**：各端统一位图直写并关闭插值（修订 4 后为 Electron Canvas 2D 关闭图像平滑 / Compose `ImageBitmap`），保证整数倍放大不模糊；重绘由数据变更与动画状态机驱动。

仍待执行：只读 spike 在 M0 期间对真实 dsh 做非改动取证并登记结论（见 §15 风险 1）。

第二轮 review 后追加（2026-12-10）：

- **对等基线**：漏项全部补入、不作豁免；对等以既有 MUST 逐条处置表为准，豁免只允许经原规格的 delta 显式登记。
- **golden 基准**：M0 只定规格、输入夹具与少量可手算的期望快照；完整 golden 集在走动串门验收时冻结（修订 4 起由 Electron 的 TS 实现在 electron-office-walk 冻结并作为参考实现）；原型图按手工摆放的场景样例合成。
- **移植节奏**：修订 4 起，Android 在 electron-office-chat 完成后开始；macOS 原生不移植。
- **macOS 离线**（修订 4 后不再适用）：做 macOS 像素办公室之前先确认 macOS 原生端离线功能已交付。
- **像素资源读取**：各端（修订 4 后为 Electron 与 Android）只读调色板索引的原始位图，不解码 PNG。
- **双界面交付规则**：由代理定规则，需求方授权；内容见 §3.3。
- **渲染与无障碍**：渲染循环在第一个计划变更建立；无障碍与 I18n 逐变更验收。

## 17. 效果图评审记录

本节随变更 `pixel-town-mockup-review` 新增，是像素小镇路线唯一的一次人工效果图评审闸门：在场景规格重冻 golden 与正式瓦片定稿之前，先用草稿瓦片与原型合成器出一组效果图，交需求方逐张评审。评审通过前本节 16 行结论保持「待需求方评审」，由评审任务在拿到需求方答复后更新，实现者与架构师不代签。需求方已于 2026-12-16 对最终版 16 张逐张评审并答复「全部确认」，16 行结论据此记为「通过」；评审对象为实现评审两轮返工后的最终版图（四季图含树冠图例修正与秋季树冠底色修正）。

口径说明：

- 草稿瓦片 19 片（`town-*`：草地、土路、广场地砖、树、屋顶、外墙、门、暗窗、亮窗、招牌、提醒标记，及四季草地与树冠 8 片变体）只供效果图合成，渲染层不引用；`tokens.pixel.scene` 新增 `grass`、`roof` 两组三阶色，场景色板由 16 色增至 22 色（上限 32）。
- 亮窗与「!」借用既有状态色槽（`status.waiting` 琥珀、`status.error` 红）：辨识度来自形状加颜色，不只靠颜色；亮窗为两格玻璃加分格条，「!」为粗条加圆点。
- 效果图由 `scripts/pixel-prototype.mts` 按手工摆放的样例合成（坐标按 intake town-layout 的结论手摆），不是场景规格的产出，也不读场景规格的布局规则。
- 调色板固定、没有运行时染色：三档昼夜靠样例底色明暗（白天 `wall.light` / 黄昏 `wall.dark` / 夜晚 `outline.ink`）、亮窗数量与村民状态示意；四季靠草地与树冠的季节变体瓦片。
- 凡瓦片之外的内容（HUD 条、状态图例、对话框、任务卡、待办、目标条进度、日历牌、作物阶段、日报浮层）都是主题令牌色的示意块，评审的是方向与遮挡关系，不是最终画面。

评审要点：

1. 整体风格与色调：草稿瓦片沿既有室内瓦片的风格（3/4 俯视、光源左上、1px 深色描边、无抗锯齿无渐变）；草地绿、屋顶陶土红、奶油色外墙、石板广场与土黄道路的搭配是否成立。
2. 广场与街区建筑排布：广场居中放开放工位区，主路从广场右侧向右延伸，两个分组街区共 5 栋建筑沿街上下交替，支路与门前小路接主路；建筑为「屋顶一排 + 招牌与窗户一排 + 门一排」。
3. 招牌中英文可读性：招牌瓦片里的文字只是墨点示意（16×16 放不下真实文字），需评审招牌的尺寸与位置能否承载中英文招牌。
4. 「!」与亮窗的辨识度：形状加颜色双重区分，黄昏与夜晚的暗底下仍要一眼可辨。
5. 对话框对白板与目标条的遮挡：对话框展开时盖住第三排工位、底边门与右下角立式白板/目标条，收起后全部露出。
6. 1024 窄窗：右侧任务卡/待办/进度列只能叠进房间，盖住第 4、5 个工位。
7. 三档昼夜与四季：昼夜只靠底色、亮窗与村民状态示意是否足够；四季草地与树冠的区分度及其与建筑瓦片的协调。
8. 深浅主题下 HUD 示意块的协调：同一张图的 dark/light 两个变体只在主题色示意块上不同。

评审结论（需求方 2026-12-16 逐张评审，16 张全部通过）：

| 图片 | 结论 | 日期 | 说明 |
|---|---|---|---|
| town-day-dark.png | 通过 | 2026-12-16 | 小镇全景·白天·深色主题。示意块：顶部 HUD 条、底部 7 个状态图例。对应要点 1、2、3、8。 |
| town-day-light.png | 通过 | 2026-12-16 | 小镇全景·白天·浅色主题，坐标同上。对应要点 1、2、3、8。 |
| town-dusk-dark.png | 通过 | 2026-12-16 | 小镇全景·黄昏·深色主题：底色 `wall.dark`，A 组北 1 与 B 组南两栋亮窗，在外村民减少。对应要点 1、4、7、8。 |
| town-dusk-light.png | 通过 | 2026-12-16 | 小镇全景·黄昏·浅色主题，坐标同上。对应要点 1、4、7、8。 |
| town-night-dark.png | 通过 | 2026-12-16 | 小镇全景·夜晚·深色主题：底色 `outline.ink`，三栋亮窗，只留 2 名村民与主 Bot；「!」在暗底上。对应要点 4、7、8。 |
| town-night-light.png | 通过 | 2026-12-16 | 小镇全景·夜晚·浅色主题，坐标同上。对应要点 4、7、8。 |
| town-seasons-dark.png | 通过 | 2026-12-16 | 同一角落春夏秋冬四格（左上春、右上夏、左下秋、右下冬）·深色主题。示意块：每格左上角强调色小条为季节标签。对应要点 7、8。 |
| town-seasons-light.png | 通过 | 2026-12-16 | 同一角落春夏秋冬四格·浅色主题。对应要点 7、8。 |
| building-dialog-open-dark.png | 通过 | 2026-12-16 | 建筑内部·对话框展开·深色主题。示意块：底部对话框（村民头像位、消息、输入条）与右侧任务卡/便签待办/目标条进度列、顶部显示器工具小条；对话框盖住第三排工位、底边门与右下角立式白板/目标条。对应要点 5、8。 |
| building-dialog-open-light.png | 通过 | 2026-12-16 | 建筑内部·对话框展开·浅色主题，坐标同上。示意块同上。对应要点 5、8。 |
| building-dialog-closed-dark.png | 通过 | 2026-12-16 | 建筑内部·对话框收起·深色主题：同一间房，对话框收成底部窄栏，右侧列收成顶栏小条，第三排工位、底边门与立式白板/目标条全部露出。示意块：底部窄栏、顶栏小条。对应要点 5、8。 |
| building-dialog-closed-light.png | 通过 | 2026-12-16 | 建筑内部·对话框收起·浅色主题，坐标同上。对应要点 5、8。 |
| building-narrow-1024-dark.png | 通过 | 2026-12-16 | 建筑内部·1024 窄窗（画布 512 × 放大 2 倍 = 1024 宽）·深色主题。示意块：底部对话框与右侧任务卡/待办/进度列叠进房间右上，盖住第 4、5 个工位。对应要点 6、8。 |
| building-narrow-1024-light.png | 通过 | 2026-12-16 | 建筑内部·1024 窄窗·浅色主题，坐标同上。对应要点 6、8。 |
| concept-later-dark.png | 通过 | 2026-12-16 | 后续里程碑概念草图·深色主题（整张为示意）：主 Bot 化身以走路姿态走在主路上，广场两格招牌作公告栏；日历牌、农田作物四个生长阶段、右上日报浮层均为主题令牌色示意块，不是最终画面。对应要点 1、2、8。 |
| concept-later-light.png | 通过 | 2026-12-16 | 后续里程碑概念草图·浅色主题（整张为示意），坐标同上。对应要点 1、2、8。 |

---

## 修订记录

| 版本 | 日期 | 变更 |
|---|---|---|
| 初稿 | 2026-12-10 | 需求确认后写出的设计草案 |
| 修订 1 | 2026-12-10 | 按 review 结论修订：发送失败改 chat-outbox 语义；无障碍改最小合规并登记键盘遍历豁免；远端范围收窄为只做 0.4.7；场景配色改登记 `tokens.pixel` 段；离线改复用既有缓存；聊天面板改像素风重写且 v1 全量对等；补 `update-check`、show_view 卡片、0.4.7 vault 脱敏与 `imageLimits`；新增 §3 与既有规范的对齐与例外登记；M3 拆为 M3a–M3e；I18n 前置到 M1；补家的排序键、串门语义与冲突错位规则；规模改软上限 |
| 修订 2 | 2026-12-10 | 按 intake 决策收口：§16 由「未决项」改为「前置决策（已定稿）」并补渲染方式；§15 风险 1 补只读 spike 的登记位置；§15 风险 4 由「M3b / M3d 可顺延」改为「不允许顺延」；键盘遍历豁免的措辞由 Canvas 改为像素场景（渲染已定为位图直写） |
| 修订 3 | 2026-12-10 | 按第二轮 review 与需求方决定修订：对等漏项全部补入并新增 §3.3（处置表、未登记端点补登记、双界面交付规则）、§6.5 外壳能力与快捷键、§6.6 Side chat；golden 改为 M0 只定规格与少量可手算快照、Windows 走动串门验收时冻结完整集；场景规格补确定性规则；像素图集增加调色板索引原始位图、三端 core 不解码 PNG；移植改为不并行；macOS 离线查看以 macOS 原生端离线功能先行交付为前提；渲染循环前移到第一个计划变更、无障碍与 I18n 逐变更验收；回归同步点改为 config.yaml、tech/ci-regression.yaml、AGENTS.md 与 README.md；失败处理补离线排队发送 |
| 修订 4 | 2026-12-12 | 像素办公室改投 Electron（变更 pixel-retarget-specs）：新增 §0.1；平台改为 Electron 像素版（DSH Office，三平台）+ Android，Windows 与 macOS 原生只保留经典界面；撤销「Electron 端完全不动」「Electron 端（`src/`）不加任何像素办公室代码」与「不立项 Node 版场景参考实现」，参考实现由「Windows 实现为参考实现」改为 Electron 的 TS 场景逻辑，完整 golden 集在 electron-office-walk 冻结；双界面交付规则扩展为跨产品并补建设期口径（§3.3）；Electron 离线新增本地存储；管理与设置在 Electron 本地自建；DSH Agent 在开放工位区呈现为 Agent 小人；§12 工程落点、§13 回归与发布、§14 里程碑按路线图改写；macOS 离线前提不再适用 |
| 修订 6 | 2026-12-15 | 变更 electron-office-pixel-font：像素页入库 Fusion Pixel 12px 比例模式 zh_hans 像素字体，替换系统字体栈；字号改为 12 设备像素整数倍（倍数随设备像素比取整）并按设备像素比换算 CSS 字号；新增规格需求 pixel-office-pixel-font 与场景 electron-pixel-font；替代 pixel-office-assets 的 pixel-font 决定 |
| 修订 7 | 2026-12-16 | 变更 electron-office-hud-skin：HUD、聊天面板、卡片与对话框跟随团队主题、强调色与本机外观；在线连接状态收成顶栏像素状态灯；顶栏改像素图标按钮；面板卡片套像素九宫格边框与像素滚动条；面包屑缺名显示通用名称 |
| 修订 8 | 2026-12-16 | 变更 electron-office-scene-furniture：像素场景新增装饰家具层，房间与开放工位区绘制七种已入库家具瓦片，摆放规则集中成表并确定省略顺序，工位桌在座位正下方、显示器在桌右侧一格（对齐原型），不改场景规格、场景纯逻辑与 golden |
| 修订 9 | 2026-12-16 | 变更 electron-office-scene-hit-targets：像素场景叠透明可聚焦热区，楼层视图点房间进房、房间内点小人开聊天或待处理卡、点白板/便签墙/目标条/成员名牌开对应面板或成员页签；悬停高亮框与像素指针；键盘空间顺序与焦点框；不改场景逻辑与既有 MUST |
| 修订 10 | 2026-12-16 | 变更 electron-office-sound-engine：单例 AudioContext 与八类 8-bit 音效事件、提醒 kind 到音效的完整映射表、设置页偏好页签静音与音量持久化到 localStorage（全局本机设置、顶栏按钮保留同步）、隐藏或静音不发声、界面点击与悬停音、发送失败音；音效全部代码合成、不留音频文件、不改 Android |
| 修订 11 | 2026-12-16 | 变更 electron-office-speech-bubbles：房间内部以 DOM 叠层显示小人名字标签与说话气泡，文本按 said/work.bots.said/botTails.preview/空白底板优先级，气泡与名字随镜头与小人位移更新，像素皮肤与像素字体、双语可读名称与隐私只在内存，楼层/总览/私聊不出气泡，叠层不拦截指针；不改场景纯逻辑与既有 MUST |
| 修订 12 | 2026-12-16 | 变更 pixel-town-mockup-review：新增 §17 效果图评审记录——19 片草稿小镇瓦片与 grass/roof 两组场景色值（场景色板 16→22，上限 32），8 份原型样例合成 16 张效果图（小镇全景三档昼夜、同一角落四季、建筑内部对话框展开/收起、1024 窄窗、后续里程碑概念草图）交需求方逐张评审，初版结论全部为「待需求方评审」，评审通过前不归档不推送；既有章节、MUST 与场景不改 |
| 修订 13 | 2026-12-16 | 变更 pixel-town-scene-spec：场景由「一栋楼、每层一行装箱」改为一张小镇地图——镇中心广场是开放工位区，每个分组是一个街区并沿主路从广场向右依次排开，每个群是街区内的一栋建筑、沿街道上下两侧交替排列（每侧最多 6 栋、每 12 栋一条街，超过 12 栋的街区向下延长支路并增加街道），门开在朝向街道的一侧外墙；可走格为建筑内部、门、主路 / 街道 / 支路与广场开放区；跨街区委派在同一张小镇地图上沿道路逐 tick 逐格走、不瞬移；占用表全镇一张。§5.1 / §5.2 / §5.5 / §6.1 改写为小镇口径，`floorId` 过渡期保留为街区 / 开放区标识供既有导航使用。 |
| 修订 14 | 2026-12-16 | 变更 pixel-town-tileset：新增 §7.4 定稿小镇户外瓦片——19 片草稿小镇瓦片保持 id / 像素不变提升为定稿，补齐 20 片（杂草草地 2、土路弯 / 丁字 / 十字、石板路直 / 弯 / 丁字 / 十字、围栏、松树、灌木、水面、岸边、路灯、蓝灰屋顶、松树四季 4 片），定稿共 50 片（11 室内 + 39 小镇）；`tokens.pixel.scene` 新增 `roofAlt` 三阶（场景色板 22→25，上限 32）并在调色板末尾追加 3 槽；写死屋顶确定性取色规则（建筑按街区顺序与 `roomId` 码点升序从 0 编号，偶数 `town-roof`、奇数 `town-roof-alt`）与道路规范朝向（直 = 东西、弯 = 北 + 东、丁字 = 北 + 东 + 西、十字 = 四向）；图集重生成且既有槽位与图像像素零漂移，已评审的 16 张效果图零改动；不改渲染层、场景逻辑与既有 MUST |
| 修订 15 | 2026-12-17 | 变更 pixel-town-map：导航收为两级——小镇全景取代缩略总览与过渡期楼层视图（§5.2 重写、§5.1 过渡期口径收尾、§5.3、§6.1 两级导航、§8 可见动画口径、§9 脚步与悬停、§12 渲染层落点）：常驻画布画整张小镇，街区与建筑列表、招牌与街区跳转在画布下方，有人工作亮窗、等待处理画「!」，不画室内家具、进度与气泡；室内小人在屋顶之下不画 |
| 修订 17 | 2026-12-17 | 变更 electron-office-fullscreen-scene：建筑内部改全屏场景——像素场景铺满主区域、取消固定聊天侧栏，聊天改为浮在右侧的可收起对话框（标题头像与名称 / 建筑招牌与成员数、聊天 / 成员页签、收起后只剩贴边把手），收起状态按 targetId 记 localStorage 且默认展开，Ctrl/Cmd+Shift+D / 顶栏气泡按钮 / 对话框收起按钮切换，主动打开聊天强制展开并清除收起记忆；镜头取景为右侧浮动列让位（展开时在左侧可用区居中、收起回整块，过渡一次、减少动态效果或 quiet 直接切，数据更新不重播），审批浮层停在列顶、不随对话框收起隐藏，房间对象 / 搜索浮层打开时场景仍可见且焦点进入与回焦；头像 data:image 直接显示、imageRef 经 avatar 端点取图、失败回退像素头部帧；§5.3、§6.1、§6.2、§6.3、§6.5 改写 |
| 修订 16 | 2026-12-17 | 变更 electron-office-daylight：小镇全景按本机时钟呈现昼夜与四季——新增 §7.5 昼夜与四季（时段 6–17 白天 / 18–20 傍晚 / 21–5 夜晚，四季 3–5 春 / 6–8 夏 / 9–11 秋 / 12–2 冬；`daylight{dusk,night,lamp}` 三色、场景色板 25→28；固定透明度叠加以调色板预混合实现、作用于瓦片与建筑之后 / 小人之前的非灯光场景瓦片，亮窗与路灯叠加后重绘并保持原色，季节草地与 `town-tree-b-*` 变体，确定性装饰树与路灯（路灯透明底、灯格跳树格），建筑内部不配色变化，时钟在渲染层按动画时钟每分钟最多重算一次且不进场景 / golden，减少动态效果直接切档），§5.2 与 §8 补相应口径 |
| 修订 18 | 2026-12-17 | 变更 electron-office-inworld-info：建筑内部新增场景内只读信息面板（§5.3）——白板显示开放任务卡（按 startedAt 升序最多 3 条并标溢出数）、便签墙显示群待办（未完成在前按 createdAt 升序最多 4 条并标溢出数）、目标条显示群目标标题与阶段进度、显示器显示工位 Bot 的工具名；面板图形作为色块层画进位图缓冲（瓦片与家具之上、小人之下，只取图集既有调色板槽位），文字经 DOM 叠层显示并排在气泡与名字标签之下，与小人身体框或状态图标相交时只留图形不显示文字，镜头 CSS 倍数小于 3 时只显示摘要单行；只读不拦截指针、字段缺失 / 空集合 / 畸形不显示、小镇全景不显示、文案经 I18n、文本只在内存；§5.2 家具段解除「纯装饰层」与信息面板的冲突并指向本需求；不改场景规格、布局与 golden |
| 修订 19 | 2026-12-18 | 变更 electron-office-idle-stroll：空闲小人按场景规格 states-idle-stroll 确定性踱步（§5.4）——每 40 tick 一段，botId 与段序号的 UTF-8 FNV-1a 哈希决定是否起步、方向与 1–3 步，只在所在建筑内部家具之间的空地板格或广场工位周边半径 2 内直行，排除工位、访客位、已摆放家具格、门与道路；资格为上一拍在目标工位或允许格且未在走未在等，空闲走回家不被截停并最终停在工位，同 tick 重建原样沿用上一拍，走完留原地，非空闲下一 tick 回工位；踱步时 moving 为假（正常模式每 150 毫秒跳一格、不播走路动画）；§5.5 结算固定三遍（静止者 / 新出现小人与 Agent、踱步者、寻路者），踱步者不进别人上一拍站位；§8 动画时钟在存在空闲小人时仍按节拍推进场景 tick、无可见动画不重绘、隐藏仍停；家具格规则写进场景规格参数并由一致性单测锁定；不改 Android，既有 golden 冻结快照零差异 |
| 修订 20 | 2026-12-18 | 变更 electron-office-ambient-actors：小镇全景新增纯装饰的长椅与环境生物（§5.2）——广场底行两处画 town-bench；广场有猫与鸟、每个含房间的街区按「狗、蝴蝶」循环各一只，锚点、允许地形与半径（猫广场开放区半径 2、鸟草地半径 2，以各自锚点为中心）、每 20 tick 一步的确定性巡游（生物 id 与步序号的 FNV-1a 哈希取方向）、让行与让位（四邻 → 允许格内最近 → cell=null 后回锚点）全部写进场景规格 ambient 分区，由场景纯逻辑在 Bot 与 Agent 结算后结算，不进占用表、不参与 Bot 结算；树格与路灯格公式写进规格参数，并由一致性单测锁定场景逻辑与渲染层逐格一致；生物画在建筑与村民之下、原色不随昼夜变化、蝴蝶只在春夏显示、减少动态效果或 quiet 取静态首帧，静态画面签名含生物，可见动画计入 cell 非 null 的生物；房间视图、热区、DOM 与文案不改，不新增调色板槽位与令牌；8 份冻结快照重冻且差异只来自新增的 ambient 数组；不改 Android，缺口由里程碑 android-pixel-parity 的 android-pixel-avatar 对齐 |
| 修订 21 | 2026-12-18 | 变更 electron-office-player-avatar：新增玩家化身（§5.6）——外观由本机种子派生的固定专属造型（`main` 服装、无道具，`derivation.avatar` 写进帧清单并由图集校验）；只存在渲染层、不进 Scene 与 encodeScene、golden 零差异；画布短按按既有 A* 寻路、方向键 / WASD 单步、150 毫秒步进与格间插值、镜头柔跟、门格进出建筑；事件优先级为热区与按钮优先、拖拽不移动化身；输入只在化身画在当前取景里时生效；相邻格交互通用登记机制与非聚焦「对话」提示条、Enter 确认；位置按 harness 主机键隔离存本机 `userData/pixel-avatar.json`，两条经发送方与参数校验的 IPC，首次收到团队数据后才恢复、布局变化回退广场中心与小镇全景；减少动态效果 / quiet 直达；不改 Android，缺口由里程碑 `android-pixel-parity` 的 `android-pixel-avatar` 对齐 |
| 修订 22 | 2026-12-18 | 变更 electron-office-actor-interaction：村民互动与朝向（§5.4.1）——场景规格新增 `interaction` 分区四条规则：朝向按「位移、同建筑发言、新委派、沿用上一拍」的固定优先级计算，首帧取 defaultFacing；非说话的小人面向同建筑 botId 码点最小的说话者，说话者面向其他小人中人数最多的方向（主导轴 x 优先，平局按 up,right,down,left）；SceneBot 新增派生字段 `delegationStartedAt`（14 字段），本 tick 严格大于上一场景即出现新委派、静止的小人转向目标建筑门格；等你处理的小人把目标格改为所在建筑门口内侧的举手格——候选排除访客顶行、成员工位与已摆放家具格（复用 `states-idle-stroll` 的家具参数），按距门曼哈顿升序、y 升序、x 升序，同房间按 botId 升序各取一格，等待消失后走回原位。渲染层在建筑内部让举手的小人面向同房间的化身（不改 Scene 与快照）；完成态打勾上下跳动并冒四粒 `status.done` 色 2×2 粒子，减少动态效果或 quiet 只画静态图标；举手帧由朝下 2 帧扩为 4 方向各 2 帧（§7.1，共 32 帧），选帧按 `dir` 精确匹配优先，朝左行走不再混入翻转帧。九份冻结快照由参考实现重冻（只新增 `delegationStartedAt`），新增规则夹具 `rule-actor-interaction`；不新增文案、DOM、资产与令牌；Android 缺口登记在里程碑 `android-pixel-parity` 的 `android-pixel-avatar` details ② |
| 修订 23 | 2026-12-18 | 变更 pixel-town-bulletin-board：小镇公告栏（§5.2.1）——镇中心广场开放区顶行居中两格画空白公告板 / 贴纸张两套瓦片（只在渲染层，不改布局、可走性、场景输出与 golden），有待处理项时贴纸张；两格上一个随镜头对齐、按空间顺序排入 Tab 的可聚焦热区，化身在小镇全景相邻时提示「查看公告栏」、Enter 等效激活；浮层与 HUD「需要你」同一选择器、计数与排序，纸条显示发起村民、头像位、种类图标加文字与摘要（密钥只显示请求名），点纸条与「需要你」条目共用同一跳转打开相同作答卡，作答后以服务端推送为准；只读宿主仍可查看并提示「此 DSH 为只读」，纸条照常跳转、作答卡内的写入口由既有只读逻辑禁用；新增文案经 I18n、English 无未本地化中文，公告栏待处理状态进静态画面签名。§7.4 追加 4 片 `town-bulletin-*` 瓦片（透明底、固定色槽），`TOWN_TILE_IDS` 44 片、`EXPECTED_TILE_COUNT` 55，定稿共 55 片 = 11 室内 + 44 小镇，既有 51 片与原型 PNG 零漂移。Android 缺口登记在里程碑 `android-pixel-parity` 的 `android-pixel-avatar` details ③ |
| 修订 24 | 2026-12-18 | 变更 pixel-town-calendar：小镇日历（§5.2.2）——镇中心广场开放区顶行最右一格画单片日历牌瓦片（只在渲染层，不改布局、可走性、场景输出与 golden，不画在建筑内部）；单片可聚焦热区按空间顺序排入 Tab，化身在小镇全景相邻时提示「查看日历」、Enter 等效激活；日历浮层打开时只读既有端点 `schedules {}`，按 available:false / bot/not-found / 其它失败降级，prompt 不读取不显示不记录；月视图以任务 scheduledAt 的本地日期标有日程日（不展开重复规则，经 Chief 拍板选 A），日视图列出本地时刻、标题、所属村民或建筑、启用或暂停、规则与下次运行文案，规则与文案自 Android core Schedules.kt 移植不新写；可按村民或建筑过滤；点日程关日历并跳到既有设置面板「集成与用量 → 定时日程」聚焦目标行，新建 / 暂停 / 删除仍在定时任务面板；只读宿主查看与跳转零写调用；新增文案经 I18n、English 无未本地化中文。§7.4 追加 1 片 `town-calendar-board` 瓦片（透明底、固定色槽），`TOWN_TILE_IDS` 45 片、`EXPECTED_TILE_COUNT` 56，定稿共 56 片 = 11 室内 + 45 小镇，既有 55 片与原型 PNG 零漂移。Android 缺口登记在里程碑 `android-pixel-parity` 的 `android-pixel-avatar` details ③ |
| 修订 25 | 2026-12-19 | 变更 pixel-town-crop-model：农场作物模型（§5.7）——渲染层纯逻辑 `src/renderer/pixel/farm-crops.ts` 把群任务五态按时长（不足 1 小时 / 1–6 小时 / 6 小时及以上）、群目标阶段比例与私聊任务映射为作物与果树：有效开始时间 startedAt→createdAt→now 回退、cancelled 24 小时后消失、种类由 id 的 FNV-1a 在固定表里选取、果树四档与独立 complete、排序按有效开始时间再按 id；新增跨端对齐夹具 `testdata/pixel-office/farm/cases.json` 与 `expected.json`（键序码点升序）与 `scripts/pixel-scene.mts` 的 `checkFarmFixtures` 结构校验，模块登记进 `PENDING_WIRING` 待 `pixel-town-farm-map` 接线时删除；不改场景规格 / `encodeScene` / golden / Android |
| 修订 26 | 2026-12-19 | 变更 pixel-town-farm-map：农场地图（§5.8、§7.4）——渲染侧独立农场视图：`farm-map.ts` 确定性布局与按建筑顺序（`townBlockOrder` 街区顺序 + 街区内 roomId 码点升序）的垄序、`draw-farm.ts` 按图集瓦片绘制并在缓冲里用内联 8×8 点阵画 review 问号 / blocked 水滴标记（取既有 `status.waiting` / `status.error` 色槽，不新增图标与色槽）、`PixelShell` 独立 `farmView`（不渲染小镇画布与热区、化身不在取景里、面包屑「小镇 › 农场」、镜头复用 camera.ts）、小镇主路行最东格的 `town-farm-sign` 路牌热区与 `open-farm` 入口、农场 DOM 列表 / 私聊菜园 / 空农场 / 垄头群名标签 / 作物热区且不显示计数与百分比、群垄作物打开既有任务面板并经 `focusTaskId` 聚焦任务行、只读私聊任务卡（原始时间、占位不回退 now、Esc 焦点回触发作物）、中英双语文案；追加 40 片农场瓦片与 1 片路牌，定稿共 97 片，既有 56 片零漂移；不进 scene-spec / golden，不改 Android 与 `DesignTokens.kt` |
| 修订 27 | 2026-12-19 | 变更 pixel-town-harvest：收获与出货箱（§5.8.1、§9）——群垄每垄占两行留可通行走道、农场独立化身（出生 (1,2) 朝下、方向键 / WASD 逐格移动、相邻提示与 Enter）、可收获 / 自动入箱（3 天）隐藏（土垄保留）与本机已收获标记（`userData/pixel-harvest.json` 按 hostKey 隔离、只存 id 与 updatedAt、30 天淘汰、`pixel:harvest-get` / `pixel:harvest-mark`、preload 封闭清单 21→23 并经 delta-tech 同步 `electron-layout-security` 与 `state-persistence`）、画布收获子热区 `farm-harvest-hit` 与列表 `farm-harvest-btn`、出货箱面板 `farm-bin-panel` 今天 / 昨天按种类计数且不显示金额（农场无计数条款的唯一例外）、收获动画 `farm-harvest-effect` 与出货箱提示 `farm-bin-cue`（减少动态效果直接消失）、`harvest` 音效事件（九类）、清除标记恢复、只读宿主可收获且零远端调用；无新瓦片 / 令牌 / Android，§7.4 仍定稿共 97 片 |
| 修订 28 | 2026-12-20 | 变更 pixel-town-ledger：本机成长账本（§5.9）——渲染层纯逻辑 `src/renderer/pixel/town-ledger.ts` 把 `rooms[].tasks` 的 done 任务（按 id 去重、updatedAt 按注入时区折算本地日）与既有只读 `usage` 端点的每 Bot 往来日（owner.kind=bot、kinds 为 chat/group、calls 为正整数的小时按日期去重）合并为 totalCompleted / byBot(completed, interactionDays) / byDay，公式版本 1，缓存版本不符或损坏整体重算；本机按主机缓存已见完成条目（localStorage 键 `dsh.pixel.townLedger.<hostId>`，hostId 为 hostKey 的 SHA-256、不含 URL 明文；同 id 以缓存为准，远端清理后仍计入），主进程 `src/main/host-id.ts` 纯逻辑 + `ConnectionSnapshot.hostId` 可选字段，preload 仍恰 23 接口无新 IPC；usage 失败 / 畸形降级只按完成任务计；缓存只存 id / botId / roomId / 日期 / 版本 / 计数，不存正文 / cookie / 令牌；`PixelShell` 无界面接线；新增夹具 `testdata/pixel-office/ledger/{cases,expected}.json` 与 `scripts/pixel-scene.mts` 的 `checkLedgerFixtures`；不改场景规格 / golden / Android，Android 缺口留在 `android-pixel-farm-growth` |
| 修订 29 | 2026-12-20 | 变更 pixel-town-development：小镇发展与社区告示（§5.10、§7.4）——项目表 `assets/pixel/town-projects.json`（schema `pixel-office-town-projects/v1`，基准六项 fountain 10 / slabs 30 / lamps 60 / flowerbeds 100 / signs 150 / arch 250）经 public 软链由 `main.tsx` 并行加载并在缺失 / 畸形时降级为空表；渲染层纯逻辑 `src/renderer/pixel/town-development.ts`（解析 / 已解锁 / 下一个 / 进度 / 按项目表顺序叠画的位置规则 / 告示牌格与化身交互物 / 已庆祝键读写），六条位置规则与冲突省略，同格后者叠画在前者之上、透明处露出前者；`draw-town` 1a 地面项目层（喷泉、石板、花坛、告示牌与地面一起按 daylight 预混合）、1b 路灯换 `town-lamp-lit`、建筑层叠 `town-sign-gold`、路牌后画 `town-project-board`；小镇全景热区 kind / id `project-board`（动作 `open-projects`，与化身相邻提示同源）；浮层 `TownProjectsPanel`（总数 / 已完成列表或空态 / 下一个项目进度条 aria 与可见文字 / 全部完成，焦点进入与回焦沿用面板通用机制，只读宿主零写端点调用，中英双语）；首解锁烟花 `town-fireworks`（约 1200ms、aria-hidden）与按主机已庆祝键 `dsh.pixel.townCelebrated.<hostId>`（只存 id；重启不重播、清除重播一次、减少动态效果或 quiet 不播但仍标记、双主机隔离、存储抛错静默）；静态签名 `staticSignature` 加入已解锁集合；追加 7 片透明底瓦片（只用既有固定槽位），定稿共 104 片，既有 97 片零漂移；不改布局 / Scene / golden / Android，Android 缺口留在 `android-pixel-farm-growth` |
| 修订 30 | 2026-12-20 | 变更 pixel-town-friendship：村民好感度（§5.11、§7.4）——渲染层纯逻辑 `src/renderer/pixel/town-friendship.ts` 只读本机成长账本的 `byBot`（§5.9，不另存、不衰减、不扣减）：心数 = min(10, floor((一起完成的任务 × 2 + 往来天数) / 10))，五档装饰 2 心绿植 / 4 心相框 / 6 心台灯 / 8 心奖杯 / 10 心地毯按档位累计解锁；装饰只按固定家工位绑定（房间按 `RoomBox.seats`、开放区按 `model.openMembers` 的索引对应的 `openAreaSeat`），相对工位格的偏移依次为 (0,+2) / (+1,+2) / (0,+3) / (+1,+3) / (0,0)，只保留整格落在 interior / openArea 内的项，Bot 被委派到其他建筑时仍留在家工位旁、Agent 不参与；`draw-floor` 的 2a' 层（家具之上、信息面板与小人之下）与 `draw-town`（社区告示牌之后、环境生物之前、与地面一起按 daylight 预混合）经可选 `friendship` 入参绘制，缺省 / 空表 / 0 心逐字节不变；共享组件 `FriendshipHearts`（role=img、心形图标 + n/10 可见文字与可读名称、不新增可聚焦元素）用于成员面板的村民名片（`member-card`：心数、一起完成的任务与来往天数两行、「数值来自本机推算」说明，原成员按钮不变）与 Bot 私聊对话框标题区（`chat-hearts`，群聊不显示单人心数）；`PixelShell` 只取主机归属与当前主机一致的账本快照派生心数（切换主机不串账），静态签名加入 `friendship:<friendshipKey>`；社区告示浮层补本机推算说明；追加 5 片透明底 `friend-*` 瓦片（只用既有固定槽位），定稿共 109 片，既有 104 片零漂移；不改布局 / Scene / golden / Android，Android 缺口留在 `android-pixel-farm-growth` |
| 修订 31 | 2026-12-20 | 变更 pixel-town-daily-news：信箱与小镇日报（§5.12、§7.4）——渲染层纯逻辑 `src/renderer/pixel/town-daily-news.ts`（日界按本机 IANA 时区 0 点与日键 `YYYY-MM-DD`、最近 7 天、已读键读写、信箱格 / 热区 / 化身交互物，`buildDailyNews` 四栏：昨日收成按 `botId` 分组含未归属与目标前 40 字、等你处理同公告栏的总数与最早等待时长、今日日程同日历的 `schedules {}` 今日计数与最近一条、小镇新闻按账本 `byDay` 累计差集的新解锁项目与逐日重算心数的新解锁心，usage 不可用隐藏心、项目表空或无账本隐藏项目）；`draw-town` 经可选 `mailboxUnread` 在社区告示牌之后、好感装饰之前画 `town-mailbox` / `town-mailbox-flag`，缺省逐字节不变；小镇全景热区 kind / id `mailbox`（动作 `open-mailbox`，化身相邻提示「查看小镇日报」同源，不改导航）；浮层 `DailyNewsPanel`（role=dialog、四栏带可读名称、最近 7 天日期按钮 `aria-pressed`、回看只两栏并注记、loading / disabled / unsupported / error 隐藏今日日程，可聚焦元素只有关闭与 7 个日期按钮，只读宿主零写端点调用，中英双语）；已读键 `dsh.pixel.dailyNewsRead.<hostId>`={version:1, day}（打开即写、跨日 / 换主机 / 版本不符重新未读、离线不亮旗、写入抛错静默、只存版本与日期），静态签名 `staticSignature` 加入 `mailbox:flag` 或 `mailbox:none` 段；任务目标与日程标题不写 localStorage / 日志 / 诊断 / 离线 sqlite；追加 2 片透明底 `town-mailbox` / `town-mailbox-flag` 瓦片（只用既有固定槽位），定稿共 111 片，既有 109 片零漂移；不改布局 / Scene / golden / Android，Android 缺口留在 `android-pixel-parity` 的 `android-pixel-farm-growth` |
