#!/usr/bin/env node
/**
 * LOOM CLI (thin shell, ADR v3)
 *
 *   loom run --goal "<goal>" --dir <project-dir> [options]
 *   loom projects add --dir <project-dir> [--name <name>] [--agent claude-code]
 *   loom projects list
 *   loom replay --file <events.jsonl> [--json]
 *   loom action --run <runId> --type <export_patch|accept_diff|mark_done> [options]
 *   loom actions --run <runId> [--json]
 *   loom serve [--port 3717] [--host 127.0.0.1] [--data-dir .loom]
 *   loom --help
 *
 * Exit codes for `run`: 0 = succeeded, 1 = other terminal states (failed /
 * cancelled), 2 = usage or startup error.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { runTask, DEFAULT_DATA_DIR, resolveDefaultDataDir } from '../src/runner.js';
import { readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { createCallbackTransport, createNdjsonStreamTransport } from '../src/transport.js';
import { performAction, readActions, ACTION_TYPES } from '../src/actions.js';
import { startWebServer } from '../src/web/server.js';
import { addProject, listProjects, ProjectStoreError } from '../src/projects.js';
import { getAgent, DEFAULT_AGENT_ID } from '../src/agents/index.js';

const USAGE = `LOOM CLI (thin shell)

Usage:
  loom run --goal "<goal>" --dir <project-dir> [options]
    --goal <text>             Task goal (required)
    --dir <path>              Project directory (required); agent cwd
    --agent <id>              Agent adapter id [default: ${DEFAULT_AGENT_ID}]
    --permission <profile>    default | full-access         [default: default]
    --model <name>            Optional model override passed to the agent
    --resume <sessionId>      Continue a previous agent session (new run)
    --parent-run-id <id>      Optional parent run id
    --origin <tag>            Run origin tag (default: cli)
    --data-dir <path>         Local data directory for runs/<runId>/ [default: .loom]
    --transport <mode>        human | ndjson (NDJSON events on stdout) [default: human]
    --json                    Print only a single JSON result object

  loom projects add --dir <project-dir> [--name <name>] [--agent <id>] [--data-dir <path>] [--json]
  loom projects list [--data-dir <path>] [--json]

  loom replay --file <events.jsonl> [--json]
    (reads both current logs and legacy prototype v0 logs; legacy logs print legacy: true)

  loom action --run <runId> --type <${ACTION_TYPES.join('|')}>
               [--payload '<json>' | --payload-file <file> | --note '<text>']
               [--actor user] [--data-dir .loom] [--json]
  loom actions --run <runId> [--data-dir .loom] [--json]

  loom serve [--port 3717] [--host 127.0.0.1] [--data-dir .loom]
`;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        out[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          out[key] = true;
        } else {
          out[key] = next;
          i += 1;
        }
      }
    } else {
      out._.push(token);
    }
  }
  return out;
}

class UsageError extends Error {}

function parseIntegerFlag(value, name, { min = 0 } = {}) {
  if (typeof value !== 'string' || !/^-?\d+$/.test(value.trim())) {
    throw new UsageError(`--${name} must be an integer (got ${JSON.stringify(value)})`);
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min) {
    throw new UsageError(`--${name} must be an integer >= ${min} (got ${value})`);
  }
  return n;
}

function truncate(text, max = 180) {
  const s = String(text);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function formatEventLine(event) {
  const payload = truncate(JSON.stringify(event.payload), 400);
  return `#${String(event.seq).padStart(2, '0')} ${event.type.padEnd(22)} ${payload}`;
}

function formatSummary(summary) {
  const lines = [];
  lines.push('── summary ──');
  lines.push(`runId:        ${summary.runId}`);
  const legacyTag = summary.legacy ? ' [legacy prototype v0]' : '';
  lines.push(`status:       ${summary.status}${legacyTag} (stopReason: ${summary.stopReason ?? 'n/a'})`);
  lines.push(`goal:         ${summary.goal}`);
  if (summary.agent) {
    const a = summary.agent;
    const parts = [
      `id=${a.id ?? 'unknown'}`,
      `permission=${a.permission ?? 'n/a'}`,
      a.version ? `version=${a.version}` : null,
      a.sessionId ? `session=${a.sessionId}` : null,
      a.model ? `model=${a.model}` : null,
    ].filter(Boolean);
    lines.push(`agent:        ${parts.join(' ')}`);
  }
  if (summary.provider) lines.push(`provider:     ${summary.provider.name} (${summary.provider.model})`);
  if (summary.workspace?.dir) lines.push(`workspace:    ${summary.workspace.dir}`);
  if (!summary.legacy) {
    lines.push(`activity:     ${summary.activityCount ?? 0} event(s)`);
    if (Array.isArray(summary.commands) && summary.commands.length > 0) {
      lines.push(`commands:     ${summary.commands.length}`);
      for (const cmd of summary.commands.slice(-5)) {
        lines.push(`  - exit=${cmd.exitCode ?? 'n/a'} ${truncate(cmd.command, 120)}`);
      }
    }
  } else {
    lines.push(`steps:        ${summary.stepsStarted ?? 0} started / ${summary.stepsCompleted ?? 0} finished`);
    lines.push(`calls:        llm=${summary.llmCalls ?? 0} tool=${summary.toolCalls ?? 0} verify=${summary.verifyAttempts ?? 0}`);
  }
  const files = Array.isArray(summary.filesChanged) ? summary.filesChanged : [];
  lines.push(`files changed: ${files.length}${files.length ? `: ${files.map((f) => `${f.path} (${f.change})`).join(', ')}` : ''}`);
  if (summary.workspaceChanged?.patchSha256) lines.push(`patchSha256:  ${summary.workspaceChanged.patchSha256}`);
  if (summary.exitCode !== null && summary.exitCode !== undefined) lines.push(`exitCode:     ${summary.exitCode}`);
  if (summary.finalText !== null && summary.finalText !== undefined) lines.push(`finalText:    ${summary.finalText}`);
  if (summary.error !== null) lines.push(`error:        ${JSON.stringify(summary.error)}`);
  if (summary.durationMs !== null && summary.durationMs !== undefined) lines.push(`duration:     ${summary.durationMs}ms`);
  if (summary.clockAnomaly) lines.push('clockAnomaly: true (negative wall-clock duration clamped to 0)');
  return lines.join('\n');
}

function loadJsonObjectFlag(value, name) {
  if (value === undefined) return {};
  if (typeof value !== 'string') throw new UsageError(`--${name} requires a JSON object string`);
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch (err) {
    throw new UsageError(`--${name} is not valid JSON: ${err.message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UsageError(`--${name} must be a JSON object`);
  }
  return parsed;
}

function loadActionPayloadFromArgs(args) {
  let payload;
  if (args['payload-file'] !== undefined) {
    if (typeof args['payload-file'] !== 'string' || args['payload-file'] === '') {
      throw new UsageError('--payload-file requires a file path');
    }
    let text;
    try {
      text = fs.readFileSync(args['payload-file'], 'utf8');
    } catch (err) {
      throw new UsageError(`cannot read --payload-file ${args['payload-file']}: ${err.message}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new UsageError(`--payload-file ${args['payload-file']} is not valid JSON: ${err.message}`);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new UsageError('--payload-file must contain a JSON object');
    }
    payload = parsed;
  }
  if (args.payload !== undefined) {
    if (typeof args.payload !== 'string') throw new UsageError('--payload requires a JSON object string');
    let raw = args.payload;
    const candidates = [raw];
    let stripped = raw.trim();
    if (stripped.length >= 2 && ((stripped.startsWith("'") && stripped.endsWith("'")) || (stripped.startsWith('"') && stripped.endsWith('"')))) {
      stripped = stripped.slice(1, -1);
      candidates.push(stripped);
    }
    if (stripped.includes('\\"')) candidates.push(stripped.replace(/\\"/g, '"'));
    if (stripped.includes("\\'")) candidates.push(stripped.replace(/\\'/g, "'"));
    let parsed = null;
    let lastErr = null;
    for (const candidate of candidates) {
      try {
        parsed = JSON.parse(candidate);
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (parsed === null) {
      throw new UsageError(`--payload is not valid JSON: ${lastErr?.message ?? 'parse error'}`);
    }
    if (typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new UsageError('--payload must be a JSON object');
    }
    payload = { ...(payload ?? {}), ...parsed };
  }
  if (args.note !== undefined) {
    if (typeof args.note !== 'string') throw new UsageError('--note requires a text value');
    payload = { ...(payload ?? {}), note: args.note };
  }
  return payload ?? {};
}

async function cmdRun(argv) {
  const args = parseArgs(argv);

  if (args.goal === true || typeof args.goal !== 'string' || args.goal.trim() === '') {
    throw new UsageError('--goal "<text>" is required');
  }
  if (args.dir === true || typeof args.dir !== 'string' || args.dir.trim() === '') {
    throw new UsageError('--dir <project-dir> is required');
  }
  const dir = path.resolve(args.dir);
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch {
    throw new UsageError(`--dir does not exist: ${dir}`);
  }
  if (!stat.isDirectory()) throw new UsageError(`--dir is not a directory: ${dir}`);

  const agentId = typeof args.agent === 'string' ? args.agent : DEFAULT_AGENT_ID;
  if (args.agent === true) throw new UsageError('--agent requires an agent id');
  const agentImpl = getAgent(agentId);
  if (!agentImpl) throw new UsageError(`unknown agent: ${agentId} (available: ${DEFAULT_AGENT_ID})`);

  const permission = typeof args.permission === 'string' ? args.permission : 'default';
  if (args.permission === true) throw new UsageError('--permission requires a profile name');
  if (!agentImpl.permissionProfiles || !agentImpl.permissionProfiles[permission]) {
    const allowed = agentImpl.permissionProfiles ? Object.keys(agentImpl.permissionProfiles).join(', ') : '';
    throw new UsageError(`unknown permission profile "${permission}" (allowed: ${allowed})`);
  }

  const resumeOf =
    args.resume !== undefined
      ? (() => {
          if (typeof args.resume !== 'string' || args.resume.trim() === '') {
            throw new UsageError('--resume requires a session id');
          }
          return { sessionId: args.resume.trim() };
        })()
      : null;
  const parentRunId = typeof args['parent-run-id'] === 'string' ? args['parent-run-id'] : null;
  const origin = typeof args.origin === 'string' && args.origin ? args.origin : 'cli';
  const model = typeof args.model === 'string' ? args.model : undefined;
  const dataDir = typeof args['data-dir'] === 'string' ? args['data-dir'] : resolveDefaultDataDir();
  const transportMode = typeof args.transport === 'string' ? args.transport : 'human';
  if (!['human', 'ndjson'].includes(transportMode)) {
    throw new UsageError(`--transport must be "human" or "ndjson" (got ${transportMode})`);
  }
  const jsonOutput = args.json === true;
  if (jsonOutput && transportMode === 'ndjson') {
    throw new UsageError('--json and --transport ndjson cannot be combined');
  }
  if (args.json !== undefined && args.json !== true) throw new UsageError('--json takes no value');

  let transport = null;
  if (!jsonOutput) {
    if (transportMode === 'ndjson') {
      transport = createNdjsonStreamTransport({ stream: process.stdout });
    } else {
      transport = createCallbackTransport((event) => {
        process.stdout.write(`${formatEventLine(event)}\n`);
      });
    }
  }

  const controller = new AbortController();
  const onSigint = () => controller.abort('SIGINT');
  const onSigterm = () => controller.abort('SIGTERM');
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);

  try {
    if (!jsonOutput && transportMode === 'human') {
      process.stdout.write(`loom run  agent=${agentId}  permission=${permission}  dir=${dir}\n`);
    }
    const result = await runTask({
      goal: args.goal,
      dir,
      agentId,
      permission,
      model,
      dataDir,
      parentRunId,
      resumeOf,
      origin,
      signal: controller.signal,
      transport,
    });

    if (jsonOutput) {
      process.stdout.write(
        `${JSON.stringify({ runId: result.runId, logPath: result.logPath, metaPath: result.metaPath, summary: result.summary }, null, 2)}\n`,
      );
    } else if (transportMode === 'human') {
      process.stdout.write(`\n${formatSummary(result.summary)}\n`);
      process.stdout.write(`log:          ${result.logPath}\n`);
    } else {
      process.stderr.write(`log: ${result.logPath}\n`);
    }
    return result.summary.status === 'succeeded' ? 0 : 1;
  } catch (err) {
    if (err && typeof err.code === 'string' && ['INVALID_GOAL', 'INVALID_DIR', 'INVALID_AGENT', 'INVALID_PERMISSION', 'INVALID_RESUME'].includes(err.code)) {
      throw new UsageError(err.message);
    }
    throw err;
  } finally {
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
    transport?.close?.();
  }
}

function cmdReplay(argv) {
  const args = parseArgs(argv);
  if (typeof args.file !== 'string' || args.file === '') {
    throw new UsageError('replay requires --file <events.jsonl>');
  }
  const events = readEvents(path.resolve(args.file));
  const summary = replayEvents(events);
  if (args.json === true) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatSummary(summary)}\n`);
    const tailNote = events.truncatedTail ? ' [torn tail ignored]' : '';
    process.stdout.write(`events:       ${events.length} (replayed from ${path.resolve(args.file)})${tailNote}\n`);
  }
  return 0;
}

function cmdProjects(argv) {
  const [sub, ...rest] = argv;
  const args = parseArgs(typeof sub === 'string' ? rest : argv);
  const dataDir = typeof args['data-dir'] === 'string' ? args['data-dir'] : resolveDefaultDataDir();
  const jsonOutput = args.json === true;

  if (sub === 'add') {
    if (args.dir === true || typeof args.dir !== 'string' || args.dir.trim() === '') {
      throw new UsageError('projects add requires --dir <project-dir>');
    }
    if (args.name !== undefined && typeof args.name !== 'string') throw new UsageError('--name requires a value');
    if (args.agent !== undefined && typeof args.agent !== 'string') throw new UsageError('--agent requires an agent id');
    let project;
    try {
      project = addProject(dataDir, {
        dir: args.dir,
        name: args.name,
        defaultAgent: typeof args.agent === 'string' ? args.agent : undefined,
      });
    } catch (err) {
      if (err instanceof ProjectStoreError) {
        if (err.code === 'PROJECT_EXISTS') throw new UsageError(`project already exists for ${args.dir} (id: ${err.existingId ?? 'unknown'})`);
        throw new UsageError(err.message);
      }
      throw err;
    }
    if (jsonOutput) process.stdout.write(`${JSON.stringify(project, null, 2)}\n`);
    else process.stdout.write(`${project.id}  ${project.name}  ${project.dir}  agent=${project.defaultAgent}\n`);
    return 0;
  }

  if (sub === 'list' || sub === undefined) {
    let projects;
    try {
      projects = listProjects(dataDir);
    } catch (err) {
      throw new UsageError(err.message);
    }
    if (jsonOutput) {
      process.stdout.write(`${JSON.stringify({ projects }, null, 2)}\n`);
    } else if (projects.length === 0) {
      process.stdout.write('(no projects)\n');
    } else {
      for (const p of projects) {
        process.stdout.write(`${p.id}  ${p.name}  ${p.dir}  agent=${p.defaultAgent}\n`);
      }
    }
    return 0;
  }

  throw new UsageError(`unknown projects subcommand "${sub}" (try: add, list)`);
}

async function cmdAction(argv) {
  const args = parseArgs(argv);
  if (typeof args.run !== 'string' || args.run === '') throw new UsageError('action requires --run <runId>');
  if (typeof args.type !== 'string' || args.type === '') {
    throw new UsageError(`action requires --type <${ACTION_TYPES.join('|')}>`);
  }
  if (!ACTION_TYPES.includes(args.type)) {
    throw new UsageError(`unknown action type "${args.type}" (allowed: ${ACTION_TYPES.join(', ')})`);
  }
  const dataDir = typeof args['data-dir'] === 'string' ? args['data-dir'] : resolveDefaultDataDir();
  const actor = typeof args.actor === 'string' && args.actor ? args.actor : 'user';
  const payload = loadActionPayloadFromArgs(args);
  const jsonOutput = args.json === true;

  try {
    const record = await performAction({
      dataDir,
      runId: args.run,
      type: args.type,
      payload,
      actor,
    });
    if (jsonOutput) process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
    else {
      process.stdout.write(`action #${record.seq} ${record.type} by ${record.actor}\n`);
      process.stdout.write(`${truncate(JSON.stringify(record.payload), 400)}\n`);
    }
    return 0;
  } catch (err) {
    if (err && typeof err.code === 'string' && ['RUN_NOT_FOUND', 'RUN_NOT_TERMINAL', 'INVALID_ACTION_TYPE', 'NO_PATCH', 'WORKSPACE_REQUIRED', 'INVALID_RUN_ID'].includes(err.code)) {
      throw new UsageError(err.message);
    }
    throw err;
  }
}

function cmdActions(argv) {
  const args = parseArgs(argv);
  if (typeof args.run !== 'string' || args.run === '') throw new UsageError('actions requires --run <runId>');
  const dataDir = typeof args['data-dir'] === 'string' ? args['data-dir'] : resolveDefaultDataDir();
  let records;
  try {
    records = readActions({ dataDir, runId: args.run });
  } catch (err) {
    throw new UsageError(err.message);
  }
  if (args.json === true) {
    process.stdout.write(`${JSON.stringify({ runId: args.run, actions: records }, null, 2)}\n`);
  } else if (records.length === 0) {
    process.stdout.write('(no actions)\n');
  } else {
    for (const r of records) {
      process.stdout.write(`#${String(r.seq).padStart(2, '0')} ${r.ts} ${r.type} by ${r.actor} ${truncate(JSON.stringify(r.payload), 160)}\n`);
    }
  }
  return 0;
}

async function cmdServe(argv) {
  const args = parseArgs(argv);
  const port = args.port !== undefined ? parseIntegerFlag(args.port, 'port', { min: 0 }) : 3717;
  const host = typeof args.host === 'string' && args.host ? args.host : '127.0.0.1';
  const dataDir = typeof args['data-dir'] === 'string' ? args['data-dir'] : resolveDefaultDataDir();

  const srv = await startWebServer({ host, port, dataDir });

  process.stdout.write(`LOOM web UI: ${srv.url}\n`);
  process.stdout.write(`data dir:     ${path.resolve(dataDir)}\n`);
  process.stdout.write(`agent:        ${DEFAULT_AGENT_ID}\n`);
  process.stdout.write('Press Ctrl+C to stop.\n');

  return await new Promise((resolve) => {
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      await srv.close();
      resolve(0);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(USAGE);
    return 0;
  }
  if (command === 'run') return cmdRun(rest);
  if (command === 'projects') return cmdProjects(rest);
  if (command === 'replay') return cmdReplay(rest);
  if (command === 'action') return cmdAction(rest);
  if (command === 'actions') return cmdActions(rest);
  if (command === 'serve') return cmdServe(rest);
  throw new UsageError(`unknown command "${command}" (try: run, projects, replay, action, actions, serve, --help)`);
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    if (err instanceof UsageError) {
      process.stderr.write(`error: ${err.message}\n\n${USAGE}`);
      process.exitCode = 2;
    } else {
      process.stderr.write(`error: ${err?.stack ?? err}\n`);
      process.exitCode = 2;
    }
  });
