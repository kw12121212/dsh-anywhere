#!/bin/bash
. /tmp/rd-emu/h.sh
ts(){ date '+%H:%M:%S.%3N'; }
offline(){ texts | grep -q -E '  (Offline|离线)$'; }
wait_state(){ local start=$(date +%s.%N)
  while :; do if [ "$1" = offline ]; then offline && break; else offline || break; fi
    (( $(echo "$(date +%s.%N) - $start > $2" | bc) )) && { echo "TIMEOUT waiting $1"; return 1; }; sleep 0.3; done
  echo "reached $1 after $(echo "$(date +%s.%N) - $start" | bc | cut -c1-5)s (UI 轮询含 uiautomator dump 开销)"; }
wifi_on(){ A shell svc wifi enable; sleep 1; A shell cmd wifi connect-network AndroidWifi open >/dev/null 2>&1; }
A shell input keyevent 4; sleep 1
A logcat -c
A logcat -v time -s DshReconnect > /tmp/rd-emu/logcat-b.txt 2>&1 &
echo "[$(ts)] B0 起点：wifi 已连、data 关"; A shell svc data disable; sleep 3; offline && echo "STATE offline" || echo "STATE online"
echo "[$(ts)] B1 断网：wifi 关（无任何网络）"; A shell svc wifi disable; wait_state offline 40; shot /tmp/rd-emu/t8-01-offline.png
sleep 8
echo "[$(ts)] B2 恢复：开 wifi 并连 AndroidWifi，无手动重试"; wifi_on; wait_state online 40; shot /tmp/rd-emu/t8-02-online-after-restore.png
for i in 1 2 3; do
  sleep 4
  echo "[$(ts)] B3.$i 切到蜂窝：先开 data 再关 wifi"; A shell svc data enable; sleep 3; A shell svc wifi disable; sleep 6
  offline && echo "STATE offline" || echo "STATE online"
  echo "[$(ts)] B4.$i 切回 wifi：开 wifi 再关 data"; wifi_on; sleep 6; A shell svc data disable; sleep 6
  offline && echo "STATE offline" || echo "STATE online"
done
shot /tmp/rd-emu/t8-03-online-after-switches.png
echo "[$(ts)] B5 长断网 30s：看退避周期探活续排"; A shell svc wifi disable; wait_state offline 40; sleep 30
echo "[$(ts)] C1 离线中进研究主管发文字"
tap_text "研究主管"; sleep 2
texts | grep -E 'Message|Send|消息|发送' | head -4
