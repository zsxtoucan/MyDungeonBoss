// Puts 職場地下城 into the 水豚遊戲大廳 project (TestGame/web-deploy):
//   - the Web Mobile build → static/capybara-dungeon (and build/cloudflare, for a deploy without rebuilding the rest)
//   - the room server (server/*.ts + the shared rules) → src/dungeon
//   - wires the rooms into src/worker.mjs, wrangler.toml and the lobby's room list (only once; safe to run again)
// Usage: node tools/sync-hub.mjs [path-to-web-deploy]
import { cp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const work = resolve(fileURLToPath(new URL('..', import.meta.url)));
const hub = resolve(process.argv[2] || join(work, '../TestGame/web-deploy'));
const sharp = createRequire(join(hub, 'package.json'))('sharp');
const exists = p => access(p).then(() => true, () => false);

// 1. the game page
const web = join(work, 'build/web-mobile');
if (!await exists(join(web, 'index.html'))) throw new Error('Build the Web Mobile version first: ' + web);
const targets = [join(hub, 'static')];
if (await exists(join(hub, 'build/cloudflare/index.html'))) targets.push(join(hub, 'build/cloudflare'));
for (const base of targets) {
    const dst = join(base, 'capybara-dungeon');
    await rm(dst, { recursive: true, force: true });
    await cp(web, dst, { recursive: true });
    const app = await readFile(join(dst, 'application.js'), 'utf8');
    const settingsFile = app.match(/\bsettingsPath\s*=\s*['"](src\/settings(?:\.[\w-]+)?\.json)['"]/)[1];
    const settings = JSON.parse(await readFile(join(dst, settingsFile), 'utf8'));
    settings.splashScreen = { ...settings.splashScreen, totalTime: 0, logo: { type: 'none' } };
    await writeFile(join(dst, settingsFile), JSON.stringify(settings));
    const page = (await readFile(join(dst, 'index.html'), 'utf8'))
        .replace('<html>', '<html lang="zh-Hant">')
        .replace(/<title>.*?<\/title>/s, '<title>職場地下城</title>')
        .replace('</head>', '<link rel="stylesheet" href="/lobby/cocos-frame.css">\n</head>');
    await writeFile(join(dst, 'index.html'), page);
    // the lobby card's cover: tools/lobby-cover.webp (柚子水豚舉卡、龍裝水豚在桌邊)
    await sharp(join(work, 'tools/lobby-cover.webp')).resize(960, 640, { fit: 'cover' }).webp({ quality: 85 })
        .toFile(join(base, 'lobby/cover-dungeon.webp'));
}

// 2. the room server and the rules it shares with the game
const src = join(hub, 'src/dungeon');
await rm(src, { recursive: true, force: true });
await mkdir(join(src, 'server'), { recursive: true });
await mkdir(join(src, 'assets/scripts'), { recursive: true });
for (const f of ['DungeonRoom.ts', 'hub.ts']) await cp(join(work, 'server', f), join(src, 'server', f));
for (const f of ['GameData.ts', 'DungeonRules.ts']) await cp(join(work, 'assets/scripts', f), join(src, 'assets/scripts', f));
await writeFile(join(src, 'README.md'), '這個資料夾由職場地下城專案的 `tools/sync-hub.mjs` 產生，請在那邊修改再同步，不要直接改這裡。\n');

// 3. wiring (each step only once)
const patch = async (file, check, change) => {
    const path = join(hub, file);
    let text = await readFile(path, 'utf8');
    if (text.includes(check)) return;
    const next = change(text);
    if (next === text) throw new Error('Could not patch ' + file);
    await writeFile(path, next);
    console.log('patched', file);
};
await patch('src/worker.mjs', './dungeon/server/hub.ts', t => t
    .replace("import { hostedRoute } from './hosted-routes.mjs';",
        "import { hostedRoute } from './hosted-routes.mjs';\nimport { dungeonRoute, DUNGEON_PREFIX } from './dungeon/server/hub.ts';\nexport { DungeonRoom } from './dungeon/server/hub.ts';")
    .replace("            if (pathname.startsWith('/api/reverse-island/')) {",
        "            if (pathname.startsWith(DUNGEON_PREFIX)) return await dungeonRoute(request, env, { listRooms, registerRoom });\n            if (pathname.startsWith('/api/reverse-island/')) {"));
await patch('wrangler.toml', 'DungeonRoom', t => t.trimEnd() +
    '\n\n# 職場地下城的房間（程式在 src/dungeon，由職場地下城專案的 tools/sync-hub.mjs 同步過來）。\n' +
    '[[durable_objects.bindings]]\nname = "DUNGEON_ROOMS"\nclass_name = "DungeonRoom"\n\n[[migrations]]\ntag = "v6"\nnew_sqlite_classes = ["DungeonRoom"]\n');
for (const base of targets) {
    const rel = base === join(hub, 'static') ? 'static' : 'build/cloudflare';
    await patch(rel + '/lobby/rooms.js', "key: 'dungeon'", t => t.replace(
        "  { key: 'intel',",
        "  { key: 'dungeon', name: '職場地下城', api: '/api/capybara-dungeon/rooms', path: '/capybara-dungeon/', link: true, tint: '#f2a03a' },\n  { key: 'intel',"));
    await patch(rel + '/index.html', '跟朋友開房，或先和電腦練習。蓋牌', t => t.replace(
        '和電腦水豚一起闖地下城。蓋牌宣告、質疑對手，合力打倒職場怪獸拿分數。',
        '跟朋友開房，或先和電腦練習。蓋牌宣告、質疑對手，合力打倒職場怪獸拿分數。'));
}
console.log('synced into', hub);
