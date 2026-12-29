import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Create a temp dir under its own isolated parent directory.
 * The A4 guard snapshots the parent tree of the task directory, so keeping each
 * test workspace under a unique parent avoids cross-test noise from os.tmpdir().
 */
export function makeTempDir(t, prefix = 'baton-test-') {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-root-'));
  const dir = path.join(parent, 'task');
  fs.mkdirSync(dir);
  t.after(() => {
    try {
      fs.rmSync(parent, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });
  return dir;
}

/**
 * Build a cross-platform command that runs `node -e "<code>"` with safe quoting.
 * Uses `node` from PATH (no absolute executable path, which the command path
 * pre-check rejects because it points outside the task directory).
 */
export function nodeCommand(code) {
  return `node -e "${code}"`;
}
