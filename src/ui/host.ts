/** 外殼（瀏覽器單檔版 / Electron）需提供的能力 */
export interface OpenedFile {
  name: string;
  data: ArrayBuffer;
}

export interface SaveItem {
  fileName: string;
  data: Uint8Array;
}

export interface Host {
  kind: 'web' | 'electron';
  /** 顯示開檔對話框；取消回傳空陣列 */
  pickFiles(): Promise<OpenedFile[]>;
  /** 由使用者選擇路徑另存；回傳是否已儲存 */
  saveAttachment(item: SaveItem): Promise<boolean>;
  /** 由使用者選擇資料夾全部另存；取消回傳 null，否則回傳儲存數量 */
  saveAllAttachments(items: SaveItem[]): Promise<number | null>;
  /** 外部要求開檔（Finder／檔案總管開啟、選單 ⌘O／Ctrl+O） */
  onFilesOpened?(cb: (files: OpenedFile[]) => void): void;
  /** 選單指令（例如關閉分頁） */
  onMenuCommand?(cb: (command: string) => void): void;
  /** 關閉視窗（沒有分頁時 ⌘W／Ctrl+W） */
  closeWindow?(): void;
}
