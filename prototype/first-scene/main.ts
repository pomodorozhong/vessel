// 畫面草稿，不是引擎程式。
// 第一個場景（happy path 路徑一第 4 步「跟著軍隊打第一波敵軍」）的十個版本：十種畫面風格配十種戰鬥節奏。
// 用途是挑方向，不是最終美術；用現成的 three.js 畫，不跑在專案的引擎上，效能數字沒有參考價值。
// 網址：?prototype=1 到 10。&style=n&pacing=m 可以把一個版本的畫面配上另一個版本的節奏。
import { PACINGS, type Pacing } from './pacing';
import { DT, Sim } from './sim';
import { STYLES, type Style } from './styles';
import { View } from './render';

/** 每個版本都用同一個種子，所以看到的是同一場戰鬥的同一個地方。 */
const SEED = 20261207;
const $ = (id: string) => document.getElementById(id)!;
const clampId = (v: string | null, d: number) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 10 ? n : d; };

const q = new URLSearchParams(location.search);
let version = clampId(q.get('prototype'), 1);
let styleId = clampId(q.get('style'), version);
let pacingId = clampId(q.get('pacing'), version);
/** 截圖用：&at=秒數 快轉到那個時間點，&pause=1 到了就停住，&ui=0 隱藏介面。 */
const shotAt = Number(q.get('at')) || 0, shotPause = q.get('pause') === '1';
if (q.get('ui') === '0') document.body.classList.add('bare');

let view: View;
try { view = new View($('gl') as HTMLCanvasElement, $('overlay') as HTMLCanvasElement); }
catch (e) { $('fail').style.display = 'block'; throw e; }

let style: Style, pacing: Pacing, sim: Sim;
let acc = 0, last = 0, stop = 0, stopEnd = -1, slow = 0, shake = 0, wallNow = 0, restarting = false, frozen = false, toastT = 0;
const keys = new Set<string>();

function toast(s: string) { const el = $('toast'); el.textContent = s; el.style.opacity = s ? '1' : '0'; toastT = s ? 2.4 : 0; }

function restart(fastForward = 0) {
  sim = new Sim(pacing, SEED); acc = 0; stop = slow = shake = 0; frozen = false; restarting = false;
  while (sim.t < fastForward) { sim.step(null); sim.events.length = 0; }
  view.snap(sim); toast(''); $('fade').style.opacity = '0';
}

function apply(pushUrl: boolean) {
  const ns = STYLES[styleId - 1], np = PACINGS[pacingId - 1];
  if (ns !== style) { style = ns; view.setStyle(style); }
  pacing = np;
  const h = style.hud, b = document.body.style;
  b.setProperty('--bg', h.bg); b.setProperty('--fg', h.fg); b.setProperty('--accent', h.accent); b.setProperty('--hp', h.hp); b.setProperty('--font', h.font);
  b.setProperty('--radius', h.radius); b.setProperty('--border', h.border); b.setProperty('--tablet', h.tablet); b.setProperty('--tablet-fg', h.tabletFg);
  const mixed = styleId !== pacingId;
  $('label').innerHTML = `<h1>${mixed ? `混搭：${style.name} × ${pacing.name}` : `版本 ${version}：${style.name} × ${pacing.name}`}</h1>`
    + `<p><b>風格 ${style.id}　${style.name}</b>（出發點：${style.from}）　${style.look}</p>`
    + `<p><b>節奏 ${pacing.id}　${pacing.name}</b>　${pacing.feel}</p>`
    + `<p><b>要判斷的事</b>　${style.judge}</p>`
    + `<p class="note">畫面草稿：用來挑方向，不是最終美術，也不是引擎。每個版本是同一場戰鬥，一輪約 ${pacing.loop} 秒，自動重來。</p>`;
  document.querySelectorAll<HTMLButtonElement>('#nums button').forEach((el, i) => el.classList.toggle('on', !mixed && i + 1 === version));
  ($('selStyle') as HTMLSelectElement).value = String(styleId); ($('selPacing') as HTMLSelectElement).value = String(pacingId);
  document.title = `Vessel 第一個場景：${style.name} × ${pacing.name}`;
  if (pushUrl) {
    const u = new URLSearchParams(); u.set('prototype', String(version)); if (mixed) { u.set('style', String(styleId)); u.set('pacing', String(pacingId)); }
    history.replaceState(null, '', location.pathname + '?' + u.toString());
  }
  restart(shotAt > 2 && !pushUrl ? shotAt - 2 : 0);
}
function pick(n: number) { version = styleId = pacingId = n; apply(true); }

// 切換器
for (let i = 1; i <= 10; i++) { const b = document.createElement('button'); b.textContent = String(i % 10); b.title = `版本 ${i}：${STYLES[i - 1].name} × ${PACINGS[i - 1].name}`; b.onclick = () => { pick(i); b.blur(); }; $('nums').appendChild(b); }
const fill = (sel: HTMLSelectElement, list: { id: number; name: string }[]) => { for (const it of list) { const o = document.createElement('option'); o.value = String(it.id); o.textContent = `${it.id}　${it.name}`; sel.appendChild(o); } };
fill($('selStyle') as HTMLSelectElement, STYLES); fill($('selPacing') as HTMLSelectElement, PACINGS);
$('selStyle').onchange = (e) => { styleId = Number((e.target as HTMLSelectElement).value); version = styleId; (e.target as HTMLElement).blur(); apply(true); };
$('selPacing').onchange = (e) => { pacingId = Number((e.target as HTMLSelectElement).value); (e.target as HTMLElement).blur(); apply(true); };

addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) { keys.add(k); e.preventDefault(); }
  if (e.repeat) return;
  if (k >= '0' && k <= '9') pick(k === '0' ? 10 : Number(k));
  else if (k === 'r') restart();
});
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
addEventListener('blur', () => keys.clear());
addEventListener('resize', () => view.resize());

function input() {
  let mx = 0, my = 0;
  if (keys.has('w') || keys.has('arrowup')) my -= 1; if (keys.has('s') || keys.has('arrowdown')) my += 1;
  if (keys.has('a') || keys.has('arrowleft')) mx -= 1; if (keys.has('d') || keys.has('arrowright')) mx += 1;
  return mx || my ? { mx, my } : null;
}

/** 模擬發生的事對節奏的影響：停格、震動、慢動作。畫面效果交給 View。 */
function react() {
  const p = pacing;
  for (const e of sim.events) {
    view.onEvent(e);
    const heroHit = (e.type === 'hit' || e.type === 'kill') && e.byHero;
    if (heroHit && p.hitStop && wallNow - stopEnd > 0.07) stop = Math.max(stop, (p.hitStop / 1000) * (e.type === 'kill' ? 1.5 : 1) * (e.heavy ? 1.3 : 1));
    if (e.type === 'hit' && e.byHero) shake = Math.max(shake, p.shake * 0.5);
    if (e.type === 'kill') shake = Math.max(shake, p.shake * (e.heavy ? 2.2 : e.byHero ? 1 : 0.4));
    if (e.type === 'heroHurt') shake = Math.max(shake, p.shake * 1.2 + 0.05);
    const s = p.slowMo;
    if ((s.on === 'heavyKill' && e.type === 'kill' && e.heavy) || (s.on === 'everyKills' && e.type === 'kill' && e.byHero && sim.heroKills % (s.n ?? 50) === 0) || (s.on === 'clash' && e.type === 'clash') || (s.on === 'level' && e.type === 'level')) slow = s.dur;
    if (e.type === 'wave' && p.arrival === 'bursts') toast(`敵軍第 ${sim.wave} 批出現`);
    else if (e.type === 'wave') toast('敵軍出現了');
    else if (e.type === 'clash') toast('兩軍接戰');
    else if (e.type === 'level') toast(`升到等級 ${sim.level}：攻擊變快了`);
    else if (e.type === 'heroDown') toast('神眷者陣亡，這一輪重來');
  }
  sim.events.length = 0;
}

const mmss = (s: number) => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(Math.floor(s % 60)).padStart(2, '0');
function hud() {
  const h = sim.hero;
  $('clock').textContent = mmss(sim.clock);
  $('hpText').textContent = String(Math.max(0, Math.round(h.hp))); $('hpFill').style.width = Math.max(0, h.hp) + '%';
  $('lvText').textContent = `源質 ${sim.essence} · 等級 ${sim.level}`; $('xpText').textContent = `${sim.xp} / ${sim.need}`; $('xpFill').style.width = (100 * sim.xp) / sim.need + '%';
  $('nAlly').textContent = String(sim.allies.length); $('nFoe').textContent = String(sim.foes.length); $('nKill').textContent = String(sim.kills);
  $('auto').textContent = sim.t - sim.lastInput < 2.5 ? '你在操作：只管走位，攻擊是自動的' : '自動走位中（按 WASD 或方向鍵接手）';
}

function frame(ts: number) {
  const dt = Math.min(0.1, (ts - last) / 1000 || 0); last = ts; wallNow += dt;
  let scale = 1;
  if (frozen) scale = 0;
  else if (stop > 0) { stop -= dt; scale = 0; if (stop <= 0) stopEnd = wallNow; }
  else if (slow > 0) { slow -= dt; scale = pacing.slowMo.scale; }
  acc += dt * scale;
  let n = 0;
  while (acc >= DT && n < 5 && stop <= 0 && !frozen) {
    sim.step(input()); acc -= DT; n++; react();
    if (shotPause && shotAt && sim.t >= shotAt) { frozen = true; (window as unknown as { __ready: boolean }).__ready = true; }
  }
  if (n >= 5) acc = 0;
  shake = Math.max(0, shake - dt * (shake * 6 + 0.3));
  view.render(sim, scale ? Math.min(1, acc / DT) : 1, dt * (frozen ? 0 : scale || 0.0001), { dist: pacing.camDist, follow: pacing.camFollow, shake: frozen ? 0 : shake });
  hud();
  if (toastT > 0 && (toastT -= dt) <= 0) toast('');
  if (sim.finished && !restarting && !frozen) { restarting = true; $('fade').style.opacity = '1'; setTimeout(() => restart(), 380); }
  requestAnimationFrame(frame);
}

apply(false);
requestAnimationFrame(frame);
