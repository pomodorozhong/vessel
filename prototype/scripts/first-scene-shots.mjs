// Opens the ten versions of first-scene.html at the same moment of the loop, reports console errors,
// saves one screenshot per version and joins them into a contact sheet.
// Usage: node scripts/first-scene-shots.mjs <outDir> [--at 24] [--base http://localhost:5173/vessel/] [--sheet <png>] [--mix 3x5,5x3] [--headed]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from './browser.mjs';

const argv = process.argv.slice(2);
const opt = (name, d) => { const i = argv.indexOf('--' + name); return i < 0 ? d : argv[i + 1]; };
const outDir = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'results/first-scene';
const at = opt('at', '24'), base = opt('base', 'http://localhost:5173/vessel/'), sheet = opt('sheet', ''), mix = opt('mix', '');
const W = 1280, H = 720;
mkdirSync(outDir, { recursive: true });

const browser = await launch('chrome', { headless: !argv.includes('--headed'), width: W, height: H });
const page = (await browser.pages())[0] ?? await browser.newPage();
await page.setViewport({ width: W, height: H });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });

async function shot(query, file, ui) {
  errors.length = 0;
  await page.goto(`${base}first-scene.html?${query}&at=${at}&pause=1${ui ? '' : '&ui=0'}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true', { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 400));
  const info = await page.evaluate(() => document.title + ' | ' + document.getElementById('status').innerText.replace(/\s+/g, ' '));
  await page.screenshot({ path: join(outDir, file) });
  console.log(`${file}: ${info}${errors.length ? '\n  ERRORS: ' + errors.slice(0, 6).join('\n  ') : ''}`);
  return errors.length;
}

let bad = 0;
for (let n = 1; n <= 10; n++) { bad += await shot(`prototype=${n}`, `v${String(n).padStart(2, '0')}.png`, false); bad += await shot(`prototype=${n}`, `v${String(n).padStart(2, '0')}-ui.png`, true); }
for (const m of mix ? mix.split(',') : []) { const [s, p] = m.split('x'); bad += await shot(`prototype=${s}&style=${s}&pacing=${p}`, `mix-${s}x${p}.png`, true); }

if (sheet) {
  // Five columns by two rows, numbered in the corner. Drawn on a canvas in the page so no image library is needed.
  const tiles = []; for (let n = 1; n <= 10; n++) tiles.push('data:image/png;base64,' + readFileSync(join(outDir, `v${String(n).padStart(2, '0')}.png`)).toString('base64'));
  await page.goto('about:blank');
  const data = await page.evaluate(async (tiles) => {
    const tw = 448, th = 252, c = document.createElement('canvas'); c.width = tw * 5; c.height = th * 2; const g = c.getContext('2d');
    for (let i = 0; i < tiles.length; i++) {
      const img = new Image(); img.src = tiles[i]; await img.decode();
      const x = (i % 5) * tw, y = Math.floor(i / 5) * th; g.drawImage(img, x, y, tw, th);
      g.fillStyle = 'rgba(0,0,0,.7)'; g.fillRect(x, y, 30, 24); g.fillStyle = '#fff'; g.font = '700 16px sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center'; g.fillText(String(i + 1), x + 15, y + 13);
    }
    return c.toDataURL('image/png');
  }, tiles);
  const buf = Buffer.from(data.split(',')[1], 'base64'); writeFileSync(sheet, buf);
  console.log(`contact sheet: ${sheet} (${Math.round(buf.length / 1024)} KB)`);
}
await browser.close();
console.log(bad ? `${bad} console errors or warnings` : 'no console errors or warnings');
