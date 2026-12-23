# 验证摘要（被测提交 76c76d7a，2026-12-23）

全程没有动现网：没有安装、重启、改防火墙或 Tailscale，没有碰手机。

| 检查 | 命令 | 结果 |
|---|---|---|
| 红基线 | `evidence/red.sh` | 只有测试和空实现的提交上，34 个测试全部失败；脚本退出 0 |
| 单元与步骤测试 | tasks.yaml 里各组 `go test` 门 | 逐条实际通过，退出 0 |
| 静态检查与竞态 | `go vet ./... && go test -race -count=1 ./...` | 退出 0 |
| 变异 | `evidence/mutations.py` | 55 项破坏，55 项变红；退出 0 |
| 隔离联调 | `evidence/drill.sh` | 6 项通过，退出 0 |
| 完整回归 | 配置里的 `project_regression` | 退出 0：vitest 2329、e2e 224 passed / 2 skipped、BUILD SUCCESSFUL、5 个 Go 模块 ok |

完整回归不是用一条命令从头跑到尾：脚本按顶层 `&&` 把配置里的命令拆段，核对拼回去与原文逐字相同；安装依赖、类型检查、构建按顺序跑，其余各段并行。各段退出码见 full-regression.log。其中 dsh-relay、dsh-authgw、dsh-access 三个 Go 模块取的是测试缓存；dsh-access 另有不带缓存的运行（见上表）。

## 隔离联调做了什么
在独立的网络空间里，用真实的 dsh-access、dsh-authgw、dsh-relay、diagserve 和生成的启动参数：公网检查、局域网检查都通过；续期后三个进程没有重启，两条路都看到新证书；停掉中转后公网 13080 收到 0 字节；日志与证据里没有 token 和私钥。末尾那句「检查未通过」是停掉中转后公网检查按预期失败。

## 过程中发现并修正
- 第一次完整回归退出 1，两处都是本 change 引起：AGENTS.md 里的回归命令副本没有同步；生成目录叫 `windows/`，撞上「原生桌面退役守卫」。改了自己的代码，守卫没有放宽，随后整套重跑
- `git check-ignore -q` 不接受多个路径，module-and-regression 的命令改成两条
- diagserve 的部署文件测试要求手册说明 18793，手册补上，测试没有改

## 没有验证
- 步骤脚本没有在真实机器上执行过：测试里的 systemctl、tailscale、ssh、sudo 都是替身，联调没有经过 systemd
- 防火墙规则在真实 Windows 上是否生效；规则只能从局域网里另一台设备确认
- Tailscale 策略测试段在真实控制台的结果，以及公网主机确实连不上家里
- `tailscale serve --tcp … off` 是否需要带原来的 PROXY 参数，留到备用端口试用时实测
- 真实 dsh-web 套上包装后的重启
