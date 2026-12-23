# 家里 Windows 主机的两道防火墙规则。由 dsh-access render 生成。
# 用法（管理员 PowerShell）：
#   .\firewall.ps1 add            只打印
#   .\firewall.ps1 add -Run       添加
#   .\firewall.ps1 remove -Run    只删除本脚本添加的规则
param(
  [Parameter(Mandatory = $true)][ValidateSet('add', 'remove')][string]$Action,
  [switch]$Run
)
$ErrorActionPreference = 'Stop'
$Ports = @(13080, 18791, 13082) # 网关、发现服务、登记口（只在登记期间有程序监听）
$Lan = '{{.LANCIDR}}'
$Wsl = '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}'

if ($Run -and -not $env:DSH_ACCESS_SKIP_ADMIN_CHECK) {
  $me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '请用管理员身份运行' }
}
foreach ($p in $Ports) {
  $name = "dsh-access-$p"
  $onHost = Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue
  $onWsl = Get-NetFirewallHyperVRule -Name $name -ErrorAction SilentlyContinue
  if ($Action -eq 'add') {
    Write-Output "放行 $Lan 到 TCP $p（Windows 防火墙与 Hyper-V 防火墙，规则名 $name）"
    if ($Run -and -not $onHost) {
      New-NetFirewallRule -Name $name -DisplayName $name -Direction Inbound -Protocol TCP -LocalPort $p -RemoteAddress $Lan -Profile Any -Action Allow | Out-Null
    }
    if ($Run -and -not $onWsl) {
      New-NetFirewallHyperVRule -Name $name -DisplayName $name -Direction Inbound -VMCreatorId $Wsl -Protocol TCP -LocalPorts $p -RemoteAddresses $Lan -Action Allow | Out-Null
    }
  }
  else {
    Write-Output "删除规则 $name（两道防火墙）"
    if ($Run -and $onHost) { Remove-NetFirewallRule -Name $name }
    if ($Run -and $onWsl) { Remove-NetFirewallHyperVRule -Name $name }
  }
}
if (-not $Run) { Write-Output '以上只是打印；加 -Run 才执行。' }
Write-Output '是否真的放行，要在局域网里另一台设备上确认；本机访问自己的局域网地址不算数。'
