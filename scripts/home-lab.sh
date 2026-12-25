#!/usr/bin/env bash
# 隔离的「家里环境」，供手机与桌面端验证绑定、选路与登录：真实的 dsh-authgw、dsh-relay、diagserve，
# 后面接 mock-dsh-server。全部跑在独立的网络命名空间里，不接触本机正在运行的服务；
# 对外只在 127.0.0.1 上打开测试端口。
set -euo pipefail

usage() {
  cat <<'H'
用法：scripts/home-lab.sh start <目录>        启动并一直运行，Ctrl+C 停止；目录须不存在
      scripts/home-lab.sh do <目录> <动作>    对运行中的环境执行动作

动作：
  onboard    打开登记，打印绑定码
  approve    在登记命令里按 y          decline    按 n          cancel    退出登记命令
  revoke     吊销全部设备              expire     注销全部会话
  devices    列出设备                  reports    显示收到的诊断报告数
  mock <路径> 请求 mock-dsh-server 的控制地址，如 mock /mock/sends

测试地址（主机名 home.test）：局域网 192.168.77.1，公网中转 203.0.113.10；端口 13080、18791，登记口 13082。
对外端口都在 127.0.0.1：局域网为原端口加 10000（23080、28791、23082），公网中转加 20000（33080、38791）。
启动后目录里的 ca.pem 是家里根证书。需要 go、node、openssl、socat、script、python3 与非特权网络命名空间。
H
}

case "${1:-}" in
  -h | --help) usage; exit 0 ;;
  start) [ $# -eq 2 ] || { usage >&2; exit 2; } ;;
  do)
    [ $# -ge 3 ] || { usage >&2; exit 2; }
    dir=$2; shift 2
    [ -p "$dir/commands" ] || { echo "环境没有在运行：$dir" >&2; exit 1; }
    rm -f "$dir/answer"
    echo "$*" > "$dir/commands"
    for _ in $(seq 150); do [ -e "$dir/answer" ] && { cat "$dir/answer"; exit 0; }; sleep .1; done
    echo "没有收到结果" >&2; exit 1 ;;
  *) usage >&2; exit 2 ;;
esac

root=$(cd "$(dirname "$0")/.." && pwd)
[ ! -e "$2" ] || { echo "目录已存在：$2" >&2; exit 1; }
mkdir -m 700 "$2"
dir=$(cd "$2" && pwd)
for t in dsh-authgw dsh-relay diagserve; do (cd "$root/tools/$t" && CGO_ENABLED=0 go build -o "$dir/$t" .); done

cat > "$dir/front.mjs" <<'J'
// mock-dsh-server 前面的 https 入口，补上网关依赖而 mock 没有的两处：登录 cookie 的有效期与 303，以及固定的登录检查地址。
import { createServer } from 'node:https'
import { request } from 'node:http'
import { readFileSync } from 'node:fs'
let dropped = new Set()
createServer({ cert: readFileSync('web.pem'), key: readFileSync('web-key.pem') }, (req, res) => {
  const cookie = req.headers.cookie ?? ''
  if (req.url === '/api/__gw-login-check') { res.writeHead(cookie.includes('dsh-auth-emu1=') && !dropped.has(cookie) ? 404 : 401); return res.end() }
  const up = request({ host: '127.0.0.1', port: 13070, method: req.method, path: req.url, headers: req.headers }, (r) => {
    const headers = { ...r.headers }
    const login = headers['set-cookie']?.some((c) => c.startsWith('dsh-auth-'))
    if (login) headers['set-cookie'] = headers['set-cookie'].map((c) => c + '; Max-Age=86400')
    if (r.statusCode === 401) dropped.add(cookie)
    res.writeHead(login ? 303 : r.statusCode, headers)
    res.flushHeaders()
    r.pipe(res)
  })
  up.on('error', () => res.destroy())
  res.on('close', () => up.destroy())
  req.pipe(up)
}).listen(13080, '127.0.0.1')
J

cat > "$dir/inside.sh" <<'I'
set -u
ip link set lo up; ip addr add 192.168.77.1/24 dev lo; ip addr add 203.0.113.10/32 dev lo
ec=(-newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes)
openssl req -x509 "${ec[@]}" -keyout ca-key.pem -out ca.pem -subj /CN=home-lab-ca -days 7 2>/dev/null
openssl req "${ec[@]}" -keyout web-key.pem -out web.csr -subj /CN=home.test 2>/dev/null
printf 'extendedKeyUsage=serverAuth\nsubjectAltName=DNS:home.test\n' > x.ext
openssl x509 -req -in web.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -days 7 -extfile x.ext -out web.pem 2>/dev/null
mkdir -p updates home; export HOME=$PWD/home
printf 'https://127.0.0.1:13080/?token=emu-token-1' > url; chmod 600 url
node "$REPO/scripts/mock-dsh-server.mjs" --port 13070 --manage --v043 > mock.log 2>&1 &
node front.mjs > front.log 2>&1 &
line='dsh1;origin=https://home.test:18791;lan=192.168.77.1:18791;relay=203.0.113.10:18791'
web=(--tls-cert web.pem --tls-key web-key.pem)
./dsh-authgw init --state state > /dev/null
./dsh-authgw serve --state state --lan 192.168.77.1:13080 --host home.test:13080 "${web[@]}" --upstream-ca ca.pem --launch-url url --config-line "$line" 2> gateway.log &
sleep 1
./diagserve serve --store "$PWD/reports.json" --updates-dir "$PWD/updates" --public-host home.test --public-lan 192.168.77.1 --public-relay 203.0.113.10 \
  "${web[@]}" --device-ca state/device-ca.pem --devices state/export/devices.json 2> diagserve.log &
./dsh-relay pki --dir pki --server-ip 203.0.113.10 > /dev/null
./dsh-relay server --bind 203.0.113.10 --cert pki/server.pem --key pki/server-key.pem --ca pki/relay-ca.pem 2> relay-server.log &
sleep .5
./dsh-relay agent --server 203.0.113.10:27443 --cert pki/agent.pem --key pki/agent-key.pem --ca pki/relay-ca.pem 2> relay-agent.log &
for p in 13080 18791 13082; do socat "UNIX-LISTEN:$PWD/lan-$p,fork" "TCP:192.168.77.1:$p" 2>/dev/null & done
for p in 13080 18791; do socat "UNIX-LISTEN:$PWD/relay-$p,fork" "TCP:203.0.113.10:$p" 2>/dev/null & done
sleep 1.5
mkfifo commands terminal; exec 3<> terminal 4<> commands
touch ready
while read -r word rest <&4; do
  {
    case $word in
      onboard)
        rm -f onboard.log
        script -qfc './dsh-authgw onboard --label phone --state state' onboard.log <&3 > /dev/null 2>&1 &
        for _ in $(seq 60); do grep -qa 'enroll=' onboard.log 2>/dev/null && break; sleep .1; done
        grep -ao 'dsh1;[^[:space:]]*' onboard.log | tr -d '\r' | head -1 ;;
      approve) printf 'y\n' >&3; sleep .5; grep -a '公钥指纹' onboard.log | tr -d '\r' ;;
      decline) printf 'n\n' >&3; echo 已拒绝 ;;
      cancel) printf '\003' >&3; echo 已退出 ;;
      revoke) ./dsh-authgw device list --state state | awk 'NR>1 && /有效/ {print $1}' | while read -r id; do ./dsh-authgw device revoke "$id" --state state; done ;;
      expire) ./dsh-authgw sessions revoke --all --state state ;;
      devices) ./dsh-authgw device list --state state ;;
      reports) curl -s http://127.0.0.1:18791/api/diagnostics/issues | grep -o '"event_count": *[0-9]*' | awk -F: '{n+=$2} END {print n+0}' ;;
      mock) curl -s "http://127.0.0.1:13070$rest" ;;
      *) echo "没有这个动作：$word" ;;
    esac
  } > answer.tmp 2>&1
  mv answer.tmp answer
done
I

pids=()
# unshare 等待子进程时忽略 TERM；用 KILL，--kill-child 会带走命名空间里的全部进程
cleanup() { for p in "${pids[@]}"; do kill -KILL "$p" 2>/dev/null || true; done; }
trap cleanup EXIT
trap "exit 143" INT TERM
(cd "$dir" && REPO=$root exec unshare -rnmpf --mount-proc --kill-child bash inside.sh) > "$dir/inside.log" 2>&1 &
pids+=($!)
forward() { socat "TCP-LISTEN:$1,bind=127.0.0.1,fork,reuseaddr" "UNIX-CONNECT:$dir/$2" 2>/dev/null & pids+=($!); }
forward 23080 lan-13080; forward 28791 lan-18791; forward 23082 lan-13082; forward 33080 relay-13080; forward 38791 relay-18791
for _ in $(seq 200); do [ -e "$dir/ready" ] && break; sleep .1; done
[ -e "$dir/ready" ] || { echo "启动失败，见 $dir" >&2; exit 1; }
echo "已启动：$dir"
wait "${pids[0]}"
