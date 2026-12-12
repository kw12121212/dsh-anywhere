. C:\zw\tmp\wpr-desk\lib.ps1
function AllNames {  # 含屏外元素（设置页可滚动）
  foreach ($e in All) { $c = $e.Current; if ($c.Name -or $c.HelpText) { ($c.ControlType.ProgrammaticName -replace '^ControlType\.', '') + ": " + $c.Name + $(if ($c.AutomationId) { "  [id=$($c.AutomationId)]" }) + $(if ($c.HelpText) { "  (help=$($c.HelpText))" }) } }
}
function Sends { (Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:13181/mock/sends').Content }
Remove-Item (Join-Path $Root 'offline.flag'), (Join-Path $Root 'slow.flag') -ErrorAction SilentlyContinue
"== B 重启：prefs.json 仍是旧格式（含 pixelOfficeEnabled: true）"
"prefs: " + ((Get-Content (Join-Path $Data 'prefs.json') -Raw) -replace "`n", ' ')
Start-App
$hit = WaitName '研究主管  \[id=TitleBarChatName\]' 20000
"classic chat ready: $hit"
"reauth shown: " + [bool](Names | Where-Object { $_ -match 'ReauthUrlBox' })
Start-Sleep -Seconds 1
Shot 'desk-02-restart-old-prefs-classic.png'
Names | Out-File -Encoding utf8 (Join-Path $Ev 'uia-02-restart-classic.txt')
"pixel names on main window: " + @(AllNames | Where-Object { $_ -match '像素|Pixel|办公室|Office' }).Count

"== C 详情面板按钮"
$ib = FindId 'ToggleInspectorButton'
"inspector button: name=$($ib.Current.Name) help=$($ib.Current.HelpText)"
Names | Where-Object { $_ -match 'ToggleInspectorButton' }
Invoke-El $ib | Out-Null
Start-Sleep -Milliseconds 1200
Shot 'desk-03-inspector-open.png'
Names | Out-File -Encoding utf8 (Join-Path $Ev 'uia-03-inspector-open.txt')
Invoke-El (FindId 'ToggleInspectorButton') | Out-Null
Start-Sleep -Milliseconds 600

"== D 设置页"
Invoke-El (FindId 'SettingsButton') | Out-Null
$s = WaitName 'NoticeBannerToggle' 10000
"settings open: $s"
Start-Sleep -Milliseconds 800
Shot 'desk-04-settings.png'
AllNames | Out-File -Encoding utf8 (Join-Path $Ev 'uia-04-settings-all.txt')
"settings element count (incl. offscreen): " + @(AllNames).Count
$px = @(AllNames | Where-Object { $_ -match '像素|Pixel|办公室|Office' })
"settings pixel/office names: $($px.Count)"; $px
@(AllNames | Where-Object { $_ -match '^(CheckBox|Button|ComboBox|RadioButton|Edit|Hyperlink).*' -or $_ -match 'Toggle' }) | ForEach-Object { "  ctl> $_" }
# 改一个设置（关再开横幅），确认存盘后的 prefs.json 不再带旧键
$t = FindId 'NoticeBannerToggle'
Invoke-El $t | Out-Null; Start-Sleep -Milliseconds 800
"prefs after toggle off: " + ((Get-Content (Join-Path $Data 'prefs.json') -Raw) -replace "`n", ' ')
Invoke-El (FindId 'NoticeBannerToggle') | Out-Null; Start-Sleep -Milliseconds 800
"prefs after toggle on: " + ((Get-Content (Join-Path $Data 'prefs.json') -Raw) -replace "`n", ' ')
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 600
$back = Find '研究主管'
if ($back) { Invoke-El $back | Out-Null }
Start-Sleep -Milliseconds 800
"after leaving settings: " + (Names | Where-Object { $_ -match 'TitleBarChatName|NoticeBannerToggle' })
