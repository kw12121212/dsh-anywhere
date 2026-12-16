#!/bin/bash
# 只操作 Redmi 427076ea，绝不碰模拟器或其它设备
A(){ "$HOME/.local/bin/adb" -s 427076ea "$@"; }
texts(){ A shell rm -f /sdcard/ui.xml; A shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; A shell cat /sdcard/ui.xml | python3 -c "
import sys,re
x=sys.stdin.read()
for m in re.finditer(r'<node [^>]*>',x):
  n=m.group(0); t=re.search(r' text=\"([^\"]*)\"',n).group(1); d=re.search(r'content-desc=\"([^\"]*)\"',n).group(1)
  b=re.search(r'bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]\"',n)
  if (t or d) and b:
    x1,y1,x2,y2=map(int,b.groups()); print((x1+x2)//2,(y1+y2)//2,' ',t or ('desc:'+d))
"; }
shot(){ A exec-out screencap -p > "$1"; echo "saved $(basename $1)"; }
ts(){ date '+%H:%M:%S.%3N'; }
