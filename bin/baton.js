#!/usr/bin/env node
/**
 * BATON CLI (D1-D3 spike)
 *
 *   baton run --goal "<目标>" --dir <任务目录> [--max-steps N] [--max-ms N] [--max-tokens N]
 *             [--provider scripted] [--script <script.json>] [--tool-timeout-ms N]
 *             [--data-dir .baton] [--transport human|ndjson] [--json]
 *
 *   baton replay --file <events.jsonl> [--json]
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

const USAGE = `BATON CLI (spike)

Usage:
  baton run --goal "<goal>" --dir <task-dir> [options]
    --goal <text>             Task goal (required)
    --dir <path>              Task directory; run_command is confined to it (required)
    --max-steps <n>           Hard step budget (default 20)
    --max-ms <n>              Hard wall-clock budget in ms (default 600000)
    --max-tokens <n>          Token budget (optional; checked against reported/estimated usage)
    --provider <name>         scripted | anthropic (placeholder)   [default: scripted]
    --script <file>           JSON array of scripted provider responses (provider=scripted)
    --tool-timeout-ms <n>     Per-command timeout for run_command (default 30000)
    --data-dir <path>         Local data directory for events.jsonl   [default: .baton]
    --transport <mode>        human | ndjson (NDJSON events on stdout) [default: human]
    --json                    Print only a single JSON result object
  baton replay --file <events.jsonl> [--json]
  baton --help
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

class UsageError extends Error {}

function truncate(text, max = 180) {
  const s = String(text);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function formatEventLine(event) {
  const payload = truncate(JSON.stringify(event.payload));
  return `#${String(event.seq).padStart(2, '0')} ${event.type.padEnd(16)} ${payload}`;
}

function formatSummary(summary) {
  const lines = [];
  lines.push('── summary ──');
  lines.push(`runId:        ${summary.runId}`);
  lines.push(`status:       ${summary.status} (stopReason: ${summary.stopReason ?? 'n/a'})`);
  lines.push(`goal:         ${summary.goal}`);
  lines.push(
    `steps:        ${summary.stepsStarted} started / ${summary.stepsCompleted} finished`,
  );
  lines.push(
    `calls:        llm=${summary.llmCalls} tool=${summary.toolCalls} toolFailures=${summary.toolFailures} tokensUsed=${summary.tokensUsed}`,
  );
  if (summary.finalText !== null) lines.push(`finalText:    ${summary.finalText}`);
  if (summary.error !== null) lines.push(`error:        ${JSON.stringify(summary.error)}`);
  if (summary.durationMs !== null) lines.push(`duration:     ${summary.durationMs}ms`);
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

  const budget = {};
  if (args['max-steps'] !== undefined) budget.maxSteps = parseIntegerFlag(args['max-steps'], 'max-steps', { min: 0 });
  if (args['max-ms'] !== undefined) budget.maxMs = parseIntegerFlag(args['max-ms'], 'max-ms', { min: 1 });
  if (args['max-tokens'] !== undefined) budget.maxTokens = parseIntegerFlag(args['max-tokens'], 'max-tokens', { min: 0 });
  const toolTimeoutMs =
    args['tool-timeout-ms'] !== undefined
      ? parseIntegerFlag(args['tool-timeout-ms'], 'tool-timeout-ms', { min: 1 })
      : undefined;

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
      budget,
      provider,
      dataDir,
      toolContext: { dir },
      toolTimeoutMs,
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
    process.stdout.write(`events:       ${events.length} (replayed from ${path.resolve(args.file)})\n`);
  }
  return 0;
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(USAGE);
    return 0;
  }
  if (command === 'run') return cmdRun(rest);
  if (command === 'replay') return cmdReplay(rest);
  throw new UsageError(`unknown command "${command}" (try: run, replay, --help)`);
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
