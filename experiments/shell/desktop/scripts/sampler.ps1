# Continuous process-tree sampler: appends {"t": epochMs, "procs": [...]} JSONL
# lines until the stop file exists. Fields match procsample.ps1.
param(
  [string]$OutFile,
  [string]$StopFile,
  [int]$IntervalMs = 600
)
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($OutFile, "", $utf8)
$sw = [System.Diagnostics.Stopwatch]::StartNew()
while (-not (Test-Path $StopFile)) {
  $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $gp = @{}
  Get-Process | ForEach-Object { $gp[$_.Id] = $_ }
  $perf = @{}
  Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -ErrorAction SilentlyContinue |
    ForEach-Object { $perf[[int]$_.IDProcess] = [int64]$_.WorkingSetPrivate }
  $procs = foreach ($p in (Get-CimInstance Win32_Process)) {
    $id = [int]$p.ProcessId
    $g = $gp[$id]
    $cmd = $null
    if ($p.CommandLine -and $p.Name -match 'node|claude|codex|loom|msedgewebview|conhost') {
      $cmd = $p.CommandLine
      if ($cmd.Length -gt 300) { $cmd = $cmd.Substring(0, 300) }
    }
    [pscustomobject]@{
      pid = $id
      ppid = [int]$p.ParentProcessId
      name = $p.Name
      cmd = $cmd
      wsPrivate = if ($perf.ContainsKey($id)) { $perf[$id] } else { 0 }
      privateCommit = if ($g) { [int64]$g.PrivateMemorySize64 } else { 0 }
      cpuMs = if ($g) { [int64]$g.TotalProcessorTime.TotalMilliseconds } else { 0 }
    }
  }
  $line = (@{ t = $t; procs = @($procs) } | ConvertTo-Json -Compress -Depth 4)
  [System.IO.File]::AppendAllText($OutFile, $line + "`n", $utf8)
  $sleep = $IntervalMs - [int]$sw.ElapsedMilliseconds
  if ($sleep -gt 0) { Start-Sleep -Milliseconds $sleep }
  $sw.Restart()
}
