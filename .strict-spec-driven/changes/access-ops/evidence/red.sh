#!/usr/bin/env bash
# 红基线：在只有空实现的提交上逐个运行测试，全部失败才退出 0。
set -euo pipefail
RED=65af95b7644f4d555245d8777f5082048fdd64b5
d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
git archive "$RED" tools/dsh-access .gitignore .strict-spec-driven/config.yaml tools/dsh-relay tools/dsh-authgw tools/diagserve | tar -x -C "$d"
cd "$d/tools/dsh-access"
go test -c -o t.bin .
bad=0; n=0
for t in $(./t.bin -test.list '^Test' | grep '^Test'); do
  n=$((n + 1))
  if ./t.bin -test.run "^$t\$" >/dev/null 2>&1; then echo "没有变红：$t"; bad=1; fi
done
echo "红基线：$n 个测试，全部失败=$([ $bad = 0 ] && echo 是 || echo 否)"
[ "$bad" = 0 ] && [ "$n" -ge 30 ]
