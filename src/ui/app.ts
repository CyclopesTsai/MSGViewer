import { parseMsg, type LoadedMail } from '../core/parseMsg';
import { sanitizeHtml, type LinkInfo } from '../core/sanitizeHtml';
import { MsgParseError, type Attachment, type Recipient } from '../core/types';
import { formatSize, safeFileName } from '../core/fileName';
import { h, clear } from './dom';
import type { Host, OpenedFile, SaveItem } from './host';
import iconUrl from '../../build/icon-64.png';

/** 快捷鍵提示：Mac 顯示 ⌘O，其他平台（Windows 等）顯示 Ctrl+O */
const OPEN_SHORTCUT = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘O' : 'Ctrl+O';

const ENCODINGS: [string, string][] = [
  ['', '自動'],
  ['big5', '繁體中文（Big5）'],
  ['gbk', '簡體中文（GBK）'],
  ['gb18030', '簡體中文（GB18030）'],
  ['shift_jis', '日文（Shift_JIS）'],
  ['euc-kr', '韓文（EUC-KR）'],
  ['utf-8', 'UTF-8'],
  ['windows-1252', '西歐（Windows-1252）'],
];

interface Tab {
  id: number;
  fileName: string;
  /** 原始位元組，切換編碼時重新解析；關閉分頁即釋放 */
  data: ArrayBuffer;
  encoding: string;
  loaded: LoadedMail;
  view: 'text' | 'html';
  /** 由哪個分頁的附件開啟（內嵌信件） */
  parentId?: number;
}

const dateFormat = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatRecipient(r: Recipient): string {
  if (r.name && r.email) return `${r.name} <${r.email}>`;
  return r.name ?? r.email ?? '';
}

function errorMessage(e: unknown): string {
  if (e instanceof MsgParseError) return e.message;
  return '檔案已損毀或格式不正確，無法解析。';
}

export class App {
  private tabs: Tab[] = [];
  private activeId: number | null = null;
  private nextId = 1;

  private readonly root: HTMLElement;
  private readonly tabBar: HTMLElement;
  private readonly main: HTMLElement;
  private readonly toastBox: HTMLElement;
  private readonly dropOverlay: HTMLElement;

  constructor(
    private readonly host: Host,
    mount: HTMLElement,
  ) {
    this.root = mount;
    clear(this.root);

    const openBtn = h('button', { class: 'btn primary', onclick: () => void this.openViaPicker(), title: `開啟 .msg（${OPEN_SHORTCUT}）` }, '開啟…');
    this.tabBar = h('nav', { class: 'tabs', role: 'tablist', 'aria-label': '已開啟的信件' });
    const toolbar = h(
      'header',
      { class: 'toolbar' },
      h('div', { class: 'brand' }, h('img', { class: 'logo', src: iconUrl, alt: '', width: 22, height: 22 }), 'MSG Viewer'),
      openBtn,
      h('span', { class: 'offline-badge', title: '本程式不進行任何網路連線，信件內容不會離開這台電腦' }, '離線・本機處理'),
    );
    this.main = h('main', { class: 'main' });
    this.toastBox = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    this.dropOverlay = h('div', { class: 'drop-overlay', 'aria-hidden': 'true' }, h('div', {}, '放開以開啟 .msg 檔案'));
    this.root.append(toolbar, this.tabBar, this.main, this.toastBox, this.dropOverlay);

    this.installDragAndDrop();
    this.installKeyboard();
    host.onFilesOpened?.((files) => void this.openFiles(files));
    host.onMenuCommand?.((cmd) => {
      if (cmd === 'close-tab') this.closeActiveOrWindow();
      if (cmd === 'next-tab') this.cycleTab(1);
      if (cmd === 'prev-tab') this.cycleTab(-1);
    });
    this.render();
  }

  // ───────────── 開檔 ─────────────

  private async openViaPicker(): Promise<void> {
    const files = await this.host.pickFiles();
    await this.openFiles(files);
  }

  async openFiles(files: OpenedFile[]): Promise<void> {
    for (const f of files) {
      try {
        const loaded = parseMsg(f.data);
        this.addTab({ fileName: f.name, data: f.data, encoding: '', loaded });
      } catch (e) {
        this.toast(`無法開啟「${f.name}」：${errorMessage(e)}`, 'error');
      }
    }
  }

  private addTab(t: Omit<Tab, 'id' | 'view'>): void {
    // 有 HTML 內文時預設以 HTML 檢視（已清理、沙盒內顯示）；沒有則顯示純文字
    const tab: Tab = { ...t, id: this.nextId++, view: t.loaded.mail.bodyHtmlRaw !== undefined ? 'html' : 'text' };
    this.tabs.push(tab);
    this.activeId = tab.id;
    this.render();
  }

  private closeTab(id: number): void {
    const idx = this.tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    // 移除所有參照，讓信件資料可被 GC 回收
    this.tabs.splice(idx, 1);
    if (this.activeId === id) {
      const next = this.tabs[idx] ?? this.tabs[idx - 1];
      this.activeId = next ? next.id : null;
    }
    this.render();
  }

  private closeActiveOrWindow(): void {
    if (this.activeId !== null) this.closeTab(this.activeId);
    else this.host.closeWindow?.();
  }

  private cycleTab(delta: number): void {
    if (this.tabs.length < 2 || this.activeId === null) return;
    const idx = this.tabs.findIndex((t) => t.id === this.activeId);
    const next = this.tabs[(idx + delta + this.tabs.length) % this.tabs.length];
    this.activeId = next.id;
    this.render();
  }

  private installDragAndDrop(): void {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      this.dropOverlay.classList.add('visible');
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) this.dropOverlay.classList.remove('visible');
    });
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = hasFiles(e) ? 'copy' : 'none';
    });
    window.addEventListener('drop', async (e) => {
      // 一律攔截，避免瀏覽器／Electron 直接導覽到該檔案
      e.preventDefault();
      depth = 0;
      this.dropOverlay.classList.remove('visible');
      const list = Array.from(e.dataTransfer?.files ?? []);
      const files: OpenedFile[] = [];
      for (const f of list) {
        try {
          files.push({ name: f.name, data: await f.arrayBuffer() });
        } catch {
          this.toast(`無法讀取「${f.name}」`, 'error');
        }
      }
      await this.openFiles(files);
    });
  }

  private installKeyboard(): void {
    window.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void this.openViaPicker();
      }
    });
  }

  // ───────────── 繪製 ─────────────

  private get active(): Tab | undefined {
    return this.tabs.find((t) => t.id === this.activeId);
  }

  private render(): void {
    this.renderTabs();
    clear(this.main);
    const tab = this.active;
    if (!tab) {
      this.main.append(this.renderEmpty());
      document.title = 'MSG Viewer';
      return;
    }
    document.title = `${tab.loaded.mail.subject || '（無主旨）'} — MSG Viewer`;
    this.main.append(this.renderMessage(tab));
  }

  private renderTabs(): void {
    clear(this.tabBar);
    this.tabBar.hidden = this.tabs.length === 0;
    for (const t of this.tabs) {
      const selected = t.id === this.activeId;
      const label = t.loaded.mail.subject || t.fileName;
      const tabEl = h(
        'div',
        { class: `tab${selected ? ' active' : ''}`, role: 'tab', 'aria-selected': String(selected), title: t.fileName },
        h(
          'button',
          { class: 'tab-label', onclick: () => ((this.activeId = t.id), this.render()) },
          t.parentId ? '↳ ' : '',
          label,
        ),
        h('button', { class: 'tab-close', 'aria-label': `關閉「${label}」`, onclick: () => this.closeTab(t.id) }, '×'),
      );
      this.tabBar.append(tabEl);
      if (selected) requestAnimationFrame(() => tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    }
  }

  private renderEmpty(): HTMLElement {
    return h(
      'section',
      { class: 'empty' },
      h('img', { class: 'empty-icon', src: iconUrl, alt: '', width: 64, height: 64 }),
      h('h1', {}, '將 .msg 檔拖放到這裡'),
      h('p', {}, `或按「開啟…」（${OPEN_SHORTCUT}）選擇檔案，可同時開啟多封。`),
      h(
        'ul',
        { class: 'promises' },
        h('li', {}, '全程離線：不連網、無遙測、無自動更新'),
        h('li', {}, '遠端圖片與外部資源一律封鎖'),
        h('li', {}, '附件不會自動開啟，只能由你手動另存'),
      ),
    );
  }

  private renderMessage(tab: Tab): HTMLElement {
    const { mail } = tab.loaded;

    const rows: [string, string][] = [];
    const sender = formatRecipient(mail.sender);
    rows.push(['寄件者', sender || '（未知）']);
    if (mail.to.length) rows.push(['收件者', mail.to.map(formatRecipient).join('、')]);
    if (mail.cc.length) rows.push(['副本', mail.cc.map(formatRecipient).join('、')]);
    if (mail.bcc.length) rows.push(['密件副本', mail.bcc.map(formatRecipient).join('、')]);
    rows.push(['日期', mail.date ? dateFormat.format(new Date(mail.date)) : '（未知）']);

    const encodingSelect = h(
      'select',
      {
        'aria-label': '文字編碼',
        onchange: (e: Event) => this.changeEncoding(tab, (e.target as HTMLSelectElement).value),
      },
      ENCODINGS.map(([value, label]) => {
        const opt = h('option', { value }, label);
        if (value === tab.encoding) opt.selected = true;
        return opt;
      }),
    );

    const header = h(
      'section',
      { class: 'msg-header' },
      h('h1', { class: 'subject' }, mail.subject || '（無主旨）'),
      h(
        'dl',
        { class: 'fields' },
        rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
      ),
      h(
        'div',
        { class: 'msg-meta' },
        h('span', { class: 'filename', title: '檔案名稱' }, tab.fileName),
        h('label', { class: 'encoding' }, '文字編碼', encodingSelect),
      ),
      mail.warnings.length ? h('ul', { class: 'warnings' }, mail.warnings.map((w) => h('li', {}, w))) : null,
    );

    return h('article', { class: 'message' }, header, this.renderAttachments(tab), this.renderBody(tab));
  }

  private changeEncoding(tab: Tab, encoding: string): void {
    try {
      tab.loaded = parseMsg(tab.data, { ansiEncoding: encoding || undefined });
      tab.encoding = encoding;
    } catch (e) {
      this.toast(errorMessage(e), 'error');
    }
    this.render();
  }

  // ───────────── 附件 ─────────────

  private renderAttachments(tab: Tab): HTMLElement | null {
    const list = tab.loaded.mail.attachments;
    if (list.length === 0) return null;
    const regular = list.filter((a) => !a.isInline);
    const inline = list.filter((a) => a.isInline);
    const risky = list.filter((a) => a.risky).length;

    const row = (a: Attachment) =>
      h(
        'li',
        { class: `att${a.risky ? ' risky' : ''}` },
        h('span', { class: 'att-icon', 'aria-hidden': 'true' }, a.risky ? '⚠︎' : a.isEmbeddedMessage ? '✉︎' : '📄'),
        h(
          'div',
          { class: 'att-info' },
          h('div', { class: 'att-name' }, a.fileName),
          h(
            'div',
            { class: 'att-sub' },
            [formatSize(a.size), a.mimeType, a.isInline ? '內嵌於內文' : null].filter(Boolean).join(' · '),
          ),
          a.risky ? h('div', { class: 'att-warn' }, a.riskReason ?? '高風險檔案類型') : null,
        ),
        h(
          'div',
          { class: 'att-actions' },
          a.isEmbeddedMessage
            ? h('button', { class: 'btn', onclick: () => this.openEmbedded(tab, a) }, '檢視')
            : null,
          h('button', { class: `btn${a.risky ? ' danger' : ''}`, onclick: () => void this.saveOne(tab, a) }, '另存…'),
        ),
      );

    return h(
      'section',
      { class: 'attachments', 'aria-label': '附件' },
      h(
        'div',
        { class: 'section-head' },
        h('h2', {}, `附件（${list.length}）`),
        risky ? h('span', { class: 'risk-count' }, `${risky} 個高風險`) : null,
        h('button', { class: 'btn', onclick: () => void this.saveAll(tab) }, '全部另存…'),
      ),
      h('ul', { class: 'att-list' }, regular.map(row)),
      inline.length
        ? h(
            'details',
            { class: 'inline-atts' },
            h('summary', {}, `內嵌圖片等（${inline.length}）`),
            h('ul', { class: 'att-list' }, inline.map(row)),
          )
        : null,
    );
  }

  private openEmbedded(tab: Tab, a: Attachment): void {
    try {
      const content = tab.loaded.getAttachmentContent(a.index).content;
      const data = content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength) as ArrayBuffer;
      const loaded = parseMsg(data);
      this.addTab({ fileName: a.fileName, data, encoding: '', loaded, parentId: tab.id });
    } catch (e) {
      this.toast(`無法開啟內嵌信件：${errorMessage(e)}`, 'error');
    }
  }

  private async saveOne(tab: Tab, a: Attachment): Promise<void> {
    const name = safeFileName(a.fileName);
    const ok = await this.confirm({
      title: '另存附件',
      danger: a.risky,
      body: [
        h('p', { class: 'confirm-file' }, h('strong', {}, name), h('span', {}, `（${formatSize(a.size)}）`)),
        a.risky
          ? h(
              'p',
              { class: 'confirm-warn' },
              `⚠︎ ${a.riskReason ?? '高風險檔案類型'}。此類檔案可能含有惡意程式，除非確定來源可信，否則請勿開啟。`,
            )
          : null,
        h('p', { class: 'muted' }, '檔案只會寫入你接下來選擇的位置，不會自動開啟。'),
      ],
      confirmText: a.risky ? '我了解風險，仍要另存…' : '另存…',
    });
    if (!ok) return;
    let item: SaveItem;
    try {
      item = { fileName: name, data: tab.loaded.getAttachmentContent(a.index).content };
    } catch {
      this.toast('無法取出附件內容。', 'error');
      return;
    }
    try {
      if (await this.host.saveAttachment(item)) this.toast(`已另存「${name}」`);
    } catch {
      this.toast('另存失敗。', 'error');
    }
  }

  private async saveAll(tab: Tab): Promise<void> {
    const list = tab.loaded.mail.attachments;
    const total = list.reduce((s, a) => s + a.size, 0);
    const risky = list.filter((a) => a.risky);
    const ok = await this.confirm({
      title: `全部另存（${list.length} 個檔案，共 ${formatSize(total)}）`,
      danger: risky.length > 0,
      body: [
        h(
          'ul',
          { class: 'confirm-list' },
          list.map((a) =>
            h(
              'li',
              { class: a.risky ? 'risky' : '' },
              h('span', {}, `${a.risky ? '⚠︎ ' : ''}${safeFileName(a.fileName)}`),
              h('span', { class: 'muted' }, formatSize(a.size)),
            ),
          ),
        ),
        risky.length
          ? h('p', { class: 'confirm-warn' }, `⚠︎ 其中 ${risky.length} 個為高風險檔案，可能含有惡意程式。`)
          : null,
        h('p', { class: 'muted' }, '接下來請選擇要存放的資料夾；同名檔案不會被覆寫。'),
      ],
      confirmText: risky.length ? '我了解風險，選擇資料夾…' : '選擇資料夾…',
    });
    if (!ok) return;
    let items: SaveItem[];
    try {
      items = list.map((a) => ({ fileName: safeFileName(a.fileName), data: tab.loaded.getAttachmentContent(a.index).content }));
    } catch {
      this.toast('無法取出附件內容。', 'error');
      return;
    }
    try {
      const n = await this.host.saveAllAttachments(items);
      if (n !== null) this.toast(`已另存 ${n} 個檔案`);
    } catch {
      this.toast('另存失敗。', 'error');
    }
  }

  // ───────────── 內文 ─────────────

  private renderBody(tab: Tab): HTMLElement {
    const { mail } = tab.loaded;
    const hasHtml = mail.bodyHtmlRaw !== undefined;
    if (!hasHtml) tab.view = 'text';

    const switcher = hasHtml
      ? h(
          'div',
          { class: 'segmented', role: 'group', 'aria-label': '內文格式' },
          h(
            'button',
            { class: tab.view === 'text' ? 'on' : '', 'aria-pressed': String(tab.view === 'text'), onclick: () => this.setView(tab, 'text') },
            '純文字',
          ),
          h(
            'button',
            { class: tab.view === 'html' ? 'on' : '', 'aria-pressed': String(tab.view === 'html'), onclick: () => this.setView(tab, 'html') },
            'HTML 檢視',
          ),
        )
      : null;

    const section = h('section', { class: 'body' }, h('div', { class: 'section-head' }, h('h2', {}, '內文'), switcher));

    if (tab.view === 'html' && mail.bodyHtmlRaw !== undefined) {
      const result = sanitizeHtml(mail.bodyHtmlRaw, { resolveCid: tab.loaded.resolveCid });
      if (result.blockedResources > 0) {
        section.append(
          h('p', { class: 'notice' }, `🛡 已封鎖 ${result.blockedResources} 個外部資源（遠端圖片、樣式、字型或追蹤像素）。`),
        );
      }
      const links = this.renderLinks(result.links);
      if (links) section.append(links);
      const frame = h('iframe', {
        class: 'html-frame',
        title: '信件 HTML 內文',
        sandbox: '', // 不給 allow-scripts / allow-same-origin / allow-popups / allow-top-navigation
        referrerpolicy: 'no-referrer',
        loading: 'eager',
      });
      frame.srcdoc = result.html;
      section.append(frame);
    } else {
      const text = mail.bodyText.trim() ? mail.bodyText : '（沒有內文）';
      section.append(h('pre', { class: 'text-body', tabindex: '0' }, text));
    }
    return section;
  }

  private setView(tab: Tab, view: 'text' | 'html'): void {
    tab.view = view;
    this.render();
  }

  private renderLinks(links: LinkInfo[]): HTMLElement | null {
    if (links.length === 0) return null;
    return h(
      'details',
      { class: 'links' },
      h('summary', {}, `信件中的連結（${links.length}）— 已停用，可複製網址`),
      h(
        'ul',
        {},
        links.map((l) =>
          h(
            'li',
            {},
            h('div', { class: 'link-text' }, l.text || '（無文字）'),
            h('code', { class: 'link-url' }, l.url),
            h('button', { class: 'btn small', onclick: () => void this.copy(l.url) }, '複製網址'),
          ),
        ),
      ),
    );
  }

  private async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.toast('已複製網址');
    } catch {
      this.toast('無法存取剪貼簿', 'error');
    }
  }

  // ───────────── 共用元件 ─────────────

  private confirm(opts: { title: string; body: (Node | null)[]; confirmText: string; danger?: boolean }): Promise<boolean> {
    return new Promise((resolve) => {
      const dialog = h('dialog', { class: `dialog${opts.danger ? ' danger' : ''}` });
      const finish = (v: boolean) => {
        dialog.close();
        dialog.remove();
        resolve(v);
      };
      const okBtn = h('button', { class: `btn ${opts.danger ? 'danger' : 'primary'}`, onclick: () => finish(true) }, opts.confirmText);
      const cancelBtn = h('button', { class: 'btn', onclick: () => finish(false) }, '取消');
      dialog.append(
        h('h2', {}, opts.title),
        ...opts.body.filter((n): n is Node => n !== null),
        h('div', { class: 'dialog-actions' }, cancelBtn, okBtn),
      );
      dialog.addEventListener('cancel', (e) => {
        e.preventDefault();
        finish(false);
      });
      document.body.append(dialog);
      dialog.showModal();
      // 高風險時預設焦點放在「取消」
      (opts.danger ? cancelBtn : okBtn).focus();
    });
  }

  toast(message: string, kind: 'info' | 'error' = 'info'): void {
    const el = h('div', { class: `toast ${kind}` }, message);
    this.toastBox.append(el);
    setTimeout(() => el.remove(), kind === 'error' ? 6000 : 2500);
  }
}
