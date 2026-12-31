#!/usr/bin/env node
/**
 * Demo server for right-panel evidence (issue #8 slice 4).
 *
 * Real LOOM web server + real public assets + a synthetic session fixture and
 * a temporary project directory with text, Markdown, image and oversized files.
 * No real Claude/Codex calls are made.
 *
 * Prints one line `LOOM_DEMO_READY {json}` when ready and stays alive until
 * SIGINT/SIGTERM. Temporary data is removed on exit.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWebServer } from '../../../src/web/server.js';

export const DEMO = Object.freeze({
  projectId: 'prj_rightpanel_demo',
  projectName: 'Right Panel Demo',
  sessionId: 'ses_20261231140000_rpdemo1',
  sessionTitle: 'Polish the right panel demo',
  claudeSessionId: '22222222-2222-4222-8222-222222222222',
  runId: 'run_20261231140001_demo0001',
});

const T0 = Date.parse('2026-12-31T14:00:00.000Z');
const at = (seconds) => new Date(T0 + seconds * 1000).toISOString();

function envelope(runId, seq, type, payload, seconds) {
  return { v: 1, seq, ts: at(seconds), runId, type, payload };
}

const PATCH_TEXT = [
  'diff --git a/src/app.js b/src/app.js',
  'index 1111111..2222222 100644',
  '--- a/src/app.js',
  '+++ b/src/app.js',
  '@@ -1,6 +1,8 @@ import { demo } from "./demo.js";',
  ' const RE = /\\s+/g;',
  ' export function slugify(input) {',
  '-  return String(input).trim().replace(RE, "-");',
  '+  // Normalize whitespace and keep case consistent.',
  '+  return String(input).trim().replace(RE, "-").toLowerCase();',
  ' }',
  ' ',
  '-export const VERSION = "0.0.1";',
  '+export const VERSION = "0.0.2";',
  'diff --git a/docs/new.md b/docs/new.md',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/docs/new.md',
  '@@ -0,0 +1,5 @@',
  '+# New guide page',
  '+',
  '+This page was added during the session.',
  '+',
  '+![Diagram](assets/arch.png)',
  'diff --git a/assets/arch.png b/assets/arch.png',
  'new file mode 100644',
  'Binary files /dev/null and b/assets/arch.png differ',
  '',
].join('\n');

const README_MD = `---
title: Right Panel Demo
---

# Right Panel Demo

This project exists to exercise the **right tool panel**: Files, Diff, Preview and Transcript.

## What you can open

- \`README.md\` (this file) — rendered Markdown with a **Rendered | Source** toggle
- \`docs/guide.md\` — a relative Markdown link target
- \`src/app.js\` — plain mono text, no syntax highlighting (D15)
- \`assets/arch.png\` — binary/image placeholder, never rendered

| Panel tab | Purpose |
| --- | --- |
| Files | Bounded project file list |
| Diff | Changes in this session with line-level highlight |

![Architecture diagram](assets/arch.png)

[Open the guide](docs/guide.md)

\`\`\`js
export function slugify(input) {
  return String(input).trim().replace(/\\s+/g, '-');
}
\`\`\`

<script>alert('raw HTML must stay escaped')</script>
`;

const GUIDE_MD = `# Guide

A small Markdown file used to verify relative links inside the Preview tab.

![Diagram](assets/arch.png)

Back to [README](../README.md).
`;

const NEW_MD = `# New guide page

This page was added during the session.

![Diagram](assets/arch.png)
`;

const APP_JS = `import { demo } from "./demo.js";

const RE = /\\s+/g;
export function slugify(input) {
  // Normalize whitespace and keep case consistent.
  return String(input).trim().replace(RE, "-").toLowerCase();
}

export const VERSION = "0.0.2";
`;

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function buildEvents(projectDir) {
  const runId = DEMO.runId;
  const sid = DEMO.claudeSessionId;
  const goal = 'Polish the right panel demo: update slugify and add docs';
  return [
    envelope(
      runId,
      1,
      'run.queued',
      {
        task: { goal, agent: { id: 'claude-code', model: 'sonnet' }, permission: 'default' },
        workspace: { dir: projectDir },
        origin: 'web',
        projectId: DEMO.projectId,
        sessionId: DEMO.sessionId,
        turnIndex: 1,
        model: 'sonnet',
      },
      0,
    ),
    envelope(runId, 2, 'run.started', {}, 1),
    envelope(runId, 3, 'agent.launched', { agent: { id: 'claude-code', version: '2.1.0' }, permission: 'default' }, 1),
    envelope(runId, 4, 'agent.session', { sessionId: sid, model: 'claude-sonnet-4-5' }, 2),
    envelope(
      runId,
      5,
      'agent.activity',
      {
        kind: 'message',
        summary: 'Reading the README and updating slugify',
        detail: { text: 'I will inspect `docs/guide.md`, update `src/app.js` and add `docs/new.md`.' },
      },
      3,
    ),
    envelope(
      runId,
      6,
      'agent.activity',
      {
        kind: 'tool_use',
        summary: 'Read docs/guide.md',
        detail: { name: 'Read', inputSummary: 'docs/guide.md', toolUseId: 'toolu_read_1' },
      },
      4,
    ),
    envelope(
      runId,
      7,
      'agent.activity',
      {
        kind: 'tool_result',
        summary: 'Read ok',
        detail: { name: 'Read', ok: true, outputSummary: '# Guide ...', toolUseId: 'toolu_read_1' },
      },
      5,
    ),
    envelope(
      runId,
      8,
      'agent.activity',
      {
        kind: 'file_edit',
        summary: 'Edit src/app.js',
        detail: { tool: 'Edit', path: 'src/app.js', inputSummary: 'normalize whitespace', toolUseId: 'toolu_edit_1' },
      },
      6,
    ),
    envelope(
      runId,
      9,
      'agent.activity',
      {
        kind: 'tool_result',
        summary: 'Edit ok',
        detail: { name: 'Edit', ok: true, outputSummary: 'ok', toolUseId: 'toolu_edit_1' },
      },
      7,
    ),
    envelope(
      runId,
      10,
      'agent.activity',
      {
        kind: 'command',
        summary: 'npm test',
        detail: { command: 'npm test', exitCode: 0, ok: true, output: '9 passing', toolUseId: 'toolu_cmd_1' },
      },
      8,
    ),
    envelope(
      runId,
      11,
      'agent.activity',
      {
        kind: 'status',
        summary: 'result: success',
        detail: { subtype: 'success', isError: false, finalText: 'Updated `src/app.js` and added `docs/new.md`. All tests pass.', usage: { input_tokens: 900, output_tokens: 200 } },
      },
      9,
    ),
    envelope(
      runId,
      12,
      'workspace.changed',
      {
        files: [
          { path: 'src/app.js', change: 'modified', sha256Before: 'b'.repeat(64), sha256After: 'c'.repeat(64) },
          { path: 'docs/new.md', change: 'added', sha256Before: null, sha256After: 'd'.repeat(64) },
          { path: 'assets/arch.png', change: 'added', sha256Before: null, sha256After: 'e'.repeat(64) },
        ],
        patchSha256: 'f'.repeat(64),
        headBefore: null,
        headAfter: null,
      },
      10,
    ),
    envelope(runId, 13, 'run.finished', { finalText: 'Updated `src/app.js` and added `docs/new.md`. All tests pass.', exitCode: 0 }, 11),
  ];
}

function writeDemoFixture(tempRoot) {
  const projectDir = path.join(tempRoot, 'demo-project');
  const outsideDir = path.join(tempRoot, 'outside');
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, '.git'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'node_modules', 'demo-pkg'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'secret'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'sub', 'tmp'), { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'OUTSIDE_SECRET_DO_NOT_SHOW\n', 'utf8');

  fs.writeFileSync(path.join(projectDir, 'README.md'), README_MD, 'utf8');
  fs.writeFileSync(path.join(projectDir, 'docs', 'guide.md'), GUIDE_MD, 'utf8');
  fs.writeFileSync(path.join(projectDir, 'docs', 'new.md'), NEW_MD, 'utf8');
  fs.writeFileSync(path.join(projectDir, 'src', 'app.js'), APP_JS, 'utf8');
  fs.writeFileSync(path.join(projectDir, 'src', 'large.txt'), 'a'.repeat(1024 * 1024 + 16), 'utf8');
  fs.writeFileSync(
    path.join(projectDir, 'assets', 'arch.png'),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
  );
  fs.writeFileSync(path.join(projectDir, 'notes.txt'), 'demo notes\n', 'utf8');
  // F4-01 fixtures: non-image extensions that hit the 415 BINARY_FILE path.
  fs.writeFileSync(path.join(projectDir, 'binary-nul.bin'), Buffer.from([0x61, 0x00, 0x62, 0x00, 0x63]));
  fs.writeFileSync(path.join(projectDir, 'bad-utf8.bin'), Buffer.from([0xff, 0xfe, 0xfd, 0x80, 0x61]));
  // F4-02 fixtures: root .gitignore + ignored sensitive files.
  fs.writeFileSync(
    path.join(projectDir, '.gitignore'),
    ['# Demo ignore rules', 'ignored-secret.env', '*.log', '!keep.log', 'secret/', '**/tmp/**', ''].join('\n'),
    'utf8',
  );
  fs.writeFileSync(path.join(projectDir, 'ignored-secret.env'), 'IGNORED_SECRET_DEMO=s3cr3t-demo-value\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'app.log'), 'demo log line\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'keep.log'), 'keep log line\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'secret', 'token.txt'), 'secret token\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'sub', 'tmp', 'cache.txt'), 'cache\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, '.git', 'config'), '[core]\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'node_modules', 'demo-pkg', 'index.js'), 'module.exports = 1;\n', 'utf8');
  try {
    fs.symlinkSync(outsideDir, path.join(projectDir, 'escape-link'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    /* junction/symlink not available on this machine; API tests cover the case */
  }

  const dataDir = path.join(tempRoot, 'data');
  writeJson(path.join(dataDir, 'projects.json'), {
    version: 1,
    projects: [
      {
        id: DEMO.projectId,
        name: DEMO.projectName,
        dir: projectDir,
        defaultAgent: 'claude-code',
        createdAt: at(0),
        updatedAt: at(0),
      },
    ],
  });
  writeJson(path.join(dataDir, 'sessions.json'), {
    version: 1,
    sessions: [
      {
        id: DEMO.sessionId,
        projectId: DEMO.projectId,
        title: DEMO.sessionTitle,
        agent: 'claude-code',
        permission: 'default',
        model: 'sonnet',
        claudeSessionId: DEMO.claudeSessionId,
        createdAt: at(0),
        updatedAt: at(11),
        turnCount: 1,
        lastStatus: 'succeeded',
        runs: [DEMO.runId],
      },
    ],
  });
  const runDir = path.join(dataDir, 'runs', DEMO.runId);
  fs.mkdirSync(runDir, { recursive: true });
  const events = buildEvents(projectDir);
  fs.writeFileSync(path.join(runDir, 'events.jsonl'), `${events.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');
  writeJson(path.join(runDir, 'meta.json'), {
    runId: DEMO.runId,
    goal: 'Polish the right panel demo: update slugify and add docs',
    projectId: DEMO.projectId,
    sessionId: DEMO.sessionId,
    turnIndex: 1,
    claudeSessionId: DEMO.claudeSessionId,
    agent: { id: 'claude-code', version: '2.1.0', permission: 'default', sessionId: DEMO.claudeSessionId, model: 'claude-sonnet-4-5', requestedModel: 'sonnet' },
    workspace: { dir: projectDir },
    startedAt: at(1),
    endedAt: at(11),
    durationMs: 10000,
    exitCode: 0,
    status: 'succeeded',
  });
  fs.writeFileSync(path.join(runDir, 'workspace.patch'), PATCH_TEXT, 'utf8');
  return { dataDir, projectDir, outsideDir };
}

function makeDemoAdapter() {
  return {
    id: 'claude-code',
    displayName: 'Claude Code',
    permissionProfiles: { default: { id: 'default', label: 'Edit files and run commands', description: 'demo', isSandbox: false } },
    models: [{ value: null, displayName: 'Default model', isDefault: true }],
    modelsSource: 'fallback',
    detect: () => ({ available: true, version: '2.1.0' }),
    capabilities: { supportsFollowup: true, supportsSubagents: true },
    async runSession() {
      return { status: 'failed', isError: false, finalText: null, exitCode: null, sessionId: null, spawned: false };
    },
  };
}

async function main() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-right-panel-demo-'));
  const { dataDir, projectDir, outsideDir } = writeDemoFixture(tempRoot);
  const adapter = makeDemoAdapter();
  const app = createWebServer({
    dataDir,
    agents: {
      listAgents: () => [adapter],
      getAgent: (id) => (id === adapter.id ? adapter : null),
    },
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  process.stdout.write(
    `LOOM_DEMO_READY ${JSON.stringify({
      url: base,
      dataDir,
      projectDir,
      outsideDir,
      sessionId: DEMO.sessionId,
      projectId: DEMO.projectId,
      runId: DEMO.runId,
    })}\n`,
  );

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await app.shutdown();
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  process.stderr.write(`${err?.stack ?? err}\n`);
  process.exit(1);
});
