/**
 * Zero-dependency `.gitignore` subset for the read-only project file API
 * (issue #8 slice 4 QA F4-02).
 *
 * Supported semantics (root and nested `.gitignore` files, outermost first,
 * later rules win — a nested `.gitignore` overrides its parent):
 * - blank lines and `#` comments are skipped;
 * - `!pattern` negation (re-include), evaluated in rule order;
 * - a trailing `/` restricts the pattern to directories (and everything
 *   below them, including the files inside);
 * - a leading `/` anchors the pattern to the directory holding the
 *   `.gitignore`; a pattern containing any other `/` is anchored to that
 *   directory as well, otherwise the pattern matches the basename at any
 *   depth below it;
 * - `*` matches within one path segment, `?` matches one non-`/` character,
 *   `**/` (leading or middle) matches zero or more directories, and a
 *   trailing `/**` matches everything inside that directory;
 * - a file cannot be re-included when one of its parent directories is
 *   ignored (git semantics: `secret/` + `!secret/keep.txt` stays ignored).
 *
 * Documented limits: no character classes (`[abc]`), no `\` escapes,
 * no `\#`/`\!` literal escapes, no `.git/info/exclude` or global
 * `core.excludesFile`, and no git index/tracked-file exceptions (a tracked
 * file that matches an ignore rule is still treated as ignored here).
 */

import fs from 'node:fs';
import path from 'node:path';

function normalizeRel(relPath) {
  return String(relPath ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

function escapeRegexChar(c) {
  return /[.*+?^${}()|[\]\\]/.test(c) ? `\\${c}` : c;
}

/** Compile one gitignore pattern body (without `!`, leading/trailing `/`) to a RegExp. */
export function globToRegex(pattern) {
  const pat = String(pattern ?? '');
  if (pat === '**') return /^.*$/;
  let re = '';
  let i = 0;
  while (i < pat.length) {
    const c = pat[i];
    if (c === '*') {
      // Leading `**/` matches zero or more directories; middle `**/` is consumed by the `/` branch below.
      if (pat.startsWith('**/', i) && (i === 0 || pat[i - 1] === '/')) {
        re += '(?:.*/)?';
        i += 3;
        continue;
      }
      re += '[^/]*';
      i += 1;
      continue;
    }
    if (c === '?') {
      re += '[^/]';
      i += 1;
      continue;
    }
    if (c === '/') {
      if (pat.startsWith('**/', i + 1)) {
        re += '/(?:.*/)?';
        i += 4;
        continue;
      }
      if (pat.slice(i + 1) === '**') {
        re += '/.*';
        break;
      }
      re += '/';
      i += 1;
      continue;
    }
    re += escapeRegexChar(c);
    i += 1;
  }
  return new RegExp(`^${re}$`);
}

/**
 * Parse one `.gitignore` text into rules scoped to `baseDir` (project-relative
 * directory containing the file, `''` for the project root).
 */
export function parseGitignore(text, baseDir = '') {
  const base = normalizeRel(baseDir);
  const rules = [];
  for (const rawLine of String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    let line = rawLine.replace(/\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    let negate = false;
    if (line.startsWith('!')) {
      negate = true;
      line = line.slice(1);
    }
    if (!line) continue;
    let directoryOnly = false;
    if (line.endsWith('/')) {
      directoryOnly = true;
      line = line.slice(0, -1);
    }
    if (!line) continue;
    let anchored = false;
    if (line.startsWith('/')) {
      anchored = true;
      line = line.slice(1);
    }
    if (!line) continue;
    if (line.includes('/')) anchored = true;
    rules.push({
      raw: rawLine,
      pattern: line,
      negate,
      directoryOnly,
      anchored,
      baseDir: base,
      regex: globToRegex(line),
    });
  }
  return rules;
}

function ruleMatches(rule, relPath, isDirectory) {
  if (rule.directoryOnly && !isDirectory) return false;
  let target = relPath;
  if (rule.baseDir) {
    const prefix = `${rule.baseDir}/`;
    if (!target.startsWith(prefix)) return false;
    target = target.slice(prefix.length);
  }
  if (!target) return false;
  if (!rule.anchored) target = target.slice(target.lastIndexOf('/') + 1);
  return rule.regex.test(target);
}

/** Evaluate an ordered rule list against one candidate path (last match wins). */
export function evaluateRules(rules, relPath, isDirectory = false) {
  if (!Array.isArray(rules) || rules.length === 0) return false;
  const clean = normalizeRel(relPath);
  if (!clean) return false;
  let ignored = false;
  for (const rule of rules) {
    if (!rule) continue;
    if (ruleMatches(rule, clean, isDirectory)) ignored = !rule.negate;
  }
  return ignored;
}

/**
 * Evaluate rules against a path, honouring the git rule that a file whose
 * parent directory is ignored cannot be re-included.
 */
export function isIgnoredByRules(rules, relPath, { isDirectory = false } = {}) {
  const clean = normalizeRel(relPath);
  if (!clean) return false;
  const segments = clean.split('/');
  let prefix = '';
  for (let i = 0; i < segments.length - 1; i += 1) {
    prefix = prefix ? `${prefix}/${segments[i]}` : segments[i];
    if (evaluateRules(rules, prefix, true)) return true;
  }
  return evaluateRules(rules, clean, isDirectory);
}

/**
 * Matcher bound to one project root. It lazily reads root and nested
 * `.gitignore` files (only regular files — symlinked `.gitignore` files are
 * ignored) and caches parsed rules per directory.
 */
export function createGitignoreMatcher(rootDir) {
  const dirCache = new Map();

  const ownRulesAt = (relDir = '') => {
    const key = normalizeRel(relDir);
    if (dirCache.has(key)) return dirCache.get(key);
    let rules = [];
    try {
      const abs = key ? path.join(rootDir, ...key.split('/'), '.gitignore') : path.join(rootDir, '.gitignore');
      const st = fs.lstatSync(abs);
      if (st.isFile()) rules = parseGitignore(fs.readFileSync(abs, 'utf8'), key);
    } catch {
      rules = [];
    }
    dirCache.set(key, rules);
    return rules;
  };

  const rulesForScope = (relPath) => {
    const segments = normalizeRel(relPath).split('/').filter(Boolean);
    const rules = [...ownRulesAt('')];
    let prefix = '';
    for (let i = 0; i < segments.length - 1; i += 1) {
      prefix = prefix ? `${prefix}/${segments[i]}` : segments[i];
      rules.push(...ownRulesAt(prefix));
    }
    return rules;
  };

  return {
    ownRulesAt,
    rulesForScope,
    isIgnored(relPath, options = {}) {
      const clean = normalizeRel(relPath);
      if (!clean) return false;
      return isIgnoredByRules(rulesForScope(clean), clean, options);
    },
  };
}
