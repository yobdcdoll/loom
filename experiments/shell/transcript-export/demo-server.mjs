#!/usr/bin/env node
/**
 * Demo server for transcript-export evidence: real LOOM web server + real
 * public assets + synthetic transcript fixture + a fake slow adapter used for
 * the Running-row / ARIA checks. No real Claude/Codex calls.
 *
 * Prints one line `LOOM_DEMO_READY {json}` when ready and stays alive until
 * SIGINT/SIGTERM. All temporary data is removed on exit.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWebServer } from '../../../src/web/server.js';
import { FIXTURE, writeTranscriptFixture } from '../../../test/_transcript-fixture.js';

export const LONG_MODEL_VALUE = 'claude-sonnet-4-5-20250929-extended-context-preview';
export const LONG_MODEL_DISPLAY = 'Claude Sonnet 4.5 Extended Context Preview (experimental)';

function makeSlowAdapter() {
  const models = [
    { value: null, displayName: 'Default model', isDefault: true },
    { value: LONG_MODEL_VALUE, displayName: LONG_MODEL_DISPLAY },
    { value: 'sonnet', displayName: 'Sonnet' },
  ];
  return {
    id: 'claude-code',
    displayName: 'Claude Code',
    permissionProfiles: {
      default: { id: 'default', label: 'Edit files and run commands', description: 'd', isSandbox: false },
    },
    models,
    modelsSource: 'fallback',
    detect: () => ({ available: true, version: '2.1.0' }),
    async runSession(opts) {
      const sid = opts.resume || opts.sessionId;
      opts.onSpawn?.({ pid: 24680, command: 'fake-claude' });
      opts.onEvent({ type: 'agent.session', payload: { sessionId: sid } });
      const activity = /\[\[activity:([a-z_]+)(?::([^\]]+))?\]\]/.exec(String(opts.goal ?? ''));
      if (activity) {
        opts.onEvent({
          type: 'agent.activity',
          payload: {
            kind: activity[1] === 'message' ? 'message' : activity[1],
            summary: activity[2] || 'Working',
            detail: { text: activity[2] || 'Working' },
          },
        });
      }
      await new Promise((resolve) => {
        if (opts.signal?.aborted) return resolve();
        opts.signal?.addEventListener('abort', resolve, { once: true });
      });
      return {
        status: opts.signal?.aborted ? 'cancelled' : 'failed',
        isError: false,
        finalText: null,
        exitCode: null,
        sessionId: sid,
        spawned: true,
        pid: 24680,
      };
    },
  };
}

async function main() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-transcript-demo-'));
  const dataDir = path.join(tempRoot, 'data');
  const projectRoot = path.join(tempRoot, 'projects');
  fs.mkdirSync(projectRoot, { recursive: true });
  writeTranscriptFixture(dataDir);

  const adapter = makeSlowAdapter();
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
    `LOOM_DEMO_READY ${JSON.stringify({ url: base, dataDir, projectRoot, sessionId: FIXTURE.sessionId, longModel: LONG_MODEL_VALUE, longModelDisplay: LONG_MODEL_DISPLAY })}\n`,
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
