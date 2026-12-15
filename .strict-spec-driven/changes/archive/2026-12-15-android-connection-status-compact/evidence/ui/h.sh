#!/bin/bash
# 只操作模拟器 emulator-5554，绝不碰真机
A(){ "$HOME/.local/bin/adb" -s emulator-5554 "$@"; }
texts(){ A shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; A shell cat /sdcard/ui.xml | python3 -c "
import sys,re
x=sys.stdin.read()
for m in re.finditer(r'<node [^>]*>',x):
  n=m.group(0); t=re.search(r' text=\"([^\"]*)\"',n).group(1); d=re.search(r'content-desc=\"([^\"]*)\"',n).group(1)
  b=re.search(r'bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]\"',n)
  if (t or d) and b:
    x1,y1,x2,y2=map(int,b.groups()); print((x1+x2)//2,(y1+y2)//2,' ',t or ('desc:'+d))
"; }
tap_text(){ local l; l=$(texts | grep -F -- "$1" | head -1); [ -z "$l" ] && { echo "NOTFOUND $1"; return 1; }; A shell input tap $(echo $l | awk '{print $1, $2}'); echo "tapped $l"; }
shot(){ A exec-out screencap -p > "$1"; echo "saved $1"; }
dark(){ A shell cmd uimode night "$1"; }
