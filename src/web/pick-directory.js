/**
 * System folder picker for the local Web shell (Windows).
 *
 * POST /api/fs/pick-directory opens a native folder-selection dialog on the
 * machine that runs the local server and returns the chosen directory path.
 *
 * Design:
 * - The built-in Windows picker is a fixed PowerShell 5.1 script (modern Vista
 *   IFileOpenDialog via Add-Type C# / COM, with a FolderBrowserDialog fallback).
 *   The script is passed to powershell.exe as base64 UTF-16LE (-EncodedCommand),
 *   never through a shell; user input (initialDir) only travels via the
 *   LOOM_PICK_INITIAL_DIR environment variable after the server verified it is
 *   an existing directory. Nothing the browser sends is concatenated into code
 *   or command lines.
 * - One dialog per process at a time (in-flight lock -> 409 PICKER_BUSY).
 * - The call is bounded by a timeout (default 300s, LOOM_PICK_DIR_TIMEOUT_MS);
 *   on timeout the whole process tree is killed and the request fails with
 *   504 PICKER_TIMEOUT. Windows uses `taskkill /PID <pid> /T /F`; on POSIX the
 *   picker is spawned detached as its own process-group leader and the group
 *   (`-pid`) is signalled with SIGKILL so grandchildren die too.
 * - Tests inject a fake picker with LOOM_PICK_DIR_SCRIPT (a Node script run by
 *   the current Node binary) or LOOM_PICK_DIR_CMD (an executable), so no real
 *   window is shown and no real powershell process is spawned.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const DEFAULT_PICK_TIMEOUT_MS = 300_000;
export const PICKER_BUSY_MESSAGE = 'A folder picker window is already open; finish or cancel it first';
export const PICKER_FAILED_MESSAGE = 'Could not open the system folder picker; enter the path manually instead';
export const PICKER_TIMEOUT_MESSAGE = 'The system folder picker timed out; try again or enter the path manually';
export const PICKER_UNSUPPORTED_MESSAGE = 'The system folder picker is not supported on this platform; enter the path manually';

const MAX_STDOUT_BYTES = 64 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;
const MAX_INITIAL_DIR_LENGTH = 4096;

export class PickDirectoryError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'PickDirectoryError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Fixed Windows PowerShell 5.1 script. No interpolation: everything dynamic
 * arrives through environment variables.
 */
const WINDOWS_PICKER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch { }

$initial = $env:LOOM_PICK_INITIAL_DIR
if ([string]::IsNullOrWhiteSpace($initial)) { $initial = $null }

$out = $null
try {
  if (-not ('LoomFolderPicker' -as [type])) {
    $source = @'
using System;
using System.Runtime.InteropServices;

public static class LoomFolderPicker
{
    private const uint FOS_PICKFOLDERS = 0x00000020;
    private const uint FOS_FORCEFILESYSTEM = 0x00000040;
    private const uint FOS_PATHMUSTEXIST = 0x00000800;
    private const uint FOS_NOCHANGEDIR = 0x00000008;
    private const uint SIGDN_FILESYSPATH = 0x80058000;
    private const int ERROR_CANCELLED_HR = unchecked((int)0x800704C7);

    [ComImport]
    [Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    private class FileOpenDialogRCW
    {
    }

    [ComImport]
    [Guid("42f85136-db7e-439c-85f1-e4075d135fc8")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileOpenDialog
    {
        [PreserveSig]
        int Show(IntPtr parent);
        void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
        void SetFileTypeIndex(uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise(IntPtr pfde, out uint pdwCookie);
        void Unadvise(uint dwCookie);
        void SetOptions(uint fos);
        void GetOptions(out uint pfos);
        void SetDefaultFolder(IShellItem psi);
        void SetFolder(IShellItem psi);
        void GetFolder(out IShellItem ppsi);
        void GetCurrentSelection(out IShellItem ppsi);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult(out IShellItem ppsi);
        void AddPlace(IShellItem psi, int fdap);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
        void Close(int hr);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr pFilter);
    }

    [ComImport]
    [Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
        void GetParent(out IShellItem ppsi);
        void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
        void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
        void Compare(IShellItem psi, uint hint, out int piOrder);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(
        string pszPath,
        IntPtr pbc,
        ref Guid riid,
        [MarshalAs(UnmanagedType.Interface)] out IShellItem ppv);

    public static string Pick(string initialDir)
    {
        IFileOpenDialog dialog = (IFileOpenDialog)new FileOpenDialogRCW();
        try
        {
            uint options;
            dialog.GetOptions(out options);
            options |= FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR;
            dialog.SetOptions(options);
            dialog.SetTitle("Select project folder");
            dialog.SetOkButtonLabel("Select folder");
            if (!string.IsNullOrEmpty(initialDir))
            {
                try
                {
                    Guid riid = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe");
                    IShellItem folder;
                    SHCreateItemFromParsingName(initialDir, IntPtr.Zero, ref riid, out folder);
                    if (folder != null)
                    {
                        dialog.SetFolder(folder);
                    }
                }
                catch
                {
                    // A stale hint must never block the dialog.
                }
            }
            int hr = dialog.Show(IntPtr.Zero);
            if (hr == ERROR_CANCELLED_HR)
            {
                return null;
            }
            if (hr != 0)
            {
                Marshal.ThrowExceptionForHR(hr);
            }
            IShellItem item;
            dialog.GetResult(out item);
            string path;
            item.GetDisplayName(SIGDN_FILESYSPATH, out path);
            return path;
        }
        finally
        {
            try { Marshal.ReleaseComObject(dialog); } catch { }
        }
    }
}
'@
    Add-Type -TypeDefinition $source -Language CSharp -ErrorAction Stop
  }
  $selected = [LoomFolderPicker]::Pick($initial)
  if ($null -eq $selected -or $selected -eq '') {
    $out = @{ cancelled = $true; path = $null }
  } else {
    $out = @{ cancelled = $false; path = [string]$selected }
  }
} catch {
  [Console]::Error.WriteLine('modern picker failed: ' + $_.Exception.Message)
  try {
    Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
    $dlg.Description = 'Select project folder'
    $dlg.ShowNewFolderButton = $true
    if ($initial -and (Test-Path -LiteralPath $initial -PathType Container)) {
      $dlg.SelectedPath = $initial
    }
    $result = $dlg.ShowDialog()
    if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $dlg.SelectedPath) {
      $out = @{ cancelled = $false; path = [string]$dlg.SelectedPath }
    } else {
      $out = @{ cancelled = $true; path = $null }
    }
  } catch {
    [Console]::Error.WriteLine('fallback picker failed: ' + $_.Exception.Message)
    exit 1
  }
}

[Console]::Out.WriteLine((ConvertTo-Json -InputObject $out -Compress))
exit 0
`;

export function getWindowsPickerScript() {
  return WINDOWS_PICKER_SCRIPT.replace(/^\r?\n/, '');
}

export function encodePowerShellCommand(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export function buildPickerArgs(script = getWindowsPickerScript()) {
  return [
    '-NoProfile',
    '-NonInteractive',
    '-STA',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    encodePowerShellCommand(script),
  ];
}

/** Only accept a real, existing directory as the initial hint; otherwise ignore it. */
export function sanitizeInitialDir(value) {
  if (typeof value !== 'string') return null;
  if (value === '' || value.length > MAX_INITIAL_DIR_LENGTH || value.includes('\0')) return null;
  try {
    const resolved = path.resolve(value);
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) return null;
    return resolved;
  } catch {
    return null;
  }
}

function parseTimeout(value) {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return Math.min(Math.floor(n), 24 * 60 * 60 * 1000);
  return DEFAULT_PICK_TIMEOUT_MS;
}

function clampChunks(push, limit) {
  let total = 0;
  return (chunk) => {
    if (total >= limit) return;
    const text = chunk.toString('utf8');
    const room = limit - total;
    const piece = text.slice(0, room);
    total += piece.length;
    push(piece);
  };
}

/** Parse the single JSON line the picker writes to stdout (errors -> null). */
export function parsePickerOutput(stdout) {
  const lines = String(stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (lines.length === 0) return null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      /* keep looking at earlier lines */
    }
  }
  return null;
}

function resolveInjectedCommand(env) {
  if (env && typeof env.LOOM_PICK_DIR_SCRIPT === 'string' && env.LOOM_PICK_DIR_SCRIPT.trim() !== '') {
    return { command: process.execPath, args: [env.LOOM_PICK_DIR_SCRIPT.trim()], injected: true };
  }
  if (env && typeof env.LOOM_PICK_DIR_CMD === 'string' && env.LOOM_PICK_DIR_CMD.trim() !== '') {
    return { command: env.LOOM_PICK_DIR_CMD.trim(), args: [], injected: true };
  }
  return null;
}

export function killProcessTree(child, { platform = process.platform, spawnImpl, useProcessGroup = platform !== 'win32' } = {}) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) {
      resolve();
      return;
    }
    if (platform === 'win32') {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      try {
        const killer = spawnImpl('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          shell: false,
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.once('error', () => {
          try {
            child.kill();
          } catch {
            /* ignore */
          }
          finish();
        });
        killer.once('close', finish);
        killer.once('exit', finish);
      } catch {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        finish();
      }
      return;
    }
    // POSIX: the picker is spawned detached as its own process-group leader, so
    // -pid signals the whole tree (picker + grandchildren). Fall back to the
    // direct child when the group is already gone or was not detached.
    if (useProcessGroup) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* group already gone */
      }
    }
    try {
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    resolve();
  });
}

// One picker window per process: the in-flight entry is shared by every server
// instance in this process.
let activePick = null;

export function isPickerActive() {
  return activePick !== null;
}

/**
 * @param {object} [options]
 * @param {NodeJS.ProcessEnv} [options.env] env source (read at call time)
 * @param {number} [options.timeoutMs] overrides LOOM_PICK_DIR_TIMEOUT_MS
 * @param {NodeJS.Platform} [options.platform]
 * @param {Function} [options.spawnImpl]
 */
export function createDirectoryPicker({
  env = process.env,
  timeoutMs = null,
  platform = process.platform,
  spawnImpl = spawn,
} = {}) {
  function resolveTimeout() {
    if (timeoutMs !== null && timeoutMs !== undefined) return parseTimeout(timeoutMs);
    return parseTimeout(env?.LOOM_PICK_DIR_TIMEOUT_MS);
  }

  function resolveCommand() {
    const injected = resolveInjectedCommand(env);
    if (injected) return injected;
    if (platform !== 'win32') {
      throw new PickDirectoryError(501, 'PICKER_UNSUPPORTED', PICKER_UNSUPPORTED_MESSAGE);
    }
    return { command: 'powershell.exe', args: buildPickerArgs(), injected: false };
  }

  function pick({ initialDir } = {}) {
    if (activePick) {
      return Promise.reject(new PickDirectoryError(409, 'PICKER_BUSY', PICKER_BUSY_MESSAGE));
    }
    let spec;
    try {
      spec = resolveCommand();
    } catch (err) {
      return Promise.reject(err);
    }

    const entry = { child: null, cancel: null, done: false };
    activePick = entry;

    const promise = new Promise((resolve, reject) => {
      const safeInitialDir = sanitizeInitialDir(initialDir);
      const childEnv = { ...env };
      if (safeInitialDir) childEnv.LOOM_PICK_INITIAL_DIR = safeInitialDir;
      else delete childEnv.LOOM_PICK_INITIAL_DIR;

      let child;
      const useProcessGroup = platform !== 'win32';
      try {
        child = spawnImpl(spec.command, spec.args, {
          shell: false,
          windowsHide: true,
          detached: useProcessGroup,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: childEnv,
        });
      } catch (err) {
        reject(new PickDirectoryError(500, 'PICKER_FAILED', PICKER_FAILED_MESSAGE));
        return;
      }
      entry.child = child;

      const stdoutParts = [];
      const stderrParts = [];
      const pushOut = clampChunks((s) => stdoutParts.push(s), MAX_STDOUT_BYTES);
      const pushErr = clampChunks((s) => stderrParts.push(s), MAX_STDERR_BYTES);
      let timedOut = false;
      let cancelled = false;
      let closed = false;
      let timer = null;
      let finished = false;

      const finish = (fn) => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        fn();
      };

      entry.cancel = () => {
        if (closed || finished) return;
        cancelled = true;
        killProcessTree(child, { platform, spawnImpl, useProcessGroup }).catch(() => {});
      };

      child.stdout?.on('data', pushOut);
      child.stderr?.on('data', pushErr);
      child.once('error', () => {
        closed = true;
        finish(() => reject(new PickDirectoryError(500, 'PICKER_FAILED', PICKER_FAILED_MESSAGE)));
      });
      child.once('close', (code, signal) => {
        closed = true;
        if (timedOut) {
          finish(() => reject(new PickDirectoryError(504, 'PICKER_TIMEOUT', PICKER_TIMEOUT_MESSAGE)));
          return;
        }
        if (cancelled) {
          finish(() => reject(new PickDirectoryError(500, 'PICKER_FAILED', PICKER_FAILED_MESSAGE)));
          return;
        }
        const stdout = stdoutParts.join('');
        const parsed = parsePickerOutput(stdout);
        if (code !== 0 || !parsed) {
          finish(() => reject(new PickDirectoryError(500, 'PICKER_FAILED', PICKER_FAILED_MESSAGE)));
          return;
        }
        if (parsed.cancelled === true) {
          finish(() => resolve({ path: null }));
          return;
        }
        if (parsed.cancelled === false && typeof parsed.path === 'string' && parsed.path.trim() !== '' && !parsed.path.includes('\0')) {
          finish(() => resolve({ path: parsed.path }));
          return;
        }
        finish(() => reject(new PickDirectoryError(500, 'PICKER_FAILED', PICKER_FAILED_MESSAGE)));
      });

      timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child, { platform, spawnImpl, useProcessGroup }).catch(() => {});
        // Safety net: if the OS never reports the close event, still settle.
        setTimeout(() => {
          if (!closed) {
            finish(() => reject(new PickDirectoryError(504, 'PICKER_TIMEOUT', PICKER_TIMEOUT_MESSAGE)));
          }
        }, 5000).unref?.();
      }, resolveTimeout());
      timer.unref?.();
    }).finally(() => {
      entry.done = true;
      if (activePick === entry) activePick = null;
    });

    entry.promise = promise;
    return promise;
  }

  function cancelActive() {
    if (activePick && typeof activePick.cancel === 'function') activePick.cancel();
  }

  return { pick, cancelActive };
}

export function createPickHandler(picker) {
  return async function handlePickDirectory(req, res, { readJsonBody, HttpError, sendJson }) {
    const body = await readJsonBody(req);
    if (body.initialDir !== undefined && body.initialDir !== null && typeof body.initialDir !== 'string') {
      throw new HttpError(400, 'initialDir must be a string', { code: 'INVALID_INITIAL_DIR' });
    }
    try {
      const result = await picker.pick({ initialDir: body.initialDir ?? undefined });
      sendJson(res, 200, { path: result?.path ?? null });
    } catch (err) {
      if (err instanceof PickDirectoryError) {
        throw new HttpError(err.status, err.message, { code: err.code, message: err.message });
      }
      throw err;
    }
  };
}
