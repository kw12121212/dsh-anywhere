ABOUT="切换前门：局域网和 Tailscale 的 13080 都改到网关。旧 App、旧桌面端和浏览器从此不能直接进。现有连接会断开几秒"
USER_UNITS=(dsh-lan.socket)
MAPPINGS=(13080)
OLD="https+insecure://127.0.0.1:13080"
NEW="tcp+proxy2 127.0.0.1:13081"

mapping_was_old() { [ "$MODE" = print ] || was mapping 13080 "https $OLD"; }
device_enrolled() { grep -q '"active"' "$GATEWAY_STATE/export/devices.json"; }

prerequisites() {
  need "网关本机入口已打开" listening 127.0.0.1:13081 dsh-authgw
  need "至少有一台设备已登记，否则切换后谁都进不来" device_enrolled
  need "网关拿得到 dsh 的启动地址" test -s "$RUNTIME/dsh-authgw/dsh-web-url"
  need "tailnet 的 13080 是预期的映射" mapping_in 13080 "https $OLD" "$NEW"
}
apply() {
  act systemctl --user disable --now dsh-lan.socket
  act systemctl --user stop dsh-lan.service
  expect "网关已接管局域网入口" listening "$LAN_IP:13080" dsh-authgw
  if [ "$MODE" = print ] || ! mapping_is 13080 "$NEW"; then
    act sudo -n tailscale serve --https=13080 off
    act sudo -n tailscale serve --bg --tcp=13080 --proxy-protocol=2 tcp://127.0.0.1:13081
  fi
}
verify() {
  expect "tailnet 的 13080 指向网关" mapping_is 13080 "$NEW"
  say "  再分别从局域网、公网、Tailscale 用已登记的设备访问；然后在 dsh 里注销旧登录。"
}
undo() {
  # 顺序不能换：先断开公网并确认，再恢复没有网关保护的旧入口。
  if [ "$MODE" = print ] || systemctl --user cat dsh-relay-agent.service >/dev/null 2>&1; then
    act systemctl --user disable --now dsh-relay-agent.service
  fi
  expect "公网中转已停" inactive dsh-relay-agent.service
  if [ "$MODE" = print ] || { mapping_was_old && ! mapping_in 13080 none "https $OLD"; }; then
    act sudo -n tailscale serve --tcp=13080 --proxy-protocol=2 off
  fi
  # 网关要先让出局域网地址，旧入口才能重新监听；之后它只保留本机入口。
  act systemctl --user stop dsh-authgw.service
  units_down
  units_up
  if mapping_was_old; then act sudo -n tailscale serve --bg --https=13080 "$OLD"; fi
  act systemctl --user start dsh-authgw.service
  if mapping_was_old; then expect "tailnet 的 13080 已恢复" mapping_is 13080 "https $OLD"; fi
  say "  公网中转保持停止。它只能到网关，需要时可手动启动：systemctl --user enable --now dsh-relay-agent"
}
