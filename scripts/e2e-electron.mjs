// Electron 端對端煙霧測試（開發用，不打包進 App）
//
//   npm run e2e
//
// 1. 以 --remote-debugging-port 啟動未打包的 App（只監聽 127.0.0.1）
// 2. 透過 CDP 把 test/fixtures/*.msg 以模擬拖放的方式載入
// 3. 檢查畫面、HTML 檢視的清理結果
// 4. 驗證對外請求被擋下（fetch、圖片、頁面導覽）
// 5. 確認 App 的所有程序沒有任何對外 TCP/UDP 連線（macOS：lsof；Windows：netstat）
// 6. 關閉視窗後 App 結束，且 userData／暫存目錄沒有信件內容殘留
//
// macOS 與 Windows 都可執行（CI 兩個平台都會跑）。
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, readdirSync, existsSync, statSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const electronBin = require('electron');
const PORT = 9333;
const isWin = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (cond, label) => {
  console.log(`${cond ? '✓' : '✗'} ${label}`);
  if (!cond) failures++;
};

// 可指定已打包的 App：
//   node scripts/e2e-electron.mjs "release/0.1.0/mac-arm64/MSG Viewer.app"
//   node scripts/e2e-electron.mjs "release/0.1.0/win-unpacked/MSG Viewer.exe"
//   node scripts/e2e-electron.mjs --packaged   # 自動找 release/<版本>/ 中符合本機平台的 App
function findPackagedApp() {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const app = isWin
    ? join(root, 'release', version, 'win-unpacked', 'MSG Viewer.exe')
    : join(root, 'release', version, process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'MSG Viewer.app');
  if (!existsSync(app)) throw new Error(`找不到 ${app}，請先執行 ${isWin ? 'npm run dist:win' : 'npm run dist'}`);
  return app;
}
const appArg = process.argv[2] === '--packaged' ? findPackagedApp() : process.argv[2];
// macOS 的 .app 是資料夾，執行檔在 Contents/MacOS/ 裡；Windows 直接執行 .exe
const bin = !appArg ? electronBin : /\.app$/.test(appArg) ? join(appArg, 'Contents/MacOS', basename(appArg, '.app')) : appArg;
const args = appArg ? [] : ['.'];
// 獨立的 userData：不和使用者正在執行的 App 搶單一執行個體鎖，也方便檢查殘留
const userDataDir = mkdtempSync(join(tmpdir(), 'msgviewer-e2e-'));
const child = spawn(bin, [...args, `--user-data-dir=${userDataDir}`, `--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1'], {
  cwd: root,
  stdio: ['ignore', 'ignore', 'pipe'],
  env: { ...process.env, ELECTRON_ENABLE_LOGGING: '0' },
});
let stderr = '';
child.stderr.on('data', (d) => (stderr += d));

async function findPage() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.url.startsWith('app://viewer/'));
      if (page) return page;
    } catch {
      /* 尚未啟動 */
    }
    await sleep(250);
  }
  throw new Error('找不到 App 視窗');
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method) events.push(msg);
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const n = ++id;
      pending.set(n, resolve);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const evaluate = async (expression) => {
    // userGesture：模擬使用者點擊（剪貼簿等 API 需要）
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
    return r.result?.result?.value;
  };
  return new Promise((resolve) => (ws.onopen = () => resolve({ ws, send, evaluate, events })));
}

/** App 主程序與其所有子程序（renderer、GPU、utility…）的 PID */
function descendants(pid) {
  if (isWin) {
    const ps = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'],
      { encoding: 'utf8' },
    );
    const children = new Map();
    for (const line of ps.split(/\r?\n/)) {
      const [p, parent] = line.trim().split(/\s+/).map(Number);
      if (!p) continue;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(p);
    }
    const out = [];
    const queue = [pid];
    while (queue.length) {
      const p = queue.shift();
      if (out.includes(p)) continue;
      out.push(p);
      queue.push(...(children.get(p) ?? []));
    }
    return out;
  }
  const out = [pid];
  try {
    const kids = execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    for (const k of kids) out.push(...descendants(Number(k)));
  } catch {
    /* 沒有子程序 */
  }
  return out;
}

/** 這些程序開著的 socket 中，不是只連本機（127.0.0.1／::1）的那些 */
function externalSockets(pids) {
  if (isWin) {
    // netstat -ano：「協定 本機位址 外部位址 [狀態] PID」，UDP 沒有狀態欄
    const loopback = (a) => /^(127\.\d+\.\d+\.\d+|\[::1\]):\d+$/.test(a);
    const wildcard = (a) => /^(0\.0\.0\.0:0|\[::\]:0|\*:\*)$/.test(a);
    const pidSet = new Set(pids.map(String));
    return execFileSync('netstat', ['-ano'], { encoding: 'utf8' })
      .split(/\r?\n/)
      .map((l) => l.trim().split(/\s+/))
      .filter((f) => /^(TCP|UDP)$/.test(f[0]) && pidSet.has(f[f.length - 1]))
      .filter((f) => !(loopback(f[1]) && (loopback(f[2]) || wildcard(f[2]))))
      .map((f) => f.join(' '));
  }
  let lsof = '';
  try {
    lsof = execFileSync('lsof', ['-nP', '-a', '-p', pids.join(','), '-i'], { encoding: 'utf8' });
  } catch {
    lsof = '';
  }
  return lsof
    .split('\n')
    .slice(1)
    .filter(Boolean)
    .filter((l) => !/127\.0\.0\.1|\[::1\]|localhost/.test(l));
}

try {
  const page = await findPage();
  const { send, evaluate, events } = await connect(page.webSocketDebuggerUrl);
  await send('Network.enable');
  await send('Log.enable');
  await sleep(500);

  // ── 載入測試信件 ──
  const fixtures = ['basic.msg', 'remote-content.msg', 'nested.msg', 'big5-ansi.msg', 'rtf-only.msg', 'corrupt.msg'];
  for (const name of fixtures) {
    const b64 = readFileSync(join(root, 'test/fixtures', name)).toString('base64');
    await evaluate(`(() => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], ${JSON.stringify(name)}));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    })()`);
    await sleep(150);
  }
  await sleep(300);

  const tabs = await evaluate(`[...document.querySelectorAll('.tab-label')].map(b => b.textContent)`);
  check(tabs.length === 5, `開啟 5 封信（損毀檔不開分頁）：${tabs.join(' | ')}`);
  check(tabs.includes('季度報告：機密'), 'Big5 主旨正確解碼');
  const toast = await evaluate(`document.querySelector('.toast.error')?.textContent ?? ''`);
  check(toast.includes('corrupt.msg'), `損毀檔顯示錯誤：${toast}`);

  // ── 預設檢視：有 HTML 內文時為 HTML，沒有時為純文字 ──
  const defaultView = await evaluate(`(() => {
    const view = () => ({ html: !!document.querySelector('iframe.html-frame'), text: !!document.querySelector('pre.text-body') });
    const pick = (s) => [...document.querySelectorAll('.tab-label')].find(b => b.textContent.includes(s)).click();
    pick('第三季'); const withHtml = view();
    pick('季度報告'); const withoutHtml = view();
    return { withHtml, withoutHtml };
  })()`);
  check(defaultView.withHtml.html && !defaultView.withHtml.text, '有 HTML 內文的信預設為 HTML 檢視');
  check(defaultView.withoutHtml.text && !defaultView.withoutHtml.html, '沒有 HTML 內文的信顯示純文字');

  // ── 安全測試信：切到 HTML 檢視 ──
  await evaluate(`[...document.querySelectorAll('.tab-label')].find(b => b.textContent.includes('安全測試')).click()`);
  await sleep(100);
  await evaluate(`[...document.querySelectorAll('.segmented button')].find(b => b.textContent.includes('HTML')).click()`);
  await sleep(800);
  const frame = await evaluate(`(() => {
    const f = document.querySelector('iframe.html-frame');
    return { sandbox: f.getAttribute('sandbox'), srcdoc: f.srcdoc, notice: document.querySelector('.notice')?.textContent };
  })()`);
  check(frame.sandbox === '', 'iframe sandbox 無任何 allow-*');
  check(!/evil\.example\.test/.test(frame.srcdoc.replace(/title="[^"]*"/g, '')), '清理後的 HTML 不含遠端主機');
  check(/已封鎖 \d+ 個外部資源/.test(frame.notice ?? ''), `顯示封鎖提示：${frame.notice}`);

  // ── basic：cid 圖片 ──
  await evaluate(`[...document.querySelectorAll('.tab-label')].find(b => b.textContent.includes('第三季')).click()`);
  await sleep(100);
  await evaluate(`[...document.querySelectorAll('.segmented button')].find(b => b.textContent.includes('HTML')).click()`);
  await sleep(500);
  const basicDoc = await evaluate(`document.querySelector('iframe.html-frame').srcdoc`);
  check(basicDoc.includes('src="data:image/png;base64,'), 'cid 內嵌圖片轉為 data URI');

  mkdirSync(join(root, 'dist/e2e'), { recursive: true });
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(root, 'dist/e2e/basic-html.png'), Buffer.from(shot.result.data, 'base64'));

  // ── 「複製網址」所需的剪貼簿寫入權限 ──
  await send('Page.bringToFront');
  await evaluate(`window.focus()`);
  const clip = await evaluate(`navigator.clipboard.writeText('msgviewer-e2e').then(() => 'ok', e => e.name + ': ' + e.message)`);
  check(clip === 'ok', `剪貼簿寫入可用（${clip}）`);

  // ── 主動嘗試連網，全部應被擋下 ──
  const fetchResult = await evaluate(`fetch('https://blocked.example.invalid/x').then(() => 'ok', e => 'blocked:' + e.name)`);
  check(fetchResult.startsWith('blocked'), `fetch() 被擋下（${fetchResult}）`);
  const imgResult = await evaluate(`new Promise(r => { const i = new Image(); i.onload = () => r('loaded'); i.onerror = () => r('blocked'); i.src = 'https://blocked.example.invalid/p.png'; setTimeout(() => r('timeout'), 3000); })`);
  check(imgResult === 'blocked', `遠端圖片被擋下（${imgResult}）`);

  const externalRequests = events
    .filter((e) => e.method === 'Network.requestWillBeSent')
    .map((e) => e.params.request.url)
    .filter((u) => /^(https?|wss?|ftp):/i.test(u) && !u.includes('blocked.example.invalid'));
  check(externalRequests.length === 0, `頁面沒有其他對外請求${externalRequests.length ? '：' + externalRequests.join(', ') : ''}`);

  // ── 網路層（webRequest）：即使繞過 CSP 直接導覽也會被取消 ──
  const nav = await send('Page.navigate', { url: 'https://blocked.example.invalid/' });
  const navErr = nav.result?.errorText ?? '';
  check(/ERR_BLOCKED_BY_CLIENT|ERR_ABORTED/.test(navErr), `主框架導覽到 https 被擋下（${navErr || '無錯誤'}）`);

  // ── 系統層：App 的所有程序沒有對外連線 ──
  const pids = descendants(child.pid);
  const external = externalSockets(pids);
  check(
    external.length === 0,
    `${isWin ? 'netstat' : 'lsof'}：${pids.length} 個程序都沒有對外網路連線${external.length ? '\n' + external.join('\n') : ''}`,
  );

  // ── 關閉最後一個視窗 → App 完全結束（macOS 也不常駐） ──
  const exited = new Promise((resolve) => child.once('exit', () => resolve(true)));
  await evaluate(`setTimeout(() => window.close(), 50), true`).catch(() => {});
  const quit = await Promise.race([exited, sleep(10000).then(() => false)]);
  check(quit, '關閉最後一個視窗後 App 完全結束');
} catch (e) {
  console.error(e);
  failures++;
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill();
}

// ── S3：結束後磁碟上不得留有信件內容 ──
await sleep(1500);
function* walk(dir, depth = 0) {
  if (depth > 8) return;
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p, depth + 1);
    else if (e.isFile()) yield p;
  }
}
const needles = ['chen@example.test', '第三季財報', 'evil.example.test', '您好，這是', 'invoice.pdf.exe'].flatMap((n) => [
  Buffer.from(n, 'utf8'),
  Buffer.from(n, 'utf16le'),
]);
const appData = process.env.APPDATA ?? join(homedir(), 'AppData/Roaming');
const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData/Local');
const dirs = [
  userDataDir,
  ...(isWin
    ? [join(appData, 'msg-viewer'), join(appData, 'MSG Viewer'), join(localAppData, 'msg-viewer'), join(localAppData, 'MSG Viewer')]
    : [
        join(homedir(), 'Library/Application Support/msg-viewer'),
        join(homedir(), 'Library/Application Support/MSG Viewer'),
        join(homedir(), 'Library/Caches/local.msgviewer.app'),
      ]),
  tmpdir(),
].filter(existsSync);
const leaks = [];
for (const d of dirs) {
  for (const f of walk(d)) {
    try {
      if (statSync(f).size > 64 * 1024 * 1024) continue;
      const data = readFileSync(f);
      if (needles.some((n) => data.includes(n))) leaks.push(f);
    } catch {
      /* 無法讀取（權限或已刪除）略過 */
    }
  }
}
check(leaks.length === 0, `結束後 userData／暫存目錄無信件內容殘留${leaks.length ? '：\n' + leaks.join('\n') : ''}`);
// Windows 上子程序可能晚一點才釋放檔案，刪不掉就留給系統清暫存
try {
  rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
} catch {
  /* 留給系統清理暫存目錄 */
}

if (stderr.trim() && failures) console.error('--- electron stderr ---\n' + stderr.slice(-2000));
console.log(failures ? `\n${failures} 項失敗` : '\n全部通過');
process.exit(failures ? 1 : 0);
