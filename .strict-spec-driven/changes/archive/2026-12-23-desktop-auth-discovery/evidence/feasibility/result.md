# 可行性验证（2026-12-23，Linux，Electron 45.2.1）

probe.js 在 /tmp 里运行：临时根证书、要求客户端证书的 TLS 服务、带口令的本机转发口。没有接触现网。复现时需要用 openssl 生成 ca.pem、web.pem/key（home.test）、device.pem/key，再用 xvfb-run electron 运行。

| 项目 | 结果 |
|---|---|
| net.request 登录、收会话 cookie | 200，家里看到设备证书 |
| 实时推送逐条到达 | 四条间隔约 100 毫秒，没有攒到最后 |
| WebContentsView 打开页面 | 成功，来源仍是规范地址，是安全上下文，自动带会话 |
| 页面里的 WebSocket | 成功，家里看到设备证书与会话 |
| 主机名与 SNI | 都是规范主机名，没有泄露代理口令 |
| 代理口令 | 首次收到 407 后由主进程应答；net.request 走 ClientRequest 的 login 事件 |
| 本机证书指纹不符 | 请求失败 |

两个要处理的发现
- setProxy 返回后立刻查询，仍显示直连；要等查询结果变成转发口再放行。期间即使直连，也会因证书指纹不符被拒绝
- 没有钥匙串的 Linux：isEncryptionAvailable 返回 false，后端是 basic_text，但 isAsyncEncryptionAvailable 返回 true。必须按后端名称判断

没有验证：Windows 与 macOS 上的运行、safeStorage、安装包。
