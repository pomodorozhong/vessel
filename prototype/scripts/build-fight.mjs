// Builds the combat feel scene's sim (fight/) to WASM, with simd128 and bulk-memory, in release mode:
//   fight/ -> src/wasm/fight.wasm
// The module has no imports.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'src', 'wasm');
mkdirSync(out, { recursive: true });
const cwd = join(root, 'fight');
execFileSync('cargo', ['build', '--release', '--lib', '--target', 'wasm32-unknown-unknown', '--target-dir', join(cwd, 'target')], {
  cwd,
  stdio: 'inherit',
  env: { ...process.env, RUSTFLAGS: '-C target-feature=+simd128,+bulk-memory' },
});
const dst = join(out, 'fight.wasm');
copyFileSync(join(cwd, 'target', 'wasm32-unknown-unknown', 'release', 'vessel_fight.wasm'), dst);
console.log(`${dst}: ${statSync(dst).size} bytes`);
