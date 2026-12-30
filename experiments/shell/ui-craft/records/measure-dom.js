(() => {
  const vis = (el) => {
    if (!el || el.hidden) return false;
    if (el.closest('[hidden]')) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  };
  const main = document.getElementById('main');
  const out = { viewport: `${innerWidth}x${innerHeight}` };
  const docEl = document.documentElement;
  out.horizontalOverflow =
    docEl.scrollWidth > docEl.clientWidth + 1 || (main && main.scrollWidth > main.clientWidth + 1);
  const sc = document.getElementById('session-scroll');
  if (sc) out.scrollerOverflowX = sc.scrollWidth > sc.clientWidth + 1;

  const pairs = new Map();
  const smallText = [];
  const weights = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    if (!n.nodeValue || !n.nodeValue.trim()) continue;
    const el = n.parentElement;
    if (!el || !vis(el)) continue;
    if (el.closest('.sr-only')) continue;
    const cs = getComputedStyle(el);
    const pair = `${parseFloat(cs.fontSize)}/${parseFloat(cs.lineHeight)}`;
    pairs.set(pair, (pairs.get(pair) || 0) + 1);
    weights.add(Number(cs.fontWeight));
    if (parseFloat(cs.fontSize) < 12) smallText.push([el.tagName, String(el.className), cs.fontSize, n.nodeValue.slice(0, 16)]);
  }
  out.fontPairs = [...pairs.entries()].sort((a, b) => b[1] - a[1]);
  out.fontWeights = [...weights].sort();
  out.smallText = smallText.slice(0, 8);
  out.fonts = {
    sans: document.fonts.check('15px Geist'),
    mono: document.fonts.check('13px Geist Mono'),
    body: `${getComputedStyle(document.body).fontSize}/${getComputedStyle(document.body).lineHeight}`,
  };

  const buttonEls = [...document.querySelectorAll('button')].filter(vis);
  out.buttonHeights = [...new Set(buttonEls.map((b) => Math.round(b.getBoundingClientRect().height)))].sort((a, b) => a - b);
  out.unusualButtons = buttonEls
    .filter((b) => ![28, 32, 52, 64].includes(Math.round(b.getBoundingClientRect().height)))
    .map((b) => [String(b.className), Math.round(b.getBoundingClientRect().height)]);
  out.smallTargets = [...document.querySelectorAll('button, summary')]
    .filter(vis)
    .filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && (r.width < 28 || r.height < 28);
    })
    .map((b) => [String(b.className), Math.round(b.getBoundingClientRect().width), Math.round(b.getBoundingClientRect().height)]);

  out.iconSizes = [
    ...new Set(
      [...document.querySelectorAll('svg.icon')]
        .filter(vis)
        .map((i) => `${Math.round(i.getBoundingClientRect().width)}x${Math.round(i.getBoundingClientRect().height)}`),
    ),
  ];

  const sidebar = document.querySelector('.sidebar');
  out.sidebarW = sidebar ? Math.round(sidebar.getBoundingClientRect().width) : null;
  const col = document.querySelector('.session-col');
  if (col && main) {
    const r = col.getBoundingClientRect();
    const cs = getComputedStyle(col);
    const pl = parseFloat(cs.paddingLeft);
    const pr = parseFloat(cs.paddingRight);
    const mainR = main.getBoundingClientRect();
    out.sessionCol = {
      innerWidth: Math.round(r.width - pl - pr),
      leftSpace: Math.round(r.left + pl - mainR.left),
      rightSpace: Math.round(mainR.right - (r.right - pr)),
    };
  }
  const composer = document.querySelector('#session-composer');
  if (composer && main) {
    const r = composer.getBoundingClientRect();
    const m = main.getBoundingClientRect();
    out.composer = {
      width: Math.round(r.width),
      left: Math.round(r.left - m.left),
      right: Math.round(m.right - r.right),
    };
  }
  const topbar = document.querySelector('.session-topbar');
  if (topbar) out.topbarH = Math.round(topbar.getBoundingClientRect().height);
  const emptyState = document.querySelector('#view-no-project:not([hidden]) .empty-state, #project-empty-state:not([hidden])');
  if (emptyState && main) {
    const r = emptyState.getBoundingClientRect();
    const m = main.getBoundingClientRect();
    out.empty = {
      width: Math.round(r.width),
      centerXOffset: Math.round(r.left + r.width / 2 - (m.left + m.width / 2)),
      centerYRatio: Number(((r.top + r.height / 2 - m.top) / m.height).toFixed(3)),
      centerYViewportRatio: Number(((r.top + r.height / 2) / innerHeight).toFixed(3)),
    };
  }
  out.primaryVisible = [...document.querySelectorAll('.primary, .send-circle')]
    .filter(vis)
    .map((b) => (b.getAttribute('aria-label') || b.textContent || '').trim());

  const turns = document.getElementById('session-turns');
  if (sc && turns && composer) {
    const prev = sc.scrollTop;
    sc.scrollTop = sc.scrollHeight;
    const kids = [...turns.children].filter(vis);
    const last = kids[kids.length - 1];
    if (last) {
      const lr = last.getBoundingClientRect();
      const cr = composer.getBoundingClientRect();
      out.bottomGap = Math.round(cr.top - lr.bottom);
    }
    out.jumpHiddenAtBottom = document.getElementById('jump-latest-btn').hidden;
    sc.scrollTop = prev;
  }
  const tray = document.getElementById('queue-tray');
  if (tray && vis(tray)) {
    out.trayHeight = Math.round(tray.getBoundingClientRect().height);
    out.visibleQueueCards = [...tray.querySelectorAll('.queue-card')].filter(vis).length;
  }
  const txt = main ? main.innerText : '';
  out.forbidden = ['run_id', 'run_2026', '退出码', 'approval:', '%USERPROFILE%', '旧原型', '权限档', '非 OS 沙箱', 'diff --git'].filter((w) =>
    txt.includes(w),
  );
  return JSON.stringify(out);
})();
