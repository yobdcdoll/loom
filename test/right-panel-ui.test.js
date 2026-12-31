import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('right panel UI static: layout shell, toggle, tabs, resize, narrow drawer, English copy', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');
  const model = read('src/web/public/right-panel-model.js');

  // Session view becomes center + right panel; existing content ids stay inside the center column.
  assert.ok(html.includes('<div class="session-center" id="session-center">'), 'session center wrapper');
  const viewStart = html.indexOf('<section id="view-session"');
  const centerStart = html.indexOf('id="session-center"');
  const panelStart = html.indexOf('<aside id="right-panel"');
  const viewEnd = html.indexOf('</section>', panelStart);
  assert.ok(viewStart > 0 && centerStart > viewStart && panelStart > centerStart && panelStart < viewEnd, 'right panel is a sibling of the session center inside view-session');
  for (const id of ['session-topbar', 'session-scroll', 'session-turns', 'session-composer', 'session-panel-toggle']) {
    const pos = html.indexOf(`id="${id}"`);
    assert.ok(pos > centerStart && pos < panelStart, `${id} stays inside session-center`);
  }
  assert.ok(html.indexOf('class="session-dock"') > centerStart && html.indexOf('class="session-dock"') < panelStart, 'session-dock stays inside session-center');

  // Session header toggle button.
  const toggleIdPos = html.indexOf('id="session-panel-toggle"');
  const toggleTag = html.slice(html.lastIndexOf('<button', toggleIdPos), html.indexOf('>', toggleIdPos) + 1);
  assert.ok(/aria-label="Toggle right panel"/.test(toggleTag), 'toggle aria-label');
  assert.ok(/aria-controls="right-panel"/.test(toggleTag), 'toggle controls right panel');
  assert.ok(/aria-expanded="false"/.test(toggleTag), 'toggle starts collapsed');
  assert.ok(/title="Files, diff, preview and transcript \(Ctrl\+B\)"/.test(toggleTag), 'toggle tooltip');
  assert.ok(html.includes('<symbol id="i-panel-right"'), 'panel icon in sprite');
  assert.ok(html.includes('<symbol id="i-refresh"'), 'refresh icon in sprite');

  // Right panel structure.
  for (const id of [
    'right-panel',
    'right-panel-scrim',
    'right-panel-resize',
    'rp-title',
    'rp-add-menu',
    'rp-add-menu-panel',
    'rp-close-btn',
    'right-panel-tabs',
    'right-panel-body',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html should contain id="${id}"`);
  }
  assert.ok(/<aside id="right-panel"[^>]*hidden/.test(html), 'right panel is closed by default (D12)');
  assert.ok(/id="right-panel-tabs"[^>]*role="tablist"/.test(html), 'tablist role');
  assert.ok(/id="right-panel-body"[^>]*role="tabpanel"/.test(html), 'tabpanel role');
  assert.ok(/id="right-panel-resize"[^>]*role="separator"/.test(html), 'resize handle role');
  assert.ok(/id="right-panel-resize"[^>]*aria-valuemin="360"/.test(html), 'resize aria min 360');
  assert.ok(/id="right-panel-resize"[^>]*aria-valuemax="480"/.test(html), 'resize aria max 480');
  assert.ok(/id="right-panel-resize"[^>]*tabindex="0"/.test(html), 'resize handle keyboard reachable');
  assert.ok(/aria-label="Close panel"/.test(html), 'panel close label');
  assert.ok(/aria-label="Add tab"/.test(html), 'add-tab label');
  assert.ok(html.includes('>Session tools</h2>'), 'panel header title');

  // CSS: inline panel width range, drawer below 960px, tokens reused.
  for (const cls of [
    '.session-center',
    '.right-panel',
    '.right-panel-resize',
    '.rp-tabs',
    '.rp-tab-wrap',
    '.rp-tab',
    '.rp-diff-file',
    '.rp-file-list',
    '.rp-file-item',
    '.rp-text-view',
    '.rp-line',
    '.rp-md',
    '.rp-placeholder',
    '.rp-segmented',
    '.rp-transcript-frame',
    '@media (max-width: 959px)',
    '.right-panel.is-drawer',
  ]) {
    assert.ok(css.includes(cls), `styles.css should define ${cls}`);
  }
  assert.ok(css.includes('min-width: 360px') && css.includes('max-width: 480px'), 'panel width uses 360–480px bounds');
  assert.ok(css.includes('width: min(420px, 92vw)'), 'narrow drawer width');
  assert.ok(css.includes('position: fixed'), 'drawer is fixed overlay');
  assert.ok(css.includes('.right-panel-scrim'), 'drawer scrim');
  assert.ok(css.includes('background: rgba(0, 0, 0, 0.55)'), 'drawer scrim opacity');
  assert.ok(css.includes('--diff-add-bg') && css.includes('--diff-del-bg'), 'diff line highlight tokens present');
  assert.ok(css.includes('.dl.add') && css.includes('.dl.del'), 'existing line-level diff classes kept');
  assert.ok(css.includes('overflow-x: hidden'), 'no horizontal overflow handling');
  // No new raw palette in the right-panel section: it reuses tokens.
  const rpCss = css.slice(css.indexOf('Right tool panel (issue #8 slice 4'));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(rpCss.replace(/background: #fff;/g, '')), 'right panel styles reuse theme tokens (no new hex palette)');

  // JS wiring and pure model usage.
  assert.ok(app.includes("from './right-panel-model.js'"), 'app.js imports the panel model');
  for (const fn of [
    'rpApplyLayout',
    'rpLoadForSession',
    'rpPersist',
    'rpSetOpen',
    'rpClosePanel',
    'rpActivateTab',
    'rpCloseTab',
    'rpAddTab',
    'rpRenderTabs',
    'rpRenderBody',
    'rpRenderFilesTab',
    'rpRenderDiffTab',
    'rpRenderPreviewTab',
    'rpRenderTranscriptTab',
    'rpOpenFile',
    'rpOpenDiff',
    'rpExportPatch',
    'rpLoadFiles',
    'rpEnsureChanges',
    'rpLoadFile',
    'rpLoadTranscript',
    'rpInvalidateSessionData',
    'rpSetShowIgnored',
    'rpEffectiveWidth',
    'makeFileLinkButton',
  ]) {
    assert.ok(app.includes(`function ${fn}`) || app.includes(`async function ${fn}`), `app.js should define ${fn}`);
  }
  for (const endpoint of ['/files', '/file?path=', '/changes', 'format=html&redact=1']) {
    assert.ok(app.includes(endpoint), `app.js should call ${endpoint}`);
  }
  assert.ok(app.includes('encodeURIComponent(path)'), 'file path is URL-encoded');
  assert.ok(app.includes('selectPreviewFile('), 'file clicks go through model file selection');
  assert.ok(app.includes('buildDiffRows('), 'diff rows use the pure model');
  assert.ok(app.includes('buildLineRows('), 'text viewer lines use the pure model');
  assert.ok(app.includes('renderMarkdown(markdownForPreview('), 'Markdown preview reuses markdown.js + safe preprocessing');
  assert.ok(app.includes('sandbox'), 'transcript iframe is sandboxed');
  assert.ok(app.includes('srcdoc'), 'transcript HTML is loaded inline (no scripts/external resources)');
  assert.ok(app.includes('openTranscriptDialog('), 'Transcript tab reuses the slice-2 export dialog');
  assert.ok(app.includes('openTranscriptPreview('), 'Transcript tab reuses the slice-2 preview');
  assert.ok(app.includes("from './right-panel-model.js'") && model.includes("export const PANEL_STORAGE_KEY = 'loom.rightPanel.sessions'"), 'per-session panel memory key');
  assert.ok(app.includes('window.localStorage') || app.includes('localStorage'), 'persistence via localStorage');
  assert.ok(app.includes('clampPanelWidth('), 'width clamped via model');
  assert.ok(app.includes('modeForViewport('), 'inline vs drawer mode via model');
  assert.ok(app.includes("addEventListener('pointermove'"), 'pointer drag resize');
  assert.ok(app.includes("els.rpResize.addEventListener('keydown'"), 'keyboard resize');
  assert.ok(app.includes("event.key === 'ArrowLeft'") && app.includes("event.key === 'ArrowRight'"), 'arrow key resize + tab navigation');
  assert.ok(app.includes("event.key === 'Home'") && app.includes("event.key === 'End'"), 'Home/End on resize/tablist');
  assert.ok(app.includes("addEventListener('keydown'"), 'keyboard handling');
  assert.ok(app.includes("key === 'b'"), 'Ctrl/Cmd+B toggles the panel');
  assert.ok(app.includes("event.key === 'Escape'"), 'Esc closes the panel when not typing');
  assert.ok(app.includes('role="tab"') && app.includes('aria-selected') && app.includes('aria-controls'), 'tab semantics');
  assert.ok(app.includes('data-close-tab'), 'per-tab close button');
  assert.ok(app.includes('dataset.addTab'), '+ tab picker');
  assert.ok(app.includes('rpIsEditableTarget'), 'Esc/shortcut guards editable fields');
  assert.ok(app.includes('rpPersist()'), 'panel state persisted on changes');
  assert.ok(app.includes("els.rightPanelScrim.addEventListener('click'"), 'scrim click closes drawer');
  assert.ok(app.includes("matchMedia('(max-width: 959px)')"), 'responsive mode listener');
});

test('right panel UI static: Files / Diff / Preview / Transcript copy and timeline integration', () => {
  const app = read('src/web/public/app.js');
  const model = read('src/web/public/right-panel-model.js');
  const css = read('src/web/public/styles.css');

  // Tabs labels.
  for (const label of ['Files', 'Diff', 'Preview', 'Transcript']) {
    assert.ok(model.includes(`${label.toLowerCase()}: '${label}'`) || model.includes(`'${label}'`), `tab label ${label}`);
    assert.ok(app.includes(`'${label}'`) || model.includes(`'${label}'`), `label ${label} referenced`);
  }

  // Files tab.
  assert.ok(app.includes('Filter files'), 'file filter');
  assert.ok(app.includes('Open file by path…'), 'open file by path picker');
  assert.ok(app.includes('Refresh file list'), 'refresh files');
  assert.ok(app.includes('No files to show.'), 'files empty state');
  assert.ok(app.includes('rp-file-change'), 'changed file marker');
  // F4-02: Show ignored (.gitignore) toggle, ignored badge and API flag.
  assert.ok(app.includes('Show ignored (.gitignore)'), 'Show ignored toggle copy');
  assert.ok(app.includes("showInput.id = 'rp-show-ignored'"), 'Show ignored checkbox id');
  assert.ok(app.includes('showInput.checked = Boolean(rp.showIgnored)'), 'Show ignored defaults to the stored flag (off by default)');
  assert.ok(app.includes('rp-show-ignored'), 'toggle wiring');
  assert.ok(app.includes('is-ignored'), 'ignored file row style hook');
  assert.ok(app.includes('rp-file-ignored'), 'ignored marker badge');
  assert.ok(app.includes("btn.dataset.ignored = f.ignored ? 'true' : 'false'"), 'ignored data attribute');
  assert.ok(app.includes('?ignored=1') && app.includes('&ignored=1'), 'API ignored=1 opt-in on /files and /file');
  assert.ok(model.includes('showIgnored: false'), 'model default Show ignored off');
  assert.ok(app.includes('shouldFetchFileView(existing, { force })'), 'F4-01 preview cache guard uses the pure model');
  assert.ok(/addEventListener\('resize', \(\) => \{[\s\S]{0,220}rpApplyLayout\(\)/.test(app), 'P3 resize re-applies the panel layout/clamp');
  // F4-01: placeholder/error branches are settled cache states, not re-fetched.
  assert.ok(!app.includes("existing.status === 'loading' || existing.status === 'ready' || existing.status === 'error'") || app.includes('shouldFetchFileView'), 'legacy guard replaced');
  assert.ok(app.includes('Ignored file'), 'Preview ignored-file error title');
  assert.ok(app.includes('Show ignored and reload'), 'Preview offers an explicit opt-in action for ignored files');
  assert.ok(css.includes('.rp-file-item.is-ignored') && css.includes('.rp-file-ignored') && css.includes('.rp-check'), 'ignored + toggle styles');
  assert.ok(css.includes('.rp-file-item.is-ignored') && app.includes('rpFileKey') && app.includes("showIgnored ? '1' : '0'"), 'file view cache key separates ignore modes');

  // Diff tab copy and actions.
  for (const phrase of [
    'Changes in this session',
    'Changes in Turn',
    'vs session start',
    'vs turn start',
    'Copy patch',
    'Export patch',
    'Show raw patch',
    'Hide raw patch',
    'Open in Preview',
    'Show session changes',
    'No changes yet in this session.',
    'Changes appear when the turn ends.',
    'Changes outside the project directory are listed as-is.',
    'This directory is not a git repository: there is no unified diff; the file list and hashes are shown below.',
    'Hash manifest',
    'Binary file; no text diff.',
    'loom-${session.id}.patch',
    'loom-${scope.runId}.patch',
  ]) {
    assert.ok(app.includes(phrase) || model.includes(phrase), `app.js should include diff copy ${JSON.stringify(phrase)}`);
  }
  assert.ok(app.includes('Changes unavailable'), 'diff error state');
  assert.ok(app.includes("recordAction(latestRunId, 'export_patch')"), 'export patch still recorded in the action log');

  // Preview tab copy and behaviours.
  for (const phrase of [
    'This file is ignored by .gitignore. Turn on "Show ignored (.gitignore)" in Files to preview it.',
    'Binary/image preview is not available in this version.',
    'This file is too large to preview (max 1 MB).',
    'This file isn’t available. It may have been moved or deleted.',
    'This path points outside the project directory.',
    'Select a file in Files to preview it.',
    'Wrap lines',
    'Rendered',
    'Source',
    'Read-only',
    '(empty file)',
    'Showing the first',
  ]) {
    assert.ok(app.includes(phrase) || model.includes(phrase), `preview copy ${JSON.stringify(phrase)}`);
  }
  assert.ok(app.includes('rp-viewer-meta'), 'preview metadata row');
  assert.ok(app.includes('rp-text-view'), 'mono text viewer');
  assert.ok(app.includes('rp-md md-body'), 'Markdown preview container');
  assert.ok(app.includes("rp.mdSource"), 'Markdown rendered/source toggle state');
  assert.ok(app.includes('resolveRelativeHref('), 'Markdown relative links route inside the panel');
  assert.ok(app.includes('This file is outside the project directory.'), 'outside-project link notice');

  // Transcript tab.
  assert.ok(app.includes("rp.tab.kind === 'transcript'") || app.includes("case 'transcript'") || app.includes("else if (tab.kind === 'transcript')"));
  for (const phrase of [
    'Transcript preview',
    'Redaction: best-effort',
    'Preview transcript',
    'Export transcript…',
    'Generated locally by LOOM. Nothing was uploaded.',
    'Recorded session events only. This is not the model’s full context',
  ]) {
    assert.ok(app.includes(phrase) || model.includes(phrase), `transcript tab copy ${JSON.stringify(phrase)}`);
  }
  assert.ok(app.includes('Transcript preview unavailable'), 'transcript error state');

  // Session header Export patch opens the Diff tab; turn card adds View diff; timeline file paths open the panel.
  assert.ok(app.includes('rpOpenDiff({ scope: \'session\', runId: null })'), 'header Export patch opens Diff tab');
  assert.ok(app.includes("View diff"), 'turn card View diff action');
  assert.ok(app.includes("rpOpenDiff({ scope: 'turn', runId: view.runId })"), 'View diff scopes to that turn');
  assert.ok(app.includes('Edited file: '), 'file_edit timeline copy kept');
  assert.ok(app.includes('makeFileLinkButton(step.path)'), 'file_edit path opens the panel');
  assert.ok(app.includes('makeFileLinkButton(candidate)'), 'Read/Write/Edit tool path opens the panel');
  assert.ok(app.includes('onOpenFile: (p) => rpOpenFile(p)'), 'changed file path in turn card opens the panel');
  assert.ok(app.includes('function file-link') || app.includes("'file-link'"), 'timeline file links use file-link class');
  assert.ok(app.includes("rpInvalidateSessionData(session.id)"), 'diff/files refresh on turn end');
  assert.ok(app.includes('rpOnSessionLoaded(sessionId)'), 'panel restored per session when a session opens');
  assert.ok(app.includes('rpClearSessionCaches(sessionId)'), 'per-session caches reset on open');
});

test('right panel server docs & routes: static assets, routes, docs pointers', () => {
  const server = read('src/web/server.js');
  const doc = read('docs/architecture/right-panel.md');
  const boss = read('docs/architecture/boss-trial.md');

  assert.ok(server.includes("pathname === '/path-utils.js'"), 'server serves path-utils.js');
  assert.ok(server.includes("pathname === '/right-panel-model.js'"), 'server serves right-panel-model.js');
  assert.ok(server.includes('turns|transcript|file|files|changes'), 'session route group includes file/files/changes');
  assert.ok(server.includes("sub === 'file' && method === 'GET'"), 'file route');
  assert.ok(server.includes("sub === 'files' && method === 'GET'"), 'files route');
  assert.ok(server.includes("sub === 'changes' && method === 'GET'"), 'changes route');
  assert.ok(server.includes("code: 'METHOD_NOT_ALLOWED'"), '405 code for right-panel routes');
  assert.ok(server.includes("code: 'INVALID_IGNORED'"), 'invalid ignored flag error code');
  assert.ok(server.includes('handleSessionFile') && server.includes('handleSessionFiles') && server.includes('handleSessionChanges'));
  assert.ok(server.includes('parseIgnoredParam') && server.includes('includeIgnored'), 'ignored=1 plumbing in server');

  // docs/architecture/right-panel.md required content.
  for (const phrase of [
    'Right tool panel',
    'Files',
    'Diff',
    'Preview',
    'Transcript',
    'GET /api/sessions/:id/file',
    'GET /api/sessions/:id/files',
    'GET /api/sessions/:id/changes',
    'OUTSIDE_PROJECT',
    'INVALID_PATH',
    'FILE_TOO_LARGE',
    'BINARY_FILE',
    'IGNORED_FILE',
    'INVALID_IGNORED',
    'PATH_NOT_FOUND',
    '1 MiB',
    'realpath',
    'symlink',
    'loom.rightPanel.sessions',
    '360',
    '480',
    'drawer',
    'non-git',
    'hash manifest',
    'no syntax highlighting',
    'SVG',
    '.gitignore',
    'Show ignored',
    'ignored=1',
    'F4-01',
    'resize',
  ]) {
    assert.ok(doc.includes(phrase), `right-panel.md should mention ${JSON.stringify(phrase)}`);
  }
  assert.ok(/Visibility slice 4[\s\S]*right tool panel|right tool panel[\s\S]*Visibility slice 4/i.test(boss), 'boss-trial.md links the right panel slice');
  assert.ok(boss.includes('docs/architecture/right-panel.md'), 'boss-trial.md references right-panel.md');
});
