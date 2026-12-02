/** SPEC §6 高風險副檔名 */
export const RISKY_EXTENSIONS: ReadonlySet<string> = new Set([
  'exe', 'bat', 'cmd', 'com', 'scr', 'msi', 'js', 'jse', 'vbs', 'vbe', 'wsf',
  'ps1', 'sh', 'command', 'app', 'pkg', 'dmg', 'jar', 'docm', 'xlsm', 'pptm',
  'iso', 'img', 'lnk', 'hta',
]);

// 雙向文字控制字元（例如 U+202E 可讓 "fdp.exe" 顯示成 "exe.pdf"）與零寬字元
const DECEPTIVE_CHARS = /[​-‏‪-‮⁦-⁩﻿]/g;

export interface RiskResult {
  risky: boolean;
  reason?: string;
}

/**
 * 正規化檔名後取出所有副檔名（小寫）。
 * Windows 會忽略結尾的點與空白，所以 "a.exe. " 視同 "a.exe"。
 */
export function extensionsOf(fileName: string): string[] {
  const cleaned = fileName.replace(DECEPTIVE_CHARS, '').replace(/[\s.]+$/u, '');
  const base = cleaned.split(/[\\/]/).pop() ?? '';
  const parts = base.split('.');
  if (parts.length < 2) return [];
  return parts.slice(1).map((p) => p.trim().toLowerCase()).filter((p) => p.length > 0);
}

export function assessRisk(fileName: string): RiskResult {
  DECEPTIVE_CHARS.lastIndex = 0;
  const hasDeceptive = DECEPTIVE_CHARS.test(fileName);
  DECEPTIVE_CHARS.lastIndex = 0;
  const exts = extensionsOf(fileName);
  const last = exts[exts.length - 1];

  if (last && RISKY_EXTENSIONS.has(last)) {
    if (exts.length >= 2) {
      return { risky: true, reason: `雙重副檔名，實際為可執行／高風險類型 .${last}` };
    }
    return { risky: true, reason: `高風險檔案類型 .${last}` };
  }
  if (hasDeceptive) {
    return { risky: true, reason: '檔名含有隱藏或反轉方向的字元，顯示的副檔名可能是假的' };
  }
  return { risky: false };
}

export function isRisky(fileName: string): boolean {
  return assessRisk(fileName).risky;
}
