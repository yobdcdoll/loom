#!/usr/bin/env node
/**
 * LOOM PR version check (issue #5).
 *
 * Zero-dependency checker for pull requests targeting main:
 *   a. head VERSION must match 0.0.N (major/minor locked at 0.0);
 *   b. if base has no VERSION (first introduction) head must be 0.0.1;
 *      otherwise head revision must be exactly base revision + 1;
 *   c. VERSION, package.json, package-lock.json, tauri.conf.json,
 *      Cargo.toml [package] and Cargo.lock (loom-desktop) must all agree;
 *   d. PR labels:
 *        - skip-version-check: skip format/revision-bump checks (owner-approved exception),
 *          copy consistency is still verified;
 *        - version-major-minor: owner-only; check general semver format + copy
 *          consistency only, no +1 requirement.
 *
 * Usage:
 *   node scripts/check-version.mjs [--root <dir>] [--head-file <path>]
 *                                  [--base-file <path>] [--base-version <x.y.z>]
 *                                  [--labels a,b]
 * Labels may also come from env VERSION_CHECK_LABELS (comma-separated).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION_RE = /^0\.0\.(\d+)$/;
export const GENERAL_SEMVER_RE = /^\d+\.\d+\.\d+$/;
export const SKIP_LABEL = 'skip-version-check';
export const MAJOR_MINOR_LABEL = 'version-major-minor';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseLabels(input) {
  const raw = Array.isArray(input) ? input.join(',') : String(input ?? '');
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function readTextIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function readVersionFile(file) {
  const text = readTextIfExists(file);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cargoPackageVersion(toml) {
  const text = toml.replace(/\r\n/g, '\n');
  const section = /^\[package\]\n([\s\S]*?)(?=^\[|\Z)/m.exec(text);
  if (!section) return { error: 'Cargo.toml has no [package] section' };
  const m = /^version\s*=\s*"([^"]*)"/m.exec(section[1]);
  if (!m) return { error: 'Cargo.toml [package] has no version field' };
  return { version: m[1] };
}

function cargoLockPackageVersion(lock, name) {
  const text = lock.replace(/\r\n/g, '\n');
  const re = /^\[\[package\]\]\nname = "([^"]+)"\nversion = "([^"]*)"/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[1] === name) return m[2];
  }
  return null;
}

/** Collect { label, version } for every version copy under root (errors as {label, error}). */
export function readVersionCopies(root) {
  const copies = [];
  const errors = [];
  const push = (label, value) => {
    if (value === undefined || value === null) errors.push(`${label}: version field not found`);
    else copies.push({ label, version: value });
  };

  const pkgText = readTextIfExists(path.join(root, 'package.json'));
  if (pkgText === null) errors.push('package.json not found');
  else {
    try {
      push('package.json', JSON.parse(pkgText).version);
    } catch (err) {
      errors.push(`package.json is not valid JSON: ${err.message}`);
    }
  }

  const lockText = readTextIfExists(path.join(root, 'package-lock.json'));
  if (lockText !== null) {
    try {
      const lock = JSON.parse(lockText);
      push('package-lock.json', lock.version);
      if (lock.packages && lock.packages['']) push('package-lock.json packages[""]', lock.packages[''].version);
    } catch (err) {
      errors.push(`package-lock.json is not valid JSON: ${err.message}`);
    }
  }

  const confText = readTextIfExists(path.join(root, 'desktop/src-tauri/tauri.conf.json'));
  if (confText === null) errors.push('desktop/src-tauri/tauri.conf.json not found');
  else {
    try {
      push('desktop/src-tauri/tauri.conf.json', JSON.parse(confText).version);
    } catch (err) {
      errors.push(`desktop/src-tauri/tauri.conf.json is not valid JSON: ${err.message}`);
    }
  }

  const cargoToml = readTextIfExists(path.join(root, 'desktop/src-tauri/Cargo.toml'));
  if (cargoToml === null) errors.push('desktop/src-tauri/Cargo.toml not found');
  else {
    const parsed = cargoPackageVersion(cargoToml);
    if (parsed.error) errors.push(`desktop/src-tauri/Cargo.toml: ${parsed.error}`);
    else copies.push({ label: 'desktop/src-tauri/Cargo.toml [package]', version: parsed.version });
  }

  const cargoLock = readTextIfExists(path.join(root, 'desktop/src-tauri/Cargo.lock'));
  if (cargoLock !== null) {
    const v = cargoLockPackageVersion(cargoLock, 'loom-desktop');
    if (v === null) errors.push('desktop/src-tauri/Cargo.lock: loom-desktop package entry not found');
    else copies.push({ label: 'desktop/src-tauri/Cargo.lock loom-desktop', version: v });
  }

  return { copies, errors };
}

/**
 * Validate head/base versions and labels.
 * @returns {{ok: boolean, errors: string[], notes: string[], headVersion: string|null, baseVersion: string|null, labels: string[]}}
 */
export function validateVersions({ headVersion, baseVersion = null, labels = [] }) {
  const errors = [];
  const notes = [];
  const labelList = parseLabels(labels);
  const head = typeof headVersion === 'string' ? headVersion.trim() : '';
  const base = typeof baseVersion === 'string' && baseVersion.trim() ? baseVersion.trim() : null;

  if (!head) {
    return { ok: false, errors: ['head VERSION is missing or empty'], notes, headVersion: null, baseVersion: base, labels: labelList };
  }

  const skip = labelList.includes(SKIP_LABEL);
  const majorMinor = labelList.includes(MAJOR_MINOR_LABEL);

  if (skip) {
    notes.push(
      `${SKIP_LABEL} label present: format and revision-bump checks are skipped (owner-approved exception); copy consistency is still checked.`,
    );
  } else if (majorMinor) {
    notes.push(
      `${MAJOR_MINOR_LABEL} label present (owner-only): semver format and copy consistency are checked; no revision bump is required.`,
    );
    if (!GENERAL_SEMVER_RE.test(head)) {
      errors.push(`head VERSION ${JSON.stringify(head)} must be semver X.Y.Z`);
    }
  } else {
    const m = VERSION_RE.exec(head);
    if (!m) {
      errors.push(
        `head VERSION ${JSON.stringify(head)} must match 0.0.N (major/minor are locked at 0.0; only the repository owner may change them via the ${MAJOR_MINOR_LABEL} label)`,
      );
    } else if (base === null) {
      if (head !== '0.0.1') {
        errors.push(
          `base has no VERSION (first introduction): head VERSION must be 0.0.1, got ${head}`,
        );
      } else {
        notes.push('base has no VERSION (first introduction): head VERSION 0.0.1 accepted as the baseline.');
      }
    } else {
      const bm = VERSION_RE.exec(base);
      if (!bm) {
        errors.push(`base VERSION ${JSON.stringify(base)} must match 0.0.N`);
      } else {
        const baseRev = Number(bm[1]);
        const headRev = Number(m[1]);
        if (headRev !== baseRev + 1) {
          errors.push(
            `head VERSION ${head} must be exactly base revision + 1 (base ${base} -> expected 0.0.${baseRev + 1}); rebase onto latest main and set VERSION revision = base revision + 1`,
          );
        } else {
          notes.push(`revision bump ok: base ${base} -> head ${head}`);
        }
      }
    }
  }

  return { ok: errors.length === 0, errors, notes, headVersion: head, baseVersion: base, labels: labelList };
}

/** Full check: versions + copies consistency under root. */
export function checkVersion({ root = REPO_ROOT, headFile = null, baseFile = null, baseVersion = null, labels = [] } = {}) {
  const headPath = headFile ? path.resolve(headFile) : path.join(root, 'VERSION');
  const headVersion = readVersionFile(headPath);
  let resolvedBase = baseVersion ?? null;
  if (baseFile) {
    const basePath = path.resolve(baseFile);
    // A missing base file means the base ref has no VERSION (first introduction).
    resolvedBase = readVersionFile(basePath);
  }
  const result = validateVersions({ headVersion, baseVersion: resolvedBase, labels });

  if (result.headVersion) {
    const { copies, errors: copyErrors } = readVersionCopies(root);
    result.errors.push(...copyErrors);
    for (const { label, version } of copies) {
      if (version !== result.headVersion) {
        result.errors.push(`${label} version ${JSON.stringify(version)} does not match VERSION ${JSON.stringify(result.headVersion)}`);
      }
    }
    result.ok = result.errors.length === 0;
  }
  return result;
}

export function parseArgs(argv) {
  const args = {
    root: REPO_ROOT,
    headFile: null,
    baseFile: null,
    baseVersion: null,
    labels: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`missing value for ${arg}`);
      i += 1;
      return v;
    };
    if (arg === '--root') args.root = path.resolve(next());
    else if (arg === '--head-file') args.headFile = next();
    else if (arg === '--base-file') args.baseFile = next();
    else if (arg === '--base-version') args.baseVersion = next();
    else if (arg === '--labels') args.labels.push(...parseLabels(next()));
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  const envLabels = parseLabels(process.env.VERSION_CHECK_LABELS ?? '');
  args.labels = parseLabels([...args.labels, ...envLabels]);
  return args;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`[version-check] ERROR: ${err.message}\n`);
    process.exit(1);
  }
  if (args.help) {
    process.stdout.write(
      'Usage: node scripts/check-version.mjs [--root <dir>] [--head-file <path>] [--base-file <path>] [--base-version <x.y.z>] [--labels a,b]\n',
    );
    return;
  }
  const result = checkVersion(args);
  const log = (msg) => process.stdout.write(`[version-check] ${msg}\n`);
  for (const note of result.notes) log(`note: ${note}`);
  log(`head=${result.headVersion ?? '(none)'} base=${result.baseVersion ?? '(none)'} labels=[${result.labels.join(', ')}]`);
  if (result.ok) {
    log('PASS');
    return;
  }
  for (const error of result.errors) process.stderr.write(`[version-check] FAIL: ${error}\n`);
  process.exit(1);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
