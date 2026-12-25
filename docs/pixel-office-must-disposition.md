# 像素办公室：既有 MUST 逐条处置表

本表是像素办公室与经典界面对等的判定基准（tech 标准 `pixel-office-exceptions` 的 `must-disposition-table`）。它登记 `specs/windows-app.yaml`、`specs/macos-app.yaml` 与 `specs/android-dsbot.yaml` 里每一条 MUST 在像素办公室下的处置。依据是 `docs/pixel-office-design.md` §1、§3.2、§3.3 与需求方 2026-12-10 确认的规则：v1 全量对等，漏项不作豁免。

2026-12-12 改向（变更 `pixel-retarget-specs`，设计文档修订 4）：Electron 像素版（DSH Office）是唯一的桌面像素载体，Windows 与 macOS 原生只保留经典界面，Android 保留设置开关双界面。对等基线随之改为：Electron 像素版对 `specs/windows-app.yaml`（Windows 原生经典版）对等，Android 像素办公室对同平台经典界面（`specs/android-dsbot.yaml`）对等，移植的行为基线是 Electron 像素版。windows-app 一节新增「Electron 像素版」列逐行登记承接方式与承接变更；原「处置」列记录的是已不再交付的 Windows 原生像素版处置，留作对照。macos-app 一节只作历史记录。

## 处置口径

| 处置 | 含义 |
|---|---|
| 保留 | 要求在像素办公室下按原文适用。两套界面共享的实现（会话、网络、启动、窗口、设置页）也记为保留，像素办公室不改变它并保留进入它的入口 |
| 等价替代 | 要求的能力由像素办公室的等价入口承载，说明栏写明等价入口；被替代的只是入口或视觉常量 |
| 显式豁免 | 要求的一部分对像素办公室不适用，只限三条例外：① 键盘遍历像素场景内的房间与小人，② 不为 DS-Bot 0.4.3 及更早远端实现旧形态，③ 像素场景色板不随明暗。每条豁免都经原规格的 MODIFIED delta 登记，说明栏写明豁免范围与落点 |
| 冲突 | Android 经典界面的表述与对等基线（`specs/windows-app.yaml` 与 Electron 像素版的行为）不一致；像素办公室按该基线实现，并经原规格的 MODIFIED delta 登记 |

Electron 像素版列的取值：「既有规格」指沿用 Electron 已有规格（如 `window-state`、`single-instance`、`session-auth`）；「对等实现」指在 Electron 像素版中按原要求实现，写明承接变更；「等价替代」与「显式豁免」含义同上表；「本地自建」指原本由远程网页承载、改向后在 Electron 本地重建的管理与设置能力（里程碑 electron-office-manage 与 electron-office-about-update）；「不适用」指只属于 Windows 原生的要求，写明去向。

维护规则：像素办公室的新增需求先在本表落行再实现；规格增删 MUST 时同步更新本表。新发现的豁免或冲突先立原规格的 delta，再更新对应的行——新立或修订 tech 标准不得改写既有规格。

## 汇总

| 规格 | MUST 数 | 保留 | 等价替代 | 显式豁免 | 冲突 |
|---|---|---|---|---|---|
| windows-app | 49 | 35 | 11 | 3 | 0 |
| macos-app | 42 | 24 | 16 | 2 | 0 |
| android-dsbot | 97 | 54 | 34 | 8 | 1 |
| 合计 | 188 | 113 | 61 | 13 | 1 |

windows-app 一节「Electron 像素版」列的取值计数（49 条）：对等实现 22、本地自建 13、等价替代 6、既有规格 4、显式豁免 3、不适用 1。上表的保留、等价替代、显式豁免与冲突计数是改向前的处置，Windows 与 macOS 两行只作对照。

显式豁免与冲突对应的原规格 delta（由变更 `pixel-specs-and-tech` 登记，每条追加一个条款与一个新场景，原文与原场景保留）：

- windows-app：`windows-commands-a11y-and-l10n`（①）、`windows-design-tokens-and-team-palette`（③）、`windows-chat-status-bars`（②）——Windows 原生不再交付像素办公室，这三条的像素条款与场景由变更 `windows-pixel-retire` 撤回；表中这三行的 Electron 列豁免改由规格 `pixel-office` 承载
- macos-app：`macos-l10n-and-a11y`（①）、`macos-prefs-apply`（③）——macOS 原生不再交付像素办公室，这两条的像素条款与场景由变更 `pixel-retarget-specs` 撤回
- android-dsbot：`a11y-baseline`（①）、`team-prefs` 与 `phone-appearance`（③）、`capability-handshake`、`staged-attachments-043`、`chat-task-bar`、`bot-task-detail`、`inbox-and-notices-043`（②）、`needs-you-summary`（冲突）

像素办公室自身的行为要求见规格 `pixel-office`。下表「说明」中的 § 指设计文档的章节。

## pixel-office 新增需求登记

像素办公室自身新增的 MUST 先在此登记再实现；行为要求以规格 `pixel-office` 为准。

| 需求 id | 标题 | 承接变更 | 说明 |
|---|---|---|---|
| `pixel-office-animation-clock` | 常驻低频动画时钟：状态帧轮播、格间平滑位移与完成打勾消退 | `electron-office-animation-clock` | 页面可见期间以 150 毫秒一拍的常驻动画时钟驱动状态帧轮播、格间平滑位移与完成打勾消退；没有任何可见动画需要推进时不重绘，窗口隐藏即停。Android 像素办公室暂无对应能力，缺口由里程碑 `android-pixel-parity` 对齐 |
| `pixel-office-camera` | 镜头取景：小镇全景整镇 / 广场 / 街区居中、进入建筑推近、返回拉远、拖拽与滚轮平移、整数倍缩放 | `electron-office-camera` | 镜头是渲染层表现、不改场景计算；建筑内部镜头为右侧浮动列让位（对话框展开时建筑包围盒在对话框左侧的可用区域居中，收起回整块主区域取景，过渡一次、减少动态效果或 quiet 直接切；`electron-office-fullscreen-scene`，修订 17）；Android 像素办公室暂无对应镜头能力，缺口由里程碑 `android-pixel-parity` 对齐 |
| `pixel-office-pixel-font` | 像素页入库像素字体与按设备像素比换算的 12 设备像素整数倍字号 | `electron-office-pixel-font` | 字体为 Fusion Pixel 12px 比例模式 zh_hans，字号为 12 设备像素整数倍且按设备像素比换算 CSS 字号、缺字回退系统字体、OFL-1.1 许可证随包；本变更替代 pixel-office-assets 里 pixel-font「不入库像素字体」的决定；Android 像素办公室暂无对应能力，缺口由里程碑 `android-pixel-parity` 对齐 |
| `pixel-office-hud-skin` | 像素外壳主题跟随、状态灯、像素图标按钮、九宫格皮肤与面包屑通用名称回退 | `electron-office-hud-skin` | HUD、聊天面板、卡片与对话框跟随团队主题、强调色与本机外观，在线连接状态收成顶栏像素状态灯，顶栏改像素图标按钮，面板卡片套像素九宫格边框与像素滚动条，面包屑与列表缺名显示通用名称（小镇全景 / 街区 / 房间）；Android 像素办公室暂无对应能力，缺口由里程碑 `android-pixel-parity` 对齐 |
| `pixel-office-scene-furniture` | 装饰家具的画面映射：七种家具瓦片按确定性摆放规则画在瓦片层之上、小人层之下 | `electron-office-scene-furniture` | 处置为保留；家具瓦片本身不承载信息、不新增可点元素，其点击入口见 `pixel-office-scene-hit-targets`，建筑内白板 / 便签墙 / 目标条 / 显示器上的只读信息面板见 `pixel-office-inworld-info`（`electron-office-inworld-info`，设计文档修订 18）；房间与开放工位区绘制工位桌、显示器、白板、便签墙、目标条、沙发、绿植，不改场景规格、可走性与 golden；Android 像素办公室当前只画五种家具且摆放有差异：工位桌与显示器在 seat.y-1 同格叠放，Electron 改为座位正下方一格画工位桌、桌右侧一格画显示器（对齐原型），缺口由里程碑 `android-pixel-parity` 对齐 |
| `pixel-office-inworld-info` | 建筑内部场景内只读信息面板：白板任务卡、便签墙待办、目标条阶段进度、显示器工具名 | `electron-office-inworld-info` | 处置为保留；建筑内部取景下把白板、便签墙、目标条与显示器扩展为只读信息小面板，显示的数据与点击打开的完整面板一致（白板开放任务卡按 startedAt 升序最多 3 条并标溢出数、便签墙待办未完成在前按 createdAt 升序最多 4 条并标溢出数、目标条群目标标题与已完成 / 总阶段数及当前阶段、显示器工位 Bot 的工具名且 `work.rooms` 房间条目优先于 `work.bots`）；面板图形画进位图缓冲（瓦片与家具之上、小人之下，只取图集既有调色板槽位），文字经 DOM 叠层显示并位于气泡与名字标签之下，与小人身体框或状态图标相交时只留图形，镜头 CSS 倍数小于 3 时只显示摘要单行；只读、不拦截指针、不新增 Tab 顺序，字段缺失 / 空集合 / 畸形不显示对应面板且不报错，家具被省略时不显示对应面板，小镇全景与 Bot 私聊不显示任何信息面板与进度像素，文案经 I18n 双语、数据不翻译，文本只在内存流转；Android 像素办公室暂无对应能力，缺口由里程碑 `android-pixel-parity` 的 `android-pixel-building` 对齐 |
| `pixel-office-scene-hit-targets` | 场景可点对象的等价入口：透明可聚焦热区、悬停高亮与键盘空间顺序 | `electron-office-scene-hit-targets` | 场景可点热区（小镇全景里每栋建筑一个、建筑内部里小人与四类对象各一个）为既有建筑列表/成员列表与对话框页签/房间对象入口的等价入口，处置为保留；默认取景下房间内全部热区不被对话框与审批浮层遮挡且可点击命中，点小人热区打开聊天对话框并强制展开（`electron-office-fullscreen-scene`，修订 17）；热区可 Tab 聚焦、带 I18n 双语可读名称与可见焦点框，不扩大 keyboard-scene-traversal-exemption 豁免；Android 像素办公室暂无对应可聚焦热区与键盘遍历能力，缺口由里程碑 `android-pixel-parity` 对齐 |
| `pixel-office-sound-engine` | 音效引擎：单例 AudioContext、八类事件与提醒映射、设置页静音与音量持久化 | `electron-office-sound-engine` | 处置为保留；脚步、进入房间、任务完成、收到提问或审批、发送失败五类必需音效与界面点击/悬停音全部代码合成 8-bit、单例复用，静音与音量（0–100 默认 70）放设置页偏好页签并用本机 localStorage 持久化（静音全局、不按主机隔离、顶栏按钮保留同步），静音、音量 0 或窗口隐藏不发声，每个音效有视觉提示且文案经 I18n；Android 像素办公室暂无对等音效引擎与设置页静音/音量持久化能力，缺口由里程碑 `android-pixel-parity` 对齐 |
| `pixel-office-speech-bubbles` | 房间内部 DOM 名字标签与说话气泡：文本优先级、可读名称与隐私 | `electron-office-speech-bubbles` | 处置为保留；房间内部以 DOM 叠层显示名字标签与说话气泡，文本优先级与空白底板、像素皮肤与像素字体、双语可读名称，文本只在内存流转；小镇全景/私聊不出气泡、不拦截指针；Android 像素办公室暂无对等房间内 DOM 气泡与名字标签能力，缺口由里程碑 `android-pixel-parity` 对齐 |
| `pixel-office-chat-dialog-toggle` | 聊天对话框：场景铺满主区域、可收起对话框、按 targetId 记忆、快捷键与主动打开强制展开、标题头像与回退 | `electron-office-fullscreen-scene` | 处置为保留；建筑内部没有固定聊天侧栏，聊天是浮在右侧的可收起对话框，收起状态按 targetId 记 localStorage 且默认展开，Ctrl/Cmd+Shift+D / 顶栏气泡按钮 / 对话框收起按钮切换，主动打开聊天强制展开并清除收起记忆，待处理审批浮层停在右侧列顶不随收起隐藏，头像 data:image 直接显示、imageRef 经 avatar 端点取图、失败回退像素小人头部帧；Android 像素办公室暂无对应能力，缺口由里程碑 `android-pixel-parity` 对齐 |
| `pixel-office-ambient-actors` | 小镇全景长椅与环境生物：四类生物、确定性巡游、让行让位、纯装饰 | `electron-office-ambient-actors` | 处置为保留；广场开放区底行画长椅，广场有猫与鸟、每个含房间的街区按「狗、蝴蝶」循环各一只，锚点 / 允许地形与半径（猫广场开放区半径 2、鸟草地半径 2，以各自锚点为中心）/ 每 20 tick 一步的哈希方向 / 让行与让位全部写进场景规格 ambient 分区，由场景纯逻辑在 Bot 与 Agent 结算后结算；生物是纯装饰，不进 DOM、不生成热区、不进占用表、不参与 Bot 结算；画在建筑与村民之下，原色不随昼夜变化，蝴蝶只在春夏显示，减少动态效果或 quiet 取静态首帧，静态画面签名含生物（只有生物换格也重绘一帧）；长椅与生物帧只用既有调色板槽位，不新增令牌；Android 像素办公室暂无环境生物与长椅，缺口由里程碑 `android-pixel-parity` 的 `android-pixel-avatar` 对齐 |
| `pixel-office-player-avatar` | 玩家化身：本机种子派生的固定专属造型、点击寻路与键盘单步操控、相邻格交互通用机制、按主机隔离的本机持久化 | `electron-office-player-avatar` | 化身只存在渲染层（不进 Scene / encodeScene，golden 零差异）：`derivation.avatar` 固定 `main` 服装、无道具、种子只存本机 localStorage；画布短按按既有 A* 寻路、方向键 / WASD 单步、门格进出建筑；相邻格交互为通用登记机制（当前取景可见的村民登记为可交互物、确定性选择一项、非聚焦提示条 + Enter 确认）；位置按 harness 主机键隔离存在 `userData/pixel-avatar.json`，IPC 沿用发送方与严格参数校验；输入只在化身画在当前取景里时生效。Android 像素办公室暂无对应能力，缺口由里程碑 `android-pixel-parity` 的 `android-pixel-avatar` 对齐 |
| `pixel-office-actor-interaction` | 村民互动与朝向：朝向优先级、同建筑发言转向、新委派转向、等你处理的举手格、化身同房间举手朝向覆盖与完成态动效 | `electron-office-actor-interaction` | 处置为保留；场景规格 `interaction` 分区四条规则（`interaction-facing-priority`、`interaction-speaking-turn`、`interaction-delegation-turn`、`interaction-waiting-raise`）写死唯一取值并由实现做支持取值断言；朝向与位置变化进入 Scene 与 encodeScene，SceneBot 增 `delegationStartedAt`（14 字段）；举手格复用 `states-idle-stroll` 的家具格规则，不改状态判定、优先级、数据源与寻路 / 冲突 / 串门语义；举手朝向覆盖与完成粒子只在渲染层、不改格子与快照，粒子只用既有 `status.done` 槽位，不新增文案、DOM、热区、资产、色值或令牌；「被 @ 时转身」首版不做；九份既有快照由参考实现重冻并新增 `rule-actor-interaction` 夹具。Android 像素办公室暂无对应能力，缺口由里程碑 `android-pixel-parity` 的 `android-pixel-avatar` details ② 对齐 |
| `pixel-office-bulletin-board` | 小镇公告栏：广场顶行居中两格的空白 / 贴纸张公告板、可聚焦热区与化身相邻提示、与「需要你」同源的纸条浮层与同一作答卡 | `pixel-town-bulletin-board` | 处置为保留；只在渲染层与 HUD 叠层实现（不改布局、可走性、寻路、场景输出与 golden）：两格各一片 16×16 透明底瓦片，只用既有固定色槽，参与昼夜预混合；热区沿用场景热区的裁剪与空间排序，化身相邻复用通用交互物登记（与绘制、热区同一全景判定，含 Bot 私聊仍画全景）；浮层复用像素面板，纸条与「需要你」共用同一选择器、计数、排序与跳转处理（条目只补展示用 botId），点纸条打开相同作答卡、不做本地乐观改写；只读宿主仍可查看并提示「此 DSH 为只读」，纸条照常跳转，作答卡内的写入口由既有审批停靠区的只读逻辑禁用；密钥请求摘要只显示请求名；新增文案经 I18n、English 无未本地化中文；公告栏待处理状态进静态画面签名。Android 像素办公室暂无公告栏，缺口由里程碑 `android-pixel-parity` 的 `android-pixel-avatar` details ③ 对齐 |
| `pixel-office-town-calendar` | 小镇日历：广场顶行最右一格的日历牌瓦片、可聚焦热区与化身相邻提示、只读 schedules 的日历浮层（月 / 日视图、按村民或建筑过滤、既有规则文案与降级）、点日程跳设置目标行 | `pixel-town-calendar` | 处置为保留；只在渲染层与 HUD 叠层实现（不改布局、可走性、寻路、场景输出与 golden）：单片 16×16 透明底瓦片，只用既有固定色槽，参与昼夜预混合，不画在建筑内部；热区沿用场景热区的裁剪与空间排序，化身相邻复用通用交互物登记（与公告栏同在全景判定下）；浮层复用像素面板，只调用既有只读端点 `schedules {}` 并沿用像素页既有读视图，按 available:false / bot/not-found / 其它失败降级，prompt 不读取不显示不记录，不调用任何写端点；「有日程」以任务 scheduledAt 的本地日期为准、不展开重复规则（经 Chief 拍板选 A），时间规则与中英文案自 Android core Schedules.kt 移植为渲染层纯函数、注入 now 与时区；点日程跳到既有设置面板「集成与用量 → 定时日程」并聚焦目标行，新建 / 暂停 / 删除仍只在定时任务面板；只读宿主仍可查看与跳转，写控件由既有只读逻辑禁用；新增文案经 I18n、English 无未本地化中文，日历牌瓦片恒定不进静态画面签名。Android 像素办公室暂无日历，缺口已在里程碑 `android-pixel-parity` 的 `android-pixel-avatar` details ③ 登记 |
| `pixel-office-farm-crops` | 农场作物模型：群任务五态按时长分档、群目标阶段比例四档果树、私聊任务菜园的纯逻辑映射，以及跨端对齐夹具 | `pixel-town-crop-model` | 处置为保留；只在渲染层纯逻辑 `src/renderer/pixel/farm-crops.ts` 实现（不进 `src/main/scene` / `encodeScene`，不改场景规格与 golden）：有效开始时间 startedAt→createdAt→now 回退、有效更新时间 updatedAt→有效开始时间回退；active 不足 1 小时幼苗 / 1–6 小时发芽 / 6 小时及以上大株，review 结穗带问号、blocked 发黄带水滴、done 成熟、cancelled 枯萎并在 24 小时后消失，缺失或未知状态按 active；私聊任务（不带 roomId 的 `bots[].tasks[]`）种在农舍旁菜园，带 roomId 的属于群；种类由 id 的 FNV-1a 在固定表 [wheat, carrot, tomato, corn, pumpkin, radish] 里选取；果树按阶段比例分 sapling / leafy / blossom / fruiting 四档并输出独立的 complete；排序按有效开始时间再按 id。只输出 11 个 labelKey（farmCropSeedling 等 7 个、farmTreeSapling 等 4 个），中英文案由 `pixel-town-farm-map` 补进 I18n，模块无中文字面量；任务正文不进输出 / 日志 / 诊断。夹具 `testdata/pixel-office/farm/cases.json` 与 `expected.json`（键序码点升序）由 `scripts/pixel-scene.mts` 的 `checkFarmFixtures` 做结构校验、参考实现逐例对比；模块登记进 `scripts/pixel-reachability.mts` 的 `PENDING_WIRING`，`pixel-town-farm-map` 接线时删除。Android 缺口已在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth` 登记 |
| `pixel-office-farm-map` | 农场地图：独立农场视图、入口路牌、按建筑顺序的分垄与瓦片、农场 DOM 与只读私聊任务卡 | `pixel-town-farm-map` | 处置为保留；只在渲染层实现（`farm-map.ts` 布局纯逻辑、`draw-farm.ts` 绘制纯逻辑、`PixelShell` 独立 `farmView`），不进 `src/main/scene` / `encodeScene`，不改场景规格、小镇布局、可走性、寻路与 golden，不改 Android / `DesignTokens.kt`。入口：小镇主路行最东格的 `town-farm-sign` 路牌瓦片与 `farm-sign` 热区，以及总览列表始终提供的 `open-farm` 按钮；分垄按 `townBlockOrder` 街区顺序加街区内 roomId 码点升序，固定农舍 / 出货箱 / 私聊菜园，长垄撑宽地图；瓦片 6 种作物 × 5 形态加通用发黄 / 枯萎、果树四档，标记在缓冲里内联 8×8 点阵（问号取 `status.waiting`、水滴取 `status.error`）；DOM 有 `farm-crop-list` / `farm-crop-item` / `farm-garden` / `farm-empty` / `farm-plot-sign` 与作物热区，不显示计数 / 百分比 / 数量 / 产出；群垄作物打开既有 `RoomObjectsPanel` 的 board 页签并经 `focusTaskId` 聚焦任务行；私聊菜园作物打开只读私聊任务卡（原始时间、缺字段占位不回退 now、「打开私聊」走 openChatTarget、无正文无写调用、Esc 焦点回触发作物）；界面文案中英双语；进入农场后不渲染小镇画布与热区，小镇化身不处理方向键 / Enter / 提示条；收获与出货箱作为本条目的扩展见下一行（`pixel-town-harvest`）。可达性：三个模块均由 `PixelShell` 引用，`PENDING_WIRING` 已清空。Android 像素办公室尚无农场视图，缺口登记在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth` |
| `pixel-office-farm-map`（收获扩展） | 收获与出货箱：走道行距布局（每垄两行、空田在垄与走道后）、农场独立化身（出生 (1,2) 朝下、方向键 / WASD 逐格移动、相邻提示与 Enter、不读写 `pixel-avatar.json`）、画布收获子热区 `farm-harvest-hit` 与列表收获按钮 `farm-harvest-btn`、本机已收获标记（`userData/pixel-harvest.json` 按 hostKey 隔离、只存 id 与 updatedAt、30 天淘汰、`pixel:harvest-get` / `pixel:harvest-mark`、preload 封闭清单 21→23 并经 delta-tech 同步）、3 天自动入箱与隐藏（土垄保留）、出货箱面板 `farm-bin-panel` 今天 / 昨天按种类计数且不显示金额（农场无计数条款的唯一例外、计数只由任务数据推导）、`harvest` 音效、减少动态效果直接消失、只读宿主可收获且零远端调用、清除本机标记恢复未自动入箱的作物 | `pixel-town-harvest` | 处置为保留；不新增瓦片 / 令牌 / Android（§7.4 仍定稿共 97 片），不改场景规格 / golden / testdata 夹具。Android 缺口仍在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth` |
| `pixel-office-town-growth` | 本机成长账本：done 任务按 id 去重与 usage 每 Bot 往来日合并为 totalCompleted / byBot(completed, interactionDays) / byDay，本机按主机缓存已见完成条目，远端清理后仍计入 | `pixel-town-ledger` | 处置为保留；纯逻辑在 `src/renderer/pixel/town-ledger.ts`（设计文档 §5.9，修订 28）：来源为 `rooms[].tasks` 的 done 任务（updatedAt 按注入时区折算本地日）与既有只读 `pixel:call` 的 `usage`（请求只带 timeZone；失败 / bot/not-found / 畸形降级只按完成任务计）；公式版本 1，版本不符或缓存损坏整体重算，删除缓存重算只会少不会多；localStorage 键 `dsh.pixel.townLedger.<hostId>`，hostId 为 hostKey 的 SHA-256 不含 URL 明文，preload 仍恰 23 接口无新 IPC；缓存只存 id / botId / roomId / 计数 / 日期与版本，不存任务正文 / cookie / 令牌；`PixelShell` 无界面接线、无文案。Android 缺口登记在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth` |
| `pixel-office-town-growth` | 小镇发展（小镇发展扩展）：项目表基准六项（广场喷泉 10 / 主路石板 30 / 点亮路灯 60 / 广场花坛 100 / 金色招牌 150 / 镇口拱门 250）按账本累计数解锁并画进小镇；社区告示牌热区与浮层显示总数 / 已完成 / 下一个项目进度；首解锁烟花与按主机已庆祝键 | `pixel-town-development` | 处置为保留；项目表 `assets/pixel/town-projects.json` 经 public 软链并行加载并在缺失 / 畸形时降级为空表；六条位置规则（plaza-bottom-center / main-road-row / lamp-cells / plaza-bottom-corners / building-sign-rows / main-road-entry）与冲突省略（广场格已被公告栏 / 日历牌 / 长椅 / 开放工位 / 先解锁的喷泉占住则整条省略、不挪位），同格后者叠画在前者之上、透明处露出前者；7 片透明底瓦片只用既有固定槽位、定稿共 104 片且既有 97 片零漂移；纯逻辑在 `src/renderer/pixel/town-development.ts`，告示热区 `project-board`（动作 `open-projects`，与化身相邻提示同源）、浮层 `TownProjectsPanel`（焦点进入与回焦沿用面板通用机制）、烟花 `town-fireworks` 与已庆祝键 `dsh.pixel.townCelebrated.<hostId>`（只存 id；重启不重播、清除重播一次、减少动态效果不播但仍标记）均在渲染层；只读宿主零写端点调用、中英双语无障碍（设计文档 §5.10，修订 29）；不改布局 / Scene / golden，Android 缺口留在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth` |
| `pixel-office-town-growth`（村民好感度扩展） | 村民好感度：每个 Bot 按本机账本推算 0–10 颗心（每任务 2 点、每往来日 1 点、每 10 点 1 心、封顶 10 心、不衰减不扣减），成员面板的村民名片与 Bot 私聊对话框标题区显示心数，固定家工位旁按心数档位累计出现装饰 | `pixel-town-friendship` | 处置为保留；纯逻辑在 `src/renderer/pixel/town-friendship.ts`，只读账本 `byBot`、不另存状态；成员名片 `member-card`（共享组件 `FriendshipHearts`：心形图标 + n/10 可见文字与可读名称）带「一起完成的任务」「来往天数」两行与「数值来自本机推算」说明，原成员按钮不变，不新增可聚焦元素；Bot 私聊标题区 `chat-hearts` 只在私聊显示（群聊不显示单人心数）；工位旁五档装饰（2 心绿植 / 4 心相框 / 6 心台灯 / 8 心奖杯 / 10 心地毯，偏移 (0,+2) / (+1,+2) / (0,+3) / (+1,+3) / (0,0)）只按固定家工位绑定（房间 `RoomBox.seats`、开放区 `model.openMembers` → `openAreaSeat`），Bot 被委派时仍留在家工位旁、出界档位省略；5 片透明底 `friend-*` 瓦片只用既有固定槽位、定稿共 109 片且既有 104 片零漂移；房间 `draw-floor` 2a' 层与开放区 `draw-town`（告示牌后、环境生物前）经可选 `friendship` 入参绘制，无输入逐字节不变；心数只取主机归属一致的账本快照（切换主机不串账），静态签名含 `friendshipKey`；不新增 IPC / preload / 端点 / 写调用，只读宿主零写端点调用，中英双语无障碍（设计文档 §5.11，修订 30）；不改布局 / Scene / golden，Android 缺口留在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth` |
| `pixel-office-town-growth`（日报与信箱扩展） | 小镇日报与广场信箱：广场顶行倒数第二格的信箱瓦片（未读红旗）、单格可聚焦热区与化身相邻提示；日报浮层的最近 7 天与四栏（昨日收成 / 等你处理 / 今日日程 / 小镇新闻）、回看两栏；按主机记录的已读日期 | `pixel-town-daily-news` | 处置为保留；只在渲染层实现（纯逻辑 `src/renderer/pixel/town-daily-news.ts`、浮层 `DailyNewsPanel`、`draw-town` 可选 `mailboxUnread`），不进 `src/main/scene` / `encodeScene`，不改场景规格、布局、可走性、寻路与 golden。日界按本机 IANA 时区 0 点与日键 `YYYY-MM-DD`，最近 7 天 = 今天与前 6 天；四栏：昨日收成按 `botId` 分组（含未归属、目标前 40 字、缺失 goal 只计数量），等你处理与公告栏同一 `buildNeedsYou` 的总数与最早等待时长（无时间戳不显示时长），今日日程与日历同源只读 `schedules {}` 的今日计数与最近一条（loading / disabled / unsupported / error 隐藏），小镇新闻为账本 `byDay` 累计差集的新解锁项目与逐日重算心数的新解锁心（usage 不可用隐藏心、项目表空或无账本隐藏项目、两者皆无隐藏整栏）；回看其它日期只显示昨日收成与小镇新闻两栏并注记，重算自账本、不另存正文。信箱：2 片透明底 `town-mailbox` / `town-mailbox-flag` 瓦片只用既有固定槽位、定稿共 111 片且既有 109 片零漂移，参与昼夜预混合，缺开放区或与公告栏 / 日历牌 / 社区告示牌冲突时省略；热区 `mailbox`（动作 `open-mailbox`，与化身相邻提示「查看小镇日报」同源）；已读键 `dsh.pixel.dailyNewsRead.<hostId>`={version:1, day}（打开即写、跨日 / 换主机 / 版本不符重新未读、离线或无主机标识不亮旗、写入抛错静默，只存版本与日期），静态签名含 `mailbox:flag` 或 `mailbox:none` 段；任务目标与日程标题只在界面显示、不写 localStorage / 日志 / 诊断 / 离线 sqlite；不新增 IPC / preload / 端点 / 写调用，只读宿主照常查看且零写端点调用，中英双语无障碍（role=dialog、四栏可读名称、日期按钮 `aria-pressed`、可聚焦元素只有关闭与日期按钮）（设计文档 §5.12，修订 31）；不改布局 / Scene / golden，Android 缺口留在里程碑 `android-pixel-parity` 的 `android-pixel-farm-growth` |

## windows-app

| 需求 | 内容 | 处置（原 Windows 原生像素版） | Electron 像素版 | 说明 |
|---|---|---|---|---|
| `session-establish-and-persist` | 带 token 地址一次建会话并 DPAPI 加密持久化 | 保留 | 既有规格：沿用 Electron 的 session-auth（launch-token 换 cookie、跨重启保持），主进程持有会话；electron-office-connect 接入 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `origin-scoped-transport-and-headers` | 系统网络栈直连、同源限定、不带跨站标记头 | 保留 | 对等实现：主进程直连、同源限定、不带跨站标记头（auth-cookie-and-host）；electron-office-connect | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `session-expired-reauth` | 401 或缺 cookie 时显示本地重新认证页并免重启恢复 | 保留 | 对等实现：401 判会话失效并走 session-auth 的重新认证；electron-office-connect | 保留：§6.4：会话失效走既有重新认证流程，共享连接层行为不变 |
| `connection-error-page` | 连接失败按原因分类错误页、离线缓存转离线查看与 tailnet 提示 | 保留 | 对等实现：错误按原因分类提示由 electron-office-connect 承接（沿用 load-failure 的分类口径），转离线查看由 electron-office-offline 承接 | 保留：§6.4 与 §10：错误页与离线查看复用既有行为 |
| `forbidden-host-hint` | 403 时显示 trusted-host 配置提示页 | 保留 | 对等实现：403 判 Host 或 Origin 被拒并给本地提示；electron-office-connect | 保留：§6.4：Host/Origin 被拒提示不可达，复用本地提示页 |
| `feed-status-and-lifecycle` | feed SSE 订阅、轮换续传与指数退避重连 | 保留 | 对等实现：主进程 feed 订阅、续传与退避（上限 60s）由 electron-office-connect 承接，状态条由 electron-office-readonly-shell 呈现 | 保留：§1：共享同一 harness 会话与 feed 订阅，切换不重连不闪断；状态条在像素办公室保留 |
| `version-banner` | 连接时 update-check 与基准比对显示可关闭版本提示条 | 保留 | 对等实现：update-check 与版本提示；electron-office-connect | 保留：§3.1 version-baseline-and-degrade 对齐：仍做 update-check 与版本提示（§3.2 例外2 的处理方式） |
| `first-run-setup-and-live-validation` | 首次设置页实时校验并原子保存干净地址 | 保留 | 既有规格：沿用 Electron 的 first-run-setup 与 harness-url-config；electron-office-cutover 起从旧配置只读导入 harness URL | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `in-app-settings-page` | 应用内设置页展示地址/状态/关于并免重启生效 | 保留 | 本地自建：设置窗口沿用 Electron 的 settings-window，DS-Bot 设置分节由 electron-office-settings-prefs 自建 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `electron-config-readonly-migration` | 只读扫描迁移 Electron 配置并进入重新认证 | 保留 | 不适用：本条是 Windows 原生读取 Electron 旧配置；DSH Office 自身的旧配置只读导入由 electron-office-cutover 承接 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `windows-three-column-shell` | Mica 三栏外壳：侧栏/聊天区/详情面板与顶部状态条 | 等价替代 | 等价替代：两级导航（小镇全景→建筑内部）与房间内右侧聊天面板（electron-office-readonly-shell、electron-office-chat-core） | 等价入口：像素办公室两级导航（小镇全景→建筑内部）+ 房间内右侧固定聊天面板 + 顶部状态条与版本提示条（§1 房间布局、§6.1）（§6.1 两级导航替换经典三栏；顶部状态条/版本条常驻保留） |
| `windows-commands-and-shortcuts` | F5/Ctrl+R 重新加载、Ctrl+, 设置与关于对话框等命令 | 等价替代 | 等价替代：快捷键等价入口与映射表；electron-office-readonly-shell | 等价入口：既有命令与快捷键经映射表在像素办公室下给出等价入口，快捷键、工具提示与一览保持可用（§6.5）（§6.5：命令到像素办公室入口的映射表在 spec 定稿） |
| `windows-window-state-memory` | 窗口位置尺寸与侧栏/详情状态原子保存恢复 | 保留 | 既有规格：沿用 Electron 的 window-state | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `windows-single-instance` | 单实例运行，二次启动重定向并激活已有窗口 | 保留 | 既有规格：沿用 Electron 的 single-instance | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `windows-team-sidebar-and-read-state` | 侧栏按分组渲染条目与本机未读已读按主机持久化 | 等价替代 | 等价替代：小镇全景的街区与建筑列表、房间列表与成员列表，未读已读按主机隔离持久化；electron-office-readonly-shell | 等价入口：小镇全景的街区与建筑列表/房间列表/成员列表承载条目信息与等待角标；未读已读沿用 read-state.json 按 harness 主机隔离持久化（§6.5）（§3.1 对齐条目；§6.5 未读已读等价入口） |
| `windows-sidebar-search-and-needs-you` | Ctrl+K 搜索筛选与「需要你」汇总入口跳转 | 等价替代 | 等价替代：像素办公室搜索与「需要你」汇总；electron-office-readonly-shell，离线消息搜索由 electron-office-offline 承接 | 等价入口：像素办公室搜索（Ctrl+K 聚焦，按名称/预览摘要/角色筛选房间与 Bot）与「需要你」汇总入口（Ctrl+1，按类型分节列出并可跳转）（§6.5）（§6.5 外壳能力等价；§3.1 对齐条目） |
| `windows-in-app-notice-banner` | 白名单提醒顶部横幅可跳转、开关持久化 | 等价替代 | 等价替代：顶部提醒横幅；electron-office-readonly-shell | 等价入口：像素办公室顶部等价提醒横幅：开关与持久化沿用既有偏好，可跳转对应聊天（§6.5）（§6.5：应用内提醒横幅保留等价入口） |
| `windows-bot-chat-render-and-stream` | Markdown 原生渲染、流式追加与回到最新 | 保留 | 对等实现：像素聊天面板；electron-office-chat-core（流式与回到最新）、electron-office-chat-rich（Markdown 富渲染） | 保留：§1 聊天 v1 全量对等；§6.2 像素聊天组件承载 |
| `windows-bot-chat-outbox-retry` | 发送箱三态管理、手动重试一次与两轮对账 | 保留 | 对等实现：chat-outbox 发送语义；electron-office-chat-core | 保留：§3.1 chat-outbox 语义沿用；§4.4 写操作纪律（从不自动重发） |
| `windows-bot-chat-controls-and-cache` | 分页/停止/恢复/分段/统计/Bot 间消息与内存缓存 | 保留 | 对等实现：分页、分段、运行统计与 Bot 间消息由 electron-office-chat-core 承接，停止与恢复由 electron-office-write-approvals 承接 | 保留：§3.1 明确对齐：分段切换与新建分段、运行统计、Bot 间消息全部保留 |
| `windows-attachments-upload-and-send` | 附件选取/拖放/粘贴上传进度与单件重试 | 保留 | 对等实现：图片与附件收发；electron-office-chat-interaction | 保留：§1 发送图片与附件全量对等；M3c 承接 |
| `windows-files-download-and-reader` | 图片查看切换、512KiB 分块下载与长消息阅读全文 | 保留 | 对等实现：图片查看、512 KiB 分块下载与阅读全文；electron-office-chat-rich | 保留：§6.2：图片缩略/大图、文件分块下载与长消息阅读全文 |
| `windows-pending-dock-and-cards` | 待处理停靠区排序单展开与审批/提问/密钥/邮件卡作答 | 保留 | 对等实现：弹卡片直接作答（含密钥输入保护）；electron-office-write-approvals | 保留：§3.1 对齐；§6.3 像素办公室弹卡片直接作答（含密钥输入保护） |
| `windows-native-charts-and-sandbox-html` | show_view 图表原生绘制降级与沙箱 HTML 卡 WebView2 隔离 | 保留 | 对等实现：show_view 图表像素风绘制与降级由 electron-office-view-cards 承接；沙箱 HTML 卡在 Electron 隔离宿主中显示由 electron-office-chat-rich 承接 | 保留：§3.1：图表按数据绘制、超限/畸形降级只读摘要；沙箱 HTML 卡沿用隔离 WebView2 不重绘（§6.2） |
| `windows-group-chat-collaboration` | 群聊成员标识、@补全、引用摘要、群进度与停止操作 | 保留 | 对等实现：@提及与引用摘要由 electron-office-chat-interaction 承接，群进度与成员状态由 electron-office-room-objects 承接，停止由 electron-office-write-approvals 承接 | 保留：§3.1 群聊协作条目全部保留（含引用其他聊天摘要与群进度）；§6.2 v1 对等清单 |
| `windows-chat-status-bars` | 后台任务条、电脑操作请求条与模型失败修复卡 | 显式豁免 | 显式豁免（例外②，旧远端形态）：不提供后台任务条，落点为规格 pixel-office 的 pixel-office-degrade 与 tech pixel-office-exceptions 的 legacy-remote-forms-not-implemented；电脑操作请求条与模型失败修复卡由 electron-office-write-approvals 承接 | 豁免范围（例外②，旧远端形态）：像素办公室不提供后台任务条（后台任务会话已被上游退役）；电脑操作请求条与模型失败修复卡照常按字段显隐。落点：本变更 windows-app 的 MODIFIED delta |
| `windows-side-chat-and-btw` | Side chat 旁路（新建/提问/取消/关闭）与 btw 卡查看删除 | 保留 | 对等实现：Side chat 旁路与 btw 卡；electron-office-side-chat | 保留：§3.1/§6.6 对齐 windows-side-chat-and-btw；Windows 由独立变更 windows-pixel-side-chat 承接（2026-12-12 改向后取消，Electron 由 electron-office-side-chat 承接） |
| `windows-bot-and-group-management` | Bot 与群完整管理及聊天命令栏模型快速切换 | 等价替代 | 本地自建：Bot 与群管理、命令栏模型快速切换；electron-office-manage-bots | 等价入口：管理表单复用经典实现（共享会话、控制器与 core，§3.3 规则1），像素办公室经命令/快捷键映射与对象入口打开；聊天命令栏模型与思考强度快速切换在像素聊天面板给等价入口（§6.5）（§6.5 命令映射；§1 仅聊天/审批/看板面板像素风重写，管理表单不在重写清单） |
| `windows-agents-management` | 成员 Agent/DSH Agent/本地 Agent 管理与聊天 | 等价替代 | 本地自建：成员 Agent、DSH Agent 与本地 Agent 管理；electron-office-manage-agents。场景中的 Agent 小人按 pixel-office-floor-semantics 呈现 | 等价入口：成员 Agent 与本地 Agent 的管理入口经命令映射表进入，表单复用经典界面；DSH Agent 会话由像素聊天组件承载。设计文档与路线图未单列 Agent，按需求方「全量对等、漏项不作豁免」的规则登记为保留能力 |
| `windows-avatars-and-folders` | 头像库导入裁剪与服务器工作文件夹浏览选择 | 等价替代 | 本地自建：头像库与服务器工作文件夹选择；electron-office-manage-bots | 等价入口：头像库与工作文件夹选择经 Bot 与群管理的等价入口进入，表单复用经典界面；像素聊天面板内的成员头像沿用既有头像规则 |
| `windows-bot-browser-viewer` | Bot 浏览器快照轮询与接管/交还/停止 | 等价替代 | 本地自建：浏览器查看器（快照只在内存）由 electron-office-manage-browser 承接，浏览器交接卡由 electron-office-write-approvals 承接 | 等价入口：像素办公室浏览器交接卡（交还 done/skip，§6.3）+ 既有浏览器查看器窗口经成员列表/命令等价入口打开，交接卡「接管」直达保留（§6.3 浏览器交接：交还（done/skip）；查看器窗口复用） |
| `windows-im-schedules-and-usage` | 设置页 IM 接入、定时日程与用量矢量图表 | 保留 | 本地自建：IM 接入、定时日程与用量图表；electron-office-settings-integrations | 保留：设置页共享，像素办公室保留进入设置页的入口 |
| `windows-memory-management` | 记忆查看/提问/编辑/置顶/移动/遗忘/历史恢复 | 等价替代 | 本地自建：记忆面板；electron-office-manage-memory | 等价入口：记忆面板经成员列表与命令映射表进入，面板复用经典界面 |
| `windows-models-providers-043` | 设置页模型与服务商管理与 0.4.3 保存链路回退 | 保留 | 本地自建：模型与服务商、0.4.3 保存链路回退；electron-office-settings-models | 保留：设置页共享，像素办公室保留进入设置页的入口；模型失败修复卡的直达按钮在像素办公室的修复卡里照常提供 |
| `windows-capabilities-management` | 设置页能力库编辑、批准、删除与 Bot 挂载开关 | 保留 | 本地自建：能力库编辑、批准、删除与按 Bot 挂载；electron-office-settings-models | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `windows-prefs-sections-and-appearance` | 团队偏好读写、侧栏分组管理与本机外观语言 | 保留 | 本地自建：团队偏好、分组即楼层管理、本机外观与语言；electron-office-settings-prefs | 保留：设置页共享；其中侧栏分组即楼层，分组管理入口经命令映射表进入 |
| `windows-secrets-connectors-mail` | 密钥管理、连接器授权与待发邮件确认 | 保留 | 本地自建：密钥、连接器与邮箱管理由 electron-office-settings-integrations 承接；密钥卡与待发邮件确认由 electron-office-write-approvals 承接 | 保留：§3.1 明确对齐：密钥卡按 delivery 呈现（vault PasswordBox、ref/file 原样提交）、待发邮件确认 mail-send-answer；设置页部分复用经典界面 |
| `windows-system-about-page` | 关于 DS Bot：版本比对、更新安装与诊断日志 | 保留 | 本地自建：关于 DS Bot（远端版本比对、DS-Bot 与 dsh 更新安装、诊断日志）由 electron-office-settings-prefs 承接；DSH Office 自身的关于页由 electron-office-about-update 承接 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `windows-self-update` | 自托管更新源检查、sha256 校验与静默安装 | 保留 | 本地自建：DSH Office 自托管更新源检查、sha256 校验与按平台安装；electron-office-about-update（沿用 updates-distribution 的分发口径），打包由 electron-office-dist 承接 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `windows-design-tokens-and-team-palette` | 设计令牌 xUnit 锁定与团队主题/强调色实时生效 | 显式豁免 | 保留：HUD、面板与卡片照常跟随团队主题，设计令牌由 Vitest 锁定，由变更 electron-office-hud-skin 承接；例外③（场景色板不随明暗）的落点为规格 pixel-office 的 pixel-office-palette-fixed 与 tech pixel-office-exceptions 的 scene-palette-theme-independent | 豁免范围（例外③，场景色板不随明暗）：像素场景色板固定、取自 tokens.json 的 pixel 段，不随主题与明暗切换，对比度校验不对场景生效；HUD、聊天面板与卡片照常跟随。落点：本变更 windows-app 的 MODIFIED delta |
| `windows-fluent-shell-experience` | Fluent 外壳：标题栏、键盘导航侧栏、CommandBar 与空状态 | 等价替代 | 等价替代：像素办公室 HUD 与导航外壳；electron-office-readonly-shell | 等价入口：像素办公室 HUD 与导航外壳；侧栏键盘方向键导航由缩略总览房间列表与房间内成员列表两个原生列表承载（§3.2 例外1 的等价替代）；标题栏连接状态（形状+文字）与统一空状态保留（§6.1/§6.5 外壳等价；键盘遍历像素场景为登记豁免（§3.2 例外1）） |
| `windows-chat-composer-polish` | 用户气泡右对齐不跳动、统一输入控件与右键菜单 | 保留 | 对等实现：用户气泡与输入控件行为对等；electron-office-chat-core，视觉在 electron-office-polish 走查 | 保留：§1：聊天面板像素风重写但行为对等；§16 视觉规格按像素面板定稿 |
| `windows-commands-a11y-and-l10n` | Ctrl 快捷键命令集、对话框规范、Narrator 朗读与 English 模式 | 显式豁免 | 显式豁免（例外①，键盘遍历像素场景）：落点为规格 pixel-office 的 pixel-office-a11y-minimal 与 tech pixel-office-exceptions 的 keyboard-scene-traversal-exemption；快捷键、读屏可读名称与 English 模式由 electron-office-readonly-shell 接入、electron-office-polish 走查 | 豁免范围（例外①，键盘遍历像素场景）：像素场景内绘制的房间、小人与其状态图标不是可聚焦的自动化元素；等价入口为缩略总览的房间列表与房间内的成员列表。HUD、聊天面板、卡片与列表照常适用。落点：本变更 windows-app 的 MODIFIED delta |
| `windows-offline-viewing` | 离线查看：按源缓存、离线提示条与恢复整份替换 | 保留 | 对等实现：新增主进程离线读应答缓存；electron-office-offline | 保留：§3.1 对齐 windows-offline-viewing：复用既有离线读缓存不新增存储（§10） |
| `windows-offline-auto-reconnect` | 离线期间指数退避自动重连与手动重试重置 | 保留 | 对等实现：离线期间指数退避自动重连；electron-office-connect 与 electron-office-offline | 保留：§10：沿用既有重连语义 |
| `windows-offline-send-queue` | 离线文字消息本地排队、联网自动补发 | 保留 | 对等实现：离线发送队列；electron-office-offline | 保留：§10/§4.4：离线发送队列复用既有存储（offline-outbox 规格） |
| `windows-offline-media-cache` | 图片/文件分块/全文应答按源缓存离线可用 | 保留 | 对等实现：图片与附件缓存；electron-office-offline | 保留：§10：复用既有媒体缓存，不新增存储 |
| `windows-offline-cache-management` | 设置页离线缓存占用显示与确认清除 | 保留 | 对等实现：缓存占用显示与确认清除；electron-office-offline | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `windows-offline-search` | 侧栏搜索扩展本地消息索引搜索 | 保留 | 对等实现：离线消息搜索；electron-office-offline | 保留：像素办公室的搜索同样在本地消息索引里查找消息，在线与离线一致；入口为像素办公室的搜索框 |

## macos-app

> 历史记录：2026-12-12 改向后 macOS 原生只保留经典界面，不再交付像素办公室；下表不再约束任何实现，只作改向前的对照。

| 需求 | 内容 | 处置 | 说明 |
|---|---|---|---|
| `session-establish-and-persist` | 带 token 地址一次建会话并按源持久化 cookie | 保留 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `origin-scoped-transport-and-headers` | 系统网络栈直连、同源限定、不带跨站标记头 | 保留 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `session-expired-reauth` | 401/缺 cookie 时本地重新认证页并免重启恢复 | 保留 | 保留：§6.4：会话失效走既有重新认证流程 |
| `connection-error-page` | 分类连接错误页、tailnet 提示与重试/修改地址 | 保留 | 保留：§6.4 与 §10：错误页复用既有行为 |
| `forbidden-host-hint` | 403 时显示 trusted-host 配置提示页 | 保留 | 保留：§6.4：Host/Origin 被拒提示不可达 |
| `feed-status-and-lifecycle` | feed 订阅、轮换续传、失活断开与游标补齐 | 保留 | 保留：§1：共享同一会话与 feed 订阅，切换不重连不闪断 |
| `version-banner` | 版本/能力比对提示条可关闭、尽力可用 | 保留 | 保留：§3.1 version-baseline-and-degrade 对齐（§3.2 例外2 处理方式） |
| `first-run-setup-and-live-validation` | 首次设置界面实时校验并原子保存干净地址 | 保留 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `macos-settings-window` | 标准设置窗口草稿编辑、保存语义与关于入口 | 保留 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `electron-config-migration` | Electron 配置只读迁移与重新认证引导 | 保留 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `macos-shell-three-column` | 系统工具栏三栏外壳、副标题状态与检查器开合 | 等价替代 | 等价入口：像素办公室两级导航（小镇全景→建筑内部）+ 房间内右侧聊天面板；标题栏/工具栏/版本横幅等系统外壳保留（§6.1、§6.5）（§6.1 两级导航替换经典三栏；系统工具栏外壳保留） |
| `macos-app-menus-and-shortcuts` | 中文菜单与 ⌘K/⌃⌘↑↓/⌘R/⌥⌘I 等快捷键 | 等价替代 | 等价入口：既有菜单与快捷键（⌘K 搜索、⌃⌘↑/↓ 切换聊天等）在像素办公室下保留等价入口，命令映射表随 spec 定稿（§3.1、§6.5）（§3.1 macos-app-menus-and-shortcuts 对齐行；§6.5 各端以自己经典界面为外壳基线） |
| `macos-window-state-memory` | 主窗口位置尺寸与侧栏/检查器状态保存恢复 | 保留 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `macos-single-window-lifecycle` | 单主窗口生命周期与独立辅助窗口 | 保留 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `macos-team-sidebar-shell` | 团队侧栏：主 Bot 名片、分组、搜索框与条目交互 | 等价替代 | 等价入口：小镇全景/建筑内部两级导航承载条目、未读与「等你处理」提示；搜索（⌘K）与列表操作经等价入口（§6.5）；未读已读以打开聊天为条件（Windows 基线）（§3.1 macos-team-sidebar-shell 对齐行；§6.5 外壳等价；其中「需要你」基线差异另见 android needs-you-summary 的 conflict 登记） |
| `macos-notice-banner-window` | 主窗口顶部约 8 秒提醒横幅与开关持久化 | 等价替代 | 等价入口：像素办公室顶部等价提醒横幅：开关位于设置窗口、默认开启并跨启动保持（§6.5）（§6.5：应用内提醒横幅保留等价入口） |
| `macos-bot-chat-shell` | 私聊界面：名片、状态行、消息列表、贴底与加载更早 | 等价替代 | 等价替代的范围只有视觉常量：像素风聊天面板不复用气泡圆角、字号与列宽，以像素面板皮肤提供等价的信息层级；历史加载、贴底跟随、时间分隔、发送箱与输入行为全部保留 |
| `macos-cards-dock-shell` | 私聊停靠区按平台无关需求渲染各卡与沙箱隔离 | 保留 | 保留：§3.1 macos-cards-dock-shell 对齐：图表降级、沙箱 HTML 卡禁网隔离、密钥不回显全部保留 |
| `macos-group-chat-shell` | 群聊内容区：目标条、@补全、轮次系统行与聊天条 | 保留 | 保留：§6.2/§6.3；§3.1 对齐（引用、群进度等漏项保留） |
| `macos-side-chat-shell` | 检查器 Side chat 面板、/side 入口与 btw 卡 | 保留 | 保留：§3.1/§6.6 对齐 macos-side-chat-shell：side-new/ask/cancel/close 全保留 |
| `macos-bot-manage` | Bot 管理：分节表单、乐观写入与回滚、引擎切换确认 | 等价替代 | 等价入口：管理表单复用经典 sheet（共享会话、控制器与 core，§3.3 规则1），像素办公室经对象/命令等价入口打开（§6.5）（§6.5 命令映射；管理表单不在像素风重写清单（§1）） |
| `macos-group-manage` | 群管理：成员/管理员/回复模式/权限与删除 | 等价替代 | 等价入口：群管理表单复用经典检查器/sheet，像素办公室经对象/命令等价入口打开（§6.5）（§6.5） |
| `macos-dsh-agent` | DSH Agent 添加、聊天、会话管理与移除 | 等价替代 | 等价入口：DSH Agent 条目与聊天由像素办公室的等价入口与像素聊天组件承载，会话管理表单复用经典界面。设计文档与路线图未单列 Agent，按需求方「全量对等、漏项不作豁免」的规则登记为保留能力 |
| `macos-local-agents` | 设置窗口本地 Agent 页：检测/自定义/模型查看 | 保留 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `macos-avatar-library` | 照片头像库导入裁剪、设给 Bot 与删除 | 等价替代 | 等价入口：头像库经 Bot 管理的等价入口进入，表单复用经典界面；像素聊天面板内的成员头像沿用既有头像规则 |
| `macos-work-folder-picker` | 工作文件夹选择 sheet 与面包屑浏览 | 等价替代 | 等价入口：工作文件夹选择经 Bot 与群管理的等价入口进入，表单复用经典界面 |
| `macos-bot-browser` | Bot 浏览器独立窗口、快照轮询与接管/交还/停止 | 等价替代 | 等价入口：像素办公室浏览器交接卡（交还 done/skip，§6.3）+ 既有浏览器窗口经等价入口打开，交接卡「接管」直达保留（§6.3 浏览器交接；查看器窗口复用） |
| `macos-im-bridges` | IM 接入 sheet：添加、扫码配对与绑定管理 | 等价替代 | 等价入口：经命令映射表进入，独立窗口复用经典界面 |
| `macos-schedules` | 定时任务独立窗口与新建校验 | 等价替代 | 等价入口：经命令映射表进入，独立窗口复用经典界面 |
| `macos-usage` | 用量独立窗口：范围统计、图表与详情 | 等价替代 | 等价入口：经命令映射表进入，独立窗口复用经典界面 |
| `macos-memory` | 记忆独立窗口：分组、编辑、提问与历史 | 等价替代 | 等价入口：记忆窗口经成员列表与命令映射表进入，窗口复用经典界面 |
| `macos-models-capabilities` | 设置模型与能力管理：key、保存链路与能力库 | 保留 | 保留：设置窗口共享，像素办公室保留进入设置的入口；模型失败修复卡的直达按钮在像素办公室的修复卡里照常提供 |
| `macos-prefs-appearance` | 偏好分页：团队偏好、侧栏分组与本机外观语言 | 保留 | 保留：设置窗口共享；其中侧栏分组即楼层，分组管理入口经命令映射表进入 |
| `macos-secrets-connectors` | 密钥与连接器管理、密钥卡按交付方式作答 | 保留 | 保留：§3.1 对齐 macos-secrets-connectors：密钥卡存储交付单行去空白、ref/file 多行原样提交、值不回显不写日志 |
| `macos-system-about` | 关于 DS Bot 分页：版本、更新安装与诊断 | 保留 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `macos-self-update` | 自更新：更新源检查、sha256 校验与替换安装 | 保留 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `macos-prefs-apply` | 团队外观偏好即时生效：主题/强调色/平铺/安静动效 | 显式豁免 | 豁免范围（例外③，场景色板不随明暗）：像素场景色板固定、不参与 TeamPrefs.palette 计算；HUD、聊天面板与卡片照常按偏好即时生效。场景配色仍不随主题、团队偏好与明暗变化，但按本机时钟使用 `tokens.pixel` 的 `daylight` 灯光叠加层与四季瓦片变体（变更 electron-office-daylight，规格 pixel-office-palette-fixed 的 MODIFIED delta，见设计文档 §7.5）。落点：本变更 macos-app 的 MODIFIED delta |
| `macos-chat-composer-consistency` | 三处聊天输入一致、拖放高亮与粘贴按类型命名 | 保留 | 保留：§6.2 行为对等；§1 面板像素风重写不复用组件但行为一致 |
| `macos-form-keyboard-actions` | 确认类表单与浮层 Esc/Return 键盘默认动作 | 保留 | 保留：像素办公室卡片与表单沿用平台键盘惯例（§6.3 弹卡作答、§1 最小合规） |
| `macos-l10n-and-a11y` | I18n.tr 全覆盖扫描锁定、辅助标签与状态形状区分 | 显式豁免 | 豁免范围（例外①，键盘遍历像素场景）：像素场景内绘制的房间、小人与其状态图标不是可聚焦的辅助功能元素；等价入口为缩略总览的房间列表与房间内的成员列表。HUD、聊天面板、卡片与列表照常适用。落点：本变更 macos-app 的 MODIFIED delta |
| `macos-avatar-marks` | Bot 头像形象体系：照片优先、默认形象与主 Bot 鲸鱼 | 保留 | 保留：适用范围为像素聊天面板内的成员头像与名片；像素办公室不使用 avatar 字段画小人 |
| `macos-web-typography` | 文字层级与网页端对齐、次要窗口不小于 14 点 | 等价替代 | 等价替代的范围只有主窗口文字层级：像素风面板用系统等宽字体加整数倍字号；设置窗口与各独立工具窗口照常适用 |

## android-dsbot

> Android 像素办公室按下表处置；移植的行为基线是 Electron 像素版，冲突行按对等基线处理。

| 需求 | 内容 | 处置 | 说明 |
|---|---|---|---|
| `native-nav-skeleton` | 原生导航骨架：团队页进私聊/群聊与系统返回 | 等价替代 | 等价入口：像素办公室两级导航（小镇全景→建筑内部）+ 每级面包屑/返回，系统返回逐级后退（§6.1）（§6.1 两级导航；不加载任何远程网页的约束继续成立） |
| `connection-status-bar` | 顶部连接状态条与 feed 轮换不闪断 | 保留 | 保留：§6.5/§4.2：共享 feed 订阅；状态条在像素办公室保留 |
| `version-banner` | 版本提示条与基准比对、尽力可用 | 保留 | 保留：§3.1 version-baseline-and-degrade 对齐（§3.2 例外2 处理方式） |
| `native-error-page` | 本地连接错误页分类说明与重试 | 保留 | 保留：§6.4/§10：错误页复用既有行为 |
| `team-page-list` | 团队列表：分组排序、头像、预览、长按菜单与滑动 | 等价替代 | 等价入口：小镇全景的街区与建筑列表/建筑内部 + 成员列表承载列表信息（群名、成员数、等待角标、状态图标，§6.1/§5.2）；置顶/标记已读/移分组等列表操作经等价入口（§6.1 列表形态等价；§6.5 外壳等价入口） |
| `team-search` | 团队列表搜索框即时过滤 | 等价替代 | 等价入口：像素办公室搜索等价入口（§6.5：按名称、预览摘要与角色筛选房间与 Bot）（§6.5 搜索等价入口） |
| `needs-you-summary` | 待办行内提示，不再提供独立「需要你」汇总页 | 冲突 | 冲突：本条写明不再提供独立汇总页，与对等基线（Windows 原生经典版与 Electron 像素版均提供「需要你」汇总入口）不一致；像素办公室按该基线提供汇总入口与汇总页，条目位置的行内提示由等待处理角标承载。落点：本变更 android-dsbot 的 MODIFIED delta |
| `bot-chat-render` | 消息渲染：Markdown/链接/复制/工具折叠/图片/分页 | 保留 | 保留：§6.2 v1 全量对等（含 0.4.7 failed 事件行 HTTP/请求 id 附加） |
| `bot-chat-send-stream` | 发送文字、流式追加与失败不自动重试 | 保留 | 保留：§6.2/§3.1 chat-outbox 语义 |
| `bot-chat-work-control` | 停止/恢复/分段切换/运行统计/Bot 间消息入口 | 保留 | 保留：§3.1 漏项保留：分段切换与运行统计与 Bot 间消息 |
| `attachments-send` | 附件选取上传、单件重试与随消息提交 | 保留 | 保留：§6.2/M3c：附件收发（imageLimits 门控） |
| `attachments-view` | 附件查看、file-download 分块取回与阅读全文 | 保留 | 保留：§6.2：接收图片与附件、512KiB 分块下载 |
| `group-chat` | 群聊渲染交互：成员标识、@提及、停止、目标与进度 | 保留 | 保留：群聊能力全部保留；「引用一个聊天」按对等基线（Windows 原生经典版，Electron 像素版同）采用结构化引用（本条登记的文本标注近似是经典界面的现状） |
| `interactive-cards` | 审批/提问/show_view/密钥卡作答与网页端同步 | 保留 | 保留：§6.3：像素办公室弹卡片直接作答 |
| `side-chat` | Side chat 旁路（新建/提问/取消/关闭）与 btw 卡删除 | 保留 | 保留：§3.1/§6.6 对齐 side-chat：平台无关旁路语义 |
| `capability-handshake` | hello 能力声明门控与旧远端降级 | 显式豁免 | 豁免范围（例外②，旧远端形态）：0.4.3 及更早远端上依赖旧形态端点的能力（旧形态交互卡片、旧附件链路与 Side chat）按「此远端版本不支持」提示；能力声明与版本提示照常。落点：本变更 android-dsbot 的 MODIFIED delta |
| `model-repair-card` | 模型失败修复卡：可读原因、修复指引与重试 | 保留 | 保留：§3.1 漏项保留（模型失败修复卡）；§6.3 修复卡 |
| `group-goal-bar` | 群目标条：标题、状态与阶段进度 | 保留 | 保留：§5.3 房间内目标条；§6.3 |
| `work-phrase` | 工作短语按工具映射与减少动态时静态显示 | 保留 | 保留：§3.1 work-phrase 沿用；§5.4 状态机与 §8 减少动态效果停动画 |
| `chat-task-bar` | 私聊后台任务条按 tasks 字段存在门控 | 显式豁免 | 豁免范围（例外②，旧远端形态）：像素办公室不提供后台任务条（后台任务会话已被上游退役，入口只在旧远端有数据）。落点：本变更 android-dsbot 的 MODIFIED delta |
| `computer-use-request` | 电脑操作请求卡：拒绝/本次/总是与停止操作 | 保留 | 保留：§3.1 漏项保留（computer-use-request：deny/once/always 与 computer-stop）；§6.3 |
| `new-messages-jump` | 离底时「回到最新 / N 条新消息」按钮 | 保留 | 保留：§6.2 v1 对等清单：离底时的回到最新/N 条新消息 |
| `foreground-fallback-poll` | 前台每 15 秒兜底同步团队与当前聊天 | 保留 | 保留：共享同步层（§3.3 规则1：共享同一会话、控制器与 core） |
| `chat-cache-fast-switch` | 最近聊天缓存快速切换与滚动位置恢复 | 保留 | 保留：共享控制器与 core 的内存缓存（§3.3 规则1）；离线写库按 offline-viewing |
| `in-app-notice-banner` | 应用内提醒横幅、断线补齐与当前聊天抑制 | 等价替代 | 等价入口：像素办公室顶部等价提醒横幅（约 8 秒、可跳转、当前打开聊天抑制），补齐与开关语义沿用（§6.5）（§6.5：应用内提醒横幅保留等价入口） |
| `notice-banner-toggle` | 「应用内提醒」开关默认开启并跨重启保留 | 保留 | 保留：§6.5：开关与持久化沿用既有偏好 |
| `chat-outbox` | 发送箱语义：立即清空、确认取代、从不自动重发 | 保留 | 保留：§3.1 chat-outbox 逐句沿用（含 0.4.7 requestId 幂等手动重试） |
| `learning-approval-diff` | 学习审批逐行差异折叠与同意/拒绝 | 保留 | 保留：§6.3 学习审批：批准；差异展示随卡片保留 |
| `connector-request-card` | 连接器请求卡：取消与去连接直达 | 保留 | 保留：§6.3 连接器请求：取消；「去连接」直达经等价入口打开连接器页 |
| `pending-dock` | 待处理停靠区：排序/单展开/作答/0.4.7 vault 兼容 | 保留 | 保留：§3.1 pending-dock 对齐：平台无关排序与作答语义；§6.3 |
| `phone-appearance` | 外观跟随系统/浅色/深色三选一即时生效 | 显式豁免 | 豁免范围（例外③，场景色板不随明暗）：像素场景配色不随外观切换变化，其余界面照常即时变化。场景配色仍不随主题、团队偏好与明暗变化，但按本机时钟使用 `tokens.pixel` 的 `daylight` 灯光叠加层与四季瓦片变体（变更 electron-office-daylight，规格 pixel-office-palette-fixed 的 MODIFIED delta，见设计文档 §7.5）。落点：本变更 android-dsbot 的 MODIFIED delta |
| `phone-language` | 语言跟随系统/中文/English 即时切换 | 保留 | 保留：§1/§11：中英双语从 M1 起走 I18n |
| `team-read-state` | 按 harness 主机隔离的本机已读规则 | 保留 | 保留：§3.1 平台无关已读规则保留；像素办公室以打开聊天为已读条件（§6.5） |
| `team-preview-priority` | 条目第二行预览优先级与清洗规则 | 保留 | 保留：预览优先级与清洗规则保留；小镇全景的建筑列表按钮按需求方决定只显示群名、成员数、有人工作徽标与等待处理角标，预览的承载位置由平台里程碑定稿，不得缺失 |
| `delivered-file-share` | 交付大文件分块下载、版本校验与打开 | 保留 | 保留：§6.2：文件 512KiB 分块下载 |
| `image-gallery` | 全屏图片查看器、预览加载与保存 | 保留 | 保留：§6.2：聊天内缩略图、点击弹出大图 |
| `read-full-text` | 长消息「阅读全文」可复制与截断提示 | 保留 | 保留：§6.2：长消息阅读全文（file-text） |
| `view-card-render` | show_view 卡片原生绘制、公式联动与降级 | 保留 | 保留：§6.3/M3d：deep-view 0.1.2 全段像素风绘制、校验不过降级只读摘要 |
| `markdown-rich` | Markdown 表格 TSV 复制、任务列表与本地图片 | 保留 | 保留：§6.2：Markdown 表格与任务列表 |
| `bot-manage` | Bot 详情编辑、Agent 预设、新建/复制/删除 | 等价替代 | 等价入口：管理表单复用经典页面（共享 core，§3.3 规则1），像素办公室经对象/命令等价入口打开（§6.5）（§6.5 命令映射；管理表单不在像素风重写清单（§1）） |
| `avatar-library` | 头像库相册/相机导入、裁剪设头像与删除 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `work-folder-picker` | 工作文件夹选择、路径输入与新建文件夹 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `group-manage` | 群设置：成员/管理员/回复模式/群头像与删除 | 等价替代 | 等价入口：群管理表单复用经典详情页，像素办公室经对象/命令等价入口打开（§6.5）；群头像沿用既有头像规则（§4.3）（§6.5） |
| `dsh-agent` | DSH Agent 条目、聊天、会话管理与分叉 | 等价替代 | 等价入口：DSH Agent 条目与聊天由像素办公室的等价入口与像素聊天组件承载，会话管理表单复用经典界面。设计文档与路线图未单列 Agent，按需求方「全量对等、漏项不作豁免」的规则登记为保留能力 |
| `memory-panel` | 记忆分组查看、编辑、提问与历史恢复 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `team-prefs` | 团队偏好编辑与 App 按团队偏好显示配色 | 显式豁免 | 豁免范围（例外③，场景色板不随明暗）：像素场景配色固定，不取团队主题与强调色；HUD、聊天面板与卡片照常按团队偏好显示。场景配色仍不随主题、团队偏好与明暗变化，但按本机时钟使用 `tokens.pixel` 的 `daylight` 灯光叠加层与四季瓦片变体（变更 electron-office-daylight，规格 pixel-office-palette-fixed 的 MODIFIED delta，见设计文档 §7.5）。落点：本变更 android-dsbot 的 MODIFIED delta |
| `team-sections` | 分组显示/折叠/管理排序与条目移到分组 | 等价替代 | 等价入口：分组=街区（§1 房间语义）：小镇全景的街区与建筑列表承载分组归属与折叠；分组管理与移到分组复用既有管理界面经等价入口（§6.5）（§1 分组=楼层；§6.5） |
| `bot-browser` | Bot 浏览器页快照轮询、缩放与接管/交还/停止 | 等价替代 | 等价入口：像素办公室浏览器交接卡（交还 done/skip，§6.3）+ 既有浏览器页经等价入口打开，交接卡「接管」直达保留（§6.3 浏览器交接；浏览器页复用） |
| `team-capabilities` | 能力库列表、批准、编辑、删除与状态合成 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `bot-capabilities` | Bot 能力三段挂载（常驻/按需/关闭） | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `team-connectors` | 连接器页：各鉴权连接、导入扫描与断开 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `mailbox-settings` | 邮箱账号添加/移除与发送规则管理 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `mail-send-card` | 邮件发送卡：编辑字段、选规则并作答 | 保留 | 保留：§3.1 mail-send-card 保留；§6.3 待发邮件确认 mail-send-answer |
| `team-im-bridges` | IM 接入页：添加、扫码、配对与移除 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `local-agents-settings` | 本地 Agent 检测/自定义/配置档/配额 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `bot-models-batch` | 批量切换 Bot 模型页 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `model-providers` | 模型与服务商管理页：key、勾选保存 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `scheduled-tasks` | 定时任务页：分组列表、新建校验与暂停 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `secrets-settings` | 密钥设置页、落盘加密与聊天密钥卡交付 | 等价替代 | 等价入口：聊天停靠区密钥请求卡照原语义在像素办公室作答（§6.3；§3.1 android-sensitive-input 输入保护沿用）；密钥设置页与落盘加密经像素办公室等价入口打开复用（§6.3 密钥请求：填值/允许/取消；§3.1 安全输入标准沿用） |
| `dsbot-diagnostics-log` | 反馈与诊断页：报告、日志查看与清理 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `dsbot-about-updates` | 关于 DS Bot 页：版本、更新与 Star 数 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `token-usage` | 用量页：范围统计、图表与详情下钻 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `bot-task-detail` | 后台任务详情页：分页读取、追问与只读收尾 | 显式豁免 | 豁免范围（例外②，旧远端形态）：像素办公室不提供后台任务详情页。落点：本变更 android-dsbot 的 MODIFIED delta |
| `deepseek-services` | DeepSeek 服务页：OCR/朗读/听写与试听 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `general-advanced-prefs` | 高级偏好：记忆召回/容量上限/转后台秒数 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `group-round-rows` | 群轮次发言归属与轮次事件系统行 | 保留 | 保留：§6.2：轮次事件渲染为可见系统行、失败原因回退链 |
| `computer-settings` | 电脑操控设置页：总开关、级别与授权撤销 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `group-search` | 群内搜索：命中列表、加载更多与详情 | 保留 | 保留：§1 v1 全量对等、漏项不作豁免（§3.3）；聊天能力保留 |
| `mcp-access-settings` | MCP 访问设置与外部客户端令牌 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `group-todos-tasks` | 群共享待办与任务看板：勾选/清理/备注/取消 | 保留 | 保留：§5.3 便签墙（群待办）与白板（任务看板）；M3e 房间对象 |
| `settings-overview` | 概览页：需要处理告警、磁贴汇总与跳转 | 等价替代 | 等价入口：设置概览页经命令映射表进入，页面复用经典界面；「需要你」汇总由像素办公室的汇总入口承载 |
| `approval-review` | 代审批：复核中/退回状态、审核模型与记录页 | 保留 | 保留：审批卡复核中/退回行为按原语义保留（§6.3 作答同步）；权限预设选项、偏好审批分节与代审批记录页经等价入口 |
| `staged-attachments-043` | 暂存附件：stage/upload 门控、预校验与幂等重试 | 显式豁免 | 豁免范围（例外②，旧远端形态）：只实现 state.imageLimits 存在时的暂存链路与 0.4.7 的二进制上传路由；0.3.10 纯图片批次与 0.3.6 / LEGACY 旧附件链路不实现。落点：本变更 android-dsbot 的 MODIFIED delta |
| `chat-recovery-043` | 上下文溢出修复（new-part）与丢失会话找回 | 保留 | 保留：§6.3 修复卡：new-part（Unknown endpoint 降级 bot-new-part）、换模型、重试 resume、找回会话 recover-session |
| `inbox-and-notices-043` | 「需要你处理」收件箱分节展示与 16 种提醒 | 显式豁免 | 豁免范围（例外②，旧远端形态）：收件箱里的后台任务项没有可跳转的任务详情页，按只读展示；收件箱入口、分组、16 种扩展提醒与其余跳转规则保留。落点：本变更 android-dsbot 的 MODIFIED delta |
| `live-sync-043` | botTails/activeRooms/room-chat tip 增量同步 | 保留 | 保留：§4.2/§4.3 同步机制沿用；共享 core（§3.3 规则1） |
| `paused-work-043` | 暂停条继续/取消与群接力暂停续跑 | 保留 | 保留：§4.4 resume-work/cancel-work/resume-room-pause；§6.3 写操作纪律 |
| `dsbot043-queue-steer-busy-send` | 忙碌时插话（steer）/排队（queue）发送入口 | 保留 | 保留：§6.2 排队插话；§4.4 send mode 与 bot-steer-queue/session-queue-update |
| `dsbot043-queue-steer-list-and-background` | 排队消息条管理与转后台操作条 | 保留 | 保留：排队条保留（§6.2）；「转到后台」条 0.4.5+ 上游退役不出现（§4.5） |
| `dsbot043-user-questions-dock-and-answer` | 结构化提问（多题/单多选/自填）与计划审阅作答 | 保留 | 保留：§6.3 Bot 提问：按 question.id 全覆盖、mode=blocking 可 dismiss |
| `dsbot043-user-questions-countdown-and-expiry` | 限时提问倒计时与到期转只读 | 保留 | 保留：§6.3 提问作答语义延伸：带 imWithheld 不显示作答控件等同保留 |
| `api-access` | 外部 API 页：网关、令牌与审计日志 | 等价替代 | 等价入口：经命令映射表与房间、楼层、成员列表的等价入口进入，页面与表单复用经典界面 |
| `chat-background-043` | 聊天背景：颜色/渐变/图片与遮罩渲染 | 保留 | 保留：聊天背景在像素聊天面板里照常渲染，设置入口经 Bot 与群的等价入口进入 |
| `voice-input` | 语音听写：按住录音松开转写插入输入框 | 保留 | 保留：语音听写的行为全部保留（麦克风按钮、按住录音、权限与失败提示） |
| `shell-topbar` | 统一顶栏：返回箭头、标题、溢出菜单与状态胶囊 | 等价替代 | 等价入口：像素办公室 HUD/状态条（带文字的连接状态胶囊）、面包屑返回与等价顶栏入口；减少动态效果时页面直接切换（§6.1、§3.1）（§6.1 面包屑/返回；§6.5 外壳等价；§3.1 减少动态效果沿用） |
| `state-feedback` | 统一状态面板、骨架占位、Snackbar 与下拉刷新 | 保留 | 保留：§3.1 state-feedback 沿用：骨架静态不闪烁、页面直接切换无过渡 |
| `chat-page-polish` | 输入卡、附件底部面板、时间分隔行与气泡规格 | 等价替代 | 等价替代的范围只有气泡圆角等视觉常量：像素风聊天面板以像素面板皮肤提供等价的信息层级；输入区随输入法上移、时间分隔行、附件入口、朗读名与减少动态效果等行为全部保留 |
| `a11y-baseline` | 朗读描述、48dp 触控区与状态形状双重区分 | 显式豁免 | 豁免范围（例外①，键盘遍历像素场景）：像素场景内绘制的房间与小人不是带朗读描述的语义节点；等价入口为缩略总览的房间列表与房间内的成员列表。触控区不小于 48dp 的要求、HUD、聊天面板、卡片、列表与场景内其余可点对象照常适用。落点：本变更 android-dsbot 的 MODIFIED delta |
| `dsbot047-clean-parts` | 干净分段「已弃置」标注与开干净新段 | 保留 | 保留：§6.3 修复卡 new-part；§6.2 分段切换与新建分段 |
| `dsbot047-delegations` | 群委派状态展示、活动行与详情记录 | 等价替代 | 等价入口：进行中的委派由小人走动与成员列表承载；完整委派记录的入口由平台里程碑在房间内提供，不得缺失 |
| `dsbot047-mentions` | @提及 chips 去重保序显示与点按跳转 | 保留 | 保留：§6.2 @提及（mentionRefs/session-mentions）；§4.5 vault 脱敏删 mentionRefs 时无 chips |
| `offline-viewing` | 离线查看：按源缓存、离线提示条与整份替换 | 保留 | 保留：§10：复用既有离线读缓存（Android OfflineStore）不新增存储 |
| `offline-auto-reconnect` | 前台期间指数退避自动重连 | 保留 | 保留：§10：沿用既有重连语义 |
| `chat-offline-send-queue` | 离线文字消息本地排队与联网补发 | 保留 | 保留：§10/§4.4：按 offline-outbox 规格复用既有队列存储 |
| `offline-media-cache` | 媒体应答按源缓存离线可用 | 保留 | 保留：§10：复用既有媒体缓存 |
| `offline-cache-management` | 设置页离线缓存占用显示与确认清除 | 保留 | 保留：两套界面共享的实现（会话、网络、启动、窗口或设置页），像素办公室不改变它，并保留进入它的入口 |
| `offline-search` | 搜索框本地消息索引搜索 | 保留 | 保留：像素办公室的搜索同样在本地消息索引里查找消息，在线与离线一致 |

## pixel-town-scene-spec：Android 能力缺口与已知过渡缺口（2026-12-16）

本变更把像素场景由「一栋楼、每层一行装箱」改为一张小镇地图（pixel-office-floor-semantics、pixel-office-data-driven-walk 的修订口径），并按 Chief 2026-12-16 裁定 B 保持 `android/` 与 `src/preload/pixel.ts` 零改动。以下各行只登记缺口与补齐去向，不改上文的既有处置。

| 项 | 范围 | 缺口说明 | 补齐 |
|---|---|---|---|
| Android 能力缺口：小镇布局与寻路 | `android/core` 的场景纯逻辑（布局分区、可走图、A*、冲突占用） | Android 端仍是旧的逐层装箱实现，没有实现小镇布局规则（镇中心广场、按分组排开的街区、沿街道上下交替的建筑与门朝街、超过 12 栋的支路）、跨街区沿道路逐格走动与全镇一张占用表；过渡期内 Electron 与 Android 对同一份 `scene-spec.json` 的场景输出不一致 | 由里程碑 android-pixel-parity 的变更 android-pixel-scene-golden-parity 按重冻后的共享夹具补齐实现与测试 |
| 已知过渡缺口 ① | android/core `PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields` | 该测试直接读共享夹具 `testdata/pixel-office/expected/simple-packing.json` 逐字段比对，并写死旧的逐层装箱可走格；golden 按小镇布局重冻（simple-packing 为 13×17 的小镇）后必红 | android-pixel-scene-golden-parity 补齐；在此之前完整回归只允许这一份失败 |
| 已知过渡缺口 ② | android/core `PixelSceneTest.astarMatchesFrozenShortestPathGolden` | 该测试直接读 `testdata/pixel-office/expected/shortest-path.json`，并写死旧可走网格与路径 23 个点；golden 重冻后最短路径为 (8,11)→(8,2)、11 步（12 个点），必红 | android-pixel-scene-golden-parity 补齐；在此之前完整回归只允许这一份失败 |
| 过渡期的楼层视图口径（Electron） | `src/renderer/pixel/**`（design 决策 renderer-minimal-town-adaptation） | `floorId` 保留为街区 / 开放区标识：从总览进入某个分组看到的都是同一张共享小镇地图（画面含全部街区的建筑与道路），但只画属于该分组的小人，开放工位区视图只画广场的小人；在某个街区的楼层视图里点别的街区的建筑，带着那栋建筑自己的楼层进入。完整的小镇全景外观不在本变更范围 | 后续变更 pixel-town-tileset / pixel-town-map |

2026-12-20（Chief 裁定 B，change release-gate-known-golden-gap）：`config.yaml` 的 `review_evidence.project_regression.command` 在 Android core 段临时清空 `android/core/build/test-results/test` 后运行 `android/gradlew -p android/core test`（以 `|| true` 承接测试失败），并用 python3 解析本次生成的 JUnit XML：断言 XML 新鲜且 testcase 总数 >0，失败集合必须全部落在上表两条已登记过渡缺口（`PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields` 与 `PixelSceneTest.astarMatchesFrozenShortestPathGolden`，允许为空）之内，否则退出非零；其余回归步骤与退出码不变。豁免期至 `android-pixel-scene-golden-parity` 归档，该变更收口时须经 `/strict-spec-modify` 恢复严格命令（去掉 `|| true`、断言失败集为空）；不新增处罚或其它口径。 收口时恢复严格命令：android-pixel-scene-golden-parity 已把 Android core 段恢复为 `(export JAVA_HOME=$HOME/.sdkman/candidates/java/21.0.12+1.1-tem && android/gradlew -p android/core test)`（去掉 `|| true` 与 JUnit 允许集，断言失败集为空；上表两份已知 golden 缺口已由本变更补齐），本条豁免记录保留存档。

## android-pixel-parity：Android 对齐进展（2026-12-20）

里程碑 `android-pixel-parity` 的首条变更 `android-pixel-scene-alive` 把 Electron 像素版「场景活起来」的能力按 Electron 归档行为对齐到 Android：共用同一份场景规格、golden、作物与账本夹具，不另立规格口径，不新增 delta-spec / delta-tech。下表登记对齐落点；上文「pixel-office 新增需求登记」的 Electron 需求登记行与「Android 能力缺口」各缺口行保持原样，缺口是否收口以各变更归档为准。真机视觉验收属老板侧（与 Electron 归档证据截图逐项对照），逐项列在最后一列。

| 项 | 对齐落点（Android 实现） | 与 Electron 的口径 | 待真机核对项（老板侧） |
|---|---|---|---|
| 家具 | `android/core` 的 `PixelFurniturePlacer`（placeRoom / placeOpenArea）与渲染层全七种家具（工位桌、显示器、白板、绿植、沙发、便签墙、目标条） | 与 Electron draw-floor 的家具规则同顺序同判定：绿植 → 沙发 → 目标条 → 便签墙 → 工位桌与显示器（成对，全有或全无）→ 白板；去掉旧的工位格上方同格叠放 | 房间与开放工位区的家具位置与 Electron 归档截图逐项对照 |
| 动画时钟 | `PixelWalkController` 常驻 150 毫秒节拍（`PIXEL_BEAT_MS`）：ON_RESUME 启动、ON_PAUSE / ON_STOP 停掉；走动每拍一格并更新朝向；待机 / 工作 / 举手等状态帧按帧清单 `character.frames` 与 `derivation.stateAnims` 轮播；减少动态效果取静态首帧且不启动时钟；working 由真变假显示打勾图标两拍 | 同 Electron animation-clock 的 150 毫秒节拍与静态首帧口径；七态映射用扩展后的 `PixelStatusMapper`（现有数据能给出 waiting / working / idle / offline / done，完整派生随 golden-parity 场景接入） | 走动是否每 150 毫秒一格、退后台是否停、系统动画时长设为 0 时是否静止并直接落在工位 |
| 镜头 | `android/core` 的 `PixelCamera`（移植 Electron camera.ts，上限 16 倍）驱动楼层与房间画布：去掉横向滚动与固定 2 倍，画布填满可用区并按整数倍缩放；点房间推近进入（约 250 毫秒）、返回拉远、拖拽平移、双指整数倍缩放并钳在取景目标内；减少动态效果直接切 | 数学与取整与 Electron camera.ts 一致（整数倍缩放、居中、钳制，过渡只插值目标矩形） | 点房间推近与返回拉远的观感、拖拽与双指缩放的跟手度、边缘钳制 |
| 气泡 | 房间视图叠名字标签与说话气泡（`android/core` 的 `PixelBubbles`，移植 Electron scene-bubbles 的锚点、放置侧、视口钳制与文本优先级）；文本取条目的 lastSummary 或 preview.text，去空白、缺失不出气泡、超长按最大宽度截断；文本只在内存，不落盘不写日志 | 上方优先、顶部空间不足转贴头部一侧、同排邻座限宽、视口钳制与 Electron 同数学；Android 没有「正在说话」标记，以有文本为准出气泡 | 名字标签是否在脚下、气泡是否避开状态图标与邻座、超长截断 |
| 热区 | 房间视图按 `android/core` 的 `PixelHitTargets` 叠透明可点区域：白板 / 便签墙 / 目标条 / 成员名牌打开对应页签，小人身体打开聊天；触控区不小于 48dp 并钳在画布内，按空间顺序；带双语朗读名（contentDescription）；画布下方四个等价按钮保留给读屏与键盘 | 与 Electron scene-hit-targets 建筑内部分支同一几何（身体框 16×38 源像素、四类对象与家具同格）；热区上的起手拖拽与双指不传给画布（热区优先），平移缩放主要在楼层画布 | 热区是否与画面里的小人和对象对齐、读屏是否逐个朗读、四个按钮仍可点 |
| 像素字体 | `res/font/pixel_fusion.ttf`：Electron 同款 Fusion Pixel 12px（zh_hans 比例）的子集，1,411,544 字节 / 7,483 字符（GB2312 全部字符 + ASCII 0x20–0x7E + 常用中文标点 + 现有文案里字体已含的 7 个符号），生成可复现；OFL 与 LICENSES 随 APK 打包；字号由 `PixelFontScale.fontSp` 换算成 12×N 整数倍设备像素（N = max(1, round(density))，抵消系统字体缩放） | 字体、许可证与 12 设备像素整数倍字号口径同 Electron pixel-office-pixel-font；字体本身没有的字符（表情等）回退系统字体 | 字体是否清晰不发糊、系统字体放大后像素字是否不变、缺字回退是否可接受 |
| 像素皮肤 | `PixelTheme.kt` 的 `PixelHudTheme` 只套在像素界面入口（经典界面不引用）：像素配色全部取自共享设计令牌（夜间叠加色做底、描边墨色做卡片、墙面亮阶做文字、工作中状态蓝做强调色，状态色取状态令牌；像素源码不出现令牌外的色值），0 圆角、1dp 像素边框、无阴影、字重一律常规（像素字体不做合成粗体）；聊天、看板、写操作停靠区等像素面板随之切换 | 暗色像素面板皮肤的口径对应 Electron hud-skin，但色值不是 Electron 像素调色板的同一组（那组色值不在本仓的令牌集合里）；主题跟随、状态灯、像素图标按钮等其余项不在本变更 | 暗色像素皮肤下的对比度、按钮与卡片的像素边框 |
| 音效 | `PixelSoundKind` 九类（STEP / ENTER / HOVER / CLICK / NOTICE / DONE / APPROVAL / ERROR / HARVEST），音序与 Electron sound.ts 逐音相同，16kHz 8-bit 方波 PCM；接线：每走一步 STEP、进入楼层或房间 ENTER、按钮 / 热区 / 列表点击 CLICK、应用内提醒 NOTICE、working 由真变假 DONE、待处理项数增加 APPROVAL、切到离线 ERROR；触屏不接 HOVER，HARVEST 预留给农场变更；静音沿用既有偏好，后台不发声 | 音序表与 Electron 一致；触感沿用既有口径（APPROVAL / ERROR 长按，其余轻触） | 九类音效是否可分辨、静音开关是否生效、退后台是否静音 |
| 后续分工 | 小镇布局与 golden 归 `android-pixel-scene-golden-parity`；场景内只读信息面板与建筑外观归 `android-pixel-building`；玩家化身、村民互动、公告栏、日历、环境生物归 `android-pixel-avatar`；农场与收获归 `android-pixel-farm-growth` | 不在本变更范围 | — |

### 场景构建与 golden 对齐（android-pixel-scene-golden-parity）

本变更把 Electron `src/main/scene` 的场景纯逻辑逐模块移植到 `android/core`（纯 JVM、零 android.*、不读墙钟与随机数），与 Electron 共用同一份 `testdata/pixel-office/scene-spec.json` 场景规格、来源清单、夹具与 `expected/` 快照：比较前按 Unicode 码点键序规范化后逐项一致，实现与快照冲突时改实现、不改快照。13 份 expected 快照（home-resolution、simple-packing、shortest-path、removed-from-room、same-cell-conflict、cross-block-delegation、over-12-rooms、main-bot-outfit、degrade-missing-fields、agent-sprite、idle-stroll、ambient-actors、actor-interaction）全部由 `android/core` 的 JUnit 测试断言，Electron 各模块单测的用例口径随实现一并移植。本小节只追加，不改上文的 Electron 需求登记行与旧 Android 缺口行。

| 项 | 对齐落点（android/core） | 与 Electron 的口径 |
|---|---|---|
| 场景规格解析 | `PixelSceneSpec.kt`（`parseSceneSpec`、码点序比较与排序、JSON 助手）：只认实现支持的取值，不支持的取值抛 `SceneSpecError` 并点名分区、规则与参数 | 同 Electron spec.ts：规格是单源，参数敏感性逐条有测试 |
| 模型与家判定 | `PixelModel.kt`（`buildSceneModel`：楼层、房间、名册、会话、家的 `appliedStep`、名册外成员、Agent） | home-resolution 快照逐字段一致 |
| 小镇布局与编码 | `PixelSceneLayout.kt`（`readLayoutRules`、`measure`、`layoutTown`：镇中心广场、街区沿街上下交替、门朝街、12 栋以上的支路；`encodeLayout` 的键序按码点） | simple-packing 快照全字段一致；旧的逐层装箱 `PixelFloorPacker` 与 `PixelRoomInput` 已删除 |
| 寻路 | `PixelScene.kt` 的 `readPathfindingRules` / `findPath`（网格 A 星，格键与方向表同 Electron） | shortest-path 快照一致；跨街区在同一张镇图上沿道路逐格走，不跳入口格 |
| 七态 | `PixelStates.kt`（`BOT_STATUSES`、`StatusContext` 按 states-priority 评估、doneSeen / doneTicks、Agent 两态） | 同 Electron states.ts；旧 `PixelStatusMapper` 的固定优先级与规格不符，已删除 |
| 外观与图集 | `PixelAtlas.kt`（`parseAtlas` 直读 atlas.bin、取帧与部件解析）与 `PixelAppearance.kt`（fnv1a32、`botAppearance` / `agentAppearance`、按外观换肤色与服装主色）；`PixelFramesManifest` 已精简为画布、调色板与图像矩形摘要（`PixelFramesManifestTest` 相应改写），角色帧、布局槽位、外观派生与状态图标全部由 `PixelAtlas` 承接，方案 YAML 已由架构师经 /strict-spec-modify 如实登记 | main-bot-outfit、agent-sprite 快照一致 |
| 场景构建与推进 | `PixelSceneBuild.kt`（`buildScene` / `encodeScene` / `parsePreviousScene`：目标房间判定、举手格、访客位、三遍逐 tick 结算、冲突等待与错位、朝向优先级） | removed-from-room、same-cell-conflict、cross-block-delegation、degrade-missing-fields、actor-interaction 快照一致；多 tick 推进（跨街区到达、被移出群走回家、同格冲突不同格且都到达）另有断言 |
| 踱步 / 环境生物 / 互动 | `PixelIdleStroll.kt`、`PixelAmbient.kt`、`PixelInteraction.kt` | idle-stroll、ambient-actors 快照一致；从首帧模拟到 tick 59 等于登记的上一场景、到 tick 60 等于冻结快照 |
| 状态可读名 | `PixelStatusLabels.kt`（七态中英双语，waiting 的英文为 Needs you，与 Electron i18n.ts 的 STATUS_NAMES 逐字一致） | 接入 app 小人热区的 contentDescription |
| app 接线 | `PixelOfficeScreen.kt` 以 sceneTick 为键调 core `buildScene`（state 取 `stateSnapshot?.raw`，含 live，不新增 DS-Bot 端点），当前 floorId 的小镇地图取自 core layouts；`PixelWalkController` 经 `syncScene` 消费 `PixelBuiltScene`（格、朝向、走动、状态、外观、Agent、环境生物），保留 150 毫秒节拍、ON_RESUME / ON_PAUSE、减少动态效果、九类音效与触感；`PixelBitmapRenderer` 按核心外观逐部件调色 | 对齐 Electron PixelShell / draw-floor 的数据源与筛选（楼层视图只画 floorId 等于当前楼层的小人与户外的环境生物） |

- 已知过渡缺口收口：上文「pixel-town-scene-spec」一节的已知过渡缺口 ①（`PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields`）与 ②（`PixelSceneTest.astarMatchesFrozenShortestPathGolden`）已由本变更补齐，两份测试改为按小镇布局与场景规格读取断言，完整回归不再豁免。
- 回归门：`release-gate-known-golden-gap` 给 Android core 段的临时豁免（`|| true` 与 JUnit 允许集）已在本变更收口时恢复严格命令（与上文「收口时恢复严格命令」登记一致）。
- 待真机核对项（老板侧，与 Electron 证据对照）：跨街区委派的走动（第一拍只走一格、floorId 指向目标街区、沿道路走到目标工位）、被移出群的小人走回家、两个委派去同一栋建筑时的同格冲突与错位、完成态图标按 doneTicks 显示四拍后回到常态；楼层视图里只出现本街区的小人与户外的环境生物。

### 小镇全景、建筑内部与昼夜四季（android-pixel-building）

本变更按 Electron 归档后的行为基线（pixel-town-map、electron-office-fullscreen-scene、electron-office-inworld-info、electron-office-daylight）把 Android 像素办公室的视图层对齐到小镇全景、建筑内部占满与可收起对话框、场景内只读信息与昼夜四季；场景布局、寻路、Scene 输出与 expected 快照沿用 `android-pixel-scene-golden-parity` 已就位的 `android/core` 实现，不改场景逻辑与 golden，不新增 delta-spec / delta-tech。本小节只追加，不改上文的 Electron 需求登记行与旧 Android 缺口行；楼层视图与旧缩略总览已由本变更删除，上一小节末条里「楼层视图里只出现本街区的小人」一项不再适用，以本小节的小镇全景为准。

| 项 | 对齐落点（Android 实现） | 与 Electron 的口径 | 待真机核对项（老板侧） |
|---|---|---|---|
| 小镇视图模型与画面映射 | `android/core` 的 `PixelTown.kt`：townFraming / plazaFraming / blockFraming / buildingIndexMap / workingRoomIds / townAlertCell / buildTownBlocks（与 Electron town.ts 字段同形），以及地面、屋顶与建筑外观的画面映射 townGroundTile / townRoofTile / townBuildingTile / isIndoors（对齐 draw-town.ts 的纯函数） | buildTownBlocks 是小镇全景画布、招牌、亮窗与「!」、街区与建筑列表的唯一数据源；空街区是否隐藏由视图层决定（Android 不列） | — |
| 两级导航 | `PixelNavLevel` 收为 Classic / Overview（小镇全景）/ Room（建筑内部），`PixelNavReducer.back` 为 Room → Overview → Classic；楼层视图与旧 160dp 缩略总览删除；面包屑「小镇」与「小镇 › 建筑名」 | 同 pixel-office-three-level-navigation 修订后的两级口径与 Electron PixelShell 的前进 / 返回 | 返回键逐级返回、面包屑文字 |
| 小镇全景 | `PixelTownView.kt` 与渲染层 `drawPixelTownScene`：草地（哈希杂草变体）/ 道路 / 广场与开放工位家具、广场长椅与环境生物、建筑外观（屋顶在上、窗行在中、门墙立面在下；屋顶按建筑序号偶奇取 town-roof / town-roof-alt）、室外 Bot 与 Agent 及状态图标、有人工作亮窗、等待处理「!」；画家序按下沿 y 升序再 x 升序；建筑里的小人不画在屋顶上；全景不画进度、气泡与名字标签 | 同 Electron draw-town.ts 的画面映射与画家序；玩家化身、公告栏、日历、农场与小镇发展项目瓦片不在本变更（归后续变更） | 竖屏与横屏的整镇取景（顶部留一行给「!」）、街区跳转只移镜头、从全景进建筑推近与返回拉远 |
| 街区与建筑列表、招牌与热区 | Compose 列表：每街区一节列出群名、成员数与所在街区，有人工作徽标（■）与等待处理角标（◆）以形状加颜色双重区分；街区跳转（整镇 / 广场 / 各街区）；每栋建筑一块招牌（群名与成员数，对读屏隐藏）与一个透明热区（不小于 48dp、双语可读名、按空间顺序） | 对应 Electron 的 DOM 街区与建筑列表、街区跳转、建筑招牌与建筑热区；文案沿用 Electron 同一措辞（小镇全景 / 整镇 / 广场 / 有人工作 / 等待处理 / N 名成员） | 列表与招牌文字、热区与画面里的建筑对齐、读屏朗读 |
| 建筑内部占满与可收起对话框 | 房间 Canvas 铺满主区域；聊天改为 `PixelRoomDialog`（像素边框、标题区建筑小图 + 群名 + 成员数、聊天 / 成员页签，聊天面板始终挂载只隐藏不卸载）；默认展开；收起按钮与贴边把手不小于 48dp 并带双语可读名；收起状态按 roomId 存本机 SharedPreferences（`PhonePrefsStore.isPixelRoomDialogCollapsed` / `setPixelRoomDialogCollapsed`，存储键私有，不入库、不上传、不进日志）；点小人热区或成员名主动打开聊天时清除该房间的收起记录；审批浮层停在列顶、对话框收起后不隐藏（点按打开既有审批与写操作中心）；白板 / 便签墙 / 目标条 / 成员名牌热区打开场景上方的居中浮层（场景在周围仍可见）；成员列表与房间对象入口保留在对话框的「成员」页签 | 同 electron-office-fullscreen-scene（对话框不挤压场景尺寸）；Android 竖屏（宽小于 600dp）为场景在上、对话框贴底，横屏与宽屏分栏为右侧浮动列（列宽取主区域 28% 落在 288–352dp 且不超过 46%） | 竖屏与横屏的对话框布局、收起 / 展开及重启后保持、点小人后回到房间时对话框展开、审批浮层在列顶 |
| 镜头让位 | `PixelCameraCanvas` 接入 `PixelCamera` 既有 `insetRight`（右侧列宽 + 间距的设备像素，`dialogInsetPx`，间距 16dp、房间最小可视宽 240dp）：对话框展开或审批浮层在列顶时取景为右侧列让位，收起后 insetRight = 0 回到整块主区域；收起 / 展开 / 审批浮层出现消失播一次约 250 毫秒过渡（让位宽度与矩形沿同一条 ease-in-out cubic 插值），减少动态效果直接切；数据更新不重播推近 | 同 Electron camera.ts / PixelShell 的 dialogInsetCss 与 startTransition；横屏与宽屏分栏生效，竖屏对话框不占右侧宽度 | 对话框展开时建筑与热区 / 气泡不被遮挡、收起展开的过渡观感 |
| 场景内只读信息面板 | `android/core` 的 `PixelInworldInfo.kt`（decodeInworldInfo / computeInworldPanels / toInworldDrawLayer / inworldPanelsSignature，另有用已解码信息的重载供逐帧重算）与 app 的 `PixelInworldOverlay.kt`：图形（面板底与 1 源像素边框、任务状态形状 active 实心方块 / review 空心方框 / blocked 叉形、待办勾选框、阶段进度分段、工具标记）画进位图（瓦片与家具之上、小人之下，色值只取既有图集调色板槽位）；文字为 Compose 叠层（面板合并读屏为组、每行双语可读名、不拦截指针、不进焦点、位于气泡与名字标签之下）；与任一可见小人的身体框或状态图标相交时只留图形；镜头 CSS 缩放小于 3 时每面板一行摘要并省略截断；数据来自 stateSnapshot 原始 JSON、只在内存 | 同 electron-office-inworld-info 的几何、避让、摘要与文案；小镇全景与 Bot 私聊不显示 | 四类面板与家具对齐、小人经过时文字避让、缩放较小时的摘要单行、读屏朗读 |
| 昼夜与四季 | `android/core` 的 `PixelDaylight.kt`（phaseAtHour / seasonAtMonth / seasonGroundTile / seasonTreeTile / daylightOverlay / mixPalette / lampGlow / townTreeCells / townLampCells 与分钟节流器 DaylightTracker）与 app 的 `rememberPixelDaylight`：按本机时钟（可注入）在动画时钟每一拍检查、同一分钟最多重算一次，档位或季节变化才更新并重绘；页面不可见不读钟；减少动态效果直接切档；渲染按季节取草地与装饰树、按公式画路灯（灯格跳树格，路灯瓦片的草地槽位置透明以露出季节 / 预混合草地），傍晚 / 夜晚把非灯光场景瓦片的调色板与 dusk / night 色预混合（约 0.28 / 0.52）并在路灯格与四周一圈叠 daylight.lamp 光晕；亮窗、路灯灯柱与灯头、「!」、小人与状态图标保持原色；场景外底色不参与；建筑内部不变色 | 同 electron-office-daylight 的档位规则（6–17 白天、18–20 傍晚、21–5 夜晚）、季节规则（3–5 春、6–8 夏、9–11 秋、12–2 冬）、预混合透明度与树 / 路灯位次；色值只取 PixelTokens.DAYLIGHT_DUSK / NIGHT / LAMP 与既有图集槽位 | 傍晚 / 夜晚的压暗与暖色光晕、四季草地与树、亮窗与路灯不被压暗、改系统时间后一分钟内切档 |
| 新增文案 | 以上全部界面文案经 `tr(zh, en)`（I18n）中英双语；像素字体是 GB2312 子集，徽标符号用 ■ ◆ | English 模式无未本地化中文；数据（任务目标、待办正文、目标标题、阶段标题、工具名、群名）不翻译 | 切换语言后各处文案 |
| 私聊可收起对话框（fix-android-pixel-private-chat-collapse 追加） | 私聊不再整页替换：`PixelOfficeScreen` 在私聊打开时保留农场 / 小镇 / 房间背景（背景为房间时，房间自己的对话框、审批浮层、把手与场景浮层让位，镜头不为它们让位），按 `PixelChatPolicy.layoutModeForWidthDp` 叠加可收起的私聊对话框 `PixelBotChatView`（标题区紧凑双行：标题单行省略 + 心数 + 收起聊天 + 返回 / 分段 + 旁路；可点控件不小于 48dp 并带双语可读名）；收起时主体只隐藏不卸载（`paneHidden`）并清焦点，只剩不小于 48dp 的把手；收起状态按 botId 存本机（`PhonePrefsStore.isPixelBotDialogCollapsed` / `setPixelBotDialogCollapsed`，私有键与房间的互不复用，不入库、不上传、不进日志），主动打开私聊（收件箱 / 搜索结果、私聊内、农场、小镇、房间）清除该 Bot 的收起记录；返回键在旁路未打开时（含收起态）直接关闭私聊 | 同 Electron 像素版私聊与群聊共用的可收起 chat-dialog（`pixel-office-chat-dialog-toggle`）与 Android 群聊 `PixelRoomDialog` 的收起 / 展开口径；不改群聊对话框、长消息展开 / 收起与 Electron | 宽屏 / 横屏右侧浮层列与竖屏贴底对话框的布局、收起后草稿与滚动位置保留、背景为房间时不出现两个对话框、返回键与把手、切换 Bot 不串收起状态 |
| 群聊键盘、私聊标题、待处理卡限高、对比度与更多菜单（fix-android-pixel-chat-ime-and-layout 追加） | 群聊竖屏外层 Column `consumeWindowInsets(WindowInsets.ime)`（与私聊方案 B 同口径：只声明键盘 insets 已处理、不自己 padding，宽屏分支不加，不改 AndroidManifest / MainActivity 与 RoomChatPage 的 imePadding）；私聊 `PixelChatPanel` 第 1 行只留标题（weight / 单行省略）+ 收起聊天 + 返回（≥48dp），心数移到第 2 行 `Spacer(weight)` 之后的行尾（群聊 / Agent 仍不显示）；`DockArea` 新增可选 `maxHeightCap: Dp?`，在默认上限（可用高度一半、钳 120dp 下限）之后再 `minOf`，`BotChatPage` / `RoomChatPage` 用 `BoxWithConstraints` 传 `minOf(maxHeight*0.45f, (maxHeight-96dp).coerceAtLeast(0dp))` 给输入卡 / 发送钮预留 ≥96dp（经典全屏页走同一页面也生效：键盘收起时上限由可用高的一半收到容器高的 0.45 倍，卡内可滚动、不遮输入区；键盘弹起时仍取默认上限）；`ChatComposer` 不再用 `AppColors()` 的 inkMuted / subtleFill / cardBorder（PixelHudTheme 未覆盖 LocalExtendedColors，浅色系统下深色字压深色卡只有 1.12:1），占位与禁用态箭头改 `MaterialTheme.colorScheme.onSurfaceVariant`、禁用圆底与加号底 `onSurface.copy(alpha=0.08f)`、边框 `outline`，零硬编码色值，对比度测试读 `testdata/design/tokens.json` 实算像素 / 经典浅 / 经典深三组 WCAG（占位 5.64 / 6.72 / 7.9:1 ≥4.5，禁用箭头 ≥3）；`ShellTopBar` 「更多」菜单的刷新 / 设置 / 连接详情改 `tr()` 跟随应用内语言（StatusPill / 版本警告等其它 stringResource 不在范围）。不改 `PixelTheme.kt`（LocalExtendedColors 暗色覆盖登记后续），不改聊天发送 / 草稿 / 离线队列 / 附件 / 语音逻辑，不新增 delta-spec / delta-tech | 对齐 Electron 像素版同一 chat-dialog 在竖屏软键盘下的可见性、私聊标题可读性与主题色对比度口径；方案 A 全局 adjustResize 按老板 12-23 决定暂缓 | API 36 竖屏 411dp：群聊弹键盘时输入框 / 发送键在键盘上方、私聊标题第 1 行显示 Bot 名、长待处理卡 + 键盘时 composer 可见、占位 / 箭头实测颜色与对比度、中文界面更多菜单显示中文（截图与坐标见 ~/.local/share/dsh-handoff/fix-android-pixel-chat-ime-and-layout/evidence/emulator/） |
| 待处理卡焦点保底与上限说法更正（fix-android-pixel-chat-followups 追加） | `DockArea` 用 `onFocusChanged` 跟踪卡内焦点：焦点在待处理卡内时上限保底 120dp（实际高度仍不超过容器剩余高），横屏 + 键盘下打字时卡片不再归零；失焦后按原 cap 让位给输入卡 / 发送钮，页面 cap 公式不变。更正上一行：「键盘弹起时仍取默认上限」不成立——`BoxWithConstraints` 是 Column 的无 weight 子项，拿到的是扣掉前面固定兄弟后的剩余高，0.45 倍通常小于可用高一半，键盘弹起与否上限通常都由 cap 决定。`PixelHudTheme` 覆盖 `LocalExtendedColors` 的扩展色改动已按老板决定（HUD / 聊天面板跟随主题）撤出本单，另立后续单让像素主题整体跟随团队主题 / 强调色 / 本机明暗。不新增 delta-spec / delta-tech | 正在作答的卡片保持可见；HUD 与聊天面板的主题跟随仍按既有规格，由后续单实现 | 结构测试 `scripts/android-pixel-chat-followups.test.mts` 与编译；横屏 + 键盘的焦点保底待模拟器复验；发送键下缘约 19px 被键盘压住不在本批 |
| 像素 HUD 与面板跟随主题（fix-android-pixel-hud-theme-follow 追加） | `PixelHudTheme` 不再套固定深色：继承 `AppTheme` 的团队主题（内置与 my-* 自定义）、强调色与本机外观明暗，只换像素字体、0 圆角，以及强调色上的文字（纯黑 / 纯白取对比度较高者，任意强调色不低于 4.5:1）。HUD、聊天面板、卡片、对话框与场景上的文字叠层改取 `MaterialTheme` 槽位与 `AppColors().semantic`；像素子树的弱化文字透明度 0.7，链接带 `linkContainer` 底色；审批停靠条与「等待处理」徽标用 `warningContainer`；解锁烟花按 Electron 用强调色 / 成功色 / 警示色。更正第 300 行「像素皮肤」：该行「像素配色全部取自共享设计令牌」对 HUD 与面板已不成立，像素 HUD 已跟随主题；`PixelTokens` 只用于场景。场景 Canvas 色板仍固定，经典界面默认配色不变。无 delta（不新增 delta-spec / delta-tech） | 与 Electron `--px-*` 同口径：HUD 与面板随主题变化，场景不变；系统高对比度回退在 Android 仍未收口，是既有缺口，另立变更处理，不是豁免 | 结构与对比度测试 `scripts/android-pixel-hud-theme-follow.test.mts` 与编译；切换外观、团队主题与强调色后的即时变化和观感待模拟器复验 |

处置说明：本变更不新增像素办公室 MUST，也不新增 delta-spec / delta-tech。上文「pixel-office 新增需求登记」里 `pixel-office-camera`、`pixel-office-scene-furniture`、`pixel-office-inworld-info`、`pixel-office-scene-hit-targets`、`pixel-office-speech-bubbles`、`pixel-office-chat-dialog-toggle` 各行写明的「Android 像素办公室暂无对应能力，缺口由里程碑 `android-pixel-parity` 对齐」是登记行原文，保持不动；其中镜头让位、家具、信息面板、热区、气泡与对话框各项的 Android 侧落点以本小节为准。与 Android 经典界面 MUST 的冲突沿用既有处置表行：`android-dsbot` 一节 `needs-you-summary` 的冲突行（落点为该规格的 MODIFIED delta）与 `a11y-baseline` 等显式豁免行按原处置（像素办公室按对等基线即 Electron 像素版实现，基线注明为像素办公室），本变更不改 `specs/android-dsbot.yaml`、不新增冲突行。

- 回归门不变：`config.yaml` 与 `AGENTS.md` 不改，完整回归仍按严格命令执行；`:app:compileDebugKotlin` 与 `assembleDebug` 只作任务门。
- 后续分工：玩家化身、村民互动、公告栏、日历归 `android-pixel-avatar`；农场与收获归 `android-pixel-farm-growth`。

### 玩家化身、村民互动、公告栏与日历（android-pixel-avatar）

本变更按 Electron 归档后的行为基线（pixel-town-map 的玩家化身、electron-office-idle-stroll / actor-interaction / ambient-actors 的互动表现、pixel-town-bulletin-board、pixel-town-calendar）把 Android 像素办公室对齐到玩家化身、村民互动表现、公告栏与小镇日历；场景布局、寻路、Scene 输出与 expected 快照沿用 `android/core` 既有实现，不改场景逻辑与 golden，不新增 DS-Bot 端点、写调用、设计令牌、图集或像素资产，不新增 delta-spec / delta-tech。本小节只追加，不改上文的 Electron 需求登记行与旧 Android 缺口行；上一小节里「玩家化身、公告栏、日历……不在本变更（归后续变更）」与「后续分工」两处以本小节为准。

| 项 | 对齐落点（Android 实现） | 与 Electron 的口径 | 待真机核对项（老板侧） |
|---|---|---|---|
| 化身、公告栏与日历的纯逻辑 | `android/core` 的 `PixelAvatar.kt`（BEAT_MS=150、AVATAR_MAX_COORD、avatarLayoutUsable / spawnAvatarCell / avatarRoomOfCell / sanitizeAvatarSaved / restoreAvatar / planClickMove / planKeyboardMove / advanceAvatar / avatarFollowFrame / findAdjacentInteractable / villagerInteractables / sanitizeAvatarSeed；另有 doneEffectFor / avatarFacingOverride / ambientVisibleInSeason）、`PixelBulletinBoard.kt`（bulletinBoardCells / bulletinBoardTiles / bulletinBoardRect / bulletinBoardInteractables / pendingKindIcon）与 `PixelTownCalendar.kt`（calendarBoardCells / CALENDAR_BOARD_TILE / calendarBoardRect / calendarBoardInteractables / decodeSchedulesState / epochOf / calendarVisibleTasks / ownerIdOf / localDateKey / localClock / calendarMonthGrid / monthDayCounts / tasksOnDay）；外观用既有 PixelAppearance.avatarAppearance | 对齐 Electron avatar.ts、bulletin-board.ts、town-calendar.ts、done-effect.ts、draw-floor.ts 的 avatarFacingOverride 与 draw-town.ts 的蝴蝶季节过滤；化身不进 Scene / encodeScene / 占用 / 寻路结算，golden 不变；JUnit 移植 Electron 的 avatar / bulletin-board / town-calendar 用例（位置、不可走与不可达、移动中重点、门格进出、镜头柔跟、相邻选择、四态解码与降级、月视图与日列表、哨兵 prompt 零泄漏） | — |
| 玩家化身的渲染、控制与本机存储 | app 的 `PixelAvatarView.kt`：小镇全景与建筑内部画玩家小人（固定专属造型、walk / idle 帧、无状态图标、与小人同画家序和叠层规则）；点按可走格用 core planClickMove 寻路（每步 150 毫秒插值；移动中重点从末步目标重新求路并保留正在走的一步；不可走 / 不可达不动），拖拽平移与双指缩放优先，既有热区与侧栏按钮优先，不提供虚拟方向键；减少动态效果点按直达不播走路动画；走完一步落在门格时经 avatarRoomOfCell / advanceAvatar 自动进出建筑并清剩余路径（进建筑保持本机记住的对话框收起状态）；镜头柔跟用 avatarFollowFrame（保持当前缩放、可用区扣 insetRight、钳在取景目标内、镜头过渡中不抢镜头）；输入门控：全景需化身在室外、建筑内部需化身在当前房间。位置与种子只存本机 SharedPreferences（`PhonePrefsStore.pixelAvatarSeed` / `loadPixelAvatar` / `savePixelAvatar`，按 connection.readHost 隔离，存储键私有；没有主机时静默不读不写），首次收到团队数据后读一次并按当前布局校验恢复，布局变化只用当前化身重校验，只在路径终点停下、进出建筑、直达后保存；不写 DS-Bot、不上传、不进日志 | 同 pixel-office-player-avatar 与里程碑 intake 的 android-input-model；Android 没有键盘，planKeyboardMove 只在 core 保留并配单测，界面不接方向键 | 点按走动与踱步、拖拽与缩放时不误触走动、走到门口自动进建筑与出建筑、重启后回到上次位置、镜头跟随与对话框让位、减少动态效果下直达 |
| 相邻提示与举手朝向覆盖 | 用 core villagerInteractables / findAdjacentInteractable：化身与可见村民（全景室外 Bot / Agent、房间内 Bot）上下左右相邻时，村民头顶出非聚焦的双语提示「对话 / Talk」（不接收指针、不进读屏遍历、不新增热区）；建筑内部同房间的举手（waiting）Bot 表现朝向覆盖为朝向化身（core avatarFacingOverride，只影响取帧，不改 Scene 输出与 golden） | 同 pixel-office-player-avatar 的相邻格交互登记与 pixel-office-actor-interaction 的举手朝向；交互激活仍走既有小人热区 / 成员列表 / 建筑列表（见下方处置说明） | 提示的位置与文字、举手小人转向化身、进出房间时提示出现消失 |
| 完成态动效与环境生物 | status 为 done 的小人在正常动效下按 core doneEffectFor（doneSeen 与 tick）让打勾图标上下跳动并在四周散出四粒 2×2 的 status.done 色粒子，减少动态效果只画静态勾；环境生物按 scene.ambient 两帧轮换、不参与昼夜预混合、不进建筑，蝴蝶只在春 / 夏显示（core ambientVisibleInSeason），减少动态效果取首帧 | 同 electron-office-actor-interaction 的完成动效与 pixel-office-ambient-actors；色值只取既有调色板槽位 status.done，不新增资产与令牌 | 完成瞬间的跳动与粒子、秋冬蝴蝶消失、春夏蝴蝶出现 |
| 公告栏与日历牌 | 小镇全景在广场开放区顶行居中两格画公告栏（有待处理项贴纸张、否则空白板，瓦片取 core bulletinBoardTiles）、最右一格画日历牌（CALENDAR_BOARD_TILE），位置取 core bulletinBoardCells / calendarBoardCells，随场景预混合、层序在广场家具与长椅之上、环境生物与建筑之前；公告栏一个两格宽的透明热区（可读名称含待处理总数）、日历牌一个单格热区，不小于 48dp、双语、与建筑热区同一裁剪与空间顺序；化身相邻时出提示「查看公告栏」/「查看日历」 | 同 pixel-town-bulletin-board 的公告栏位置与贴纸、pixel-office-town-calendar 的日历牌；贴纸有无与面板列表同源 TeamInbox.decode(rawState) 的 count（0.3.x 远端没有 state.inbox 时不贴纸、不列条目），不用顶栏待办计数 | 瓦片与热区对齐、有待处理项时贴纸张、点热区打开面板 |
| 公告栏面板 | `PixelTownBoards.kt` 的 PixelBulletinBoardDialog（role=dialog 像素面板，带可读名称与关闭按钮）：标题 / 总数 / 空态 / 纸条列表，数据与经典收件箱同一来源 TeamInbox.decode（分节 DECIDE / FIX / SUGGEST、种类、来源、摘要与等待文案；密钥请求只显示请求名）；点纸条复用真实作答链路：可作答条目在面板内嵌既有 DockArea 作答卡（core PendingDock.collect + PendingDock.Requests，经聊天控制器的 answerCard），Chat 目标打开像素内对应 Bot 私聊 / 房间聊天（那里有既有停靠区），设置 / 详情类目标退出像素模式并调用既有 connection.openX 打开经典页；作答后不本地乐观改写，等服务器推送的最新快照 | 同 pixel-town-bulletin-board；像素页只读宿主判定接入既有 SecretsSettings.readOnlyReason(rawState)（替换 PixelOfficeScreen 写死的 readOnlyHost=false），只读宿主下面板仍可查看并显示「此 DSH 为只读」，面板自身拦截作答入口，写入口由既有只读逻辑禁用 | 列表分组与文案、点纸条展开作答卡并作答成功、进入对话、只读宿主下的只读提示、无统一收件箱的远端显示空态 |
| 小镇日历面板 | `PixelTownBoards.kt` 的 PixelCalendarDialog（role=dialog）：只调用既有只读 schedules 端点（ManageApi read），经 core decodeSchedulesState 独立解码并按应答降级（available:false 提示需在 DSH 插件页开启 Automation tasks，bot/not-found 提示此远端不支持，其它失败提示加载失败且可关闭）；月视图周一起始、默认本地今天、可前后切月，有日程的日子带形状符号与可读名称，可按村民或建筑过滤；日列表按时间顺序显示本地时刻 / 标题 / 归属（botId 优先 roomId，带 roomId 的 Bot 任务注明群聊，未匹配显示未归属）/ 启用或暂停 / 重复规则与下次运行文案（只复用 Schedules 的公共函数，日历任务经 prompt 固定空串的桥接）；点日程关闭日历并调用既有 onOpenSettings 打开设置 | 同 pixel-office-town-calendar；CalendarTask 没有 prompt 字段，不读取、不显示、不记录（单测用哨兵断言零泄漏）；Android 没有 Electron 的 schedule-row-<id> 自动定位高亮，点日程只打开设置页 | 月视图与切换月份、筛选、日列表文案与时区、降级提示、点日程进设置 |
| 新增文案 | 以上全部界面文案经 `tr(zh, en)`（I18n）中英双语；徽标符号用像素字体 GB2312 子集里有的 ■ ◆ ◇ | English 模式无未本地化中文；数据（任务标题、Bot 名、群名、摘要）不翻译 | 切换语言后各处文案 |

处置说明：本变更不新增像素办公室 MUST，也不新增 delta-spec / delta-tech；上文「pixel-office 新增需求登记」里 `pixel-office-player-avatar`、`pixel-office-actor-interaction`、`pixel-office-ambient-actors`、`pixel-office-bulletin-board`、`pixel-office-town-calendar` 各行写明的「Android 像素办公室暂无对应能力，缺口由里程碑 `android-pixel-parity` 对齐」是登记行原文，保持不动，Android 侧落点以本小节为准。与 Android 经典界面 MUST 的冲突项基线处置如下，均不新增冲突行、不改 `specs/android-dsbot.yaml`：

- 键盘交互：Android 触屏没有键盘 Enter，相邻格交互的「提示 + 确认」在 Android 上以既有小人热区、成员列表与建筑列表为等价入口，公告栏 / 日历牌有自己的热区；不扩大像素场景的键盘遍历豁免，`a11y-baseline` 等显式豁免行按原处置。
- 公告栏作答：沿用 `PendingDockViews.kt` 的公开 Composable `DockArea(...)` 与 core `PendingDock` 的真实作答链路（不使用写死空载荷的占位壳），只读判定沿用 `SecretsSettings.readOnlyReason`；经典「需要你」页与经典收件箱的行为不变（`needs-you-summary` 的冲突行按原处置）。
- 日历：点日程只调用既有 onOpenSettings 打开设置页，不新增路由，也没有 Electron 的 schedule-row-<id> 自动定位高亮；写操作（暂停 / 删除 / 新建）仍只在经典日程页。

- 回归门不变：`config.yaml` 与 `AGENTS.md` 不改，完整回归仍按严格命令执行；`:app:compileDebugKotlin` 与 `assembleDebug` 只作任务门。
- 后续分工：农场与收获、作物成长归 `android-pixel-farm-growth`。

### 农场、本机账本与小镇成长（android-pixel-farm-growth）

本变更按 Electron 归档后的行为基线（farm-crops / farm-map / farm-harvest、town-ledger / town-friendship / town-development / town-daily-news 与 PixelShell 的农场、growth、DailyNewsPanel 部分）把 Android 像素办公室对齐到农场与收获、本机账本、好感度、小镇发展（项目瓦片 / 社区告示 / 烟花）与小镇日报（信箱）；场景布局、寻路、Scene 输出与 expected 快照沿用 `android/core` 既有实现，不改场景逻辑与 golden，不新增 DS-Bot 端点、写调用、设计令牌、图集或像素资产，不新增 delta-spec / delta-tech（design `no-delta-spec`）。本小节只追加，不改上文的 Electron 需求登记行与旧 Android 缺口行；上一小节「后续分工：农场与收获、作物成长归 android-pixel-farm-growth」以本小节为准。

| 项 | 对齐落点（Android 实现） | 与 Electron 的口径 | 待真机核对项（老板侧） |
|---|---|---|---|
| 农场纯逻辑 | `android/core` 的 `PixelFarmCrops.kt`（buildFarmCrops：rooms 任务按群成垄、bots 私聊任务成菜园，七档作物 / 四档果树形态由任务状态与时长推出，CROP_SPECIES 固定顺序）、`PixelFarmMap.kt`（farmSignCell / farmBuildingOrder / orderedFarmPlots / buildFarmLayout：农舍在 (0,0)、出货箱在 (2,0)、菜园固定第 1 行、群垄从第 3 行起每垄两行；cropTileId / treeTileId / farmFramingPx）、`PixelFarmHarvest.kt`（farmWalkable / planFarmPath / cropHarvestState / farmHarvestView / parseHarvestMarks / serializeHarvestMarks：done 且未标记为可收获、满 3 天自动入箱、本机标记 30 天淘汰；farmBinCounts 按今天 / 昨天与固定种类顺序计数，不看本机标记；farmAdjacentInteractables）；JUnit 移植 Electron 的 farm-crops / farm-map / farm-harvest 用例并读取冻结夹具 `testdata/pixel-office/farm` | 对齐 Electron 同名模块；农场不进小镇布局、寻路与 golden。Electron 的 farm-harvest.ts 与 town-ledger.ts 各有一个语义不同的 `localDayKey`，Kotlin 同包不能重名：农场内部键命名为 farmLocalDayKey / farmPreviousDayKey，账本日期键沿用 localDayKey（YYYY-MM-DD） | — |
| 本机账本、好感度、发展与日报的纯逻辑 | `android/core` 的 `PixelTownLedger.kt`（roomTaskList / computeTownLedger / parseTownLedgerCache / serializeTownLedgerCache / usageBotDays / ledgerValue：按任务 id 去重、缓存保留远端已清理的任务、换版本或主机重算、usage 缺失或非法行降级）、`PixelTownFriendship.kt`（sanitizeCount / heartCount / unlockedDecorations / friendshipOf / friendshipStates / friendshipHearts / roomFriendshipDecorations / openAreaFriendshipDecorations：心数 = min(10, floor((完成任务 × 2 + 往来日) / 10))，畸形输入封顶 10 心）、`PixelTownDevelopment.kt`（parseTownProjects 严格解析 `assets/pixel/town-projects.json` / unlockedProjects / nextProject / projectProgress / resolveProjectTiles / projectBoardCell / projectBoardInteractables / parseTownCelebrated / serializeTownCelebrated / newlyUnlockedProjects）、`PixelTownDailyNews.kt`（previousDayKey / recentNewsDays / parseDailyNewsReadDay / serializeDailyReadDay / isDailyNewsUnread / mailboxCell / mailboxTile / mailboxRect / mailboxInteractables / pendingItemAt / earliestPendingAt / truncateGoal / buildDailyNews 四栏与降级）；`PixelAvatar.kt` 的 AvatarAction 补 OpenProjects / OpenMailbox；JUnit 移植 Electron 的 ledger / friendship / development / daily-news 用例（合成 usage 带合法 now，缺 / 非法 now 单独降级） | 对齐 Electron 同名模块；时刻、时区一律注入，不读系统时钟、不用随机。项目表只有仓库根一份，经既有 syncPixelAssets 复制进 APK，app 用 core parseTownProjects 解析（缺失 / 畸形按空表降级） | — |
| 农场视图、收获与出货箱 | app 的 `PixelFarmView.kt`：小镇全景主路行最东格画农场路牌（tile.town-farm-sign，core farmSignCell）并叠不小于 48dp 的透明热区，标题行有「农场」入口；农场由 PixelOfficeScreen 的内部视图态承载（不扩 PixelNavLevel），面包屑「小镇 › 农场」可点回全景，进入后只渲染农场画布、读屏等价作物列表与热区，小镇化身位置与朝向不变。农场化身每次进入从 FARM_SPAWN 出现、不持久化；点按可走格沿 core planFarmPath 以 150 毫秒每格移动（移动中重算、不可走 / 不可达不动），拖拽平移 / 双指缩放与热区优先，不提供虚拟方向键，减少动态效果点按直达。可收获作物在画布右下角叠收获子热区；作物列表按垄显示群名与果树形态、私聊菜园分组与空态，每株为可聚焦按钮（可收获时带「可收获」与「收获」按钮）；相邻可收获作物 / 出货箱出非聚焦双语提示「收获」/「看出货箱」。收获立即隐藏并播既有 HARVEST 音效（静音 / 后台不发声，减少动态效果不播动效），taskId→updatedAt 写入 `PhonePrefsStore.loadPixelHarvest` / `savePixelHarvest`（按 connection.readHost 隔离，host 为空不读不写，只存 id 与时间戳）。出货箱热区 / 按钮打开 PixelFarmBinDialog（role=dialog，今天 / 昨天按固定种类顺序的计数与空态，不显示金额 / 货币 / 产出）。点群垄作物 / 列表行经 PixelOfficeScreen 实现的 onOpenRoomBoard 打开既有经典任务面板；点菜园作物打开 PixelFarmPrivateTaskCard（只读：标题、归一化状态、开始 / 更新时间、所属 Bot 可读名、「打开私聊」走既有像素 Bot 私聊入口；不显示 summary / error / result） | 同 pixel-town-harvest 的农场视图与收获；Android 没有键盘方向键，相邻提示只作发现性提示，以收获按钮 / 作物列表与出货箱热区为等价入口 | 农场入口与路牌、农场瓦片、化身走动、收获与音效、出货箱面板、任务面板与私聊卡 |
| 成长显示与账本接线 | app 的 `PixelTownGrowth.kt`：townGrowthPaint（项目瓦片、社区告示牌与开放区装饰的绘制数据，PixelBitmapRenderer.drawPixelTownScene 新增 growth 参数，按昼夜预混合）、PixelProjectsDialog（role=dialog：全镇累计完成任务数、已完成项目名与门槛、下一个项目与进度条（progressbar 语义 + 可见当前 / 门槛文字）、全部完成 / 空态、只读、「数值来自本机推算」）、PixelTownFireworks（首次解锁项目在小镇全景播一次约 1.2 秒的像素烟花覆盖层，无焦点元素；减少动态效果 / 非全景不播但仍记为已庆祝）、FriendshipHearts（十颗像素心 + n/10 文字，role=img）。PixelOfficeScreen 在线且主机键有效时按团队任务变化经 core computeTownLedger 重算，换主机或恢复在线时用既有 ManageApi 只读一次 `api.read("usage", Usage.Requests.view(zone))`（按主机丢弃旧应答，失败 / 畸形按 usage=null 降级），缓存经 `PhonePrefsStore.loadTownLedger` / `saveTownLedger`、已庆祝经 `loadTownCelebrated` / `saveTownCelebrated` 按主机存本机；离线或主机不符 totalCompleted=0、好感度为空（不串账）。小镇全景按 core resolveProjectTiles 画喷泉 / 石板 / 路灯 / 花坛 / 招牌 / 拱门（按表顺序覆盖、不改布局 / 寻路 / 占用），社区告示牌 tile.town-project-board 画在 core projectBoardCell 并叠热区与化身相邻提示「查看社区告示」；好感度：房间对象浮层（PixelRoomObjectSheet）成员页签每张名片显示心数、「一起完成的任务」「来往天数」与说明，像素内 Bot 私聊标题区显示同款心数（群聊不显示），工位旁装饰用 core roomFriendshipDecorations / openAreaFriendshipDecorations 画 tile.friend-*（家具之上、小人之下，0 心不画，Agent 不展示）。`android/app/build.gradle.kts` 的 syncPixelAssets 把 `assets/pixel/town-projects.json` 复制进 generated/pixelAssets/pixel/，PixelAssetsLoader 读入 PixelAssetsBundle | 同 Electron PixelShell 的 growth 部分与 town-ledger / town-friendship / town-development；usage 只读复用既有端点，不新增请求与写调用；Android 的心形图标用 Canvas 画像素心，不用字体符号 | 项目瓦片与覆盖、社区告示牌与面板、首次解锁烟花、名片与私聊标题的心数、工位旁装饰、切换主机后不串账 |
| 信箱与小镇日报 | app 的 `PixelDailyNewsView.kt`：小镇全景在 core mailboxCell（开放区顶行倒数第二格，缺省 / 冲突不画）画 tile.town-mailbox（已读）或 tile.town-mailbox-flag（未读：已读日期 ≠ 本机今日，日界按当前时刻与系统时区），叠不小于 48dp 的热区与化身相邻提示「查看小镇日报」；打开信箱即写今日已读（`PhonePrefsStore.loadDailyNewsReadDay` / `saveDailyNewsReadDay`，只存 {version:1, day}，写失败仍打开、旗标保留），未读变化进小镇静态重绘签名。PixelDailyNewsDialog（role=dialog）：顶部最近 7 天日期切换（core recentNewsDays，跨日 / 拨钟滚出窗口回今天）；今日显示四栏——昨日收成（按 Bot 分组、未归属排最后、目标按 core truncateGoal）、等你处理（TeamInbox 待处理总数与最早时间戳，等待时长不小于 0）、今日日程（复用既有只读 schedules 端点 + core decodeSchedulesState，当日条数与最近一条，标题空用「未命名日程」；仅在打开 / 刷新时读一次，不轮询）、小镇新闻（新解锁项目与心数增量）；回看日只显示昨日收成与小镇新闻并显示注记；数据源不可用按 core buildDailyNews 返回 null 隐藏对应栏，usage 不可用隐藏新解锁的心；只读、不显示 prompt、不记录任务正文 | 同 Electron DailyNewsPanel 与 town-daily-news 的视图部分；usage 应答由 PixelOfficeScreen 现有状态传入并按主机隔离（主机不符视为不可用）；不新增端点 / 写调用 / 路由 | 信箱瓦片与未读旗标、打开后旗标消失、日报四栏、7 天回看与注记、日程降级、跨主机不串 |
| 新增文案 | 以上全部界面文案经 `tr(zh, en)`（I18n）中英双语，键与中文沿用 Electron ShellStrings（farmCrop* / farmTree* / farm* / farmBin* / townProject* / projects* / friendship* / growthLocalNote / mailboxLabel / avatarMailbox / dailyNews*）；`avatarPromptText` 补 avatarProjects / avatarMailbox | English 模式无未本地化中文；数据（任务标题、Bot 名、群名）不翻译；群名缺失给双语占位不显示原始 id | 切换语言后各处文案 |

处置说明：本变更不新增像素办公室 MUST，也不新增 delta-spec / delta-tech。与 Android 经典界面 MUST 的冲突项基线处置如下，均不新增冲突行、不改 `specs/android-dsbot.yaml`：

- 键盘交互：Android 触屏没有键盘方向键，农场用点按寻路（core planFarmPath）与拖拽 / 缩放；农场与小镇的相邻提示（「收获」/「看出货箱」/「查看社区告示」/「查看小镇日报」）只作发现性提示，不接收指针、不进读屏遍历，动作以收获按钮 / 作物列表、出货箱热区、社区告示牌热区、信箱热区为等价入口。
- 只读数据：账本的 usage 只读复用既有 ManageApi read 端点（与用量页同一来源），日报的 schedules 只读复用既有日历路径；不新增写调用、端点或路由，不写 DS-Bot。
- 本机存储：收获标记、账本缓存、已庆祝项目、日报已读日期都只存本机 SharedPreferences，按 connection.readHost 隔离，只存 id / 计数 / 日期 / 时间戳，不存任务正文、不上传、不进日志。
- 回归门不变：`config.yaml` 与 `AGENTS.md` 不改，完整回归仍按严格命令执行；`:app:compileDebugKotlin` 与 `assembleDebug` 只作任务门。
