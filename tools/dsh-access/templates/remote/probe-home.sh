#!/usr/bin/env bash
# 在公网主机上运行：确认连不到家里主机的 Tailscale 地址。只读。
# 只有每个端口都超时才输出 BLOCKED；被拒绝也说明数据包到了家里。
set -u
if ! tailscale status --peers=false >/dev/null 2>&1; then
  echo "UNKNOWN 公网主机上的 Tailscale 没有运行"
  exit 0
fi
for port in {{.Ports}}; do
  timeout 4 bash -c "exec 3<>/dev/tcp/{{.HomeTailnetIP}}/$port" 2>/dev/null
  if [ $? -ne 124 ]; then
    echo "REACHABLE $port"
    exit 0
  fi
done
echo BLOCKED
