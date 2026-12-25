#!/usr/bin/env bash
# 隔离联调：在独立的网络空间里，用真实的四个程序和生成的启动参数跑一遍。碰不到本机网络与现网端口。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && git rev-parse --show-toplevel)"
if [ "${1:-}" != inside ]; then
  W="$(mktemp -d)"
  trap 'rm -rf "$W"' EXIT
  mkdir -p "$W/bin"
  for t in dsh-access dsh-authgw dsh-relay diagserve; do (cd "$ROOT/tools/$t" && CGO_ENABLED=0 go build -o "$W/bin/$t" .) & done
  wait
  unshare -rn --pid --fork --mount-proc --kill-child bash "$0" inside "$W"
  exit
fi
W="$2"
export HOME="$W/home" XDG_RUNTIME_DIR="$W/run"
mkdir -p "$HOME/.dsh/tls" "$HOME/.local/bin" "$XDG_RUNTIME_DIR/dsh-authgw" "$HOME/.local/share/dsh-diagserve/updates"
cp "$W"/bin/* "$HOME/.local/bin/"
A="$HOME/.local/bin/dsh-access"
ok() { echo "通过：$*"; }
bad() { echo "失败：$*"; tail -n 5 "$W"/*.log; exit 1; }

# 家里 192.168.77.10；对面同时扮演公网主机 203.0.113.10 和局域网里的另一台设备。
unshare -n sleep 600 &
FAR=$!
sleep 0.3
ip link set lo up
ip link add home0 type veth peer name far0 netns "$FAR"
ip addr add 192.168.77.10/24 dev home0; ip addr add 203.0.113.9/24 dev home0; ip link set home0 up
far() { nsenter -t "$FAR" -n "$@"; }
far ip link set lo up; far ip addr add 192.168.77.20/24 dev far0; far ip addr add 203.0.113.10/24 dev far0; far ip link set far0 up

# LAN CA 与生成物
T="$HOME/.dsh/tls"
openssl ecparam -name prime256v1 -genkey -noout -out "$T/root-ca-key.pem"
openssl req -x509 -new -key "$T/root-ca-key.pem" -days 4000 -subj "/CN=drill LAN CA" -addext keyUsage=critical,keyCertSign -out "$T/root-ca.pem"
HOSTNAME_=home.example.ts.net
C="$HOME/.config/dsh-access/certs"
"$A" certs issue --dir "$C" --ca "$T/root-ca.pem" --ca-key "$T/root-ca-key.pem" --host "$HOSTNAME_" >/dev/null
for n in gateway discovery; do # 换成只剩 30 天的旧证书，私钥不变
  openssl req -new -key "$C/$n-key.pem" -subj "/CN=dsh-access $n" -out "$W/csr"
  openssl x509 -req -in "$W/csr" -CA "$T/root-ca.pem" -CAkey "$T/root-ca-key.pem" -CAcreateserial -days 30 -out "$C/$n.pem" \
    -extfile <(printf 'subjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature\n' "$HOSTNAME_") 2>/dev/null
done
cat >"$W/site.json" <<J
{"host":"$HOSTNAME_","lan_ip":"192.168.77.10","lan_cidr":"192.168.77.0/24","relay_ip":"203.0.113.10","relay_ssh":"relay","home_tailnet_ip":"100.64.0.7","bin_src":"$W/bin"}
J
"$A" render --config "$W/site.json" --out "$W/out" >/dev/null
"$HOME/.local/bin/dsh-authgw" init >/dev/null
"$HOME/.local/bin/dsh-relay" pki --dir "$HOME/.config/dsh-relay" --server-ip 203.0.113.10 >/dev/null
printf 'https://%s:13080/?token=drill\n' "$HOSTNAME_" >"$XDG_RUNTIME_DIR/dsh-authgw/dsh-web-url"
chmod 600 "$XDG_RUNTIME_DIR/dsh-authgw/dsh-web-url"

# 启动参数取自生成的单元，只展开 systemd 的 %h 和 %t。
start() { # 名字 单元文件 前缀命令…
  local name="$1" line
  line="$(sed -e ':a' -e '/\\$/N; s/\\\n//; ta' "$W/out/units/$2" | sed -n 's/^ExecStart=\(..*\)/\1/p' | tail -n 1)"
  line="${line//%h/$HOME}"; line="${line//%t/$XDG_RUNTIME_DIR}"
  line="${line//\/etc\/dsh-relay/$HOME/.config/dsh-relay}"; line="${line//\/usr\/local\/bin/$HOME/.local/bin}"
  shift 2
  eval "exec \"\$@\" $line" >"$W/$name.log" 2>&1 & # exec：记录的 PID 就是程序本身
  echo $! >"$W/$name.pid"
}
# 假的 sshd：一连上就报 SSH 标识，用来证明没有证书时看不到它
python3 -I -c '
import socket
s=socket.create_server(("127.0.0.1",2222))
while True:
    c,_=s.accept(); c.sendall(b"SSH-2.0-drill\r\n"); c.close()' &
start gateway dsh-authgw.service env
for _ in $(seq 50); do [ -s "$HOME/.config/dsh-authgw/export/devices.json" ] && break; sleep 0.1; done
start discovery diagserve-public.conf env
start relay dsh-relay-server.service nsenter -t "$FAR" -n
sleep 0.5
start agent dsh-relay-agent-ssh.conf env
for _ in $(seq 100); do grep -q '"msg":"online"' "$W/agent.log" && break; sleep 0.1; done
grep -q '"msg":"online"' "$W/agent.log" || bad "agent 没有连上"
ok "四个程序按生成的启动参数运行，agent 已连上"

chk() { far "$A" check --config "$W/site.json" --at "$1" --lan-ca "$T/root-ca.pem" --out "$W/evidence"; }
chk public >"$W/public.txt" || { cat "$W/public.txt"; bad "公网检查"; }
ok "公网检查全部通过（没有设备证书拿不到数据，看不到 SSH）"
chk lan >"$W/lan.txt" || { cat "$W/lan.txt"; bad "局域网检查"; }
ok "局域网检查全部通过"

# 没带设备证书，服务端会拒绝，openssl 因此返回非 0；这里只取它出示的证书。
ends() { { far openssl s_client -connect "$1" -servername "$HOSTNAME_" </dev/null 2>/dev/null || true; } | openssl x509 -noout -enddate; }
g0="$(ends 192.168.77.10:13080)"; d0="$(ends 192.168.77.10:18791)"; r0="$(ends 203.0.113.10:13080)"
"$A" certs renew --dir "$C" --ca "$T/root-ca.pem" --ca-key "$T/root-ca-key.pem" >/dev/null
g1="$(ends 192.168.77.10:13080)"; d1="$(ends 192.168.77.10:18791)"; r1="$(ends 203.0.113.10:13080)"
[ -n "$g0" ] && [ "$g0" != "$g1" ] && [ -n "$d0" ] && [ "$d0" != "$d1" ] && [ "$r0" = "$g0" ] && [ "$r1" = "$g1" ] || bad "续期后没有换证书"
for p in gateway:dsh-authgw discovery:diagserve agent:dsh-relay; do
  [ "$(cat "/proc/$(cat "$W/${p%%:*}.pid")/comm")" = "${p#*:}" ] || bad "$p 不是原来的进程"
done
ok "续期后三个进程没有重启，局域网与公网都已看到新证书"

kill "$(cat "$W/agent.pid")"; sleep 1
if chk public >"$W/down.txt"; then bad "停掉中转后公网检查不应通过"; fi
grep -q '^失败 public-13080' "$W/down.txt" || bad "停掉中转后 13080 的结论不对"
[ "$(far timeout 5 bash -c 'exec 3<>/dev/tcp/203.0.113.10/13080; printf "GET / HTTP/1.0\r\n\r\n" >&3; cat <&3' 2>/dev/null | wc -c)" = 0 ] || bad "停掉中转后公网 13080 仍有数据"
ok "停掉中转后，公网 13080 收到 0 字节"
if grep -rlE 'token=drill|PRIVATE KEY' "$W"/*.log "$W/evidence" "$W"/*.txt; then bad "日志或证据里有敏感内容"; fi
[ "$(stat -c %a "$W/evidence")" = 700 ] || bad "证据目录权限"
ok "日志与证据里没有 token 和私钥"
echo "联调通过"
