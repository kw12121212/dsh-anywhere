ABOUT="给 dsh-web 套上包装命令，让日志里不再出现 token。会重启 dsh-web，中断所有 Bot，必须先得到老板批准"
NEEDS_APPROVAL=yes
WRAP="$UNITS/dsh-web.service.d/wrap.conf"
FILES=("$WRAP" "$BIN/dsh-url")
# 退掉包装后，dsh-web 重启会换启动地址而网关拿不到新的
DEPENDENTS=(80-front-door)
WRAP_HEAD='{{.WrapHead}}' # 后面接现在的启动命令
LAUNCH="$RUNTIME/dsh-authgw/dsh-web-url"

# 取现有单元里最后一条 ExecStart；包装已装上时从保存的原状取，避免套两层。
current_command() {
  systemctl --user cat dsh-web.service | sed -n 's/^ExecStart=\(..*\)$/\1/p' | tail -n 1
}
command_usable() {
  local c
  c="$(current_command)"
  [[ "$c" == /* ]] && [[ "$c" == *' web '* ]] && [[ "$c" != *\\ ]]
}
install_wrap() {
  local command
  if [ -e "$WRAP" ]; then
    say "  包装已经装上，不改。"
    return
  fi
  command="$(current_command)"
  mkdir -p "$(dirname "$WRAP")"
  printf '%s%s\n' "$WRAP_HEAD" "$command" >"$WRAP.tmp"
  mv "$WRAP.tmp" "$WRAP"
}

prerequisites() {
  need "dsh-authgw 已安装（先做 20-gateway）" test -x "$BIN/dsh-authgw"
  need "dsh-web 正在运行" active dsh-web.service
  need "看得懂 dsh-web 现在的启动命令" command_usable
}
apply() {
  act install_wrap
  act install -D -m 0755 "$OUT/bin/dsh-url" "$BIN/dsh-url"
  act systemctl --user daemon-reload
  act systemctl --user restart dsh-web.service
}
verify() {
  expect "dsh-web 正在运行" active dsh-web.service
  expect "启动地址文件已写出" test -s "$LAUNCH"
  expect "这次启动的日志里没有 token" journal_clean
}
undo() {
  restore_files
  act systemctl --user restart dsh-web.service
  expect "dsh-web 正在运行" active dsh-web.service
}
