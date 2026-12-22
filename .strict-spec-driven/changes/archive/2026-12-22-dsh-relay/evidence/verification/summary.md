# 验证摘要

被测提交：`c82c89183526557efa545f605e0113b17c241b24`

## 红基线
提交 `de3a9cb9`（只有测试、没有实现）在 /tmp 克隆中 `go test ./...`：退出 1，编译失败，缺 `server`、`sshGate`、`keyPair` 等。

## 定向
- `go vet ./... && go test -race -count=2 ./...`：退出 0，`ok dsh-relay 7.808s`
- 模糊测试 FuzzStreamHeader、FuzzHello 各 10 秒：退出 0
- 静态构建 6.3 MB，`statically linked`；Windows、macOS 交叉编译退出 0；五种 `-h` 均退出 0

## 真实二进制冒烟（127.0.0.2 上起 server 与 agent，证书现场生成，用后删除）
- 本机 OpenSSH 客户端以 connect 为 ProxyCommand 登录本机 sshd：退出 0，收到 20000012 字节
- 不带设备证书直接 SSH 27422：退出 255
- 会话进行中移除指纹：4025 ms 后断开；随后 connect 退出 1
- 明文 HTTP 访问控制口与 dsh 数据口：均为 `Empty reply`，无 HTTP 响应
- 发现并修复：WSL mirrored 模式下连接未监听的本机端口会挂起，原 3 秒拨号超时使关闭耗时 3002 ms；改为 700 ms 后为 700 ms

## 完整回归（config.yaml 命令，退出 0）
```
 Test Files  144 passed (144)
      Tests  2065 passed (2065)
All files          |   86.68 |    79.87 |    84.2 |   88.96 |                   
  212 passed (8.2m)
BUILD SUCCESSFUL in 1m 4s
ok  	diagfix	5.194s
ok  	diagserve	0.687s
ok  	dsh-relay	2.945s
像素令牌校验通过
像素图集校验通过
场景规格与夹具校验通过
原型图校验通过
未本地化中文扫描通过（扫描 135 个文件）
入口可达性扫描通过（入口 5 个，可达 133/135）
REGRESSION_EXIT=0
```
首轮退出 1：AGENTS.md 中的回归命令副本没有同步，`scripts/workflows.test.mts` 报红；同步后全绿。

## 未验证
- 没有部署到公网主机，没有真实跨网络测试；默认限额是估计值
- 200 MB 下载对聊天的影响、断网检测时长，要等部署实测

## 审核后跟进（提交 1723cabf）
- 架构师审核结论：通过，0 阻塞。已补：SSH 握手时限收紧为 5 秒、静默连接测试、默认 SSH 限额占满不影响 dsh 的测试、总并发上限校验、证书与私钥配对校验、目录权限收紧、RUNBOOK 与规格文字对齐。
- 完整回归重跑退出 0，原始输出见 full-regression.log。
