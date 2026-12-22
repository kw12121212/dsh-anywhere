# 变异核验

每项只改一处生产代码，在 /tmp 克隆里跑 HomeAccessTest、QrScanTest、DiagDeliveryTest。基线与复原后均退出 0。36 项全红。

| 变异 | 退出码 | 打红的测试 |
|---|---|---|
| j1 取消后仍自动询问 | 1 | HomeAccessTest.expiredSessionAsksOnceAndStaysQuietAfterCancel |
| j2 后台也询问 | 1 | HomeAccessTest.backgroundNeverAsks |
| j3 用户点了也不再问 | 1 | HomeAccessTest.expiredSessionAsksOnceAndStaysQuietAfterCancel, HomeAccessTest.problemsAreNamed |
| j5 没有根证书也能绑定 | 1 | HomeAccessTest.unusableTextIsRejectedBeforeAnyConnection |
| j6 没有注册码也发起 | 1 | HomeAccessTest.unusableTextIsRejectedBeforeAnyConnection |
| j7 别的家也能更新地址 | 1 | HomeAccessTest.configOnlyLineUpdatesAddressesOfTheSameHome |
| j8 绑定后不登录 | 1 | HomeAccessTest.bindingLeadsStraightToAnAuthenticatedConnection, HomeAccessTest.configOnlyLineUpdatesAddressesOfTheSameHome, HomeAccessTest.unbindLeavesNothingBehind |
| j9 绑定后不取发现内容 | 1 | HomeAccessTest.usesLastAddressesWhenDiscoveryIsDown |
| j10 放弃时不删密钥 | 1 | HomeAccessTest.failedBindingChangesNothing |
| j11 发现失败就不连 | 1 | HomeAccessTest.usesLastAddressesWhenDiscoveryIsDown |
| j12 不顺带换证 | 1 | HomeAccessTest.certificateIsRenewedOnTheWay |
| j13 换证失败影响使用 | 1 | HomeAccessTest.certificateIsRenewedOnTheWay |
| j14 冒充当成连不上 | 1 | HomeAccessTest.impostorIsNamedAndGetsNothing |
| j15 吊销当成连不上 | 1 | HomeAccessTest.problemsAreNamed, HomeAccessTest.rejectionInUseIsReported |
| j16 限流不带秒数 | 1 | HomeAccessTest.problemsAreNamed |
| j17 密钥作废仍要求确认 | 1 | HomeAccessTest.problemsAreNamed |
| j18 其他主机也走家里 | 1 | HomeAccessTest.onlyHomeTrafficGoesHome |
| j19 主机名区分大小写 | 1 | HomeAccessTest.onlyHomeTrafficGoesHome |
| j20 吊销不算要重新检查 | 1 | HomeAccessTest.rejectionInUseIsReported |
| j21 暂时不可用也重新检查 | 1 | HomeAccessTest.rejectionInUseIsReported |
| j22 解除不退出家里会话 | 1 | HomeAccessTest.unbindLeavesNothingBehind, HomeAccessTest.unbindWaitsForSignInInProgress |
| j23 解除不清登记 | 1 | HomeAccessTest.unbindLeavesNothingBehind, HomeAccessTest.unbindWaitsForSignInInProgress |
| j24 解除不清一行配置 | 1 | HomeAccessTest.unbindLeavesNothingBehind, HomeAccessTest.unbindWaitsForSignInInProgress |
| j25 解除不清发现缓存 | 1 | HomeAccessTest.unbindLeavesNothingBehind, HomeAccessTest.unbindWaitsForSignInInProgress |
| j26 解除不等登录结束 | 1 | HomeAccessTest.unbindWaitsForSignInInProgress |
| j27 没登记也去连接 | 1 | HomeAccessTest.problemsAreNamed |
| j28 路线变化不通知 | 1 | HomeAccessTest.awayUsesRelayWithoutTailscale |
| j29 网络变化不重选 | 1 | HomeAccessTest.awayUsesRelayWithoutTailscale |
| j30 没缓存时不用约定端口 | 1 | HomeAccessTest.usesLastAddressesWhenDiscoveryIsDown |
| j31 不认反色二维码 | 1 | QrScanTest.readsHomeCodeInAnyOrientation |
| j32 任何二维码都采用 | 1 | QrScanTest.otherCodesAreNotAdopted |
| j33 扫码结果文字带内容 | 1 | QrScanTest.codeStaysOutOfText |
| j34 忽略行宽 | 1 | QrScanTest.otherCodesAreNotAdopted, QrScanTest.readsHomeCodeInAnyOrientation |
| j35 被吊销就丢报告 | 1 | DiagDeliveryTest.homeKeepsReportsThatMayStillBeDelivered |
| j36 手工地址也保留 4xx | 1 | DiagDeliveryTest.homeKeepsReportsThatMayStillBeDelivered |
| j37 绑定提前生效 | 1 | HomeAccessTest.givingUpTheFirstBindingLeavesNothing |

首轮有三项没有打红，处理如下：
- j4（登录成功后不清除「已拒绝」记录）：核对后发现那一行是多余的，走到那里时记录必定已经清除，已删掉
- j27、j37：测试没有覆盖，补了断言与用例后重跑，表中是重跑结果

App 侧的界面与接线没有单元测试，由 verification/device.md 的模拟器流程覆盖。
