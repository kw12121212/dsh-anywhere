#!/usr/bin/env bash
# 变异演练：逐项 python 精确替换 → 跑对应测试 → git checkout -- 复原
cd /home/wx766/Code/.worktrees/dsh-anywhere-reconnect-foreground-deadend
SHELLF=android/app/src/main/kotlin/work/keepwriting/dshanywhere/NativeShell.kt
CORE=android/core/src/main/kotlin/work/keepwriting/core/NetworkReconnectCoordinator.kt
unset ANDROID_SDK_ROOT; export JAVA_HOME=$HOME/.sdkman/candidates/java/21.0.12+1.1-tem
mut() { # file old new
  python3 - "$1" "$2" "$3" <<'EOF'
import sys
p,o,n=sys.argv[1:4]; s=open(p,encoding='utf-8').read()
assert s.count(o)==1, f"anchor count {s.count(o)}"
open(p,'w',encoding='utf-8').write(s.replace(o,n))
EOF
}
vt() { npx vitest run scripts/android-reconnect-foreground.test.mts > /tmp/rfg-mut/$1.log 2>&1; local rc=$?
  echo "  vitest exit=$rc"; grep -E "^\s+(×|✓) |Test Files|Tests " /tmp/rfg-mut/$1.log | sed 's/^/  /'
  grep -m3 -E "AssertionError|expected" /tmp/rfg-mut/$1.log | sed 's/^/  /'; }
ct() { android/gradlew -p android/core test --tests 'work.keepwriting.core.ReconnectForegroundTest' > /tmp/rfg-mut/$1.log 2>&1; local rc=$?
  echo "  core test exit=$rc"; grep -E "ReconnectForegroundTest > .* FAILED|BUILD (SUCCESSFUL|FAILED)|tests completed" /tmp/rfg-mut/$1.log | sed 's/^/  /'; }
show() { echo "  diff:"; git diff -U0 -- "$1" | grep -E '^[+-] ' | sed 's/^/    /'; }
restore() { git checkout -- "$1"; echo "  restored porcelain=$(git status --porcelain | wc -l)"; }

echo "== m1 setForeground(true) 移入 worker 的代际守卫之后"
mut $SHELLF $'        reconnectCoordinator.setForeground(true)\n        val generation' $'        val generation'
mut $SHELLF $'offlineRetryGeneration.get() != generation) return@execute\n                val result = reconnectCoordinator.onRetryTick()' $'offlineRetryGeneration.get() != generation) return@execute\n                reconnectCoordinator.setForeground(true)\n                val result = reconnectCoordinator.onRetryTick()'
show $SHELLF; vt m1; restore $SHELLF

echo "== m2a worker onRetryTick() 改回 coordinator.onForeground()"
mut $SHELLF $'                val result = reconnectCoordinator.onRetryTick()\n                handleReconnectStep(generation, result)\n            }\n        }\n    }\n\n    fun onBackground' $'                val result = reconnectCoordinator.onForeground()\n                handleReconnectStep(generation, result)\n            }\n        }\n    }\n\n    fun onBackground'
show $SHELLF; vt m2a; restore $SHELLF

echo "== m2b worker 末尾加回事后 setForeground(false) 回正"
mut $SHELLF $'                handleReconnectStep(generation, result)\n            }\n        }\n    }\n\n    fun onBackground' $'                handleReconnectStep(generation, result)\n                if (!inForeground) reconnectCoordinator.setForeground(false)\n            }\n        }\n    }\n\n    fun onBackground'
show $SHELLF; vt m2b; restore $SHELLF

echo "== m3 onBackground 的 setForeground(false) 移入 executor 块"
mut $SHELLF $'        reconnectCoordinator.setForeground(false) // 同步清除，避免迟到的异步任务盖掉之后回前台的恢复\n' ''
mut $SHELLF $'            machine.onBackground()\n        }' $'            machine.onBackground()\n            reconnectCoordinator.setForeground(false)\n        }'
show $SHELLF; vt m3; restore $SHELLF

echo "== m4 setForeground 方法体置空（不写 inForeground）"
mut $CORE $'        synchronized(stateLock) {\n            inForeground = foreground\n            if (foreground) attempt = 0\n        }\n' ''
show $CORE; ct m4; restore $CORE

echo "== m5 setForeground 去掉 attempt=0"
mut $CORE $'            if (foreground) attempt = 0\n' ''
show $CORE; ct m5; restore $CORE

echo "== m6 onRetryTick 绕过 DeferredInBackground"
mut $CORE $'        if (!foreground) return StepResult.DeferredInBackground\n        maybeRefreshFacts(net)\n        probeAndHandle()\n    }\n\n    /** 手动重试' $'        maybeRefreshFacts(net)\n        probeAndHandle()\n    }\n\n    /** 手动重试'
show $CORE; ct m6; restore $CORE

echo "== 复原后原样跑"
vt final; ct final
echo "HEAD=$(git rev-parse --short HEAD) porcelain=$(git status --porcelain | wc -l)"
