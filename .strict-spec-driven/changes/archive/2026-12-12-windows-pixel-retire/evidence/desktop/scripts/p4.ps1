. C:\zw\tmp\wpr-desk\lib.ps1
function Sends { (Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:13181/mock/sends').Content }
function AnyName([string]$pat) { @(foreach ($e in All) { $n = $e.Current.Name; if ($n -match $pat) { ($e.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '') + ': ' + $n } }) }
function ChatScroller {
  $best = $null; $bw = 0
  foreach ($e in All) {
    $sp = $null
    if ($e.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$sp) -and $sp.Current.VerticallyScrollable) {
      $r = $e.Current.BoundingRectangle
      if ($r.Left -gt 280 -and $r.Width -gt $bw) { $best = $sp; $bw = $r.Width }
    }
  }
  $best
}
function Bottom { $s = ChatScroller; if ($s) { $s.SetScrollPercent([System.Windows.Automation.ScrollPattern]::NoScroll, 100) }; Start-Sleep -Milliseconds 400 }
function Composer { foreach ($e in All) { if ($e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and $e.Current.Name -like '输入消息*' -and -not $e.Current.IsOffscreen) { return $e } } }
Remove-Item (Join-Path $Root 'offline.flag'), (Join-Path $Root 'slow.flag') -ErrorAction SilentlyContinue
Start-App
"ready: " + (WaitName '研究主管  \[id=TitleBarChatName\]' 20000)
Start-Sleep -Seconds 1
Bottom
"== E 经典私聊在线发送（代理把 send 延后 1.5s）"
"sends before: " + (Sends)
New-Item -ItemType File (Join-Path $Root 'slow.flag') -Force | Out-Null
Set-Val (Composer) 'retire-check-online-2'
Start-Sleep -Milliseconds 300
Invoke-El (Find '发送') | Out-Null
Start-Sleep -Milliseconds 350
Bottom
"while sending (incl. offscreen): " + ((AnyName 'retire-check-online-2|发送中|已发送') -join ' | ')
Shot 'desk-06-classic-sending.png'
Start-Sleep -Seconds 3
Bottom
"after confirm: " + ((AnyName 'retire-check-online-2|发送中|已发送|排队') -join ' | ')
Shot 'desk-07-classic-sent.png'
"sends after: " + (Sends)
Remove-Item (Join-Path $Root 'slow.flag')
"== F 离线排队"
New-Item -ItemType File (Join-Path $Root 'offline.flag') -Force | Out-Null
"offline: " + (WaitName '离线' 30000)
Start-Sleep -Seconds 1
Set-Val (Composer) 'retire-check-offline-2'
Start-Sleep -Milliseconds 300
Invoke-El (Find '发送') | Out-Null
Start-Sleep -Milliseconds 600
Bottom
"queued (incl. offscreen): " + ((AnyName 'retire-check-offline-2|排队|离线') -join ' | ')
Shot 'desk-08-classic-offline-queued.png'
"sends while offline: " + (Sends)
Remove-Item (Join-Path $Root 'offline.flag')
"back online: " + (WaitName '在线  \[id=StatusLabel\]' 30000)
Start-Sleep -Seconds 4
Bottom
"after flush: " + ((AnyName 'retire-check-offline-2|发送中|已发送|排队|离线') -join ' | ')
Shot 'desk-09-classic-flushed.png'
"sends after flush: " + (Sends)
Names | Out-File -Encoding utf8 (Join-Path $Ev 'uia-09-after-flush.txt')
Stop-App
