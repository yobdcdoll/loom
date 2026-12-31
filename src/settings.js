/**
 * LOOM app settings store (round 4): `<dataDir>/settings.json`
 *
 *   { "version": 1, "theme": "system"|"dark"|"light",
 *     "defaultAgent": "claude-code", "defaultModel": null|string }
 *
 * Contract (same spirit as projects.js / sessions.js):
 * - All functions are SYNCHRONOUS and read the file fresh on every call.
 * - A missing settings.json means the defaults:
 *     { theme: "system", defaultAgent: "claude-code", defaultModel: null }
 * - Invalid JSON / wrong shape throws SettingsStoreError SETTINGS_STORE_CORRUPT;
 *   it is never silently cleared or overwritten.
 * - Writes are atomic: a unique temp file in the same directory is fsynced and
 *   renamed over settings.json.
 * - `updateSettings` validates the patch (theme enum, non-empty agent string,
 *   null or non-empty model string) before touching the file.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const SETTINGS_FILE_NAME = 'settings.json';
export const SETTINGS_STORE_VERSION = 1;
export const THEMES = Object.freeze(['system', 'dark', 'light']);
export const DEFAULT_SETTINGS = Object.freeze({
  theme: 'system',
  defaultAgent: 'claude-code',
  defaultModel: null,
});
const MAX_AGENT_LENGTH = 64;
const MAX_MODEL_LENGTH = 100;

export class SettingsStoreError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'SettingsStoreError';
    this.code = code;
    Object.assign(this, extra);
  }
}

function assertDataDir(dataDir) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') {
    throw new TypeError('dataDir must be a non-empty string');
  }
}

function settingsPath(dataDir) {
  return path.join(path.resolve(dataDir), SETTINGS_FILE_NAME);
}

function fail(code, message) {
  return new SettingsStoreError(code, message);
}

function corrupt(message) {
  return fail('SETTINGS_STORE_CORRUPT', message);
}

function defaultCopy() {
  return { ...DEFAULT_SETTINGS };
}

export function validateTheme(value) {
  if (typeof value !== 'string' || !THEMES.includes(value)) {
    throw fail('INVALID_THEME', `theme must be one of: ${THEMES.join(', ')}`);
  }
  return value;
}

export function validateDefaultAgent(value, { knownAgents = null } = {}) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw fail('INVALID_AGENT', 'defaultAgent must be a non-empty string');
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_AGENT_LENGTH) {
    throw fail('INVALID_AGENT', `defaultAgent must be at most ${MAX_AGENT_LENGTH} characters`);
  }
  if (knownAgents !== null && knownAgents !== undefined) {
    const allowed = knownAgents instanceof Set ? knownAgents : new Set([...knownAgents]);
    if (!allowed.has(trimmed)) {
      throw fail('INVALID_AGENT', `unknown agent: ${trimmed}`);
    }
  }
  return trimmed;
}

export function validateDefaultModel(value) {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw fail('INVALID_MODEL', 'defaultModel must be a non-empty string or null');
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    throw fail('INVALID_MODEL', 'defaultModel must be a non-empty string or null');
  }
  if (trimmed.length > MAX_MODEL_LENGTH) {
    throw fail('INVALID_MODEL', `defaultModel must be at most ${MAX_MODEL_LENGTH} characters`);
  }
  return trimmed;
}

/** Validate a PATCH-style settings object; returns only the provided fields. */
export function normalizeSettingsPatch(input, { knownAgents = null } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SettingsStoreError('INVALID_SETTINGS', 'settings patch must be a plain object');
  }
  const out = {};
  if (input.theme !== undefined) out.theme = validateTheme(input.theme);
  if (input.defaultAgent !== undefined) {
    out.defaultAgent = validateDefaultAgent(input.defaultAgent, { knownAgents });
  }
  if (input.defaultModel !== undefined) out.defaultModel = validateDefaultModel(input.defaultModel);
  if (Object.keys(out).length === 0) {
    throw new SettingsStoreError('INVALID_SETTINGS', 'theme, defaultAgent or defaultModel is required');
  }
  return out;
}

function readStore(dataDir) {
  const file = settingsPath(dataDir);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return defaultCopy();
    throw fail('SETTINGS_STORE_READ_FAILED', `cannot read ${file}: ${err?.message ?? String(err)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw corrupt(`Invalid JSON in ${file}: ${err?.message ?? String(err)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw corrupt(`Invalid settings store in ${file}: expected an object`);
  }
  if (parsed.version !== undefined && parsed.version !== SETTINGS_STORE_VERSION) {
    throw corrupt(`Unsupported settings store version in ${file}: ${String(parsed.version)}`);
  }
  try {
    return {
      theme: validateTheme(parsed.theme ?? DEFAULT_SETTINGS.theme),
      defaultAgent: validateDefaultAgent(parsed.defaultAgent ?? DEFAULT_SETTINGS.defaultAgent),
      defaultModel: validateDefaultModel(parsed.defaultModel ?? DEFAULT_SETTINGS.defaultModel),
    };
  } catch (err) {
    throw corrupt(`Invalid settings store in ${file}: ${err.message}`);
  }
}

function writeStore(dataDir, settings) {
  const file = settingsPath(dataDir);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const payload = `${JSON.stringify({ version: SETTINGS_STORE_VERSION, ...settings }, null, 2)}\n`;
  const tmp = path.join(dir, `${SETTINGS_FILE_NAME}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx');
    fs.writeSync(fd, payload, 0, 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch {
      /* fsync may be unsupported on some filesystems */
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw fail('SETTINGS_STORE_WRITE_FAILED', `cannot write ${file}: ${err?.message ?? String(err)}`);
  }
}

/** Read the effective settings (defaults when the file is missing). */
export function getSettings(dataDir) {
  assertDataDir(dataDir);
  return { ...readStore(dataDir) };
}

/**
 * Apply a partial update. Validates all provided fields first, then writes the
 * merged settings atomically. `knownAgents` (Set/array of ids), when provided,
 * restricts `defaultAgent` to registered agents.
 */
export function updateSettings(dataDir, patch, { knownAgents = null } = {}) {
  assertDataDir(dataDir);
  const clean = normalizeSettingsPatch(patch, { knownAgents });
  const current = readStore(dataDir);
  const next = { ...current, ...clean };
  writeStore(dataDir, next);
  return { ...next };
}

export function settingsFilePath(dataDir) {
  return settingsPath(dataDir);
}
