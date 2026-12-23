// 調整面板。兩本參數各自獨立：打擊手感與角色動畫，各有自己的預設、自己改過的紀錄、自己的分頁。
// 只在數值改變時才動 DOM，不在每一格更新。
import type { Group, Preset, Row } from './params';

const $ = (id: string) => document.getElementById(id)!;

export interface BookOpts {
  id: string; title: string; groups: Group[]; presets: Preset[]; vals: Record<string, number>; def: Record<string, number>; meta: Record<string, Row>;
  openCount: number; keyLabel: (i: number) => string; refWord: string; note: string;
  onSet?: (k: string, v: number, fromUi: boolean) => void; onPreset?: (i: number, old: Record<string, number>) => void;
}
export interface Book extends BookOpts {
  cur: number; edits: Record<string, number>[];
  set(k: string, v: number, fromUi: boolean): void; apply(i: number): void; filter(q: string): void;
  dump(): unknown; load(src: Record<string, unknown>): number;
}
interface RowEl { el: HTMLElement; inp: HTMLInputElement | HTMLSelectElement; num: HTMLInputElement | null; type: string }

export function makeBook(o: BookOpts, onAnyPreset: () => void): Book {
  const rows: Record<string, RowEl> = {}, root = $('book-' + o.id);
  const b = Object.assign({ cur: 0, edits: o.presets.map(() => ({} as Record<string, number>)) }, o) as Book;
  const pv = (i: number, k: string) => (k in b.presets[i].o ? b.presets[i].o[k] : b.def[k]);
  const fmt = (k: string, v: number) => Number(v).toFixed((String(b.meta[k][4]).split('.')[1] || '').length);
  root.innerHTML = '<div class="bhead"><h2>' + o.title + '</h2><div class="presets"></div><p class="pdesc"></p><div class="tools"><button data-a="reset" title="丟掉這組預設上改過的數值">還原這組預設</button><button data-a="open">全部展開</button><button data-a="close">全部收合</button></div></div><div class="groups"></div>';
  const pr = root.querySelector('.presets')!, desc = root.querySelector('.pdesc')!, gs = root.querySelector('.groups')!;
  const refresh = (k: string) => {
    const r = rows[k], v = b.vals[k];
    if (r.type === 't') (r.inp as HTMLInputElement).checked = !!v;
    else if (r.type === 's') r.inp.value = String(v);
    else { r.inp.value = String(v); if (document.activeElement !== r.num) r.num!.value = fmt(k, v); }
    r.el.classList.toggle('mod', v !== pv(b.cur, k));
  };
  const mark = () => [...pr.children].forEach((x, i) => x.classList.toggle('dirty', Object.keys(b.edits[i]).length > 0));
  b.set = (k, v, ui) => {
    const d = b.meta[k];
    if (typeof d[2] === 'number') v = Math.min(d[3], Math.max(d[2], v));
    b.vals[k] = v;
    if (v === pv(b.cur, k)) delete b.edits[b.cur][k]; else b.edits[b.cur][k] = v;
    refresh(k); mark(); b.onSet?.(k, v, ui);
  };
  b.apply = (i) => {
    const old = Object.assign({}, b.vals); b.cur = i;
    for (const k in b.def) b.vals[k] = k in b.edits[i] ? b.edits[i][k] : pv(i, k);
    for (const k in rows) refresh(k);
    [...pr.children].forEach((x, j) => x.classList.toggle('on', j === i)); mark();
    const p = b.presets[i];
    desc.innerHTML = '<b>' + b.keyLabel(i) + '　' + p.name + '</b>（' + b.refWord + '：' + p.ref + '）<br>' + p.desc + (b.note ? '<br>' + b.note : '');
    b.onPreset?.(i, old); onAnyPreset();
  };
  b.presets.forEach((p, i) => {
    const x = document.createElement('button'); x.innerHTML = '<b>' + b.keyLabel(i) + '</b>' + p.name; x.title = p.ref; x.onclick = () => b.apply(i); pr.appendChild(x);
  });
  b.groups.forEach((g, gi) => {
    const det = document.createElement('details'); det.open = gi < o.openCount;
    det.innerHTML = '<summary>' + g[0] + (g[1] ? '<small>' + g[1] + '</small>' : '') + '</summary>';
    for (const d of g[2]) {
      const k = d[0], el = document.createElement('div'); el.className = 'row'; el.dataset.s = (d[1] + ' ' + k + ' ' + g[0]).toLowerCase();
      const unit = d[6] ? '<small>' + d[6] + '</small>' : '';
      let inp: HTMLInputElement | HTMLSelectElement, num: HTMLInputElement | null = null, type = 'n';
      if (d[2] === 't') {
        type = 't'; el.innerHTML = '<span class="nm">' + d[1] + '</span><input type="checkbox">'; inp = el.querySelector('input')!;
        inp.onchange = () => { b.set(k, (inp as HTMLInputElement).checked ? 1 : 0, true); inp.blur(); };
      } else if (d[2] === 's') {
        type = 's'; el.innerHTML = '<span class="nm">' + d[1] + '</span><span></span><select>' + (d[3] as [number, string][]).map((x) => '<option value="' + x[0] + '">' + x[1] + '</option>').join('') + '</select>'; inp = el.querySelector('select')!;
        inp.onchange = () => { b.set(k, +inp.value, true); inp.blur(); };
      } else {
        el.innerHTML = '<span class="nm" title="按兩下還原這一項">' + d[1] + unit + '</span><input class="val" type="number" min="' + d[2] + '" max="' + d[3] + '" step="' + d[4] + '"><input type="range" min="' + d[2] + '" max="' + d[3] + '" step="' + d[4] + '">';
        num = el.querySelector('.val')!; inp = el.querySelector('input[type=range]')!;
        const n = num;
        inp.oninput = () => b.set(k, +inp.value, false); inp.onchange = () => { b.set(k, +inp.value, true); inp.blur(); };
        n.onchange = () => { if (n.value !== '') b.set(k, +n.value, true); n.blur(); };
        (el.querySelector('.nm') as HTMLElement).ondblclick = () => b.set(k, pv(b.cur, k), true);
      }
      if (d[7]) { const s = document.createElement('span'); s.className = 'note'; s.textContent = d[7]; el.appendChild(s); }
      rows[k] = { el, inp, num, type }; det.appendChild(el);
    }
    gs.appendChild(det);
  });
  (root.querySelector('.tools') as HTMLElement).onclick = (e) => {
    const a = (e.target as HTMLElement).dataset.a; if (!a) return;
    if (a === 'reset') { b.edits[b.cur] = {}; b.apply(b.cur); } else gs.querySelectorAll('details').forEach((d) => (d.open = a === 'open'));
  };
  b.filter = (q) => { for (const k in rows) rows[k].el.hidden = !!q && !rows[k].el.dataset.s!.includes(q); if (q) gs.querySelectorAll('details').forEach((d) => (d.open = true)); };
  b.dump = () => ({ preset: b.presets[b.cur].name, changedFromPreset: b.edits[b.cur], all: b.vals });
  b.load = (src) => { let n = 0; for (const k in src) if (k in b.def && typeof src[k] === 'number') { b.set(k, src[k] as number, false); n++; } return n; };
  return b;
}

export function showTab(id: string) {
  for (const t of ['feel', 'anim']) { $('book-' + t).hidden = t !== id; $('tab-' + t).classList.toggle('on', t === id); }
}
export function wirePanel(feel: Book, anim: Book, onRestart: () => void, onLayout: () => void) {
  $('tab-feel').onclick = () => showTab('feel'); $('tab-anim').onclick = () => showTab('anim');
  $('bExport').onclick = () => {
    const txt = JSON.stringify({ feel: feel.dump(), anim: anim.dump() }, null, 1);
    ($('ioText') as HTMLTextAreaElement).value = txt; $('ioMsg').textContent = '已放進文字框';
    navigator.clipboard?.writeText(txt).then(() => { $('ioMsg').textContent = '已複製'; }, () => { /* 沒有權限就留在文字框 */ });
  };
  $('bImport').onclick = () => {
    try {
      const o = JSON.parse(($('ioText') as HTMLTextAreaElement).value); let n = 0;
      if (o.feel || o.anim) { if (o.feel) n += feel.load(o.feel.all || o.feel); if (o.anim) n += anim.load(o.anim.all || o.anim); }
      else { const src = o.all || o; n = feel.load(src) + anim.load(src); }
      $('ioMsg').textContent = '套用了 ' + n + ' 項';
    } catch { $('ioMsg').textContent = '看不懂這段文字'; }
  };
  const search = $('search') as HTMLInputElement;
  search.oninput = () => { const q = search.value.trim().toLowerCase(); feel.filter(q); anim.filter(q); };
  $('bRestart').onclick = onRestart;
  $('panel').addEventListener('click', (e) => { const x = (e.target as HTMLElement).closest('button'); if (x) x.blur(); });
  $('panelBtn').onclick = () => { document.body.classList.toggle('nopanel'); onLayout(); };
}
