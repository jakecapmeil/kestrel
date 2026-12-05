// Motion helpers shared by the shell (index.html renderNav) and the redesigned screens (views.js).
//  - kMotion.seg(box, from): the view bar's black pill slides from the view you were on to the one you picked, instead
//    of blinking from one button to the other. The bar is rebuilt on every renderNav, so the caller hands over where
//    the pill was (kMotion.at(box)) before it rebuilds, and only within one tab; a new tab just places it.
//  - kMotion.tabs(): the same for the bottom tab bar (the pill behind the icon) and the desktop rail (the whole row).
//  - kMotion.count(el): big figures on a screen that has just arrived count up to their value.
// All of it is transform/opacity on one element, and none of it runs under prefers-reduced-motion.
(function(){
  const still = ()=> window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const wide = ()=> window.matchMedia?.('(min-width: 1024px)').matches;

  // Where a box's pill is drawn right now, in the box's own coordinates (so a scrolled bar doesn't throw it off).
  // Read from the computed style, so a bar rebuilt mid-slide carries on from where the pill actually is.
  function at(box){
    const ind = box?.querySelector(':scope > .k-ind');
    if(!ind || box.hidden) return null;
    const cs = getComputedStyle(ind);
    return { x:new DOMMatrixReadOnly(cs.transform === 'none' ? undefined : cs.transform).m41, w:parseFloat(cs.width) };
  }
  function seg(box, from){
    if(!box || box.hidden) return;
    const on = box.querySelector('.seg-btn.active');
    let ind = box.querySelector(':scope > .k-ind');
    if(!on){ ind?.remove(); box.classList.remove('k-has-ind'); return; }
    if(!ind){ ind = document.createElement('span'); ind.className = 'k-ind'; ind.setAttribute('aria-hidden', 'true'); }
    box.prepend(ind);
    box.classList.add('k-has-ind');
    const to = { x:on.offsetLeft, w:on.offsetWidth, y:on.offsetTop, h:on.offsetHeight };
    const place = (p)=>{ ind.style.transform = `translate3d(${p.x}px,0,0)`; ind.style.width = p.w + 'px'; };
    ind.style.top = to.y + 'px'; ind.style.height = to.h + 'px';
    // Put it down without a transition first (a fresh pill would otherwise slide in from the bar's left edge).
    const slide = from && (Math.abs(from.x - to.x) > 1 || Math.abs(from.w - to.w) > 1) && !still();
    ind.classList.add('k-ind-now'); place(slide ? from : to);
    void ind.offsetWidth;
    ind.classList.remove('k-ind-now');
    if(slide) place(to);
  }

  // The tab bar's buttons stay put (only .active moves), so the pill can glide from one to the next.
  let tabInd = null, lastTab = null;
  function tabs(){
    const bar = document.querySelector('.wrap > .page-tabs');
    if(!bar) return;
    const on = [...bar.querySelectorAll('.page-tab.active')].find((b)=> !b.hidden && b.offsetParent);
    if(!tabInd){ tabInd = document.createElement('span'); tabInd.className = 'k-tab-ind'; tabInd.setAttribute('aria-hidden', 'true'); bar.prepend(tabInd); }
    bar.classList.toggle('k-has-ind', !!on);
    if(!on){ tabInd.style.opacity = '0'; lastTab = null; return; }
    // Phones and tablets: the pill is the icon's. Desktop rail: the whole row.
    const t = wide() ? on : on.querySelector('svg') || on;
    const br = bar.getBoundingClientRect(), r = t.getBoundingClientRect();
    const p = { x:r.left - br.left, y:r.top - br.top, w:r.width, h:r.height };
    const moved = lastTab && lastTab !== on;
    // Same tab, same spot (renderNav runs again while a slide is under way): leave the slide alone.
    if(on === lastTab && tabInd.dataset.at === `${p.x|0},${p.y|0},${p.w|0}`) return;
    lastTab = on; tabInd.dataset.at = `${p.x|0},${p.y|0},${p.w|0}`;
    const place = ()=>{ tabInd.style.transform = `translate3d(${p.x}px,${p.y}px,0)`; tabInd.style.width = p.w + 'px'; tabInd.style.height = p.h + 'px'; tabInd.style.opacity = '1'; };
    if(!moved || still()){ tabInd.classList.add('k-ind-now'); place(); void tabInd.offsetWidth; tabInd.classList.remove('k-ind-now'); return; }
    place();
  }
  // Sizes change with the window, the fonts arriving and a phone turning: put both pills back without a slide.
  let raf = 0;
  const settle = ()=>{ cancelAnimationFrame(raf); raf = requestAnimationFrame(()=>{ lastTab = null; tabs(); const b = document.getElementById('navSegs'); if(b) seg(b, null); }); };
  window.addEventListener('resize', settle);
  document.fonts?.ready?.then(settle);

  // A figure that is just a number ("59.9", "12", "1,240") counts up from zero when its screen arrives.
  function count(el){
    if(!el || still()) return;
    el.querySelectorAll('.kv-runh, .kv-tiles b, .kv-stat b, .kv-big').forEach((n)=>{
      const t = n.firstChild;
      if(!t || t.nodeType !== 3) return;
      const m = t.textContent.match(/^(\s*)(\d{1,3}(?:,\d{3})*|\d+)(\.\d+)?(\s*)$/);
      if(!m) return;
      const whole = Number(m[2].replace(/,/g, '')), dec = m[3] ? m[3].length - 1 : 0, target = whole + (m[3] ? Number(m[3]) : 0);
      if(!(target >= 2)) return;
      const fmt = (v)=> m[1] + (m[2].includes(',') ? Math.round(v).toLocaleString('en-US') : v.toFixed(dec)) + m[4];
      const final = t.textContent, t0 = performance.now(), dur = Math.min(900, 500 + target * 4);
      n.classList.add('k-counting');
      const step = (now)=>{
        if(!t.isConnected) return;
        const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
        t.textContent = k < 1 ? fmt(target * e) : final;
        if(k < 1) requestAnimationFrame(step); else n.classList.remove('k-counting');
      };
      t.textContent = fmt(0);
      requestAnimationFrame(step);
    });
  }

  // A buzz for the big moments (start, pause, finish, a mile split, a switch flipped). Android has navigator.vibrate.
  // Safari on iPhone has none, but iOS 18 ticks the Taptic Engine when a native switch (<input type=checkbox switch>) is
  // toggled through its label, so a hidden one stands in: one tick per pulse of the pattern. The first tick happens
  // inside the tap that asked for it (iOS only answers those); later pulses are best effort.
  const iOS = /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let hx = null;
  function tick(){
    if(!hx){
      hx = document.createElement('label');
      hx.setAttribute('aria-hidden', 'true');
      hx.style.cssText = 'position:fixed;left:-200px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;';
      const i = document.createElement('input'); i.type = 'checkbox'; i.setAttribute('switch', ''); i.tabIndex = -1;
      // Its clicks and change stay here: an open menu's outside-click handler must not see them.
      for(const el of [hx, i]) for(const ev of ['click', 'change', 'input']) el.addEventListener(ev, (e)=> e.stopPropagation());
      hx.append(i); document.body.append(hx);
    }
    const f = document.activeElement;
    hx.click();
    if(f && f !== document.activeElement) f.focus?.({ preventScroll:true });
  }
  function haptic(p = 10){
    // Browsers refuse (and log) a buzz before the person has touched the page at all.
    if(navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    if(typeof navigator.vibrate === 'function'){ try { navigator.vibrate(p); } catch {} return; }
    if(!iOS || !document.body) return;
    const seq = Array.isArray(p) ? p : [p];
    tick();
    let t = 0;
    for(let k = 2; k < seq.length; k += 2){ t += (seq[k - 2] || 0) + (seq[k - 1] || 0); setTimeout(tick, t); }
  }
  // Switches answer with a tick when flipped by hand.
  document.addEventListener('change', (e)=>{ if(e.isTrusted && e.target?.matches?.('input.k-sw')) haptic(8); });

  window.kMotion = { at, seg, tabs, count, haptic };
})();
