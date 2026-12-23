//! Vessel prototype: the combat feel scene's simulation.
//!
//! Two armies of soldiers fight on their own; the player controls one fighter far stronger than a soldier, with three
//! moves (an arc sweep, a straight dash and a leap slam). Soldiers the player hits are launched, tumble, bounce, knock
//! others over and get up again. Everything is simulated in the XY plane with a height z for launched bodies.
//!
//! One step: the player, soldier AI (target choice a few times a second, staggered), movement and separation through a
//! uniform grid, launched bodies, bodies knocking others over, the win check, then the snapshot. The snapshot holds
//! every unit's state at both ends of the step, so the renderer interpolates inside one snapshot (see
//! `src/fight/protocol.ts` for the layout). Unit slots never move: the animation state on the GPU is kept per slot.
//!
//! Time is not the sim's business: hit stop and slow motion are reported in the snapshot header and applied by the
//! worker (it delays or stretches the following steps) and by the render clock (it holds or stretches playback).
//!
//! Tuning values come from the page as one f32 table (`params_ptr`), in the order of `K` below, which must match
//! `SIM_KEYS` in `src/fight/params.ts`.

use core::f32::consts::{PI, TAU};

macro_rules! keys { ($($n:ident),* $(,)?) => {
    #[allow(non_camel_case_types, dead_code)]
    #[derive(Clone, Copy)]
    #[repr(usize)]
    pub enum K { $($n),*, COUNT }
} }
keys!(
    a1_dmg, a1_range, a1_arc, a1_force, a1_up, a1_wind, a1_active, a1_rec, a1_lunge, a1_stop,
    a2_dmg, a2_dist, a2_width, a2_speed, a2_force, a2_up, a2_wind, a2_rec, a2_stop,
    a3_dmg, a3_radius, a3_leap, a3_jumpH, a3_air, a3_force, a3_up, a3_wind, a3_rec, a3_stop,
    hsScale, hsPerTarget, hsKill, hsMax, slowHits, slowScale, slowDur,
    eHP, eMass, eStagger, eGetUp, kbGrowth, killBoost, corpseTime,
    gravity, airDrag, friction, bounce, spin, chain, chainDmg, comboTimeout,
    pSpeed, aimAssist, mouseAim, pHP, soldierDmgToPlayer, playerThreat,
    perSide, soldierDmgPct, soldierBlock, soldierAtkInterval, soldierSpeed, soldierRange, maxAttackers, endless,
);
pub const NP: usize = K::COUNT as usize;

pub const ARENA: f32 = 46.0;
const GRID_N: usize = 52; // 2 m cells over -52..52
const CELL: f32 = 2.0;
const WIND: f32 = 0.32; // a soldier's wind-up before its hit lands

// Unit states.
pub const ST_OK: u8 = 0;
pub const ST_STAG: u8 = 1;
pub const ST_AIR: u8 = 2;
pub const ST_DOWN: u8 = 3;
pub const ST_DEAD: u8 = 4;

// Flags in a unit's packed word in the snapshot (bits 0-3 are the state). HIT, STRIKE, LANDED and GOTUP last one step.
pub const F_TEAM: u32 = 1 << 4;
pub const F_MOVING: u32 = 1 << 5;
pub const F_HIT: u32 = 1 << 6; // took a hit this step (flash, flinch)
pub const F_STRIKE: u32 = 1 << 7; // a soldier's wind-up ended in a strike this step
pub const F_PLAYER: u32 = 1 << 8;
pub const F_GONE: u32 = 1 << 9;
pub const F_LANDED: u32 = 1 << 10; // touched the ground this step
pub const F_GOTUP: u32 = 1 << 11; // stood up this step
pub const F_BYPLAYER: u32 = 1 << 12; // the hit came from the player (hit stop wiggle)

// Events.
pub const EV_HIT: u32 = 0; // one per unit the player hit: x, y, a = damage, b = height, c = 1 if it killed
pub const EV_IMPACT: u32 = 1; // one per step with hits: sub = move, n = hits this step; x, y = mean push direction, a = hits so far in this attack, b = kills this step, c = 1 on the attack's first contact
pub const EV_SWING: u32 = 2; // a move's active part starts: sub = move; x, y = player, a = facing, b = side
pub const EV_DASH_END: u32 = 3; // x, y = start, a, b = end
pub const EV_SLAM: u32 = 4; // x, y = landing point
pub const EV_LAND: u32 = 5; // a body hit the ground: x, y, a = impact speed
pub const EV_CLASH: u32 = 6; // soldier against soldier: x, y, a = 1 if blocked
pub const EV_CHAIN: u32 = 7; // a flying body knocked someone over: x, y, a = damage, c = 1 if it killed
pub const EV_PLAYER_HURT: u32 = 8;

pub const HEADER_F32: usize = 32;
pub const UNIT_F32: usize = 16;
pub const EVENT_F32: usize = 6;
pub const MAX_EVENTS: usize = 1024;

#[inline] fn wrap(mut a: f32) -> f32 { while a > PI { a -= TAU; } while a < -PI { a += TAU; } a }
#[inline] fn hyp(x: f32, y: f32) -> f32 { (x * x + y * y).sqrt() }

#[derive(Clone, Copy, Default)]
struct Act { kind: u32, ph: u32, t: f32, prog: f32, prog0: f32, side: f32, id: u32, n: u32, first: bool, slow: bool, sx: f32, sy: f32, trav: f32 }

pub struct Sim {
    pub p: [f32; NP],
    pub n: usize, // units in use: the player in slot 0, then both armies
    cap: usize,
    rng: u32,
    pub tick: u32,
    pub t: f32,
    pub over: bool,
    pub winner: i32,
    pub ko: u32,
    pub combo: u32,
    combo_t: f32,
    swing_side: f32,
    launch_id: u32,
    // Units, struct of arrays.
    x: Vec<f32>, y: Vec<f32>, z: Vec<f32>, vx: Vec<f32>, vy: Vec<f32>, vz: Vec<f32>,
    hp: Vec<f32>, max_hp: Vec<f32>, st: Vec<u8>, st_t: Vec<f32>, face: Vec<f32>, team: Vec<u8>,
    tgt: Vec<i32>, ret_t: Vec<f32>, atk_cd: Vec<f32>, wind: Vec<f32>, rot: Vec<f32>, rot_v: Vec<f32>, ax: Vec<f32>, ay: Vec<f32>,
    chain_tag: Vec<u32>, launch_tag: Vec<u32>, gone: Vec<bool>, dead_t: Vec<f32>, resp_t: Vec<f32>, n_tgt: Vec<u16>,
    moving: Vec<bool>, by_player: Vec<bool>, flags: Vec<u32>, hit_gen: Vec<u32>,
    px: Vec<f32>, py: Vec<f32>, pz: Vec<f32>, pface: Vec<f32>, prot: Vec<f32>,
    // The player (slot 0).
    act: Option<Act>, act_id: u32, buf: u32, buf_t: f32, threat_t: f32, invuln: bool,
    in_x: f32, in_y: f32, aim_x: f32, aim_y: f32, has_aim: bool,
    // Work.
    cell_start: Vec<u32>, cell_items: Vec<u32>, cell_of: Vec<u32>,
    hits: Vec<(usize, bool, f32, f32, f32)>,
    freeze_ms: f32, slow_now: bool,
    snap: Vec<f32>, ev_n: usize,
}

impl Sim {
    pub fn new(cap_per_side: usize) -> Sim {
        let cap = cap_per_side * 2 + 1;
        let f = |v: f32| vec![v; cap];
        Sim {
            p: [0.0; NP], n: 0, cap, rng: 1, tick: 0, t: 0.0, over: false, winner: -1, ko: 0, combo: 0, combo_t: 0.0, swing_side: 1.0, launch_id: 1,
            x: f(0.0), y: f(0.0), z: f(0.0), vx: f(0.0), vy: f(0.0), vz: f(0.0), hp: f(1.0), max_hp: f(1.0), st: vec![ST_OK; cap], st_t: f(0.0),
            face: f(0.0), team: vec![0; cap], tgt: vec![-1; cap], ret_t: f(0.0), atk_cd: f(0.0), wind: f(-1.0), rot: f(0.0), rot_v: f(0.0), ax: f(1.0), ay: f(0.0),
            chain_tag: vec![0; cap], launch_tag: vec![0; cap], gone: vec![false; cap], dead_t: f(0.0), resp_t: f(0.0), n_tgt: vec![0; cap],
            moving: vec![false; cap], by_player: vec![false; cap], flags: vec![0; cap], hit_gen: vec![0; cap],
            px: f(0.0), py: f(0.0), pz: f(0.0), pface: f(0.0), prot: f(0.0),
            act: None, act_id: 0, buf: 0, buf_t: 0.0, threat_t: 0.0, invuln: false, in_x: 0.0, in_y: 0.0, aim_x: 0.0, aim_y: 0.0, has_aim: false,
            cell_start: vec![0; GRID_N * GRID_N + 1], cell_items: vec![0; cap], cell_of: vec![0; cap],
            hits: Vec::with_capacity(cap), freeze_ms: 0.0, slow_now: false,
            snap: vec![0.0; HEADER_F32 + UNIT_F32 * cap + EVENT_F32 * MAX_EVENTS], ev_n: 0,
        }
    }
    #[inline] fn g(&self, k: K) -> f32 { self.p[k as usize] }
    #[inline] fn rnd(&mut self) -> f32 {
        self.rng = self.rng.wrapping_add(0x6D2B79F5);
        let mut t = self.rng;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f32) / 4294967296.0
    }

    pub fn restart(&mut self, seed: u32) {
        self.rng = seed.max(1);
        self.tick = 0; self.t = 0.0; self.over = false; self.winner = -1; self.ko = 0; self.combo = 0; self.combo_t = 0.0;
        self.act = None; self.buf = 0; self.threat_t = 0.0; self.invuln = false; self.freeze_ms = 0.0; self.slow_now = false; self.ev_n = 0;
        let per = (self.g(K::perSide).round() as usize).clamp(1, (self.cap - 1) / 2);
        let rows = ((per as f32 / 1.2).sqrt().round() as usize).max(1);
        self.n = 1 + per * 2;
        for i in 0..self.n { self.reset_unit(i); }
        for team in 0..2usize { for k in 0..per {
            let i = 1 + team * per + k;
            let (c, r) = ((k / rows) as f32, (k % rows) as f32);
            let sgn = if team == 0 { -1.0 } else { 1.0 };
            self.team[i] = team as u8;
            self.x[i] = sgn * (9.0 + c * 2.2) + (self.rnd() - 0.5) * 0.6;
            self.y[i] = (r - (rows as f32 - 1.0) / 2.0) * 2.2 + (self.rnd() - 0.5) * 0.6;
            self.face[i] = if team == 0 { PI / 2.0 } else { -PI / 2.0 };
            self.max_hp[i] = if team == 1 { self.g(K::eHP) } else { 100.0 };
            self.hp[i] = self.max_hp[i];
            self.atk_cd[i] = self.rnd() * self.g(K::soldierAtkInterval);
        } }
        self.team[0] = 0; self.x[0] = -5.0; self.y[0] = -(rows as f32 * 1.1 + 5.0); self.face[0] = PI / 2.0;
        self.max_hp[0] = self.g(K::pHP); self.hp[0] = self.max_hp[0];
        for i in 0..self.n { self.px[i] = self.x[i]; self.py[i] = self.y[i]; self.pz[i] = 0.0; self.pface[i] = self.face[i]; self.prot[i] = 0.0; }
        self.write_snapshot(0.0);
    }
    fn reset_unit(&mut self, i: usize) {
        self.z[i] = 0.0; self.vx[i] = 0.0; self.vy[i] = 0.0; self.vz[i] = 0.0; self.st[i] = ST_OK; self.st_t[i] = 0.0; self.tgt[i] = -1;
        self.ret_t[i] = 0.0; self.wind[i] = -1.0; self.rot[i] = 0.0; self.rot_v[i] = 0.0; self.chain_tag[i] = 0; self.launch_tag[i] = 0;
        self.gone[i] = false; self.dead_t[i] = 0.0; self.resp_t[i] = 0.0; self.moving[i] = false; self.by_player[i] = false; self.flags[i] = 0; self.hit_gen[i] = 0;
    }
    /// Keeps hit points in proportion when the page changes the health sliders mid-fight.
    pub fn rescale_hp(&mut self) {
        let (e, p) = (self.g(K::eHP), self.g(K::pHP));
        for i in 1..self.n { if self.team[i] == 1 { let f = self.hp[i] / self.max_hp[i]; self.max_hp[i] = e; self.hp[i] = f * e; } }
        let f = self.hp[0] / self.max_hp[0]; self.max_hp[0] = p; self.hp[0] = f * p;
    }
    #[inline] fn alive(&self, i: usize) -> bool { !self.gone[i] && self.hp[i] > 0.0 && self.st[i] != ST_DEAD }
    #[inline] fn fightable(&self, i: usize) -> bool { self.alive(i) && (self.st[i] == ST_OK || self.st[i] == ST_STAG) }

    fn event(&mut self, kind: u32, sub: u32, n: u32, v: [f32; 5]) {
        if self.ev_n >= MAX_EVENTS { return; }
        let o = HEADER_F32 + UNIT_F32 * self.n + EVENT_F32 * self.ev_n;
        self.snap[o] = f32::from_bits(kind | (sub << 8) | (n.min(65535) << 16));
        self.snap[o + 1..o + 6].copy_from_slice(&v);
        self.ev_n += 1;
    }

    pub fn set_input(&mut self, mx: f32, my: f32, aim_x: f32, aim_y: f32, has_aim: bool, attack: u32) {
        self.in_x = mx; self.in_y = my; self.aim_x = aim_x; self.aim_y = aim_y; self.has_aim = has_aim;
        if attack >= 1 && attack <= 3 && self.st[0] == ST_OK { self.buf = attack; self.buf_t = 0.3; }
    }

    // ---------------------------------------------------------------- soldiers
    fn pick_target(&mut self, u: usize) -> i32 {
        let (mut best, mut bs) = (-1i32, 1e9f32);
        let cur = self.tgt[u];
        let (max_att, threat) = (self.g(K::maxAttackers), self.g(K::playerThreat));
        for c in 0..self.n {
            if self.team[c] == self.team[u] || !self.fightable(c) { continue; }
            let others = self.n_tgt[c] as f32 - if cur == c as i32 { 1.0 } else { 0.0 };
            if c == 0 && (self.threat_t <= 0.0 || others >= threat || self.invuln) { continue; }
            let mut s = hyp(self.x[c] - self.x[u], self.y[c] - self.y[u]) + self.rnd() * 2.0;
            if c == 0 { s -= 5.0; } else { s += if others >= max_att { 14.0 } else { others * 2.0 }; }
            if cur == c as i32 { s -= 1.5; }
            if s < bs { bs = s; best = c as i32; }
        }
        if best >= 0 { self.n_tgt[best as usize] += 1; }
        best
    }
    fn soldier_hit(&mut self, t: usize, nx: f32, ny: f32) {
        let mut blocked = 0.0;
        if t == 0 {
            if self.invuln || self.st[0] != ST_OK { return; }
            self.hp[0] -= self.g(K::soldierDmgToPlayer) / 100.0 * self.max_hp[0];
            self.flags[0] |= F_HIT;
            self.event(EV_PLAYER_HURT, 0, 0, [self.x[0], self.y[0], 0.0, 0.0, 0.0]);
            if self.hp[0] <= 0.0 { self.hp[0] = 0.0; self.st[0] = ST_DOWN; self.st_t[0] = 2.5; self.act = None; self.z[0] = 0.0; self.invuln = false; self.combo = 0; }
        } else if self.rnd() * 100.0 < self.g(K::soldierBlock) {
            self.vx[t] = nx * 0.8; self.vy[t] = ny * 0.8; self.st[t] = ST_STAG; self.st_t[t] = 0.08; blocked = 1.0;
        } else {
            self.hp[t] -= self.g(K::soldierDmgPct) / 100.0 * self.max_hp[t];
            self.flags[t] |= F_HIT; self.wind[t] = -1.0;
            if self.hp[t] <= 0.0 {
                self.hp[t] = 0.0; self.st[t] = ST_DOWN; self.st_t[t] = 0.0; self.vx[t] = nx * 2.5; self.vy[t] = ny * 2.5;
                self.ax[t] = ny; self.ay[t] = -nx; self.rot[t] = PI / 2.0;
            } else { self.st[t] = ST_STAG; self.st_t[t] = 0.2; self.vx[t] = nx * 1.2; self.vy[t] = ny * 1.2; }
        }
        self.event(EV_CLASH, 0, 0, [self.x[t], self.y[t], blocked, 0.0, 0.0]);
    }
    fn soldier_step(&mut self, u: usize, dt: f32) {
        self.atk_cd[u] -= dt; self.ret_t[u] -= dt;
        let mut t = self.tgt[u];
        let lost = t < 0 || !self.fightable(t as usize);
        if lost || self.ret_t[u] <= 0.0 || (t == 0 && (self.threat_t <= 0.0 || self.invuln)) {
            if self.wind[u] < 0.0 || lost { t = self.pick_target(u); self.tgt[u] = t; self.ret_t[u] = 0.6 + self.rnd() * 0.6; }
        }
        let (mut mx, mut my) = (0.0f32, 0.0f32);
        if t >= 0 {
            let t = t as usize;
            let (dx, dy) = (self.x[t] - self.x[u], self.y[t] - self.y[u]);
            let d = hyp(dx, dy).max(1e-6);
            let range = self.g(K::soldierRange) + if t == 0 { 0.4 } else { 0.0 };
            self.face[u] = dx.atan2(dy);
            if self.wind[u] >= 0.0 {
                self.wind[u] -= dt;
                if self.wind[u] < 0.0 {
                    self.wind[u] = -1.0;
                    self.atk_cd[u] = self.g(K::soldierAtkInterval) * (0.75 + 0.5 * self.rnd());
                    self.flags[u] |= F_STRIKE;
                    if d < range * 1.35 && self.fightable(t) { self.soldier_hit(t, dx / d, dy / d); }
                }
            } else if d > range * 0.85 { mx = dx / d; my = dy / d; }
            else if self.atk_cd[u] <= 0.0 { self.wind[u] = WIND; }
        } else { self.wind[u] = -1.0; }
        // Separation from neighbours: own side keeps a wider gap so the melee spreads out.
        let (mut sx, mut sy) = (0.0f32, 0.0f32);
        let (cx, cy) = (cell_xy(self.x[u]), cell_xy(self.y[u]));
        for gy in cy.saturating_sub(1)..=(cy + 1).min(GRID_N - 1) { for gx in cx.saturating_sub(1)..=(cx + 1).min(GRID_N - 1) {
            let c = gy * GRID_N + gx;
            for k in self.cell_start[c]..self.cell_start[c + 1] {
                let o = self.cell_items[k as usize] as usize;
                if o == u || self.gone[o] || self.st[o] == ST_DEAD || self.st[o] == ST_AIR { continue; }
                if o == 0 && (self.invuln || matches!(self.act, Some(a) if a.kind == 2)) { continue; }
                let r = if o == 0 { 1.25 } else if self.team[o] == self.team[u] { 1.7 } else { 0.85 };
                let (dx, dy) = (self.x[u] - self.x[o], self.y[u] - self.y[o]);
                let d2 = dx * dx + dy * dy;
                if d2 < r * r && d2 > 1e-6 { let d = d2.sqrt(); let k = (r - d) / r * 4.5 / d; sx += dx * k; sy += dy * k; }
            }
        } }
        let sp = self.g(K::soldierSpeed);
        self.x[u] += (mx * sp + sx) * dt; self.y[u] += (my * sp + sy) * dt;
        self.moving[u] = mx != 0.0 || my != 0.0;
    }
    fn slide(&mut self, u: usize, dt: f32) {
        let sp = hyp(self.vx[u], self.vy[u]);
        if sp > 1e-3 { let k = (sp - self.g(K::friction) * dt).max(0.0) / sp; self.vx[u] *= k; self.vy[u] *= k; self.x[u] += self.vx[u] * dt; self.y[u] += self.vy[u] * dt; }
    }
    fn clamp_arena(&mut self, u: usize) {
        let d = hyp(self.x[u], self.y[u]);
        if d > ARENA {
            let (nx, ny) = (self.x[u] / d, self.y[u] / d);
            self.x[u] = nx * ARENA; self.y[u] = ny * ARENA;
            let vn = self.vx[u] * nx + self.vy[u] * ny;
            if vn > 0.0 { self.vx[u] -= 1.5 * vn * nx; self.vy[u] -= 1.5 * vn * ny; }
        }
    }
    fn respawn(&mut self, u: usize) {
        let sgn = if self.team[u] == 0 { -1.0 } else { 1.0 };
        let a = (self.rnd() - 0.5) * 1.6;
        let team = self.team[u];
        self.reset_unit(u);
        self.team[u] = team;
        self.x[u] = sgn * a.cos() * (ARENA - 4.0); self.y[u] = a.sin() * (ARENA - 4.0);
        self.max_hp[u] = if team == 1 { self.g(K::eHP) } else { 100.0 }; self.hp[u] = self.max_hp[u];
        self.px[u] = self.x[u]; self.py[u] = self.y[u]; self.pz[u] = 0.0; self.prot[u] = 0.0;
    }

    // ---------------------------------------------------------------- the player
    fn player_hit(&mut self, e: usize, mv: u32, nx: f32, ny: f32, scale: f32) {
        let (kd, kf, ku) = match mv { 1 => (K::a1_dmg, K::a1_force, K::a1_up), 2 => (K::a2_dmg, K::a2_force, K::a2_up), _ => (K::a3_dmg, K::a3_force, K::a3_up) };
        let dmg = (self.g(kd) * (0.92 + 0.16 * self.rnd())).round();
        self.hp[e] -= dmg;
        let kill = self.hp[e] <= 0.0;
        if kill { self.hp[e] = 0.0; }
        let k = scale * (1.0 + self.g(K::kbGrowth) * (1.0 - self.hp[e] / self.max_hp[e])) * if kill { self.g(K::killBoost) } else { 1.0 } / self.g(K::eMass);
        let vh = self.g(kf) * k;
        let mut vu = self.g(ku) * k;
        if kill && vu < 4.0 { vu = 4.0; }
        self.vx[e] = nx * vh; self.vy[e] = ny * vh; self.wind[e] = -1.0; self.by_player[e] = true;
        self.flags[e] |= F_HIT | F_BYPLAYER;
        if vu < 2.0 && self.st[e] != ST_AIR { self.st[e] = ST_STAG; self.st_t[e] = self.g(K::eStagger); }
        else {
            self.st[e] = ST_AIR; self.vz[e] = vu.max(2.0); self.z[e] = self.z[e].max(0.02);
            self.rot_v[e] = self.g(K::spin) * (0.6 + 0.8 * self.rnd()); self.ax[e] = ny; self.ay[e] = -nx;
            self.launch_tag[e] = self.launch_id; self.chain_tag[e] = self.launch_id; self.launch_id += 1;
        }
        self.hits.push((e, kill, dmg, nx, ny));
    }
    fn resolve_hits(&mut self, a: &mut Act) {
        let n = self.hits.len() as u32;
        if n == 0 { return; }
        let (mut kills, mut sx, mut sy) = (0u32, 0.0f32, 0.0f32);
        for i in 0..self.hits.len() {
            let (e, kill, dmg, nx, ny) = self.hits[i];
            if kill { kills += 1; }
            sx += nx; sy += ny;
            self.event(EV_HIT, a.kind, 0, [self.x[e], self.y[e], dmg, self.z[e], if kill { 1.0 } else { 0.0 }]);
        }
        self.hits.clear();
        a.n += n; self.combo += n; self.combo_t = self.g(K::comboTimeout); self.ko += kills;
        let stop = match a.kind { 1 => K::a1_stop, 2 => K::a2_stop, _ => K::a3_stop };
        let hs = if a.first { self.g(stop) * self.g(K::hsScale) } else { 0.0 }
            + self.g(K::hsPerTarget) * (if a.first { n - 1 } else { n }) as f32 + self.g(K::hsKill) * kills as f32;
        self.freeze_ms = (self.freeze_ms + hs).min(self.g(K::hsMax));
        if !a.slow && a.n as f32 >= self.g(K::slowHits) { a.slow = true; self.slow_now = true; }
        let l = hyp(sx, sy).max(1e-6);
        self.event(EV_IMPACT, a.kind, n, [sx / l, sy / l, a.n as f32, kills as f32, if a.first { 1.0 } else { 0.0 }]);
        a.first = false;
    }
    fn start_attack(&mut self, kind: u32) {
        let mut dir = self.face[0];
        if self.g(K::mouseAim) > 0.5 && self.has_aim { dir = (self.aim_x - self.x[0]).atan2(self.aim_y - self.y[0]); }
        else if self.in_x != 0.0 || self.in_y != 0.0 { dir = self.in_x.atan2(self.in_y); }
        let assist = self.g(K::aimAssist);
        if assist > 0.0 {
            let reach = match kind { 1 => self.g(K::a1_range) + self.g(K::a1_lunge) + 2.0, 2 => self.g(K::a2_dist), _ => self.g(K::a3_leap) + self.g(K::a3_radius) * 0.6 };
            let (mut best, mut bs) = (None, 1e9f32);
            for e in 1..self.n {
                if self.team[e] != 1 || !self.alive(e) { continue; }
                let (dx, dy) = (self.x[e] - self.x[0], self.y[e] - self.y[0]);
                let d = hyp(dx, dy);
                if d > reach || d < 0.01 { continue; }
                let da = wrap(dx.atan2(dy) - dir).abs();
                if da > 1.3 { continue; }
                let s = da * 6.0 + d;
                if s < bs { bs = s; best = Some(dx.atan2(dy)); }
            }
            if let Some(b) = best { dir += wrap(b - dir) * assist; }
        }
        self.face[0] = dir; self.swing_side = -self.swing_side; self.threat_t = 10.0; self.act_id += 1;
        self.act = Some(Act { kind, ph: 0, t: 0.0, prog: 0.0, prog0: 0.0, side: self.swing_side, id: self.act_id, n: 0, first: true, slow: false, sx: self.x[0], sy: self.y[0], trav: 0.0 });
    }
    fn player_step(&mut self, dt: f32) {
        if self.threat_t > 0.0 { self.threat_t -= dt; }
        if self.st[0] == ST_DOWN { self.st_t[0] -= dt; if self.st_t[0] <= 0.0 { self.st[0] = ST_OK; self.hp[0] = self.max_hp[0]; self.flags[0] |= F_GOTUP; } self.moving[0] = false; return; }
        if self.buf_t > 0.0 { self.buf_t -= dt; if self.buf_t <= 0.0 { self.buf = 0; } }
        let Some(mut a) = self.act else {
            if self.buf != 0 { let b = self.buf; self.buf = 0; self.start_attack(b); self.moving[0] = false; return; }
            let l = hyp(self.in_x, self.in_y);
            if l > 0.0 {
                let (ix, iy) = (self.in_x / l, self.in_y / l);
                let sp = self.g(K::pSpeed) * l.min(1.0);
                self.x[0] += ix * sp * dt; self.y[0] += iy * sp * dt;
                self.face[0] += wrap(ix.atan2(iy) - self.face[0]) * (dt * 18.0).min(1.0);
                self.moving[0] = true;
            } else { self.moving[0] = false; }
            return;
        };
        self.moving[0] = false; a.t += dt; a.prog0 = a.prog;
        let (fx, fy) = (self.face[0].sin(), self.face[0].cos());
        let ms = |s: &Sim, k: K| s.g(k) / 1000.0;
        match a.kind {
            1 => {
                let (wind, act, rec) = (ms(self, K::a1_wind), ms(self, K::a1_active).max(0.001), ms(self, K::a1_rec));
                let arc = self.g(K::a1_arc) * PI / 180.0;
                if a.ph < 2 { let v = self.g(K::a1_lunge) / (wind + act).max(0.02); self.x[0] += fx * v * dt; self.y[0] += fy * v * dt; }
                if a.ph == 0 && a.t >= wind { a.ph = 1; a.t -= wind; a.prog = 0.0; a.prog0 = 0.0; self.event(EV_SWING, 1, 0, [self.x[0], self.y[0], self.face[0], a.side, 0.0]); }
                if a.ph == 1 {
                    let prog = (a.t / act).min(1.0); a.prog = prog;
                    let range = self.g(K::a1_range);
                    for e in 1..self.n {
                        if self.team[e] != 1 || !self.alive(e) || self.hit_gen[e] == a.id { continue; }
                        let (dx, dy) = (self.x[e] - self.x[0], self.y[e] - self.y[0]);
                        let d = hyp(dx, dy);
                        if d > range + 0.4 { continue; }
                        let ang = dx.atan2(dy);
                        let rel = wrap(ang - self.face[0]) * a.side;
                        if arc < TAU - 0.01 && d > 0.6 && (rel < -arc / 2.0 - 0.12 || rel > -arc / 2.0 + arc * prog + 0.12) { continue; }
                        self.hit_gen[e] = a.id;
                        let (rx, ry) = if d > 0.01 { (dx / d, dy / d) } else { (fx, fy) };
                        let (tx, ty) = (ang.cos() * a.side, -ang.sin() * a.side);
                        let (nx, ny) = (rx + tx * 0.55, ry + ty * 0.55);
                        let l = hyp(nx, ny);
                        self.player_hit(e, 1, nx / l, ny / l, 1.0);
                    }
                    self.resolve_hits(&mut a);
                    if a.t >= act { a.ph = 2; a.t -= act; }
                }
                self.act = if a.ph == 2 && a.t >= rec { None } else { Some(a) };
            }
            2 => {
                let (wind, rec) = (ms(self, K::a2_wind), ms(self, K::a2_rec));
                if a.ph == 0 && a.t >= wind { a.ph = 1; a.t = 0.0; a.prog = 0.0; a.prog0 = 0.0; a.sx = self.x[0]; a.sy = self.y[0]; self.event(EV_SWING, 2, 0, [self.x[0], self.y[0], self.face[0], a.side, 0.0]); }
                else if a.ph == 1 {
                    let dist = self.g(K::a2_dist);
                    let step_d = (self.g(K::a2_speed) * dt).min(dist - a.trav);
                    let hw = self.g(K::a2_width) / 2.0;
                    for e in 1..self.n {
                        if self.team[e] != 1 || !self.alive(e) || self.hit_gen[e] == a.id { continue; }
                        let (dx, dy) = (self.x[e] - self.x[0], self.y[e] - self.y[0]);
                        let (along, lat) = (dx * fx + dy * fy, dx * fy - dy * fx);
                        if along < -0.8 || along > step_d + 0.9 || lat.abs() > hw { continue; }
                        self.hit_gen[e] = a.id;
                        let sgn = if lat.abs() < 0.05 { if self.rnd() < 0.5 { -1.0 } else { 1.0 } } else { lat.signum() };
                        let (nx, ny) = (fx * 0.55 + fy * sgn * 0.85, fy * 0.55 - fx * sgn * 0.85);
                        let l = hyp(nx, ny);
                        self.player_hit(e, 2, nx / l, ny / l, 1.0);
                    }
                    self.x[0] += fx * step_d; self.y[0] += fy * step_d; a.trav += step_d; a.prog = a.trav / dist.max(0.01);
                    self.resolve_hits(&mut a);
                    if a.trav >= dist - 1e-4 { a.ph = 2; a.t = 0.0; self.event(EV_DASH_END, 0, 0, [a.sx, a.sy, self.x[0], self.y[0], self.g(K::a2_width)]); }
                }
                self.act = if a.ph == 2 && a.t >= rec { None } else { Some(a) };
            }
            _ => {
                let (wind, air, rec) = (ms(self, K::a3_wind), ms(self, K::a3_air).max(0.001), ms(self, K::a3_rec));
                if a.ph == 0 && a.t >= wind { a.ph = 1; a.t = 0.0; a.prog = 0.0; a.prog0 = 0.0; self.invuln = true; self.event(EV_SWING, 3, 0, [self.x[0], self.y[0], self.face[0], a.side, 0.0]); }
                else if a.ph == 1 {
                    let s = (a.t / air).min(1.0); a.prog = s;
                    self.z[0] = 4.0 * self.g(K::a3_jumpH) * s * (1.0 - s);
                    let v = self.g(K::a3_leap) / air;
                    self.x[0] += fx * v * dt; self.y[0] += fy * v * dt;
                    if s >= 1.0 {
                        self.z[0] = 0.0; self.invuln = false; a.ph = 2; a.t = 0.0;
                        let radius = self.g(K::a3_radius);
                        for e in 1..self.n {
                            if self.team[e] != 1 || !self.alive(e) { continue; }
                            let (dx, dy) = (self.x[e] - self.x[0], self.y[e] - self.y[0]);
                            let d = hyp(dx, dy);
                            if d > radius { continue; }
                            let (nx, ny) = if d > 0.05 { (dx / d, dy / d) } else { (fx, fy) };
                            self.player_hit(e, 3, nx, ny, 1.0 - 0.5 * d / radius);
                        }
                        self.event(EV_SLAM, 0, 0, [self.x[0], self.y[0], radius, 0.0, 0.0]);
                        self.resolve_hits(&mut a);
                    }
                }
                self.act = if a.ph == 2 && a.t >= rec { None } else { Some(a) };
            }
        }
    }

    // ---------------------------------------------------------------- one step
    fn build_grid(&mut self) {
        for c in self.cell_start.iter_mut() { *c = 0; }
        for i in 0..self.n {
            let c = cell_xy(self.y[i]) * GRID_N + cell_xy(self.x[i]);
            self.cell_of[i] = c as u32; self.cell_start[c + 1] += 1;
        }
        for c in 0..GRID_N * GRID_N { self.cell_start[c + 1] += self.cell_start[c]; }
        // Fill from the back so cell_start ends up pointing at each cell's first item.
        for i in (0..self.n).rev() {
            let c = self.cell_of[i] as usize;
            self.cell_start[c + 1] -= 1;
            self.cell_items[self.cell_start[c + 1] as usize] = i as u32;
        }
        // cell_start[c + 1] now holds the start of cell c; shift back by one.
        for c in 0..GRID_N * GRID_N { self.cell_start[c] = self.cell_start[c + 1]; }
        self.cell_start[GRID_N * GRID_N] = self.n as u32;
    }
    pub fn step(&mut self, dt: f32) {
        let n = self.n;
        for i in 0..n { self.px[i] = self.x[i]; self.py[i] = self.y[i]; self.pz[i] = self.z[i]; self.pface[i] = self.face[i]; self.prot[i] = self.rot[i]; self.flags[i] = 0; self.n_tgt[i] = 0; }
        self.ev_n = 0; self.freeze_ms = 0.0; self.slow_now = false;
        if !self.over { self.t += dt; }
        if self.combo_t > 0.0 { self.combo_t -= dt; if self.combo_t <= 0.0 { self.combo = 0; } }
        for i in 1..n { if self.tgt[i] >= 0 && self.st[i] == ST_OK { self.n_tgt[self.tgt[i] as usize] += 1; } }
        self.build_grid();
        self.player_step(dt); self.clamp_arena(0);
        let endless = self.g(K::endless) > 0.5;
        for u in 1..n {
            if self.gone[u] { if endless { self.resp_t[u] -= dt; if self.resp_t[u] <= 0.0 { self.respawn(u); } } continue; }
            match self.st[u] {
                ST_OK => self.soldier_step(u, dt),
                ST_STAG => { self.slide(u, dt); self.st_t[u] -= dt; if self.st_t[u] <= 0.0 { self.st[u] = ST_OK; } }
                ST_AIR => {
                    self.vz[u] -= self.g(K::gravity) * dt;
                    let dr = (1.0 - self.g(K::airDrag) * dt).max(0.0);
                    self.vx[u] *= dr; self.vy[u] *= dr;
                    self.x[u] += self.vx[u] * dt; self.y[u] += self.vy[u] * dt; self.z[u] += self.vz[u] * dt; self.rot[u] += self.rot_v[u] * dt;
                    if self.z[u] <= 0.0 {
                        self.z[u] = 0.0;
                        let imp = -self.vz[u];
                        self.flags[u] |= F_LANDED;
                        self.event(EV_LAND, 0, 0, [self.x[u], self.y[u], imp, 0.0, 0.0]);
                        let b = self.g(K::bounce);
                        if imp > 5.0 && b > 0.01 && imp * b > 2.2 { self.vz[u] = imp * b; self.vx[u] *= 0.72; self.vy[u] *= 0.72; self.rot_v[u] *= 0.7; }
                        else { self.st[u] = ST_DOWN; self.st_t[u] = if self.hp[u] > 0.0 { self.g(K::eGetUp) } else { 0.0 }; self.vz[u] = 0.0; self.rot[u] = PI / 2.0; self.prot[u] = PI / 2.0 + TAU * ((self.prot[u] - PI / 2.0) / TAU).round(); self.chain_tag[u] = 0; }
                    }
                }
                ST_DOWN => {
                    self.slide(u, dt); self.st_t[u] -= dt;
                    if self.st_t[u] <= 0.0 {
                        if self.hp[u] <= 0.0 { self.st[u] = ST_DEAD; self.dead_t[u] = self.g(K::corpseTime); }
                        else { self.st[u] = ST_OK; self.rot[u] = 0.0; self.prot[u] = 0.0; self.by_player[u] = false; self.flags[u] |= F_GOTUP; }
                    }
                }
                _ => { self.slide(u, dt); self.dead_t[u] -= dt; if self.dead_t[u] <= 0.0 { self.gone[u] = true; self.resp_t[u] = 1.5; } }
            }
            self.clamp_arena(u);
        }
        // A body the player launched knocks over the enemies it flies into.
        let chain = self.g(K::chain);
        if chain > 0.0 { for a in 1..n {
            if self.st[a] != ST_AIR || !self.by_player[a] || self.z[a] > 1.6 { continue; }
            let sp = hyp(self.vx[a], self.vy[a]);
            if sp < 6.0 { continue; }
            let (cx, cy) = (cell_xy(self.x[a]), cell_xy(self.y[a]));
            for gy in cy.saturating_sub(1)..=(cy + 1).min(GRID_N - 1) { for gx in cx.saturating_sub(1)..=(cx + 1).min(GRID_N - 1) {
                let c = gy * GRID_N + gx;
                for k in self.cell_start[c]..self.cell_start[c + 1] {
                    let b = self.cell_items[k as usize] as usize;
                    if b == a || b == 0 || self.team[b] != 1 || !self.fightable(b) || self.chain_tag[b] == self.launch_tag[a] { continue; }
                    let (dx, dy) = (self.x[b] - self.x[a], self.y[b] - self.y[a]);
                    if dx * dx + dy * dy > 0.85 { continue; }
                    self.chain_tag[b] = self.launch_tag[a]; self.launch_tag[b] = self.launch_tag[a];
                    let dmg = self.g(K::chainDmg);
                    self.hp[b] -= dmg; self.by_player[b] = true; self.wind[b] = -1.0; self.flags[b] |= F_HIT;
                    let kill = self.hp[b] <= 0.0;
                    if kill { self.hp[b] = 0.0; self.ko += 1; }
                    let k = chain / self.g(K::eMass);
                    self.vx[b] = self.vx[a] * k; self.vy[b] = self.vy[a] * k;
                    let vu = (sp * k * 0.4).max(if kill { 4.0 } else { 0.0 });
                    if vu < 2.0 { self.st[b] = ST_STAG; self.st_t[b] = self.g(K::eStagger); }
                    else { self.st[b] = ST_AIR; self.vz[b] = vu; self.z[b] = 0.02; self.rot_v[b] = self.g(K::spin) * (0.5 + self.rnd()); self.ax[b] = self.ax[a]; self.ay[b] = self.ay[a]; }
                    self.vx[a] *= 1.0 - 0.35 * chain; self.vy[a] *= 1.0 - 0.35 * chain;
                    self.combo += 1; self.combo_t = self.g(K::comboTimeout);
                    self.event(EV_CHAIN, 0, 0, [self.x[b], self.y[b], dmg, 0.0, if kill { 1.0 } else { 0.0 }]);
                }
            } }
        } }
        if endless { self.over = false; self.winner = -1; }
        else if !self.over {
            let (a, b) = self.counts();
            if a == 0 || b == 0 { self.over = true; self.winner = if a > 0 { 0 } else if b > 0 { 1 } else { -1 }; }
        }
        self.tick += 1;
        self.write_snapshot(dt);
    }
    pub fn counts(&self) -> (u32, u32) {
        let (mut a, mut b) = (0, 0);
        for u in 1..self.n { if self.hp[u] > 0.0 && !self.gone[u] { if self.team[u] == 0 { a += 1; } else { b += 1; } } }
        (a, b)
    }

    fn write_snapshot(&mut self, dt: f32) {
        let u = |v: u32| f32::from_bits(v);
        let (ca, cb) = self.counts();
        let h = &mut self.snap;
        h[0] = u(self.tick.saturating_sub(if dt > 0.0 { 1 } else { 0 })); h[1] = u(self.tick); h[2] = u(self.n as u32); h[4] = u(self.ev_n as u32);
        h[5] = u((self.over as u32) | (((self.winner + 1) as u32) << 1) | ((self.slow_now as u32) << 3) | (((self.st[0] == ST_DOWN) as u32) << 4));
        h[6] = self.freeze_ms; h[7] = self.p[K::slowDur as usize]; h[8] = self.p[K::slowScale as usize];
        h[9] = self.hp[0] / self.max_hp[0]; h[10] = self.combo as f32; h[11] = self.ko as f32; h[12] = ca as f32; h[13] = cb as f32; h[14] = self.t;
        match self.act {
            Some(a) => { h[16] = a.kind as f32; h[17] = a.ph as f32; h[18] = (a.t - dt).max(0.0); h[19] = a.t; h[20] = a.prog0; h[21] = a.prog; h[22] = a.side; h[23] = a.id as f32; }
            None => { h[16] = 0.0; h[17] = 0.0; h[18] = 0.0; h[19] = 0.0; h[20] = 0.0; h[21] = 0.0; h[22] = self.swing_side; h[23] = 0.0; }
        }
        for i in 0..self.n {
            let o = HEADER_F32 + UNIT_F32 * i;
            let mut f = self.st[i] as u32 | self.flags[i];
            if self.team[i] == 1 { f |= F_TEAM; }
            if self.moving[i] { f |= F_MOVING; }
            if i == 0 { f |= F_PLAYER; }
            if self.gone[i] { f |= F_GONE; }
            let s = &mut self.snap;
            s[o] = self.px[i]; s[o + 1] = self.py[i]; s[o + 2] = self.pz[i]; s[o + 3] = self.pface[i];
            s[o + 4] = self.x[i]; s[o + 5] = self.y[i]; s[o + 6] = self.z[i]; s[o + 7] = self.pface[i] + wrap(self.face[i] - self.pface[i]);
            s[o + 8] = self.prot[i]; s[o + 9] = self.rot[i]; s[o + 10] = self.ax[i]; s[o + 11] = self.ay[i];
            s[o + 12] = self.hp[i] / self.max_hp[i]; s[o + 13] = self.vz[i]; s[o + 14] = f32::from_bits(f);
            s[o + 15] = if self.wind[i] >= 0.0 { 1.0 - self.wind[i] / WIND } else if self.st[i] == ST_DEAD { -1.0 - self.dead_t[i].max(0.0) } else { -1.0 };
        }
    }
    pub fn snapshot_bytes(&self) -> usize { 4 * (HEADER_F32 + UNIT_F32 * self.n + EVENT_F32 * self.ev_n) }
    pub fn snapshot_ptr(&self) -> *const f32 { self.snap.as_ptr() }
}
#[inline] fn cell_xy(v: f32) -> usize { (((v + 52.0) / CELL) as isize).clamp(0, GRID_N as isize - 1) as usize }

/// Runs one fight with no input and returns its length in seconds (negative if nobody won in `max_t`).
pub fn simulate(sim: &mut Sim, seed: u32, hz: f32, max_t: f32) -> f32 {
    sim.restart(seed);
    sim.set_input(0.0, 0.0, 0.0, 0.0, false, 0);
    while !sim.over && sim.t < max_t { sim.step(1.0 / hz); }
    if sim.over { sim.t } else { -1.0 }
}

// ---------------------------------------------------------------- the WASM interface: one coarse call per step
static mut SIM: Option<Sim> = None;
#[allow(static_mut_refs)]
fn sim() -> &'static mut Sim { unsafe { SIM.as_mut().expect("init first") } }

#[no_mangle] pub extern "C" fn init(cap_per_side: u32) { unsafe { SIM = Some(Sim::new(cap_per_side as usize)); } }
#[no_mangle] pub extern "C" fn param_count() -> u32 { NP as u32 }
#[no_mangle] pub extern "C" fn params_ptr() -> *mut f32 { sim().p.as_mut_ptr() }
#[no_mangle] pub extern "C" fn restart(seed: u32) { sim().restart(seed); }
#[no_mangle] pub extern "C" fn rescale_hp() { sim().rescale_hp(); }
#[no_mangle] pub extern "C" fn set_input(mx: f32, my: f32, aim_x: f32, aim_y: f32, has_aim: u32, attack: u32) { sim().set_input(mx, my, aim_x, aim_y, has_aim != 0, attack); }
#[no_mangle] pub extern "C" fn step(dt: f32) { sim().step(dt); }
#[no_mangle] pub extern "C" fn snapshot_ptr() -> *const f32 { sim().snapshot_ptr() }
#[no_mangle] pub extern "C" fn snapshot_bytes() -> u32 { sim().snapshot_bytes() as u32 }
#[no_mangle] pub extern "C" fn run_idle(seed: u32, hz: f32, max_t: f32) -> f32 { simulate(sim(), seed, hz, max_t) }
#[no_mangle] pub extern "C" fn winner() -> i32 { sim().winner }

#[cfg(test)]
mod tests {
    use super::*;
    /// The page's default values for the sliders the sim reads (first preset), in the order of `K`.
    pub fn defaults() -> [f32; NP] {
        let mut p = [0.0; NP];
        let v: [(K, f32); NP] = [
            (K::a1_dmg, 34.0), (K::a1_range, 4.4), (K::a1_arc, 210.0), (K::a1_force, 13.0), (K::a1_up, 7.5), (K::a1_wind, 70.0), (K::a1_active, 110.0), (K::a1_rec, 150.0), (K::a1_lunge, 1.0), (K::a1_stop, 45.0),
            (K::a2_dmg, 45.0), (K::a2_dist, 11.0), (K::a2_width, 2.6), (K::a2_speed, 40.0), (K::a2_force, 10.0), (K::a2_up, 11.0), (K::a2_wind, 110.0), (K::a2_rec, 200.0), (K::a2_stop, 55.0),
            (K::a3_dmg, 80.0), (K::a3_radius, 7.0), (K::a3_leap, 5.0), (K::a3_jumpH, 4.5), (K::a3_air, 520.0), (K::a3_force, 19.0), (K::a3_up, 15.0), (K::a3_wind, 130.0), (K::a3_rec, 360.0), (K::a3_stop, 130.0),
            (K::hsScale, 1.0), (K::hsPerTarget, 4.0), (K::hsKill, 10.0), (K::hsMax, 220.0), (K::slowHits, 14.0), (K::slowScale, 0.4), (K::slowDur, 0.3),
            (K::eHP, 90.0), (K::eMass, 0.85), (K::eStagger, 0.35), (K::eGetUp, 1.2), (K::kbGrowth, 0.0), (K::killBoost, 1.3), (K::corpseTime, 1.5),
            (K::gravity, 27.0), (K::airDrag, 0.4), (K::friction, 10.0), (K::bounce, 0.35), (K::spin, 9.0), (K::chain, 0.5), (K::chainDmg, 10.0), (K::comboTimeout, 2.5),
            (K::pSpeed, 8.0), (K::aimAssist, 0.6), (K::mouseAim, 0.0), (K::pHP, 100.0), (K::soldierDmgToPlayer, 2.0), (K::playerThreat, 5.0),
            (K::perSide, 30.0), (K::soldierDmgPct, 4.0), (K::soldierBlock, 55.0), (K::soldierAtkInterval, 2.2), (K::soldierSpeed, 3.0), (K::soldierRange, 1.3), (K::maxAttackers, 2.0), (K::endless, 0.0),
        ];
        for (k, x) in v { p[k as usize] = x; }
        p
    }
    #[test]
    fn an_idle_fight_lasts_two_minutes_and_ends() {
        let mut s = Sim::new(80);
        s.p = defaults();
        let mut shortest = f32::MAX;
        for seed in 1..=40 {
            let t = simulate(&mut s, seed * 13, 30.0, 1500.0);
            assert!(t > 0.0, "seed {seed}: nobody won");
            shortest = shortest.min(t);
        }
        assert!(shortest >= 120.0, "shortest idle fight was {shortest} s");
    }
    #[test]
    fn the_player_can_clear_the_field() {
        let mut s = Sim::new(80);
        s.p = defaults();
        s.restart(7);
        let mut i = 0;
        while !s.over && s.t < 120.0 {
            // Walk at the nearest enemy and alternate the three moves.
            let (mut bx, mut by, mut bd) = (0.0, 0.0, f32::MAX);
            for e in 1..s.n { if s.team[e] == 1 && s.alive(e) { let d = hyp(s.x[e] - s.x[0], s.y[e] - s.y[0]); if d < bd { bd = d; bx = s.x[e] - s.x[0]; by = s.y[e] - s.y[0]; } } }
            let atk = if bd < 4.0 && s.act.is_none() { i += 1; 1 + i % 3 } else { 0 };
            s.set_input(bx, by, 0.0, 0.0, false, atk);
            s.step(1.0 / 30.0);
            for e in 0..s.n { assert!(s.x[e].is_finite() && s.y[e].is_finite() && s.z[e].is_finite(), "unit {e} left the numbers"); }
        }
        assert!(s.over && s.winner == 0, "the player's side should win; ko = {}", s.ko);
        assert!(s.ko >= 20, "ko = {}", s.ko);
    }
}
