/**
 * Electron 主程序（SPEC §7）。
 *
 * 安全重點：
 * - 視窗一律 sandbox + contextIsolation，無 Node 整合
 * - 使用記憶體內 session（不落地快取／儲存），拒絕所有權限要求
 * - 只允許 app:// 自家資源與 data:；http/https/ws/wss/ftp/file 一律取消
 * - 禁止開新視窗、導覽離開 app://viewer/、下載、webview
 * - 不使用 crashReporter、autoUpdater，不寫任何日誌
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type Session } from 'electron';
import { readFile, writeFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { safeFileName, uniqueFileName } from '../core/fileName';

declare const __APP_CSP__: string;

const SCHEME = 'app';
const ORIGIN = `${SCHEME}://viewer`;
const START_URL = `${ORIGIN}/index.html`;
const PARTITION = 'msg-viewer'; // 無 "persist:" 前綴 → 純記憶體 session
const RENDERER_DIR = path.join(__dirname, 'renderer');
const MAX_FILE_BYTES = 1024 * 1024 * 1024; // 1 GB
const ALLOWED_PROTOCOLS = new Set([`${SCHEME}:`, 'data:', 'devtools:']);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false } },
]);

app.enableSandbox();
// 減少 Chromium 背景連線的機會（即使發生也會被 webRequest 擋下）
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch('dns-prefetch-disable');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

if (!app.requestSingleInstanceLock()) app.quit();

// ───────────── Session 與網路封鎖 ─────────────

function hardenSession(ses: Session): void {
  ses.protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'viewer' || request.method !== 'GET') return new Response(null, { status: 404 });
    const rel = path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    const file = path.join(RENDERER_DIR, rel);
    if (!file.startsWith(RENDERER_DIR + path.sep)) return new Response(null, { status: 404 });
    const type = MIME[path.extname(file)];
    if (!type) return new Response(null, { status: 404 });
    try {
      const body = await readFile(file);
      return new Response(body, {
        headers: {
          'content-type': type,
          'content-security-policy': __APP_CSP__,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'cross-origin-opener-policy': 'same-origin',
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });

  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    let allowed = false;
    try {
      allowed = ALLOWED_PROTOCOLS.has(new URL(details.url).protocol);
    } catch {
      allowed = false;
    }
    callback({ cancel: !allowed });
  });

  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write');
  });
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
  ses.setDevicePermissionHandler(() => false);
  ses.setSpellCheckerEnabled(false);
  ses.on('will-download', (event) => event.preventDefault());
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${ORIGIN}/`)) event.preventDefault();
  });
  contents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) {
      if (!details.url.startsWith(`${ORIGIN}/`)) details.preventDefault();
    } else if (details.url !== 'about:srcdoc') {
      // 信件 iframe 只能是 srcdoc，不得導覽到任何網址
      details.preventDefault();
    }
  });
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

// ───────────── 視窗 ─────────────

const readyWindows = new WeakSet<BrowserWindow>();
const pendingPaths: string[] = [];

function createWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: 1100,
    height: 820,
    minWidth: 560,
    minHeight: 400,
    title: 'MSG Viewer',
    show: false,
    backgroundColor: '#f5f5f7',
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      partition: PARTITION,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      devTools: !app.isPackaged,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.once('did-finish-load', () => {
    readyWindows.add(win);
    flushPending(win);
  });
  void win.loadURL(START_URL);
  return win;
}

function targetWindow(): BrowserWindow {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? createWindow();
}

interface OpenedFilePayload {
  name: string;
  data: Uint8Array;
}

async function readFiles(paths: string[]): Promise<OpenedFilePayload[]> {
  const out: OpenedFilePayload[] = [];
  for (const p of paths) {
    try {
      const st = await stat(p);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      out.push({ name: path.basename(p), data: new Uint8Array(await readFile(p)) });
    } catch {
      /* 無法讀取的檔案略過 */
    }
  }
  return out;
}

async function openPaths(paths: string[]): Promise<void> {
  if (!app.isReady()) {
    pendingPaths.push(...paths);
    return;
  }
  const win = targetWindow();
  if (!readyWindows.has(win)) {
    pendingPaths.push(...paths);
    return;
  }
  const files = await readFiles(paths);
  if (files.length) win.webContents.send('files-opened', files);
  if (win.isMinimized()) win.restore();
  win.focus();
}

function flushPending(win: BrowserWindow): void {
  if (pendingPaths.length === 0) return;
  const paths = pendingPaths.splice(0);
  void readFiles(paths).then((files) => {
    if (files.length) win.webContents.send('files-opened', files);
  });
}

async function showOpenDialog(win: BrowserWindow): Promise<OpenedFilePayload[]> {
  const result = await dialog.showOpenDialog(win, {
    title: '開啟 Outlook 信件',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Outlook 信件 (.msg)', extensions: ['msg'] },
      { name: '所有檔案', extensions: ['*'] },
    ],
  });
  if (result.canceled) return [];
  return readFiles(result.filePaths);
}

// ───────────── 另存檔案 ─────────────

/**
 * 寫出附件。Windows 另外加上「來自網際網路」標記（Mark of the Web，
 * NTFS 的 Zone.Identifier 資料流，ZoneId=3），開啟時 SmartScreen／Office
 * 會照網路下載的檔案處理（受保護的檢視），作用同 macOS 的隔離屬性
 * （Info.plist 的 LSFileQuarantineEnabled）。不支援資料流的磁碟（FAT32、
 * 網路磁碟）寫不進標記時略過，不影響存檔本身。
 */
async function writeAttachment(file: string, data: Uint8Array, flag: 'w' | 'wx'): Promise<void> {
  await writeFile(file, data, { flag });
  if (process.platform === 'win32') {
    await writeFile(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n').catch(() => {});
  }
}

// ───────────── IPC（僅三個 invoke 通道）─────────────

function senderWindow(event: IpcMainInvokeEvent): BrowserWindow {
  const url = event.senderFrame?.url ?? '';
  if (!url.startsWith(`${ORIGIN}/`)) throw new Error('forbidden');
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) throw new Error('no window');
  return win;
}

function asBytes(v: unknown): Uint8Array {
  if (v instanceof Uint8Array) return v;
  throw new TypeError('invalid data');
}

function registerIpc(): void {
  ipcMain.handle('open-file', async (event) => showOpenDialog(senderWindow(event)));

  ipcMain.handle('save-attachment', async (event, fileName: unknown, data: unknown) => {
    const win = senderWindow(event);
    if (typeof fileName !== 'string') throw new TypeError('invalid name');
    const bytes = asBytes(data);
    const name = safeFileName(fileName);
    const result = await dialog.showSaveDialog(win, {
      title: '另存附件',
      defaultPath: path.join(app.getPath('downloads'), name),
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (result.canceled || !result.filePath) return false;
    await writeAttachment(result.filePath, bytes, 'w');
    return true;
  });

  ipcMain.handle('save-all-attachments', async (event, items: unknown) => {
    const win = senderWindow(event);
    if (!Array.isArray(items) || items.length === 0 || items.length > 1000) throw new TypeError('invalid items');
    const files = items.map((it) => {
      if (!it || typeof it.fileName !== 'string') throw new TypeError('invalid item');
      return { fileName: safeFileName(it.fileName), data: asBytes(it.data) };
    });
    const result = await dialog.showOpenDialog(win, {
      title: '選擇存放附件的資料夾',
      buttonLabel: '儲存到這裡',
      defaultPath: app.getPath('downloads'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const dir = result.filePaths[0];
    const taken = new Set((await readdir(dir)).map((n) => n.normalize('NFC').toLowerCase()));
    let saved = 0;
    for (const f of files) {
      const name = uniqueFileName(f.fileName, taken);
      // 'wx'：檔案已存在就失敗，絕不覆寫
      await writeAttachment(path.join(dir, name), f.data, 'wx');
      saved++;
    }
    return saved;
  });
}

// ───────────── 選單 ─────────────

function sendMenu(command: string): void {
  BrowserWindow.getFocusedWindow()?.webContents.send('menu-command', command);
}

function buildMenu(): void {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const, label: `關於 ${app.name}` },
              { type: 'separator' as const },
              { role: 'hide' as const, label: `隱藏 ${app.name}` },
              { role: 'hideOthers' as const, label: '隱藏其他' },
              { role: 'unhide' as const, label: '顯示全部' },
              { type: 'separator' as const },
              { role: 'quit' as const, label: `結束 ${app.name}` },
            ],
          },
        ]
      : []),
    {
      label: '檔案',
      submenu: [
        {
          label: '開啟…',
          accelerator: 'CmdOrCtrl+O',
          click: async () => {
            const win = targetWindow();
            const files = await showOpenDialog(win);
            if (files.length) win.webContents.send('files-opened', files);
          },
        },
        { label: '新視窗', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
        { type: 'separator' },
        { label: '關閉分頁', accelerator: 'CmdOrCtrl+W', click: () => sendMenu('close-tab') },
        { label: '關閉視窗', accelerator: 'Shift+CmdOrCtrl+W', role: 'close' },
        // Windows：沒有 App 選單，「結束」放在檔案選單
        ...(isMac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const, label: '結束' }]),
      ],
    },
    {
      label: '編輯',
      submenu: [
        { role: 'copy', label: '拷貝' },
        { role: 'selectAll', label: '全選' },
      ],
    },
    {
      label: '顯示方式',
      submenu: [
        { label: '下一個分頁', accelerator: 'Ctrl+Tab', click: () => sendMenu('next-tab') },
        { label: '上一個分頁', accelerator: 'Ctrl+Shift+Tab', click: () => sendMenu('prev-tab') },
        { type: 'separator' },
        { role: 'resetZoom', label: '實際大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '縮小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全螢幕' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const, label: '開發者工具' }]),
      ],
    },
    { role: 'windowMenu', label: '視窗' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ───────────── 生命週期 ─────────────

// macOS：Finder「打開方式」或拖到 Dock 圖示
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  void openPaths([filePath]);
});

app.on('second-instance', (_event, argv) => {
  const paths = argv.slice(1).filter((a) => /\.msg$/i.test(a));
  if (paths.length) void openPaths(paths);
  else targetWindow().focus();
});

app.whenReady().then(() => {
  hardenSession(session.fromPartition(PARTITION));
  registerIpc();
  buildMenu();
  // Windows/Linux 由命令列帶入檔案（macOS 走 open-file）
  if (process.platform !== 'darwin') {
    pendingPaths.push(...process.argv.slice(1).filter((a) => /\.msg$/i.test(a)));
  }
  createWindow();
});

// 關閉最後一個視窗（左上角紅色按鈕、⌘W、⇧⌘W）即完全結束 App，macOS 也一樣：
// 不在背景常駐，關閉後信件資料也隨程序一併釋放。
app.on('window-all-closed', () => {
  app.quit();
});
