#!/usr/bin/env bash
# Electron e2e 的统一入口：同一用户下所有 worktree 用一把 flock 串行，避免窗口、剪贴板与 fake 远端互相干扰。
# 排队时先打印提示，免得看起来像卡死；等满 2400 秒以 75 退出并说明没有启动测试。
# 测试自身的退出码与参数原样转发（fix-e2e-lock-wait-message）。
set -euo pipefail

lock="${XDG_RUNTIME_DIR:-/tmp}/dsh-anywhere-electron-e2e.lock"

if ! flock -n -E 75 "$lock" true; then
  echo "[test:e2e] 另一个 Electron e2e 正在运行，等待锁（最多 2400 秒）：$lock" >&2
fi

status=0
flock -w 2400 -E 75 "$lock" playwright test "$@" || status=$?
if [ "$status" -eq 75 ]; then
  echo "[test:e2e] 等待 Electron e2e 锁超时（2400 秒），未启动测试：$lock" >&2
fi
exit "$status"
