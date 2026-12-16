#!/bin/bash
# 用法：run.sh <标签 before|after>；只操作 emulator-5554
source /tmp/rfg-emu/he.sh
L=$1; O=/tmp/rfg-emu/$L; mkdir -p $O
st(){ local p; p=$(pill | head -1); [ -z "$p" ] && p="(无胶囊=在线)"; echo "$p"; }
conns(){ grep -c conn /tmp/rfg-emu/fwd.log; }
A logcat -c; (A logcat -v time -s DshReconnect > $O/logcat-dshreconnect.txt 2>&1 & echo $! > $O/logcat.pid)
echo "$(ts) [$L] screen_off_timeout=$(A shell settings get system screen_off_timeout | tr -d '\r') version=$(A shell dumpsys package work.keepwriting.dshanywhere | grep -m1 versionName | tr -d ' \r')"
echo "$(ts) 初始：$(st)"; shot $O/01-online.png
A shell input keyevent 26; echo "$(ts) keyevent 26 关屏"; sleep 2
echo "$(ts) $(A shell dumpsys power | grep -m1 mWakefulness= | tr -d ' \r') | $(A shell dumpsys activity activities | grep -m1 mResumedActivity | tr -d '\r' | sed 's/^ *//') | lifecycle: $(A shell dumpsys activity activities | grep -m1 -A0 'work.keepwriting.dshanywhere/.MainActivity' >/dev/null && A shell dumpsys activity work.keepwriting.dshanywhere/.MainActivity | grep -m1 -E 'mResumed=|mStopped=' | tr -d '\r' | sed 's/^ *//')"
fwd_down; sleep 8
A shell input keyevent KEYCODE_WAKEUP; sleep 0.5; A shell input keyevent 82; echo "$(ts) 唤醒+keyevent 82 解锁"
sleep 1; echo "$(ts) $(A shell dumpsys power | grep -m1 mWakefulness= | tr -d ' \r') | $(A shell dumpsys activity activities | grep -m1 mResumedActivity | tr -d '\r' | sed 's/^ *//')"
for i in $(seq 1 12); do s=$(st); echo "$(ts) $s"; case "$s" in *离线*) break;; esac; sleep 1.5; done
shot $O/02-offline-after-unlock.png
fwd_up; C0=$(conns); T0=$(date +%s.%N); echo "$(ts) 恢复可达，fwd conn 基数=$C0"
ok=0
for i in $(seq 1 12); do sleep 4; A shell input keyevent KEYCODE_SHIFT_LEFT; s=$(st); el=$(python3 -c "import time;print(f'{time.time()-$T0:.1f}')"); echo "$(ts) +${el}s $s conn增量=$(( $(conns)-C0 ))"; case "$s" in *在线*) ok=1; break;; esac; done
shot $O/03-after-wait.png
echo "$(ts) 自动恢复=$ok"
echo "$(ts) --- DshReconnect ---"; cat $O/logcat-dshreconnect.txt | grep -v "^-----"
