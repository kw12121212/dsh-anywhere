ABOUT="打开家里 SSH 的公网入口：先验设备证书，再到家里 sshd。做完并检查通过后，才在云安全组放行 27422"
FILES=("$UNITS/dsh-relay-agent.service.d/ssh.conf")
USER_UNITS=(dsh-relay-agent.service)
DEPENDENTS=(95-frp-down)

sshd_hardened() {
  local c
  c="$(sudo -n sshd -T)"
  grep -qx 'permitrootlogin no' <<<"$c" && grep -q '^allowusers ' <<<"$c" && grep -qE '^logingracetime ([1-9]|1[0-9]|20)$' <<<"$c"
}

prerequisites() {
  need "中转 agent 正在运行" active dsh-relay-agent.service
  need "SSH 门的证书已签发" test -s "$HOME/.config/dsh-access/certs/ssh.pem"
  need "网关已导出 SSH 允许名单" test -e "$GATEWAY_STATE/export/ssh-allow"
  need "家里 sshd 已加固（PermitRootLogin no、AllowUsers、LoginGraceTime 不超过 20 秒）" sshd_hardened
}
apply() {
  act install -D -m 0644 "$OUT/units/dsh-relay-agent-ssh.conf" "$UNITS/dsh-relay-agent.service.d/ssh.conf"
  act systemctl --user daemon-reload
  act systemctl --user restart dsh-relay-agent.service
}
verify() { expect "agent 正在运行" active dsh-relay-agent.service; }
undo() {
  say "  先在云安全组关掉 27422。"
  restore_all
}
