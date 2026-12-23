ABOUT="停用 frp。前提是三个服务都已经从公网验证过，并确认没有人还在用 frp 的入口"
USER_UNITS=(frpc.service)

remote() { relay_ssh sudo -n bash -s -- "$@" <"$OUT/remote/relay-server.sh"; }

prerequisites() {
  need "中转 agent 正在运行" active dsh-relay-agent.service
  need "SSH 已改走新入口（先做 90-ssh）" test -s "$UNITS/dsh-relay-agent.service.d/ssh.conf"
  need "能用 ssh 登录公网主机" relay_ssh sudo -n true
}
apply() {
  act systemctl --user disable --now frpc.service
  act remote frp-stop
}
verify() {
  expect "家里的 frpc 已停" inactive frpc.service
  say "  再在云安全组撤掉 7000，并从外面确认连不上。配置和程序都保留，稳定后再清理。"
}
undo() {
  act remote frp-start
  act systemctl --user enable --now frpc.service
  expect "家里的 frpc 正在运行" active frpc.service
  say "  如果已撤掉云安全组的 7000，需要重新放行。"
}
