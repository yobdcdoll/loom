# Single process-table sample (qa口径): per-PID WorkingSetPrivate (perf counter)
# + PrivateMemorySize64 (private commit) + CPU time. Prints one JSON array.
$gp = @{}
Get-Process | ForEach-Object { $gp[$_.Id] = $_ }
$perf = @{}
Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -ErrorAction SilentlyContinue |
  ForEach-Object { $perf[[int]$_.IDProcess] = [int64]$_.WorkingSetPrivate }
$out = foreach ($p in (Get-CimInstance Win32_Process)) {
  $id = [int]$p.ProcessId
  $g = $gp[$id]
  $cmd = $null
  if ($p.CommandLine -and $p.Name -match 'node|claude|codex|loom|msedgewebview|conhost') {
    $cmd = $p.CommandLine
    if ($cmd.Length -gt 400) { $cmd = $cmd.Substring(0, 400) }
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
ConvertTo-Json -InputObject @($out) -Compress -Depth 3
