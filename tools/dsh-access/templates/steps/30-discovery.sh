ABOUT="部署发现服务的对外入口，并把 tailnet 的 18791 从管理入口改到只读入口。更新与诊断会中断几秒"
FILES=("$BIN/diagserve" "$UNITS/diagserve.service.d/public.conf")
USER_UNITS=(diagserve.service dsh-lan-discovery.socket)
MAPPINGS=(18791)
DEPENDENTS=(50-relay-agent)
ADMIN="https http://127.0.0.1:18791"
SAFE="https http://127.0.0.1:18793"

status_is() { [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$1")" = "$2" ]; }
has_unit() { systemctl --user cat "$1" >/dev/null 2>&1; }

prerequisites() {
  need "网关已导出设备名单（先做 20-gateway）" test -s "$GATEWAY_STATE/export/devices.json"
  need "发现服务的证书已签发" test -s "$HOME/.config/dsh-access/certs/discovery.pem"
  need "Tailscale 策略已生效：从公网主机连不到家里" home_isolated
  need "tailnet 的 18791 现在指向发现服务" mapping_in 18791 "$ADMIN" "$SAFE"
}
apply() {
  act install -D -m 0755 "$BIN_SRC/diagserve" "$BIN/diagserve"
  act install -D -m 0644 "$OUT/units/diagserve-public.conf" "$UNITS/diagserve.service.d/public.conf"
  # 旧的局域网转发会占住同一地址；这台机器上可能没有它。
  if [ "$MODE" = print ] || has_unit dsh-lan-discovery.socket; then
    act systemctl --user disable --now dsh-lan-discovery.socket
  fi
  act systemctl --user daemon-reload
  act systemctl --user restart diagserve.service
  expect "Tailscale 入口已打开" listening 127.0.0.1:18793 diagserve
  act sudo -n tailscale serve --bg --https=18791 http://127.0.0.1:18793
}
verify() {
  expect "中转入口已打开" listening 127.0.0.1:18792 diagserve
  expect "局域网入口已打开" listening "$LAN_IP:18791" diagserve
  expect "tailnet 的 18791 指向只读入口" mapping_is 18791 "$SAFE"
  expect "Tailscale 入口没有管理接口" status_is http://127.0.0.1:18793/api/diagnostics/issues 404
  expect "本机管理接口仍可用" status_is http://127.0.0.1:18791/api/diagnostics/issues 200
}
undo() {
  if [ "$MODE" != print ] && was mapping 18791 "$SAFE"; then # 原来就指向只读入口，不用动
    restore_all
    return
  fi
  # 旧映射会把管理接口放回 tailnet，只有隔离仍然有效才恢复。
  if [ "$MODE" = print ] || ! mapping_is 18791 none; then act sudo -n tailscale serve --https=18791 off; fi
  restore_all
  if [ "$MODE" = print ] || home_isolated; then
    act sudo -n tailscale serve --bg --https=18791 http://127.0.0.1:18791
  else
    say "  公网主机现在能连到家里，所以没有恢复 tailnet 的 18791。修好 Tailscale 策略后手动执行："
    say "  sudo tailscale serve --bg --https=18791 http://127.0.0.1:18791"
  fi
}
