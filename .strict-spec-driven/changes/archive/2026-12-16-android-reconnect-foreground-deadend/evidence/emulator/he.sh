#!/bin/bash
# 只操作模拟器 emulator-5554，绝不碰真机 427076ea
A(){ "$HOME/.local/bin/adb" -s emulator-5554 "$@"; }
texts(){ A shell rm -f /sdcard/ui.xml; A shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; A shell cat /sdcard/ui.xml | python3 -c "
import sys,re
x=sys.stdin.read()
for m in re.finditer(r'<node [^>]*>',x):
  n=m.group(0); t=re.search(r' text=\"([^\"]*)\"',n).group(1); d=re.search(r'content-desc=\"([^\"]*)\"',n).group(1)
  b=re.search(r'bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]\"',n)
  if (t or d) and b:
    x1,y1,x2,y2=map(int,b.groups()); print((x1+x2)//2,(y1+y2)//2,' ',t or ('desc:'+d))
"; }
tap_text(){ local l; l=$(texts | grep -F -- "$1" | head -1); [ -z "$l" ] && { echo "NOTFOUND $1"; return 1; }; A shell input tap $(echo $l | awk '{print $1, $2}'); echo "tapped $l"; }
shot(){ A exec-out screencap -p > "$1"; echo "saved $(basename $1)"; }
ts(){ date '+%H:%M:%S.%3N'; }
fwd_up(){ node /tmp/rfg-emu/fwd.mjs >> /tmp/rfg-emu/fwd.log 2>&1 & echo $! > /tmp/rfg-emu/fwd.pid; sleep 0.5; echo "$(ts) fwd up pid=$(cat /tmp/rfg-emu/fwd.pid)"; }
fwd_down(){ kill "$(cat /tmp/rfg-emu/fwd.pid)" 2>/dev/null; echo "$(ts) fwd down"; }
pill(){ texts | grep -E "连接状态|Connection:" ; }
