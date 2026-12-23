ABOUT="在公网主机上部署中转服务端。家里的 agent 还没上线时，各端口连上就断"
DEPENDENTS=(50-relay-agent)
PKI="$HOME/.config/dsh-relay"
RELAY_IP='{{.RelayIP}}'

remote() { relay_ssh sudo -n bash -s -- "$@" <"$OUT/remote/relay-server.sh"; }
upload_and_install() {
  local dir
  dir="$(relay_ssh mktemp -d /tmp/dsh-access.XXXXXX)"
  [[ "$dir" =~ ^/tmp/dsh-access\.[A-Za-z0-9]+$ ]] || die "公网主机返回的临时目录不对"
  scp -q -o BatchMode=yes "$BIN_SRC/dsh-relay" "$OUT/units/dsh-relay-server.service" \
    "$PKI/server.pem" "$PKI/server-key.pem" "$PKI/relay-ca.pem" "$RELAY_SSH:$dir/"
  remote install "$dir"
}

prerequisites() {
  need "能用 ssh 登录公网主机，且 sudo 不用密码" relay_ssh sudo -n true
}
apply() {
  if [ "$MODE" = print ] || [ ! -e "$PKI/relay-ca.pem" ]; then
    act "$BIN_SRC/dsh-relay" pki --dir "$PKI" --server-ip "$RELAY_IP"
  fi
  act upload_and_install
  say "  公网主机上执行的内容见 remote/relay-server.sh；CA 私钥不上传。"
}
verify() { expect "中转服务端正在运行" remote status; }
undo() {
  act remote remove
  say "  中转证书保留在 $PKI。"
}
