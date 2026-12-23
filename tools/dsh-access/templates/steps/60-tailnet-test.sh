ABOUT="在备用端口 13084 上试 Tailscale 到网关的转发，不动正在用的 13080"
MAPPINGS=(13084)
NEW="tcp+proxy2 127.0.0.1:13081"

prerequisites() {
  need "网关本机入口已打开" listening 127.0.0.1:13081 dsh-authgw
  need "13084 没有被别的映射占用" mapping_in 13084 none "$NEW"
}
apply() { act sudo -n tailscale serve --bg --tcp=13084 --proxy-protocol=2 tcp://127.0.0.1:13081; }
verify() {
  expect "13084 指向网关" mapping_is 13084 "$NEW"
  say "  再用一台已登记的设备经 Tailscale 访问 13084，并记下切换用了几秒。"
}
undo() {
  if [ "$MODE" != print ] && was mapping 13084 "$NEW"; then
    say "  13084 在第一次执行前就指向网关，保持不变。"
    return
  fi
  if [ "$MODE" = print ] || ! mapping_is 13084 none; then
    act sudo -n tailscale serve --tcp=13084 --proxy-protocol=2 off
  fi
  expect "13084 已撤掉" mapping_is 13084 none
}
