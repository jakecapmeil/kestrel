// Record: track a run with the phone's GPS (Record tab), then save it to the training log or export a GPX file.
// Runs after the main script, which owns $, escapeHtml, apiPost, activePersonId, todayKey, isRealPerson and navGo.
// Browsers only deliver GPS while the page is open, so the screen is kept awake (wake lock) while recording. In the iOS
// and Android apps a native watcher (@capacitor-community/background-geolocation, apps/mobile) does the recording, so the
// run keeps measuring with the phone locked; an app build without it falls back to the browser's GPS.
// States: idle -> count (3, 2, 1; tap to skip) -> recording <-> paused -> done (hold to finish) -> idle.
(function(){
  const MI = 1609.344;
  const KEY = 'kestrel.recording';
  const MAX_ACC = 35;          // metres: fixes worse than this are ignored
  const MAX_SPEED = 12;        // m/s: faster than a sprinter is a GPS jump
  const MIN_STEP = 3;          // metres: ignore jitter while standing still
  const HOLD_MS = 900;         // how long Finish is held before the run ends
  const R = { state:'idle', pts:[], dist:0, el:0, splits:[], lastT:0, tickAt:0, startedAt:0, acc:null, watch:null, timer:null, saveTimer:null, lock:null, summary:null, err:'', errCode:0, countN:0, countT:0, effort:0 };

  const pad = (n)=> String(n).padStart(2, '0');
  function clock(sec){
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }
  const pace = (distM, sec)=> distM > 20 && sec > 0 ? clock(sec / distM * MI) : '–:––';
  const miles = (m)=> (m / MI).toFixed(2);
  function haversine(a, b){
    const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 12742000 * Math.asin(Math.sqrt(x));
  }
  const root = ()=> document.getElementById('recRoot');
  const $id = (id)=> document.getElementById(id);
  const esc = (s)=> escapeHtml(String(s ?? ''));
  // A tap you can feel where the phone allows it (Android; iOS browsers have no vibration API).
  const buzz = (p)=>{ try{ window.kMotion?.haptic ? window.kMotion.haptic(p) : navigator.vibrate?.(p); }catch(e){} };
  const live = ()=> R.state === 'recording' || R.state === 'paused';

  // ---------- persistence (a refresh or crash shouldn't lose a run)
  function persist(){
    try{
      if(!live()) return localStorage.removeItem(KEY);
      localStorage.setItem(KEY, JSON.stringify({ state:R.state, pts:R.pts.slice(-20000), dist:R.dist, el:R.el, splits:R.splits, startedAt:R.startedAt }));
    }catch(e){}
  }
  function restore(){
    try{
      const d = JSON.parse(localStorage.getItem(KEY) || 'null');
      if(!d || !d.pts) return;
      Object.assign(R, { pts:d.pts, dist:d.dist, el:d.el, splits:d.splits || [], startedAt:d.startedAt, state:'paused', lastT:0 });
    }catch(e){}
  }

  // ---------- GPS
  // R.watch: null, { id } (the browser's watch) or { native:true, id } (the app's background watcher; id arrives later).
  const nativeGps = ()=>{
    const C = window.Capacitor;
    return C?.isNativePlatform?.() && C.isPluginAvailable?.('BackgroundGeolocation') ? C.Plugins.BackgroundGeolocation : null;
  };
  // bg: a run is being recorded, so in the app it has to keep going in a pocket. The idle Record screen only warms the
  // browser's GPS (no "using your location" notification before a run starts).
  function watchStart(bg){
    const nat = bg ? nativeGps() : null;
    if(R.watch !== null){ if(!nat || R.watch.native) return; watchStop(); }
    if(nat){
      const w = { native:true, id:null };
      R.watch = w;
      nat.addWatcher({ backgroundTitle:'Kestrel is recording your run', backgroundMessage:'Pause or finish it in Kestrel to stop.', requestPermissions:true, stale:false, distanceFilter:0 }, (loc, err)=>{
        if(R.watch !== w) return;
        if(err){ R.err = err.code === 'NOT_AUTHORIZED' ? 'blocked' : 'waiting'; paintLive(); return; }
        if(loc) onFix({ coords:{ latitude:loc.latitude, longitude:loc.longitude, accuracy:loc.accuracy, altitude:loc.altitude ?? null }, timestamp:loc.time || Date.now() });
      }).then((id)=>{ if(R.watch === w) w.id = id; else nat.removeWatcher({ id }).catch(()=>{}); })
        .catch(()=>{ if(R.watch === w){ R.watch = null; watchStart(false); } });
      return;
    }
    if(!('geolocation' in navigator)){ R.err = 'nogps'; return; }
    R.watch = { id: navigator.geolocation.watchPosition(onFix, (e)=>{
      R.err = e.code === 1 ? 'blocked' : 'waiting';
      paintLive();
    }, { enableHighAccuracy:true, maximumAge:0, timeout:20000 }) };
  }
  function watchStop(){
    const w = R.watch;
    R.watch = null;
    if(!w) return;
    if(w.native){ if(w.id !== null) nativeGps()?.removeWatcher({ id:w.id }).catch(()=>{}); }
    else navigator.geolocation.clearWatch(w.id);
  }

  function onFix(p){
    R.err = '';
    R.acc = p.coords.accuracy;
    if(R.state === 'recording' && p.coords.accuracy <= MAX_ACC){
      const pt = { lat:p.coords.latitude, lon:p.coords.longitude, t:p.timestamp, alt:p.coords.altitude ?? null };
      const last = R.pts.length && R.lastT ? R.pts[R.pts.length - 1] : null;
      if(!last){ pt.el = elapsed(); R.pts.push(pt); R.lastT = pt.t; }
      else{
        const d = haversine(last, pt), dt = (pt.t - last.t) / 1000;
        if(d >= Math.max(MIN_STEP, p.coords.accuracy * 0.25) && dt > 0 && d / dt <= MAX_SPEED){
          const before = R.dist;
          R.dist += d;
          pt.el = elapsed();
          // A mile mark falls somewhere between the last point and this one.
          for(let k = Math.floor(before / MI) + 1; k * MI <= R.dist; k++){
            const f = (k * MI - before) / d;
            const at = last.el + (pt.el - last.el) * f;
            const prev = R.splits.length ? R.splits.reduce((a, x)=> a + x.s, 0) : 0;
            R.splits.push({ m:Math.round(MI), s:Math.round((at - prev) * 10) / 10 });
            flash(R.splits.length, R.splits[R.splits.length - 1].s);
          }
          R.pts.push(pt); R.lastT = pt.t;
        }
      }
    }
    paintLive();
  }

  // Moving time counts only while recording.
  function elapsed(){ return R.el + (R.state === 'recording' && R.tickAt ? (Date.now() - R.tickAt) / 1000 : 0); }
  function startClock(){ R.tickAt = Date.now(); clearInterval(R.timer); R.timer = setInterval(()=> paintLive(), 500); clearInterval(R.saveTimer); R.saveTimer = setInterval(()=>{ bank(); persist(); }, 5000); }
  function bank(){ if(R.state === 'recording' && R.tickAt){ R.el += (Date.now() - R.tickAt) / 1000; R.tickAt = Date.now(); } }
  function stopClock(){ bank(); R.tickAt = 0; clearInterval(R.timer); clearInterval(R.saveTimer); }

  async function lockOn(){ try{ if('wakeLock' in navigator) R.lock = await navigator.wakeLock.request('screen'); }catch(e){} }
  function lockOff(){ try{ R.lock?.release(); }catch(e){} R.lock = null; }
  document.addEventListener('visibilitychange', ()=>{ if(document.visibilityState === 'visible' && R.state === 'recording') lockOn(); });

  // ---------- actions
  // Start counts down 3, 2, 1 so the phone can go in a pocket; the GPS keeps warming meanwhile. Nothing is saved
  // until the run really starts, and Back (leave) calls it off.
  function countdown(){
    if(R.state !== 'idle') return;
    if(R.summary?.saved) R.summary = null;
    R.state = 'count'; R.countN = 3; buzz(12);
    render();
    const step = ()=>{
      if(R.state !== 'count') return;
      if(--R.countN <= 0) return start();
      buzz(12); paintCount();
      R.countT = setTimeout(step, 1000);
    };
    R.countT = setTimeout(step, 1000);
  }
  function cancelCount(){ if(R.state !== 'count') return; clearTimeout(R.countT); R.state = 'idle'; render(); }
  function start(){
    clearTimeout(R.countT);
    Object.assign(R, { state:'recording', pts:[], dist:0, el:0, splits:[], lastT:0, startedAt:Date.now(), summary:null, effort:0 });
    buzz(30);
    watchStart(true); startClock(); lockOn(); persist(); render();
  }
  function pause(){ stopClock(); R.state = 'paused'; R.lastT = 0; buzz(15); persist(); render(); }
  function resume(){ R.state = 'recording'; R.lastT = 0; buzz(15); watchStart(true); startClock(); lockOn(); persist(); render(); }
  function finish(){
    stopClock();
    const total = R.el;
    // The part of the last mile still being run is a split too (when it's long enough to mean something).
    const done = R.splits.reduce((a, x)=> a + x.m, 0);
    const rest = R.dist - done;
    const prevSec = R.splits.reduce((a, x)=> a + x.s, 0);
    const splits = R.splits.slice();
    if(rest >= 100) splits.push({ m:Math.round(rest), s:Math.round((total - prevSec) * 10) / 10, partial:true });
    R.summary = { dist:R.dist, sec:total, splits, date:new Date(R.startedAt || Date.now()) };
    R.state = 'done';
    watchStop(); lockOff(); persist();
    render();
  }
  function discard(){
    if(!confirm('Discard this run?')) return;
    stopClock(); watchStop(); lockOff();
    Object.assign(R, { state:'idle', pts:[], dist:0, el:0, splits:[], summary:null, effort:0 });
    persist(); render(); previewGps();
  }

  async function save(btn){
    if(!isRealPerson()){ alert('Pick a person first (You tab) to save this run to their log.'); return; }
    const sm = R.summary, mi = sm.dist / MI;
    const date = todayKeyOf(sm.date);
    btn.disabled = true; btn.classList.add('busy');
    try{
      // Its own run on the day (beside any watch runs), scored like a synced one.
      const effort = R.effort;
      const note = ($id('recNote')?.value || '').trim();
      const laps = sm.splits.length > 1 ? sm.splits.map(x=>({ m:x.m, s:x.s })) : undefined;
      const out = await apiPost('/api/log/run', { personId:activePersonId, date, distance_mi:Math.round(mi * 100) / 100, moving_sec:Math.round(sm.sec),
        start_local:`${pad(sm.date.getHours())}:${pad(sm.date.getMinutes())}`, name:'Recorded with Kestrel GPS', laps, track:trackOut() });
      if(!out || out.error) throw new Error(out?.error || 'Couldn’t save. Check your connection.');
      // How it felt goes in the day's notes.
      const extra = [effort >= 1 && effort <= 10 ? `Effort ${Math.round(effort)}/10.` : '', note].filter(Boolean).join(' ');
      if(extra){
        const res = await fetch(`/api/log?personId=${encodeURIComponent(activePersonId)}&from=${date}&to=${date}`, { cache:'no-store' });
        const day = (await res.json()).days?.[0] || null;
        await apiPost('/api/log/day', { personId:activePersonId, date, fields:{ notes:[day?.notes, extra].filter(Boolean).join('\n') } });
      }
      Object.assign(R, { state:'idle', pts:[], dist:0, el:0, splits:[], effort:0 });
      persist();
      R.summary = { saved:true, mi, sec:sm.sec };
      buzz([20, 50, 20]);
      render(); previewGps();
      try{ if(typeof tlDays === 'object') tlDirty = false; window.dispatchEvent(new Event('kestrel:log-changed')); }catch(e){}
    }catch(e){ alert(e.message); btn.disabled = false; btn.classList.remove('busy'); }
  }
  const todayKeyOf = (d)=> `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  // The route to keep with the run: up to 1500 points of [lat, lon, altitude, moving seconds].
  function trackOut(){
    const step = Math.max(1, Math.ceil(R.pts.length / 1500));
    return R.pts.filter((_, i)=> i % step === 0 || i === R.pts.length - 1)
      .map((p)=> [+p.lat.toFixed(5), +p.lon.toFixed(5), p.alt == null ? null : Math.round(p.alt * 10) / 10, Math.round(p.el || 0)]);
  }

  function gpx(){
    const pts = R.pts;
    const trk = pts.map(p=>`<trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${p.alt != null ? `<ele>${p.alt.toFixed(1)}</ele>` : ''}<time>${new Date(p.t).toISOString()}</time></trkpt>`).join('');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Kestrel" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Kestrel run</name><trkseg>${trk}</trkseg></trk></gpx>`;
  }
  function download(){
    const blob = new Blob([gpx()], { type:'application/gpx+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `kestrel-${todayKeyOf(R.summary?.date || new Date())}.gpx`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=> URL.revokeObjectURL(a.href), 4000);
  }

  // ---------- pieces of the view
  // The route inside the map's <svg>: a line, where it started (hollow) and where you are (solid). draw: the summary
  // traces it in once.
  function routeInner(draw){
    const pts = R.pts;
    if(pts.length < 2) return '<text x="150" y="104" text-anchor="middle">Your route draws here</text>';
    const lat0 = pts.reduce((a, p)=> a + p.lat, 0) / pts.length, k = Math.cos(lat0 * Math.PI / 180);
    const xy = pts.map(p=>[p.lon * k, -p.lat]);
    const xs = xy.map(a=>a[0]), ys = xy.map(a=>a[1]);
    const minX = Math.min(...xs), minY = Math.min(...ys), w = Math.max(...xs) - minX || 1e-6, h = Math.max(...ys) - minY || 1e-6;
    const sc = Math.min(260 / w, 160 / h), ox = (300 - w * sc) / 2, oy = (200 - h * sc) / 2;
    const P = xy.map(([x, y])=>[ox + (x - minX) * sc, oy + (y - minY) * sc]);
    const step = Math.ceil(P.length / 400);
    const d = P.filter((_, i)=> i % step === 0 || i === P.length - 1).map(([x, y], i)=> `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
    const [sx, sy] = P[0], [ex, ey] = P[P.length - 1];
    return `<path d="${d}"${draw ? ' pathLength="1" class="draw"' : ''}/><circle class="start" cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="5.5"/><circle class="now${draw ? ' late' : ''}" cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="6.5"/>`;
  }
  const mapSvg = (draw)=> `<svg class="rec-map" id="recMap" viewBox="0 0 300 200" role="img" aria-label="Your route">${routeInner(draw)}</svg>`;
  function recentPace(){
    const pts = R.pts, n = pts.length;
    if(n < 2) return '';
    const last = pts[n - 1];
    let i = n - 2, d = 0;
    while(i >= 0 && last.el - pts[i].el < 30){ d += haversine(pts[i], pts[i + 1]); i--; }
    const span = last.el - pts[Math.max(i, 0)].el;
    return span >= 8 ? pace(d, span) : '';
  }
  const splitLi = (x, i)=> `<li><span>${x.partial ? miles(x.m) + ' mi' : 'Mile ' + (i + 1)}</span><b>${clock(x.s)}</b><em>${x.partial ? pace(x.m, x.s) + '/mi' : ''}</em></li>`;
  const splitsHtml = (list)=> list.length ? `<h3 class="rec-h">Splits</h3><ul class="rec-splits" id="recSplits">${list.map(splitLi).join('')}</ul>` : '<ul class="rec-splits" id="recSplits" hidden></ul>';

  // GPS as a chip: a short status, with what to do about it (when there's something to do) as a line under it.
  function gps(){
    if(R.err === 'nogps') return { q:'bad', t:'No GPS', help:'This browser can’t use your location. Try Safari or Chrome on your phone.' };
    if(R.err === 'blocked') return { q:'bad', t:'Location blocked', help:'Allow location for this site in your browser settings, then come back.' };
    if(R.err === 'waiting' || R.acc == null) return { q:'seek', t:'Finding GPS…' };
    const acc = `<b>±${Math.round(R.acc)} m</b>`;
    if(R.acc <= 12) return { q:'good', t:`GPS ready · ${acc}` };
    if(R.acc <= MAX_ACC) return { q:'fair', t:`GPS weak · ${acc}` };
    return { q:'bad', t:`GPS too weak · ${acc}`, help:'Move into the open, away from tall buildings.' };
  }
  const chip = (g)=> `<span class="rec-chip ${g.q}"><i aria-hidden="true"></i>${g.t}</span>`;
  function paintGps(){
    const g = gps(), c = $id('recGps');
    if(c && c.dataset.v !== g.q + g.t){ c.dataset.v = g.q + g.t; c.innerHTML = chip(g); }
    const h = $id('recGpsHelp');
    if(h && h.textContent !== (g.help || '')){ h.textContent = g.help || ''; h.hidden = !g.help; }
    const dial = $id('recDial');
    if(dial && R.state === 'idle') dial.classList.toggle('seek', g.q === 'seek');
  }

  // A mile just went by: say it big for a moment.
  function flash(n, sec){
    buzz([30, 60, 30]);
    document.querySelector('.rec-flash')?.remove();
    const f = document.createElement('div');
    f.className = 'rec-flash'; f.setAttribute('role', 'status');
    f.innerHTML = `Mile ${n} <b>${clock(sec)}</b>`;
    document.body.appendChild(f);
    setTimeout(()=> f.classList.add('out'), 2600);
    setTimeout(()=> f.remove(), 2900);
  }

  // Finish needs a hold, so a pocket or a stray tap can't end a run. The fill shows how long is left; letting go
  // early shakes the button. A click from a keyboard or screen reader (detail 0) finishes straight away.
  function holdToFinish(btn, done){
    let t = 0;
    const stop = (nudge)=>{
      if(!t) return;
      clearTimeout(t); t = 0; btn.classList.remove('holding');
      if(nudge){ btn.classList.remove('nudge'); void btn.offsetWidth; btn.classList.add('nudge'); }
    };
    btn.addEventListener('pointerdown', (e)=>{
      if(e.button !== 0 || t) return;
      btn.classList.add('holding'); buzz(8);
      t = setTimeout(()=>{ t = 0; btn.classList.remove('holding'); done(); }, HOLD_MS);
    });
    btn.addEventListener('pointerup', ()=> stop(true));
    btn.addEventListener('pointercancel', ()=> stop(false));
    btn.addEventListener('pointerleave', ()=> stop(false));
    btn.addEventListener('contextmenu', (e)=> e.preventDefault());
    btn.addEventListener('click', (e)=>{ if(e.detail === 0) done(); });
    btn.addEventListener('animationend', ()=> btn.classList.remove('nudge'));
  }
  function endRun(){
    if(R.dist < 50 && !confirm('That’s a very short run. Finish anyway?')) return;
    buzz([20, 40, 20]);
    finish();
  }

  // ---------- the screens
  function render(){
    const el = root();
    paintHeader();
    if(!el) return;
    if(R.state === 'idle' || R.state === 'count'){
      const counting = R.state === 'count';
      const saved = R.summary?.saved ? `<div class="card rec-saved"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3 6-6.5" pathLength="1"/></svg><div><b>Saved to your log</b><span>${R.summary.mi.toFixed(2)} mi in ${clock(R.summary.sec)}</span></div><button type="button" class="k-btn" id="recOpenLog">Open</button></div>` : '';
      el.innerHTML = `<div class="rec rec-idle">${saved}
        <div id="recGps"></div><p class="rec-help" id="recGpsHelp" hidden></p>
        <div class="rec-dial ${counting ? 'count' : ''}" id="recDial">
          <svg class="rec-ring" viewBox="0 0 212 212" aria-hidden="true"><circle class="trk" cx="106" cy="106" r="104" pathLength="1"/><circle class="arc" cx="106" cy="106" r="104" pathLength="1"/></svg>
          <button type="button" class="rec-go" id="recStart" aria-label="${counting ? 'Start now' : 'Start a run'}">${counting ? `<span class="rec-num" id="recNum">${R.countN}</span>` : 'Start'}</button>
        </div>
        <p class="rec-note">${counting ? 'Tap to start now. Back calls it off.' : 'Your phone’s GPS tracks distance, pace and every mile split. Keep this screen open while you run.'}</p></div>`;
      $id('recStart').onclick = ()=> counting ? start() : countdown();
      if($id('recOpenLog')) $id('recOpenLog').onclick = ()=> window.navGo?.('calendar', 'log');
      paintGps();
      return;
    }
    if(R.state === 'done'){
      const sm = R.summary;
      el.innerHTML = `<div class="rec rec-done">
        <div class="rec-read"><div class="rec-eb">${sm.date.toLocaleDateString(undefined, { weekday:'long', month:'short', day:'numeric' })} · Run</div>
          <div class="rec-big">${miles(sm.dist)}</div><span class="rec-unit">miles</span>
          <div class="rec-stats"><div><b>${clock(sm.sec)}</b><span>Time</span></div><div><b>${pace(sm.dist, sm.sec)}</b><span>Pace /mi</span></div><div><b>${sm.splits.length}</b><span>Splits</span></div></div></div>
        <div class="card rec-card rec-mapcard">${mapSvg(true)}${splitsHtml(sm.splits)}</div>
        <div class="card rec-card rec-effortcard"><h3 class="rec-h rec-h0">How hard was it?</h3>
          <div class="rec-effort" role="group" aria-label="Effort, 1 to 10">${Array.from({ length:10 }, (_, i)=> `<button type="button" data-e="${i + 1}" aria-pressed="${R.effort === i + 1}">${i + 1}</button>`).join('')}</div>
          <label class="rec-field"><span>Notes</span><textarea id="recNote" rows="2" maxlength="500" placeholder="How it went, the route, the weather"></textarea></label></div>
        <div class="rec-actions"><button type="button" class="neutral" id="recDiscard">Discard</button><button type="button" class="neutral" id="recGpx">GPX</button><button type="button" class="pri" id="recSave">Save run</button></div></div>`;
      $id('recDiscard').onclick = discard;
      $id('recGpx').onclick = download;
      $id('recSave').onclick = (e)=> save(e.currentTarget);
      el.querySelectorAll('[data-e]').forEach((b)=> b.onclick = ()=>{
        R.effort = R.effort === Number(b.dataset.e) ? 0 : Number(b.dataset.e);
        el.querySelectorAll('[data-e]').forEach((x)=> x.setAttribute('aria-pressed', String(Number(x.dataset.e) === R.effort)));
      });
      return;
    }
    const paused = R.state === 'paused';
    el.innerHTML = `<div class="rec rec-run ${paused ? 'paused' : ''}">
      <div class="rec-bar"><span class="rec-state"><i aria-hidden="true"></i>${paused ? 'Paused' : 'Recording'}</span><span id="recGps"></span></div>
      <p class="rec-help" id="recGpsHelp" hidden></p>
      <div class="rec-read" aria-live="off"><div class="rec-big" id="recDist">0.00</div><span class="rec-unit">miles</span>
        <div class="rec-stats"><div><b id="recTime">0:00</b><span>Time</span></div><div><b id="recPace">–:––</b><span>Pace /mi</span></div><div><b id="recAvg">–:––</b><span>Avg /mi</span></div></div></div>
      <div class="card rec-card rec-mapcard">${mapSvg(false)}${splitsHtml(R.splits)}</div>
      <p class="rec-note">${paused ? 'Paused. The clock and distance are stopped.' : 'Keep this screen open: locking the phone can stop GPS in the browser.'}</p>
      <div class="rec-actions">${paused ? '<button type="button" class="inv" id="recResume">Resume</button>' : '<button type="button" class="neutral" id="recPause">Pause</button>'}<button type="button" class="pri rec-hold" id="recFinish" aria-label="Finish the run (press and hold)"><span>Hold to finish</span></button></div></div>`;
    if($id('recPause')) $id('recPause').onclick = pause;
    if($id('recResume')) $id('recResume').onclick = resume;
    holdToFinish($id('recFinish'), endRun);
    lastPts = -1; shownSplits = R.splits.length;
    paintLive(true);
  }
  function paintCount(){
    const n = $id('recNum');
    if(!n) return render();
    const m = document.createElement('span'); m.className = 'rec-num'; m.id = 'recNum'; m.textContent = R.countN;
    n.replaceWith(m);
  }

  // The header's Record button turns into the run's clock while one is going, so it's always a tap away.
  function paintHeader(){
    const b = $id('kRecBtn');
    document.body.classList.toggle('rec-live', live());
    document.body.classList.toggle('rec-paused', R.state === 'paused');
    if(!b) return;
    const s = b.querySelector('span'), t = live() ? clock(elapsed()) : 'Record';
    if(s && s.textContent !== t) s.textContent = t;
    const label = live() ? (R.state === 'paused' ? 'Run paused. Open it' : 'Recording a run. Open it') : 'Record a run';
    if(b.getAttribute('aria-label') !== label) b.setAttribute('aria-label', label);
  }

  let lastPts = -1, shownSplits = 0;
  function paintLive(force){
    paintHeader();
    if(!live()){ paintGps(); return; }
    const set = (id, v)=>{ const n = $id(id); if(n && n.textContent !== v) n.textContent = v; };
    if(!$id('recDist')) return;
    const sec = elapsed();
    set('recDist', miles(R.dist)); set('recTime', clock(sec)); set('recAvg', pace(R.dist, sec)); set('recPace', recentPace() || '–:––');
    paintGps();
    if(force || R.pts.length !== lastPts){
      lastPts = R.pts.length;
      const m = $id('recMap'); if(m) m.innerHTML = routeInner(false);
    }
    // New splits are added at the end, so the ones already there don't animate in again.
    const ul = $id('recSplits');
    if(ul && R.splits.length > shownSplits){
      if(ul.hidden){ ul.hidden = false; ul.insertAdjacentHTML('beforebegin', '<h3 class="rec-h">Splits</h3>'); }
      ul.insertAdjacentHTML('beforeend', R.splits.slice(shownSplits).map((x, i)=> splitLi(x, shownSplits + i)).join(''));
      shownSplits = R.splits.length;
    }
  }

  // An idle Record tab warms the GPS so Start has a fix.
  function previewGps(){
    if(R.state !== 'idle') return;
    if(R.watch === null) watchStart();
  }

  // A run left going (or a refresh mid-run) comes back paused, and the header says so on any page.
  restore();
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', paintHeader); else paintHeader();

  window.kRecord = {
    show(){ render(); previewGps(); },
    leave(){ if(R.state === 'count') cancelCount(); if(R.state === 'idle') watchStop(); },
  };
  window.addEventListener('beforeunload', persist);
})();
