/* Buzz Party
 * - Écran d'affichage (iPad / Mac) = "hôte" : détient l'état de la partie, l'affiche et joue les animations.
 * - Télécommande (smartphone)      = envoie des actions à l'hôte via un code de salle (PeerJS / WebRTC).
 *   Dans un même navigateur (2 onglets), la liaison se fait aussi via BroadcastChannel.
 */
(() => {
'use strict';

/* =====================================================================
 * Utilitaires
 * ===================================================================== */
const $ = (s, r = document) => r.querySelector(s);
const uid = () => Math.random().toString(36).slice(2, 10);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = {
  get(k, d = null) { try { const v = localStorage.getItem('qz.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('qz.' + k, JSON.stringify(v)); } catch { /* ignore */ } },
  del(k) { try { localStorage.removeItem('qz.' + k); } catch { /* ignore */ } },
};
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
let toastT = 0;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2200);
}
const haptic = (ms = 25) => { try { navigator.vibrate && navigator.vibrate(ms); } catch { /* ignore */ } };

const PREFIX = 'qzbz-';
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const genCode = () => Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');

/* ---- couleurs ---- */
const PALETTE = [
  '#ff3b5c', '#ff7a1a', '#ffc400', '#9be000', '#19d36a', '#00c2a8',
  '#1fb6ff', '#3b6cff', '#7b4dff', '#c24dff', '#ff4dc4', '#ff8fa3',
  '#b8481f', '#e0a96d', '#6b8e23', '#2e8b57', '#4fd1d9', '#5b7fa6',
  '#a78bfa', '#f472b6', '#f5f5f5', '#9aa0a6', '#ffd9a0', '#7dffb0',
  '#8fe3ff', '#ffb4e6', '#d4ff3d', '#ff5e2b', '#2dd4ff', '#a3e635',
  '#fb7185', '#c084fc',
];
const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const textOn = (hex) => { const [r, g, b] = rgb(hex); return (0.299 * r + 0.587 * g + 0.114 * b) > 165 ? '#10101a' : '#ffffff'; };
const shade = (hex, f) => { const [r, g, b] = rgb(hex).map((v) => Math.round(clamp(v * f, 0, 255))); return `rgb(${r},${g},${b})`; };
/** variables CSS d'un joueur (dégradé, texte contrasté) */
const colorVars = (hex) => {
  const fg = textOn(hex);
  return `--c:${hex};--c2:${shade(hex, .72)};--fg:${fg};--chip:${fg === '#ffffff' ? 'rgba(0,0,0,.25)' : 'rgba(255,255,255,.4)'}`;
};

/* =====================================================================
 * Modèle de la partie (état + réducteur)
 * ===================================================================== */
function makePlayers(n, prev = []) {
  const out = prev.slice(0, n).map((p) => ({ ...p }));
  const used = new Set(out.map((p) => p.color));
  while (out.length < n) {
    const i = out.length;
    const color = PALETTE.find((c) => !used.has(c)) || PALETTE[i % PALETTE.length];
    used.add(color);
    out.push({ id: uid(), name: `Joueur ${i + 1}`, color });
  }
  return out;
}
function defaultState() {
  return { epoch: uid(), rev: 0, phase: 'setup', players: makePlayers(8), log: [], bareme: [3, 2, 1, 0], roundNo: 1, fx: null };
}
function computeScores(s) {
  const m = {};
  s.players.forEach((p) => { m[p.id] = 0; });
  for (const e of s.log) for (const a of e.awards) if (a.pid in m) m[a.pid] += a.pts;
  return m;
}
function leaderOf(s) {
  const sc = computeScores(s);
  let best = -Infinity; let ids = [];
  for (const p of s.players) {
    const v = sc[p.id];
    if (v > best) { best = v; ids = [p.id]; } else if (v === best) ids.push(p.id);
  }
  return ids.length === 1 && best > 0 ? ids[0] : null;
}
/** classement trié (score décroissant, ordre des places en cas d'égalité) avec rang "compétition" (1,1,3…) */
function standings(s) {
  const sc = computeScores(s);
  const list = s.players.map((p, i) => ({ p, i, score: sc[p.id] })).sort((a, b) => b.score - a.score || a.i - b.i);
  let rank = 0;
  list.forEach((e, k) => { if (k === 0 || e.score !== list[k - 1].score) rank = k + 1; e.rank = rank; });
  return list;
}
function reduce(prev, a) {
  const s = JSON.parse(JSON.stringify(prev));
  const fx = (o) => { s.fx = { id: uid(), ts: Date.now(), ...o }; };
  const player = (id) => s.players.find((p) => p.id === id);
  switch (a.type) {
    case 'players':
      s.players = a.players.map((p) => ({ id: p.id || uid(), name: String(p.name || '').trim().slice(0, 24) || 'Joueur', color: p.color }));
      break;
    case 'start':
      s.phase = 'play'; s.log = []; s.roundNo = 1; s.fx = null;
      break;
    case 'round': {
      const before = leaderOf(prev);
      const ranking = (a.ranking || []).filter((id) => player(id));
      const awards = (a.awards || []).filter((x) => player(x.pid) && x.pts !== 0);
      s.log.push({ id: uid(), kind: 'round', n: s.roundNo, ranking, awards, ts: Date.now() });
      s.roundNo += 1;
      const after = leaderOf(s);
      const win = player(ranking[0]);
      fx({ kind: 'round', pid: win ? win.id : null, n: s.roundNo - 1, pts: awards.length ? (awards.find((x) => x.pid === (win && win.id)) || {}).pts || 0 : 0, lead: after && after !== before ? after : null });
      break;
    }
    case 'adjust':
      if (!player(a.pid) || !a.pts) break;
      s.log.push({ id: uid(), kind: 'adjust', awards: [{ pid: a.pid, pts: a.pts }], ts: Date.now() });
      fx({ kind: 'adjust', pid: a.pid, pts: a.pts });
      break;
    case 'undo': {
      const e = s.log.pop();
      if (e && e.kind === 'round') s.roundNo = e.n;
      break;
    }
    case 'bareme':
      s.bareme = a.bareme.map((v) => clamp(parseInt(v, 10) || 0, -99, 99));
      break;
    case 'finish': s.phase = 'end'; fx({ kind: 'end' }); break;
    case 'resume': s.phase = 'play'; break;
    case 'newgame': s.log = []; s.roundNo = 1; s.phase = a.keep ? 'play' : 'setup'; s.fx = null; break;
    case 'celebrate': fx({ kind: 'manual', fxType: a.fxType, pid: a.pid || null }); break;
    default: return prev;
  }
  s.rev = prev.rev + 1;
  return s;
}

/* =====================================================================
 * Réseau : hôte (écran d'affichage) et télécommande
 * ===================================================================== */
function startHost({ code, getState, handleAction, onChange }) {
  const api = { code, peerOnline: false, hasPeerLib: typeof Peer !== 'undefined' };
  const conns = new Set();
  const ctrls = new Map();
  const seen = [];
  let bc = null; let peer = null; let stopped = false;

  function onMsg(m, reply) {
    if (!m || !m.t) return;
    if (m.t === 'hb' || m.t === 'hello') {
      ctrls.set(m.cid, Date.now());
      const st = getState();
      if (m.t === 'hello' || m.rev !== st.rev || m.epoch !== st.epoch) reply({ t: 'state', s: st });
      else reply({ t: 'ping' });
      onChange();
    } else if (m.t === 'act') {
      if (seen.includes(m.aid)) return;
      seen.push(m.aid); if (seen.length > 300) seen.shift();
      handleAction(m.a);
    }
  }
  function bindBC() {
    if (bc) { try { bc.close(); } catch { /* ignore */ } bc = null; }
    if (typeof BroadcastChannel === 'undefined') return;
    bc = new BroadcastChannel('qz-' + api.code);
    bc.onmessage = (e) => onMsg(e.data, (r) => bc.postMessage(r));
  }
  function openPeer(attempt = 0) {
    if (stopped || !api.hasPeerLib) return;
    try { peer = new Peer(PREFIX + api.code, { debug: 0 }); } catch { return; }
    peer.on('open', () => { api.peerOnline = true; onChange(); });
    peer.on('connection', (c) => {
      conns.add(c);
      c.on('data', (m) => onMsg(m, (r) => { try { c.open && c.send(r); } catch { /* ignore */ } }));
      c.on('close', () => conns.delete(c));
      c.on('error', () => conns.delete(c));
    });
    peer.on('disconnected', () => { api.peerOnline = false; onChange(); try { peer.reconnect(); } catch { /* ignore */ } });
    peer.on('error', (e) => {
      if (e.type === 'unavailable-id') {
        try { peer.destroy(); } catch { /* ignore */ }
        if (attempt < 6) setTimeout(() => openPeer(attempt + 1), 2000);
        else { api.code = genCode(); store.set('code', api.code); bindBC(); onChange(); openPeer(0); }
      } else {
        api.peerOnline = false; onChange();
      }
    });
  }
  api.broadcast = () => {
    const msg = { t: 'state', s: getState() };
    conns.forEach((c) => { try { c.open && c.send(msg); } catch { /* ignore */ } });
    if (bc) bc.postMessage(msg);
  };
  api.count = () => { const now = Date.now(); let n = 0; ctrls.forEach((t) => { if (now - t < 15000) n += 1; }); return n; };
  api.stop = () => { stopped = true; try { peer && peer.destroy(); } catch { /* ignore */ } try { bc && bc.close(); } catch { /* ignore */ } };
  bindBC(); openPeer();
  setInterval(onChange, 5000); // rafraîchit le compteur de télécommandes
  return api;
}

function startCtrl({ code, onState, onStatus }) {
  const cid = uid();
  let rev = -1; let epoch = null; let last = 0; let status = '';
  let bc = null; let peer = null; let conn = null;

  function post(m) {
    if (conn && conn.open) { try { conn.send(m); } catch { /* ignore */ } }
    if (bc) bc.postMessage(m);
  }
  function onMsg(m) {
    if (!m) return;
    if (m.t === 'state') {
      last = Date.now();
      if (m.s.epoch !== epoch || m.s.rev >= rev) { epoch = m.s.epoch; rev = m.s.rev; onState(m.s); }
    } else if (m.t === 'ping') last = Date.now();
    refreshStatus();
  }
  function refreshStatus() {
    const st = !last ? 'connecting' : (Date.now() - last < 12000 ? 'ok' : 'lost');
    if (st !== status) { status = st; onStatus(st); }
  }
  function wire(c) {
    c.on('open', () => post({ t: 'hello', cid, rev, epoch }));
    c.on('data', onMsg);
    c.on('close', () => { if (conn === c) conn = null; });
    c.on('error', () => { if (conn === c) conn = null; });
  }
  function tryConnect() {
    if (!peer || peer.destroyed || !peer.open) return;
    if (conn && conn.open) return;
    try { conn && conn.close(); } catch { /* ignore */ }
    try { conn = peer.connect(PREFIX + code, { reliable: true }); wire(conn); } catch { conn = null; }
  }
  if (typeof BroadcastChannel !== 'undefined') {
    bc = new BroadcastChannel('qz-' + code);
    bc.onmessage = (e) => onMsg(e.data);
  }
  if (typeof Peer !== 'undefined') {
    try {
      peer = new Peer(undefined, { debug: 0 });
      peer.on('open', tryConnect);
      peer.on('disconnected', () => { try { peer.reconnect(); } catch { /* ignore */ } });
      peer.on('error', () => { /* "peer-unavailable" : on réessaie via l'intervalle */ });
    } catch { peer = null; }
  }
  const hb = () => { post({ t: 'hb', cid, rev, epoch }); refreshStatus(); };
  const t1 = setInterval(hb, 4000);
  const t2 = setInterval(tryConnect, 3000);
  const t3 = setInterval(refreshStatus, 1000);
  post({ t: 'hello', cid, rev, epoch });
  refreshStatus();
  return {
    send(action) {
      if (status !== 'ok') return false;
      post({ t: 'act', aid: uid(), a: action });
      return true;
    },
    stop() { clearInterval(t1); clearInterval(t2); clearInterval(t3); try { peer && peer.destroy(); } catch { /* ignore */ } try { bc && bc.close(); } catch { /* ignore */ } },
    status: () => status,
  };
}

/* =====================================================================
 * Sons (synthétisés, aucun fichier) — côté écran d'affichage
 * ===================================================================== */
const Snd = {
  ctx: null,
  on: store.get('snd', false),
  ensure() {
    if (!this.on) return false;
    if (!this.ctx) { try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return false; } }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return true;
  },
  tone(f, t, d, type = 'triangle', g = 0.2, f2) {
    const c = this.ctx; const o = c.createOscillator(); const v = c.createGain(); const t0 = c.currentTime + t;
    o.type = type; o.frequency.setValueAtTime(f, t0);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + d);
    v.gain.setValueAtTime(0.0001, t0); v.gain.exponentialRampToValueAtTime(g, t0 + 0.02); v.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    o.connect(v); v.connect(c.destination); o.start(t0); o.stop(t0 + d + 0.05);
  },
  noise(t, d, g = 0.3, freq = 900) {
    const c = this.ctx; const n = Math.floor(c.sampleRate * d); const buf = c.createBuffer(1, n, c.sampleRate); const data = buf.getChannelData(0);
    for (let i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 2;
    const src = c.createBufferSource(); src.buffer = buf;
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq;
    const v = c.createGain(); v.gain.value = g;
    src.connect(f); f.connect(v); v.connect(c.destination); src.start(c.currentTime + t);
  },
  fanfare() { if (!this.ensure()) return; [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.tone(f, i * 0.1, 0.32, 'triangle', 0.22)); this.tone(1046.5, 0.45, 0.7, 'square', 0.08); },
  pop() { if (!this.ensure()) return; this.tone(500, 0, 0.12, 'sine', 0.25, 900); },
  low() { if (!this.ensure()) return; this.tone(260, 0, 0.3, 'sawtooth', 0.12, 150); },
  boom() { if (!this.ensure()) return; this.noise(0, 0.5, 0.35, 700); this.tone(110, 0, 0.35, 'sine', 0.3, 40); },
  crackle() { if (!this.ensure()) return; for (let i = 0; i < 6; i++) this.noise(0.05 * i, 0.06, 0.12, 5000); },
  finale() {
    if (!this.ensure()) return;
    const seq = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5, 1318.5];
    seq.forEach((f, i) => this.tone(f, i * 0.14, 0.4, 'triangle', 0.22));
    [261.6, 329.6, 392].forEach((f) => this.tone(f, 1.0, 1.6, 'sawtooth', 0.07));
  },
};

/* =====================================================================
 * Effets visuels : confettis, feux d'artifice, flash
 * ===================================================================== */
const FX = (() => {
  let cv; let ctx; let W = 0; let H = 0; let raf = 0; let last = 0; let lastBoom = 0;
  const sparks = []; const confetti = []; const rockets = [];
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  function init() {
    cv = $('#fx'); if (!cv) return;
    ctx = cv.getContext('2d');
    resize();
    window.removeEventListener('resize', resize); window.addEventListener('resize', resize);
  }
  function resize() {
    if (!cv) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = cv.clientWidth; H = cv.clientHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  const scale = () => Math.max(0.7, H / 800);

  function start() { if (!raf) { last = performance.now(); raf = requestAnimationFrame(loop); } }
  function loop(t) {
    const dt = Math.min(0.04, (t - last) / 1000 || 0.016); last = t;
    ctx.clearRect(0, 0, W, H);

    // fusées
    for (let i = rockets.length - 1; i >= 0; i--) {
      const r = rockets[i];
      r.vy += 120 * dt; r.y += r.vy * dt; r.x += r.vx * dt;
      if (Math.random() < 0.9) sparks.push({ x: r.x, y: r.y, vx: rnd(-20, 20), vy: rnd(10, 60), life: 0, max: rnd(0.3, 0.6), color: '#ffe9b0', size: 1.6, g: 120, drag: 0.9, px: r.x, py: r.y });
      if (r.vy >= -40 || r.y <= r.ty) { explode(r); rockets.splice(i, 1); }
    }
    // étincelles (additif)
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (let i = sparks.length - 1; i >= 0; i--) {
      const p = sparks[i];
      p.life += dt;
      if (p.life >= p.max) { sparks.splice(i, 1); continue; }
      p.px = p.x; p.py = p.y;
      p.vx *= Math.pow(p.drag, dt * 60); p.vy = p.vy * Math.pow(p.drag, dt * 60) + p.g * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      const a = 1 - p.life / p.max;
      ctx.strokeStyle = p.color; ctx.globalAlpha = Math.max(0, a);
      ctx.lineWidth = p.size * (0.5 + a);
      ctx.beginPath(); ctx.moveTo(p.px, p.py); ctx.lineTo(p.x, p.y); ctx.stroke();
    }
    // confettis
    ctx.globalCompositeOperation = 'source-over';
    for (let i = confetti.length - 1; i >= 0; i--) {
      const p = confetti[i];
      p.life += dt;
      if (p.life >= p.max || p.y > H + 40) { confetti.splice(i, 1); continue; }
      p.vx *= Math.pow(0.985, dt * 60);
      p.vy = Math.min(p.vy + 900 * dt * p.s, 260 * p.s);
      p.wob += dt * p.ws;
      p.x += (p.vx + Math.sin(p.wob) * 60 * p.s) * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
      ctx.globalAlpha = Math.min(1, (p.max - p.life) * 2);
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.scale(1, Math.cos(p.wob * 1.7));
      ctx.fillStyle = p.color;
      if (p.shape === 0) ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      else { ctx.beginPath(); ctx.arc(0, 0, p.w / 2.2, 0, 6.3); ctx.fill(); }
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    if (sparks.length || confetti.length || rockets.length) raf = requestAnimationFrame(loop);
    else { raf = 0; ctx.clearRect(0, 0, W, H); }
  }

  function explode(r) {
    const k = scale();
    const n = Math.round(rnd(70, 110));
    const palette = r.colors;
    const style = Math.random();
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2 + rnd(-0.05, 0.05);
      const sp = (style < 0.35 ? rnd(120, 380) : 330 + rnd(-30, 30)) * k;
      sparks.push({ x: r.x, y: r.y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, life: 0, max: rnd(1.1, 1.8), color: i % 5 === 0 ? '#ffffff' : pick(palette), size: 2.4 * k, g: 140 * k, drag: 0.965, px: r.x, py: r.y });
    }
    const now = performance.now();
    if (now - lastBoom > 220) { lastBoom = now; Snd.boom(); }
  }

  return {
    init,
    /** confettis : mode 'burst' (deux canons en bas) ou 'rain' (pluie depuis le haut) */
    confetti({ colors, count = 140, mode = 'burst' }) {
      if (!cv) return; resize();
      const k = scale();
      const cols = colors && colors.length ? colors : PALETTE;
      for (let i = 0; i < count; i++) {
        const base = { color: pick(cols), w: rnd(8, 15) * k, h: rnd(5, 9) * k, rot: rnd(0, 6.3), vr: rnd(-9, 9), life: 0, shape: Math.random() < 0.25 ? 1 : 0, wob: rnd(0, 6), ws: rnd(4, 9), s: rnd(0.85, 1.25), max: rnd(3.2, 5.2) };
        if (mode === 'rain') confetti.push({ ...base, x: rnd(0, W), y: rnd(-H * 0.4, -10), vx: rnd(-40, 40), vy: rnd(40, 160) });
        else {
          const left = i % 2 === 0; const ang = (left ? -62 : -118) * Math.PI / 180 + rnd(-0.38, 0.38); const sp = rnd(700, 1350) * k;
          confetti.push({ ...base, x: left ? W * 0.04 : W * 0.96, y: H * 0.98, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp });
        }
      }
      start();
    },
    fireworks(n, colors, spread = 1500) {
      if (!cv) return; resize();
      const k = scale();
      const cols = colors && colors.length ? colors : ['#ff3b5c', '#ffc400', '#19d36a', '#1fb6ff', '#c24dff'];
      for (let i = 0; i < n; i++) {
        setTimeout(() => {
          const x = rnd(W * 0.12, W * 0.88); const ty = rnd(H * 0.12, H * 0.45);
          const rc = [pick(cols), pick(cols), '#ffd23f'];
          rockets.push({ x, y: H + 10, vx: rnd(-40, 40), vy: -Math.sqrt(2 * 140 * (H - ty)) * Math.max(0.9, k * 0.95) - 40, ty, colors: rc });
          start();
        }, n === 1 ? 0 : rnd(0, spread));
      }
    },
    flash(color) {
      const el = $('#flash'); if (!el) return;
      el.style.background = color; el.classList.remove('go'); void el.offsetWidth; el.classList.add('go');
    },
    banner(html, color) {
      const el = $('#banner'); if (!el) return;
      el.innerHTML = '';
      const inner = h('div', { class: 'in', style: colorVars(color) });
      inner.innerHTML = html; el.append(inner);
      el.classList.remove('go'); void el.offsetWidth; el.classList.add('go');
    },
  };
})();

/* =====================================================================
 * Écran d'affichage (hôte)
 * ===================================================================== */
const Display = (() => {
  let state = loadState();
  let host = null; let prevScores = null; let lastFxId = null; let first = true;
  let manualPair = false; let podiumClosed = false; let podiumForRev = -1;
  const cards = new Map(); const shown = new Map(); let wake = null;
  let root;

  function loadState() {
    const s = store.get('state');
    return s && s.players && s.epoch ? s : defaultState();
  }
  function save() { store.set('state', state); }
  function apply(action) {
    const next = reduce(state, action);
    if (next === state) return;
    const prev = state; state = next; save();
    render(prev);
    host.broadcast();
  }

  function start() {
    store.set('role', 'display');
    let code = store.get('code'); if (!code) { code = genCode(); store.set('code', code); }
    root = $('#app');
    root.replaceChildren(h('div', { class: 'stage', id: 'stage' },
      h('div', { id: 'top' },
        h('div', { class: 'title', id: 'title' }),
        h('button', { class: 'pill codepill', id: 'codepill', title: 'Afficher le code de connexion', onclick: () => { manualPair = !manualPair; paintOverlays(); } }),
        h('button', { class: 'iconbtn', id: 'sndbtn', title: 'Son', onclick: toggleSound }),
        h('button', { class: 'iconbtn', id: 'fsbtn', title: 'Plein écran', onclick: toggleFS }),
      ),
      h('div', { id: 'board' }),
      h('div', { id: 'flash' }), h('div', { id: 'banner' }),
      h('canvas', { id: 'fx' }),
      h('div', { id: 'overlays' }),
    ));
    FX.init();
    host = startHost({ code, getState: () => state, handleAction: apply, onChange: paintHeader });
    window.addEventListener('resize', layout);
    document.addEventListener('pointerdown', () => { if (Snd.on) Snd.ensure(); }, { passive: true });
    document.addEventListener('visibilitychange', requestWake);
    if (!document.documentElement.requestFullscreen && !document.documentElement.webkitRequestFullscreen) $('#fsbtn').style.display = 'none';
    requestWake();
    render(null);
    setTimeout(layout, 50);
  }
  function requestWake() {
    try { if (navigator.wakeLock && document.visibilityState === 'visible') navigator.wakeLock.request('screen').then((w) => { wake = w; }).catch(() => {}); } catch { /* ignore */ }
  }
  function toggleSound() {
    Snd.on = !Snd.on; store.set('snd', Snd.on);
    if (Snd.on && Snd.ensure()) Snd.pop();
    paintHeader();
  }
  function toggleFS() {
    const d = document; const el = d.documentElement;
    if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
    else (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
  }

  function paintHeader() {
    if (!host) return;
    const t = $('#title'); if (!t) return;
    t.innerHTML = '';
    t.append(state.phase === 'end' ? 'Partie terminée' : `Manche ${state.roundNo}`, h('small', {}, `${state.players.length} joueurs`));
    const n = host.count();
    const cp = $('#codepill');
    cp.textContent = `${host.code}  ·  ${n} 📱`;
    $('#sndbtn').textContent = Snd.on ? '🔊' : '🔇';
    paintOverlays();
  }

  /* ---------- tableau des scores ---------- */
  function ensureCards() {
    const ids = new Set(state.players.map((p) => p.id));
    for (const [id, el] of cards) if (!ids.has(id)) { el.remove(); cards.delete(id); shown.delete(id); }
    const board = $('#board');
    for (const p of state.players) {
      if (cards.has(p.id)) continue;
      const el = h('div', { class: 'card' },
        h('span', { class: 'crown' }, '👑'), h('div', { class: 'rank' }), h('div', { class: 'nm' }), h('div', { class: 'sc' }, '0'), h('div', { class: 'dl' }));
      board.append(el); cards.set(p.id, el); shown.set(p.id, 0);
    }
  }
  function render(prev) {
    ensureCards(); paintHeader();
    const list = standings(state);
    const scores = computeScores(state);
    const leader = leaderOf(state);
    list.forEach((e, idx) => {
      const el = cards.get(e.p.id); if (!el) return;
      colorVars(e.p.color).split(';').forEach((kv) => { const i = kv.indexOf(':'); el.style.setProperty(kv.slice(0, i), kv.slice(i + 1)); });
      $('.nm', el).textContent = e.p.name;
      $('.rank', el).textContent = e.rank;
      el.classList.toggle('lead', leader === e.p.id);
      el.dataset.idx = idx;
      tween(e.p.id, e.score);
      if (prevScores && prevScores[e.p.id] != null && prevScores[e.p.id] !== e.score) deltaBadge(el, e.score - prevScores[e.p.id]);
    });
    list.forEach((e, idx) => { const el = cards.get(e.p.id); if (el) el.dataset.idx = idx; });
    prevScores = scores;
    layout();
    paintOverlays();
    // animations déclenchées par l'état
    const fx = state.fx;
    if (fx && fx.id !== lastFxId) {
      lastFxId = fx.id;
      if (!first && Date.now() - fx.ts < 8000) runFx(fx);
    }
    first = false;
  }
  function layout() {
    const board = $('#board'); if (!board) return;
    const list = standings(state); const n = list.length; if (!n) return;
    const W = board.clientWidth; const H = board.clientHeight; if (!W || !H) return;
    let best = null;
    for (let cols = 1; cols <= Math.min(n, 8); cols++) {
      const rows = Math.ceil(n / cols); const cw = W / cols; const ch = H / rows;
      const sc = Math.abs(Math.log((cw / ch) / 3.8)) + (cols * rows - n) * 0.02;
      if (!best || sc < best.sc) best = { cols, rows, cw, ch, sc };
    }
    const gap = Math.max(5, Math.min(12, best.ch * 0.08));
    list.forEach((e, i) => {
      const el = cards.get(e.p.id); if (!el) return;
      const col = Math.floor(i / best.rows); const row = i % best.rows;
      const w = best.cw - gap; const hh = best.ch - gap;
      el.style.setProperty('--h', hh + 'px');
      el.style.width = w + 'px'; el.style.height = hh + 'px';
      el.style.transform = `translate(${col * best.cw + gap / 2}px, ${row * best.ch + gap / 2}px)`;
    });
  }
  function tween(pid, target) {
    const el = cards.get(pid); const sc = $('.sc', el);
    const from = shown.get(pid) ?? 0;
    if (from === target) { sc.textContent = target; return; }
    if (el._tw) cancelAnimationFrame(el._tw);
    const t0 = performance.now(); const dur = 800;
    const step = (t) => {
      const k = clamp((t - t0) / dur, 0, 1); const e = 1 - (1 - k) ** 3;
      const v = Math.round(from + (target - from) * e);
      sc.textContent = v; shown.set(pid, v);
      if (k < 1) el._tw = requestAnimationFrame(step); else { shown.set(pid, target); }
    };
    el._tw = requestAnimationFrame(step);
  }
  function deltaBadge(el, d) {
    const b = $('.dl', el);
    b.textContent = (d > 0 ? '+' : '−') + Math.abs(d);
    b.classList.toggle('neg', d < 0);
    b.classList.remove('go'); void b.offsetWidth; b.classList.add('go');
  }

  /* ---------- célébrations ---------- */
  function runFx(fx) {
    const p = state.players.find((x) => x.id === fx.pid);
    const color = p ? p.color : '#ffd23f';
    const cols = [color, shade(color, 1.25), '#ffffff', '#ffd23f'];
    const card = p && cards.get(p.id);
    const pulse = () => { if (!card) return; card.classList.remove('pulse'); void card.offsetWidth; card.classList.add('pulse'); };
    switch (fx.kind) {
      case 'round':
        if (p) {
          FX.flash(color);
          FX.confetti({ colors: cols, count: 150 });
          FX.banner(`${esc(p.name)} remporte la manche !<small>Manche ${fx.n}${fx.pts ? ` · +${fx.pts}` : ''}</small>`, color);
          pulse(); Snd.fanfare();
          if (fx.lead) {
            const lp = state.players.find((x) => x.id === fx.lead);
            setTimeout(() => { FX.fireworks(3, [lp ? lp.color : color, '#ffd23f', '#fff'], 900); Snd.crackle(); }, 700);
          }
        }
        break;
      case 'adjust':
        pulse();
        if (fx.pts > 0) { FX.confetti({ colors: cols, count: 45 }); Snd.pop(); } else Snd.low();
        break;
      case 'end': finale(); break;
      case 'manual':
        if (fx.fxType === 'flash') { FX.flash(color); Snd.pop(); }
        else if (fx.fxType === 'confetti') { FX.confetti({ colors: PALETTE.slice(0, 14), count: 220 }); Snd.fanfare(); }
        else if (fx.fxType === 'fireworks') { FX.fireworks(8, PALETTE.slice(0, 12), 2400); }
        break;
      default: break;
    }
  }
  function finale() {
    const top = standings(state)[0];
    const color = top ? top.p.color : '#ffd23f';
    Snd.finale();
    FX.flash(color);
    FX.confetti({ colors: [color, '#ffd23f', '#fff', ...PALETTE.slice(0, 8)], count: 260 });
    FX.fireworks(18, [color, '#ffd23f', '#fff', ...PALETTE.slice(0, 6)], 9000);
    [1500, 4200, 7000].forEach((t) => setTimeout(() => FX.confetti({ colors: PALETTE.slice(0, 16), count: 120, mode: 'rain' }), t));
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- panneaux (connexion, podium) ---------- */
  function paintOverlays() {
    const box = $('#overlays'); if (!box) return;
    const n = host.count();
    const wantPair = state.phase === 'setup' || manualPair;
    const wantPodium = state.phase === 'end' && !(podiumClosed && podiumForRev === state.epoch);
    if (state.phase !== 'end') podiumClosed = false;
    const key = wantPodium ? 'podium:' + state.rev : wantPair ? `pair:${host.code}:${n}:${state.phase}:${host.peerOnline}` : '';
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.replaceChildren();
    if (wantPodium) box.append(podiumView());
    else if (wantPair) box.append(pairView(n));
  }
  function pairView(n) {
    const url = location.origin + location.pathname.replace(/index\.html$/, '') + '?join=' + host.code;
    const qr = h('div', { class: 'qr' });
    try { const q = qrcode(0, 'M'); q.addData(url); q.make(); qr.innerHTML = q.createSvgTag({ cellSize: 6, margin: 0, scalable: true }); } catch { qr.style.display = 'none'; }
    const isHttps = location.protocol === 'https:' || location.hostname === 'localhost';
    return h('div', { class: 'overlay' },
      state.phase !== 'setup' || manualPair ? h('button', { class: 'btn small close', onclick: () => { manualPair = false; paintOverlays(); } }, '✕ Fermer') : null,
      h('div', { class: 'panel' },
        h('h2', {}, state.phase === 'setup' ? 'Configurez la partie sur le smartphone' : 'Connecter une télécommande'),
        h('div', { class: 'code' }, host.code),
        qr,
        h('p', {}, 'Scannez le QR code avec le smartphone, ou ouvrez la page et saisissez le code.'),
        n > 0 ? h('p', { class: 'ok' }, `✅ ${n} télécommande${n > 1 ? 's' : ''} connectée${n > 1 ? 's' : ''}`) : h('p', {}, host.peerOnline ? 'En attente de la télécommande…' : (host.hasPeerLib ? 'Connexion au service de mise en relation…' : 'Mode local uniquement (bibliothèque réseau absente)')),
        !isHttps ? h('p', {}, '⚠️ Page non sécurisée (http) : le QR code ne fonctionnera que sur le même réseau.') : null,
        h('div', { class: 'acts' },
          h('button', { class: 'btn', onclick: () => window.open(location.pathname + '?join=' + host.code, '_blank') }, '🖥️ Télécommande sur cet appareil'),
          h('button', { class: 'btn', onclick: () => { store.del('role'); location.href = location.pathname; } }, 'Changer de mode'),
        ),
      ),
    );
  }
  function podiumView() {
    const list = standings(state);
    const top = list.filter((e) => e.rank <= 3);
    const byRank = [1, 2, 3].map((r) => top.filter((e) => e.rank === r));
    const winners = byRank[0].map((e) => e.p.name).join(' & ');
    const cols = [];
    // ordre classique : 2 – 1 – 3
    [[1, 2], [0, 1], [2, 3]].forEach(([ri, pos]) => {
      const e = byRank[ri][0]; if (!e) return;
      cols.push(h('div', { class: `col p${pos}`, style: colorVars(e.p.color) },
        h('div', { class: 'who' }, (pos === 1 ? '👑 ' : '') + e.p.name + (byRank[ri].length > 1 ? ` +${byRank[ri].length - 1}` : '')),
        h('div', { class: 'pts' }, `${e.score} pt${Math.abs(e.score) > 1 ? 's' : ''}`),
        h('div', { class: 'blk' }, pos)));
    });
    const others = list.filter((e) => e.rank > 3).map((e) => `${e.rank}. ${e.p.name} (${e.score})`).join('   ·   ');
    return h('div', { class: 'overlay', style: 'background:rgba(6,7,20,.55)' },
      h('button', { class: 'btn small close', onclick: () => { podiumClosed = true; podiumForRev = state.epoch; paintOverlays(); } }, '✕ Voir le tableau'),
      h('div', { class: 'panel', style: 'width:100%' },
        h('h2', {}, `🏆 ${winners || '—'} ${byRank[0].length > 1 ? 'gagnent' : 'gagne'} la partie !`),
        h('div', { class: 'podium' }, cols),
        others ? h('div', { class: 'others' }, others) : null,
      ));
  }

  return { start };
})();

/* =====================================================================
 * Télécommande (smartphone)
 * ===================================================================== */
const Ctrl = (() => {
  let net = null; let s = null; let status = 'connecting';
  let pending = []; let sheet = null; let editing = false; let draft = null;
  let root; let code = '';

  function start(c, remember = false) {
    code = c; if (remember) store.set('role', 'ctrl'); store.set('join', c);
    root = $('#app');
    net = startCtrl({
      code,
      onState: (st) => {
        const phaseChanged = !s || s.phase !== st.phase;
        s = st;
        pending = pending.filter((id) => s.players.some((p) => p.id === id));
        if (phaseChanged) { editing = false; draft = null; sheet = null; pending = []; }
        if (isSetupScreen() && !phaseChanged && draft) return; // ne pas écraser la saisie en cours
        render();
      },
      onStatus: (st) => { status = st; paintStatus(); },
    });
    render();
  }
  const isSetupScreen = () => !!s && (s.phase === 'setup' || editing);
  function send(action) {
    if (!net || !net.send(action)) { toast(status === 'connecting' ? 'Connexion en cours…' : 'Hors connexion — reconnexion…'); return false; }
    return true;
  }
  function paintStatus() {
    const el = $('#pill'); if (!el) return;
    el.className = 'pill ' + status;
    $('span', el).textContent = status === 'ok' ? 'Connecté' : status === 'lost' ? 'Déconnecté' : 'Connexion…';
  }
  const pill = () => h('div', { class: 'pill ' + status, id: 'pill' }, h('i'), h('span', {}, status === 'ok' ? 'Connecté' : status === 'lost' ? 'Déconnecté' : 'Connexion…'));

  function render() {
    const prevScroll = $('.tiles') ? $('.tiles').scrollTop : 0;
    const prevSheetScroll = $('.sheet') ? $('.sheet').scrollTop : 0;
    let view;
    if (!s) view = waiting();
    else if (isSetupScreen()) view = setupView();
    else if (s.phase === 'end') view = endView();
    else view = mainView();
    root.replaceChildren(view);
    if (s && sheet) { root.append(sheetView()); const sh = $('.sheet'); if (sh) sh.scrollTop = prevSheetScroll; }
    const t = $('.tiles'); if (t) t.scrollTop = prevScroll;
  }

  function waiting() {
    return h('div', { class: 'landing' },
      pill(),
      h('h1', {}, h('span', {}, code)),
      h('p', { class: 'sub' }, 'Connexion à l’écran d’affichage…'),
      h('p', { class: 'sub' }, 'Vérifiez que la page d’affichage est ouverte et que le code est correct.'),
      h('button', { class: 'btn', onclick: leave }, '← Changer de code'),
    );
  }
  function leave() { net && net.stop(); store.del('join'); store.del('role'); location.href = location.pathname; }

  /* ---------- écran principal : saisie des manches ---------- */
  function mainView() {
    const byId = Object.fromEntries(s.players.map((p) => [p.id, p]));
    const scores = computeScores(s);
    const tiles = s.players.map((p) => {
      const i = pending.indexOf(p.id);
      return h('button', { class: 'tile' + (i >= 0 ? ' sel' : ''), style: colorVars(p.color), onclick: () => toggle(p.id) },
        h('div', { class: 'nm' }, p.name),
        h('div', { class: 'sc' }, scores[p.id]),
        i >= 0 ? h('div', { class: 'rk' }, h('b', {}, i + 1, h('small', {}, `+${s.bareme[i] || 0}`))) : null,
        h('span', { class: 'adj', role: 'button', 'aria-label': 'Ajuster les points', onclick: (e) => { e.stopPropagation(); sheet = { k: 'adjust', pid: p.id }; render(); } }, '±'),
      );
    });
    const order = pending.length
      ? pending.map((id, i) => h('span', { class: 'chip', style: colorVars(byId[id].color) }, h('em', {}, i + 1), byId[id].name, ` +${s.bareme[i] || 0}`))
      : [h('span', {}, 'Touchez les joueurs dans l’ordre du buzzer')];
    return h('div', { class: 'ctrl' },
      h('div', { class: 'ctrl-head' },
        h('h1', {}, `Manche ${s.roundNo}`), pill(),
        h('button', { class: 'iconbtn', 'aria-label': 'Menu', onclick: () => { sheet = { k: 'menu' }; render(); } }, '☰')),
      h('div', { class: 'tiles' }, tiles),
      h('div', { class: 'bar' },
        h('div', { class: 'order' }, order),
        h('div', { class: 'row' },
          h('button', { class: 'btn', 'aria-label': 'Annuler la dernière saisie', disabled: !s.log.length, onclick: undo }, '↶'),
          h('button', { class: 'btn', 'aria-label': 'Vider la sélection', disabled: !pending.length, onclick: () => { pending = []; render(); } }, '✕'),
          h('button', { class: 'btn primary', disabled: !pending.length, onclick: validate }, pending.length ? `Valider la manche ${s.roundNo}` : 'Valider la manche'),
        )),
    );
  }
  function toggle(pid) {
    const i = pending.indexOf(pid);
    if (i >= 0) pending.splice(i, 1);
    else if (pending.length < s.bareme.length) pending.push(pid);
    else { toast(`Maximum ${s.bareme.length} rangs (voir le barème)`); return; }
    haptic(12); render();
  }
  function validate() {
    if (!pending.length) return;
    const awards = pending.map((pid, i) => ({ pid, pts: s.bareme[i] || 0 }));
    if (send({ type: 'round', ranking: pending.slice(), awards })) { pending = []; haptic(40); toast('Manche validée 🎉'); }
  }
  function undo() {
    if (!s.log.length) return;
    const e = s.log[s.log.length - 1];
    if (confirm(`Annuler ${e.kind === 'round' ? `la manche ${e.n}` : 'le dernier ajustement'} ?`)) send({ type: 'undo' });
  }

  /* ---------- configuration des joueurs ---------- */
  function setupView() {
    if (!draft) draft = s.players.map((p) => ({ ...p }));
    const inPlay = s.phase !== 'setup';
    const rows = draft.map((p, i) => h('div', { class: 'prow' },
      h('span', { class: 'n' }, i + 1),
      h('button', { class: 'sw', style: `background:${p.color}`, 'aria-label': 'Choisir la couleur', onclick: () => { sheet = { k: 'color', i }; render(); } }),
      h('input', { value: p.name, maxlength: 24, placeholder: `Joueur ${i + 1}`, autocapitalize: 'words', enterkeyhint: 'next', oninput: (e) => { draft[i].name = e.target.value; } }),
    ));
    const setCount = (n) => { draft = makePlayers(clamp(n, 2, 32), draft); render(); };
    return h('div', { class: 'setup' },
      h('div', { class: 'ctrl-head' }, h('h1', {}, inPlay ? 'Modifier les joueurs' : 'Nouvelle partie'), pill(),
        !inPlay ? h('button', { class: 'iconbtn', 'aria-label': 'Menu', onclick: () => { sheet = { k: 'menu' }; render(); } }, '☰') : null),
      h('div', { class: 'body' },
        h('div', { class: 'count' }, h('label', {}, 'Nombre de joueurs (jusqu’à 32)'),
          h('div', { class: 'stepper' }, h('button', { onclick: () => setCount(draft.length - 1) }, '−'), h('output', {}, draft.length), h('button', { onclick: () => setCount(draft.length + 1) }, '+'))),
        rows),
      h('div', { class: 'bar' }, h('div', { class: 'row' },
        inPlay ? h('button', { class: 'btn', onclick: () => { editing = false; draft = null; render(); } }, 'Annuler') : null,
        h('button', { class: 'btn primary', onclick: saveSetup }, inPlay ? 'Enregistrer' : 'Démarrer la partie ▶'))),
    );
  }
  function saveSetup() {
    document.activeElement && document.activeElement.blur && document.activeElement.blur();
    const players = draft.map((p, i) => ({ ...p, name: (p.name || '').trim() || `Joueur ${i + 1}` }));
    if (!send({ type: 'players', players })) return;
    if (s.phase === 'setup') send({ type: 'start' });
    draft = null; editing = false;
  }

  /* ---------- fin de partie ---------- */
  function endView() {
    const list = standings(s);
    const winners = list.filter((e) => e.rank === 1).map((e) => e.p.name).join(' & ');
    return h('div', { class: 'endwrap' },
      h('div', { style: 'display:flex;justify-content:center' }, pill()),
      h('h1', {}, `🏆 ${winners}`),
      list.map((e) => h('div', { class: 'rankrow', style: colorVars(e.p.color) }, h('span', { class: 'p' }, e.rank), h('span', { class: 'nm' }, e.p.name), h('span', { class: 'sc' }, e.score))),
      h('button', { class: 'btn primary block', onclick: () => send({ type: 'newgame', keep: true }) }, '🔁 Rejouer avec les mêmes joueurs'),
      h('button', { class: 'btn block', onclick: () => send({ type: 'newgame', keep: false }) }, '👥 Changer les joueurs'),
      h('button', { class: 'btn block', onclick: () => send({ type: 'resume' }) }, '↩︎ Reprendre la partie'),
      h('button', { class: 'btn block', onclick: () => send({ type: 'celebrate', fxType: 'fireworks' }) }, '🎆 Relancer le feu d’artifice'),
    );
  }

  /* ---------- feuilles (menu, ajustement, couleur…) ---------- */
  function close() { sheet = null; render(); }
  function sheetView() {
    let body;
    switch (sheet.k) {
      case 'menu': body = menuSheet(); break;
      case 'adjust': body = adjustSheet(); break;
      case 'color': body = colorSheet(); break;
      case 'bareme': body = baremeSheet(); break;
      case 'history': body = historySheet(); break;
      case 'fx': body = fxSheet(); break;
      default: body = h('div'); break;
    }
    return h('div', { class: 'backdrop', onclick: (e) => { if (e.target.classList.contains('backdrop')) close(); } }, h('div', { class: 'sheet' }, body));
  }
  const head = (t, back) => h('h2', {}, back ? h('button', { class: 'iconbtn', onclick: () => { sheet = { k: 'menu' }; render(); } }, '‹') : null, t, h('button', { class: 'iconbtn x', 'aria-label': 'Fermer', onclick: close }, '✕'));

  function menuSheet() {
    const item = (label, fn, cls = '') => h('button', { class: 'btn ' + cls, onclick: fn }, label);
    return h('div', {},
      head('Menu'),
      h('div', { class: 'menu-list' },
        item('🏅  Barème des points', () => { sheet = { k: 'bareme' }; render(); }),
        item('🎉  Célébrations', () => { sheet = { k: 'fx' }; render(); }),
        item('📜  Historique des manches', () => { sheet = { k: 'history' }; render(); }),
        item('👥  Modifier les joueurs', () => { if (s.phase === 'setup') { sheet = null; render(); } else { editing = true; draft = null; sheet = null; render(); } }),
        h('div', { class: 'sep' }),
        s.phase === 'play' ? item('🏁  Terminer la partie', () => { if (confirm('Terminer la partie et afficher le podium ?')) { sheet = null; send({ type: 'finish' }); } }) : null,
        s.phase === 'play' ? item('🔄  Remettre les scores à zéro', () => { if (confirm('Remettre tous les scores à zéro ?')) { sheet = null; send({ type: 'newgame', keep: true }); } }, 'danger') : null,
        item('📺  Changer de code / de mode', leave),
      ));
  }
  function adjustSheet() {
    const p = s.players.find((x) => x.id === sheet.pid); if (!p) { sheet = null; return h('div'); }
    const sc = computeScores(s)[p.id];
    const btn = (v) => h('button', { class: 'btn ' + (v < 0 ? 'neg' : 'pos'), onclick: () => { haptic(15); send({ type: 'adjust', pid: p.id, pts: v }); } }, (v > 0 ? '+' : '−') + Math.abs(v));
    const input = h('input', { type: 'number', inputmode: 'numeric', pattern: '-?[0-9]*', placeholder: 'Autre valeur (ex. -3)' });
    return h('div', {},
      head('Ajuster les points'),
      h('div', { class: 'adjhead', style: colorVars(p.color) }, h('b', {}, p.name), h('span', {}, sc)),
      h('div', { class: 'adjgrid' }, [-5, -1, 1, 5, 10].map(btn)),
      h('div', { class: 'custom' }, input, h('button', { class: 'btn primary', onclick: () => { const v = parseInt(input.value, 10); if (v) { send({ type: 'adjust', pid: p.id, pts: v }); input.value = ''; } } }, 'Appliquer')),
    );
  }
  function colorSheet() {
    const i = sheet.i; const cur = draft[i].color;
    const used = new Set(draft.map((p, k) => (k === i ? null : p.color)));
    return h('div', {},
      head(`Couleur de ${draft[i].name || 'Joueur ' + (i + 1)}`),
      h('div', { class: 'palette' }, PALETTE.map((c) => h('button', { class: (c === cur ? 'cur ' : '') + (used.has(c) ? 'used' : ''), style: `background:${c}`, 'aria-label': c, onclick: () => { draft[i].color = c; sheet = null; render(); } }))),
    );
  }
  function baremeSheet() {
    const labels = ['1er', '2ᵉ', '3ᵉ', '4ᵉ'];
    const set = (i, v) => { const b = s.bareme.slice(); b[i] = clamp(v, -99, 99); send({ type: 'bareme', bareme: b }); };
    return h('div', {},
      head('Barème des points', true),
      h('p', { style: 'color:var(--muted);margin:0 0 8px' }, 'Points donnés selon l’ordre d’arrivée au buzzer. Un rang à 0 reste comptabilisé dans l’ordre.'),
      s.bareme.map((v, i) => h('div', { class: 'brow' }, h('span', {}, `${labels[i] || i + 1 + 'ᵉ'} à buzzer`),
        h('div', { class: 'stepper sm' }, h('button', { onclick: () => set(i, v - 1) }, '−'), h('output', {}, v), h('button', { onclick: () => set(i, v + 1) }, '+')))),
    );
  }
  function historySheet() {
    const names = Object.fromEntries(s.players.map((p) => [p.id, p.name]));
    const items = s.log.slice().reverse().map((e) => h('div', { class: 'it' },
      h('b', {}, e.kind === 'round' ? `Manche ${e.n}` : 'Ajustement'),
      e.awards.map((a) => h('span', { class: a.pts < 0 ? 'neg' : '' }, `${names[a.pid] || '?'} ${a.pts > 0 ? '+' : '−'}${Math.abs(a.pts)}`))));
    return h('div', {}, head('Historique', true), items.length ? h('div', { class: 'hist' }, items) : h('p', { style: 'color:var(--muted)' }, 'Aucune manche pour le moment.'),
      items.length ? h('button', { class: 'btn block danger', style: 'margin-top:12px', onclick: undo }, '↶ Annuler la dernière saisie') : null);
  }
  function fxSheet() {
    const go = (t) => { if (send({ type: 'celebrate', fxType: t })) toast('Envoyé à l’écran 🎉'); };
    return h('div', {}, head('Célébrations', true),
      h('p', { style: 'color:var(--muted);margin:0 0 10px' }, 'Déclenchez une animation à la demande sur l’écran d’affichage.'),
      h('div', { class: 'menu-list' },
        h('button', { class: 'btn', onclick: () => go('flash') }, '⚡  Flash'),
        h('button', { class: 'btn', onclick: () => go('confetti') }, '🎊  Confettis'),
        h('button', { class: 'btn', onclick: () => go('fireworks') }, '🎆  Feux d’artifice')));
  }

  return { start };
})();

/* =====================================================================
 * Accueil et démarrage
 * ===================================================================== */
function landing() {
  const root = $('#app');
  const input = h('input', { class: 'codein', maxlength: 4, placeholder: 'CODE', autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false', inputmode: 'text' });
  const last = store.get('join');
  if (last) input.value = last;
  const go = () => {
    const c = input.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (c.length !== 4) { toast('Le code comporte 4 caractères'); return; }
    Ctrl.start(c, true);
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  input.addEventListener('input', () => { input.value = input.value.toUpperCase(); });
  root.replaceChildren(h('div', { class: 'landing' },
    h('h1', {}, '🎉 Buzz ', h('span', {}, 'Party')),
    h('p', { class: 'sub' }, 'Gardez le score de vos quizz : saisie sur smartphone, résultats en grand sur iPad ou Mac.'),
    h('div', { class: 'choices' },
      h('div', { class: 'choice' }, h('div', { class: 'ico' }, '📺'), h('h2', {}, 'Écran d’affichage'), h('p', {}, 'Sur l’iPad ou le Mac : tableau des scores et animations.'),
        h('button', { class: 'btn primary', onclick: () => Display.start() }, 'Ouvrir l’affichage')),
      h('div', { class: 'choice' }, h('div', { class: 'ico' }, '📱'), h('h2', {}, 'Télécommande'), h('p', {}, 'Sur le smartphone : saisissez le code affiché à l’écran.'),
        input, h('button', { class: 'btn', onclick: go }, 'Se connecter')),
    )));
}

function boot() {
  const params = new URLSearchParams(location.search);
  const join = (params.get('join') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (join.length === 4) { Ctrl.start(join); return; }
  const role = store.get('role');
  if (role === 'display') { Display.start(); return; }
  if (role === 'ctrl' && store.get('join')) { Ctrl.start(store.get('join'), true); return; }
  landing();
}
boot();
})();
