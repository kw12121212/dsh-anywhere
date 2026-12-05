# android-team-home after 证据说明（含诚实缺口）

评审（fresh-context review，APPROVE-WITH-NITS）后补充采集与如实标注。采集环境：api31 模拟器（浅色为系统默认、深色经夜间模式切换），mock 13081（--manage --v043 --dock --rich --reader --chat-bars --read-state --notices --outbox）。

## 文件清单

- `api31-light-01-team-full.png` / `api31-dark-01-team-full.png`：团队页全景（头像首字符、时间列、待处理徽标、顶栏 Needs you/Overview 图标）
- `api31-light-02-longpress-sheet.png` / `api31-dark-02-longpress-sheet.png`：非 Main 条目长按底部菜单（含置顶项）
- `api31-light-03-fab-menu.png`（评审后补，与 dark-03 成对）/ `api31-dark-03-fab-menu.png`：FAB 展开新建四项
- `api31-light-04-main-longpress-sheet.png`（评审修复 2 实证）：Main Bot 长按菜单无置顶项（仅 标记已读/移到分组/详情/关闭）
- `smoke-fab-menu.png`：FAB 展开过程冒烟
- `smoke-swipe-markread-before.png`：右滑前——写作搭档行右缘未读点（primary 色像素 (217,119,87)，bounds [1012,871]），时间列 12:50（/mock/live-sync?botTail=bot-3 动态 lastAt）
- `smoke-swipe-reveal.png`：慢速右滑 1.5s 处——行位移、揭示滑动背景（该区域像素 (43,42,38)）
- `smoke-swipe-markread-after.png`：右滑完成后——未读点消失（同位置像素变背景色 (250,249,245)），行回位不消失（dump 确认 写作搭档 仍在列表）

## 评审后发现并修复的缺陷（重要）

`enableDismissFromStartToEnd = unreadNow` 运行期 false→true 切换时，m3 1.4.0 的 draggable anchors
不随之重建（正方向锚点缺失，拖动永远弹回 Settled，confirmValueChange(StartToEnd) 不触发）——
「后变得未读」的行右滑标记已读完全失效。左滑置顶因 EndToStart 恒启用不受影响。
修复：`key(e.id, unreadNow)` 包裹滑动组件，未读翻转时整体重建；修复后在动态切换路径实测右滑
标记已读生效（上述 before/reveal/after 三连即修复后采集）。

## 诚实缺口（未实拍，如实标注）

- **头像图片分支**：mock 团队条目均无图片头像，实拍全部为首字符回退；图片分支复用聊天页已验证的
  `rememberAvatarImage` 通道（Bot/群聊同源），未在团队页单独实拍。
- **滚动位置保持**：代码级保证（连接层 `teamListState` 与连接同生命周期，与已实拍的搜索词保持同一
  上提机制）；模拟器 mock 数据单屏即可容纳，滚动保持未实拍。
- 行内滑动截图中的红色数字「1」是待处理计数徽标（pendingKinds），未读点是行右缘 10dp 圆点，两者不同。
