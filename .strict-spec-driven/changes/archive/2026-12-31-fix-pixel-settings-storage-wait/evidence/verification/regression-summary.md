# fix-pixel-settings-storage-wait 验证摘要（脱敏）

- 日期：2026-12-31（Asia/Shanghai）；基点 dev `46a45dba`；被测提交 `6d0f1a0756dc2f88dd5a7ff27ad5c19e83a0e6b7`
- 起因：1.28.2 候选完整回归第 1 次失败，`SettingsPanel.test.tsx:399`「监听 storage 事件」

## 三条敞口：旧用例红、新用例绿

把 preact 副作用推迟 60 毫秒，在副本里跑：

| 用例 | 旧用例失败位置 | 没等到什么 | 新用例等什么 |
|---|---|---|---|
| 监听 storage 事件 | :399 | 监听登记 | 记到 `storage` 登记 |
| 集成页 usage…更新安装二次确认 | :198 | 挂载后的 `update-check` 返回 | 版本号出现 |
| 音效区块跨入口同步 | :367 | 卸载后的监听移除 | 两个监听都已移除 |

- 旧用例逐条单独跑，3 条全红；整份一起跑时，前一条残留的定时器会提前触发副作用，不一定三条都红
- 新文件推迟 0、60、200 毫秒都是 11 过；本 worktree 连跑 10 次，每次 11 过；typecheck 通过
- 产品变异（副本内）4 项都变红：不登记 storage 监听、卸载不移除、不发 update-check、收到 storage 不同步

## per-change 回归（590B，sha256 前缀 `b151f0513cd0164a`）

- 21:43:42 到 21:50:20，默认 umask，**退出码 0**，只跑一次，前后工作树干净
- vitest 190 个文件、2733 条全过，行覆盖 90.18%（与基点相同）；Android core 157 个文件、1611 条、0 失败；Go 5 项 ok（都是实跑）；像素 6 项通过
- 原始日志：仓外 `~/.local/share/dsh-handoff/fix-pixel-settings-storage-wait/evidence/`（0600，不入库）
- 没有跑完整 e2e，留给 1.28.2 候选
