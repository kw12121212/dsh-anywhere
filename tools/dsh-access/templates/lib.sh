#!/usr/bin/env bash
# 由 dsh-access render 生成，不要手改；要改就改 site.json 后重新生成。
# 不带参数：只打印将执行的命令。run：执行。rollback：回退。
# shellcheck disable=SC2034  # 各步骤只用到其中一部分变量
set -euo pipefail
umask 077

STEP='{{.Step}}'
SELF="${BASH_SOURCE[0]}"
OUT="$(cd "$(dirname "$SELF")/.." && pwd)"
HOST='{{.Host}}'
LAN_IP='{{.LANIP}}'
RELAY_SSH='{{.RelaySSH}}'
BIN_SRC='{{.BinSrc}}'
BIN="$HOME/.local/bin"
UNITS="$HOME/.config/systemd/user"
GATEWAY_STATE="$HOME/.config/dsh-authgw"
RUNTIME="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
STATE="$HOME/.local/state/dsh-access"
SAVED="$STATE/$STEP/saved"
APPROVE=--owner-approved-dsh-web-restart

MODE=print
STAGE=before
APPROVED=no
NEEDS_APPROVAL=no
UPGRADABLE=no  # 只有 20-gateway 能升级
FILES=()      # 本步骤会改的文件；第一次执行前保存
USER_UNITS=() # 本步骤会改的用户单元；第一次执行前记下是否启用、是否运行
MAPPINGS=()   # 本步骤会改的 Tailscale 端口；第一次执行前记下去向
DEPENDENTS=() # 依赖本步骤的后续步骤；它们没退回时不能先退本步骤

say() { printf '%s\n' "$*"; }
die() {
  printf '停止：%s\n' "$*" >&2
  exit 1
}

# act 打印命令；只有 run 和 rollback 才真正执行。
act() {
  printf '+'
  printf ' %q' "$@"
  printf '\n'
  if [ "$MODE" != print ]; then "$@"; fi
}

# need 是改动前的前提检查。
need() {
  local what="$1"
  shift
  if [ "$MODE" = print ]; then
    say "  前提：$what"
  elif ! "$@" >/dev/null 2>&1; then
    die "前提不满足：$what"
  fi
}

# expect 是改动后的核对，最多等 20 秒。
expect() {
  local what="$1" i
  shift
  if [ "$MODE" = print ]; then
    say "  核对：$what"
    return
  fi
  for ((i = 0; i < 20; i++)); do
    if "$@" >/dev/null 2>&1; then
      say "  已核对：$what"
      return
    fi
    sleep 1
  done
  die "核对未通过：$what"
}

active() { [ "$(systemctl --user is-active "$1")" = active ]; }
inactive() { ! active "$1"; }
listening() { ss -Hltnp | awk -v a="$1" -v p="$2" '$4 == a && index($0, p) { f = 1 } END { exit !f }'; }
mapping() { tailscale serve status --json | "$BIN/dsh-access" mapping --host "$HOST" --port "$1"; }
mapping_is() { [ "$(mapping "$1")" = "$2" ]; }
mapping_in() {
  local got
  got="$(mapping "$1")"
  [ "$got" = "$2" ] || [ "$got" = "$3" ]
}
relay_ssh() { ssh -o BatchMode=yes -o ConnectTimeout=10 "$RELAY_SSH" "$@"; }
# 只有明确得到 BLOCKED 才算隔离有效；ssh 失败或其他回答都不算。
home_isolated() { [ "$(relay_ssh bash -s <"$OUT/remote/probe-home.sh")" = BLOCKED ]; }
journal_clean() {
  local id log
  id="$(systemctl --user show -p InvocationID --value dsh-web.service)"
  [ -n "$id" ] || return 1
  log="$(journalctl --user -o cat --no-pager "_SYSTEMD_INVOCATION_ID=$id")"
  [[ "$log" == *'token=***'* ]] && ! [[ "$log" =~ token=[^*[:space:]] ]]
}

save_state() {
  local f u p
  if [ "$MODE" = print ]; then
    for f in "${FILES[@]}"; do say "  保存原状：$f"; done
    for u in "${USER_UNITS[@]}"; do say "  记下原状态：$u"; done
    for p in "${MAPPINGS[@]}"; do say "  记下原映射：tailnet 的 $p"; done
    return
  fi
  if [ -e "$SAVED" ]; then
    say "  沿用第一次执行前的保存：$SAVED"
    return
  fi
  rm -rf "$SAVED.partial"
  save_into "$SAVED.partial"
  manifest_of "$SAVED.partial" >"$SAVED.partial/manifest"
  mv "$SAVED.partial" "$SAVED"
}

# save_into 把文件、单元状态和映射的现状写进一个新目录；清单由调用者最后写。
save_into() {
  local f u p n=0
  mkdir -p "$1"
  for f in "${FILES[@]}"; do
    if [ -e "$f" ] || [ -L "$f" ]; then cp -a "$f" "$1/file-$n"; fi
    n=$((n + 1))
  done
  for u in "${USER_UNITS[@]}"; do
    # is-enabled 和 is-active 在「否」时返回非 0，这里只要文字。
    { systemctl --user is-enabled "$u" 2>/dev/null || true; } >"$1/enabled-$u"
    { systemctl --user is-active "$u" 2>/dev/null || true; } >"$1/active-$u"
  done
  for p in "${MAPPINGS[@]}"; do mapping "$p" >"$1/mapping-$p"; done
}

# entry 写出一项备份的类型、权限和内容校验，目录逐项往下写；没有的写 absent。
# remote/relay-server.sh 里有同样的一份：它单独送到公网主机上运行。
entry() {
  local name="$1" path="$2" f mode sum
  if [ -L "$path" ]; then
    sum="$(readlink "$path" | sha256sum)"
    printf '%q symlink %s\n' "$name" "${sum%% *}"
  elif [ -d "$path" ]; then
    mode="$(stat -c %a "$path")"
    printf '%q dir %s\n' "$name" "$mode"
    for f in "$path"/* "$path"/.[!.]* "$path"/..?*; do
      if [ -e "$f" ] || [ -L "$f" ]; then entry "$name/${f##*/}" "$f"; fi
    done
  elif [ -f "$path" ]; then
    mode="$(stat -c %a "$path")"
    sum="$(sha256sum <"$path")"
    printf '%q file %s %s\n' "$name" "$mode" "${sum%% *}"
  elif [ -e "$path" ]; then
    die "不认识的文件类型：$path"
  else
    printf '%q absent\n' "$name"
  fi
}

# manifest_of 由保存目录算出清单。保存时写下来，回退前重算一遍，一字不差才算完整。
manifest_of() {
  local LC_ALL=C f u p n=0
  say "dsh-access-saved/1 $STEP"
  for f in "${FILES[@]}"; do
    say "path file-$n $f"
    entry "file-$n" "$1/file-$n"
    n=$((n + 1))
  done
  for u in "${USER_UNITS[@]}"; do
    entry "enabled-$u" "$1/enabled-$u"
    entry "active-$u" "$1/active-$u"
  done
  for p in "${MAPPINGS[@]}"; do entry "mapping-$p" "$1/mapping-$p"; done
}

# intact 核对保存目录与它的清单；第二个参数是算清单用的函数。旧版保存没有清单，也算不完整。
intact() { [ -f "$1/manifest" ] && [ "$("$2" "$1")" = "$(<"$1/manifest")" ]; }

# was 只在回退时用：was enabled|active 单元 值，或 was mapping 端口 去向。
was() { [ "$(<"$SAVED/$1-$2")" = "$3" ]; }

# units_down 停掉并取消启用原来没有启用的单元；必须在删单元文件之前做。
units_down() {
  local u
  for u in "${USER_UNITS[@]}"; do
    if [ "$MODE" = print ]; then
      say "  如果原来没有启用："
      act systemctl --user disable --now "$u"
    elif ! was enabled "$u" enabled && systemctl --user cat "$u" >/dev/null 2>&1; then
      act systemctl --user disable --now "$u"
    fi
  done
}

restore_files() {
  local f n=0
  for f in "${FILES[@]}"; do
    if [ "$MODE" = print ]; then
      say "  恢复原文件：$f"
    else
      # 清单已核对过：没有备份就是原来没有这个文件。
      act rm -f "$f"
      if [ -e "$SAVED/file-$n" ] || [ -L "$SAVED/file-$n" ]; then act cp -a "$SAVED/file-$n" "$f"; fi
    fi
    n=$((n + 1))
  done
  act systemctl --user daemon-reload
}

# units_up 让单元回到原来的启用与运行状态。
units_up() {
  local u
  for u in "${USER_UNITS[@]}"; do
    if [ "$MODE" = print ]; then
      say "  按保存的原状态，只执行其中适用的："
      act systemctl --user enable "$u"
      act systemctl --user restart "$u"
      act systemctl --user stop "$u"
      continue
    fi
    if was enabled "$u" enabled; then act systemctl --user enable "$u"; fi
    if was active "$u" active; then
      act systemctl --user restart "$u"
    elif was enabled "$u" enabled; then
      act systemctl --user stop "$u"
    fi
  done
}

restore_all() {
  units_down
  restore_files
  units_up
}

approved() {
  if [ "$NEEDS_APPROVAL" = no ]; then return; fi
  if [ "$APPROVED" != yes ]; then
    die "这一步会重启 dsh-web，中断所有 Bot。老板批准后加上 $APPROVE"
  fi
  if [[ "$(cat /proc/self/cgroup)" == */dsh-web.service* ]]; then
    say "请改用：systemd-run --user --collect --unit=dsh-access-step $(cd "$(dirname "$SELF")" && pwd)/$(basename "$SELF") $MODE $APPROVE" >&2
    say "结果看：journalctl --user -u dsh-access-step -o cat" >&2
    die "脚本运行在 dsh-web 里面，重启会把它一起结束"
  fi
}

finish() {
  local code=$?
  if [ "$code" = 0 ] || [ "$MODE" = print ]; then return; fi
  if [ "$STAGE" = before ]; then
    say "没有做任何改动。" >&2
  else
    case "$MODE" in
      upgrade | upgrade-rollback)
        say "停在「$STAGE」。已完成的改动没有自动撤销；用下面的命令回到上一版，不要用 rollback：" >&2
        say "  $SELF upgrade-rollback" >&2
        ;;
      *)
        say "停在「$STAGE」。已完成的改动没有自动撤销；查清原因后可以重跑，或回退：" >&2
        say "  $SELF rollback$([ "$NEEDS_APPROVAL" = no ] || printf ' %s' "$APPROVE")" >&2
        ;;
    esac
  fi
}
trap finish EXIT

