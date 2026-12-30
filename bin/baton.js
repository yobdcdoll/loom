#!/usr/bin/env node
/**
 * BATON CLI (C1 spike, contract v0)
 *
 *   baton run --goal "<goal>" --dir <task-dir> --verify-cmd "<cmd>" [options]
 *   baton replay --file <events.jsonl> [--json]
 *   baton action --run <runId> --type <verify_rerun|export_patch|accept_diff|mark_done> [options]
 *   baton actions --run <runId> [--json]
 *   baton serve [--port 3717] [--host 127.0.0.1] [--provider anthropic|scripted] [options]
 *   baton --help
 *
 * Exit codes for `run`: 0 = succeeded, 1 = other terminal states (failed /
 * cancelled / budget_exceeded), 2 = usage or startup error.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { runTask, DEFAULT_DATA_DIR } from '../src/runner.js';
import { readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { createProvider } from '../src/providers/index.js';
import { createCallbackTransport, createNdjsonStreamTransport } from '../src/transport.js';
import { performAction, readActions, ACTION_TYPES } from '../src/actions.js';
import { startWebServer } from '../src/web/server.js';
import { DEFAULT_MAX_VERIFY_RETRIES } from '../src/task.js';

const USAGE = `BATON CLI (C1 spike, contract v0)

Usage:
  baton run --goal "<goal>" --dir <task-dir> --verify-cmd "<cmd>" [options]
    --goal <text>             Task goal (required)
    --dir <path>              Task workspace directory (required); tools are confined to it
    --verify-cmd <cmd>        Verification command run by the orchestrator after the LLM finishes
                              (required for C1; missing -> run.failed VERIFICATION_REQUIRED)
    --verify-retries <n>      Max verification retries after the initial run (default ${DEFAULT_MAX_VERIFY_RETRIES})
    --max-steps <n>           Hard step budget (default 20)
    --max-ms <n>              Hard wall-clock budget in ms (default 600000)
    --max-tokens <n>          Token budget (optional; checked against reported/estimated usage)
    --provider <name>         scripted | anthropic                [default: scripted]
    --script <file>           JSON array of scripted provider responses (provider=scripted)
    --tool-timeout-ms <n>     Per-command timeout for run_command/verify (default 30000)
    --roles <json>            Role names, e.g. '{"implementer":"implementer","verifier":"verifier"}'
    --parent-run-id <id>      Optional parent run id (rerun / edited step = new run)
    --origin <tag>            Run origin tag (default: cli)
    --data-dir <path>         Local data directory for runs/<runId>/   [default: .baton]
    --transport <mode>        human | ndjson (NDJSON events on stdout) [default: human]
    --json                    Print only a single JSON result object

  baton replay --file <events.jsonl> [--json]

  baton action --run <runId> --type <${ACTION_TYPES.join('|')}>
               [--payload '<json>' | --payload-file <file> | --note '<text>']
               [--actor user] [--timeout-ms <n>] [--data-dir .baton] [--json]
  baton actions --run <runId> [--data-dir .baton] [--json]

  baton serve [--port 3717] [--host 127.0.0.1] [--provider anthropic|scripted]
              [--script <file>] [--data-dir .baton] [--max-steps N] [--max-ms N] [--tool-timeout-ms N]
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
  const payload = truncate(JSON.stringify(event.payload));
  return `#${String(event.seq).padStart(2, '0')} ${event.type.padEnd(18)} ${payload}`;
}

function formatSummary(summary) {
  const lines = [];
  lines.push('── summary ──');
  lines.push(`runId:        ${summary.runId}`);
  lines.push(`status:       ${summary.status} (stopReason: ${summary.stopReason ?? 'n/a'})`);
  lines.push(`goal:         ${summary.goal}`);
  if (summary.provider) {
    lines.push(`provider:     ${summary.provider.name} (${summary.provider.model})`);
  }
  lines.push(`steps:        ${summary.stepsStarted} started / ${summary.stepsCompleted} finished`);
  lines.push(
    `calls:        llm=${summary.llmCalls} tool=${summary.toolCalls} toolFailures=${summary.toolFailures} tokens=${summary.tokensUsed} (in=${summary.inputTokens}, out=${summary.outputTokens})`,
  );
  if (summary.baseline) {
    const b = summary.baseline;
    const counts =
      b.testCounts && typeof b.testCounts.total === 'number'
        ? `, tests=${b.testCounts.passed}/${b.testCounts.total} passed`
        : '';
    lines.push(`baseline:     ${b.ok ? 'ok' : 'not ok'} (exit=${b.exitCode ?? 'none'}${counts})`);
  }
  if (summary.verifyCommand) {
    lines.push(
      `verify:       ${summary.verifyCommand} (attempts=${summary.verifyAttempts}, verified=${summary.verified})`,
    );
  }
  if (summary.workspaceChanged) {
    const files = summary.workspaceChanged.files;
    const desc = files.map((f) => `${f.path} (${f.change})`).join(', ');
    lines.push(`changes:      ${files.length} file(s)${desc ? `: ${desc}` : ''}`);
    lines.push(`patchSha256:  ${summary.workspaceChanged.patchSha256}`);
  }
  if (summary.finalText !== null) lines.push(`finalText:    ${summary.finalText}`);
  if (summary.error !== null) lines.push(`error:        ${JSON.stringify(summary.error)}`);
  if (summary.durationMs !== null) lines.push(`duration:     ${summary.durationMs}ms`);
  if (summary.clockAnomaly) lines.push('clockAnomaly: true (negative wall-clock duration clamped to 0)');
  return lines.join('\n');
}

function loadScript(scriptPath) {
  let text;
  try {
    text = fs.readFileSync(scriptPath, 'utf8');
  } catch (err) {
    throw new UsageError(`cannot read --script ${scriptPath}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new UsageError(`--script ${scriptPath} is not valid JSON: ${err.message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new UsageError('--script must contain a JSON array of scripted responses');
  }
  return parsed;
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

/**
 * Payload for `baton action`, robust against Windows cmd/PowerShell quoting:
 *   --payload '<json>'      JSON object (outer single/double quotes are stripped
 *                           when the shell passed them through literally, and
 *                           backslash-escaped quotes are tolerated)
 *   --payload-file <file>   read a JSON object from a file (no shell quoting at all)
 *   --note '<text>'         shorthand for {"note":"<text>"} (no JSON needed)
 */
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
    throw new UsageError('--dir <task-dir> is required');
  }
  const dir = path.resolve(args.dir);
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch {
    throw new UsageError(`--dir does not exist: ${dir}`);
  }
  if (!stat.isDirectory()) throw new UsageError(`--dir is not a directory: ${dir}`);

  let verify;
  if (args['verify-cmd'] !== undefined) {
    if (typeof args['verify-cmd'] !== 'string' || args['verify-cmd'].trim() === '') {
      throw new UsageError('--verify-cmd requires a non-empty command string');
    }
    verify = { command: args['verify-cmd'] };
  }

  const budget = {};
  if (args['max-steps'] !== undefined) budget.maxSteps = parseIntegerFlag(args['max-steps'], 'max-steps', { min: 0 });
  if (args['max-ms'] !== undefined) budget.maxMs = parseIntegerFlag(args['max-ms'], 'max-ms', { min: 1 });
  if (args['max-tokens'] !== undefined) budget.maxTokens = parseIntegerFlag(args['max-tokens'], 'max-tokens', { min: 0 });
  const toolTimeoutMs =
    args['tool-timeout-ms'] !== undefined
      ? parseIntegerFlag(args['tool-timeout-ms'], 'tool-timeout-ms', { min: 1 })
      : undefined;
  const maxVerifyRetries =
    args['verify-retries'] !== undefined
      ? parseIntegerFlag(args['verify-retries'], 'verify-retries', { min: 0 })
      : undefined;
  const parentRunId = typeof args['parent-run-id'] === 'string' ? args['parent-run-id'] : null;
  const origin = typeof args.origin === 'string' && args.origin ? args.origin : 'cli';
  const roles = args.roles !== undefined ? loadJsonObjectFlag(args.roles, 'roles') : undefined;

  const providerName = typeof args.provider === 'string' ? args.provider : 'scripted';
  if (args.script !== undefined && providerName !== 'scripted') {
    throw new UsageError('--script is only supported with --provider scripted');
  }
  const script = typeof args.script === 'string' ? loadScript(args.script) : undefined;
  if (args.script === true) throw new UsageError('--script requires a file path');

  const dataDir = typeof args['data-dir'] === 'string' ? args['data-dir'] : DEFAULT_DATA_DIR;
  const transportMode = typeof args.transport === 'string' ? args.transport : 'human';
  if (!['human', 'ndjson'].includes(transportMode)) {
    throw new UsageError(`--transport must be "human" or "ndjson" (got ${transportMode})`);
  }
  const jsonOutput = args.json === true;
  if (jsonOutput && transportMode === 'ndjson') {
    throw new UsageError('--json and --transport ndjson cannot be combined');
  }
  if (args.json !== undefined && args.json !== true) throw new UsageError('--json takes no value');

  const provider = createProvider(providerName, { script });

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
      process.stdout.write(`baton run  provider=${provider.name}  dir=${dir}\n`);
    }
    const result = await runTask({
      goal: args.goal,
      inputs: [dir],
      context: {},
      verify,
      roles,
      budget,
      provider,
      dataDir,
      toolContext: { dir },
      toolTimeoutMs,
      maxVerifyRetries,
      parentRunId,
      origin,
      signal: controller.signal,
      transport,
    });

    if (jsonOutput) {
      process.stdout.write(
        `${JSON.stringify({ runId: result.runId, logPath: result.logPath, summary: result.summary }, null, 2)}\n`,
      );
    } else if (transportMode === 'human') {
      process.stdout.write(`\n${formatSummary(result.summary)}\n`);
      process.stdout.write(`log:          ${result.logPath}\n`);
    } else {
      // ndjson mode: runner already wrote the summary line via transport.finish().
      process.stderr.write(`log: ${result.logPath}\n`);
    }
    return result.summary.status === 'succeeded' ? 0 : 1;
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

async function cmdAction(argv) {
  const args = parseArgs(argv);
  if (typeof args.run !== 'string' || args.run === '') throw new UsageError('action requires --run <runId>');
  if (typeof args.type !== 'string' || args.type === '') {
    throw new UsageError(`action requires --type <${ACTION_TYPES.join('|')}>`);
  }
  if (!ACTION_TYPES.includes(args.type)) {
    throw new UsageError(`unknown action type "${args.type}" (allowed: ${ACTION_TYPES.join(', ')})`);
  }
  const dataDir = typeof args['data-dir'] === 'string' ? args['data-dir'] : DEFAULT_DATA_DIR;
  const actor = typeof args.actor === 'string' && args.actor ? args.actor : 'user';
  const payload = loadActionPayloadFromArgs(args);
  const timeoutMs =
    args['timeout-ms'] !== undefined ? parseIntegerFlag(args['timeout-ms'], 'timeout-ms', { min: 1 }) : undefined;
  const jsonOutput = args.json === true;

  try {
    const record = await performAction({
      dataDir,
      runId: args.run,
      type: args.type,
      payload,
      actor,
      timeoutMs,
    });
    if (jsonOutput) {
      process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
    } else {
      process.stdout.write(`action #${record.seq} ${record.type} by ${record.actor}\n`);
      process.stdout.write(`${truncate(JSON.stringify(record.payload), 400)}\n`);
    }
    return 0;
  } catch (err) {
    if (err && typeof err.code === 'string' && ['RUN_NOT_FOUND', 'RUN_NOT_TERMINAL', 'INVALID_ACTION_TYPE', 'NO_PATCH', 'VERIFICATION_REQUIRED', 'WORKSPACE_REQUIRED', 'INVALID_RUN_ID'].includes(err.code)) {
      throw new UsageError(err.message);
    }
    throw err;
  }
}

function cmdActions(argv) {
  const args = parseArgs(argv);
  if (typeof args.run !== 'string' || args.run === '') throw new UsageError('actions requires --run <runId>');
  const dataDir = typeof args['data-dir'] === 'string' ? args['data-dir'] : DEFAULT_DATA_DIR;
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
  const dataDir = typeof args['data-dir'] === 'string' ? args['data-dir'] : DEFAULT_DATA_DIR;
  const providerName = typeof args.provider === 'string' ? args.provider : 'anthropic';
  if (args.script !== undefined && providerName !== 'scripted') {
    throw new UsageError('--script is only supported with --provider scripted');
  }
  const script = typeof args.script === 'string' ? loadScript(args.script) : undefined;
  if (args.script === true) throw new UsageError('--script requires a file path');

  const defaultBudget = {};
  if (args['max-steps'] !== undefined) defaultBudget.maxSteps = parseIntegerFlag(args['max-steps'], 'max-steps', { min: 0 });
  if (args['max-ms'] !== undefined) defaultBudget.maxMs = parseIntegerFlag(args['max-ms'], 'max-ms', { min: 1 });
  const toolTimeoutMs =
    args['tool-timeout-ms'] !== undefined
      ? parseIntegerFlag(args['tool-timeout-ms'], 'tool-timeout-ms', { min: 1 })
      : undefined;

  // Validate provider configuration early (clear error before listening).
  try {
    createProvider(providerName, { script });
  } catch (err) {
    throw new UsageError(`cannot start provider "${providerName}": ${err?.message ?? String(err)}`);
  }

  const srv = await startWebServer({
    host,
    port,
    dataDir,
    defaultBudget,
    toolTimeoutMs,
    providerFactory: () => createProvider(providerName, { script }),
  });

  process.stdout.write(`BATON web UI: ${srv.url}\n`);
  process.stdout.write(`data dir:     ${path.resolve(dataDir)}\n`);
  process.stdout.write(`provider:     ${providerName}\n`);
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
  if (command === 'replay') return cmdReplay(rest);
  if (command === 'action') return cmdAction(rest);
  if (command === 'actions') return cmdActions(rest);
  if (command === 'serve') return cmdServe(rest);
  throw new UsageError(`unknown command "${command}" (try: run, replay, action, actions, serve, --help)`);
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
