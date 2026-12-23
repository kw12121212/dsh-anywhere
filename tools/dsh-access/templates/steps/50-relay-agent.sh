ABOUT="在家里启动中转 agent，公网入口从此可用。目标写死为网关和发现服务，到不了 dsh-web"
FILES=("$BIN/dsh-relay" "$UNITS/dsh-relay-agent.service")
USER_UNITS=(dsh-relay-agent.service)
DEPENDENTS=(90-ssh)

# 只看这次启动的日志：最后一次状态变化必须是连上公网主机。
online() {
  local id
  id="$(systemctl --user show -p InvocationID --value dsh-relay-agent.service)"
  [ -n "$id" ] || return 1
  journalctl --user -u dsh-relay-agent.service -o cat --no-pager "_SYSTEMD_INVOCATION_ID=$id" |
    awk '/"msg":"online"/ { up = 1 } /"msg":"disconnected"/ { up = 0 } END { exit !up }'
}

prerequisites() {
  need "中转证书已生成（先做 40-relay-server）" test -s "$HOME/.config/dsh-relay/agent.pem"
  need "网关本机入口已打开" listening 127.0.0.1:13081 dsh-authgw
  need "发现服务的中转入口已打开" listening 127.0.0.1:18792 diagserve
}
apply() {
  act install -D -m 0755 "$BIN_SRC/dsh-relay" "$BIN/dsh-relay"
  act install -D -m 0644 "$OUT/units/dsh-relay-agent.service" "$UNITS/dsh-relay-agent.service"
  act systemctl --user daemon-reload
  act systemctl --user enable dsh-relay-agent.service
  act systemctl --user restart dsh-relay-agent.service
}
verify() {
  expect "agent 已连上公网主机" online
  say "  再从公网运行 dsh-access check --at public 确认。"
}
undo() { restore_all; }
