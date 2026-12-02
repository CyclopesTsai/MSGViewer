/** v1.0 Electron 外殼（renderer，sandbox 內執行） */
import { App } from '../../ui/app';
import type { Host, OpenedFile } from '../../ui/host';

interface FilePayload {
  name: string;
  data: Uint8Array;
}

interface Bridge {
  platform: string;
  openFile(): Promise<FilePayload[]>;
  saveAttachment(fileName: string, data: Uint8Array): Promise<boolean>;
  saveAllAttachments(items: { fileName: string; data: Uint8Array }[]): Promise<number | null>;
  onFilesOpened(cb: (files: FilePayload[]) => void): void;
  onMenuCommand(cb: (command: string) => void): void;
}

const bridge = (window as unknown as { msgViewer: Bridge }).msgViewer;

const toOpened = (files: FilePayload[]): OpenedFile[] =>
  files.map((f) => ({
    name: f.name,
    data: f.data.buffer.slice(f.data.byteOffset, f.data.byteOffset + f.data.byteLength) as ArrayBuffer,
  }));

const host: Host = {
  kind: 'electron',
  pickFiles: async () => toOpened(await bridge.openFile()),
  saveAttachment: (item) => bridge.saveAttachment(item.fileName, item.data),
  saveAllAttachments: (items) => bridge.saveAllAttachments(items),
  onFilesOpened: (cb) => bridge.onFilesOpened((files) => cb(toOpened(files))),
  onMenuCommand: (cb) => bridge.onMenuCommand(cb),
  closeWindow: () => window.close(),
};

if (bridge.platform === 'darwin') document.documentElement.classList.add('electron-mac');
new App(host, document.getElementById('app')!);
