ABOUT="安装 dsh-access 和每日续期定时器。前提是三张服务证书已经签发"
FILES=("$BIN/dsh-access" "$UNITS/dsh-access-renew.service" "$UNITS/dsh-access-renew.timer")
USER_UNITS=(dsh-access-renew.timer)
# 后面各步核对映射时要用 dsh-access
DEPENDENTS=(30-discovery 60-tailnet-test 80-front-door)

certs_ok() { "$1" certs status --dir "$HOME/.config/dsh-access/certs" --ca "$HOME/.dsh/tls/root-ca.pem" --host "$HOST"; }

prerequisites() {
  need "三张服务证书正常（dsh-access certs status）" certs_ok "$BIN_SRC/dsh-access"
}
apply() {
  act install -D -m 0755 "$BIN_SRC/dsh-access" "$BIN/dsh-access"
  act install -D -m 0644 "$OUT/units/dsh-access-renew.service" "$UNITS/dsh-access-renew.service"
  act install -D -m 0644 "$OUT/units/dsh-access-renew.timer" "$UNITS/dsh-access-renew.timer"
  act systemctl --user daemon-reload
  act systemctl --user enable --now dsh-access-renew.timer
  act systemctl --user start dsh-access-renew.service
}
verify() {
  expect "定时器正在运行" active dsh-access-renew.timer
  expect "证书正常" certs_ok "$BIN/dsh-access"
}
undo() { restore_all; }
