ABOUT="部署认证网关。这一步只有本机入口 127.0.0.1:13081 生效；局域网入口仍由旧的 dsh-lan.socket 占着，不受影响"
FILES=("$BIN/dsh-authgw" "$UNITS/dsh-authgw.service")
USER_UNITS=(dsh-authgw.service)
# 包装靠 dsh-authgw 启动 dsh-web，所以 70 没退时不能删它
DEPENDENTS=(30-discovery 60-tailnet-test 70-dsh-web-wrap 80-front-door 90-ssh)
LAUNCH="$RUNTIME/dsh-authgw/dsh-web-url"

lingering() { [ "$(loginctl show-user "$USER" -p Linger --value)" = yes ]; }
prepare_launch_file() {
  mkdir -p "$(dirname "$LAUNCH")"
  dsh-url >"$LAUNCH.tmp"
  mv "$LAUNCH.tmp" "$LAUNCH"
}

prerequisites() {
  need "网关证书已签发" test -s "$HOME/.config/dsh-access/certs/gateway.pem"
  need "没人登录时用户服务也会运行（Linger=yes）" lingering
  need "dsh-web 正在运行" active dsh-web.service
}
apply() {
  act install -D -m 0755 "$BIN_SRC/dsh-authgw" "$BIN/dsh-authgw"
  if [ "$MODE" = print ] || [ ! -e "$GATEWAY_STATE/state.json" ]; then
    act "$BIN/dsh-authgw" init
  fi
  # 启用包装之前先手工备好启动地址；包装启用后由它自动写。
  if [ "$MODE" = print ] || [ ! -s "$LAUNCH" ]; then act prepare_launch_file; fi
  act install -D -m 0644 "$OUT/units/dsh-authgw.service" "$UNITS/dsh-authgw.service"
  act systemctl --user daemon-reload
  act systemctl --user enable dsh-authgw.service
  act systemctl --user restart dsh-authgw.service
}
verify() {
  expect "本机入口已打开" listening 127.0.0.1:13081 dsh-authgw
  expect "设备名单已导出" test -s "$GATEWAY_STATE/export/devices.json"
}
undo() {
  restore_all
  say "  设备 CA 与登记过的设备保留在 $GATEWAY_STATE，再次部署不用重新登记。"
}
