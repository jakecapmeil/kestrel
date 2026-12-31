// Share a run as a picture (the Share button on a day or a session): pick a photo, choose a layout, and place the route,
// miles, time, pace, PRs and title over it. Everything happens on the device: the photo is never uploaded.
// One draw() makes both the preview and the saved picture, in a 1080-wide space, so what you place is what you get.
// Uses window.KDay (sessions, routes), window.kRecords (PR names) and the main script's people list.
(function(){
  const esc = (s)=> escapeHtml(String(s ?? ''));
  const W = 1080;
  const RED = '#e1371a';
  const DISPLAY = '"Bricolage Grotesque","Inter",system-ui,sans-serif', UI = '"Inter",system-ui,sans-serif';
  const FMT = { story:['Story', 1920], post:['Post', 1350], square:['Square', 1080], photo:['Full photo', 0] };
  const LOOK = { classic:'Classic', poster:'Poster', big:'Big miles', strip:'Strip' };
  const SHOW = { route:'Route', miles:'Miles', time:'Time', pace:'Pace', elev:'Elevation', pr:'PRs', title:'Title', brand:'Kestrel logo' };
  const BLOCKS = ['route', 'brand', 'title', 'stats', 'pr'];
  const PART = { photo:'Photo', route:'Route', title:'Title', stats:'Stats', pr:'PRs', brand:'Logo' };
  const PREF = 'kestrel.share';
  const $id = (id)=> document.getElementById(id);
  const clamp = (v, lo, hi)=> Math.min(hi, Math.max(lo, v));

  let host = null, S = null, ctx = null, frame = 0;

  // ---------------------------------------------------------------- what a day or a session says
  const runsOf = (x)=> (x?.sessions || []).filter((s)=> s.category !== 'crosstrain');
  const milesOf = (s)=>{ const a = (s.activities || []).reduce((t, z)=> t + (z.miles || 0), 0); return a || s.miles || 0; };
  function factsOf(x, src){
    const K = window.KDay, day = src === 'day';
    const ss = day ? runsOf(x) : [K.sessionOf(x, src)].filter(Boolean);
    // Summed from the runs themselves: the day's own minutes also count cross-training.
    const mi = ss.reduce((t, s)=> t + milesOf(s), 0), sec = ss.reduce((t, s)=> t + K.sessSec(s), 0);
    const el = ss.filter((s)=> s.elev_ft != null && !s.track);
    const cross = !day && ss[0]?.category === 'crosstrain';
    const date = new Date(x.date + 'T12:00:00').toLocaleDateString(undefined, { weekday:'long', month:'long', day:'numeric' });
    return {
      sessions: ss, date,
      title: ss.length === 1 ? K.sessionName(ss[0]) : `${ss.length} runs`,
      miles: mi > 0 ? { label:'Distance', v:mi.toFixed(2), u:'mi' } : null,
      time: sec > 0 ? { label:'Time', v:K.clock(sec), u:'' } : null,
      pace: !cross && mi > 0.05 && sec > 0 ? { label:'Pace', v:(!day && ss[0]?.pace) || K.clock(sec / mi), u:'/mi' } : null,
      elev: el.length ? { label:'Elev gain', v:Math.round(el.reduce((t, s)=> t + s.elev_ft, 0)).toLocaleString(), u:'ft' } : null,
    };
  }
  // The PRs to offer: the ones Kestrel found in these runs and typed ones from that day come chosen; the rest are a tap away.
  function prsOf(x, F, src){
    const out = new Map(), add = (key, label, time, on)=>{ if(time && !out.has(key)) out.set(key, { key, label, time, on }); };
    const name = (k)=> window.kRecords?.prName?.(k) || k;
    F.sessions.forEach((s)=> (s.activities || []).forEach((a)=> (a.prs || []).forEach((p)=> add(p.event, p.event.startsWith('course:') ? p.label : name(p.event), p.time, true))));
    let mine = {};
    try{ mine = JSON.parse(people.find((p)=> p.id === activePersonId)?.prs || '{}') || {}; }catch(e){ /* none saved */ }
    const only = src === 'day' || runsOf(x).length === 1;
    Object.entries(mine).forEach(([k, v])=> add(k, name(k), typeof v === 'string' ? v : v?.time, !!(only && !v?.run && v?.date === x.date)));
    return [...out.values()];
  }
  // The route of the longest run that has one.
  async function routeOf(F){
    const ids = [];
    [...F.sessions].sort((a, b)=> milesOf(b) - milesOf(a)).forEach((s)=>{
      if(s.main_id) ids.push(s.main_id);
      [...(s.activities || [])].sort((a, b)=> (b.miles || 0) - (a.miles || 0)).forEach((a)=>{ if(a.id && a.category !== 'crosstrain') ids.push(a.id); });
    });
    for(const id of new Set(ids)){ const r = await window.KDay.loadTrack(id); if(r) return r; }
    return null;
  }

  // ---------------------------------------------------------------- drawing
  const height = ()=> S.fmt === 'photo' && S.img ? Math.round(W * clamp(S.img.height / S.img.width, 0.5, 2)) : FMT[S.fmt][1] || FMT.story[1];
  const ink = ()=> S.dark ? '#0d0d0f' : '#ffffff';
  const font = (c, wt, size, fam)=>{ c.font = `${wt} ${size}px ${fam}`; };
  const wide = (c, t)=> c.measureText(t).width;
  const shown = (k)=> k === 'stats' ? items().length > 0 : k === 'route' ? S.on.route && !!S.route : k === 'pr' ? S.on.pr && S.prs.some((p)=> p.on)
    : k === 'title' ? S.on.title && !!(S.title.trim() || S.F.date) : !!S.on[k];
  const items = ()=> ['miles', 'time', 'pace', 'elev'].filter((k)=> S.on[k] && S.F[k]).map((k)=> S.F[k]);

  // Each block draws itself with its top left corner at 0,0 and returns its size. paint = false only measures.
  const DRAW = {
    route(c, paint){
      const box = { classic:[620, 480], poster:[820, 760], big:[380, 380], strip:[230, 190] }[S.look];
      const r = S.route, b = r.stats.bounds, rw = (b.e - b.w) * r.kx || 1e-6, rh = (b.n - b.s) || 1e-6;
      const lw = S.look === 'strip' ? 7 : S.look === 'big' ? 9 : 13, k = Math.min((box[0] - lw) / rw, (box[1] - lw) / rh);
      const w = rw * k + lw, h = rh * k + lw;
      if(paint){
        c.beginPath();
        r.pts.forEach((p, i)=> c[i ? 'lineTo' : 'moveTo'](lw / 2 + (p[1] - b.w) * r.kx * k, h - lw / 2 - (p[0] - b.s) * k));
        c.lineWidth = lw; c.lineCap = c.lineJoin = 'round'; c.strokeStyle = S.red ? RED : ink(); c.stroke();
      }
      return { w, h };
    },
    title(c, paint){
      const mid = S.look === 'classic', lines = [];
      font(c, 700, 62, DISPLAY);
      const words = S.title.trim().split(/\s+/).filter(Boolean);
      let line = '';
      for(const word of words){ const t = line ? line + ' ' + word : word; if(line && wide(c, t) > 860){ lines.push(line); line = word; } else line = t; }
      if(line) lines.push(line);
      let w = Math.max(0, ...lines.map((t)=> wide(c, t)));
      font(c, 600, 32, UI); w = Math.max(w, wide(c, S.F.date));
      const h = lines.length * 68 + 40;
      if(paint){
        c.fillStyle = ink(); c.textAlign = mid ? 'center' : 'left';
        font(c, 700, 62, DISPLAY); lines.forEach((t, i)=> c.fillText(t, mid ? w / 2 : 0, 50 + i * 68));
        font(c, 600, 32, UI); c.fillText(S.F.date, mid ? w / 2 : 0, lines.length * 68 + 30);
      }
      return { w, h };
    },
    stats(c, paint){
      const list = items();
      c.fillStyle = ink(); c.textAlign = 'left';
      const value = (it, x, y, size)=>{ // the number and its unit from x along the baseline y; returns the width
        font(c, 800, size, DISPLAY); const n = wide(c, it.v); if(paint) c.fillText(it.v, x, y);
        if(!it.u) return n;
        font(c, 700, size * 0.46, DISPLAY); if(paint) c.fillText(it.u, x + n + size * 0.12, y);
        return n + size * 0.12 + wide(c, it.u);
      };
      const size = (it, s)=>{ const p = paint; paint = false; const w = value(it, 0, 0, s); paint = p; return w; };
      if(S.look === 'classic'){
        font(c, 600, 34, UI);
        const w = Math.max(...list.map((it)=> Math.max(size(it, 112), (font(c, 600, 34, UI), wide(c, it.label)))));
        list.forEach((it, i)=>{
          font(c, 600, 34, UI); if(paint) c.fillText(it.label, (w - wide(c, it.label)) / 2, 30 + i * 172);
          value(it, (w - size(it, 112)) / 2, 128 + i * 172, 112);
        });
        return { w, h: list.length * 172 - 40 };
      }
      if(S.look === 'big'){
        const [first, ...rest] = list, w0 = value(first, -8, 220, 300) - 8;
        let x = 0;
        rest.forEach((it, i)=>{ if(i) x += 44; x += value(it, x, 310, 66); });
        return { w: Math.max(w0, x), h: rest.length ? 314 : 224 };
      }
      const s = S.look === 'strip' ? 62 : 82, gap = S.look === 'strip' ? 40 : 54;
      let x = 0;
      list.forEach((it, i)=>{
        if(i) x += gap;
        font(c, 600, 30, UI); if(paint) c.fillText(it.label, x, 26);
        const lw = wide(c, it.label); x += Math.max(lw, value(it, x, 46 + s * 0.74, s));
      });
      return { w: x, h: 48 + s * 0.74 };
    },
    pr(c, paint){
      const list = S.prs.filter((p)=> p.on), H = 78, mid = S.look === 'classic';
      const ws = list.map((p)=>{ font(c, 700, 38, DISPLAY); const a = wide(c, `${p.label}  `); font(c, 800, 42, DISPLAY); return 118 + a + wide(c, p.time) + 34; });
      const w = Math.max(...ws);
      if(paint) list.forEach((p, i)=>{
        const x = mid ? (w - ws[i]) / 2 : 0, y = i * (H + 14);
        c.fillStyle = RED; c.beginPath(); c.roundRect(x, y, ws[i], H, H / 2); c.fill();
        flat(c, ()=>{
          c.fillStyle = '#fff'; c.beginPath(); c.roundRect(x + 10, y + 10, 90, H - 20, (H - 20) / 2); c.fill();
          c.textAlign = 'center'; c.fillStyle = RED; font(c, 800, 36, DISPLAY); c.fillText('PR', x + 55, y + 52);
          c.textAlign = 'left'; c.fillStyle = '#fff'; font(c, 700, 38, DISPLAY); c.fillText(p.label, x + 118, y + 52);
          const a = wide(c, `${p.label}  `); font(c, 800, 42, DISPLAY); c.fillText(p.time, x + 118 + a, y + 53);
        });
      });
      return { w, h: list.length * (H + 14) - 14 };
    },
    brand(c, paint){
      font(c, 800, 40, DISPLAY);
      const w = 62 + wide(c, 'Kestrel');
      if(paint){
        c.save(); c.scale(1.9, 1.9); c.translate(-3, -3);
        c.strokeStyle = ink(); c.lineWidth = 1.7; c.lineJoin = 'round'; c.stroke(new Path2D('M5 17c4-1 7-4 9-8 1 3 3 5 6 5l7-3c-2 4-5 6-9 7l-3 6-2-5c-3 0-6-1-8-2z'));
        c.fillStyle = RED; c.beginPath(); c.arc(20.5, 12.6, 1.3, 0, 7); c.fill(); c.restore();
        c.fillStyle = ink(); c.textAlign = 'left'; c.fillText('Kestrel', 60, 36);
      }
      return { w, h: 46 };
    },
  };
  // Draws without the soft shadow (text that already sits on a solid pill).
  function flat(c, fn){ c.save(); c.shadowColor = 'transparent'; fn(); c.restore(); }

  // Where each layout puts its blocks: centres as fractions of the picture, and a scale.
  function autoPlace(c, H){
    const on = BLOCKS.filter(shown), size = {}, at = {};
    on.forEach((k)=>{ size[k] = DRAW[k](c, false); });
    const has = (k)=> on.includes(k), side = 72, room = W - 2 * side;
    const put = (k, x, y, s)=>{ at[k] = { x:(x + size[k].w * s / 2) / W, y:(y + size[k].h * s / 2) / H, s }; };
    // Stories cover the top and bottom of the picture with their own buttons.
    const top = H > 1700 ? 210 : 64, bottom = H > 1700 ? 250 : 72;
    if(S.look === 'classic'){
      const list = ['title', 'stats', 'pr', 'route', 'brand'].filter(has), gap = 56;
      const fit = list.map((k)=> Math.min(1, room / size[k].w));
      const tot = list.reduce((t, k, i)=> t + size[k].h * fit[i], 0) + gap * (list.length - 1);
      const f = Math.min(1, (H - top - bottom) / tot);
      let y = top + (H - top - bottom - tot * f) / 2;
      list.forEach((k, i)=>{ const s = f * fit[i]; put(k, (W - size[k].w * s) / 2, y, s); y += (size[k].h * fit[i] + gap) * f; });
      return at;
    }
    // The other three keep the words at the bottom left and give the route what is left above them.
    const strip = S.look === 'strip';
    const words = ['title', 'pr', 'stats'].filter(has), gap = 34, routeW = strip && has('route') ? size.route.w + 44 : 0;
    const fit = words.map((k)=> Math.min(1, (room - routeW) / size[k].w));
    const tot = words.reduce((t, k, i)=> t + size[k].h * fit[i], 0) + gap * Math.max(0, words.length - 1);
    const f = Math.min(1, (H - top - bottom) * (strip ? 0.8 : 0.62) / (tot || 1));
    let y = H - bottom - tot * f;
    const wordsTop = y;
    words.forEach((k, i)=>{ const s = f * fit[i]; put(k, side + routeW * f, y, s); y += (size[k].h * fit[i] + gap) * f; });
    if(has('brand')) put('brand', side, top, 1);
    if(has('route')){
      if(strip) put('route', side, H - bottom - Math.max(size.route.h, has('stats') ? size.stats.h * fit[words.indexOf('stats')] : 0) * f, f);
      else {
        const y0 = top + (has('brand') && S.look === 'poster' ? 76 : 0), space = Math.max(120, wordsTop - 50 - y0), s = Math.min(1, space / size.route.h);
        if(S.look === 'big') put('route', W - side - size.route.w * s, y0, s);
        else put('route', (W - size.route.w * s) / 2, y0 + (space - size.route.h * s) / 2, s);
      }
    }
    return at;
  }
  function placed(c, H){
    const auto = autoPlace(c, H), out = [];
    BLOCKS.filter(shown).forEach((k)=>{
      const p = S.pos[k] || auto[k], z = DRAW[k](c, false);
      out.push({ k, x:p.x * W, y:p.y * H, s:p.s, w:z.w * p.s, h:z.h * p.s });
    });
    return out;
  }
  // scale: canvas pixels per unit. ui: the preview's selection box and centre guides, never in the saved picture.
  function draw(c, scale, ui){
    const H = height();
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.textBaseline = 'alphabetic';
    c.fillStyle = S.dark ? '#f5f2ea' : '#17171a'; c.fillRect(0, 0, W, H);
    if(S.img){
      const f = photoBox(H);
      c.imageSmoothingQuality = 'high';
      c.drawImage(S.img, f.x, f.y, f.w, f.h);
      if(S.shade){ c.fillStyle = `rgba(${S.dark ? '255,255,255' : '0,0,0'},${S.shade / 100})`; c.fillRect(0, 0, W, H); }
    }
    const list = placed(c, H);
    list.forEach((b)=>{
      c.save(); c.translate(b.x - b.w / 2, b.y - b.h / 2); c.scale(b.s, b.s);
      // Shadows ignore the canvas scale, so they are sized by hand.
      if(S.img){ c.shadowColor = S.dark ? 'rgba(255,255,255,.55)' : 'rgba(0,0,0,.45)'; c.shadowBlur = 16 * scale; c.shadowOffsetY = S.dark ? 0 : 2 * scale; }
      DRAW[b.k](c, true); c.restore();
    });
    if(ui){
      S.boxes = list;
      const b = list.find((z)=> z.k === S.sel);
      if(b){ c.save(); c.setLineDash([14, 10]); c.lineWidth = 3; c.strokeStyle = S.dark ? 'rgba(0,0,0,.6)' : 'rgba(255,255,255,.85)'; c.beginPath(); c.roundRect(b.x - b.w / 2 - 18, b.y - b.h / 2 - 18, b.w + 36, b.h + 36, 20); c.stroke(); c.restore(); }
      if(S.snap){ c.fillStyle = RED; if(S.snap.x) c.fillRect(W / 2 - 1.5, 0, 3, H); if(S.snap.y) c.fillRect(0, H / 2 - 1.5, W, 3); }
    }
  }
  // The photo always covers the picture: it can be zoomed and slid, never pulled off an edge.
  function photoBox(H){
    const k = Math.max(W / S.img.width, H / S.img.height) * S.photo.z, w = S.img.width * k, h = S.img.height * k;
    S.photo.x = clamp(S.photo.x, -(w - W) / 2 / W, (w - W) / 2 / W); S.photo.y = clamp(S.photo.y, -(h - H) / 2 / H, (h - H) / 2 / H);
    return { x:(W - w) / 2 + S.photo.x * W, y:(H - h) / 2 + S.photo.y * H, w, h };
  }

  function paint(){
    if(frame) return;
    frame = requestAnimationFrame(()=>{
      frame = 0; if(!S) return;
      const cv = $id('kshCanvas'), H = height(), px = Math.min(W, Math.round((cv.clientWidth || 360) * (window.devicePixelRatio || 1)));
      cv.style.aspectRatio = `${W} / ${H}`; cv.style.setProperty('--ar', W / H);
      const ph = Math.round(px * H / W);
      if(cv.width !== px || cv.height !== ph){ cv.width = px; cv.height = ph; }
      draw(ctx, px / W, true);
      syncSize();
    });
  }
  // Something changed: redraw, and make the picture ahead of the tap (Safari only opens its share sheet straight from one).
  function changed(){
    S.file = null; S.rev++;
    paint();
    clearTimeout(S.timer); S.timer = setTimeout(()=> render().catch(()=>{}), 350);
  }
  async function render(){
    const me = S, rev = me.rev;
    if(me.file) return me.file;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = height();
    draw(cv.getContext('2d'), 1, false);
    const blob = await new Promise((ok)=> cv.toBlob(ok, 'image/jpeg', 0.92));
    if(!blob) throw new Error('This device couldn’t make the picture. Try a smaller photo.');
    const file = new File([blob], `kestrel-${me.x.date}.jpg`, { type:'image/jpeg' });
    if(me.rev === rev) me.file = file;
    return file;
  }

  // ---------------------------------------------------------------- the photo
  async function setPhoto(file){
    if(!file) return;
    const url = URL.createObjectURL(file), me = S;
    say('Opening the photo…');
    try{
      const img = new Image(); img.src = url; await img.decode(); // turned upright by the browser (EXIF)
      const k = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(img.naturalWidth * k)); cv.height = Math.max(1, Math.round(img.naturalHeight * k));
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      if(S !== me) return;
      S.img = cv; S.photo = { x:0, y:0, z:1 };
      say(''); sync(); changed();
    }catch(e){ if(S === me) say('That photo couldn’t be opened here. Try a JPEG or PNG.'); }
    finally{ URL.revokeObjectURL(url); }
  }

  // ---------------------------------------------------------------- moving and sizing
  // The first move fixes every block where it is, so the rest don't shuffle around it.
  function freeze(){
    const auto = autoPlace(ctx, height());
    BLOCKS.filter(shown).forEach((k)=>{ if(!S.pos[k]) S.pos[k] = auto[k]; });
  }
  const isPhoto = ()=> S.sel === 'photo';
  function moveBy(dx, dy, from){ // fractions of the picture
    if(isPhoto()){ if(S.img){ S.photo.x = from.x + dx; S.photo.y = from.y + dy; } return; }
    const p = S.pos[S.sel]; if(!p) return;
    p.x = clamp(from.x + dx, 0, 1); p.y = clamp(from.y + dy, 0, 1);
    S.snap = { x:Math.abs(p.x - 0.5) < 0.012, y:Math.abs(p.y - 0.5) < 0.008 };
    if(S.snap.x) p.x = 0.5; if(S.snap.y) p.y = 0.5;
  }
  function sizeTo(v){
    if(isPhoto()) S.photo.z = clamp(v, 1, 4);
    else { freeze(); if(S.pos[S.sel]) S.pos[S.sel].s = clamp(v, 0.3, 3); }
  }
  const sizeNow = ()=> isPhoto() ? S.photo.z : (S.boxes || []).find((b)=> b.k === S.sel)?.s || 1;
  const fromNow = ()=>{ const p = isPhoto() ? S.photo : S.pos[S.sel]; return { x:p?.x || 0, y:p?.y || 0 }; };
  function select(k){ S.sel = k; sync(); paint(); }
  function wireCanvas(cv){
    const ptr = new Map(); let from = null, start = null, moved = false;
    const at = (e)=>{ const r = cv.getBoundingClientRect(); return { x:(e.clientX - r.left) / r.width, y:(e.clientY - r.top) / r.height, d:r.height / r.width }; };
    const begin = ()=>{ // from where the fingers are now
      const p = [...ptr.values()];
      start = { x:p.reduce((t, q)=> t + q.x, 0) / p.length, y:p.reduce((t, q)=> t + q.y, 0) / p.length, gap:p[1] ? Math.hypot(p[0].x - p[1].x, (p[0].y - p[1].y) * p[0].d) : 0, size:sizeNow() };
      from = fromNow();
    };
    cv.addEventListener('pointerdown', (e)=>{
      if(ptr.size >= 2) return;
      cv.setPointerCapture(e.pointerId); const q = at(e); ptr.set(e.pointerId, q);
      if(ptr.size === 1){
        moved = false;
        const H = height(), pad = 26, hit = [...(S.boxes || [])].reverse().find((b)=> Math.abs(q.x * W - b.x) < b.w / 2 + pad && Math.abs(q.y * H - b.y) < b.h / 2 + pad);
        select(hit ? hit.k : 'photo');
      }
      begin();
    });
    cv.addEventListener('pointermove', (e)=>{
      if(!ptr.has(e.pointerId)) return;
      ptr.set(e.pointerId, at(e));
      const p = [...ptr.values()], mx = p.reduce((t, q)=> t + q.x, 0) / p.length, my = p.reduce((t, q)=> t + q.y, 0) / p.length;
      if(!moved && p.length === 1 && Math.hypot(mx - start.x, my - start.y) < 0.008) return;
      if(!moved){ moved = true; if(!isPhoto()){ freeze(); from = fromNow(); } }
      if(p[1] && start.gap > 0.02) sizeTo(start.size * Math.hypot(p[0].x - p[1].x, (p[0].y - p[1].y) * p[0].d) / start.gap);
      moveBy(mx - start.x, my - start.y, from);
      changed();
    });
    const end = (e)=>{ if(!ptr.delete(e.pointerId)) return; S.snap = null; if(ptr.size) begin(); paint(); };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    cv.addEventListener('wheel', (e)=>{ if(!e.ctrlKey && isPhoto() && !S.img) return; e.preventDefault(); sizeTo(sizeNow() * Math.exp(-e.deltaY * 0.002)); changed(); }, { passive:false });
    cv.addEventListener('keydown', (e)=>{
      const d = { ArrowLeft:[-1, 0], ArrowRight:[1, 0], ArrowUp:[0, -1], ArrowDown:[0, 1] }[e.key];
      if(!d) return;
      e.preventDefault(); if(!isPhoto()) freeze();
      const n = e.shiftKey ? 0.05 : 0.013; moveBy(d[0] * n, d[1] * n, fromNow()); S.snap = null; changed();
    });
  }

  // ---------------------------------------------------------------- the editor
  const chips = (act, map, label)=> `<div class="ksh-chips" role="group" aria-label="${label}">${Object.entries(map).map(([k, l])=> `<button type="button" class="chip" data-s="${act}" data-v="${esc(k)}">${esc(l)}</button>`).join('')}</div>`;
  const row = (label, body, id)=> `<section class="ksh-row"${id ? ` id="${id}"` : ''}><h4>${label}</h4>${body}</section>`;
  function shell(){
    host = document.createElement('div');
    // modal-lock: this editor handles Escape itself.
    host.className = 'modal-overlay modal-lock ksh'; host.id = 'kshModal';
    host.innerHTML = `<div class="modal-box ksh-box" role="dialog" aria-modal="true" aria-labelledby="kshTitle">
      <div class="modal-head"><h3 id="kshTitle">Share a picture</h3><button class="ghost" type="button" data-s="close" aria-label="Close">✕</button></div>
      <div class="ksh-body">
        <div class="ksh-stage"><canvas id="kshCanvas" tabindex="0" role="img" aria-label="Your picture. Drag a part to move it, pinch to resize. With a keyboard, pick a part under Move and size, then use the arrow keys."></canvas></div>
        <div class="ksh-tools">
          <input type="file" id="kshFile" accept="image/*" hidden>
          <button type="button" class="ksh-pick" data-s="pick"></button>
          ${row('What to share', '<div class="ksh-chips" role="group" aria-label="What to share" id="kshSrc"></div>', 'kshSrcRow')}
          ${row('Layout', chips('look', LOOK, 'Layout'))}
          ${row('Show', chips('show', SHOW, 'What the picture shows') + '<p class="kv-hint" id="kshNote" hidden></p>')}
          ${row('Which PRs', '<div class="ksh-chips" role="group" aria-label="Which PRs" id="kshPrs"></div>', 'kshPrRow')}
          ${row('Title', '<input type="text" class="ksh-text" id="kshText" maxlength="60" aria-label="Title" autocomplete="off">', 'kshTextRow')}
          ${row('Shape', chips('fmt', Object.fromEntries(Object.entries(FMT).map(([k, v])=> [k, v[0]])), 'Shape'))}
          ${row('Colour', chips('ink', { white:'White', black:'Black', red:'Red route' }, 'Colour'))}
          ${row('Shade the photo', '<input type="range" id="kshShade" min="0" max="70" step="1" aria-label="Shade the photo">', 'kshShadeRow')}
          ${row('Move and size', chips('sel', PART, 'Part to move and size') + '<div class="ksh-size"><input type="range" id="kshSize" step="0.01" aria-label="Size"><button type="button" class="sm-btn ghost" data-s="reset">Reset</button></div>')}
        </div>
      </div>
      <div class="ksh-foot"><span class="kv-hint" id="kshMsg" role="status"></span><button type="button" class="ghost" data-s="save">Save</button><button type="button" class="pri" data-s="share">Share</button></div></div>`;
    document.body.appendChild(host);
    const cv = $id('kshCanvas'); ctx = cv.getContext('2d'); wireCanvas(cv);
    host.addEventListener('click', (e)=>{ const b = e.target.closest('[data-s]'); if(b && !b.disabled) act(b.dataset.s, b.dataset.v); });
    $id('kshFile').onchange = (e)=>{ setPhoto(e.target.files[0]); e.target.value = ''; };
    $id('kshText').oninput = (e)=>{ S.title = e.target.value; changed(); };
    $id('kshShade').oninput = (e)=>{ S.shade = +e.target.value; remember(); changed(); };
    $id('kshSize').oninput = (e)=>{ sizeTo(+e.target.value); changed(); };
    document.addEventListener('keydown', (e)=>{ if(S && e.key === 'Escape') close(); });
    window.addEventListener('resize', ()=>{ if(S) paint(); });
  }
  const IDLE = 'Your photo stays on this device.';
  const say = (t)=>{ $id('kshMsg').textContent = t || (cantExport() ? 'This app can’t save pictures yet. Open Kestrel in your browser to share one.' : IDLE); };
  const remember = ()=>{ try{ localStorage.setItem(PREF, JSON.stringify({ look:S.look, fmt:S.fmt === 'photo' ? 'story' : S.fmt, dark:S.dark, red:S.red, shade:S.shade, on:S.on })); }catch(e){ /* private mode */ } };

  // Chips and boxes show the state; nothing is rebuilt, so focus stays put.
  function sync(){
    const on = { src:(v)=> v === S.src, look:(v)=> v === S.look, fmt:(v)=> v === S.fmt, show:(v)=> S.on[v] && has(v), pr:(v)=> !!S.prs.find((p)=> p.key === v)?.on, sel:(v)=> v === S.sel,
      ink:(v)=> v === 'red' ? S.red : S.dark === (v === 'black') };
    const has = (v)=> v === 'route' ? !!S.route : v === 'pr' ? S.prs.length > 0 : v === 'title' || v === 'brand' || !!S.F[v];
    host.querySelectorAll('.chip[data-s]').forEach((b)=>{
      const { s, v } = b.dataset, o = on[s]?.(v);
      b.classList.toggle('on', !!o); b.setAttribute('aria-pressed', String(!!o));
      if(s === 'show') b.disabled = !has(v);
      if(s === 'fmt' && v === 'photo') b.disabled = !S.img;
      if(s === 'sel') b.hidden = v === 'photo' ? !S.img : !shown(v);
    });
    host.querySelector('.ksh-pick').textContent = S.img ? 'Change photo' : 'Choose a photo';
    host.querySelector('.ksh-pick').classList.toggle('ghost', !!S.img);
    $id('kshPrRow').hidden = !S.on.pr || !S.prs.length;
    $id('kshTextRow').hidden = !S.on.title;
    $id('kshShadeRow').hidden = !S.img;
    $id('kshShade').value = S.shade;
    const note = [S.route === undefined ? 'Loading the route…' : !S.route ? 'No GPS route was found for this run.' : '', !S.prs.length ? 'No PRs saved yet: add them in You → Records.' : S.on.pr && !S.prs.some((p)=> p.on) ? 'No PR in this run. Pick one below to add it.' : ''].filter(Boolean).join(' ');
    $id('kshNote').textContent = note; $id('kshNote').hidden = !note;
  }
  function syncSize(){
    const el = $id('kshSize'), p = isPhoto();
    el.min = p ? 1 : 0.3; el.max = p ? 4 : 3; el.value = sizeNow(); el.disabled = p && !S.img;
  }
  const prChips = ()=>{ $id('kshPrs').innerHTML = S.prs.map((p)=> `<button type="button" class="chip" data-s="pr" data-v="${esc(p.key)}">${esc(p.label)} · ${esc(p.time)}</button>`).join(''); };

  function setSource(src){
    S.src = src; S.F = factsOf(S.x, src); S.prs = prsOf(S.x, S.F, src); S.title = S.F.title; S.route = undefined;
    $id('kshText').value = S.title;
    prChips(); sync(); changed();
    const me = S;
    routeOf(S.F).then((r)=>{ if(S === me && S.src === src){ S.route = r; sync(); changed(); } });
  }
  function act(s, v){
    if(s === 'close') return close();
    if(s === 'pick') return $id('kshFile').click();
    if(s === 'save' || s === 'share') return out(s);
    if(s === 'src') return setSource(v);
    if(s === 'sel') return select(v);
    if(s === 'reset'){ S.pos = {}; S.photo = { x:0, y:0, z:1 }; }
    if(s === 'look'){ S.look = v; S.pos = {}; }
    if(s === 'fmt') S.fmt = v;
    if(s === 'show') S.on[v] = !S.on[v];
    if(s === 'pr'){ const p = S.prs.find((z)=> z.key === v); if(p) p.on = !p.on; }
    if(s === 'ink'){ if(v === 'red') S.red = !S.red; else S.dark = v === 'black'; }
    if(S.sel !== 'photo' && !shown(S.sel)) S.sel = 'photo';
    remember(); sync(); changed();
  }

  // ---------------------------------------------------------------- getting it out
  const native = ()=> !!window.Capacitor?.isNativePlatform?.();
  const canShare = ()=>{ try{ return !!navigator.canShare?.({ files:[new File([''], 'a.jpg', { type:'image/jpeg' })] }); }catch(e){ return false; } };
  // The phone apps' web view ignores downloads; there the share sheet's own Save Image does it. Android's can't share
  // files either, so it goes through the app's own share sheet (app builds from after December 24, 2026).
  const sheet = ()=>{ const C = window.Capacitor; return native() && C.isPluginAvailable?.('Share') && C.isPluginAvailable('Filesystem') ? C.Plugins : null; };
  const cantExport = ()=> native() && !canShare() && !sheet();
  async function shareNative(file){
    const data = await new Promise((ok, no)=>{ const r = new FileReader(); r.onload = ()=> ok(String(r.result).split(',')[1]); r.onerror = ()=> no(new Error('That didn’t work. Try again.')); r.readAsDataURL(file); });
    const { uri } = await sheet().Filesystem.writeFile({ path:file.name, data, directory:'CACHE' });
    try{ await sheet().Share.share({ files:[uri] }); }catch(e){ if(!/cancel/i.test(e?.message || '')) throw e; }
  }
  async function out(how){
    const me = S;
    try{
      const file = S.file || await render();
      if(S !== me) return;
      if(how === 'share'){ if(canShare()) await navigator.share({ files:[file] }); else await shareNative(file); if(S === me) say(''); return; }
      const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=> URL.revokeObjectURL(a.href), 4000);
      say('Saved.');
    }catch(e){
      if(S !== me || e.name === 'AbortError') return; // closed the share sheet
      say(e.name === 'NotAllowedError' ? 'Your picture is ready. Tap Share again.' : e.message || 'That didn’t work. Try again.');
    }
  }

  let back = null;
  function close(){
    host.classList.remove('show'); clearTimeout(S.timer); S = null;
    back?.focus?.(); back = null;
  }
  // x: a day as KDay.prepare leaves it. key: the session to start on, or nothing for the whole day.
  async function open(x, key){
    window.KDay.prepare(x);
    const all = x?.sessions || []; if(!all.length) return;
    if(!host) shell();
    back = document.activeElement;
    let p = {}; try{ p = JSON.parse(localStorage.getItem(PREF) || '{}') || {}; }catch(e){ /* first time */ }
    S = { x, img:null, photo:{ x:0, y:0, z:1 }, pos:{}, sel:'photo', prs:[], F:null, title:'', route:undefined, file:null, rev:0, timer:0, snap:null, boxes:[],
      look:LOOK[p.look] ? p.look : 'classic', fmt:FMT[p.fmt] ? p.fmt : 'story', dark:!!p.dark, red:p.red !== false, shade:Number.isFinite(p.shade) ? clamp(p.shade, 0, 70) : 20,
      on:{ route:true, miles:true, time:true, pace:true, elev:false, pr:true, title:false, brand:true, ...(p.on || {}) } };
    const runs = runsOf(x), src = [...(runs.length > 1 ? [['day', 'Whole day']] : []), ...all.map((s)=> [s.key, `${window.KDay.sessionName(s)}${s.miles ? ` · ${(+s.miles).toFixed(1)} mi` : ''}`])];
    $id('kshSrc').innerHTML = src.map(([k, l])=> `<button type="button" class="chip" data-s="src" data-v="${esc(k)}">${esc(l)}</button>`).join('');
    $id('kshSrcRow').hidden = src.length < 2;
    host.querySelector('[data-s="share"]').hidden = !canShare() && !native();
    host.querySelector('[data-s="share"]').disabled = cantExport();
    host.querySelector('[data-s="save"]').hidden = native();
    host.querySelector('[data-s="save"]').classList.toggle('pri', !canShare());
    host.querySelector('.ksh-tools').scrollTop = 0;
    host.classList.add('show');
    setSource(key && src.some(([k])=> k === key) ? key : src[0][0]);
    say('');
    host.querySelector('.ksh-pick').focus({ preventScroll:true });
    const me = S;
    // The canvas can't wait for a font by itself, and course PRs need the course list for their names.
    Promise.all([`700 62px "Bricolage Grotesque"`, `800 112px "Bricolage Grotesque"`, '600 34px "Inter"'].map((f)=> document.fonts.load(f).catch(()=>{}))).then(()=>{ if(S === me) changed(); });
    if(S.prs.some((z)=> z.key.startsWith('course:'))) window.kRecords?.ensureCourses?.().then(()=>{
      if(S !== me) return;
      S.prs.forEach((z)=>{ if(z.key.startsWith('course:')) z.label = window.kRecords.prName(z.key); }); prChips(); sync(); changed();
    }).catch(()=>{});
  }

  window.kShare = { open };
})();
