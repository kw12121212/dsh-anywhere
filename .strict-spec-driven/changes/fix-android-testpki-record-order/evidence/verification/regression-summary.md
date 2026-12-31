# 回归摘要

- 命令：per-change 回归（590B，配置命令去掉完整 e2e，sha256 前缀 `b151f0513cd0164a`），umask 0022。
- HEAD `bd5bdb2a`，2026-12-31 22:22:41 至 22:28:13，EXIT=0，跑完工作树干净。之后的提交只动本 change 目录。
- vitest 190 文件 / 2733 条全过，行覆盖率 90.18%。
- Android core 157 文件 / 1611 条，失败 0、错误 0、跳过 0。
- Go 5 项全过（diagfix、diagserve、dsh-relay、dsh-authgw、dsh-access），均为实跑。
- 像素 6 项全过；`npm run typecheck` 单独再跑一次 EXIT=0。
- 没跑：完整 e2e（留给候选的完整回归）。

# 延迟复现（`/tmp` 完整副本，任务 record-sni-last 的命令）

- 旧顺序、两步记录之间停 50 毫秒：RelaySniTest 8 条红 1 条，红在 `RelaySniTest.kt:121`，期望三项，实际只记下两项。
- 新顺序、记证书前和记 SNI 前各停 50 毫秒：157 文件 / 1611 条全过。
- 这条门第一次跑没过：判据要求实际值固定为两项，那次只记下一项。现改为核对失败位置和期望值，实际值是缺尾部的前缀即可；测试替身没有因此改动。
- 延迟加在两步记录之间。`handshakeDelayMs` 停在握手之前，放大不了这段空档。
