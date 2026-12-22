# 变异核验

每项只改一处生产代码，在 /tmp 克隆里跑 `go test -count=1 -timeout 60s ./...`。基线与全部复原后均退出 0，克隆无残留改动。

| 变异 | 退出码 | 打红的测试 |
|---|---|---|
| m1 dsh 目标改成 dsh-web 的 13080 | 1 | TestTargetsAreHardcoded |
| m2 agent 放行表外服务号 | 1 | TestAgentRefusesUnknownService |
| m3 允许列表改放 VerifyPeerCertificate | 1 | TestAllowListSurvivesSessionResumption |
| m4 去掉单 IP 并发限制 | 1 | TestLimiter |
| m5 允许文件缺失时放行 | 1 | TestSSHRefusals |
| m6 不发 PROXY 头 | 1 | TestAbortedDownloadReleasesTarget, TestAbortedIdleConnectionReleasesTargetAndSlot, TestForwardsBytesAndSourceAddress, TestLogsCarryMetadataOnly, TestPerServiceLimitsAreIsolated, TestReconnectReplacesOldAgent |
| m7 给 sshd 也发 PROXY 头 | 1 | TestSSHAllowedDevice, TestSSHRevocation |
| m8 不核对 agent 名字 | 1 | TestAgentAuthentication/名字不在列表 |
| m9 会话期间不复查吊销 | 1 | TestSSHRevocation |
| m10 不传递半关闭 | 1 | TestAbortedIdleConnectionReleasesTargetAndSlot, TestClosesFastWithoutAgentOrTarget, TestForwardsBytesAndSourceAddress, TestReconnectReplacesOldAgent |
| m11 客户端断开后不关家里一侧 | 1 | TestAbortedIdleConnectionReleasesTargetAndSlot |
| m12 所有服务共用一个限流器 | 1 | TestPerServiceLimitsAreIsolated |
| m13 日志混入转发内容 | 1 | TestLogsCarryMetadataOnly |
| m14 新 agent 不取代旧连接 | 1 | TestReconnectReplacesOldAgent |
| m15 允许文件坏行被忽略 | 1 | TestSSHRefusals |
| m16 自报名字不与证书核对 | 1 | TestAgentAuthentication |
| m17 没有 agent 时不关闭 | 1 | TestAgentAuthentication, TestClosesFastWithoutAgentOrTarget |
| m18 本机拨号超时放宽到 3 秒 | 1 | TestClosesFastWithoutAgentOrTarget |

核验过程中发现并补上的缺口：

- m8 首轮未被打红：冒名者自报的名字与证书不符，被后一道检查顺带拦下。已让冒名者自报名字与证书一致，单独重跑后打红（上表为重跑结果）。
- m11 首轮未被打红：缺「空闲连接被异常断开」的场景。已补 `TestAbortedIdleConnectionReleasesTargetAndSlot`。
