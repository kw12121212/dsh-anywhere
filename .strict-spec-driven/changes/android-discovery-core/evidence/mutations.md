# 变异核验

每项只改一处生产代码，在 /tmp 克隆里跑 ServiceConfigTest、HomeConnectorTest、HomeDirectoryTest、ConnectorTest。基线与复原后均退出 0，克隆无残留改动。

| 变异 | 退出码 | 打红的测试 |
|---|---|---|
| r1 关掉主机名校验 | 1 | ConnectorTest.directConnectorVerifiesHostname, HomeConnectorTest.impostorOnPublicRouteStopsRouting, HomeConnectorTest.trustMatrix, HomeConnectorTest.wrongCertificateOnLanMeansNotHome |
| r2 Tailscale 一律认系统证书 | 1 | HomeConnectorTest.earlyFailureStartsNextImmediately, HomeConnectorTest.stickyRouteFailureFallsBackQuicklyAndHangFallsBackAfterGrace, HomeConnectorTest.tailscaleStartsAboutTwoSecondsIn, HomeConnectorTest.tailscaleUsesTunnelDialAndOthersGoDirect 等 6 项 |
| r3 局域网错证书当安全错误 | 1 | HomeConnectorTest.wrongCertificateOnLanMeansNotHome |
| r4 公网错证书继续换路 | 1 | HomeConnectorTest.impostorOnPublicRouteStopsRouting, HomeConnectorTest.lanAlreadyInFlightMayStillWinAfterImpostor, HomeDirectoryTest.servicesUseTheirOwnTrustAndRoutes |
| r5 三条路线同时启动 | 1 | HomeConnectorTest.acceptedButSilentPeerDoesNotBlock, HomeConnectorTest.atHomeOnlyLanIsUsed, HomeConnectorTest.awayUsesRelayWithinOneAndAHalfSeconds, HomeConnectorTest.earlyFailureStartsNextImmediately 等 12 项 |
| r6 不记住路线 | 1 | HomeConnectorTest.networkChangeReturnsToLan, HomeConnectorTest.stickyRouteFailureFallsBackQuicklyAndHangFallsBackAfterGrace, HomeConnectorTest.stickyRouteIsNotRacedWhileSlow |
| r7 网络变化不清记忆 | 1 | HomeConnectorTest.networkChangeReturnsToLan |
| r8 旧连接可改写新选择 | 1 | HomeConnectorTest.connectionStartedBeforeChangeCannotOverwriteChoice |
| r9 已选路线不独占 | 1 | HomeConnectorTest.atHomeOnlyLanIsUsed, HomeConnectorTest.networkChangeReturnsToLan, HomeConnectorTest.stickyRouteFailureFallsBackQuicklyAndHangFallsBackAfterGrace, HomeConnectorTest.stickyRouteIsNotRacedWhileSlow |
| r10 提前失败仍按时间表 | 1 | HomeConnectorTest.earlyFailureStartsNextImmediately |
| r11 落败的连接不关闭 | 1 | HomeConnectorTest.acceptedButSilentPeerDoesNotBlock |
| r12 总时限放宽到一分钟 | 1 | HomeConnectorTest.allFailedReportsEachRouteWithinDeadline |
| r13 不设读超时 | 1 | HomeConnectorTest.readTimeoutAppliesAfterConnecting |
| r14 Tailscale 不走内嵌节点 | 1 | HomeConnectorTest.tailscaleUsesTunnelDialAndOthersGoDirect |
| r15 不报告切换中 | 1 | HomeConnectorTest.stickyRouteFailureFallsBackQuicklyAndHangFallsBackAfterGrace |
| r16 冒充后正在进行的局域网也放弃 | 1 | HomeConnectorTest.lanAlreadyInFlightMayStillWinAfterImpostor |
| r17 不认识的目标也连 | 1 | HomeConnectorTest.onlyKnownTargetsAndOnlyTls |
| r18 家里信任改用系统根证书 | 1 | ConnectorTest.clientsAcceptConnector, HomeConnectorTest.acceptedButSilentPeerDoesNotBlock, HomeConnectorTest.atHomeOnlyLanIsUsed, HomeConnectorTest.awayUsesRelayWithinOneAndAHalfSeconds 等 21 项 |
| r19 不出示设备证书 | 1 | HomeConnectorTest.trustMatrix |
| r20 备用根不生效 | 1 | HomeConnectorTest.trustMatrix |
| r21 接受别的主机名 | 1 | HomeDirectoryTest.badDocumentKeepsCache, HomeDirectoryTest.rejectsWholeDocument |
| r22 dsh 可与发现共用端口 | 1 | HomeDirectoryTest.rejectsWholeDocument |
| r23 dsh 经 Tailscale 认系统证书 | 1 | HomeDirectoryTest.servicesUseTheirOwnTrustAndRoutes |
| r24 缓存不绑定配置 | 1 | HomeDirectoryTest.cacheLifecycle |
| r25 缓存永不过期 | 1 | HomeDirectoryTest.badDocumentKeepsCache, HomeDirectoryTest.cacheLifecycle |
| r26 失败时不用旧内容 † | 1 | HomeDirectoryTest.badDocumentKeepsCache, HomeDirectoryTest.cacheLifecycle |
| r27 不处理 304 † | 1 | HomeDirectoryTest.cacheLifecycle |
| r28 发现内容不限长度 † | 1 | HomeDirectoryTest.badDocumentKeepsCache |
| r29 错误码不看 ok | 1 | HomeDirectoryTest.gatewayErrors |
| r30 配置里的地址被发现内容覆盖 | 1 | HomeDirectoryTest.configAddressWinsAndDiscoveryFillsGaps |
| r31 不用发现内容补路线 | 1 | HomeDirectoryTest.configAddressWinsAndDiscoveryFillsGaps |
| r32 保存注册码 | 1 | ServiceConfigTest.saveKeepsOldOnFailureAndNeverStoresToken |
| r33 接受手机本机地址 | 1 | HomeDirectoryTest.rejectsWholeDocument, ServiceConfigTest.sharedVectors |
| r34 错误里带原文 | 1 | ServiceConfigTest.errorsNeverEchoInput |
| r35 接受重复字段 | 1 | ServiceConfigTest.sharedVectors |
| r36 origin 允许带路径 | 1 | ServiceConfigTest.sharedVectors |
| r37 别处自建 TLS | 1 | ConnectorTest.tlsIsOnlyCreatedInConnector |
| r38 选路失败不归类 | 1 | HomeConnectorTest.allFailedReportsEachRouteWithinDeadline, HomeConnectorTest.impostorOnPublicRouteStopsRouting |

† 首轮结果不算数，修正后单独重跑：r26、r27 首轮变异写法不能编译；r28 首轮没有打红，因为测试用的超长样例本来就不合法，已换成合法但过长的内容。

没有单独变异的一处：系统信任连接不出示设备证书，是因为 TlsTrust 根本没有把设备密钥交给它，改坏需要新增代码；对应行为由 trustMatrix 与 servicesUseTheirOwnTrustAndRoutes 断言。

## 复审修正后（被测提交 2fe4ea8a）
原有 38 项全部重跑，仍全红（r7 按新写法改写）；另加 4 项，编号 r42 未使用。基线与复原后均退出 0。

| 变异 | 退出码 | 打红的测试 |
|---|---|---|
| r39 已放弃的路线仍拨号 | 1 | HomeConnectorTest.routeAbandonedBeforeItStartsNeverDials |
| r40 不串行通知 | 1 | HomeConnectorTest.statusIsReportedInOrder |
| r41 接受同端口不同路线 | 1 | HomeDirectoryTest.rejectsWholeDocument |
| r43 别的目录里同名文件自建 TLS | 1 | ConnectorTest.tlsIsOnlyCreatedInConnector |
