# fix-android-update-resume 回归摘要

- 命令：配置回归去掉完整 e2e（590B），umask 022；HEAD 18406787，树干净。
- 时间：2027-01-01 01:05:56 – 01:10:58，`EXIT=0`，任务门输出 `RESUME_REGRESSION_OK`。

| 项 | 结果 |
|---|---|
| vitest | 190 文件 / 2733 条全过，行覆盖 90.18% |
| Android core | 158 文件 / 1627 条，0 失败 / 错误 / 跳过（基线 157 / 1611）；UpdateDownloaderResumeTest 14 条 |
| Go | 5 项 ok；diagserve、dsh-relay 为 go 缓存结果（本变更不碰 `tools/`） |
| 像素与扫描 | 6 项通过 |
| :app:testDebugUnitTest（不在 590B 内，另跑） | 6 文件 / 45 条，0 失败 |

- 变异 M1–M17 全部先红，还原后 core 与 app 全绿。
- 真实续传探针（临时测试，未入库）：真 HttpSocket 连本机更新服务取 1.28.2 的 APK，在约 30 MB、60 MB 处抛 SocketException，三次请求为 200 / 206 / 206，Range 起点等于已存字节，后两次带 If-Range，没有从头重下，完整 SHA-256 通过。
- 未做：完整 e2e（留发版前）、真机熄屏中断、GitHub 源的真实续传。
- 原始日志在仓库外 `~/.local/share/dsh-handoff/fix-android-update-resume/evidence/`：red-tests.log、mutation-drill.log、regression.log。
