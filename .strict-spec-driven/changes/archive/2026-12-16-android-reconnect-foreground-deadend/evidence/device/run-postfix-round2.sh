#!/bin/bash
# Redmi 427076ea 改后验证（与改前第三轮同步骤）；只操作 -s 427076ea
R=/home/wx766/Code/dsh-anywhere-diag/evidence-logs/2026-12-16-android-reconnect-foreground-redmi
source $R/hr.sh
st(){ local p; for k in 1 2 3; do p=$(texts | awk '$2<300' | grep -E "连接状态|远端版本|DSH Anywhere"); [ -n "$p" ] && break; sleep 0.5; done
  if [ -z "$p" ]; then echo "(dump失败)"; else q=$(echo "$p" | grep -m1 "连接状态"); echo "${q:-(无胶囊=在线)}"; fi; }
reqs(){ grep -c "POST /api/bot\|GET " /tmp/rfg-mock2/mock.log; }
A logcat -c; (A logcat -v time -s DshReconnect > $R/redmi-logcat-dshreconnect-postfix-round2.txt 2>&1 & echo $! > /tmp/rfg-mock2/logcat.pid)
echo "$(ts) [postfix round2] 初始：$(st) mock请求=$(reqs)"
A shell input keyevent 26; echo "$(ts) keyevent 26 关屏"; sleep 2
echo "$(ts) $(A shell dumpsys power | grep -m1 mWakefulness= | tr -d ' \r')"
A reverse --remove tcp:13089; echo "$(ts) 移除 adb reverse（harness 不可达） list=[$(A reverse --list | tr -d '\r')]"
sleep 15
A shell input keyevent KEYCODE_WAKEUP; echo "$(ts) KEYCODE_WAKEUP（本机无锁屏，唤醒即回 App）"
sleep 1; echo "$(ts) $(A shell dumpsys power | grep -m1 mWakefulness= | tr -d ' \r') | $(A shell dumpsys activity activities | grep -m1 mResumedActivity | tr -d '\r' | sed 's/^ *//')"
for i in $(seq 1 15); do s=$(st); echo "$(ts) $s"; case "$s" in *离线*) break;; esac; sleep 1; done
shot $R/r33-postfix-round2-after-wake-offline.png
A reverse tcp:13089 tcp:13089 >/dev/null; C0=$(reqs); T0=$(date +%s.%N); echo "$(ts) 恢复 adb reverse（harness 可达）list=[$(A reverse --list | tr -d '\r')] mock请求基数=$C0；不点任何控件"
ok=0
for i in $(seq 1 12); do sleep 3; A shell input keyevent KEYCODE_SHIFT_LEFT; s=$(st); el=$(python3 -c "import time;print(f'{time.time()-$T0:.1f}')"); echo "$(ts) +${el}s $s mock请求增量=$(( $(reqs)-C0 ))"; case "$s" in *在线*) ok=1; break;; esac; done
shot $R/r34-postfix-round2-auto-online.png
echo "$(ts) 自动恢复=$ok"
sleep 1; kill $(cat /tmp/rfg-mock2/logcat.pid)
echo "$(ts) --- DshReconnect ---"; grep -v "^-----" $R/redmi-logcat-dshreconnect-postfix-round2.txt
echo "--- mock 恢复可达后首个请求 ---"; awk -v t="$(date -u -d @${T0%.*} '+%Y-%m-%dT%H:%M:%S')" '$1>=t' /tmp/rfg-mock2/mock.log | grep -E '^[0-9]{4}-' | head -3
