(() => {
  const vw = innerWidth, vh = innerHeight;
  const doc = document.documentElement;
  const rect = (e) => { const r = e.getBoundingClientRect(); return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) }; };
  const visible = (e) => { const s = getComputedStyle(e); const r = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) > 0 && r.width > 0 && r.height > 0; };
  const describe = (e) => e.id ? ('#' + e.id) : (e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).join('.') : '') + (e.textContent && e.textContent.trim() ? ' "' + e.textContent.trim().replace(/\s+/g, ' ').slice(0, 28) + '"' : ''));
  const ints = [...document.querySelectorAll('button,input,textarea,select,summary,a')].filter(visible).map((e) => ({ el: describe(e), rect: rect(e), disabled: !!e.disabled, tabIndex: e.tabIndex }));
  const smallTargets = ints.filter((x) => x.rect.w < 32 || x.rect.h < 32);
  const offscreen = [...document.querySelectorAll('body *')].filter(visible).filter((e) => { const r = e.getBoundingClientRect(); return r.right > vw + 1 || r.left < -1; }).filter((e) => getComputedStyle(e).position !== 'fixed' && e.tagName !== 'SCRIPT').slice(0, 15).map((e) => ({ el: describe(e), rect: rect(e) }));
  const clipped = [...document.querySelectorAll('body *')].filter(visible).filter((e) => { const s = getComputedStyle(e); if (!(s.overflowX === 'hidden' || s.overflowX === 'clip' || s.textOverflow === 'ellipsis')) return false; return e.scrollWidth > e.clientWidth + 1; }).map((e) => ({ el: describe(e), sw: e.scrollWidth, cw: e.clientWidth }));
  const inputClip = [...document.querySelectorAll('input,textarea')].filter(visible).map((e) => ({ el: describe(e), tag: e.tagName, valueLen: (e.value || '').length, sw: e.scrollWidth, cw: e.clientWidth })).filter((x) => x.tag === 'INPUT' && x.sw > x.cw + 1);

  const parseColor = (s) => { const m = s.match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\)/); if (!m) return null; return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const blend = (fg, bg) => { const a = fg.a; return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 }; };
  const effBg = (el) => { const stack = []; let cur = el; while (cur) { const s = getComputedStyle(cur); const c = parseColor(s.backgroundColor); if (c && c.a > 0) stack.push(c); if (c && c.a >= 0.999) break; cur = cur.parentElement; } let bg = { r: 255, g: 255, b: 255, a: 1 }; for (let i = stack.length - 1; i >= 0; i--) bg = blend(stack[i], bg); return bg; };
  const contrastViolations = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el)) continue;
    const txt = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').trim();
    if (!txt) continue;
    const s = getComputedStyle(el);
    const fg0 = parseColor(s.color); if (!fg0) continue;
    const bg = effBg(el); const fg = blend(fg0, bg);
    const l1 = lum(fg), l2 = lum(bg); const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const fs = parseFloat(s.fontSize); const fw = parseInt(s.fontWeight, 10) || 400;
    const large = fs >= 24 || (fs >= 18.66 && fw >= 700);
    const req = large ? 3 : 4.5;
    if (ratio < req - 0.01) contrastViolations.push({ el: describe(el), text: txt.slice(0, 30), ratio: +ratio.toFixed(2), req, color: s.color, bg: `rgb(${bg.r.toFixed(0)},${bg.g.toFixed(0)},${bg.b.toFixed(0)})`, fs, fw });
  }

  const keyEls = [...document.querySelectorAll('.card, .panel-head, .timeline, .result, .verify-box, .diff-box, .actions-box, #primary-btn, button.secondary, .history-item')].filter(visible);
  const overlaps = [];
  for (let i = 0; i < keyEls.length; i++) for (let j = i + 1; j < keyEls.length; j++) {
    const a = keyEls[i], b = keyEls[j]; if (a.contains(b) || b.contains(a)) continue;
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    const ix = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left); const iy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
    if (ix > 2 && iy > 2) overlaps.push({ a: describe(a), b: describe(b), ix: +ix.toFixed(1), iy: +iy.toFixed(1) });
  }
  const btn = document.getElementById('primary-btn'); const br = btn ? rect(btn) : null;
  const btnInFirst = !!(br && br.y >= 0 && br.bottom <= vh && br.x >= 0 && br.right <= vw);
  const active = document.activeElement;
  return JSON.stringify({
    state: { status: (document.getElementById('run-status') || {}).textContent || null, resultTitle: (document.getElementById('result-title') || {}).textContent || null, goal: (document.getElementById('goal') || {}).value || null },
    viewport: { w: vw, h: vh, dpr: devicePixelRatio },
    overflowX: doc.scrollWidth > vw + 0.5, scrollWidth: doc.scrollWidth,
    overflowY: doc.scrollHeight > vh + 0.5, scrollHeight: doc.scrollHeight,
    primaryBtn: br, primaryInFirstViewport: btnInFirst,
    activeElement: active && active.id ? '#' + active.id : (active ? active.tagName.toLowerCase() : null),
    smallTargets, offscreen, clipped, inputClip, contrastViolations, overlaps,
    interactive: ints.map((x) => ({ el: x.el, w: x.rect.w, h: x.rect.h, disabled: x.disabled }))
  });
})()
