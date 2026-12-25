ABOUT="部署认证网关。这一步只有本机入口 127.0.0.1:13081 生效；局域网入口仍由旧的 dsh-lan.socket 占着，不受影响"
FILES=("$BIN/dsh-authgw" "$UNITS/dsh-authgw.service")
USER_UNITS=(dsh-authgw.service)
# 包装靠 dsh-authgw 启动 dsh-web，所以 70 没退时不能删它
DEPENDENTS=(30-discovery 60-tailnet-test 70-dsh-web-wrap 80-front-door 90-ssh)
UPGRADABLE=yes
UPGRADES="$STATE/$STEP/upgrades" # 每次升级前的上一版，按编号存放；没写完的叫 .partial-编号
NEW_SHA=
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
  need "没有换版本；程序或单元变了要用 upgrade，不能再 run" same_as_deployed
}
# 只看已经装上的：第一次执行停在一半时，缺的那个由 run 补齐。
same_as_deployed() {
  if [ ! -e "$SAVED" ]; then return 0; fi
  same_if_there "$BIN_SRC/dsh-authgw" "$BIN/dsh-authgw" &&
    same_if_there "$OUT/units/dsh-authgw.service" "$UNITS/dsh-authgw.service"
}
same_if_there() {
  if [ ! -e "$2" ] && [ ! -L "$2" ]; then return 0; fi
  cmp -s "$1" "$2"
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

deployed() { [ -e "$SAVED" ] && [ -f "$BIN/dsh-authgw" ] && [ -f "$UNITS/dsh-authgw.service" ]; }
sha_is() {
  local sum
  sum="$(sha256sum <"$1")" && [ "${sum%% *}" = "$NEW_SHA" ]
}
runnable() { timeout 10 "$BIN_SRC/dsh-authgw" -h </dev/null; }
# state_schema 输出 state.json 顶层的 schema；不是整数就失败。
state_schema() {
  python3 -I -c '
import json, sys
with open(sys.argv[1], encoding="utf-8") as f:
    schema = json.load(f)["schema"]
if type(schema) is not int:  # bool 也是 int 的子类，要排除
    sys.exit(1)
print(schema)
' "$GATEWAY_STATE/state.json" 2>/dev/null
}
# latest_upgrade 输出编号最大的正式快照目录；没有就什么都不输出。
latest_upgrade() {
  local d n max=0 latest=
  for d in "$UPGRADES"/*; do
    n="${d##*/}"
    if [[ "$n" =~ ^[0-9]+$ ]] && [ "$((10#$n))" -gt "$max" ]; then
      max="$((10#$n))"
      latest="$d"
    fi
  done
  printf '%s' "$latest"
}
upgrade_manifest() {
  manifest_of "$1"
  entry schema "$1/schema"
}
save_upgrade() {
  local last next partial
  last="$(latest_upgrade)"
  last="${last##*/}"
  printf -v next '%04d' "$((10#${last:-0} + 1))"
  partial="$UPGRADES/.partial-$next"
  rm -rf "$UPGRADES"/.partial-*
  save_into "$partial"
  state_schema >"$partial/schema"
  upgrade_manifest "$partial" >"$partial/manifest"
  mv -T "$partial" "$UPGRADES/$next"
  say "  已保存上一版：$UPGRADES/$next"
}
# 先放到同一目录的临时文件，再改名换上；换上之前再核对一次，防止中间被重新构建。
stage_new() {
  act install -m 0755 "$BIN_SRC/dsh-authgw" "$BIN/dsh-authgw.new"
  act install -m 0644 "$OUT/units/dsh-authgw.service" "$UNITS/dsh-authgw.service.new"
  if [ "$MODE" != print ] && ! sha_is "$BIN/dsh-authgw.new"; then
    drop_new
    die "新程序的 SHA-256 在核对之后变了"
  fi
}
drop_new() { act rm -f "$BIN/dsh-authgw.new" "$UNITS/dsh-authgw.service.new"; }

upgrade() {
  need "网关已部署（做过 run）" deployed
  need "网关正在运行" active dsh-authgw.service
  need "新程序的 SHA-256 与给定的一致" sha_is "$BIN_SRC/dsh-authgw"
  need "新程序能运行（dsh-authgw -h）" runnable
  need "读得出 state.json 的 schema（要用 python3）" state_schema
  if [ "$MODE" = print ]; then
    say "  保存上一版：程序、单元、单元状态和 state.json 的 schema，放在 $UPGRADES"
  else
    save_upgrade
  fi
  STAGE=升级
  stage_new
  act mv -fT "$BIN/dsh-authgw.new" "$BIN/dsh-authgw"
  act mv -fT "$UNITS/dsh-authgw.service.new" "$UNITS/dsh-authgw.service"
  act systemctl --user daemon-reload
  act systemctl --user enable dsh-authgw.service
  act systemctl --user restart dsh-authgw.service
  STAGE=核对
  verify
}
upgrade_rollback() {
  local last
  if [ "$MODE" = print ]; then
    say "  核对最近一份快照，并确认 state.json 的 schema 没有变"
  else
    last="$(latest_upgrade)"
    if [ -z "$last" ]; then
      say "【$STEP】没有可撤销的升级，不用做什么。"
      return
    fi
    if ! intact "$last" upgrade_manifest; then die "升级前的快照不完整：$last"; fi
    if [ "$(state_schema)" != "$(<"$last/schema")" ]; then
      die "state.json 的 schema 与升级前不同，或读不出来；旧程序用不了现在的数据"
    fi
    SAVED="$last" # 下面照这份快照恢复，不是第一次执行前的保存
  fi
  STAGE=撤销升级
  drop_new
  restore_all
  verify
  if [ "$MODE" != print ]; then
    # 先改名再删：删到一半也不会留下残缺的正式快照。
    rm -rf "$UPGRADES"/.partial-*
    mv -T "$last" "$UPGRADES/.partial-${last##*/}"
    rm -rf "$UPGRADES"/.partial-*
    say "【$STEP】已回到上一版。state.json 和登记过的设备没有动。"
  fi
}
