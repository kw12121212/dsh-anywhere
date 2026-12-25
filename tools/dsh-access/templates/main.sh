
usage() {
  say "用法：$(basename "$SELF") [run | rollback]$([ "$NEEDS_APPROVAL" = no ] || printf ' [%s]' "$APPROVE")"
  if [ "$UPGRADABLE" = yes ]; then
    say "      $(basename "$SELF") upgrade 新程序的SHA-256"
    say "      $(basename "$SELF") upgrade-rollback"
  fi
}
awake() {
  local hour
  hour="$(date +%H)"
  if [ "$((10#$hour))" -ge 4 ] && [ "$((10#$hour))" -lt 8 ]; then
    die "04:00 到 08:00 之间不执行：家里主机 05:00 关机，会停在一半"
  fi
}

OP="${1:-print}"
if [ "$NEEDS_APPROVAL" = yes ] && [ $# = 2 ] && [ "$2" = "$APPROVE" ]; then
  APPROVED=yes
elif [ "$UPGRADABLE" = yes ] && [ "$OP" = upgrade ] && [ $# = 2 ] && [[ "$2" =~ ^[0-9A-Fa-f]{64}$ ]]; then
  NEW_SHA="${2,,}"
elif [ "$OP" = upgrade ] || { [ "$OP" = upgrade-rollback ] && [ "$UPGRADABLE" = no ]; }; then
  usage >&2
  exit 2
elif [ $# -gt 1 ]; then
  usage >&2
  exit 2
fi
case "$OP" in
  -h | --help)
    usage
    exit 0
    ;;
  print)
    say "【$STEP】$ABOUT"
    say "执行（run）："
    prerequisites
    save_state
    apply
    verify
    say "回退（rollback）："
    undo
    if [ "$UPGRADABLE" = yes ]; then
      say "升级（upgrade 新程序的SHA-256）："
      upgrade
      say "撤销升级（upgrade-rollback）："
      upgrade_rollback
    fi
    say "以上只是打印，没有改动任何东西。"
    ;;
  run)
    MODE=run
    awake
    approved
    prerequisites
    save_state
    STAGE=执行
    apply
    STAGE=核对
    verify
    say "【$STEP】完成。"
    ;;
  rollback)
    MODE=rollback
    if [ "$UPGRADABLE" = yes ] && [ -n "$(latest_upgrade)" ]; then
      die "还有没撤销的升级，请先执行 $SELF upgrade-rollback"
    fi
    if [ ! -e "$SAVED" ]; then
      say "【$STEP】没有执行过，或已经回退，不用做什么。"
      exit 0
    fi
    for ((i = ${#DEPENDENTS[@]} - 1; i >= 0; i--)); do # 从最靠后的一步开始退
      d="${DEPENDENTS[i]}"
      if [ -e "$STATE/$d/saved" ]; then die "$d 还依赖这一步，请先回退 $d"; fi
    done
    if ! intact "$SAVED" manifest_of; then
      die "第一次执行前的保存不完整，或是没有清单的旧格式，不能证明回退后能恢复。不要删除 $SAVED，处理办法见手册第 6 节"
    fi
    approved
    STAGE=回退
    undo
    mv "$SAVED" "$STATE/$STEP/restored-$(date +%s)-$$"
    say "【$STEP】已回退。"
    ;;
  upgrade)
    MODE=upgrade
    awake
    upgrade
    say "【$STEP】已升级。"
    ;;
  upgrade-rollback)
    MODE=upgrade-rollback
    upgrade_rollback
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
