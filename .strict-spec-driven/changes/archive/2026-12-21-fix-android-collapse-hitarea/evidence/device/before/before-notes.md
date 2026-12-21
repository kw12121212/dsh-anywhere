# T1 before 证据（修复前，架构师真机实测）

- 设备：Redmi `427076ea`（Redmi Note 5，Android 9 / API 28）。
- 版本：1.24.1 release（versionCode 12401）。
- 数据：`/tmp/collapse-mock/mock-dsh-server.mjs --port 13089 --reader` 合成 mock（含长 Bot 消息、长 User 消息、长群聊消息），`adb reverse tcp:13089 tcp:13089`，App 保存地址 `http://127.0.0.1:13089/`。
- 现场文件：

| 文件 | 场景 |
| --- | --- |
| `expanded2.xml` | 经典私聊长 Bot 消息展开态（uiautomator dump） |
| `super-expanded2.png` | 展开态截图 |
| `aftermid.xml` | 点同一行右侧空白 (500,1428) 后仍为展开态 |
| `super-after.xml` | 点收起行右侧空白无变化的 XML |
| `super-aftercollapse.png` | 点文字中心 (140,1428) 可正常收起后的截图对照 |
| `pixeldm-expanded.xml` / `pixeldm-expanded.png` | 像素私聊展开态 |
| `pixelroom-expanded.png` | 像素房间群聊展开态（动画界面，截图为准） |
| `pixelroom-aftercollapse2.png` | 像素房间群聊收起对照 |

## 修复前命中区（`expanded2.xml` 实测 bounds）

- 「收起 ▴」可点击节点：`class="android.view.View" clickable="true" bounds="[69,1362][211,1494]"`（约 142×132px，仅文字约 51dp 宽）；其子节点 `content-desc="收起"`、`text="收起 ▴"`；另有 `android.widget.Button` 标记节点 `[69,1362][211,1494]`。
- 气泡外层 `combinedClickable` 节点：`clickable="true" long-clickable="true" bounds="[33,177][1003,1519]"`（整块气泡约 970×1342px）。
- 点击结果：点按钮文字中心 `(140,1428)` → 正常收起到预览态；点同一行右侧空白 `(500,1428)` → 落在展开态外层气泡内容上（设计无操作），无法收起（`aftermid.xml` / `super-after.xml` 证实）。
- 折叠态点气泡任意处都会展开，因此现场表现为「展开能用、收起容易按到对话内容/失效」。

## 根因

`CollapsibleMessageBody` 的切换控件是文字宽度的 `TextButton`（`clickable` 仅 `[69,1362][211,1494]`），外层 `Surface.combinedClickable` 覆盖整块气泡 `[33,177][1003,1519]`；展开态气泡内容点击为无操作。修复把切换控件扩展为整行宽的独立可点击 Row。

- 脱敏扫描：无 `ts.net`、token、Authorization、Bearer、私网主机命中。
