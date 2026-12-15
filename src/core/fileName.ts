/**
 * 將附件檔名轉成可安全寫入磁碟的「單一檔名」：
 * 去除路徑、控制字元、macOS/Windows 不允許的字元，避免路徑穿越。
 */
export function safeFileName(name: string, fallback = 'attachment'): string {
  let n = name
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[​-‏‪-‮⁦-⁩﻿]/g, '');
  n = n.split(/[\\/]/).pop() ?? '';
  n = n.replace(/[:*?"<>|]/g, '_').trim();
  n = n.replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (n === '' || n === '.' || n === '..') n = fallback;
  // Windows 保留的裝置名稱（CON、NUL、COM1、LPT1…，含副檔名也算）不能當檔名
  if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(n)) n = `_${n}`;
  // 檔名上限 255 bytes（以 UTF-8 計），保留副檔名
  const enc = new TextEncoder();
  if (enc.encode(n).length > 255) {
    const dot = n.lastIndexOf('.');
    const ext = dot > 0 && n.length - dot <= 16 ? n.slice(dot) : '';
    let stem = ext ? n.slice(0, dot) : n;
    while (enc.encode(stem + ext).length > 255) stem = stem.slice(0, -1);
    n = stem + ext;
  }
  return n;
}

/** 在已存在的檔名集合中產生不衝突的名稱："a.txt" → "a (1).txt" */
export function uniqueFileName(name: string, taken: Set<string>): string {
  const key = (s: string) => s.normalize('NFC').toLowerCase();
  if (!taken.has(key(name))) {
    taken.add(key(name));
    return name;
  }
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; ; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!taken.has(key(candidate))) {
      taken.add(key(candidate));
      return candidate;
    }
  }
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}
