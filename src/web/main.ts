/** v0.1 單檔 HTML 外殼：在瀏覽器以 file:// 開啟即可使用 */
import { App } from '../ui/app';
import type { Host, OpenedFile, SaveItem } from '../ui/host';
import { uniqueFileName } from '../core/fileName';

function pickFiles(): Promise<OpenedFile[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.msg,application/vnd.ms-outlook';
    input.multiple = true;
    input.addEventListener('change', async () => {
      const files = Array.from(input.files ?? []);
      const out: OpenedFile[] = [];
      for (const f of files) out.push({ name: f.name, data: await f.arrayBuffer() });
      resolve(out);
    });
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}

function download(item: SaveItem): void {
  // blob: URL 為本機記憶體，不涉及網路；下載後立即撤銷
  const blob = new Blob([item.data as BlobPart], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = item.fileName;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

type DirHandle = {
  getFileHandle(name: string, opts: { create: boolean }): Promise<{
    createWritable(): Promise<{ write(d: BlobPart): Promise<void>; close(): Promise<void> }>;
  }>;
  values(): AsyncIterable<{ name: string }>;
};

async function saveAll(items: SaveItem[]): Promise<number | null> {
  const picker = (window as unknown as { showDirectoryPicker?: (o?: object) => Promise<DirHandle> }).showDirectoryPicker;
  if (picker) {
    let dir: DirHandle;
    try {
      dir = await picker({ mode: 'readwrite' });
    } catch {
      return null; // 使用者取消
    }
    const taken = new Set<string>();
    for await (const entry of dir.values()) taken.add(entry.name.normalize('NFC').toLowerCase());
    for (const item of items) {
      const name = uniqueFileName(item.fileName, taken);
      const fh = await dir.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(item.data as BlobPart);
      await w.close();
    }
    return items.length;
  }
  // 不支援選擇資料夾的瀏覽器：逐一下載到預設下載資料夾
  for (const item of items) {
    download(item);
    await new Promise((r) => setTimeout(r, 250));
  }
  return items.length;
}

const host: Host = {
  kind: 'web',
  pickFiles,
  async saveAttachment(item) {
    download(item);
    return true;
  },
  saveAllAttachments: saveAll,
};

// 不允許被其他網站以 iframe 嵌入（meta CSP 無法設定 frame-ancestors，GitHub Pages 也不能自訂標頭）
if (window.top !== window.self) {
  document.getElementById('app')!.textContent = '為了安全，MSG Viewer 不能在其他網頁中開啟。請直接開啟此頁面。';
} else {
  new App(host, document.getElementById('app')!);
}
