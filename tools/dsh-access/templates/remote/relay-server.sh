#!/usr/bin/env bash
# 在公网主机上以 root 运行，由 40-relay-server 和 95-frp-down 通过 ssh 调用。
# 只动 dsh-relay 自己的文件与服务，以及 frps 的启停；不碰防火墙、sshd 和其他服务。
set -euo pipefail
umask 077
ROOT="${DSH_ACCESS_ROOT:-}" # 只给测试用
UNIT=dsh-relay-server.service
BIN="$ROOT/usr/local/bin/dsh-relay"
CONF="$ROOT/etc/dsh-relay"
UNIT_FILE="$ROOT/etc/systemd/system/$UNIT"
BEFORE="$ROOT/root/dsh-access-before"

# unit_save 记下单元是否启用、是否运行；unit_restore 照着恢复，调用前单元已停止并取消启用。
unit_save() {
  { systemctl is-enabled "$1" 2>/dev/null || true; } >"$2/enabled"
  { systemctl is-active "$1" 2>/dev/null || true; } >"$2/active"
}
unit_restore() {
  if [ "$(<"$2/enabled")" = enabled ]; then systemctl enable "$1"; fi
  if [ "$(<"$2/active")" = active ]; then systemctl restart "$1"; fi
}

case "${1:-}" in
  install)
    dir="${2:?缺少上传目录}"
    trap 'rm -rf "$dir"' EXIT
    if [ ! -e "$BEFORE/relay" ]; then
      rm -rf "$BEFORE/relay.partial"
      mkdir -p "$BEFORE/relay.partial"
      unit_save "$UNIT" "$BEFORE/relay.partial"
      if [ -e "$BIN" ]; then cp -a "$BIN" "$BEFORE/relay.partial/bin"; fi
      if [ -e "$UNIT_FILE" ]; then cp -a "$UNIT_FILE" "$BEFORE/relay.partial/unit"; fi
      if [ -e "$CONF" ]; then cp -a "$CONF" "$BEFORE/relay.partial/conf"; fi
      mv "$BEFORE/relay.partial" "$BEFORE/relay"
    fi
    if ! id dsh-relay >/dev/null 2>&1; then
      useradd --system --no-create-home --shell /usr/sbin/nologin dsh-relay
    fi
    install -D -m 0755 "$dir/dsh-relay" "$BIN"
    mkdir -p "$CONF"
    chmod 0750 "$CONF"
    for f in server.pem server-key.pem relay-ca.pem; do install -m 0640 "$dir/$f" "$CONF/$f"; done
    chgrp -R dsh-relay "$CONF"
    install -m 0644 "$dir/$UNIT" "$UNIT_FILE"
    systemctl daemon-reload
    systemctl enable "$UNIT"
    systemctl restart "$UNIT"
    ;;
  remove)
    if [ ! -e "$BEFORE/relay" ]; then exit 0; fi
    if [ -e "$UNIT_FILE" ]; then systemctl disable --now "$UNIT"; fi
    rm -rf "$BIN" "$UNIT_FILE" "$CONF"
    if [ -e "$BEFORE/relay/bin" ]; then cp -a "$BEFORE/relay/bin" "$BIN"; fi
    if [ -e "$BEFORE/relay/conf" ]; then cp -a "$BEFORE/relay/conf" "$CONF"; fi
    if [ -e "$BEFORE/relay/unit" ]; then cp -a "$BEFORE/relay/unit" "$UNIT_FILE"; fi
    systemctl daemon-reload
    if [ -e "$UNIT_FILE" ]; then unit_restore "$UNIT" "$BEFORE/relay"; fi
    mv "$BEFORE/relay" "$BEFORE/relay-restored-$(date +%s)-$$"
    ;;
  status)
    systemctl is-active "$UNIT"
    ;;
  frp-stop)
    systemctl cat frps.service >/dev/null
    if [ ! -e "$BEFORE/frp" ]; then
      rm -rf "$BEFORE/frp.partial"
      mkdir -p "$BEFORE/frp.partial"
      unit_save frps.service "$BEFORE/frp.partial"
      install -m 0600 "$ROOT/usr/local/frp/frps.yml" "$BEFORE/frp.partial/frps.yml"
      mv "$BEFORE/frp.partial" "$BEFORE/frp"
    fi
    systemctl disable --now frps.service
    ;;
  frp-stopped)
    [ "$(systemctl is-active frps.service || true)" != active ]
    ss -Hltn | awk '$4 ~ /:7000$/ { f = 1 } END { exit f }'
    ;;
  frp-restore)
    if [ ! -e "$BEFORE/frp" ]; then exit 0; fi
    systemctl disable --now frps.service
    unit_restore frps.service "$BEFORE/frp"
    mv "$BEFORE/frp" "$BEFORE/frp-restored-$(date +%s)-$$"
    ;;
  *)
    echo "用法：relay-server.sh install 上传目录 | remove | status | frp-stop | frp-stopped | frp-restore" >&2
    exit 2
    ;;
esac
