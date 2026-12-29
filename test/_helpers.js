import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function makeTempDir(t, prefix = 'baton-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Build a cross-platform command that runs `node -e "<code>"` with safe quoting. */
export function nodeCommand(code) {
  return `"${process.execPath}" -e "${code}"`;
}
