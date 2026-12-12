$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
if (-not ('WprNative' -as [type])) {
Add-Type -ReferencedAssemblies System.Drawing @'
using System; using System.Runtime.InteropServices; using System.Drawing;
public static class WprNative {
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint f);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static void Shot(IntPtr h, string path) {
    RECT r; GetWindowRect(h, out r);
    using (var bmp = new Bitmap(r.R - r.L, r.B - r.T)) {
      using (var g = Graphics.FromImage(bmp)) { var dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc); }
      bmp.Save(path, System.Drawing.Imaging.ImageFormat.Png);
    }
  }
}
'@
}
$Root = 'C:\zw\tmp\wpr-desk'
$Data = Join-Path $Root 'data'
$Ev = Join-Path $Root 'ev'
$Exe = 'C:\zw\tmp\wpr-retire\windows\App\bin\x64\Debug\net10.0-windows10.0.19041.0\DshAnywhere.exe'
$A = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]

function Start-App {
  if (-not $Data.StartsWith('C:\zw\tmp\wpr-desk\')) { throw 'data dir guard' }
  $env:DSH_ANYWHERE_NATIVE_DATA_DIR = $Data
  $p = Start-Process -FilePath $Exe -PassThru
  $script:AppPid = $p.Id
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 500
    $p.Refresh()
    if ($p.MainWindowHandle -ne 0) { break }
  }
  $script:Hwnd = $p.MainWindowHandle
  [WprNative]::MoveWindow($script:Hwnd, 40, 40, 1100, 720, $true) | Out-Null
  Start-Sleep -Milliseconds 800
  "app pid=$($p.Id) hwnd=$($script:Hwnd)"
}
function Win { $A::FromHandle($script:Hwnd) }
function All { (Win).FindAll($TS::Descendants, [System.Windows.Automation.Condition]::TrueCondition) }
function Names {
  $out = @()
  foreach ($e in All) {
    $c = $e.Current
    if ($c.IsOffscreen) { continue }
    $n = $c.Name; $h = $c.HelpText
    if ([string]::IsNullOrWhiteSpace($n) -and [string]::IsNullOrWhiteSpace($h)) { continue }
    $t = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
    $line = "${t}: $n"
    if ($c.AutomationId) { $line += "  [id=$($c.AutomationId)]" }
    if ($h) { $line += "  (help=$h)" }
    $out += $line
  }
  $out
}
function Find([string]$name) {
  foreach ($e in All) { if ($e.Current.Name -eq $name -and -not $e.Current.IsOffscreen) { return $e } }
  $null
}
function FindId([string]$id) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($A::AutomationIdProperty, $id)
  (Win).FindFirst($TS::Descendants, $cond)
}
function WaitName([string]$pattern, [int]$ms = 15000) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt $ms) {
    $hit = Names | Where-Object { $_ -match $pattern } | Select-Object -First 1
    if ($hit) { return $hit }
    Start-Sleep -Milliseconds 150
  }
  $null
}
function Invoke-El($e) {
  $p = $null
  if ($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); return 'invoke' }
  if ($e.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { $p.Select(); return 'select' }
  if ($e.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $p.Toggle(); return 'toggle' }
  throw "no pattern for $($e.Current.Name)"
}
function Set-Val($e, [string]$v) {
  $p = $null
  if (-not $e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) { throw 'no value pattern' }
  $p.SetValue($v)
}
function Shot([string]$name) {
  $path = Join-Path $Ev $name
  [WprNative]::Shot($script:Hwnd, $path)
  "saved $name"
}
function Stop-App {
  $p = Get-Process -Id $script:AppPid -ErrorAction SilentlyContinue
  if ($p) { $p.CloseMainWindow() | Out-Null; if (-not $p.WaitForExit(8000)) { $p.Kill() }; "app closed exit=$($p.ExitCode)" }
}
