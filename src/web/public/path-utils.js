/**
 * Shared relative-path utilities (zero dependencies, usable by the Node server
 * and the browser UI). The server still enforces the security boundary with
 * realpath() in src/paths.js; the client copy is only for early validation and
 * display.
 */

export const MAX_RELATIVE_PATH_LENGTH = 4096;

const MARKDOWN_EXTS = new Set(['md', 'markdown', 'mdown', 'mkd', 'mdx']);
const IMAGE_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'ico',
  'svg',
  'tif',
  'tiff',
  'avif',
  'heic',
  'pdf',
]);

/** Lowercase extension without the dot ('' when none). */
export function fileExtension(relPath) {
  const base = String(relPath ?? '').split('/').pop() ?? '';
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return '';
  return base.slice(idx + 1).toLowerCase();
}

export function isMarkdownPath(relPath) {
  return MARKDOWN_EXTS.has(fileExtension(relPath));
}

export function isImageOrBinaryPath(relPath) {
  return IMAGE_EXTS.has(fileExtension(relPath));
}

export function fileBaseName(relPath) {
  const parts = String(relPath ?? '').split('/');
  return parts[parts.length - 1] || String(relPath ?? '');
}

/**
 * Validate and normalize a project-relative path.
 *
 * Rejects (all as INVALID_PATH): non-strings, empty input, control characters
 * including NUL, absolute paths (POSIX `/...`), Windows drive paths (`C:...`
 * and `C:\...`), UNC paths (`\\server\share`), `..` / `.` segments, empty
 * segments (`a//b`), `:` anywhere, and percent-encoded separators/dots that
 * survived URL decoding (`%2e`, `%2f`, `%5c`). Backslashes are treated as
 * separators and normalized to `/`.
 *
 * @returns {{ ok: true, path: string } | { ok: false, code: 'INVALID_PATH', message: string }}
 */
export function normalizeRelativePath(input) {
  const fail = (message) => ({ ok: false, code: 'INVALID_PATH', message });
  if (typeof input !== 'string') return fail('A file path is required.');
  if (input.length === 0 || input.trim() === '') return fail('A file path is required.');
  if (input.length > MAX_RELATIVE_PATH_LENGTH) return fail('This path is too long.');
  if (/[\u0000-\u001f\u007f]/.test(input)) return fail('This path contains invalid characters.');
  const slash = input.replace(/\\/g, '/');
  if (/%2e|%2f|%5c/i.test(slash)) return fail('This path contains encoded path segments.');
  if (slash.startsWith('/')) return fail('Absolute paths are not allowed.');
  if (/^[A-Za-z]:/.test(slash)) return fail('Drive paths are not allowed.');
  if (slash.includes(':')) return fail('This path contains invalid characters.');
  const segments = slash.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      return fail('This path must stay inside the project directory.');
    }
  }
  return { ok: true, path: segments.join('/') };
}

/**
 * Remove a leading YAML frontmatter block from Markdown for rendered previews.
 * Source view keeps the original text.
 */
export function stripFrontmatter(markdown) {
  const text = String(markdown ?? '');
  if (!text.startsWith('---\n') && !text.startsWith('---\r\n')) return text;
  const m = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m) return text;
  return text.slice(m[0].length);
}

function escapeMarkdownLiteral(value) {
  return String(value ?? '').replace(/[\\`*_{}\[\]()#+\-.!>~|]/g, '\\$&');
}

/**
 * Replace Markdown image syntax with a plain-text placeholder. Images are
 * never loaded or rendered in v0 (D15); external and local image references
 * both become `Image not shown in preview: <path>`.
 */
export function replaceMarkdownImages(markdown) {
  return String(markdown ?? '').replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_all, _alt, src) => {
    return `Image not shown in preview: ${escapeMarkdownLiteral(src)}`;
  });
}

/** Markdown text prepared for the rendered preview (frontmatter stripped, images replaced). */
export function markdownForPreview(markdown) {
  return replaceMarkdownImages(stripFrontmatter(markdown));
}

/**
 * Resolve a relative Markdown link against the current file's directory.
 *
 * @returns {{ ok: true, path: string } | { ok: false, kind: 'external'|'anchor'|'outside'|'invalid' }}
 */
export function resolveRelativeHref(baseFilePath, href) {
  const raw = String(href ?? '').trim();
  if (raw === '' || raw.startsWith('#')) return { ok: false, kind: 'anchor' };
  if (raw.startsWith('//')) return { ok: false, kind: 'external' };
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return { ok: false, kind: 'external' };
  let cleaned = raw;
  const hashIdx = cleaned.indexOf('#');
  if (hashIdx !== -1) cleaned = cleaned.slice(0, hashIdx);
  const qIdx = cleaned.indexOf('?');
  if (qIdx !== -1) cleaned = cleaned.slice(0, qIdx);
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    return { ok: false, kind: 'invalid' };
  }
  cleaned = cleaned.replace(/\\/g, '/');
  if (cleaned === '') return { ok: false, kind: 'anchor' };
  if (cleaned.startsWith('/')) return { ok: false, kind: 'outside' };
  const baseParts = String(baseFilePath ?? '').split('/');
  baseParts.pop();
  const parts = [...baseParts, ...cleaned.split('/')];
  const stack = [];
  for (const seg of parts) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) return { ok: false, kind: 'outside' };
      stack.pop();
      continue;
    }
    stack.push(seg);
  }
  if (stack.length === 0) return { ok: false, kind: 'invalid' };
  const joined = stack.join('/');
  const check = normalizeRelativePath(joined);
  if (!check.ok) return { ok: false, kind: 'outside' };
  return { ok: true, path: check.path };
}
