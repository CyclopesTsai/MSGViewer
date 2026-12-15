/**
 * Preload：只暴露最小 API（SPEC §7）。
 * invoke：openFile、saveAttachment、saveAllAttachments
 * 事件：onFilesOpened（Finder／檔案總管開啟、選單 ⌘O／Ctrl+O）、onMenuCommand（關閉分頁等）
 * 不暴露 ipcRenderer 本身，也不把 IPC event 物件傳給頁面。
 */
import { contextBridge, ipcRenderer } from 'electron';

interface FilePayload {
  name: string;
  data: Uint8Array;
}

contextBridge.exposeInMainWorld('msgViewer', {
  platform: process.platform,
  openFile: (): Promise<FilePayload[]> => ipcRenderer.invoke('open-file'),
  saveAttachment: (fileName: string, data: Uint8Array): Promise<boolean> =>
    ipcRenderer.invoke('save-attachment', String(fileName), data),
  saveAllAttachments: (items: { fileName: string; data: Uint8Array }[]): Promise<number | null> =>
    ipcRenderer.invoke(
      'save-all-attachments',
      items.map((i) => ({ fileName: String(i.fileName), data: i.data })),
    ),
  onFilesOpened: (cb: (files: FilePayload[]) => void): void => {
    ipcRenderer.on('files-opened', (_event, files: FilePayload[]) => cb(files));
  },
  onMenuCommand: (cb: (command: string) => void): void => {
    ipcRenderer.on('menu-command', (_event, command: string) => cb(String(command)));
  },
});
