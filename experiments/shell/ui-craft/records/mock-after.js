(() => {
  const icon = (name) => `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-${name}"></use></svg>`;
  const cardMenu = () => `<details class="menu card-menu"><summary class="icon-btn sm" title="更多操作" aria-label="更多操作">${icon('more-horizontal')}</summary><div class="menu-panel menu-panel-compact"><button type="button" class="menu-item">${icon('pencil')}<span class="btn-label">编辑</span></button><button type="button" class="menu-item danger">${icon('trash')}<span class="btn-label">删除</span></button></div></details>`;
  const card = ({ cls, text, time, seq, state, pillIcon, pill, extra = '', actionIcon, actionTitle }) => `<li class="queue-card ${cls}">
    <div class="queue-card-main">
      <div class="queue-card-text">${text}</div>
      <div class="queue-card-meta"><span class="queue-card-time">${time}</span><span class="queue-card-seq">#${seq}</span><span class="queue-card-status ${state}">${icon(pillIcon)}<span>${pill}</span></span></div>
      ${extra}
    </div>
    <div class="queue-card-actions">
      <button type="button" class="icon-btn sm queue-icon-btn" title="${actionTitle}" aria-label="${actionTitle}">${icon(actionIcon)}</button>
      ${cardMenu()}
    </div>
  </li>`;

  const tray = document.getElementById('queue-tray');
  const list = document.getElementById('queue-list');
  const status = document.getElementById('queue-status');
  const resume = document.getElementById('queue-resume-btn');
  const toggle = document.getElementById('queue-toggle-btn');
  const clear = document.getElementById('queue-clear-btn');
  const goal = document.getElementById('turn-goal');

  const mode = document.getElementById('composer-mode');
  const runningBar = document.getElementById('session-running-bar');
  const runningText = document.getElementById('session-running-text');
  const queueCount = document.getElementById('session-queue-count');
  const stopBtn = document.getElementById('session-stop-btn');
  const scroller = document.getElementById('session-scroll') || document.getElementById('session-turns');

  window.__uicraftMountQueue = { tray, list, status, resume, toggle, clear, goal, mode, runningBar, runningText, queueCount, stopBtn, scroller };

  window.__uicraftRunning = () => {
    runningBar.hidden = false;
    runningText.textContent = '运行中 · 第 6 轮 · 工作了 0:42';
    queueCount.textContent = '· 3 条排队';
    stopBtn.hidden = false;
    goal.placeholder = '这一轮还在跑，可以接着说（消息先排队）';
    mode.hidden = false;
    mode.textContent = '追加消息先排队';
    tray.hidden = false;
    status.textContent = '3 条等待发送';
    status.className = 'queue-status';
    resume.hidden = true;
    toggle.hidden = false;
    toggle.replaceChildren();
    toggle.insertAdjacentHTML('beforeend', `${icon('chevron-down')}<span class="btn-label">展开全部 3 条</span>`);
    clear.textContent = '清空队列';
    list.innerHTML =
      card({ cls: 'state-queued', text: '另外把测试输出里的失败用例名也一并贴出来。', time: '11:58:12', seq: 1, state: 'queued', pillIcon: 'clock', pill: '排队中', actionIcon: 'send', actionTitle: '立即发送' }) +
      card({ cls: 'state-failed', text: '再补充一条：完成后不要提交，也不要改测试文件。', time: '11:58:20', seq: 2, state: 'failed', pillIcon: 'alert-triangle', pill: '发送失败', extra: '<span class="queue-card-error">这一轮已经结束，未发送</span>', actionIcon: 'rotate-ccw', actionTitle: '重试' });
    const turns = document.getElementById('session-turns');
    const existing = turns.querySelector('.turn-card.mock-running');
    if (existing) existing.remove();
    const article = document.createElement('article');
    article.className = 'turn-card mock-running';
    article.dataset.status = 'running';
    article.innerHTML = `
      <div class="turn-messages">
        <div class="turn-user-msg goal">
          <div class="user-bubble"><div class="user-text">请只用 Bash 运行 node -e "setTimeout(()=>{}, 12000)"，等命令结束后只回复 SEND_NOW_A_OK。</div></div>
          <div class="turn-user-meta"><span class="turn-user-time">11:58</span></div>
        </div>
      </div>
      <div class="turn-process" style="margin-top:12px">
        <div class="turn-process-meta">运行记录 run_20261230035812_6e0f2a1c</div>
        <ol class="turn-timeline timeline">
          <li class="work-run-item"><details class="work-run" open>
            <summary class="work-run-summary">跑了 1 条命令 · 思考 1 次</summary>
            <div class="work-run-body">
              <div class="tl-item command"><div class="tl-content"><details class="tl-details command-details" open>
                <summary class="tl-summary tl-command-head"><code class="command-text">node -e "setTimeout(()=>{}, 12000)"</code><span class="chip">进行中</span></summary>
                <div class="command-output-wrap"><div class="command-output-bar"><span class="command-output-label">输出</span></div><pre class="command-output">（等待命令结束…）</pre></div>
              </details></div></div>
            </div>
          </details></li>
        </ol>
      </div>`;
    turns.appendChild(article);
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  };

  window.__uicraftPaused = () => {
    runningBar.hidden = true;
    stopBtn.hidden = true;
    goal.placeholder = '继续说点什么…';
    mode.hidden = true;
    tray.hidden = false;
    status.textContent = '队列已暂停 · 3 条未发送';
    status.className = 'queue-status paused';
    resume.hidden = false;
    toggle.hidden = false;
    toggle.replaceChildren();
    toggle.insertAdjacentHTML('beforeend', `${icon('chevron-down')}<span class="btn-label">展开全部 3 条</span>`);
    clear.textContent = '清空队列';
    list.innerHTML =
      card({ cls: 'state-paused', text: '另外把测试输出里的失败用例名也一并贴出来。', time: '11:58:12', seq: 1, state: 'paused', pillIcon: 'pause', pill: '已暂停', extra: '<span class="queue-card-note">停止时未送达，已撤回</span>', actionIcon: 'send', actionTitle: '立即发送' }) +
      card({ cls: 'state-paused', text: '再补充一条：完成后不要提交，也不要改测试文件。', time: '11:58:20', seq: 2, state: 'paused', pillIcon: 'pause', pill: '已暂停', extra: '<span class="queue-card-note">停止时未送达，已撤回</span>', actionIcon: 'send', actionTitle: '立即发送' });
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  };

  window.__uicraftFailed = () => {
    const turns = document.getElementById('session-turns');
    const cards = turns.querySelectorAll('.turn-card');
    if (cards.length) cards[cards.length - 1].hidden = true;
    const article = document.createElement('article');
    article.className = 'turn-card mock-failed';
    article.dataset.status = 'failed';
    article.innerHTML = `
      <div class="turn-messages">
        <div class="turn-user-msg goal">
          <div class="user-bubble"><div class="user-text">请只用 Bash 运行 node -e "setTimeout(()=>{}, 12000)"，等命令结束后只回复 SEND_NOW_A_OK。</div></div>
          <div class="turn-user-meta"><span class="turn-user-time">11:58</span></div>
        </div>
      </div>
      <button type="button" class="turn-summary-row" aria-expanded="false">
        <span class="turn-summary-status err" aria-hidden="true"></span>
        <span class="turn-summary-meta is-failed"><span class="turn-summary-round">第 6 轮</span><span class="turn-summary-sep"> · </span><span class="turn-summary-state err">失败</span><span class="turn-summary-sep"> · </span><span>工作了 35 秒</span><span class="turn-summary-sep"> · </span><span class="turn-summary-reason">agent 进程被强制终止了。它的输出和已产生的改动都留在下面。</span></span>
        <span class="turn-summary-toggle"><span class="turn-summary-toggle-label">查看过程 (4 步)</span>${icon('chevron-right')}</span>
      </button>
      <div class="turn-process" style="margin-top:8px" hidden>
        <div class="turn-process-meta">运行记录 run_20261230035812_6e0f2a1c · 失败</div>
        <ol class="turn-timeline timeline">
          <li class="work-run-item"><details class="work-run"><summary class="work-run-summary">跑了 1 条命令 · 失败 1 次</summary></details></li>
        </ol>
      </div>`;
    turns.appendChild(article);
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  };
})();
