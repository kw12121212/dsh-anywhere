#!/bin/bash
. /tmp/rd-emu/h.sh
ts(){ date '+%H:%M:%S.%3N'; }
offline(){ texts | grep -q -E '  (Offline|离线)$'; }
wait_state(){ # $1=online|offline  $2=timeout s ; prints elapsed
  local start=$(date +%s.%N) end
  while :; do
    if [ "$1" = offline ]; then offline && break; else offline || break; fi
    end=$(date +%s.%N); (( $(echo "$end - $start > $2" | bc) )) && { echo "TIMEOUT waiting $1"; return 1; }
    sleep 0.3
  done
  echo "reached $1 after $(echo "$(date +%s.%N) - $start" | bc | cut -c1-5)s"
}
A logcat -c
A logcat -v time -s DshReconnect > /tmp/rd-emu/logcat.txt 2>&1 &
LC=$!
echo "[$(ts)] b1 baseline: data on, wifi on"; A shell svc data enable; A shell svc wifi enable; sleep 4
echo "[$(ts)] b2 断网：wifi+data 都关"; A shell svc wifi disable; A shell svc data disable
wait_state offline 40
shot /tmp/rd-emu/t8-01-offline.png
echo "[$(ts)] b3 恢复：只开 wifi"; A shell svc wifi enable
wait_state online 30
shot /tmp/rd-emu/t8-02-online-wifi.png
sleep 3
echo "[$(ts)] b4 切网：先开 data，再关 wifi（旧网络 onLost 晚于新网络）"; A shell svc data enable; sleep 2; A shell svc wifi disable
sleep 6; offline && echo "STATE offline after switch" || echo "STATE online after switch"
echo "[$(ts)] b5 切回：开 wifi 关 data"; A shell svc wifi enable; sleep 2; A shell svc data disable
sleep 6; offline && echo "STATE offline after switch-back" || echo "STATE online after switch-back"
echo "[$(ts)] b6 长断网 25s 看退避周期探活"; A shell svc wifi disable; wait_state offline 40; sleep 25
echo "[$(ts)] c1 离线中进入研究主管发一条文字"; tap_text "研究主管"; sleep 2
A shell input tap 450 2200; sleep 0.5; texts | grep -i -E 'message|消息' | head -3
