
usage() {
  say "用法：$(basename "$SELF") [run | rollback]$([ "$NEEDS_APPROVAL" = no ] || printf ' [%s]' "$APPROVE")"
}

OP="${1:-print}"
if [ "$NEEDS_APPROVAL" = yes ] && [ "${2:-}" = "$APPROVE" ]; then
  APPROVED=yes
  set -- "$1"
fi
if [ $# -gt 1 ]; then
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
    say "以上只是打印，没有改动任何东西。"
    ;;
  run)
    MODE=run
    hour="$(date +%H)"
    if [ "$((10#$hour))" -ge 4 ] && [ "$((10#$hour))" -lt 8 ]; then
      die "04:00 到 08:00 之间不执行：家里主机 05:00 关机，会停在一半"
    fi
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
    if [ ! -e "$SAVED" ]; then
      say "【$STEP】没有执行过，或已经回退，不用做什么。"
      exit 0
    fi
    for ((i = ${#DEPENDENTS[@]} - 1; i >= 0; i--)); do # 从最靠后的一步开始退
      d="${DEPENDENTS[i]}"
      if [ -e "$STATE/$d/saved" ]; then die "$d 还依赖这一步，请先回退 $d"; fi
    done
    approved
    STAGE=回退
    undo
    mv "$SAVED" "$STATE/$STEP/restored-$(date +%s)-$$"
    say "【$STEP】已回退。"
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
