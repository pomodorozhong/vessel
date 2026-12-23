// 戰鬥手感調整場的主程式，照 docs/tech-direction.md 的架構：
//   模擬    Rust/WASM（fight.wasm）在 worker 裡以固定步長跑，每一步送一份快照回來
//   畫面    主執行緒只做輸入、繪製、聲音與介面；快照排在短佇列裡，畫面固定落後模擬幾步播放
//   繪製    自己的 WebGPU 繪製器，角色動畫在 compute shader 裡算
//   聲音    事件變成小訊息送進 AudioWorklet，由它合成與混音
// 這一頁的主迴圈只寫進預先配置好的陣列；DOM 只在數值改變時更新。
import fightUrl from '../wasm/fight.wasm?url';
import { GpuUnavailable, initGpu, showUnsupported } from '../gpu';
import { Overlay, Stat, fmt } from '../overlay';
import { A, ADEF, AGROUPS, AMETA, APRESETS } from './anim-params';
import { audioStats, flushAudio, setEar, setVolume, sfx, startAudio, toggleMute } from './audio';
import { FightClock } from './clock';
import { makeBook, showTab, wirePanel } from './panel';
import type { Book } from './panel';
import { DEF, GROUPS, META, P, PRESETS, SIM_INDEX, SIM_KEYS } from './params';
import { EVENT_F32, EV_CHAIN, EV_CLASH, EV_DASH_END, EV_HIT, EV_IMPACT, EV_LAND, EV_SLAM, EV_SWING, HEADER_F32, H_ACT_ID, H_BLUE, H_COMBO, H_EVENTS, H_FLAGS, H_HP, H_KO, H_LATE, H_N, H_RED, H_SEQ, H_STEP_MS, H_TIME, UNIT_F32 } from './protocol';
import { FightRenderer, PASSES } from './render';

const $ = (id: string) => document.getElementById(id)!;
const canvas = $('game') as HTMLCanvasElement, stage = $('stage');
const CAP_PER_SIDE = 300, MAX_UNITS = CAP_PER_SIDE * 2 + 1;
const q = new URLSearchParams(location.search);

// ---------------------------------------------------------------- 兩本參數與面板
let feel: Book, anim: Book;
let simDirty = false, needRestart = false, needRescale = false;
const simParams = new Float32Array(SIM_KEYS.length);
function tagUpdate() {
  if (!feel || !anim) return;
  const f = PRESETS[feel.cur], a = APRESETS[anim.cur];
  $('presetTag').innerHTML = '手感 ' + feel.keyLabel(feel.cur) + '　' + f.name + '　·　' + f.ref + '<br>動畫 ' + anim.keyLabel(anim.cur) + '　' + a.name;
}
function buildBooks() {
  feel = makeBook({
    id: 'feel', title: '打擊手感預設', groups: GROUPS, presets: PRESETS, vals: P, def: DEF, meta: META, openCount: 4,
    keyLabel: (i) => String((i + 1) % 10), refWord: '參考', note: '依印象調的近似值，不是從遊戲裡量的。',
    onSet(k, _v, ui) {
      if (k in SIM_INDEX) { simDirty = true; if (k === 'perSide' && ui) needRestart = true; if (k === 'eHP' || k === 'pHP') needRescale = true; }
      if (k === 'vol') setVolume();
      if (k === 'simHz' || k === 'timeScale' || k === 'lagSteps') clockDirty = true;
      if (k === 'resScale') renderer?.resize(P.resScale);
    },
    onPreset(_i, old) {
      simDirty = true; needRescale = true; clockDirty = true;
      if (P.perSide !== old.perSide) needRestart = true;
      setVolume(); renderer?.resize(P.resScale);
    },
  }, tagUpdate);
  anim = makeBook({
    id: 'anim', title: '角色動畫預設', groups: AGROUPS, presets: APRESETS, vals: A, def: ADEF, meta: AMETA, openCount: 4,
    keyLabel: (i) => '⇧' + (i + 1), refWord: '方向', note: '只改角色怎麼動，不會動到打擊手感那一頁的任何數值。',
  }, tagUpdate);
  wirePanel(feel, anim, () => restart(), () => renderer?.resize(P.resScale));
}

// ---------------------------------------------------------------- 模擬 worker 與快照的交接
let worker: Worker, clock: FightClock, renderer: FightRenderer | null = null;
let clockDirty = false, paused = false, epoch = 1, seed = q.has('seed') ? +q.get('seed')! : (Math.random() * 1e9) | 0;
let cur: Float32Array | null = null, curU: Uint32Array | null = null;   // 正在播放的那份快照
let units = 0;
const stepStat = new Stat(), lateStat = new Stat(), frameStat = new Stat(), encodeStat = new Stat(), inputStat = new Stat(60), aheadStat = new Stat();
const gpuStat = PASSES.map(() => new Stat());
let idleResolve: ((r: unknown) => void) | null = null;
const release = (b: ArrayBuffer) => worker.postMessage({ type: 'return', buffer: b }, [b]);

function pushParams() {
  for (let i = 0; i < SIM_KEYS.length; i++) simParams[i] = P[SIM_KEYS[i]];
  if (needRestart) epoch++;
  worker.postMessage({ type: 'params', params: simParams, restart: needRestart, rescale: needRescale && !needRestart, seed, epoch });
  if (needRestart) afterRestart();
  simDirty = needRestart = needRescale = false;
}
function pushClock() {
  // A hidden tab draws nothing, so the fight waits for it: the worker's timer would otherwise keep stepping.
  worker.postMessage({ type: 'clock', hz: P.simHz, timeScale: P.timeScale, paused: paused || document.hidden });
  clock.hz = P.simHz; clockDirty = false;
}
function afterRestart() {
  clock.reset(); cur = curU = null; renderer?.clearEffects();
  trauma = punch = kickX = kickY = 0; impactT = 0; impactAct = -1; camInit = false; shown.over = false;
  $('banner').hidden = true;
}
function restart(s?: number) {
  seed = s ?? ((Math.random() * 1e9) | 0);
  for (let i = 0; i < SIM_KEYS.length; i++) simParams[i] = P[SIM_KEYS[i]];
  worker.postMessage({ type: 'params', params: simParams, restart: true, seed, epoch: ++epoch });
  simDirty = needRestart = needRescale = false;
  afterRestart();
}

// ---------------------------------------------------------------- 事件：畫面播到那一步的結尾時才發生，所以聲音、火花和畫面對得上
let trauma = 0, punch = 0, kickX = 0, kickY = 0, kickPhase = 0, impactT = 0, impactAct = -1;
function onSpanEnd(b: ArrayBuffer) {
  const u = new Uint32Array(b, 0, HEADER_F32), h = new Float32Array(b, 0, HEADER_F32), n = u[H_N], ne = u[H_EVENTS];
  if (!ne || !renderer) return;
  const off = (HEADER_F32 + UNIT_F32 * n) * 4, f = new Float32Array(b, off, ne * EVENT_F32), w = new Uint32Array(b, off, ne * EVENT_F32);
  const r = renderer;
  for (let i = 0; i < ne; i++) {
    const o = i * EVENT_F32, type = w[o] & 255, sub = (w[o] >> 8) & 255, cnt = w[o] >>> 16, x = f[o + 1], y = f[o + 2], a = f[o + 3], bb = f[o + 4], c = f[o + 5];
    if (type === EV_HIT) {
      r.sparks(x, y, bb + 1, P.sparks, P.sparkSpeed, 1, 0.85, 0.45);
      if (P.dmgNum) r.number(x, y, bb, a, c > 0.5, P.dmgNumSize);
    } else if (type === EV_IMPACT) {
      const key = sub === 1 ? 'a1' : sub === 2 ? 'a2' : 'a3';
      const sh = P[key + '_shake'] * (c > 0.5 ? 1 : 0.35) * (0.6 + 0.4 * Math.min(1, a / 8));
      trauma = Math.min(2.5, trauma + sh); punch = Math.min(1, punch + sh);
      kickX += x * sh; kickY += y * sh; kickPhase = 0;
      if (P.ifStyle > 0 && a >= P.ifHits && impactAct !== h[H_ACT_ID]) { impactAct = h[H_ACT_ID]; impactT = P.ifDur; sfx.boom(); }
      sfx.hit(cnt, bb, sub, h[H_COMBO]);
    } else if (type === EV_SWING) {
      sfx.swing(sub);
      if (sub === 1) r.decal(0, x, y, a, P.a1_range, 0, Math.min(Math.PI * 2, P.a1_arc * Math.PI / 180), P.trailTime, 1, 0.94, 0.72, 0.7);
    } else if (type === EV_DASH_END) {
      const dx = a - x, dy = bb - y;
      r.decal(1, (x + a) / 2, (y + bb) / 2, Math.atan2(dx, dy), c, Math.hypot(dx, dy), 0, P.trailTime * 1.3, 0.75, 0.89, 1, 0.55);
    } else if (type === EV_SLAM) {
      r.decal(2, x, y, 0, a, 0, 0, Math.max(0.18, P.trailTime * 1.4), 1, 0.89, 0.63, 0.9);
      r.decal(3, x, y, 0, a * 0.45, 0, 0, 2.2, 0.16, 0.15, 0.13, 0.5);
      for (let k = 0; k < 8; k++) { const t = k / 8 * Math.PI * 2; r.sparks(x + Math.cos(t) * a * 0.5, y + Math.sin(t) * a * 0.5, 0, Math.round(P.dust * 1.4), 1.4, 0.8, 0.79, 0.64, 0, 0, true); }
      r.sparks(x, y, 0.4, P.sparks * 2, P.sparkSpeed, 1, 0.9, 0.5);
      trauma = Math.min(2.5, trauma + P.a3_shake * 0.4); punch = Math.min(1, punch + 0.3);
      sfx.land(1.6, x, y);
    } else if (type === EV_LAND) {
      r.sparks(x, y, 0, Math.round(P.dust * Math.min(1.5, a / 12)), Math.min(1.5, a / 12), 0.8, 0.79, 0.64, 0, 0, true);
      sfx.land(Math.min(1, a / 16), x, y);
    } else if (type === EV_CLASH) {
      r.sparks(x, y, 1.1, 2, 5, 1, 0.9, 0.6); sfx.clash(x, y);
    } else if (type === EV_CHAIN) {
      r.sparks(x, y, 1, Math.ceil(P.sparks * 0.4), P.sparkSpeed * 0.7, 1, 0.9, 0.6); sfx.thud(x, y);
      if (P.dmgNum && a > 0) r.number(x, y, 0, a, c > 0.5, P.dmgNumSize);
    }
  }
}

// ---------------------------------------------------------------- 介面：數值變了才動 DOM
const shown = { ko: -1, combo: -1, blue: -1, red: -1, hp: -1, sec: -1, over: false, act: -1, down: false };
function hud(h: Float32Array, u: Uint32Array) {
  const sec = Math.floor(h[H_TIME]);
  if (sec !== shown.sec) { shown.sec = sec; $('clock').textContent = Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }
  const act = h[16] | 0;
  if (act !== shown.act) { shown.act = act; for (let i = 1; i <= 3; i++) $('mv' + i).classList.toggle('on', act === i); }
  if (h[H_BLUE] !== shown.blue) { shown.blue = h[H_BLUE]; $('nA').textContent = String(shown.blue); }
  if (h[H_RED] !== shown.red) { shown.red = h[H_RED]; $('nB').textContent = String(shown.red); }
  const hp = Math.ceil(h[H_HP] * P.pHP), down = (u[H_FLAGS] & 16) !== 0;
  if (hp !== shown.hp || down !== shown.down) {
    shown.hp = hp; shown.down = down;
    $('hpFill').style.width = (100 * h[H_HP]).toFixed(1) + '%'; $('hpTxt').textContent = down ? '倒地中' : hp + ' / ' + P.pHP;
  }
  if (h[H_KO] !== shown.ko) { shown.ko = h[H_KO]; $('ko').firstChild!.nodeValue = String(shown.ko); if (shown.ko > 0) $('ko').animate([{ transform: 'scale(1.5)' }, { transform: 'scale(1)' }], { duration: 160 }); }
  if (h[H_COMBO] !== shown.combo) {
    shown.combo = h[H_COMBO]; const c = $('chain'); c.hidden = shown.combo < 2; c.firstChild!.nodeValue = String(shown.combo);
    if (shown.combo > 1) c.animate([{ transform: 'scale(1.6)' }, { transform: 'scale(1)' }], { duration: 140 });
  }
  const over = (u[H_FLAGS] & 1) !== 0;
  if (over !== shown.over) {
    shown.over = over; $('banner').hidden = !over;
    if (over) {
      const w = ((u[H_FLAGS] >> 1) & 3) - 1;
      $('banTitle').textContent = w === 0 ? '藍軍獲勝' : w === 1 ? '紅軍獲勝' : '兩敗俱傷';
      $('banNote').textContent = '打了 ' + Math.floor(sec / 60) + ' 分 ' + String(sec % 60).padStart(2, '0') + ' 秒，你擊破 ' + h[H_KO] + ' 人。按 R 重新開戰。';
    }
  }
}

// ---------------------------------------------------------------- 輸入：鍵盤、滑鼠、搖桿，每一格讀一次，有變才送
const keys: Record<string, boolean> = {};
let seq = 0, sentX = 0, sentY = 0, sentAimX = 0, sentAimY = 0, pendAttack = 0, pendSeq = 0, pendAt = 0;
let mouseNx = 0, mouseNy = 0, hasMouse = false;
const aim = new Float32Array(2);
const padHeld = [false, false, false];
function attack(n: number) { void startAudio(); pendAttack = n; }
const typing = (e: KeyboardEvent) => { const t = e.target as HTMLElement | null; return !!t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && ['number', 'search', 'text'].includes((t as HTMLInputElement).type))); };
addEventListener('keydown', (e) => {
  if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
  const c = e.code; keys[c] = true;
  if (c === 'KeyJ') attack(1); else if (c === 'KeyK') attack(2); else if (c === 'KeyL' || c === 'Space') { attack(3); e.preventDefault(); }
  else if (c === 'KeyR') { void startAudio(); restart(); }
  else if (c === 'KeyP') { paused = !paused; clockDirty = true; }
  else if (c === 'KeyM') toggleMute();
  else if (c === 'F2') { e.preventDefault(); const o = $('overlay'); o.style.display = o.style.display === 'none' ? '' : 'none'; }
  else if (c === 'Tab') { e.preventDefault(); document.body.classList.toggle('nopanel'); renderer?.resize(P.resScale); }
  else if (/^Digit\d$/.test(c) && !e.repeat) { const n = +c.slice(5); if (e.shiftKey) { if (n >= 1 && n <= APRESETS.length) { anim.apply(n - 1); showTab('anim'); } } else feel.apply((n + 9) % 10); }
  else if (c.startsWith('Arrow') && (e.target as HTMLElement).tagName !== 'INPUT') e.preventDefault();
});
addEventListener('keyup', (e) => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
stage.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); mouseNx = (e.clientX - r.left) / r.width * 2 - 1; mouseNy = -((e.clientY - r.top) / r.height * 2 - 1); hasMouse = true; });
stage.addEventListener('pointerdown', (e) => { if ((e.target as HTMLElement).id === 'panelBtn') return; if (e.button === 0) attack(1); else if (e.button === 2) attack(2); else if (e.button === 1) { attack(3); e.preventDefault(); } });
stage.addEventListener('contextmenu', (e) => e.preventDefault());
function readInput(now: number) {
  let mx = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  let my = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
  const pad = navigator.getGamepads ? navigator.getGamepads()[0] : null;
  if (pad) {
    const ax = pad.axes[0] || 0, ay = pad.axes[1] || 0;
    if (Math.hypot(ax, ay) > 0.25) { mx = ax; my = -ay; }
    const b = [pad.buttons[2]?.pressed, pad.buttons[3]?.pressed, pad.buttons[0]?.pressed || pad.buttons[1]?.pressed];
    for (let i = 0; i < 3; i++) { if (b[i] && !padHeld[i]) attack(i + 1); padHeld[i] = !!b[i]; }
  }
  const aimOk = hasMouse && !!renderer && renderer.ground(mouseNx, mouseNy, aim);
  const aimMoved = P.mouseAim > 0.5 && aimOk && (Math.abs(aim[0] - sentAimX) > 0.05 || Math.abs(aim[1] - sentAimY) > 0.05);
  if (mx !== sentX || my !== sentY || pendAttack || aimMoved) {
    sentX = mx; sentY = my; sentAimX = aim[0]; sentAimY = aim[1]; seq++;
    if (pendAttack) { pendSeq = seq; pendAt = now; }
    worker.postMessage({ type: 'input', seq, mx, my, aimX: aim[0], aimY: aim[1], hasAim: aimOk, attack: pendAttack });
    pendAttack = 0;
  }
}

// ---------------------------------------------------------------- 主迴圈
let frameMs = 16.7;   // a slow average of the time between frames
let last = 0, time = 0, camX = 0, camY = 0, camInit = false, poseAcc = 0, frames = 0;
const eye: [number, number, number] = [0, 0, 0], target: [number, number, number] = [0, 0, 0];
let overlay: Overlay;
function frame(now: number) {
  requestAnimationFrame(frame);
  const rdt = Math.min(100, now - last || 0); last = now;
  const rs = paused ? 0 : rdt / 1000;
  if (!paused) time += rs;
  if (clockDirty) pushClock();
  if (simDirty) pushParams();
  readInput(now);
  // The lag is the slider's value, but never less than about two frames' worth of steps: with fewer steps waiting than one
  // frame plays through, every late snapshot would show as a stutter (120 steps a second on a 60 Hz screen, for example).
  if (rdt > 0 && rdt < 100) frameMs += (rdt - frameMs) * 0.05;
  clock.lagSteps = Math.max(P.lagSteps, 2.2 * frameMs * P.simHz / 1000);
  clock.frame(paused ? 0 : rdt);
  if (!clock.current || !renderer || !cur || !curU) { overlay.update(now); return; }
  if (clock.changed) renderer.uploadSnapshot(clock.current, units);
  frames++; frameStat.push(rdt);
  // ---- 鏡頭：跟著玩家，震動、順著打擊方向的甩動、推近
  const a = clock.alpha, px = cur[HEADER_F32] + (cur[HEADER_F32 + 4] - cur[HEADER_F32]) * a, py = cur[HEADER_F32 + 1] + (cur[HEADER_F32 + 5] - cur[HEADER_F32 + 1]) * a;
  if (!camInit) { camX = px; camY = py; camInit = true; }
  const k = 1 - Math.exp(-P.camLag * rs); camX += (px - camX) * k; camY += (py - camY) * k;
  const decay = Math.exp(-P.shakeDecay * rs);
  trauma *= decay; punch *= Math.exp(-9 * rs); kickX *= decay; kickY *= decay; kickPhase += rs;
  if (impactT > 0 && !paused) impactT -= rdt;
  const pit = P.camPitch * Math.PI / 180, t = time * P.shakeFreq * Math.PI * 2, amp = P.shakeAmp * trauma;
  const n1 = (Math.sin(t) + Math.sin(t * 1.73 + 1.3)) * 0.5, n2 = (Math.sin(t * 1.21 + 4.1) + Math.sin(t * 2.07 + 0.7)) * 0.5, n3 = Math.sin(t * 0.83 + 2.2);
  const osc = Math.cos(kickPhase * P.shakeFreq * Math.PI * 2) * P.shakeAmp * P.shakeDir * 0.7, rnd = amp * (1 - P.shakeDir) * 0.5;
  const tx = camX + kickX * osc + n1 * rnd, ty = camY + kickY * osc + n2 * rnd * 0.6, oz = n2 * rnd * 0.6;
  eye[0] = tx; eye[1] = ty - P.camDist * Math.cos(pit); eye[2] = P.camDist * Math.sin(pit) + oz + 1;
  target[0] = tx; target[1] = ty; target[2] = 1 + oz;
  setEar(camX, camY);
  // ---- 姿勢更新率（一拍二、一拍三）
  let poseTick = true;
  if (A.t_fps < 60) { poseAcc += rs; poseTick = poseAcc >= 1 / A.t_fps; if (poseTick) poseAcc %= 1 / A.t_fps; }
  const enc = renderer.frame({
    alpha: a, simDt: clock.simDt, realDt: rs, holding: clock.holding, tickEnd: clock.tickEnd, poseTick, time,
    units, eye, target, roll: P.shakeRot * Math.PI / 180 * Math.min(1.5, amp) * n3, fov: P.camFov - P.zoomPunch * punch,
    act: cur, hz: P.simHz, P, impact: impactT > 0, chroma: P.chroma * Math.min(1.5, trauma), blur: P.radialBlur * punch,
  });
  encodeStat.push(enc); aheadStat.push(clock.ahead);
  for (let i = 0; i < PASSES.length; i++) if (Number.isFinite(renderer.timer.ms[i])) gpuStat[i].push(renderer.timer.ms[i]);
  flushAudio();
  overlay.update(now);
}

function overlayLines(): string[] {
  const f = frameStat.summary(), s = stepStat.summary(), l = lateStat.summary(), e = encodeStat.summary(), i = inputStat.summary(), ah = aheadStat.summary();
  const g = gpuStat.map((x) => x.summary());
  const gpuTotal = g.reduce((t, x) => t + (Number.isFinite(x.med) ? x.med : 0), 0);
  return [
    `每格 ${fmt(f.med, 1)} ms（中位數），最慢 1% ${fmt(f.p99, 1)}　約 ${fmt(1000 / f.med, 0)} fps`,
    `模擬 ${P.simHz} Hz　${units} 人　每步 ${fmt(s.med)} ms，最慢 1% ${fmt(s.p99)}　晚到 ${fmt(l.p99)}`,
    `快照 還沒播的 ${fmt(ah.med, 2)} 步（目標 ${fmt(clock.lagSteps, 2)}，畫完這一格之後量）　沒得播 ${clock.starved} 格　丟掉 ${clock.dropped}`,
    `出招到畫面開始動 ${fmt(i.med, 0)} ms，最慢 ${fmt(i.max, 0)}`,
    `主執行緒編碼 ${fmt(e.med)} ms，最慢 1% ${fmt(e.p99)}　繪製呼叫 ${renderer?.drawCalls ?? 0}`,
    renderer?.timer.enabled ? `GPU ${fmt(gpuTotal)} ms　` + PASSES.map((p, k) => `${p} ${fmt(g[k].med)}`).join('　') : 'GPU 時間：這個瀏覽器沒有 timestamp-query',
    `解析度 ${renderer?.iw}×${renderer?.ih} → ${renderer?.cw}×${renderer?.ch}　聲音 ${audioStats.active} 聲部，搶走 ${audioStats.stolen}，丟掉 ${audioStats.dropped}`,
  ];
}

// ---------------------------------------------------------------- 啟動：WASM 編譯、worker 與 GPU 同時開始
async function boot() {
  buildBooks();
  feel.apply(Math.min(9, Math.max(0, (+(q.get('preset') || 1)) - 1)));
  anim.apply(Math.min(APRESETS.length - 1, Math.max(0, (+(q.get('anim') || 1)) - 1)));
  if (q.has('anim')) showTab('anim');
  if (q.get('overlay') === '0') $('overlay').style.display = 'none';
  overlay = new Overlay(overlayLines);
  worker = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
  clock = new FightClock(P.simHz, P.lagSteps, 8, release);
  clock.onTake = (b) => {
    cur = new Float32Array(b); curU = new Uint32Array(b, 0, HEADER_F32); units = curU[H_N];
    stepStat.push(cur[H_STEP_MS]); lateStat.push(cur[H_LATE]);
    if (pendSeq && curU[H_SEQ] >= pendSeq) { inputStat.push(performance.now() - pendAt); pendSeq = 0; }
    hud(cur, curU);
  };
  clock.onEnd = onSpanEnd;
  clock.onSkip = (b) => { const u = new Uint32Array(b, 0, HEADER_F32); renderer?.ingest(b, u[H_N], u[1]); };
  document.addEventListener('visibilitychange', () => { clockDirty = true; if (document.hidden) pushClock(); });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'snapshot') { if (m.epoch === epoch) clock.onSnapshot(m.buffer); else release(m.buffer); }   // a snapshot of a fight that was restarted: hand it straight back
    else if (m.type === 'ready') { if (m.paramCount !== SIM_KEYS.length) console.error(`sim expects ${m.paramCount} params, the page sends ${SIM_KEYS.length}`); }
    else if (m.type === 'idle') { epoch = m.epoch; afterRestart(); idleResolve?.({ times: Array.from(m.times as Float32Array), ms: m.ms }); idleResolve = null; }
  };
  const modP = WebAssembly.compileStreaming(fetch(fightUrl));
  const gpuP = initGpu(canvas);
  for (let i = 0; i < SIM_KEYS.length; i++) simParams[i] = P[SIM_KEYS[i]];
  const mod = await modP;
  worker.postMessage({ type: 'init', module: mod, capPerSide: CAP_PER_SIDE, params: simParams, hz: P.simHz, seed, epoch });
  pushClock(); simDirty = needRestart = needRescale = false;
  try {
    const gpu = await gpuP;
    gpu.device.addEventListener('uncapturederror', (e) => console.error('WebGPU: ' + (e as GPUUncapturedErrorEvent).error.message));
    renderer = await FightRenderer.create(gpu, canvas, MAX_UNITS);
    renderer.resize(P.resScale);
    new ResizeObserver(() => renderer!.resize(P.resScale)).observe(stage);
  } catch (e) {
    if (e instanceof GpuUnavailable) { showUnsupported(e.message); return; }
    throw e;
  }
  requestAnimationFrame(frame);
  (window as any).__ready = true;
}

// 給檢查腳本用：出招、重來、換預設、讀量測數字、跑沒有輸入的對戰。
(window as any).__fight = {
  P, A, get feel() { return feel; }, get anim() { return anim; }, attack, restart, showTab,
  move(x: number, y: number) { keys.KeyD = x > 0; keys.KeyA = x < 0; keys.KeyW = y > 0; keys.KeyS = y < 0; },
  idle(seeds: number[]) { return new Promise((res) => { idleResolve = res; worker.postMessage({ type: 'idle', seeds, hz: P.simHz, seed, epoch: epoch + 1 }); }); },
  stats() {
    const s = (x: Stat) => x.summary();
    return { frames, units, frame: s(frameStat), step: s(stepStat), late: s(lateStat), encode: s(encodeStat), input: s(inputStat), ahead: s(aheadStat), gpu: Object.fromEntries(PASSES.map((p, i) => [p, s(gpuStat[i])])),
      starved: clock.starved, dropped: clock.dropped, drawCalls: renderer?.drawCalls, res: [renderer?.iw, renderer?.ih, renderer?.cw, renderer?.ch], audio: { ...audioStats },
      hud: { ko: shown.ko, combo: shown.combo, blue: shown.blue, red: shown.red, sec: shown.sec, over: shown.over } };
  },
};
void boot();
