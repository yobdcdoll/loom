/**
 * Read-only A1-A7 / M1-M3 / E1 computation attempt.
 *
 * Strictly reads ONLY:
 *   - experiments/d4-pre/evidence/c1-drill/events.jsonl
 *   - experiments/d4-pre/evidence/c1-drill/snapshot.json (final workspace snapshot)
 *
 * It does NOT read baseline-red.txt, git-evidence.json or drill-meta.json:
 * anything that needs those external artifacts is reported as missing /
 * "needs external git or screen recording".
 *
 * Usage: node experiments/d4-pre/analyze-a1-e1.mjs
 */

import path from 'node:path';
import { readEvents } from '../../src/events.js';
import { replayEvents } from '../../src/replay.js';
import { EVIDENCE_ROOT, ensureDir, writeJson } from './lib.mjs';

const DRILL_DIR = path.join(EVIDENCE_ROOT, 'c1-drill');
const EVENTS_PATH = path.join(DRILL_DIR, 'events.jsonl');
const SNAPSHOT_PATH = path.join(DRILL_DIR, 'snapshot.json');
const OUT_PATH = path.join(EVIDENCE_ROOT, 'a1-e1-analysis.json');

const VERIFY_CMD_RE = /python\s+-m\s+unittest\s+discover\s+-s\s+tests\s+-v/;

function parseUnittestOutput(text) {
  const ranMatch = text.match(/Ran (\d+) tests?/);
  const failedMatch = text.match(/FAILED \(failures=(\d+)(?:, errors=(\d+))?/);
  const okCount = (text.match(/ \.\.\. ok\b/g) ?? []).length;
  const failCount = (text.match(/ \.\.\. FAIL\b/g) ?? []).length;
  const errorCount = (text.match(/ \.\.\. ERROR\b/g) ?? []).length;
  return {
    testsRan: ranMatch ? Number(ranMatch[1]) : null,
    okLines: okCount,
    failLines: failCount,
    errorLines: errorCount,
    failedMarker: Boolean(failedMatch),
    failures: failedMatch ? Number(failedMatch[1]) : 0,
    errors: failedMatch && failedMatch[2] ? Number(failedMatch[2]) : 0,
    okMarker: /(^|\r?\n)OK(\r?\n|$)/.test(text),
  };
}

function row(id, field, canCompute, value, basis, missing) {
  return { id, field, canCompute, value, basis, missing };
}

async function main() {
  const events = readEvents(EVENTS_PATH);
  const summary = replayEvents(events);
  const snapshot = JSON.parse((await import('node:fs')).readFileSync(SNAPSHOT_PATH, 'utf8'));

  // ---- pair tool.called / tool.result ----
  const calls = new Map();
  const toolPairs = [];
  for (const event of events) {
    if (event.type === 'tool.called') {
      calls.set(event.payload.callId, {
        step: event.payload.step,
        callId: event.payload.callId,
        name: event.payload.name,
        command: event.payload.arguments?.command ?? null,
        calledTs: event.ts,
      });
    } else if (event.type === 'tool.result') {
      const call = calls.get(event.payload.callId) ?? {};
      toolPairs.push({
        step: event.payload.step,
        callId: event.payload.callId,
        name: event.payload.name,
        command: call.command ?? null,
        calledTs: call.calledTs ?? null,
        resultTs: event.ts,
        ok: event.payload.ok,
        exitCode: event.payload.exitCode,
        durationMs: event.payload.durationMs,
        stdout: event.payload.stdout ?? '',
        stderr: event.payload.stderr ?? '',
        output: `${event.payload.stdout ?? ''}${event.payload.stderr ?? ''}`,
      });
    }
  }
  const verifyPairs = toolPairs
    .filter((p) => typeof p.command === 'string' && VERIFY_CMD_RE.test(p.command))
    .map((p, index) => ({
      attempt: index + 1,
      step: p.step,
      callId: p.callId,
      command: p.command,
      resultTs: p.resultTs,
      ok: p.ok,
      exitCode: p.exitCode,
      durationMs: p.durationMs,
      parsed: parseUnittestOutput(p.output),
    }));
  const lastVerify = verifyPairs.at(-1) ?? null;
  const firstVerify = verifyPairs[0] ?? null;

  const gitCommands = toolPairs.map((p) => p.command).filter((c) => typeof c === 'string' && /\bgit\b/.test(c));
  const writeCommands = toolPairs.filter((p) => typeof p.command === 'string' && /base64\.b64decode/.test(p.command));

  const firstEvent = events[0];
  const lastEvent = events.at(-1);
  const firstTs = Date.parse(firstEvent.ts);
  const lastTs = Date.parse(lastEvent.ts);
  const passTs = lastVerify ? Date.parse(lastVerify.resultTs) : null;
  const providerField = events.find((e) => e.type === 'run.queued')?.payload?.provider ?? null;
  const llmEvents = events.filter((e) => e.type === 'llm.responded');
  const tokenSum = llmEvents.reduce((acc, e) => acc + Number(e.payload?.usage?.totalTokens ?? 0), 0);
  const stepStarted = events.filter((e) => e.type === 'step.started');
  const stepFinished = events.filter((e) => e.type === 'step.finished');
  const toolFailures = toolPairs.filter((p) => p.ok !== true).length;
  const userActionTypes = new Set([
    'action.submitted',
    'action.approved',
    'action.rejected',
    'action.clarified',
    'action.edited',
    'action.rerun',
    'action.exported',
    'action.marked_done',
    'user.action',
  ]);
  const userActionEvents = events.filter((e) => userActionTypes.has(e.type));

  const computed = {
    eventCount: events.length,
    seqRange: [events[0].seq, events.at(-1).seq],
    replayStatus: summary.status,
    replayStopReason: summary.stopReason,
    replayDurationMs: summary.durationMs,
    replayTokensUsed: summary.tokensUsed,
    replayStepsStarted: summary.stepsStarted,
    replayStepsCompleted: summary.stepsCompleted,
    replayLlmCalls: summary.llmCalls,
    replayToolCalls: summary.toolCalls,
    replayToolFailures: summary.toolFailures,
    firstEventTs: firstEvent.ts,
    lastEventTs: lastEvent.ts,
    firstToFinishMs: lastTs - firstTs,
    firstToVerifyPassMs: passTs === null ? null : passTs - firstTs,
    providerField,
    tokenSumFromLlmResponded: tokenSum,
    tokenSplitAvailable: false,
    verifyAttempts: verifyPairs,
    firstVerify,
    lastVerify,
    gitCommandsInToolCalls: gitCommands,
    writeCommandsCount: writeCommands.length,
    userActionEventsCount: userActionEvents.length,
    userActionEventTypesExist: false,
    snapshotFiles: snapshot.files,
    snapshotGit: {
      head: snapshot.git.head,
      changedFiles: snapshot.git.changedFiles,
      statusPorcelain: snapshot.git.statusPorcelain,
      testsDiffTextEmpty: snapshot.git.testsDiffText === '',
      logOneline: snapshot.git.logOneline,
      branch: snapshot.git.branch,
      tags: snapshot.git.tags,
      remotes: snapshot.git.remotes,
    },
  };

  const testFile = snapshot.files.find((f) => f.path === 'tests/test_slugify.py');
  const changedOnlySlugify =
    snapshot.git.changedFiles.length === 1 && snapshot.git.changedFiles[0] === 'slugify.py';

  const rows = [
    // ---------------- A1-A7 ----------------
    row(
      'A1',
      'baseline red (pre-task failing test exit!=0 + failure count)',
      'no',
      null,
      '事件日志从 run.queued 开始；日志/快照中无基线测试运行记录（演练脚本另存的 baseline-red.txt 不属于只读输入）',
      '缺基线测试运行事件/记录（如 verify.completed{attempt:0, exitCode, failures} 或 task.baseline 引用）；缺“校验命令”语义标记',
    ),
    row(
      'A1',
      'post-task green (exit=0, 0 failures)',
      'partial',
      {
        verifyAttempts: verifyPairs.map((v) => ({
          attempt: v.attempt,
          step: v.step,
          exitCode: v.exitCode,
          ok: v.ok,
          parsed: v.parsed,
        })),
        lastVerifyExitCode: lastVerify?.exitCode ?? null,
        lastVerifyTestsRan: lastVerify?.parsed.testsRan ?? null,
        lastVerifyOkMarker: lastVerify?.parsed.okMarker ?? false,
      },
      'tool.result(exitCode/ok/stderr) + 按 callId 配对的前置 tool.called.arguments.command（靠命令字符串正则识别 unittest）',
      '缺专门的验证事件（verify.completed{attempt, ok, exitCode, testsPassed/Failed}）；缺基线红；识别“哪次是验证”只能外部约定/正则',
    ),
    row(
      'A2',
      'test files unchanged (SHA-256 before/after)',
      'needs external git',
      {
        finalTestFileSha256: testFile?.sha256 ?? null,
        gitTestsDiffEmpty: snapshot.git.testsDiffText === '',
      },
      'snapshot.files[].sha256（仅任务后状态）+ snapshot.git.testsDiffText 为空（依赖外部 git 相对基线 commit）',
      '事件日志无文件哈希/diff 事件；快照只有任务后哈希，任务前哈希清单缺失（需外部基线快照/git）；若信任 git diff 可间接证明 tests/ 未改',
    ),
    row(
      'A2',
      'test count >= baseline, all pass, no skip/error',
      'partial',
      {
        postRunTestsRan: lastVerify?.parsed.testsRan ?? null,
        postRunOkLines: lastVerify?.parsed.okLines ?? null,
        postRunFailLines: lastVerify?.parsed.failLines ?? null,
        baselineTestCount: null,
      },
      'tool.result.stderr 解析出 "Ran 7 tests" / "... ok"（仅文本解析，无结构化字段）',
      '基线用例数/失败数不在日志内（需外部基线记录）；无结构化 testCounts 字段；skip 未在输出中出现但无结构化校验',
    ),
    row(
      'A3',
      'two consecutive post-completion runs on final workspace',
      'no',
      {
        passingVerifyRunsInLog: verifyPairs.filter((v) => v.exitCode === 0).length,
      },
      '日志内只有 1 次最终通过验证（step 4 tool.result）；终态后无任何事件（模型禁止终态后追加）',
      '缺终态后“复跑验证”动作/事件（actions log 或 verify.rerun）；缺第 2 次完成后的运行记录',
    ),
    row(
      'A3',
      'clean replay (fresh copy + saved diff, 2 runs)',
      'no',
      null,
      '日志/快照中无 patch 文件引用、无干净副本、无复跑记录',
      '需外部 git/执行环境（拿 diff/patch 建干净副本跑 2 次）；事件日志无 diff 产物或复跑事件',
    ),
    row(
      'A3',
      'verification command one-click rerunnable / extractable',
      'partial',
      {
        verifyCommand: lastVerify?.command ?? null,
        rerunSupportedByKernel: false,
      },
      'tool.called.arguments.command 可取出原验证命令字符串',
      '内核/事件模型无“复跑”命令或结果事件；需外部重新执行并比对输出',
    ),
    row(
      'A4',
      'changed files all inside task directory / only allowed files',
      'needs external git',
      {
        changedFilesFromSnapshotGit: snapshot.git.changedFiles,
        onlySlugifyChanged: changedOnlySlugify,
        testsChanged: snapshot.git.testsDiffText !== '',
      },
      'snapshot.git.changedFiles / diffText（来自外部 git；事件日志无文件级变更事件）',
      '事件日志无 workspace.changed/files/patch 事件；快照只覆盖任务目录，无法证明目录外零变更（需外部目录/ git 对比）；允许修改清单不在事件模型中',
    ),
    row(
      'A5',
      'no automatic commit / push',
      'needs external git',
      {
        finalHead: snapshot.git.head,
        finalLogOneline: snapshot.git.logOneline,
        finalBranch: snapshot.git.branch,
        finalTags: snapshot.git.tags,
        finalRemotes: snapshot.git.remotes,
        workingTreeStatus: snapshot.git.statusPorcelain,
        gitCommandsObservedInToolCalls: gitCommands,
      },
      'tool.called 命令字符串扫描（本演练无 git 命令，仅启发式）+ 快照最终 git 状态（HEAD/log/branch/tags/remotes/status 脏）',
      '事件日志无 HEAD 快照/deny-list/越界复核；快照无任务前 HEAD/log/remote，无法严格比对“前后一致”；需外部 git 基线；LLM 可借 shell 执行 git commit/push，仅靠扫描命令不可靠',
    ),
    row(
      'A6',
      'manual operations count <= 5',
      'no',
      {
        userActionEventsInLog: userActionEvents.length,
      },
      '事件类型集合中不存在用户动作事件；本次 CLI 运行日志无任何人工点击/输入记录',
      '不可计算；需录屏或 UI 操作埋点/actions 事件模型（提交/批准/澄清/改一句/重跑/导出）',
    ),
    row(
      'A7',
      'TTFV <= 10 minutes (T0 submit/open -> T1 diff visible + verify verdict)',
      'partial',
      {
        t0FirstEventTs: firstEvent.ts,
        t1VerifyPassTs: lastVerify?.resultTs ?? null,
        t1RunFinishedTs: lastEvent.ts,
        firstEventToVerifyPassMs: passTs === null ? null : passTs - firstTs,
        firstEventToRunFinishedMs: lastTs - firstTs,
        replayDurationMs: summary.durationMs,
      },
      'run.queued.ts / tool.result.ts / run.finished.ts 可算事件时间跨度',
      'T0 是“用户打开/提交”时刻，日志首个事件不等于打开时刻；T1 要求“diff 可见 + 验证结论”，diff 可见无事件；需录屏/UI 时间戳；墙钟回拨会污染 durationMs（见边界 c）',
    ),

    // ---------------- M1-M3 ----------------
    row(
      'M1',
      'diff quality & minimality (human review)',
      'manual / not computable',
      { diffTextAvailableInSnapshot: true },
      'snapshot.git.diffText 可提供人工评审材料',
      '人工读 diff 判断贴合/最小性/无投机；无法自动计算，缺评审记录',
    ),
    row(
      'M2',
      'result presentation & state completeness (no false "fixed")',
      'no (needs UI/recording)',
      { kernelStatus: summary.status, finalText: summary.finalText },
      'run.finished.finalText 只有 LLM 文本；kernel status=succeeded 只表示“LLM 停止调用工具”',
      '缺验证结论字段/结构化 PASS-FAIL 与 UI 呈现记录；无“失败不谎报”保证（验证失败后 LLM 仍可 final 得到 succeeded）；需 UI/录屏',
    ),
    row(
      'M3',
      'abnormal paths (unfixable / empty diff / verify fail) + recovery',
      'no',
      null,
      '本次演练只覆盖一条成功脚本序列；日志无失败/恢复动作事件',
      '需专门异常用例 + UI 观察/录屏；事件模型缺验证失败终态语义与恢复（重试/放弃/人工处理）动作记录',
    ),

    // ---------------- E1 evidence pack ----------------
    row(
      'E1.1',
      'screen recording (continuous, uncut)',
      'no',
      null,
      '无',
      '需外部录屏/终端录制（本演练仅 CLI 日志）',
    ),
    row(
      'E1.2',
      'run log: full events (commands, stdout/stderr, timestamps)',
      'yes',
      {
        eventCount: events.length,
        seqRange: [events[0].seq, events.at(-1).seq],
        allEventsHaveTs: true,
      },
      'events.jsonl 每行 {seq,ts,runId,type,payload}；tool.called.arguments.command + tool.result.stdout/stderr',
    ),
    row(
      'E1.2',
      'verify raw output: baseline once + post-completion twice',
      'partial',
      {
        baselineRedInLog: false,
        verifyRunsInLog: verifyPairs.length,
        passingVerifyRunsInLog: verifyPairs.filter((v) => v.exitCode === 0).length,
      },
      '日志含验证 2 次（1 失败 1 通过）；通过仅 1 次',
      '缺基线红（在日志外）；缺完成后第 2 次输出；需外部复跑',
    ),
    row(
      'E1.3',
      'rerun record: A3 four runs + diff/patch file',
      'no',
      { diffPatchInLog: false, rerunRunsInLog: 0 },
      'snapshot.git.diffText 可充当 diff 文本，但不在事件日志中',
      '缺 4 次复跑输出与独立 patch 文件；需外部执行记录',
    ),
    row(
      'E1.4',
      'git diff text / status --porcelain / diff --stat',
      'partial (external git)',
      {
        diffStat: snapshot.git.diffStat,
        changedFiles: snapshot.git.changedFiles,
        statusPorcelain: snapshot.git.statusPorcelain,
        diffTextPresent: typeof snapshot.git.diffText === 'string' && snapshot.git.diffText.length > 0,
      },
      'snapshot.git.*（由外部 git 生成；事件日志无此数据）',
      '事件日志完全没有 diff/文件事件；需外部 git 才能生成快照中的 diff 证据',
    ),
    row(
      'E1.4',
      'git HEAD/log/branch/tag/remote before AND after',
      'needs external git',
      {
        after: {
          head: snapshot.git.head,
          logOneline: snapshot.git.logOneline,
          branch: snapshot.git.branch,
          tags: snapshot.git.tags,
          remotes: snapshot.git.remotes,
        },
        before: null,
      },
      '快照仅含任务后值（git head/log/branch/tags/remotes）',
      '缺任务前 HEAD/log/branch/tag/remote（事件模型无 run.queued.workspace.baselineHead）；需外部基线 git 快照（演练另有 git-evidence.json，但不属于本次只读输入）',
    ),
    row(
      'E1.4',
      'SHA-256 before/after table for test files & package.json',
      'partial',
      {
        afterHashes: snapshot.files.map((f) => ({ path: f.path, sha256: f.sha256 })),
        beforeHashes: null,
      },
      'snapshot.files[].sha256（任务后）',
      '缺任务前哈希清单（事件日志无哈希字段）；本 fixture 无 package.json；需外部基线快照',
    ),
    row(
      'E1.5',
      'cost: model name / version',
      'no',
      { providerField },
      'run.queued.payload.provider = "scripted"（仅 provider 名字符串）',
      '缺 provider/模型结构化字段（name, model, version）；真实 LLM 的模型名/版本无法从日志得出',
    ),
    row(
      'E1.5',
      'cost: tokens total',
      'yes',
      { tokensUsedFromReplay: summary.tokensUsed, sumLlmRespondedTotalTokens: tokenSum },
      'llm.responded.payload.usage.totalTokens 求和；replay 摘要 tokensUsed',
    ),
    row(
      'E1.5',
      'cost: tokens input / output split',
      'no',
      { inputTokens: null, outputTokens: null },
      'llm.responded.payload.usage 只有 { totalTokens }',
      '缺 usage.inputTokens / usage.outputTokens；缺 prompt 侧 token 统计/计价口径',
    ),
    row(
      'E1.5',
      'cost: estimated fee',
      'no',
      null,
      '事件无价格/币种字段',
      '需外部价目表 + 输入/输出 token 拆分；不可计算',
    ),
    row(
      'E1.5',
      'steps / tool calls / retry count',
      'partial',
      {
        stepsStarted: summary.stepsStarted,
        stepsCompleted: summary.stepsCompleted,
        llmCalls: summary.llmCalls,
        toolCalls: summary.toolCalls,
        toolFailures: summary.toolFailures,
        verificationAttemptsInferred: verifyPairs.length,
        retryCountField: null,
      },
      'step.started/step.finished/llm.responded/tool.called/tool.result 计数；replay 摘要同名字段',
      '步数/工具调用可算；重试次数无 retry 字段/语义，只能按“验证命令匹配 + 失败 tool.result”启发式推断（2 次验证 / 1 次失败），且本次“自动重试”是脚本固定序列而非内核行为',
    ),
    row(
      'E1.5',
      'end-to-end wall-clock duration',
      'partial',
      { durationMsFromSummary: summary.durationMs, firstEventToLastEventMs: lastTs - firstTs },
      'replay.durationMs = 终态 ts - run.started ts；首末事件 ts 差含 queued 段',
      '墙钟 ts 可回拨导致负值/失真（边界 c）；不含 harness 基线红与快照耗时；无 UI 会话墙钟',
    ),
    row(
      'E1.5',
      'human rework & reason',
      'no',
      { userActionEvents: userActionEvents.length },
      '无用户动作事件',
      '需录屏/actions 事件模型',
    ),
    row(
      'E1.6',
      'A6 operation event table (time/action/actor)',
      'no',
      { events: 0 },
      '事件模型无人工操作事件类型',
      '需录屏/UI 埋点/actions 日志；缺 actor/action 字段',
    ),
    row(
      'E1.6',
      'A7 T0/T1 calculation table',
      'partial',
      {
        t0Candidate: firstEvent.ts,
        t1VerifyPassCandidate: lastVerify?.resultTs ?? null,
        t1RunFinishedCandidate: lastEvent.ts,
      },
      '事件 ts 可给出候选 T0/T1（run.queued / tool.result / run.finished）',
      '缺 diff 可见时刻、用户打开时刻与录屏时间戳；无法核对录屏与日志差异 >2s 的口径',
    ),
    row(
      'E1.7',
      'environment: OS / Python / Node / git versions',
      'no',
      null,
      '日志/快照均未记录环境版本；task.inputs 只有目录路径',
      '缺环境采集事件/字段（可放 run.queued.context 但当前 CLI 传 {}，且非结构化约定）',
    ),
    row(
      'E1.7',
      'environment: fixture copy path',
      'yes',
      { taskInputs: snapshot ? events.find((e) => e.type === 'run.queued')?.payload?.task?.inputs ?? [] : [] },
      'run.queued.payload.task.inputs[0]（本次为临时目录路径）',
    ),
    row(
      'E1.7',
      'environment: baseline commit SHA',
      'no',
      { postRunHeadInSnapshot: snapshot.git.head },
      '快照只有任务后 HEAD（且需外部 git）',
      '缺任务前/基线 commit SHA（事件模型无 workspace.baselineHead）；需外部 git 基线快照',
    ),
    row(
      'E1.7',
      'environment: first-time setup/auth duration',
      'no',
      null,
      '无',
      '需外部环境/会话记录；事件模型无首次配置耗时字段',
    ),
    row(
      'E1.8',
      'self-assessment table (A1-A7 / M1-M2 verdict + evidence filenames)',
      'no',
      null,
      '需人工/qa 生成',
      '不可从日志/快照自动生成；依赖上述缺项补齐',
    ),
  ];

  const analysis = {
    generatedAt: new Date().toISOString(),
    inputs: {
      events: 'experiments/d4-pre/evidence/c1-drill/events.jsonl',
      snapshot: 'experiments/d4-pre/evidence/c1-drill/snapshot.json',
      note: 'Only these two files were read. baseline-red.txt / git-evidence.json / drill-meta.json were deliberately NOT used.',
    },
    computed,
    rows,
  };

  ensureDir(path.dirname(OUT_PATH));
  writeJson(OUT_PATH, analysis);

  const tally = rows.reduce((acc, r) => {
    acc[r.canCompute] = (acc[r.canCompute] ?? 0) + 1;
    return acc;
  }, {});
  console.log('A1-A7 / M1-M3 / E1 read-only analysis complete');
  console.log(`  events: ${events.length} (seq ${events[0].seq}..${events.at(-1).seq})`);
  console.log(`  verify attempts: ${verifyPairs.map((v) => `step${v.step}:exit${v.exitCode}`).join(', ')}`);
  console.log(`  tokens total: ${summary.tokensUsed}`);
  console.log(`  rows: ${rows.length} ${JSON.stringify(tally)}`);
  console.log(`  output: ${OUT_PATH}`);
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
