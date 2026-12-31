param(
  [Parameter(Mandatory=$true)][ValidateSet('list','wait','select','cancel','screenshot')][string]$Action,
  [Parameter(Mandatory=$true)][int]$TargetPid,
  [string]$Path = '',
  [string]$OutFile = '',
  [int]$TimeoutMs = 15000
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class NativeDialog {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr hDlg, int nIDDlgItem);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, string lParam);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static IntPtr FindDialog(uint pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid || !IsWindowVisible(h)) return true;
      var cls = new StringBuilder(256); GetClassName(h, cls, 256);
      if (cls.ToString() == "#32770") { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static string WindowTitle(IntPtr h) {
    var sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString();
  }
  public static bool WaitClosed(IntPtr h, int timeoutMs) {
    var sw = System.Diagnostics.Stopwatch.StartNew();
    while (sw.ElapsedMilliseconds < timeoutMs) {
      if (!IsWindow(h)) return true;
      System.Threading.Thread.Sleep(50);
    }
    return !IsWindow(h);
  }
}
"@

function Get-DialogHwnd([int]$timeoutMs) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
    $h = [NativeDialog]::FindDialog([uint32]$TargetPid)
    if ($h -ne [IntPtr]::Zero) { return $h }
    Start-Sleep -Milliseconds 60
  }
  return [IntPtr]::Zero
}

$WM_SETTEXT = 0x000C
$BM_CLICK = 0x00F5
$WM_CLOSE = 0x0010

$hwnd = [IntPtr]::Zero
if ($Action -ne 'list') {
  $hwnd = Get-DialogHwnd $TimeoutMs
  if ($hwnd -eq [IntPtr]::Zero) {
    Write-Output (@{ ok = $false; error = "dialog window (#32770) not found for pid $TargetPid" } | ConvertTo-Json -Compress)
    exit 2
  }
}

switch ($Action) {
  'list' {
    $out = @{ ok = $true; pid = $TargetPid; dialog = $null }
    $h = [NativeDialog]::FindDialog([uint32]$TargetPid)
    if ($h -ne [IntPtr]::Zero) {
      $out.dialog = @{ title = [NativeDialog]::WindowTitle($h); hwnd = $h.ToInt64() }
    }
    Write-Output ($out | ConvertTo-Json -Compress -Depth 4)
  }
  'wait' {
    Write-Output (@{ ok = $true; title = [NativeDialog]::WindowTitle($hwnd); hwnd = $hwnd.ToInt64() } | ConvertTo-Json -Compress)
  }
  'select' {
    if (-not $Path) { Write-Output (@{ ok = $false; error = 'Path is required' } | ConvertTo-Json -Compress); exit 2 }
    $title = [NativeDialog]::WindowTitle($hwnd)
    $edit = [NativeDialog]::GetDlgItem($hwnd, 1152)
    if ($edit -eq [IntPtr]::Zero) {
      Write-Output (@{ ok = $false; error = 'folder edit (1152) not found'; title = $title } | ConvertTo-Json -Compress)
      exit 3
    }
    [void][NativeDialog]::SendMessage($edit, $WM_SETTEXT, [IntPtr]::Zero, $Path)
    Start-Sleep -Milliseconds 150
    $okBtn = [NativeDialog]::GetDlgItem($hwnd, 1)
    if ($okBtn -eq [IntPtr]::Zero) {
      Write-Output (@{ ok = $false; error = 'ok button (1) not found'; title = $title } | ConvertTo-Json -Compress)
      exit 3
    }
    [void][NativeDialog]::PostMessage($okBtn, $BM_CLICK, [IntPtr]::Zero, [IntPtr]::Zero)
    $closed = [NativeDialog]::WaitClosed($hwnd, 8000)
    Write-Output (@{ ok = $closed; title = $title; closed = $closed } | ConvertTo-Json -Compress)
    if (-not $closed) { exit 4 }
  }
  'cancel' {
    $title = [NativeDialog]::WindowTitle($hwnd)
    [void][NativeDialog]::PostMessage($hwnd, $WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
    $closed = [NativeDialog]::WaitClosed($hwnd, 8000)
    Write-Output (@{ ok = $closed; title = $title; closed = $closed } | ConvertTo-Json -Compress)
    if (-not $closed) { exit 4 }
  }
  'screenshot' {
    if (-not $OutFile) { Write-Output (@{ ok = $false; error = 'OutFile is required' } | ConvertTo-Json -Compress); exit 2 }
    $rect = New-Object NativeDialog+RECT
    [void][NativeDialog]::GetWindowRect($hwnd, [ref]$rect)
    $w = $rect.Right - $rect.Left; $hgt = $rect.Bottom - $rect.Top
    if ($w -le 0 -or $hgt -le 0) { Write-Output (@{ ok = $false; error = 'bad window rect' } | ConvertTo-Json -Compress); exit 5 }
    $bmp = New-Object System.Drawing.Bitmap $w, $hgt
    $gfx = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $gfx.GetHdc()
    $ok = [NativeDialog]::PrintWindow($hwnd, $hdc, 2)
    $gfx.ReleaseHdc($hdc)
    $gfx.Dispose()
    $dir = Split-Path -Parent $OutFile
    if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $bmp.Save($OutFile, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Write-Output (@{ ok = $true; title = [NativeDialog]::WindowTitle($hwnd); file = $OutFile; width = $w; height = $hgt; printWindow = $ok } | ConvertTo-Json -Compress)
  }
}
