# 变异核验

每项只改一处生产代码，在 /tmp 克隆里跑 DeviceVectorsTest、DeviceEnrollmentTest、GatewaySessionTest。基线与复原后均退出 0。51 项全红。

| 变异 | 退出码 | 打红的测试 |
|---|---|---|
| a1 动态码截断位置错 | 1 | DeviceVectorsTest.totpCodes |
| a2 动态码不补零 | 1 | DeviceVectorsTest.totpCodes |
| a3 接受长度不对的密钥 | 1 | DeviceEnrollmentTest.rejectsMismatchedGrant, DeviceVectorsTest.totpCodes |
| b1 不核对家里证书 | 1 | DeviceEnrollmentTest.approvedEnrollmentIsStoredSealed, DeviceEnrollmentTest.cancelStopsWaiting, DeviceEnrollmentTest.cancelledConfirmationCanBeRepeated, DeviceEnrollmentTest.damagedRecordMeansNotRegistered 等 32 项 |
| b2 不检查锁屏 | 1 | DeviceEnrollmentTest.nothingIsSentUnlessHomeIsVerified |
| b3 失败后不删除新密钥 | 1 | DeviceEnrollmentTest.cancelStopsWaiting, DeviceEnrollmentTest.nothingIsSentUnlessHomeIsVerified, DeviceEnrollmentTest.refusalsAreNamedAndCleanUp, DeviceEnrollmentTest.rejectsMismatchedGrant |
| b4 不核对证书公钥 | 1 | DeviceEnrollmentTest.rejectsMismatchedGrant, GatewaySessionTest.badRenewalKeepsOldCertificate |
| b5 不核对签发者 | 1 | DeviceEnrollmentTest.rejectsMismatchedGrant |
| b6 不核对动态码参数 | 1 | DeviceEnrollmentTest.rejectsMismatchedGrant |
| b7 设备编号不检查 | 1 | DeviceEnrollmentTest.rejectsMismatchedGrant |
| b8 拒绝原因不区分 | 1 | DeviceEnrollmentTest.refusalsAreNamedAndCleanUp |
| b9 冒充者当连不上 | 1 | DeviceEnrollmentTest.nothingIsSentUnlessHomeIsVerified |
| b10 取消不关连接 | 1 | DeviceEnrollmentTest.cancelStopsWaiting |
| b11 走公网中转登记 | 1 | DeviceEnrollmentTest.approvedEnrollmentIsStoredSealed |
| b12 签名不含注册码 | 1 | DeviceEnrollmentTest.approvedEnrollmentIsStoredSealed, DeviceEnrollmentTest.cancelledConfirmationCanBeRepeated, DeviceEnrollmentTest.damagedRecordMeansNotRegistered, DeviceEnrollmentTest.discardRemovesKeyAndKeepsOldRegistration 等 30 项 |
| b13 指纹写法不同 | 1 | DeviceVectorsTest.enrollProofMessage |
| c1 明文保存密钥 | 1 | DeviceEnrollmentTest.approvedEnrollmentIsStoredSealed, GatewaySessionTest.firstLoginAfterEnrollmentNeedsNoSecondConfirmation, GatewaySessionTest.renewalSwitchesCertificateOnNewConnections |
| c2 密文不绑定设备 | 1 | DeviceEnrollmentTest.sealedSecretIsBoundToDevice |
| c3 换密钥不删旧的 | 1 | DeviceEnrollmentTest.reEnrollmentReplacesDeviceAndSession |
| c4 登记不绑定这个家 | 1 | DeviceEnrollmentTest.approvedEnrollmentIsStoredSealed |
| c5 清除登记不删密钥 | 1 | DeviceEnrollmentTest.forgetRemovesEverything |
| c6 登记后不清除旧会话 | 1 | DeviceEnrollmentTest.reEnrollmentReplacesDeviceAndSession |
| d1 证书变化不重建 TLS | 1 | GatewaySessionTest.renewalSwitchesCertificateOnNewConnections |
| d2 不出示设备证书 | 1 | GatewaySessionTest.oneConfirmationLogsInAndSurvivesRestart, GatewaySessionTest.renewalSwitchesCertificateOnNewConnections |
| e1 同一时间步重复提交 | 1 | GatewaySessionTest.badCookiesAreRefused, GatewaySessionTest.codeOfOneStepIsNeverSentTwice, GatewaySessionTest.logoutClearsLocallyAndTellsWhetherHomeConfirmed, GatewaySessionTest.lostReplyRetriesOnceInNextStep |
| e2 时间调回也一直等 | 1 | GatewaySessionTest.codeOfOneStepIsNeverSentTwice |
| e3 不存时间步 | 1 | GatewaySessionTest.codeOfOneStepIsNeverSentTwice |
| e4 丢答复不重试 | 1 | GatewaySessionTest.lostReplyRetriesOnceInNextStep |
| e5 丢答复无限重试 | 1 | GatewaySessionTest.lostReplyRetriesOnceInNextStep |
| e6 没连上也算用掉 | 1 | GatewaySessionTest.unreachableHomeNeitherPromptsNorUsesUpTheCode |
| e7 并发各自登录 | 1 | GatewaySessionTest.burstOfExpiredRequestsConfirmsOnce, GatewaySessionTest.oneConfirmationLogsInAndSurvivesRestart |
| e8 不先查状态就请用户确认 | 1 | GatewaySessionTest.rejectionOfOldCertificateIsDoubleChecked, GatewaySessionTest.revokedDeviceIsToldWithoutConfirmation, GatewaySessionTest.unreachableHomeNeitherPromptsNorUsesUpTheCode |
| e9 首次登录后密钥留在内存 | 1 | GatewaySessionTest.firstLoginAfterEnrollmentNeedsNoSecondConfirmation |
| f1 业务 401 当会话失效 | 1 | GatewaySessionTest.onlyGatewayCodeExpiresTheSession |
| f2 旧请求清掉新会话 | 1 | GatewaySessionTest.burstOfExpiredRequestsConfirmsOnce |
| f3 cookie 发往别的端口 | 1 | GatewaySessionTest.cookieOnlyGoesToTheDshAddress |
| f4 cookie 发往别的主机 | 1 | GatewaySessionTest.cookieOnlyGoesToTheDshAddress |
| f5 cookie 走明文 | 1 | GatewaySessionTest.cookieOnlyGoesToTheDshAddress |
| f6 接受不带 Secure 的 cookie | 1 | GatewaySessionTest.badCookiesAreRefused |
| f7 接受带 Domain 的 cookie | 1 | GatewaySessionTest.badCookiesAreRefused |
| f8 不核实就当吊销 | 1 | GatewaySessionTest.rejectionOfOldCertificateIsDoubleChecked |
| f9 确认吊销后仍留会话 | 1 | GatewaySessionTest.rejectionOfOldCertificateIsDoubleChecked |
| f10 状态未登录不清会话 | 1 | GatewaySessionTest.secretsStayOutOfErrorsAndText, GatewaySessionTest.statusNoticesExpiry |
| f11 退出失败时不清本机会话 | 1 | GatewaySessionTest.codeOfOneStepIsNeverSentTwice, GatewaySessionTest.logoutClearsLocallyAndTellsWhetherHomeConfirmed, GatewaySessionTest.lostReplyRetriesOnceInNextStep |
| f12 会话不落盘 | 1 | GatewaySessionTest.oneConfirmationLogsInAndSurvivesRestart |
| g1 换证不核对公钥 | 1 | GatewaySessionTest.badRenewalKeepsOldCertificate |
| g2 换证后不立即启用 | 1 | GatewaySessionTest.renewalSwitchesCertificateOnNewConnections |
| g3 没到时间也换证 | 1 | GatewaySessionTest.renewalSwitchesCertificateOnNewConnections |
| h1 错误里带答复原文 | 1 | GatewaySessionTest.secretsStayOutOfErrorsAndText |
| h2 登记结果文字带密钥 | 1 | DeviceEnrollmentTest.nothingSecretInText |
| h3 登记信息文字带证书 | 1 | DeviceEnrollmentTest.nothingSecretInText |

首轮有两项不算数，修正后单独重跑（表中是重跑结果）：
- e1 首轮的变异写法不能编译，换了写法
- g3 首轮没有打红：没到时间也去换证时网关会拒绝，结果看不出差别。已补断言「没到时间不发换证请求」（3ba1df48）

App 里的 DeviceKeystore.kt 没有做变异：它依赖系统 Keystore 与确认界面，JVM 上跑不了，只能在手机或模拟器上验证。
