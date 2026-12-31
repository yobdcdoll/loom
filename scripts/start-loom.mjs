#!/usr/bin/env node
/**
 * LOOM thin-shell trial launcher (Windows double-click via start-loom.cmd,
 * or PowerShell start-loom.ps1).
 *
 * What it does:
 *   1. loads optional local config from .env if present:
 *        - <repo>/.env   (highest priority)
 *        - %USERPROFILE%/.loom/.env
 *      (keys such as ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY /
 *       ANTHROPIC_MODEL / ANTHROPIC_DEFAULT_SONNET_MODEL for the Claude Code CLI
 *       subprocess; without a .env file the current process environment is used,
 *       and Claude Code's own login configuration also works on its own).
 *      Values are NEVER printed (only key names + file path). .env is gitignored.
 *   2. prepares isolated trial copies of the bundled fixtures under the trial
 *      directory (default: %USERPROFILE%/loom-trial) without overwriting
 *      existing copies (so edits are never clobbered), with a git baseline when
 *      git is available;
 *   3. picks a free port (default 3717; if occupied by another LOOM, opens the
 *      existing page; otherwise picks the next free port);
 *   4. spawns `node bin/loom.js serve --port <port> --data-dir <trial>/data`,
 *      waits for /api/health, checks /api/agents (Claude Code availability),
 *      then opens the browser;
 *   5. prints how to stop (Ctrl+C / close the window).
 *
 * The shell itself has no LLM provider and no verification step: each task is
 * one external agent (Claude Code) subprocess wrapped by the shell.
 *
 * Usage:
 *   node scripts/start-loom.mjs [--port 3717] [--trial-dir <dir>] [--data-dir <dir>]
 *                                [--no-open] [--prepare-only] [--help]
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOM_BIN = path.join(REPO_ROOT, 'bin', 'loom.js');

const TRIAL_TASKS = [
  {
    name: 'py-slugify',
    runtime: 'Python 3（标准库）',
    goal: '实现 slugify.py 里的 slugify(text)，让 tests/ 里的测试全部通过。只改 slugify.py，不要修改测试，不要提交。',
    manualTest: 'python -m unittest discover -s tests -v',
  },
  {
    name: 'node-cart',
    runtime: 'Node.js（无依赖）',
    goal: '实现 cart.js 里的 orderTotal(items, options)，让 node --test 全部通过。只改 cart.js，不要修改 test/ 或 package.json，不要提交。',
    manualTest: 'node --test',
  },
  {
    name: 'py-duration',
    runtime: 'Python 3（标准库）',
    goal: '实现 duration.py 里的 parse_duration(text)，让 tests/ 里的测试全部通过。只改 duration.py，不要修改测试，不要提交。',
    manualTest: 'python -m unittest discover -s tests -v',
  },
];

function printHelp() {
  process.stdout.write(
    [
      'LOOM（壳版）一键试用启动器',
      '',
      '用法：',
      '  start-loom.cmd                    双击或命令行启动（默认端口 3717）',
      '  start-loom.cmd --port 3800        指定起始端口',
      '  start-loom.cmd --no-open          启动但不自动打开浏览器',
      '  start-loom.cmd --prepare-only     只准备试用目录并打印样例，不启动服务',
      '  start-loom.cmd --trial-dir <目录> 指定试用目录（默认 %USERPROFILE%\\loom-trial）',
      '',
      '配置：可选。优先读取 仓库根目录\\.env 和 %USERPROFILE%\\.loom\\.env，找不到则使用当前环境变量；',
      '.env 已加入 .gitignore，启动器只显示读了哪些键，不打印值。',
      'Claude Code 使用本机 claude.exe 自己的登录配置；如需自定义网关，可在 .env 写',
      'ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN 或 ANTHROPIC_API_KEY / ANTHROPIC_MODEL，示例见仓库根目录 .env.example。',
      '',
      '说明：LOOM 是套在 Claude Code 外面的本地壳：左侧添加项目目录，新建一句话目标的任务，',
      '实时看 Claude Code 的过程，结束后看每文件 diff 与它自己跑的命令/测试输出，导出 patch。',
      'LOOM 不设步数/时间预算、不做独立验证；测试由 Claude Code 自己跑，壳展示它的输出。',
      '',
      '停止：在启动窗口按 Ctrl+C，或直接关闭该窗口。',
      '',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const out = { port: 3717, noOpen: false, prepareOnly: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--no-open') out.noOpen = true;
    else if (a === '--prepare-only') out.prepareOnly = true;
    else if (a === '--port' && argv[i + 1]) {
      out.port = Number(argv[i + 1]);
      i += 1;
    } else if (a.startsWith('--port=')) out.port = Number(a.slice('--port='.length));
    else if (a === '--trial-dir' && argv[i + 1]) {
      out.trialDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (a.startsWith('--trial-dir=')) out.trialDir = path.resolve(a.slice('--trial-dir='.length));
    else if (a === '--data-dir' && argv[i + 1]) {
      out.dataDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (a.startsWith('--data-dir=')) out.dataDir = path.resolve(a.slice('--data-dir='.length));
    else if (a.trim() !== '') {
      process.stderr.write(`[LOOM] 未知参数：${a}（用 --help 查看用法）\n`);
      out.help = true;
    }
  }
  if (!Number.isInteger(out.port) || out.port < 1 || out.port > 65535) out.port = 3717;
  return out;
}

function parseEnvFile(file) {
  if (!fs.existsSync(file)) return null;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Load .env files; values override the current process environment ("local .env
 * first, process env as fallback"). Never prints values.
 */
function loadLocalEnv() {
  const candidates = [];
  // Precedence (lowest -> highest): legacy ~/.baton/.env (compat, pre-rename) <
  // ~/.loom/.env < <repo>/.env; process env is the final fallback.
  const legacyUserEnv = path.join(os.homedir(), '.baton', '.env');
  const userEnv = path.join(os.homedir(), '.loom', '.env');
  const repoEnv = path.join(REPO_ROOT, '.env');
  if (fs.existsSync(legacyUserEnv)) candidates.push(legacyUserEnv);
  if (fs.existsSync(userEnv)) candidates.push(userEnv);
  if (fs.existsSync(repoEnv)) candidates.push(repoEnv);

  const applied = new Map();
  const loadedFiles = [];
  for (const file of candidates) {
    const values = parseEnvFile(file);
    if (!values) continue;
    loadedFiles.push(file);
    for (const [key, value] of Object.entries(values)) {
      if (value === '') continue;
      process.env[key] = value;
      applied.set(key, path.basename(file));
    }
  }
  return { loadedFiles, applied };
}

function maskKeyList(keys) {
  // Only names are reported, never values.
  return keys.filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)).join(', ');
}

function tryGitBaseline(dir) {
  try {
    const run = (args) =>
      spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    const probe = run(['--version']);
    if (probe.error || probe.status !== 0) return { ok: false, reason: 'git 不可用' };
    const init = run(['init']);
    if (init.status !== 0) return { ok: false, reason: 'git init 失败' };
    run(['config', 'core.autocrlf', 'false']);
    const add = run(['add', '-A']);
    if (add.status !== 0) return { ok: false, reason: 'git add 失败' };
    const commit = run(['-c', 'user.name=LOOM', '-c', 'user.email=loom@local', 'commit', '-m', 'baseline']);
    if (commit.status !== 0) return { ok: false, reason: 'git commit 失败' };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err?.message ?? String(err) };
  }
}

/**
 * Trial directory: default ~/loom-trial. Rename compatibility: if the new
 * directory does not exist yet but the legacy ~/baton-trial (pre-rename) does,
 * migrate it (rename) so trial copies/data from before the rename are kept; if
 * the rename fails, keep using the legacy directory in place.
 */
function resolveTrialDir(explicit) {
  if (explicit) return explicit;
  const next = path.join(os.homedir(), 'loom-trial');
  const legacy = path.join(os.homedir(), 'baton-trial');
  if (!fs.existsSync(next) && fs.existsSync(legacy)) {
    try {
      fs.renameSync(legacy, next);
      return next;
    } catch {
      return legacy;
    }
  }
  return next;
}

function prepareTrial(trialDir) {
  fs.mkdirSync(trialDir, { recursive: true });
  const results = [];
  for (const task of TRIAL_TASKS) {
    const srcDir = path.join(REPO_ROOT, 'fixtures', task.name);
    const dstDir = path.join(trialDir, task.name);
    const existed = fs.existsSync(dstDir) && fs.readdirSync(dstDir).length > 0;
    let copied = false;
    let git = null;
    if (!existed) {
      fs.cpSync(srcDir, dstDir, { recursive: true });
      copied = true;
      git = tryGitBaseline(dstDir);
    }
    results.push({ ...task, dir: dstDir, copied, existed, git });
  }
  const lines = [
    'LOOM（壳版）试用任务清单（由 start-loom 自动生成）',
    '',
    '每个样例都在自己的副本目录里进行；原始 fixtures/ 不会被改动。',
    '这些样例初始测试是失败的（故意的）：Claude Code 要改代码让它通过。',
    '',
    '怎么用：',
    '  1. 启动后在页面左侧点「＋ 添加项目」，填入下面任意一个目录路径（也可以用你自己任意本地小仓库）。',
    '  2. 点「新建任务」，写一句目标（可复制下面现成的一句），agent 选 Claude Code，权限档用默认。',
    '  3. 点「开始」：实时看 Claude Code 的过程；结束后看每文件 diff 和它自己跑的命令/测试输出。',
    '  4. 需要的话点「停止」「导出 patch」「标记完成」；历史任务随时可以点开重看。',
    '',
    '说明：LOOM 不设步数/时间预算、不做独立验证，测试由 Claude Code 自己跑，壳只展示它的输出。',
    '页面里没有「验证命令」输入框，也没有预算/计划卡。',
    '',
  ];
  for (const r of results) {
    lines.push(`== ${r.name}（${r.runtime}）==`);
    lines.push(`项目目录：${r.dir}`);
    lines.push(`目标：${r.goal}`);
    lines.push(`状态：${r.copied ? '本次已复制（初始测试失败，属于预期）' : '已存在，保留你的改动未覆盖'}`);
    lines.push(`想自己手动跑测试（可选）：cd "${r.dir}" && ${r.manualTest}`);
    lines.push('');
  }
  lines.push('重置：关闭 LOOM 后删除整个试用目录（默认 %USERPROFILE%\\loom-trial），再双击 start-loom.cmd 即可重新生成干净副本。');
  lines.push('只清历史：关闭 LOOM 后删除试用目录下的 data 文件夹。');
  lines.push('');
  try {
    fs.writeFileSync(path.join(trialDir, 'TRIAL-TASKS.txt'), lines.join('\n'), 'utf8');
  } catch {
    /* best effort */
  }
  return results;
}

function probeHealth(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const req = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      req.destroy();
      resolve(value);
    };
    req.setTimeout(timeoutMs, () => finish(null));
    req.on('error', () => finish(null));
    req.on('connect', () => {
      req.write(`GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
      let data = '';
      req.on('data', (chunk) => {
        data += String(chunk);
        if (data.includes('"ok":true')) finish(true);
      });
      req.on('end', () => finish(/"ok"\s*:\s*true/.test(data)));
    });
  });
}

async function probeAgents(url) {
  try {
    const res = await fetch(`${url}/api/agents`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const list = await res.json();
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', windowsHide: true, detached: true });
      child.on('error', () => {});
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], { stdio: 'ignore', detached: true });
      child.on('error', () => {});
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { stdio: 'ignore', detached: true });
      child.on('error', () => {});
      child.unref();
    }
    return true;
  } catch {
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printTrialTasks(prepared) {
  process.stdout.write('\n可以试这 3 个样例（在页面左侧点「＋ 添加项目」，填入目录；新建任务时复制目标）：\n');
  for (const r of prepared) {
    process.stdout.write(`\n【${r.name} · ${r.runtime}】\n  项目目录：${r.dir}\n  目标：${r.goal}\n`);
  }
}

async function printAgentStatus(url) {
  const agents = await probeAgents(url);
  if (!agents || agents.length === 0) return;
  for (const a of agents) {
    const name = a.displayName || a.id;
    if (a.available) {
      const version = a.version ? ` ${a.version}` : '';
      process.stdout.write(`agent：${name}${version}（可用）\n`);
    } else {
      process.stdout.write(`agent：${name}（不可用${a.reason ? `：${a.reason}` : ''}）\n`);
      process.stdout.write('  下一步：确认本机已安装并登录 Claude Code（命令行能运行 claude），然后刷新页面。\n');
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return 0;
  }

  process.stdout.write('==============================================\n');
  process.stdout.write(' LOOM（壳版）本地试用启动器\n');
  process.stdout.write('==============================================\n');
  process.stdout.write(`Node：${process.version}（${process.execPath}）\n`);

  const trialDir = resolveTrialDir(args.trialDir);
  const dataDir = args.dataDir ?? path.join(trialDir, 'data');

  // ---- 1) optional local config: .env preferred over process env ----
  const envInfo = loadLocalEnv();
  if (envInfo.loadedFiles.length > 0) {
    process.stdout.write(`配置文件：${envInfo.loadedFiles.join(' , ')}\n`);
    process.stdout.write(`已读取键（值不显示）：${maskKeyList([...envInfo.applied.keys()]) || '(无)'}\n`);
  } else {
    process.stdout.write('配置文件：未找到 .env（仓库根目录或 %USERPROFILE%\\.loom\\.env），将使用当前环境变量与 Claude Code 自身登录配置。\n');
  }
  process.stdout.write('agent：Claude Code（本机 claude.exe；壳只负责包装、展示和留档，不直接调用模型服务）\n');

  // ---- 2) trial copies of the bundled fixtures ----
  const prepared = prepareTrial(trialDir);
  process.stdout.write(`试用目录：${trialDir}\n`);
  for (const r of prepared) {
    process.stdout.write(
      `  - ${r.name}: ${r.copied ? '已复制干净副本' : '已存在（保留你的改动）'}${r.copied && r.git ? (r.git.ok ? '，已建 git 基线' : `，git 基线跳过（${r.git.reason}）`) : ''}\n`,
    );
  }
  process.stdout.write(`任务清单：${path.join(trialDir, 'TRIAL-TASKS.txt')}\n`);

  if (args.prepareOnly) {
    process.stdout.write('\n--prepare-only：只准备了试用目录，未启动服务。\n');
    printTrialTasks(prepared);
    return 0;
  }

  // ---- 3) pick port: reuse existing LOOM if the preferred port is already ours ----
  const preferredPort = args.port;
  if (!(await isPortFree(preferredPort))) {
    const existing = await probeHealth(preferredPort);
    if (existing) {
      const url = `http://127.0.0.1:${preferredPort}`;
      process.stdout.write(`\n检测到端口 ${preferredPort} 上已经有一个 LOOM 在运行：${url}\n`);
      if (!args.noOpen) openBrowser(url);
      process.stdout.write('已为你打开页面（没有重复启动第二个服务）。\n');
      return 0;
    }
    let freePort = null;
    for (let p = preferredPort + 1; p <= Math.min(65535, preferredPort + 20); p += 1) {
      if (await isPortFree(p)) {
        freePort = p;
        break;
      }
    }
    if (freePort === null) {
      process.stderr.write(`\n[LOOM] 端口 ${preferredPort} 被占用，且附近找不到空闲端口。请关闭占用端口的程序或用 --port 换一个端口。\n`);
      return 1;
    }
    process.stdout.write(`\n提示：端口 ${preferredPort} 被其他程序占用，自动改用端口 ${freePort}。\n`);
  }

  let port = preferredPort;
  if (!(await isPortFree(port))) {
    for (let p = preferredPort + 1; p <= Math.min(65535, preferredPort + 20); p += 1) {
      if (await isPortFree(p)) {
        port = p;
        break;
      }
    }
  }
  const url = `http://127.0.0.1:${port}`;

  // ---- 4) start the shell server and wait until it is ready ----
  process.stdout.write(`\n正在启动 LOOM 壳服务（端口 ${port}）…\n`);
  const child = spawn(
    process.execPath,
    [LOOM_BIN, 'serve', '--port', String(port), '--data-dir', dataDir],
    { cwd: REPO_ROOT, env: process.env, stdio: 'inherit' },
  );

  let ready = false;
  let exitInfo = null;
  child.on('exit', (code, signal) => {
    exitInfo = { code, signal };
  });

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (exitInfo) break;
    const health = await probeHealth(port, 600);
    if (health) {
      ready = true;
      break;
    }
    await sleep(200);
  }

  if (!ready) {
    if (!exitInfo) {
      process.stderr.write('\n[LOOM] 服务在 20 秒内没有就绪，已停止启动。\n');
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      return 1;
    }
    process.stderr.write(`\n[LOOM] 服务启动失败（退出码 ${exitInfo.code ?? exitInfo.signal ?? '未知'}）。\n`);
    process.stderr.write('处理：确认 Node.js 24+ 可用，并查看上面的报错信息；也可以先运行 start-loom.cmd --prepare-only 检查试用目录。\n');
    return 1;
  }

  process.stdout.write('\n==============================================\n');
  process.stdout.write(` LOOM（壳版）已启动：${url}\n`);
  process.stdout.write('==============================================\n');
  process.stdout.write(`数据目录：${dataDir}（项目列表与历史任务保存在这里；重复启动不会丢数据）\n`);
  await printAgentStatus(url);

  process.stdout.write('\n怎么用：\n');
  process.stdout.write('  1. 左侧点「＋ 添加项目」，填入一个本地目录路径（例如上面的样例目录）。\n');
  process.stdout.write('  2. 点「新建任务」，写一句话目标，agent 选 Claude Code，权限档用默认，点「开始」。\n');
  process.stdout.write('  3. 实时看时间线；结束后看每文件 diff 和 Claude Code 自己跑的命令/测试输出，可导出 patch。\n');
  process.stdout.write('  说明：LOOM 不设步数/时间预算、不做独立验证；测试由 Claude Code 自己跑，壳只展示它的输出。\n');

  printTrialTasks(prepared);

  process.stdout.write('\n停止方式：在这个窗口按 Ctrl+C（或直接关闭这个窗口）。\n');
  process.stdout.write('（关闭后历史任务仍保存在数据目录里，下次启动还能在左侧项目和历史列表里点开重看。）\n\n');

  if (!args.noOpen) {
    const opened = openBrowser(url);
    process.stdout.write(opened ? `已在浏览器打开 ${url}\n` : `请手动在浏览器打开 ${url}\n`);
  } else {
    process.stdout.write(`请手动在浏览器打开 ${url}\n`);
  }

  // ---- 5) stay attached; forward Ctrl+C / SIGTERM to the server ----
  return await new Promise((resolve) => {
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    child.once('exit', (code, signal) => {
      process.stdout.write(`\n[LOOM] 服务已停止（${code === null ? signal ?? '已关闭' : `退出码 ${code}`}）。\n`);
      resolve(code === null || typeof code !== 'number' ? 0 : code);
    });
  });
}

main()
  .then((code) => {
    process.exitCode = typeof code === 'number' ? code : 0;
  })
  .catch((err) => {
    process.stderr.write(`[LOOM] 启动器出错：${err?.message ?? String(err)}\n`);
    process.exitCode = 1;
  });
