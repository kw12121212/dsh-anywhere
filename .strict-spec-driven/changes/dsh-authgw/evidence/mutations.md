# 变异核验

每项只改一处生产代码，在 /tmp 克隆里跑 `go test -count=1 ./...`。基线与复原后均退出 0，克隆无残留改动。

| 变异 | 退出码 | 打红的测试 |
|---|---|---|
| g1 不检查吊销（信任 TLS 层） | 1 | TestControlSocketIsPrivateAndOfflineEditsWork, TestRevokedAndExpiredDevices |
| g2 不检查证书过期 † | 1 | TestRevokedAndExpiredDevices |
| g3 未登记设备放行 | 1 | TestCertificateRenewal, TestCertificateRequiredOnBothEntries |
| g4 不校验证书签发者 | 1 | TestCertificateRequiredOnBothEntries |
| g5 重复使用的码计入失败 | 1 | TestConcurrentLoginWithSameCode, TestLoginAndReplay |
| g6 重复使用的码可再次登录 | 1 | TestConcurrentLoginWithSameCode, TestLoginAndReplay, TestTOTPWindow |
| g7 加全局冷却 † | 1 | TestConcurrentLoginWithSameCode, TestLoginAndReplay, TestThrottling |
| g8 锁定期不生效 | 1 | TestThrottling |
| g9 只看原样 token，不处理编码 | 1 | TestJudgePath, TestTokenShielding |
| g10 拦截所有路径的 token | 1 | TestJudgePath, TestTokenShielding |
| g11 不拦 /connect | 1 | TestJudgePath, TestTokenShielding |
| g12 不拒绝点段 | 1 | FuzzPathPolicy, TestJudgePath, TestTokenShielding |
| g13 会话不绑定设备 | 1 | TestSessionRules |
| g14 会话不过期 | 1 | TestSessionRules |
| g15 长连接不受 30 天限制 | 1 | TestLongConnectionEndsAtAbsoluteLimit |
| g16 吊销不断开连接 | 1 | TestRevokeDropsOnlyThatDevice |
| g17 吊销断开所有设备 | 1 | TestRevokeDropsOnlyThatDevice |
| g18 吊销不删动态码密钥 | 1 | TestRevokeDropsOnlyThatDevice |
| g19 所有设备共用上游登录 | 1 | TestEachDeviceHasItsOwnUpstreamLogin |
| g20 转发客户端 Cookie † | 1 | TestTokenShielding（两层剥离都去掉时；只去一层时另一层仍有效，不算缺口） |
| g21 不剥离 Set-Cookie | 1 | TestTokenShielding |
| g22 带正文请求也重放 | 1 | TestUpstreamLoginRecovery |
| g23 任意 401 都当登录失效 | 1 | TestUpstreamLoginRecovery |
| g24 业务 401 正文被截断 | 1 | TestUpstreamLoginRecovery |
| g25 本机入口不强制 PROXY 头 | 1 | TestCertificateRequiredOnBothEntries, TestConcurrentLoginWithSameCode, TestLoginAndReplay, TestLoginPageForBrowsers, TestLoopbackRequiresProxyHeader, TestRevokeDropsOnlyThatDevice, TestRevokedAndExpiredDevices, TestThrottling, TestTransparentProxying |
| g26 局域网入口解析 PROXY 头 | 1 | TestCertificateRenewal, TestCertificateRequiredOnBothEntries, TestControlSocketIsPrivateAndOfflineEditsWork, TestEachDeviceHasItsOwnUpstreamLogin, TestEnrollThenUse, TestHostAndOrigin, TestLogsNeverContainSecrets, TestLongConnectionEndsAtAbsoluteLimit, TestLoopbackRequiresProxyHeader, TestRevokeDropsOnlyThatDevice, TestRevokedAndExpiredDevices, TestSessionRules, TestTokenShielding, TestTransparentProxying, TestUpstreamLoginRecovery, TestUpstreamLoginRenewedBeforeExpiry |
| g27 不等确认就签发 | 1 | TestEnrollDeclined, TestEnrollWindowClosesWithCommand |
| g28 回车或其他回答也算同意 | 1 | TestEnrollDeclined |
| g29 注册码可重复使用 † | 1 | TestEnrollRejectsBadSubmissions |
| g30 不验持有证明 † | 1 | TestEnrollRejectsBadSubmissions |
| g31 注册码不校验 | 1 | TestEnrollRejectsBadSubmissions |
| g32 手机默认获得 SSH | 1 | TestEnrollThenUse, TestExportsFollowDeviceChanges |
| g33 吊销后仍在 SSH 名单 | 1 | TestExportsFollowDeviceChanges |
| g34 日志写出完整地址 | 1 | TestLogsNeverContainSecrets |
| g35 日志写出动态码 | 1 | TestLogsNeverContainSecrets |
| g36 续期后旧证书仍有效 | 1 | TestCertificateRenewal |
| g37 没有会话也能换发证书 | 1 | TestCertificateRenewal |
| g38 不检查 Origin | 1 | TestHostAndOrigin |
| g39 不检查主机名 | 1 | TestHostAndOrigin |
| g40 实时流被缓冲 † | 1 | TestTransparentProxying |
| g41 包装器不脱敏 | 1 | TestWrap |
| g42 损坏的状态当空状态 | 1 | TestStateFilesArePrivateAndFailClosed |
| g43 命令中断后注册口不关 | 1 | TestEnrollWindowClosesWithCommand |
| g44 dsh 停止时慢速失败 † | 1 | TestUpstreamLoginRecovery |
| g45 换登录失败不退避 † | 1 | TestUpstreamLoginRecovery |

† 首轮结果不算数，修正后单独重跑：

- g2、g7：首轮变异写法不能编译。
- g20：Cookie 有两层剥离，首轮只去掉一层，行为不变。
- g29、g30：首轮靠测试超时才失败，已给测试客户端加时限。
- g40、g44、g45：首轮没有打红，说明测试不够严。已补「已知长度的慢响应」用例、拨号超时断言和换登录次数的精确断言。

## 审核后追加

针对审核修正的代码，另做 29 项，方法同上；基线与复原后均退出 0，克隆无残留改动。

| 变异 | 退出码 | 打红的测试 |
|---|---|---|
| h1 任何 401 都当登录失效 | 1 | TestUpstream401, TestUpstreamLoginRecovery |
| h2 任何 401 都当业务结果 ‡ | 1 | TestEachDeviceHasItsOwnUpstreamLogin, TestUpstream401, TestUpstreamLoginRecovery |
| h3 登录检查不带登录 | 1 | TestUpstream401, TestUpstreamLoginRecovery |
| h4 带正文请求也重放 | 1 | TestUpstreamLoginRecovery |
| h4b 换登录失败不退避 | 1 | TestUpstreamLoginRecovery |
| h4c 所有设备共用上游登录 | 1 | TestEachDeviceHasItsOwnUpstreamLogin |
| h4d 吊销断开所有设备 | 1 | TestRevokeDropsOnlyThatDevice |
| h4e 吊销不断开连接 | 1 | TestExportFailureIsReported, TestRevokeDropsOnlyThatDevice |
| h5 证书切换忽略写失败 | 1 | TestCertificateRenewal |
| h6 切换失败不回滚 | 1 | TestCertificateRenewal |
| h7 登记导出失败后状态文件不恢复 ‡ | 1 | TestExportFailureIsReported |
| h8 吊销写失败时不断开 | 1 | TestExportFailureIsReported |
| h9 吊销写失败当成功 | 1 | TestExportFailureIsReported |
| h10 退出不断开长连接 | 1 | TestSessionRules |
| h11 退出断开整台设备 | 1 | TestSessionRules |
| h12 不提示设备 CA | 1 | TestHandshakeNamesDeviceCA |
| h13 不查 CA 私钥权限 | 1 | TestStateFilesArePrivateAndFailClosed |
| h14 不查状态目录权限 | 1 | TestStateFilesArePrivateAndFailClosed |
| h15 限流表无硬上限 | 1 | TestThrottleIsBounded |
| h16 淘汰最晚解锁的 | 1 | TestThrottleIsBounded |
| h17 不核对返回证书的公钥 | 1 | TestEnrollRejectsMismatchedCertificate |
| h18 不核对返回证书的签发者 | 1 | TestEnrollRejectsMismatchedCertificate |
| h19 enroll 覆盖已有文件 ‡ | 1 | TestEnrollCommand |
| h20 私钥写成 0644 | 1 | TestEnrollCommand |
| h21 enroll 不校验家里证书 | 1 | TestEnrollCommand, TestEnrollRequiresHomeCertificate |
| h22 enroll 不检查缺注册码 | 1 | TestEnrollCommand |
| h23 --code - 不读标准输入 ‡ | 1 | TestEnrollCommand |
| h24 登记网段写死 /24 | 1 | TestLANPrefixFollowsInterface |
| h25 吊销不更新 devices.json 状态 | 1 | TestExportFailureIsReported, TestExportsFollowDeviceChanges |

‡ 首轮结果不算数，修正后单独重跑：

- h2、h19：首轮变异写法不能编译。
- h7：首轮没有打红。登记失败后又执行了一次吊销，把状态文件顺带改对了；已改为失败后立即检查。
- h23：首轮靠测试超时才失败，已给登记窗口加 20 秒时限。

上面表格里的 g22、g23、g24 针对旧的「看正文判断 401」写法。该写法已整段替换，对应的是 h1–h4。

## 第二轮复审后追加

方法同上，9 项；基线与复原后均退出 0。

| 变异 | 退出码 | 打红的测试 |
|---|---|---|
| k1 撤回后不重写状态文件 | 1 | TestCertificateSwitchRollsBack, TestExportFailureIsReported, TestFailedWritesLeaveNoTrace |
| k2 撤回后不重写名单 | 1 | TestCertificateSwitchRollsBack, TestFailedWritesLeaveNoTrace |
| k3 不撤回内存改动 | 1 | TestCertificateRenewal, TestCertificateSwitchRollsBack, TestExportFailureIsReported, TestFailedWritesLeaveNoTrace |
| k4 切换失败仍放行 | 1 | TestCertificateRenewal, TestCertificateSwitchRollsBack |
| k5 吊销失败时恢复设备 | 1 | TestExportFailureIsReported, TestFailedWritesLeaveNoTrace |
| k6 检查地址非 401 都算有效 | 1 | TestUpstream401 |
| k7 检查地址异常当登录失效 § | 1 | TestUpstream401 |
| k8 导出时剔除过期证书 | 1 | TestExportsKeepExpiredCertificates |
| k9 提交内容附带私钥 | 1 | TestEnrollRejectsMismatchedCertificate |

§ 首轮没有打红：客户端看到的结果相同，但会多换一次 dsh 登录。已补「判断不了时不更换登录」的断言。

上面的 h6、h7 针对旧的分散回滚写法，现在由 k1–k3 覆盖。
