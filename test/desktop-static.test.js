import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

test('desktop shell: Tauri config, identifier, single-instance, dialog plugin and NSIS packaging are wired', () => {
  const conf = JSON.parse(read('desktop/src-tauri/tauri.conf.json'));
  assert.equal(conf.productName, 'LOOM');
  assert.equal(conf.identifier, 'com.loom.desktop');
  assert.equal(conf.build.frontendDist, './frontend');
  assert.deepEqual(conf.bundle.targets, ['nsis']);
  assert.equal(conf.bundle.active, true);
  assert.ok(conf.bundle.resources['../dist/app/'], 'app resources mapped');
  assert.ok(conf.bundle.resources['../dist/node/'], 'node resources mapped');
  assert.equal(conf.bundle.windows.webviewInstallMode.type, 'downloadBootstrapper');
  assert.equal(conf.bundle.windows.nsis.installMode, 'currentUser');
  for (const icon of conf.bundle.icon) assert.ok(exists(`desktop/src-tauri/${icon}`), `missing icon ${icon}`);

  const cargo = read('desktop/src-tauri/Cargo.toml');
  assert.match(cargo, /name = "loom-desktop"/);
  assert.match(cargo, /tauri = \{ version = "2"/);
  assert.match(cargo, /tauri-plugin-single-instance = "2"/);
  assert.match(cargo, /tauri-plugin-dialog = "2"/);

  const main = read('desktop/src-tauri/src/main.rs');
  for (const needle of [
    'tauri_plugin_single_instance::init',
    'tauri_plugin_dialog::init',
    'tauri::generate_handler![pick_directory]',
    'async fn pick_directory',
    'blocking_pick_folder',
    'serve',
    '--host',
    '127.0.0.1',
    '--data-dir',
    '/api/health',
    'taskkill',
    '"/T"',
    '"/F"',
    '"/PID"',
    'loom-desktop.pid',
    '.env',
    'resource_dir',
    'inner_size(1280.0, 800.0)',
    'min_inner_size(960.0, 640.0)',
  ]) {
    assert.ok(main.includes(needle), `main.rs missing ${needle}`);
  }
  // Never log .env values, only the key count.
  assert.doesNotMatch(main, /env_pairs.*println|println!.*value/);

  const caps = JSON.parse(read('desktop/src-tauri/capabilities/default.json'));
  assert.deepEqual(caps.windows, ['main']);
  assert.ok(caps.permissions.includes('allow-pick-directory'));
  assert.ok(caps.remote.urls.includes('http://127.0.0.1:*'));
  assert.match(read('desktop/src-tauri/build.rs'), /commands\(&\["pick_directory"\]\)/);
});

test('desktop icon + error page carry LOOM branding (no BATON)', () => {
  const png = fs.readFileSync(path.join(ROOT, 'desktop/src-tauri/icons/128x128.png'));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ico = fs.readFileSync(path.join(ROOT, 'desktop/src-tauri/icons/icon.ico'));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.ok(ico.readUInt16LE(4) >= 5, 'ico has multiple sizes');
  const errPage = read('desktop/src-tauri/frontend/index.html');
  assert.match(errPage, /LOOM could not start/);
  assert.doesNotMatch(errPage, /BATON/i);
});

test('desktop build script stages production-only SDK without the 314MB platform package and bundles Node + LICENSE', () => {
  const script = read('scripts/build-desktop.mjs');
  assert.match(script, /'--omit=dev'/);
  assert.match(script, /'--omit=optional'/);
  assert.match(script, /claude-agent-sdk-win32-x64/);
  assert.match(script, /node\.exe/);
  assert.match(script, /NODE_LICENSE\.txt/);
  assert.match(script, /desktop\/licenses\/NODE_LICENSE\.txt|'licenses', 'NODE_LICENSE\.txt'/);
  assert.ok(script.includes("'LICENSE'"));
  assert.match(script, /tauri\.js/);
  assert.match(script, /'--no-bundle'/);
  assert.match(script, /dist-portable/);
  assert.match(script, /LOOM\.exe/);
  assert.match(script, /README\.txt/);
  assert.match(script, /'--installer'/);
  assert.ok(exists('desktop/licenses/NODE_LICENSE.txt'));
  assert.match(read('desktop/licenses/NODE_LICENSE.txt'), /Node\.js is licensed for use as follows/);
});

test('portable build is self-contained: manifest inside LOOM/ and English README/provenance', () => {
  const script = read('scripts/build-desktop.mjs');
  assert.match(script, /path\.join\(PORTABLE_DIR, 'build-manifest\.json'\)/, 'build-manifest.json is written inside the portable package');
  assert.match(script, /path\.join\(PORTABLE_ROOT, 'build-manifest\.json'\)/, 'parent copy of build-manifest.json is retained');
  assert.match(script, /SUMS_EXCLUDED = \['SHA256SUMS\.txt', 'build-manifest\.json'\]/, 'SHA256SUMS excludes itself and build-manifest.json');
  assert.ok(script.includes('SHA256SUMS.txt in this directory'), 'README points to the same-directory SHA256SUMS.txt');
  assert.ok(script.includes('build-manifest.json in this directory'), 'README points to the same-directory build-manifest.json');
  assert.ok(script.includes("'LOOM portable (Windows x64)'"), 'portable README is English');
  assert.ok(!/[\u4e00-\u9fff]/.test(script), 'build script output/templates are English-only');
});

test('desktop artifacts and runtime state are gitignored; start-loom.cmd still present', () => {
  const ignore = read('.gitignore');
  for (const pat of ['desktop/dist/', 'desktop/dist-portable/', 'desktop/src-tauri/target/', 'desktop/src-tauri/gen/', 'experiments/shell/desktop/work/']) {
    assert.ok(ignore.includes(pat), `.gitignore missing ${pat}`);
  }
  assert.ok(exists('start-loom.cmd'));
  assert.ok(exists('docs/architecture/desktop-app.md'));
});
