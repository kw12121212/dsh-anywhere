. C:\zw\tmp\wpr-desk\lib.ps1
# 一次性数据目录 + 旧 prefs.json（含已退役键 pixelOfficeEnabled: true）
if (Test-Path $Data) { Remove-Item -Recurse -Force $Data }
New-Item -ItemType Directory $Data | Out-Null
$old = "{`n  `"noticeBannerEnabled`": true,`n  `"themeMode`": `"light`",`n  `"languageMode`": `"zh`",`n  `"pixelOfficeEnabled`": true`n}`n"
[IO.File]::WriteAllText((Join-Path $Data 'prefs.json'), $old)
"prefs before: " + ((Get-Content (Join-Path $Data 'prefs.json') -Raw) -replace "`n", ' ')
# config.json 预先指向本机代理（避免首启从 Electron 只读迁移真实地址）
[IO.File]::WriteAllText((Join-Path $Data 'config.json'), "{`n  `"harnessURL`": `"http://127.0.0.1:13094/`"`n}`n")
Start-App
$h = WaitName 'ReauthUrlBox' 20000
"reauth form (no session yet): $h"
Set-Val (FindId 'ReauthUrlBox') 'http://127.0.0.1:13094/?token=emu-token-1'
Start-Sleep -Milliseconds 400
Invoke-El (FindId 'ReauthSubmitButton')
$hit = WaitName '研究主管' 20000
"connected: $hit"
Start-Sleep -Seconds 2
Shot 'desk-01-first-connect-classic.png'
Names | Out-File -Encoding utf8 (Join-Path $Ev 'uia-01-first-connect.txt')
Stop-App
"config.json: " + ((Get-Content (Join-Path $Data 'config.json') -Raw) -replace "`n", ' ')
"files: " + ((Get-ChildItem $Data | ForEach-Object Name) -join ', ')
