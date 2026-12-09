// 畫面草稿，不是引擎程式。見 first-scene/README.md。
// 場景的規則：2D、固定步長、同一個種子每次都跑出同一場。規則取自 prototype/drafts/first-wave.html，
// 只留下這個場景需要的部分：神眷者自動攻擊、己方軍隊跟隨、敵軍從東邊過來、擊殺掉源質。
import type { Pacing } from './pacing';

export const DT = 1 / 30;
export const FIELD = { w: 96, h: 48, altarX: 10, altarY: 24 };
/** 地區的倒計時從 17 分鐘開始，每秒少一秒（只用基本攻擊不會多扣）。 */
export const CLOCK0 = 17 * 60;

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Unit {
  id: number; x: number; y: number; ox: number; oy: number; kx: number; ky: number;
  hp: number; max: number; cd: number; face: number; flash: number; lunge: number;
  heavy: boolean; ph: number; slot: number; moved: boolean; formed: boolean;
}
export interface Shot { x: number; y: number; ox: number; oy: number; vx: number; vy: number; t: number; life: number; pierce: number; hit: number[] }
export interface Orb { x: number; y: number; ox: number; oy: number; t: number; v: number; got: boolean }
export interface Ev {
  type: 'shot' | 'hit' | 'kill' | 'melee' | 'allyDown' | 'heroHurt' | 'pickup' | 'level' | 'wave' | 'clash' | 'heroDown';
  x: number; y: number; face?: number; heavy?: boolean; byHero?: boolean; side?: 0 | 1;
}
interface Spawn { t: number; x: number; y: number; heavy: boolean; first: boolean; formed: boolean }

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

export class Sim {
  t = 0;
  hero: Unit;
  allies: Unit[] = [];
  foes: Unit[] = [];
  shots: Shot[] = [];
  orbs: Orb[] = [];
  events: Ev[] = [];
  essence = 0; xp = 0; need = 20; level = 1; kills = 0; heroKills = 0; lost = 0; wave = 0;
  over = false;
  /** 清場或神眷者陣亡之後過了幾秒。 */
  doneFor = 0;
  /** 最近一次有玩家輸入的時間。沒有輸入時由自動走位代打，所以不用玩也看得到整輪。 */
  lastInput = -99;
  private rnd: () => number;
  private spawns: Spawn[] = [];
  private nextSpawn = 0;
  private nextId = 1;
  private rateMul = 1;
  private reinforceAt: number;
  private clashed = false;
  private ax = 1; private ay = 0;

  constructor(readonly p: Pacing, seed: number) {
    this.rnd = rng(seed);
    this.hero = this.unit(FIELD.altarX + 8, FIELD.altarY, 100, false);
    for (let i = 0; i < p.allyCount; i++) {
      const a = this.unit(0, 0, p.allyHp, false); a.slot = i;
      const h = this.home(a); a.x = a.ox = h.x; a.y = a.oy = h.y;
      this.allies.push(a);
    }
    this.reinforceAt = p.reinforce;
    this.plan();
  }

  private unit(x: number, y: number, hp: number, heavy: boolean): Unit {
    return { id: this.nextId++, x, y, ox: x, oy: y, kx: 0, ky: 0, hp, max: hp, cd: this.rnd(), face: 0, flash: 0, lunge: 0, heavy, ph: this.rnd() * 6.283, slot: 0, moved: false, formed: false };
  }

  /** 開場就排好整輪的敵軍：什麼時候、從哪裡出現。 */
  private plan() {
    const p = this.p, n = p.enemyCount, R = this.rnd;
    const burstY: number[] = []; for (let b = 0; b < p.bursts; b++) burstY.push(10 + R() * (FIELD.h - 20));
    const rows = 22;
    let lastBurst = -1;
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n; let t = p.arriveFrom, x = FIELD.w + R() * 3, y = 5 + R() * (FIELD.h - 10), first = false, formed = false;
      if (p.arrival === 'trickle') t = p.arriveFrom + (p.arriveTo - p.arriveFrom) * u;
      else if (p.arrival === 'build') t = p.arriveFrom + (p.arriveTo - p.arriveFrom) * Math.sqrt(u);
      else if (p.arrival === 'bursts') {
        const b = Math.min(p.bursts - 1, Math.floor(u * p.bursts));
        t = p.arriveFrom + (p.arriveTo - p.arriveFrom) * (b / Math.max(1, p.bursts - 1)) + R() * 1.4;
        y = burstY[b] + (R() - 0.5) * 13; first = b !== lastBurst; lastBurst = b;
      } else {
        const col = Math.floor(i / rows), row = i % rows;
        x = 78 + col * 1.5; y = FIELD.altarY + (row - (rows - 1) / 2) * 1.7; first = i === 0; formed = true;
      }
      if (!formed && R() < p.flank) { y = R() < 0.5 ? -1.5 : FIELD.h + 1.5; x = 34 + R() * 52; }
      this.spawns.push({ t, x, y, heavy: R() < p.heavy, first, formed });
    }
    this.spawns.sort((a, b) => a.t - b.t);
  }

  /** 己方的兵在隊形裡該站的位置。 */
  private home(a: Unit): { x: number; y: number } {
    const h = this.hero, i = a.slot, m = this.p.allyMode;
    if (m === 'line') { const R = Math.max(8, Math.min(22, Math.ceil(this.p.allyCount / 6))), col = Math.floor(i / R), row = i % R; return { x: h.x + 4.5 - col * 1.35, y: h.y + (row - (R - 1) / 2) * 1.5 }; }
    if (m === 'guard') { const ang = i * 2.399963, r = 1.7 + (i % 3) * 0.75; return { x: h.x + Math.cos(ang) * r, y: h.y + Math.sin(ang) * r }; }
    const ang = i * 2.399963, r = (m === 'loose' ? 3 : 1.5) + Math.sqrt(i) * (m === 'loose' ? 1.6 : 0.72);
    return { x: h.x + Math.cos(ang) * r + (m === 'loose' ? 3 : 0), y: h.y + Math.sin(ang) * r };
  }

  private go(o: Unit, tx: number, ty: number, sp: number): number {
    const dx = tx - o.x, dy = ty - o.y, d = Math.hypot(dx, dy);
    if (d > 0.04) { const m = Math.min(sp * DT, d); o.x += (dx / d) * m; o.y += (dy / d) * m; o.face = Math.atan2(dy, dx); }
    return d;
  }
  private nearest(list: Unit[], o: { x: number; y: number }, max: number): Unit | null {
    let best: Unit | null = null, bd = max;
    for (const e of list) { const d = dist(e, o); if (d < bd) { bd = d; best = e; } }
    return best;
  }

  /** 沒有人操作時的走位：站在射程邊緣、被圍就往自己的兵那邊退、沒有敵人就往前走。 */
  private autopilot(): { mx: number; my: number } {
    const h = this.hero, p = this.p, e = this.nearest(this.foes, h, 1e9);
    let cx = h.x, cy = h.y; if (this.allies.length) { cx = cy = 0; for (const a of this.allies) { cx += a.x; cy += a.y; } cx /= this.allies.length; cy /= this.allies.length; }
    let tx: number, ty: number;
    const d = e ? dist(e, h) : 1e9;
    let close = 0; for (const f of this.foes) if (dist(f, h) < 3) close++;
    if (h.hp < 35 || close >= 4) { tx = cx - 5; ty = cy; if (e) { tx += (h.x - e.x) / d * 4; ty += (h.y - e.y) / d * 4; } }
    else if (!e || (d > 45 && h.x < 40)) { tx = Math.min(h.x + 6, 44); ty = FIELD.altarY + Math.sin(this.t * 0.35) * 7; }
    else {
      const want = p.heroRange * 0.72, ux = (h.x - e!.x) / d, uy = (h.y - e!.y) / d, w = Math.sin(this.t * 0.9) * 3;
      tx = e!.x + ux * want - uy * w; ty = e!.y + uy * want + ux * w;
    }
    let dx = tx - h.x, dy = ty - h.y; const m = Math.hypot(dx, dy);
    if (m < 0.5) { dx = dy = 0; } else { dx /= m; dy /= m; }
    this.ax += (dx - this.ax) * 0.2; this.ay += (dy - this.ay) * 0.2;
    return Math.hypot(this.ax, this.ay) < 0.25 ? { mx: 0, my: 0 } : { mx: this.ax, my: this.ay };
  }

  private damage(o: Unit, dmg: number, kx: number, ky: number) { o.hp -= dmg; o.flash = 0.12; o.kx += kx; o.ky += ky; }

  /** 走一步。input 是玩家的移動方向（螢幕座標：y 往下），沒有輸入就傳 null。 */
  step(input: { mx: number; my: number } | null) {
    const p = this.p, h = this.hero, ev = this.events;
    this.t += DT;
    h.ox = h.x; h.oy = h.y;
    for (const l of [this.allies, this.foes]) for (const o of l) { o.ox = o.x; o.oy = o.y; }
    for (const s of this.shots) { s.ox = s.x; s.oy = s.y; }
    for (const o of this.orbs) { o.ox = o.x; o.oy = o.y; }
    if (this.over) { this.doneFor += DT; return; }

    // 敵軍到場
    while (this.nextSpawn < this.spawns.length && this.spawns[this.nextSpawn].t <= this.t) {
      const s = this.spawns[this.nextSpawn++], f = this.unit(s.x, s.y, p.enemyHp * (s.heavy ? 6 : 1), s.heavy);
      f.face = Math.PI; f.formed = s.formed; this.foes.push(f);
      if (s.first) { this.wave++; ev.push({ type: 'wave', x: s.x, y: s.y }); }
    }
    // 祭壇補兵
    if (p.reinforce > 0 && this.t >= this.reinforceAt) {
      this.reinforceAt = this.t + p.reinforce;
      for (let k = 0; k < 2 && this.allies.length < p.allyCount; k++) {
        const used = new Set(this.allies.map((a) => a.slot)); let slot = 0; while (used.has(slot)) slot++;
        const a = this.unit(FIELD.altarX + 2.5, FIELD.altarY + (k ? 1 : -1), p.allyHp, false); a.slot = slot; this.allies.push(a);
      }
    }

    // 神眷者：玩家只管走位
    if (input && (input.mx || input.my)) this.lastInput = this.t;
    const mv = this.t - this.lastInput < 2.5 ? (input ?? { mx: 0, my: 0 }) : this.autopilot();
    if (mv.mx || mv.my) { const m = Math.max(1, Math.hypot(mv.mx, mv.my)); h.x += (mv.mx / m) * p.heroSpeed * DT; h.y += (mv.my / m) * p.heroSpeed * DT; h.face = Math.atan2(mv.my, mv.mx); }
    h.x = Math.max(2, Math.min(FIELD.w - 6, h.x)); h.y = Math.max(2, Math.min(FIELD.h - 2, h.y));
    h.cd -= DT; h.flash -= DT; h.lunge = Math.max(0, h.lunge - DT); h.hp = Math.min(100, h.hp + 2 * DT);
    const tgt = this.nearest(this.foes, h, p.heroRange);
    if (tgt && h.cd <= 0) {
      h.cd = p.heroRate * this.rateMul; const a = Math.atan2(tgt.y - h.y, tgt.x - h.x); h.face = a; h.lunge = 0.12;
      this.shots.push({ x: h.x, y: h.y, ox: h.x, oy: h.y, vx: Math.cos(a) * 24, vy: Math.sin(a) * 24, t: 0, life: (p.heroRange / 24) * 1.25, pierce: p.pierce, hit: [] });
      ev.push({ type: 'shot', x: h.x, y: h.y, face: a });
    }
    for (const s of this.shots) {
      s.x += s.vx * DT; s.y += s.vy * DT; s.t += DT;
      for (const f of this.foes) {
        if (s.pierce <= 0) break;
        if (f.hp <= 0 || s.hit.includes(f.id) || dist(f, s) > (f.heavy ? 1.25 : 0.7)) continue;
        const sp = Math.hypot(s.vx, s.vy), k = p.knockback * (f.heavy ? 0.35 : 1);
        this.damage(f, p.heroDmg, (s.vx / sp) * k, (s.vy / sp) * k); s.hit.push(f.id); s.pierce--;
        (f as Unit & { byHero?: boolean }).byHero = true;
        ev.push({ type: 'hit', x: f.x, y: f.y, heavy: f.heavy, byHero: true, face: Math.atan2(s.vy, s.vx) });
      }
      if (s.pierce <= 0) s.t = 99;
    }
    this.shots = this.shots.filter((s) => s.t < s.life);

    // 己方軍隊
    const allySpeed = Math.max(4.4, p.heroSpeed * 0.95);
    const reach = p.allyMode === 'loose' ? 12 : p.allyMode === 'guard' ? 3.5 : p.allyMode === 'line' ? 6.5 : 6;
    let melees = 0;
    for (const a of this.allies) {
      a.cd -= DT; a.flash -= DT; a.lunge = Math.max(0, a.lunge - DT);
      const e = this.nearest(this.foes, a, reach);
      if (e && (p.allyMode !== 'follow' || dist(e, h) < 11)) {
        if (this.go(a, e.x, e.y, allySpeed) < (e.heavy ? 1.4 : 0.85) && a.cd <= 0) {
          a.cd = 0.85; a.lunge = 0.18; this.damage(e, p.allyDmg, Math.cos(a.face) * 0.6, Math.sin(a.face) * 0.6); melees++;
          ev.push({ type: 'melee', x: a.x, y: a.y, face: a.face, side: 0 }); ev.push({ type: 'hit', x: e.x, y: e.y, heavy: e.heavy });
        }
      } else { const hm = this.home(a); this.go(a, hm.x, hm.y, allySpeed); }
    }
    // 敵軍：朝神眷者的軍隊行軍，途中遇到人就打
    for (const f of this.foes) {
      f.cd -= DT; f.flash -= DT; f.lunge = Math.max(0, f.lunge - DT);
      const sp = p.enemySpeed * (f.heavy ? 0.75 : 1), sight = f.heavy ? 6 : 5;
      let t: Unit | null = this.nearest(this.allies, f, sight); const dh = dist(f, h);
      if (dh < sight && (!t || dh < dist(f, t))) t = h;
      if (t) {
        f.formed = false;
        if (this.go(f, t.x, t.y, sp * 1.5) < (f.heavy ? 1.4 : 0.85) && f.cd <= 0) {
          f.cd = f.heavy ? 1.3 : 0.9; f.lunge = 0.18; this.damage(t, p.enemyDmg * (f.heavy ? 1.6 : 1), Math.cos(f.face) * (f.heavy ? 3 : 0.5), Math.sin(f.face) * (f.heavy ? 3 : 0.5)); melees++;
          ev.push({ type: 'melee', x: f.x, y: f.y, face: f.face, side: 1, heavy: f.heavy });
          if (t === h) ev.push({ type: 'heroHurt', x: h.x, y: h.y }); else ev.push({ type: 'hit', x: t.x, y: t.y });
        }
      } else if (f.formed) { f.x -= sp * DT; f.face = Math.PI; }
      else this.go(f, h.x, h.y, sp);
    }
    if (!this.clashed && melees >= 6) { this.clashed = true; ev.push({ type: 'clash', x: h.x + 6, y: h.y }); }

    // 擊退與互相推開
    const all = [h, ...this.allies, ...this.foes];
    for (const o of all) { if (o.kx || o.ky) { o.x += o.kx * DT; o.y += o.ky * DT; o.kx *= 0.86; o.ky *= 0.86; if (Math.abs(o.kx) + Math.abs(o.ky) < 0.05) o.kx = o.ky = 0; } }
    for (let i = 0; i < all.length; i++) {
      const a = all[i], ra = a.heavy ? 1.0 : 0.36;
      for (let j = i + 1; j < all.length; j++) {
        const b = all[j], r = ra + (b.heavy ? 1.0 : 0.36), dx = b.x - a.x; if (dx > r || dx < -r) continue;
        const dy = b.y - a.y; if (dy > r || dy < -r) continue;
        const d = Math.hypot(dx, dy) || 0.001; if (d >= r) continue;
        const q = (r - d) / 2, wa = a.heavy ? 0.3 : 1, wb = b.heavy ? 0.3 : 1;
        a.x -= (dx / d) * q * wa; a.y -= (dy / d) * q * wa; b.x += (dx / d) * q * wb; b.y += (dy / d) * q * wb;
      }
    }
    for (const o of all) o.moved = Math.hypot(o.x - o.ox, o.y - o.oy) > 0.012;

    // 陣亡與源質
    this.foes = this.foes.filter((f) => {
      if (f.hp > 0) return true;
      const byHero = !!(f as Unit & { byHero?: boolean }).byHero; this.kills++; if (byHero) this.heroKills++;
      ev.push({ type: 'kill', x: f.x, y: f.y, heavy: f.heavy, byHero });
      if (this.rnd() < p.dropRate) this.orbs.push({ x: f.x, y: f.y, ox: f.x, oy: f.y, t: 0, v: p.dropValue * (f.heavy && p.heavy < 1 ? 5 : 1), got: false });
      return false;
    });
    this.allies = this.allies.filter((a) => { if (a.hp > 0) return true; this.lost++; ev.push({ type: 'allyDown', x: a.x, y: a.y }); return false; });
    for (const o of this.orbs) {
      o.t += DT; if (o.t < 0.35) continue;
      const dx = h.x - o.x, dy = h.y - o.y, d = Math.hypot(dx, dy), sp = (7 + o.t * 14) * DT;
      if (d < 0.6 || d < sp) { o.got = true; this.essence += o.v; this.xp += o.v; ev.push({ type: 'pickup', x: h.x, y: h.y }); }
      else { o.x += (dx / d) * sp; o.y += (dy / d) * sp; }
    }
    this.orbs = this.orbs.filter((o) => !o.got);
    while (this.xp >= this.need) { this.xp -= this.need; this.level++; this.need = Math.round(this.need * 1.45); this.rateMul *= 0.93; ev.push({ type: 'level', x: h.x, y: h.y }); }

    if (h.hp <= 0) { this.over = true; ev.push({ type: 'heroDown', x: h.x, y: h.y }); }
    if (this.nextSpawn >= this.spawns.length && !this.foes.length && !this.orbs.length) this.doneFor += DT;
  }

  get clock() { return Math.max(0, CLOCK0 - this.t); }
  /** 這一輪是否該重來：時間到、清場後 3 秒、或神眷者陣亡後 2.5 秒。 */
  get finished() { return this.t >= this.p.loop || this.doneFor > (this.over ? 2.5 : 3); }
}
