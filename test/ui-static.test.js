import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('shell UI static assets: required S6 shell surfaces exist and retired verify/budget UI is gone', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');
  const markdown = read('src/web/public/markdown.js');

  // Two-column shell surfaces (sidebar tree, project overview, session page, standalone run, unassigned).
  for (const id of [
    'add-project-form',
    'project-list',
    'unassigned-btn',
    'view-no-project',
    'view-project',
    'overview-new-session-btn',
    'legacy-runs-box',
    'view-new-session',
    'run-form',
    'goal',
    'agent-list',
    'permission-list',
    'advanced-permissions',
    'view-session',
    'session-title-input',
    'session-title-edit',
    'session-stop-btn',
    'session-turns',
    'session-composer',
    'turn-form',
    'turn-goal',
    'turn-send-btn',
    'view-unassigned',
    'view-run',
    'stop-btn',
    'result',
    'result-title',
    'result-meta',
    'outside-note',
    'result-actions',
    'diff-box',
    'diff-files',
    'commands-box',
    'commands-list',
    'timeline',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html should contain id="${id}"`);
  }

  // Retired prototype controls must not return: no verify command input, no budget inputs, no plan card.
  for (const forbiddenId of ['verify', 'max-steps', 'max-ms']) {
    assert.ok(!new RegExp(`id="${forbiddenId}"`).test(html), `index.html must not contain id="${forbiddenId}"`);
  }
  for (const word of ['验证命令', '验证通过', '验证未通过', '验证面板', '复跑验证', '预算', '步数上限', '时间上限', '自动计划', '计划卡', '自动重试']) {
    assert.ok(!html.includes(word), `index.html UI copy must not contain "${word}"`);
    assert.ok(!app.includes(word), `app.js UI copy must not contain "${word}"`);
  }

  // The app talks to the thin-shell + session API only.
  for (const endpoint of [
    '/api/projects',
    '/api/agents',
    '/api/runs',
    '/api/sessions',
    '/sessions',
    '/turns',
    '/events',
    '/cancel',
    '/patch',
    '/actions',
  ]) {
    assert.ok(app.includes(endpoint), `app.js should call ${endpoint}`);
  }
  for (const fnName of [
    'exportPatch',
    'copyPatch',
    'markDone',
    'stopRun',
    'renderCommands',
    'renderDiff',
    'renderLegacyRun',
    'startNewTask',
    'startNewSession',
    'openSession',
    'submitTurn',
    'renderProjectTree',
    'setMarkdown',
  ]) {
    assert.ok(app.includes(`function ${fnName}`) || new RegExp(`(const|let|var)\\s+${fnName}\\b`).test(app), `app.js should define ${fnName}`);
  }
  assert.ok(app.includes('EventSource'));
  assert.ok(app.includes('full-access'));
  assert.ok(app.includes("from './markdown.js'"), 'app.js should import the shared markdown module');
  assert.ok(app.includes('data-md-copy'), 'app.js should wire markdown code copy buttons');

  // Markdown module: ES module shared with node:test, no dependencies.
  assert.ok(markdown.includes('export function renderMarkdown'));
  assert.ok(markdown.includes('target="_blank"'));
  assert.ok(markdown.includes('rel="noopener"'));
  assert.ok(markdown.includes('escapeHtml'));
  assert.ok(!/from ['"](?!\.)/.test(markdown), 'markdown.js must not import external packages');

  // Sidebar tree + localStorage + scroll.
  assert.ok(app.includes('baton.expandedProjects'));
  assert.ok(app.includes('localStorage'));
  assert.ok(css.includes('.tree-session'));
  assert.ok(css.includes('.turn-card'));
  assert.ok(css.includes('.md-body'));

  // Accessibility / layout basics.
  assert.ok(css.includes(':focus-visible'));
  assert.ok(css.includes('max-height'));
  assert.ok(css.includes('@media (max-width: 760px)'));
  assert.ok(css.includes('overflow-y: auto'));
});

test('shell trial launcher + docs are for the multi-session shell build (serve, no provider flag, no verification step)', () => {
  const launcher = read('scripts/start-baton.mjs');
  const cmd = read('start-baton.cmd');
  const ps1 = read('start-baton.ps1');
  const envExample = read('.env.example');
  const doc = read('docs/architecture/boss-trial.md');

  assert.ok(launcher.includes("'serve'"));
  assert.ok(launcher.includes("'--port'"));
  assert.ok(launcher.includes("'--data-dir'"));
  assert.ok(launcher.includes('--no-open'));
  assert.ok(!launcher.includes("'--provider'"), 'shell launcher must not pass the retired --provider flag');
  assert.ok(launcher.includes('/api/health'));
  assert.ok(launcher.includes('/api/agents'));
  assert.ok(launcher.includes('baton-trial'));
  assert.ok(launcher.includes('.baton'));
  assert.ok(!/console\.(log|error)\([^)]*process\.env/.test(launcher), 'launcher must not print env values');

  assert.ok(cmd.includes('scripts/start-baton.mjs'));
  assert.ok(ps1.includes('scripts\\start-baton.mjs'));
  assert.ok(envExample.includes('ANTHROPIC_BASE_URL'));
  assert.ok(envExample.includes('.gitignore'));

  for (const phrase of [
    '添加项目',
    '新建会话',
    '默认权限档',
    '导出 patch',
    '未归属 / 旧原型',
    '旧原型',
    '已知限制',
    '不设步数/时间预算',
    '不做独立验证',
    '多轮会话',
    '继续这个会话',
    '续聊',
    'Markdown',
    '左侧',
  ]) {
    assert.ok(doc.includes(phrase), `boss-trial.md should mention "${phrase}"`);
  }
});
