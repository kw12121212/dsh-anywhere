#!/bin/bash
# 把 Playwright 给的 Linux 路径换成 Windows 路径，启动隔离目录里的 Windows 版 Electron
W=/mnt/c/Users/wx766/AppData/Local/Temp/dsh-c7-win-test
WW='C:\Users\wx766\AppData\Local\Temp\dsh-c7-win-test'
a=()
for x in "$@"; do
  case $x in
    --no-sandbox) ;;
    .) a+=("$WW\\app") ;;
    */playwright-core/*) a+=("$WW\\pw\\node_modules\\playwright-core${x#*/playwright-core}") ;;
    --*=/mnt/*) a+=("${x%%=*}=$(wslpath -w "${x#*=}")") ;;
    *) a+=("$x") ;;
  esac
done
cd "$W" && exec ./electron/electron.exe "${a[@]}"
