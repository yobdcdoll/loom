import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('shell UI static assets: required shell surfaces exist and retired verify/budget UI is gone', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');

  // Two-column shell surfaces.
  for (const id of [
    'add-project-form',
    'project-list',
    'unassigned-btn',
    'view-no-project',
    'view-project',
    'view-new-task',
    'view-run',
    'view-unassigned',
    'run-form',
    'goal',
    'agent-list',
    'permission-list',
    'advanced-permissions',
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

  // The app talks to the thin-shell API only.
  for (const endpoint of ['/api/projects', '/api/agents', '/api/runs', '/events', '/cancel', '/patch', '/actions']) {
    assert.ok(app.includes(endpoint), `app.js should call ${endpoint}`);
  }
  for (const fnName of ['exportPatch', 'copyPatch', 'markDone', 'stopRun', 'renderCommands', 'renderDiff', 'renderLegacyRun']) {
    assert.ok(app.includes(`function ${fnName}`), `app.js should define ${fnName}`);
  }
  assert.ok(app.includes('function startNewTask'));
  assert.ok(app.includes('EventSource'));
  assert.ok(app.includes('full-access'));

  // Accessibility / layout basics.
  assert.ok(css.includes(':focus-visible'));
  assert.ok(css.includes('max-height'));
  assert.ok(css.includes('@media (max-width: 760px)'));
  assert.ok(css.includes('overflow-y: auto'));
});

test('shell trial launcher + docs are for the shell build (serve, no provider flag, no verification step)', () => {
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

  for (const phrase of ['添加项目', '新建任务', '默认权限档', '导出 patch', '未归属 / 旧原型', '旧原型', '已知限制', '不设步数/时间预算', '不做独立验证']) {
    assert.ok(doc.includes(phrase), `boss-trial.md should mention "${phrase}"`);
  }
});
