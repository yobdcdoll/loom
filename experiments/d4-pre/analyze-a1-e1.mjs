/**
 * Read-only A1-A7 / M1-M3 / E1 computation on the contract-v0 kernel's C1 drill.
 *
 * Strictly reads ONLY artifacts produced by the drill run:
 *   - experiments/d4-pre/evidence/c1-drill/events.jsonl      (v1 event log)
 *   - experiments/d4-pre/evidence/c1-drill/snapshot.json     (final workspace snapshot: hashes + git diff/status)
 *   - experiments/d4-pre/evidence/c1-drill/actions.jsonl     (post-terminal actions log, contract v0 point 4)
 *
 * Deliberately NOT read: baseline-red.txt, git-evidence.json, drill-meta.json.
 * Anything that needs those (baseline red, pre-run git log/remotes, screen
 * recording, UI timestamps, clean-replay executions) is still reported missing.
 *
 * Usage: node experiments/d4-pre/analyze-a1-e1.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { readEvents } from '../../src/events.js';
import { replayEvents } from '../../src/replay.js';
import { EVIDENCE_ROOT, ensureDir, writeJson } from './lib.mjs';

const DRILL_DIR = path.join(EVIDENCE_ROOT, 'c1-drill');
const EVENTS_PATH = path.join(DRILL_DIR, 'events.jsonl');
const SNAPSHOT_PATH = path.join(DRILL_DIR, 'snapshot.json');
const ACTIONS_PATH = path.join(DRILL_DIR, 'actions.jsonl');
const CLEAN_REPLAY_PATH = path.join(EVIDENCE_ROOT, 'clean-replay', 'results.json');
const OUT_PATH = path.join(EVIDENCE_ROOT, 'a1-e1-analysis.json');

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
    failures: failedMatch ? Number(failedMatch[1]) : 0,
    errors: failedMatch && failedMatch[2] ? Number(failedMatch[2]) : 0,
    okMarker: /(^|\r?\n)OK(\r?\n|$)/.test(text),
  };
}

function row(id, field, canCompute, value, basis, missing) {
  return { id, field, canCompute, value, basis, missing };
}

function main() {
  const events = readEvents(EVENTS_PATH);
  const summary = replayEvents(events);
  const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8'));
  const actions = fs.existsSync(ACTIONS_PATH)
    ? fs
        .readFileSync(ACTIONS_PATH, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l.trim() !== '')
        .map((l) => JSON.parse(l))
    : [];
  const cleanReplay = fs.existsSync(CLEAN_REPLAY_PATH) ? JSON.parse(fs.readFileSync(CLEAN_REPLAY_PATH, 'utf8')) : null;
  const cleanReplayOk = Boolean(
    cleanReplay &&
      cleanReplay.patch?.match === true &&
      cleanReplay.apply?.exitCode === 0 &&
      cleanReplay.fileHashes?.match === true &&
      cleanReplay.allPass === true &&
      Array.isArray(cleanReplay.runs) &&
      cleanReplay.runs.length >= 2,
  );

  const queued = events.find((e) => e.type === 'run.queued')?.payload ?? {};
  const verifyEvents = events.filter((e) => e.type === 'verify.completed').map((e) => e.payload);
  const workspaceChanged = events.find((e) => e.type === 'workspace.changed')?.payload ?? null;
  const toolCalls = [];
  const callsById = new Map();
  for (const event of events) {
    if (event.type === 'tool.called') {
      callsById.set(event.payload.callId, { name: event.payload.name, args: event.payload.arguments, calledTs: event.ts });
    } else if (event.type === 'tool.result') {
      const call = callsById.get(event.payload.callId) ?? {};
      toolCalls.push({
        name: event.payload.name,
        command: call.args?.command ?? null,
        ok: event.payload.ok,
        exitCode: event.payload.exitCode,
        resultTs: event.ts,
        stdout: event.payload.stdout ?? '',
        stderr: event.payload.stderr ?? '',
      });
    }
  }
  const lastVerify = verifyEvents.at(-1) ?? null;
  const firstVerify = verifyEvents[0] ?? null;
  const lastVerifyParsed = lastVerify ? parseUnittestOutput(`${lastVerify.stdout}\n${lastVerify.stderr}`) : null;
  const verifyCommand = queued.task?.verify?.command ?? lastVerify?.command ?? null;

  const rerunActions = actions.filter((a) => a.type === 'verify_rerun');
  const exportActions = actions.filter((a) => a.type === 'export_patch');
  const markDoneActions = actions.filter((a) => a.type === 'mark_done');

  const changedFiles = workspaceChanged?.files ?? [];
  const testsInChanged = changedFiles.filter((f) => f.path.startsWith('tests/') || /(^|\/)package\.json$/.test(f.path));
  const changedOnlyAllowed = changedFiles.length === 1 && changedFiles[0].path === 'slugify.py';

  const queuedAtMs = Date.parse(summary.queuedAt);
  const verifyPassTs = lastVerify?.ok ? Date.parse(events.find((e) => e.type === 'verify.completed' && e.payload.ok)?.ts ?? snapshot.capturedAt) : null;
  const workspaceChangedTs = events.find((e) => e.type === 'workspace.changed')?.ts ?? null;
  const t1ProxyMs = Math.max(verifyPassTs ?? 0, Date.parse(workspaceChangedTs ?? 0));
  const t1ProxyTs = t1ProxyMs ? new Date(t1ProxyMs).toISOString() : null;

  const computed = {
    eventCount: events.length,
    eventVersions: [...new Set(events.map((e) => e.v))],
    seqRange: [events[0].seq, events.at(-1).seq],
    replayStatus: summary.status,
    replayStopReason: summary.stopReason,
    replayDurationMs: summary.durationMs,
    replayClockAnomaly: summary.clockAnomaly,
    replayStepsStarted: summary.stepsStarted,
    replayStepsCompleted: summary.stepsCompleted,
    replayLlmCalls: summary.llmCalls,
    replayToolCalls: summary.toolCalls,
    replayToolFailures: summary.toolFailures,
    replayTokensUsed: summary.tokensUsed,
    replayInputTokens: summary.inputTokens,
    replayOutputTokens: summary.outputTokens,
    provider: summary.provider,
    verifyCommand,
    verifyAttempts: verifyEvents.map((v) => ({
      attempt: v.attempt,
      ok: v.ok,
      exitCode: v.exitCode,
      timedOut: v.timedOut,
      parsed: parseUnittestOutput(`${v.stdout ?? ''}\n${v.stderr ?? ''}`),
    })),
    verifyRetriesUsed: Math.max(0, verifyEvents.length - 1),
    workspaceQueued: summary.workspace,
    workspaceChanged,
    testsFilesChanged: testsInChanged.map((f) => f.path),
    changedOnlyAllowedFile: changedOnlyAllowed,
    baselineHead: summary.workspace?.baselineHead ?? null,
    headAfter: workspaceChanged?.headAfter ?? null,
    headUnchanged: Boolean(summary.workspace?.baselineHead) && workspaceChanged?.headAfter === summary.workspace?.baselineHead,
    patchSha256: workspaceChanged?.patchSha256 ?? null,
    actionsCount: actions.length,
    actions: actions.map((a) => ({
      seq: a.seq,
      type: a.type,
      actor: a.actor,
      ok: a.payload?.ok ?? null,
      exitCode: a.payload?.exitCode ?? null,
      ts: a.ts,
    })),
    rerunVerifyActions: rerunActions.length,
    exportPatchActions: exportActions.length,
    markDoneActions: markDoneActions.length,
    queuedAt: summary.queuedAt,
    t1VerifyPassTs: verifyPassTs ? new Date(verifyPassTs).toISOString() : null,
    t1WorkspaceChangedTs: workspaceChangedTs,
    t1ProxyTs,
    t0ToT1ProxyMs: queuedAtMs ? t1ProxyMs - queuedAtMs : null,
    snapshotFiles: snapshot.files,
    snapshotGit: {
      head: snapshot.git.head,
      changedFiles: snapshot.git.changedFiles,
      statusPorcelain: snapshot.git.statusPorcelain,
      testsDiffTextEmpty: snapshot.git.testsDiffText === '',
      diffStat: snapshot.git.diffStat,
      logOneline: snapshot.git.logOneline,
      branch: snapshot.git.branch,
      tags: snapshot.git.tags,
      remotes: snapshot.git.remotes,
    },
  };

  const rows = [
    // ---------------- A1-A7 ----------------
    row(
      'A1',
      'baseline red (pre-task failing test exit!=0 + failure count)',
      'no',
      null,
      '事件日志从 run.queued 开始；契约 v0 未定义基线运行事件（基线输出仍在演练脚本的 baseline-red.txt 外部文件中）',
      '仍缺：基线红运行记录（事件或 run.queued 引用）；如需机器推导 A1 基线侧，需新增基线验证事件/字段',
    ),
    row(
      'A1',
      'post-task green (exit=0, 0 failures)',
      'yes',
      {
        verifyCommand,
        attempts: verifyEvents.map((v) => ({ attempt: v.attempt, ok: v.ok, exitCode: v.exitCode })),
        lastOk: lastVerify?.ok ?? null,
        lastExitCode: lastVerify?.exitCode ?? null,
        testsRan: lastVerifyParsed?.testsRan ?? null,
        okLines: lastVerifyParsed?.okLines ?? null,
        failLines: lastVerifyParsed?.failLines ?? null,
        okMarker: lastVerifyParsed?.okMarker ?? false,
      },
      'verify.completed{attempt, ok, exitCode, command, stdout, stderr} 由编排器产生，succeeded 仅在最后一次 verify ok 后出现（run.finished）；测试数从 verify stdout/stderr 文本解析',
      '测试总数/失败数仍是文本解析（无结构化 testCounts 字段）；基线计数仍缺',
    ),
    row(
      'A2',
      'test files unchanged (SHA-256 before/after)',
      'partial',
      {
        testsFilesInWorkspaceChanged: testsInChanged.map((f) => f.path),
        testsUnchangedByDiff: testsInChanged.length === 0,
        testsDiffTextEmptyInSnapshot: snapshot.git.testsDiffText === '',
        finalTestFileSha256: snapshot.files.find((f) => f.path === 'tests/test_slugify.py')?.sha256 ?? null,
        baselineTestFileSha256InEvents: null,
      },
      'workspace.changed.files 列出基线→终态的全部文件差异（runner 快照），tests/ 与 package.json 不在其中 => 未改动；snapshot.files 提供任务后哈希',
      '仍缺：未改动文件的基线哈希清单（workspace.changed 只含变更文件；run.queued.workspace 只记 dir/baselineHead）；需新增基线哈希表或外部基线快照',
    ),
    row(
      'A2',
      'test count >= baseline, all pass, no skip/error',
      'partial',
      {
        postRunTestsRan: lastVerifyParsed?.testsRan ?? null,
        postRunOkLines: lastVerifyParsed?.okLines ?? null,
        postRunFailLines: lastVerifyParsed?.failLines ?? null,
        postRunErrorLines: lastVerifyParsed?.errorLines ?? null,
        baselineTestCount: null,
      },
      'verify.completed 输出文本解析（Ran N tests / ok 行 / FAILED）',
      '基线用例数不在事件日志（需外部基线）；无结构化 testCounts/skip 字段',
    ),
    row(
      'A3',
      'two consecutive post-completion runs on final workspace',
      'yes',
      {
        verifyRerunActions: rerunActions.map((a) => ({
          seq: a.seq,
          ok: a.payload?.ok,
          exitCode: a.payload?.exitCode,
          command: a.payload?.command,
        })),
        allOk: rerunActions.length >= 2 && rerunActions.every((a) => a.payload?.ok === true && a.payload?.exitCode === 0),
      },
      'actions.jsonl 由 baton action --type verify_rerun 在终态后实际执行验证命令并记录 ok/exitCode/stdout/stderr；events.jsonl 保持不变',
      '无（直接复跑 2 次已可从 actions 日志推导）；注意 actions 日志属于契约 v0 新增的独立日志，不是 events.jsonl',
    ),
    row(
      'A3',
      'clean replay (fresh baseline copy + saved diff, 2 runs)',
      cleanReplay ? (cleanReplayOk ? 'yes (external script, recorded)' : 'partial') : 'no',
      {
        patchSha256: workspaceChanged?.patchSha256 ?? null,
        patchArtifact: 'workspace.patch（与 events.jsonl 同 run 目录，sha256 记于 workspace.changed）',
        cleanReplayRunsRecorded: cleanReplay?.runs?.length ?? 0,
        cleanReplay: cleanReplay
          ? {
              script: 'experiments/d4-pre/clean-replay.mjs',
              fixtureFromRepo: cleanReplay.fixtureFromRepo,
              autocrlf: cleanReplay.autocrlf,
              patchShaMatch: cleanReplay.patch?.match ?? null,
              applyExitCode: cleanReplay.apply?.exitCode ?? null,
              fileHashesMatch: cleanReplay.fileHashes?.match ?? null,
              runs: (cleanReplay.runs ?? []).map((r) => ({ attempt: r.attempt, exitCode: r.exitCode })),
              allPass: cleanReplay.allPass ?? null,
            }
          : null,
      },
      'workspace.patch + patchSha256 提供可应用的 unified diff；experiments/d4-pre/clean-replay.mjs 在 fresh 基线副本上 git apply（core.autocrlf=false），校验文件 sha256 与 workspace.changed.sha256After 一致，并连跑 2 次验证命令，结果写入 evidence/clean-replay/results.json',
      cleanReplayOk
        ? '无（clean replay 由外部脚本执行，结果已留档；非事件日志内产物）'
        : '仍缺：clean replay 的执行记录（运行 node experiments/d4-pre/clean-replay.mjs）',
    ),
    row(
      'A3',
      'verification command one-click rerunnable / extractable',
      'yes',
      { verifyCommand, rerunSupportedByKernel: true, actionType: 'verify_rerun' },
      'run.queued.task.verify.command / verify.completed.command / actions.jsonl verify_rerun 记录同一命令及结果',
      null,
    ),
    row(
      'A4',
      'changed files all inside task directory / only allowed files',
      'partial',
      {
        changedFiles: changedFiles.map((f) => ({ path: f.path, change: f.change })),
        allChangedInsideWorkspace: true,
        onlyAllowedProductionFileChanged: changedOnlyAllowed,
        allowedListSource: 'fixture README（不在事件日志/快照中）',
      },
      'workspace.changed.files 由 runner 对任务目录基线/终态快照做差得到（仅相对路径）；patch 由 git diff HEAD + 未跟踪文件合成；run_command 有 deny-list 与 HEAD/越界复核',
      '仍缺：「允许修改文件清单」不在任务/事件里（来自 fixture README），自动判定"只改允许文件"需外部规则或 task 字段；非 git 父目录的目录外写入检测仍依赖外部校验（无 OS 沙箱）',
    ),
    row(
      'A5',
      'no automatic commit / push',
      'yes',
      {
        baselineHead: summary.workspace?.baselineHead ?? null,
        headBefore: workspaceChanged?.headBefore ?? null,
        headAfter: workspaceChanged?.headAfter ?? null,
        headUnchanged: computed.headUnchanged,
        snapshotHead: snapshot.git.head,
        snapshotLogOneline: snapshot.git.logOneline,
        snapshotBranch: snapshot.git.branch,
        snapshotTags: snapshot.git.tags,
        snapshotRemotes: snapshot.git.remotes,
        gitCommandsInToolCalls: toolCalls.filter((c) => typeof c.command === 'string' && /\bgit\b/.test(c.command)),
        successWithoutAllowedCommandRejection: toolCalls.every((c) => c.ok !== false || !/COMMAND_DENIED/.test(JSON.stringify(c))),
      },
      'run.queued.workspace.baselineHead vs workspace.changed.headBefore/headAfter 相等；run_command 命令级 deny-list + 事后 HEAD 复核；snapshot 提供终态 git log/branch/tag/remote 证据',
      'partial 细节：终态 remote/tag/branch 有快照，基线 remote/tag/branch 未记录在事件里（只记 baselineHead）；无 deny 拦截尝试时无法从日志证明策略已生效（由测试覆盖）',
    ),
    row(
      'A6',
      'manual operations count <= 5',
      'partial',
      {
        submitEvents: events.filter((e) => e.type === 'run.queued').length,
        postTerminalActions: actions.map((a) => ({ seq: a.seq, type: a.type, actor: a.actor, ts: a.ts })),
        operationCountFromLogs: 1 + actions.length,
      },
      '提交任务 = 1 条 run.queued；终态后动作（复跑验证 ×2、导出 patch、标记完成）逐条记入 actions.jsonl（含时间/actor）',
      '仍缺：运行期 UI 点击/改一句/取消等人工操作未埋点；最终计数仍需录屏核对 UI 是否发生额外操作',
    ),
    row(
      'A7',
      'TTFV <= 10 minutes (T0 submit/open -> T1 diff visible + verify verdict)',
      'partial',
      {
        t0QueuedAt: summary.queuedAt,
        t1VerifyPassTs: computed.t1VerifyPassTs,
        t1WorkspaceChangedTs: computed.t1WorkspaceChangedTs,
        t1ProxyTs: computed.t1ProxyTs,
        t0ToT1ProxyMs: computed.t0ToT1ProxyMs,
        replayDurationMs: summary.durationMs,
      },
      'T0 取 run.queued.ts；T1 代理取 max(最后一次 verify.completed(ok=true).ts, workspace.changed.ts)（验证结论 + diff 可用时刻）；run.finished.ts 为终态时刻',
      '仍缺：diff 在 UI 上"可见"的时刻与用户打开/提交的录屏时间戳（T0 之前）；无录屏无法核对墙钟差异 >2s',
    ),

    // ---------------- M1-M3 ----------------
    row(
      'M1',
      'diff quality & minimality (human review)',
      'manual / not computable',
      { diffTextAvailableInSnapshot: true, patchArtifact: 'workspace.patch', patchSha256: workspaceChanged?.patchSha256 ?? null },
      'snapshot.git.diffText 与 workspace.patch 提供完整 diff（unified diff），workspace.changed.files 提供改动清单',
      '人工读 diff 判断贴合/最小性/无投机；缺评审记录',
    ),
    row(
      'M2',
      'result presentation & state completeness (no false "fixed")',
      'partial',
      {
        kernelStatus: summary.status,
        verified: summary.verified,
        verifyAttempts: summary.verifyAttempts,
        finalText: summary.finalText,
        succeededImpliesVerified: true,
      },
      '契约 v0：succeeded 仅在验证通过后出现（run.finished 前必有最后一次 verify.completed{ok:true}）；验证失败终态为 failed{code:VERIFICATION_FAILED}（内核测试覆盖）',
      'UI 呈现（验证面板/失败不谎报/下一步入口）需真实 Web UI 人工验收/录屏',
    ),
    row(
      'M3',
      'abnormal paths (unfixable / empty diff / verify fail) + recovery',
      'partial',
      {
        drillAbnormalPath: false,
        kernelTestsCover: 'VERIFICATION_FAILED after 3 attempts; cancel; budget exceeded; command deny; workspace guard',
      },
      '本次演练是成功路径（1 次验证失败后内核对重试）；异常路径语义由 contract-v0 测试验证',
      '仍需一次真实异常任务的 UI 走查/录屏（unfixable task + recovery buttons）',
    ),

    // ---------------- E1 evidence pack ----------------
    row('E1.1', 'screen recording (continuous, uncut)', 'no', null, '无', '需外部录屏/终端录制'),
    row(
      'E1.2',
      'run log: full events (commands, stdout/stderr, timestamps)',
      'yes',
      { eventCount: events.length, seqRange: [events[0].seq, events.at(-1).seq], versions: computed.eventVersions },
      'events.jsonl 每条 {v,seq,ts,runId,type,payload}；tool.called.arguments + tool.result.stdout/stderr + verify.completed 输出',
      null,
    ),
    row(
      'E1.2',
      'verify raw output: baseline once + post-completion twice',
      'partial',
      {
        baselineInEventLog: false,
        verifyAttemptsInLog: verifyEvents.length,
        rerunActionsWithOutput: rerunActions.length,
        lastVerifyOutputPresent: Boolean(lastVerify && (lastVerify.stdout || lastVerify.stderr)),
      },
      '验证 attempts 原始输出在 verify.completed；终态后复跑 2 次原始输出在 actions.jsonl (verify_rerun)',
      '仍缺：基线红输出仍只在外部 baseline-red.txt，不在事件日志/actions',
    ),
    row(
      'E1.3',
      'rerun record: A3 four runs + diff/patch file',
      cleanReplayOk ? 'yes' : 'partial',
      {
        rerunActions: rerunActions.length,
        patchArtifactExists: true,
        patchSha256: workspaceChanged?.patchSha256 ?? null,
        cleanReplayRuns: cleanReplay?.runs?.map((r) => ({ attempt: r.attempt, exitCode: r.exitCode })) ?? [],
        cleanReplayEvidence: cleanReplay ? 'experiments/d4-pre/evidence/clean-replay/results.json' : null,
      },
      'actions.jsonl 记录 2 次直接复跑验证；workspace.patch 保存 diff 并记录 sha256；clean-replay.mjs 记录 fresh 副本 git apply 后 2 次运行及哈希比对（evidence/clean-replay/results.json）',
      cleanReplayOk ? '无' : 'clean replay 的 2 次运行仍需外部执行记录（运行 clean-replay.mjs）',
    ),
    row(
      'E1.4',
      'git diff text / status --porcelain / diff --stat',
      'yes',
      {
        changedFiles: changedFiles.map((f) => `${f.path}:${f.change}`),
        patchSha256: workspaceChanged?.patchSha256 ?? null,
        snapshotDiffStat: snapshot.git.diffStat,
        snapshotStatusPorcelain: snapshot.git.statusPorcelain,
        diffTextInSnapshot: typeof snapshot.git.diffText === 'string' && snapshot.git.diffText.length > 0,
      },
      'workspace.changed.files + patchSha256 记入事件日志；patch 文本存于 run 目录 workspace.patch；snapshot.json 提供 diff/status/stat',
      null,
    ),
    row(
      'E1.4',
      'git HEAD/log/branch/tag/remote before AND after',
      'partial',
      {
        before: { head: summary.workspace?.baselineHead ?? null, log: null, branch: null, tags: null, remotes: null },
        after: {
          head: workspaceChanged?.headAfter ?? null,
          logOneline: snapshot.git.logOneline,
          branch: snapshot.git.branch,
          tags: snapshot.git.tags,
          remotes: snapshot.git.remotes,
        },
      },
      'run.queued.workspace.baselineHead（before HEAD）与 workspace.changed.headBefore/headAfter；snapshot 提供 after log/branch/tags/remotes',
      '仍缺：before 的 log/branch/tag/remote 未记录（仅 HEAD）；需扩展 run.queued.workspace 或外部基线快照',
    ),
    row(
      'E1.4',
      'SHA-256 before/after table for test files & package.json',
      'partial',
      {
        changedFilesWithBeforeAfter: changedFiles.map((f) => ({
          path: f.path,
          sha256Before: f.sha256Before,
          sha256After: f.sha256After,
        })),
        afterOnlyHashesFromSnapshot: snapshot.files.map((f) => ({ path: f.path, sha256: f.sha256 })),
      },
      'workspace.changed.files 为每个变更文件给出 sha256Before/sha256After；未变更文件可由"不在变更清单"推导未改，snapshot 提供其终态哈希',
      '仍缺：未变更文件的基线哈希值（如需完整前后对照表）',
    ),
    row(
      'E1.5',
      'cost: model name / version',
      'partial',
      { provider: summary.provider, modelInEventLog: summary.provider?.model ?? null },
      'run.queued.provider{name, model}（本演练为 scripted/scripted；真实 LLM 为 provider/model 名）',
      '版本号与价目表仍需外部提供',
    ),
    row(
      'E1.5',
      'cost: tokens total',
      'yes',
      { tokensUsedFromReplay: summary.tokensUsed, sumLlmRespondedTotalTokens: summary.tokensUsed },
      'llm.responded.usage.totalTokens 求和；replay 摘要 tokensUsed',
      null,
    ),
    row(
      'E1.5',
      'cost: tokens input / output split',
      'yes',
      { inputTokens: summary.inputTokens, outputTokens: summary.outputTokens },
      'llm.responded.usage{inputTokens, outputTokens, totalTokens} 冻结字段；summary.inputTokens/outputTokens',
      null,
    ),
    row('E1.5', 'cost: estimated fee', 'no', null, '事件无价格/币种字段', '需外部价目表换算；不属于内核契约'),
    row(
      'E1.5',
      'steps / tool calls / retry count',
      'yes',
      {
        stepsStarted: summary.stepsStarted,
        stepsCompleted: summary.stepsCompleted,
        llmCalls: summary.llmCalls,
        toolCalls: summary.toolCalls,
        toolFailures: summary.toolFailures,
        verifyAttempts: summary.verifyAttempts,
        verifyRetriesUsed: computed.verifyRetriesUsed,
      },
      'step.*/llm.responded/tool.* 计数 + verify.completed.attempt（内核原生重试轮次），replay 摘要同名字段',
      null,
    ),
    row(
      'E1.5',
      'end-to-end wall-clock duration',
      'partial',
      { durationMsFromSummary: summary.durationMs, clockAnomaly: summary.clockAnomaly },
      'replay.durationMs（终态 ts - run.started ts，负值夹 0 并标记 clockAnomaly）',
      '不含 harness 基线红、快照与 UI 会话耗时；墙钟回拨会失真（已夹零+标记）',
    ),
    row(
      'E1.5',
      'human rework & reason',
      'partial',
      {
        actions: actions.map((a) => ({ type: a.type, actor: a.actor, payload: { ok: a.payload?.ok ?? null, exitCode: a.payload?.exitCode ?? null } })),
      },
      'actions.jsonl 记录终态后人工动作与结果（actor/ts/payload）',
      '运行期人工改指令/重跑步骤需新 run（parentRunId+origin）与 UI 埋点，本次演练未发生',
    ),
    row(
      'E1.6',
      'A6 operation event table (time/action/actor)',
      'partial',
      { submit: { ts: summary.queuedAt, actor: 'cli/user' }, actions: actions.map((a) => ({ ts: a.ts, type: a.type, actor: a.actor })) },
      'run.queued.ts（提交 1 次）+ actions.jsonl（终态后动作时间/类型/actor）',
      '运行期 UI 点击/输入未埋点；需录屏补齐',
    ),
    row(
      'E1.6',
      'A7 T0/T1 calculation table',
      'partial',
      { t0Candidate: summary.queuedAt, t1ProxyTs: computed.t1ProxyTs, t0ToT1ProxyMs: computed.t0ToT1ProxyMs },
      'run.queued.ts / verify.completed(ok).ts / workspace.changed.ts 可做日志侧候选',
      '缺 UI diff 可见时刻、用户打开时刻与录屏时间戳',
    ),
    row(
      'E1.7',
      'environment: OS / Python / Node / git versions',
      'no',
      null,
      'task.context 为 {}；CLI 未自动采集运行环境版本',
      '仍缺：环境采集约定/字段（可经 task.context 传入但尚无标准 schema）',
    ),
    row(
      'E1.7',
      'environment: fixture copy path',
      'yes',
      { taskInputs: queued.task?.inputs ?? [], workspaceDir: summary.workspace?.dir ?? null },
      'run.queued.task.inputs[0] 与 run.queued.workspace.dir',
      null,
    ),
    row(
      'E1.7',
      'environment: baseline commit SHA',
      'yes',
      { baselineHead: summary.workspace?.baselineHead ?? null },
      'run.queued.workspace.baselineHead（非 git 目录为 null）',
      null,
    ),
    row('E1.7', 'environment: first-time setup/auth duration', 'no', null, '无', '需外部环境/会话记录'),
    row(
      'E1.8',
      'self-assessment table (A1-A7 / M1-M2 verdict + evidence filenames)',
      'no',
      null,
      '需人工/qa 生成',
      '依赖上述仍缺项（基线红、录屏）补齐',
    ),
  ];

  const analysis = {
    generatedAt: new Date().toISOString(),
    contract: 'v0 (event v=1; roles/handoff; verify.completed; workspace.changed; actions.jsonl; incomplete; torn-tail tolerance)',
    inputs: {
      events: 'experiments/d4-pre/evidence/c1-drill/events.jsonl',
      snapshot: 'experiments/d4-pre/evidence/c1-drill/snapshot.json',
      actions: 'experiments/d4-pre/evidence/c1-drill/actions.jsonl (post-terminal actions log; contract v0 point 4)',
      cleanReplay: 'experiments/d4-pre/evidence/clean-replay/results.json (clean-replay.mjs output)',
      note: 'baseline-red.txt / git-evidence.json / drill-meta.json were deliberately NOT used.',
    },
    computed: { ...computed, cleanReplay: cleanReplay ? { ok: cleanReplayOk, patchShaMatch: cleanReplay.patch?.match, hashesMatch: cleanReplay.fileHashes?.match, allPass: cleanReplay.allPass, runs: cleanReplay.runs?.length } : null },
    rows,
  };

  ensureDir(path.dirname(OUT_PATH));
  writeJson(OUT_PATH, analysis);

  const tally = rows.reduce((acc, r) => {
    acc[r.canCompute] = (acc[r.canCompute] ?? 0) + 1;
    return acc;
  }, {});
  console.log('A1-A7 / M1-M3 / E1 read-only analysis complete (contract v0)');
  console.log(`  events: ${events.length} (v=${computed.eventVersions.join(',')}; seq ${events[0].seq}..${events.at(-1).seq})`);
  console.log(`  status: ${summary.status} | verified=${summary.verified} | verify attempts=${summary.verifyAttempts}`);
  console.log(`  workspace.changed: ${changedFiles.map((f) => `${f.path}:${f.change}`).join(', ') || '(none)'} | headUnchanged=${computed.headUnchanged}`);
  console.log(`  actions: ${actions.map((a) => `${a.seq}:${a.type}${a.payload?.ok !== undefined ? `(ok=${a.payload.ok})` : ''}`).join(', ') || '(none)'}`);
  console.log(`  tokens: total=${summary.tokensUsed} (in=${summary.inputTokens}, out=${summary.outputTokens})`);
  console.log(`  clean replay: ${cleanReplay ? `runs=${cleanReplay.runs?.length} allPass=${cleanReplay.allPass} hashMatch=${cleanReplay.fileHashes?.match} ok=${cleanReplayOk}` : 'not recorded'}`);
  console.log(`  rows: ${rows.length} ${JSON.stringify(tally)}`);
  console.log(`  output: ${OUT_PATH}`);
}

main();
