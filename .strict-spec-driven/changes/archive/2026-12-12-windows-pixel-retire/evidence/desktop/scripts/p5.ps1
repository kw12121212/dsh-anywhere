. C:\zw\tmp\wpr-desk\lib.ps1
Start-App
"ready: " + (WaitName '研究主管  \[id=TitleBarChatName\]' 20000)
Invoke-El (FindId 'SettingsButton') | Out-Null
Start-Sleep -Milliseconds 1200
$t = FindId 'NoticeBannerToggle'
$sp = $null
if ($t.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$sp)) { $sp.ScrollIntoView(); 'scrolled' }
Start-Sleep -Milliseconds 800
Shot 'desk-05-settings-appearance-section.png'
Names | Out-File -Encoding utf8 (Join-Path $Ev 'uia-05-settings-appearance-visible.txt')
Names | Where-Object { $_ -match 'ThemeModeBox|LanguageModeBox|NoticeBannerToggle|像素|Pixel|办公室' }
Stop-App
