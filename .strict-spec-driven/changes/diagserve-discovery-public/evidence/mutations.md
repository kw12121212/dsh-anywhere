# 变异核验

每项只改一处生产代码，在 /tmp 克隆里跑 `go test -count=1 ./...`。基线与复原后均退出 0，克隆无残留改动。

| 变异 | 退出码 | 打红的测试 |
|---|---|---|
| d1 对外入口改用 ServeMux | 1 | TestPublicPathVariantsAre404 |
| d2 对外入口暴露管理路由 | 1 | TestPublicPermissionMatrix |
| d3 局域网更新不要证书 | 1 | TestDeviceListIsCheckedPerRequest, TestPublicLogs, TestPublicPermissionMatrix |
| d4 中转发现内容不查设备 | 1 | TestPublicPermissionMatrix |
| d5 中转入口证书可选 | 1 | TestForeignCertificatesFailInTLS |
| d6 不校验证书签发者 | 1 | TestForeignCertificatesFailInTLS |
| d7 中转来源头可选 | 1 | TestDeviceListIsCheckedPerRequest, TestPublicLimits, TestPublicPathVariantsAre404, TestPublicPermissionMatrix |
| d8 局域网接受来源头 | 1 | TestDeviceListIsCheckedPerRequest, TestPublicPermissionMatrix |
| d9 名单出错时沿用旧内容 | 1 | TestDeviceListIsCheckedPerRequest |
| d10 名单只读一次 | 1 | TestDeviceListIsCheckedPerRequest, TestPublicLimits, TestPublicLogs, TestPublicPathVariantsAre404, TestPublicPermissionMatrix |
| d11 不看吊销状态 | 1 | TestDeviceListIsCheckedPerRequest, TestPublicPermissionMatrix |
| d12 不看过期 | 1 | TestPublicPermissionMatrix |
| d13 未登记也放行 | 1 | TestPublicPermissionMatrix |
| d14 不认识的名单状态当有效 | 1 | TestDeviceListIsCheckedPerRequest |
| d15 按解码后的路径匹配 | 1 | TestPublicPathVariantsAre404 |
| d16 更新名不过白名单 † | 1 | TestPublicPathVariantsAre404 |
| d17 放行符号链接 | 1 | TestPublicPathVariantsAre404 |
| d18 不给 ETag | 1 | TestUpdatesETagAndResume |
| d19 ETag 只看长度 | 1 | TestUpdatesETagAndResume |
| d20 请求不限流 | 1 | TestPublicLimits |
| d21 上报不限流 | 1 | TestPublicLimits |
| d22 不限同时下载 | 1 | TestDownloadTotalIsBounded, TestPublicLimits |
| d23 停住的下载不断开 | 1 | TestPublicLimits |
| d24 下载按总时长断开 | 1 | TestSlowDownloadIsNotCut |
| d25 发现内容带内部端口 | 1 | TestDiscoveryDocument |
| d26 ETag 含生成时间 | 1 | TestDiscoveryDocument |
| d27 发现内容允许跨域 | 1 | TestDiscoveryDocument |
| d28 日志写原始路径 | 1 | TestPublicLogs |
| d29 信任自报来源 | 1 | TestPublicLimits, TestRelayRequiresSourceHeader |
| d30 不核对证书主机名 † | 1 | TestPublicFlagValidation |
| d31 局域网允许任意地址 † | 1 | TestPublicFlagValidation |
| d32 局域网地址未就绪不重试 | 1 | TestLANAddressMayComeLater |
| d33 来源表无上限 | 1 | TestDownloadTotalIsBounded |
| d34 解析器只改一边 | 1 | TestProxyParserMatchesGateway |

† 首轮结果不算数，修正后单独重跑：d16 首轮变异写法不能编译；d30、d31 首轮靠测试超时才失败，已改成 5 秒内没有报错退出就判失败。
