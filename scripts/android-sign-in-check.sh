#!/usr/bin/env bash
# 在指定的安卓设备上，用真实的 dsh-authgw 核对手机登记与登录（device-sign-in）。
# 网关、dsh 替身与证书都在独立的网络命名空间里，不接触本机正在运行的服务；设备经 adb reverse 访问。
set -euo pipefail

usage() {
  cat <<'H'
用法：scripts/android-sign-in-check.sh --serial <设备序列号> [--old-way] [--finger]

  --serial   adb devices 里的序列号，必须写明；测试期间会设置并清除锁屏密码（--finger 除外），只用测试设备
  --old-way  新系统上也按 Android 8 到 10 的方式确认
  --finger   用指纹确认：设备要事先录好指纹，锁屏设置不变；模拟器自动触碰，真机要人按两次

先安装 app-debug.apk 与 app-debug-androidTest.apk。需要 go、openssl、socat、script、python3，以及 unshare 的非特权网络命名空间。
H
}

serial= per_use=true confirm_by=pin
while [ $# -gt 0 ]; do
  case $1 in
    -h | --help) usage; exit 0 ;;
    --serial) serial=${2:-}; shift 2 ;;
    --old-way) per_use=false; shift ;;
    --finger) confirm_by=finger; shift ;;
    *) usage >&2; exit 2 ;;
  esac
done
[ -n "$serial" ] || { usage >&2; exit 2; }

root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
pids=()
cleanup() {
  # unshare 等待子进程时忽略 TERM；用 KILL，--kill-child 会带走命名空间里的全部进程
  for p in "${pids[@]}"; do kill -KILL "$p" 2>/dev/null || true; done
  adb -s "$serial" reverse --remove tcp:23080 >/dev/null 2>&1 || true
  adb -s "$serial" reverse --remove tcp:23082 >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap "exit 143" INT TERM

# 换证窗口放宽到 400 天，才能立刻核对换证；其余代码不变
cp -r "$root/tools/dsh-authgw" "$work/src"
sed -i 's/renewBefore      = 60 \* 24/renewBefore      = 400 * 24/' "$work/src/ca.go"
grep -q 'renewBefore      = 400' "$work/src/ca.go"
(cd "$work/src" && CGO_ENABLED=0 go build -o "$work/authgw" .)

cat > "$work/upstream.py" <<'P'
# dsh 的最小替身：带启动 token 访问根路径时发登录 cookie，其余按有没有 cookie 回答。
import http.server, ssl, sys
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        ok = 'dsh-auth-x=v1' in (self.headers.get('Cookie') or '')
        if self.path == '/?token=launch':
            self.send_response(303); self.send_header('Set-Cookie', 'dsh-auth-x=v1; Path=/; Max-Age=3600; HttpOnly'); self.send_header('Location', '/'); self.send_header('Content-Length', '0'); self.end_headers(); return
        body = b'home' if ok else b'unauthorized'
        self.send_response((200 if self.path == '/' else 404) if ok else 401); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
    do_HEAD = do_GET
    def log_message(self, *a): pass
c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); c.load_cert_chain('web.pem', 'web-key.pem')
s = http.server.ThreadingHTTPServer(('127.0.0.1', 13080), H); s.socket = c.wrap_socket(s.socket, server_side=True); s.serve_forever()
P

cat > "$work/home.sh" <<'H'
set -eu
ip link set lo up; ip addr add 192.168.77.1/24 dev lo
ec=(-newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes)
openssl req -x509 "${ec[@]}" -keyout ca-key.pem -out ca.pem -subj /CN=test-home-ca -days 2 2>/dev/null
openssl req "${ec[@]}" -keyout web-key.pem -out web.csr -subj /CN=home.test 2>/dev/null
printf 'extendedKeyUsage=serverAuth\nsubjectAltName=DNS:home.test\n' > x.ext
openssl x509 -req -in web.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -days 2 -extfile x.ext -out web.pem 2>/dev/null
echo 'https://127.0.0.1:13080/?token=launch' > url; chmod 600 url
python3 -I upstream.py 2> upstream.log &
./authgw init --state state > /dev/null
./authgw serve --state state --lan 192.168.77.1:13080 --host home.test:13080 --tls-cert web.pem --tls-key web-key.pem --upstream-ca ca.pem \
  --launch-url url --config-line 'dsh1;origin=https://home.test:18791;lan=192.168.77.1:18791' 2> gateway.log &
for p in 13080 13082; do socat "UNIX-LISTEN:$PWD/p$p,fork" "TCP:192.168.77.1:$p" & done
sleep 1.5
mkfifo keys; exec 3<> keys
script -qfc './authgw onboard --label phone --text --state state' onboard.log <&3 > /dev/null &
for _ in $(seq 1500); do
  if [ -e approve ]; then rm approve; printf 'y\n' >&3; fi
  if [ -e revoke ]; then rm revoke; ./authgw device revoke "$(./authgw device list --state state | awk 'NR==2{print $1}')" --state state; fi
  [ -e stop ] && break
  sleep .2
done
kill $(jobs -p) 2>/dev/null || true
H
chmod +x "$work/authgw"
(cd "$work" && exec unshare -rnmpf --mount-proc --kill-child bash home.sh) > "$work/home.log" 2>&1 &
pids+=($!)

for port in 13080 13082; do
  socat "TCP-LISTEN:$((port + 10000)),bind=127.0.0.1,fork,reuseaddr" "UNIX-CONNECT:$work/p$port" 2>/dev/null &
  pids+=($!)
  adb -s "$serial" reverse "tcp:$((port + 10000))" "tcp:$((port + 10000))" > /dev/null
done
for _ in $(seq 100); do grep -qa 'enroll=' "$work/onboard.log" 2>/dev/null && break; sleep .2; done
code=$(grep -ao 'dsh1;[^[:space:]]*' "$work/onboard.log" | head -1)
[ -n "$code" ] || { echo "网关没有启动" >&2; cat "$work/home.log" "$work/gateway.log" >&2; exit 1; }

adb -s "$serial" logcat -c
runner=work.keepwriting.dshanywhere.test/androidx.test.runner.AndroidJUnitRunner
adb -s "$serial" shell "am instrument -w -e class work.keepwriting.dshanywhere.SignInWithGatewayTest -e code '$code' -e roots '$(base64 -w0 "$work/ca.pem")' -e portShift 10000 -e perUse $per_use -e confirmBy $confirm_by $runner" > "$work/test.log" 2>&1 &
test=$!
logs() { adb -s "$serial" logcat -d -s DshSignIn:I | tr -d '\r'; }
approved= revoked=
while kill -0 $test 2>/dev/null; do
  if [ -z "$approved" ] && grep -qa 'y/N' "$work/onboard.log"; then
    shown=$(tr -d '\r' < "$work/onboard.log" | grep -a '公钥指纹' | sed 's/.*：//')
    phone=$(logs | sed -n 's/.*FINGERPRINT //p')
    echo "指纹：电脑 $shown，手机 $phone"
    [ "$shown" = "$phone" ] || { echo "两边指纹不同" >&2; exit 1; }
    touch "$work/approve"; approved=1
  fi
  if [ -z "$revoked" ] && logs | grep -q READY_TO_REVOKE; then touch "$work/revoke"; revoked=1; fi
  if [ $confirm_by = finger ] && [[ $serial == emulator-* ]]; then
    adb -s "$serial" emu finger touch 1 > /dev/null; sleep .3; adb -s "$serial" emu finger remove > /dev/null
  fi
  sleep 1
done
wait $test || true
touch "$work/stop"
logs | sed -n 's/.*DshSignIn: \(TLS .*\)/\1/p'
tr -d '\r' < "$work/test.log" | grep -vE '^\s+at (java|android|org\.junit|androidx|dalvik)'
grep -q '^OK (1 test)' <(tr -d '\r' < "$work/test.log")
