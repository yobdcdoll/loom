import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PANEL_MIN_WIDTH,
  PANEL_MAX_WIDTH,
  PANEL_DEFAULT_WIDTH,
  PANEL_STORAGE_KEY,
  TAB_KINDS,
  TAB_LABELS,
  PREVIEW_COPY,
  FILE_VIEW_STATUSES,
  clampPanelWidth,
  effectiveInlineWidth,
  shouldFetchFileView,
  defaultPanelState,
  normalizePanelState,
  loadPanelState,
  savePanelState,
  ensureTab,
  activateTab,
  closeTab,
  missingTabKinds,
  selectPreviewFile,
  modeForViewport,
  previewKindForPath,
  diffStatusLabel,
  diffStatusTone,
  buildDiffRows,
  buildLineRows,
  markdownForPreview,
  resolveRelativeHref,
  normalizeRelativePath,
  stripFrontmatter,
} from '../src/web/public/right-panel-model.js';
import { renderMarkdown } from '../src/web/public/markdown.js';

function memoryStorage(initial = null) {
  const map = new Map();
  if (initial !== null) map.set(PANEL_STORAGE_KEY, initial);
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

test('right panel model: width clamp, defaults (closed by default D12), viewport mode', () => {
  assert.equal(PANEL_MIN_WIDTH, 360);
  assert.equal(PANEL_MAX_WIDTH, 480);
  assert.equal(PANEL_DEFAULT_WIDTH, 400);
  assert.equal(clampPanelWidth(100), 360);
  assert.equal(clampPanelWidth(360), 360);
  assert.equal(clampPanelWidth(420), 420);
  assert.equal(clampPanelWidth(480), 480);
  assert.equal(clampPanelWidth(1000), 480);
  assert.equal(clampPanelWidth('440'), 440);
  assert.equal(clampPanelWidth(419.6), 420);
  assert.equal(clampPanelWidth(NaN), 400);
  assert.equal(clampPanelWidth(undefined), 400);
  assert.equal(clampPanelWidth(Infinity), 400);

  const def = defaultPanelState();
  assert.equal(def.open, false, 'panel is closed by default');
  assert.equal(def.width, 400);
  assert.deepEqual(def.tabs.map((t) => t.kind), ['files', 'diff', 'preview', 'transcript']);
  assert.deepEqual(def.tabs.map((t) => t.id), ['files', 'diff', 'preview', 'transcript']);
  assert.equal(def.activeId, 'files');
  assert.equal(def.selectedFile, null);
  assert.deepEqual(TAB_KINDS, ['files', 'diff', 'preview', 'transcript']);
  assert.deepEqual(TAB_LABELS, { files: 'Files', diff: 'Diff', preview: 'Preview', transcript: 'Transcript' });

  assert.equal(modeForViewport(1440), 'inline');
  assert.equal(modeForViewport(1280), 'inline');
  assert.equal(modeForViewport(960), 'inline');
  assert.equal(modeForViewport(959), 'drawer');
  assert.equal(modeForViewport(640), 'drawer');
  assert.equal(modeForViewport(427), 'drawer');
  assert.equal(modeForViewport(NaN), 'inline');
});

test('right panel model: F4-01 preview cache guard, F4-02 showIgnored state, P3 inline width clamp', () => {
  // F4-01: every settled file-view status is cached; only force refetches a settled entry.
  assert.deepEqual(FILE_VIEW_STATUSES, ['loading', 'ready', 'placeholder', 'error']);
  assert.equal(shouldFetchFileView(null), true, 'no cache entry -> fetch');
  assert.equal(shouldFetchFileView(undefined), true);
  assert.equal(shouldFetchFileView({ status: 'bogus' }), true, 'unknown status is not trusted');
  for (const status of ['ready', 'placeholder', 'error']) {
    assert.equal(shouldFetchFileView({ status }), false, `${status} must not auto-refetch`);
    assert.equal(shouldFetchFileView({ status }, { force: true }), true, `force allows one explicit retry from ${status}`);
  }
  assert.equal(shouldFetchFileView({ status: 'loading' }), false, 'in-flight guard');
  assert.equal(shouldFetchFileView({ status: 'loading' }, { force: true }), false, 'in-flight guard wins even with force');
  // Simulated F4-01 loop: 415 sets placeholder, the next render's guard stops the request.
  let entry = null;
  let requests = 0;
  for (let render = 0; render < 100; render += 1) {
    if (shouldFetchFileView(entry)) {
      requests += 1;
      entry = { status: 'placeholder' };
    }
  }
  assert.equal(requests, 1);
  // Explicit retry from placeholder fetches again once.
  if (shouldFetchFileView(entry, { force: true })) requests += 1;
  assert.equal(requests, 2);

  // F4-02: Show ignored (.gitignore) defaults off, normalizes strictly and persists per session.
  const def = defaultPanelState();
  assert.equal(def.showIgnored, false);
  assert.equal(normalizePanelState(null).showIgnored, false);
  assert.equal(normalizePanelState({ showIgnored: 'yes' }).showIgnored, false);
  assert.equal(normalizePanelState({ showIgnored: true }).showIgnored, true);
  const storage = memoryStorage();
  const on = defaultPanelState();
  on.open = true;
  on.showIgnored = true;
  on.selectedFile = 'ignored-secret.env';
  savePanelState(storage, 'ses_ignored', on);
  const loaded = loadPanelState(storage, 'ses_ignored');
  assert.equal(loaded.showIgnored, true);
  assert.equal(loaded.selectedFile, 'ignored-secret.env');
  assert.equal(loadPanelState(storage, 'ses_other').showIgnored, false);
  // Legacy stored state without the field falls back to off.
  const legacy = memoryStorage(JSON.stringify({ ses_old: { v: 1, open: true, width: 400 } }));
  assert.equal(loadPanelState(legacy, 'ses_old').showIgnored, false);
  assert.ok(PREVIEW_COPY.ignored.includes('ignored by .gitignore'));
  assert.ok(PREVIEW_COPY.ignored.includes('Show ignored (.gitignore)'));

  // P3: live resize clamp — preferred width capped to available inline width within 360–480.
  assert.equal(effectiveInlineWidth(462, 480), 462, 'wide viewport keeps remembered width');
  assert.equal(effectiveInlineWidth(462, 360), 360, '960px viewport clamps to the 360 minimum');
  assert.equal(effectiveInlineWidth(400, 420), 400);
  assert.equal(effectiveInlineWidth(1000, 600), 480, 'never above 480');
  assert.equal(effectiveInlineWidth(100, 600), 360, 'never below 360');
  assert.equal(effectiveInlineWidth(420, 300), 360, 'min wins over center-min rule');
  assert.equal(effectiveInlineWidth(NaN, 480), 400);
  assert.equal(effectiveInlineWidth(440, NaN), 400, 'invalid cap falls back to the default width');
});

test('right panel model: state normalization rejects bad values', () => {
  const empty = normalizePanelState(null);
  assert.deepEqual(empty, defaultPanelState());
  assert.equal(normalizePanelState('nope').open, false);
  assert.equal(normalizePanelState([]).open, false);

  const raw = normalizePanelState({
    open: 'yes',
    width: 9999,
    tabs: [
      { id: 'diff', kind: 'diff' },
      { id: 'diff2', kind: 'diff' },
      { id: 'bogus', kind: 'bogus' },
      { id: 'files', kind: 'files' },
      'preview',
      null,
    ],
    activeId: 'bogus',
    selectedFile: '../outside/secret.txt',
    mdSource: true,
    wrapLines: 1,
    filesFilter: 'x'.repeat(500),
    diffScope: { scope: 'turn', runId: 'bad id!' },
  });
  assert.equal(raw.open, false);
  assert.equal(raw.width, 480);
  assert.deepEqual(raw.tabs.map((t) => t.kind), ['diff', 'files', 'preview']);
  assert.equal(raw.activeId, 'diff');
  assert.equal(raw.selectedFile, null);
  assert.equal(raw.mdSource, true);
  assert.equal(raw.wrapLines, false);
  assert.equal(raw.filesFilter.length, 200);
  assert.deepEqual(raw.diffScope, { scope: 'session', runId: null });

  const withFile = normalizePanelState({
    open: true,
    width: 440,
    activeId: 'diff',
    selectedFile: 'docs/guide.md',
    diffScope: { scope: 'turn', runId: 'run_20261231_abc' },
  });
  assert.equal(withFile.open, true);
  assert.equal(withFile.width, 440);
  assert.equal(withFile.activeId, 'diff');
  assert.equal(withFile.selectedFile, 'docs/guide.md');
  assert.deepEqual(withFile.diffScope, { scope: 'turn', runId: 'run_20261231_abc' });

  const emptyTabs = normalizePanelState({ tabs: [], activeId: 'files' });
  assert.deepEqual(emptyTabs.tabs, []);
  assert.equal(emptyTabs.activeId, null, 'all tabs closed is preserved (not reset to defaults)');
});

test('right panel model: per-session persistence (open state, active tab, selected file, width)', () => {
  const storage = memoryStorage();
  const a = defaultPanelState();
  a.open = true;
  a.width = 448;
  a.activeId = 'preview';
  a.selectedFile = 'README.md';
  a.mdSource = true;
  a.filesFilter = 'src/';
  a.diffScope = { scope: 'turn', runId: 'run_1' };
  assert.equal(savePanelState(storage, 'ses_a', a), true);

  const b = defaultPanelState();
  b.open = false;
  b.activeId = 'diff';
  assert.equal(savePanelState(storage, 'ses_b', b), true);

  const loadedA = loadPanelState(storage, 'ses_a');
  assert.equal(loadedA.open, true);
  assert.equal(loadedA.width, 448);
  assert.equal(loadedA.activeId, 'preview');
  assert.equal(loadedA.selectedFile, 'README.md');
  assert.equal(loadedA.mdSource, true);
  assert.equal(loadedA.filesFilter, 'src/');
  assert.deepEqual(loadedA.diffScope, { scope: 'turn', runId: 'run_1' });

  const loadedB = loadPanelState(storage, 'ses_b');
  assert.equal(loadedB.open, false);
  assert.equal(loadedB.activeId, 'diff');
  assert.equal(loadedB.selectedFile, null);

  // Unknown session -> default closed state, not another session's state.
  const fresh = loadPanelState(storage, 'ses_new');
  assert.equal(fresh.open, false);
  assert.equal(fresh.width, 400);
  assert.equal(fresh.activeId, 'files');
  assert.equal(fresh.selectedFile, null);

  // Corrupt / unavailable storage never throws.
  assert.equal(loadPanelState(memoryStorage('{not json'), 'ses_a').open, false);
  assert.equal(loadPanelState(memoryStorage('[]'), 'ses_a').open, false);
  const throwing = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('denied');
    },
  };
  assert.equal(loadPanelState(throwing, 'ses_a').open, false);
  assert.equal(savePanelState(throwing, 'ses_a', a), false);
  assert.equal(savePanelState(storage, '', a), false);

  // Store stays bounded.
  const big = memoryStorage();
  for (let i = 0; i < 130; i += 1) savePanelState(big, `ses_${i}`, defaultPanelState());
  const stored = JSON.parse(big.getItem(PANEL_STORAGE_KEY));
  assert.equal(Object.keys(stored).length, 100);
});

test('right panel model: tab operations (add/close/activate, single instance per kind, file selection)', () => {
  const state = defaultPanelState();
  assert.deepEqual(missingTabKinds(state), []);
  assert.equal(ensureTab(state, 'files'), 'files');
  assert.equal(state.tabs.length, 4);

  // Close the active tab -> neighbor becomes active; closing all leaves null.
  assert.equal(closeTab(state, 'files'), 'diff');
  assert.equal(state.activeId, 'diff');
  assert.deepEqual(state.tabs.map((t) => t.kind), ['diff', 'preview', 'transcript']);
  assert.deepEqual(missingTabKinds(state), ['files']);
  assert.equal(ensureTab(state, 'files'), 'files');
  assert.equal(state.tabs.length, 4, 're-adding an existing kind does not duplicate');
  assert.equal(ensureTab(state, 'nope'), null);

  assert.equal(activateTab(state, 'preview'), 'preview');
  assert.equal(activateTab(state, 'missing'), 'preview');

  closeTab(state, 'diff');
  closeTab(state, 'preview');
  closeTab(state, 'transcript');
  const last = closeTab(state, 'files');
  assert.equal(last, null);
  assert.deepEqual(state.tabs, []);
  assert.equal(state.activeId, null);

  // Selecting a file adds + activates Preview and resets Markdown source mode.
  const s2 = defaultPanelState();
  s2.mdSource = true;
  s2.activeId = 'files';
  assert.equal(selectPreviewFile(s2, './README.md'), null, 'dot segment rejected');
  assert.equal(selectPreviewFile(s2, '../secret.txt'), null);
  assert.equal(selectPreviewFile(s2, 'docs/guide.md'), 'docs/guide.md');
  assert.equal(s2.selectedFile, 'docs/guide.md');
  assert.equal(s2.activeId, 'preview');
  assert.equal(s2.mdSource, false);
  closeTab(s2, 'preview');
  assert.equal(ensureTab(s2, 'preview'), 'preview');
  selectPreviewFile(s2, 'src/app.js');
  assert.equal(s2.selectedFile, 'src/app.js');
  assert.equal(s2.activeId, 'preview');

  // Tab cap (12) is enforced if tabs were ever more than the four defaults.
  const many = { tabs: [], activeId: null };
  for (const kind of TAB_KINDS) ensureTab(many, kind);
  assert.equal(many.tabs.length, 4);
});

test('right panel model: diff rows and line rows', () => {
  const rows = buildDiffRows([
    {
      header: '@@ -1,3 +1,4 @@ function demo',
      lines: [
        { type: 'context', oldNo: 1, newNo: 1, text: 'line1' },
        { type: 'del', oldNo: 2, newNo: null, text: 'old line' },
        { type: 'add', oldNo: null, newNo: 2, text: 'new line' },
        { type: 'add', oldNo: null, newNo: 3, text: '' },
      ],
    },
    {
      header: '@@ -10,1 +11,1 @@ tail',
      lines: [{ type: 'context', oldNo: 10, newNo: 11, text: 'tail' }],
    },
  ]);
  assert.equal(rows.length, 7);
  assert.deepEqual(rows[0], { kind: 'hunk', text: '@@ -1,3 +1,4 @@ function demo', className: 'dl hunk' });
  assert.deepEqual(rows[1], { kind: 'ctx', oldNo: 1, newNo: 1, num: 1, sign: ' ', text: 'line1', className: 'dl ctx' });
  assert.deepEqual(rows[2], { kind: 'del', oldNo: 2, newNo: null, num: 2, sign: '−', text: 'old line', className: 'dl del' });
  assert.deepEqual(rows[3], { kind: 'add', oldNo: null, newNo: 2, num: 2, sign: '+', text: 'new line', className: 'dl add' });
  assert.equal(rows[4].num, 3);
  assert.equal(rows[4].text, '');
  assert.equal(rows[5].kind, 'hunk');
  assert.deepEqual(buildDiffRows(null), []);
  assert.deepEqual(buildDiffRows([null, { lines: [null] }]), []);

  const lines = buildLineRows('a\nb\nc\n', 2);
  assert.deepEqual(lines.lines, ['a', 'b']);
  assert.equal(lines.total, 3);
  assert.equal(lines.omitted, 1);
  assert.deepEqual(buildLineRows('', 5), { lines: [], total: 0, omitted: 0 });
  assert.deepEqual(buildLineRows(null, 5), { lines: [], total: 0, omitted: 0 });
  assert.deepEqual(buildLineRows('one\ntwo', 5), { lines: ['one', 'two'], total: 2, omitted: 0 });
  assert.deepEqual(buildLineRows('a\n\n', 5), { lines: ['a', ''], total: 2, omitted: 0 });

  assert.equal(previewKindForPath('README.md'), 'markdown');
  assert.equal(previewKindForPath('docs/NOTES.Markdown'), 'markdown');
  assert.equal(previewKindForPath('assets/arch.png'), 'image');
  assert.equal(previewKindForPath('assets/logo.svg'), 'image');
  assert.equal(previewKindForPath('docs/diagram.PDF'), 'image');
  assert.equal(previewKindForPath('src/app.js'), 'text');
  assert.equal(previewKindForPath('LICENSE'), 'text');

  assert.equal(diffStatusLabel('added'), 'Added');
  assert.equal(diffStatusLabel('deleted'), 'Deleted');
  assert.equal(diffStatusLabel('renamed'), 'Renamed');
  assert.equal(diffStatusLabel('modified'), 'Modified');
  assert.equal(diffStatusLabel(undefined), 'Modified');
  assert.equal(diffStatusTone('added'), 'added');
  assert.equal(diffStatusTone('deleted'), 'deleted');
  assert.equal(diffStatusTone('renamed'), 'modified');
  assert.equal(diffStatusTone(undefined), 'modified');
});

test('right panel path utils: relative path matrix', () => {
  for (const ok of ['README.md', 'src/app.js', 'a/b/c.txt', 'dir with space/file.md', 'archive.tar.gz', '.env']) {
    const res = normalizeRelativePath(ok);
    assert.equal(res.ok, true, `${ok} should be valid`);
    assert.equal(res.path, ok);
  }
  const bad = [
    '',
    '   ',
    null,
    undefined,
    42,
    '../secret.txt',
    '..\\secret.txt',
    'a/../b',
    'a/./b',
    './README.md',
    '/etc/passwd',
    'C:\\Windows\\win.ini',
    'C:/Windows/win.ini',
    'C:secret.txt',
    '\\\\server\\share\\x',
    '//server/share/x',
    'a//b',
    'a\u0000b',
    'a\nb',
    'a:b',
    'src/app.js:ads',
    '%2e%2e/x',
    '%2Fetc',
    'a%5cb',
    'x'.repeat(5000),
  ];
  for (const input of bad) {
    const res = normalizeRelativePath(input);
    assert.equal(res.ok, false, `${String(input).slice(0, 30)} should be rejected`);
    assert.equal(res.code, 'INVALID_PATH');
    assert.equal(typeof res.message, 'string');
  }
});

test('right panel Markdown preview: frontmatter stripped, images replaced, HTML escaped, links routed', () => {
  const md = [
    '---',
    'title: Secret frontmatter',
    '---',
    '# Heading',
    '',
    'Text with <script>alert("xss")</script> and <img src=x onerror="alert(1)">.',
    '',
    '![diagram](assets/arch.png)',
    '![remote](https://example.com/remote.png)',
    '',
    '[Guide](docs/guide.md)',
    '[Bad](javascript:alert(1))',
    '',
    '```js',
    'const a = 1 < 2;',
    '```',
    '',
  ].join('\n');

  assert.equal(stripFrontmatter('no frontmatter\n'), 'no frontmatter\n');
  assert.equal(stripFrontmatter('---\ntitle: x\n---\n# H\n'), '# H\n');
  assert.ok(!stripFrontmatter(md).includes('Secret frontmatter'));

  const prepared = markdownForPreview(md);
  assert.ok(!prepared.includes('Secret frontmatter'));
  assert.ok(prepared.includes('Image not shown in preview:'));
  assert.ok(prepared.includes('assets/arch'));
  assert.ok(!prepared.includes('![diagram]'));

  const html = renderMarkdown(prepared);
  assert.ok(!html.includes('<script'), 'raw script must be escaped');
  assert.ok(html.includes('&lt;script&gt;'), 'script text is escaped');
  assert.ok(!html.includes('<img'), 'no img element is emitted for image references');
  assert.ok(!html.includes('onerror="'), 'event handler attributes never appear unescaped');
  assert.ok(html.includes('Image not shown in preview: assets/arch.png'));
  assert.ok(html.includes('Image not shown in preview: https://example.com/remote.png'));
  assert.ok(html.includes('<h1'), 'headings use the shared Markdown renderer');
  assert.ok(html.includes('docs/guide.md'));
  assert.ok(!/href="javascript:/i.test(html), 'unsafe link schemes are dropped');
  assert.ok(html.includes('&lt; 2'), 'code content is escaped');

  // Image with underscores in the path stays literal (not parsed as emphasis).
  const underscoreHtml = renderMarkdown(markdownForPreview('![x](assets/my_arch_v2.png)'));
  assert.ok(underscoreHtml.includes('Image not shown in preview: assets/my_arch_v2.png'));
  assert.ok(!underscoreHtml.includes('<em>'));

  // Relative link resolution.
  assert.deepEqual(resolveRelativeHref('README.md', 'docs/guide.md'), { ok: true, path: 'docs/guide.md' });
  assert.deepEqual(resolveRelativeHref('docs/a.md', '../README.md'), { ok: true, path: 'README.md' });
  assert.deepEqual(resolveRelativeHref('docs/a.md', './sub/b.md#section'), { ok: true, path: 'docs/sub/b.md' });
  assert.deepEqual(resolveRelativeHref('docs/a.md', '../../outside.md'), { ok: false, kind: 'outside' });
  assert.deepEqual(resolveRelativeHref('docs/a.md', '/etc/passwd'), { ok: false, kind: 'outside' });
  assert.deepEqual(resolveRelativeHref('README.md', 'https://example.com'), { ok: false, kind: 'external' });
  assert.deepEqual(resolveRelativeHref('README.md', 'mailto:a@b.c'), { ok: false, kind: 'external' });
  assert.deepEqual(resolveRelativeHref('README.md', '#top'), { ok: false, kind: 'anchor' });
  assert.deepEqual(resolveRelativeHref('README.md', '%E0%A4%A'), { ok: false, kind: 'invalid' });

  // Copy strings required by the brief / spec.
  assert.equal(PREVIEW_COPY.binary, 'Binary/image preview is not available in this version.');
  assert.equal(PREVIEW_COPY.tooLarge, 'This file is too large to preview (max 1 MB).');
  assert.equal(PREVIEW_COPY.noChanges, 'No changes yet in this session.');
  assert.equal(
    PREVIEW_COPY.manifestNote,
    'This directory is not a git repository: there is no unified diff; the file list and hashes are shown below.',
  );
  assert.ok(PREVIEW_COPY.transcriptNote.includes('Recorded session events only. This is not the model’s full context'));
});
