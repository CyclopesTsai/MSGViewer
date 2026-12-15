import { describe, it, expect } from 'vitest';
import { assessRisk, isRisky, RISKY_EXTENSIONS } from '../src/core/riskyExt';
import { safeFileName, uniqueFileName, formatSize } from '../src/core/fileName';

describe('riskyExt', () => {
  it('SPEC §6 清單全部判定為高風險', () => {
    for (const ext of RISKY_EXTENSIONS) expect(isRisky(`file.${ext}`)).toBe(true);
    expect(RISKY_EXTENSIONS.size).toBe(25);
  });

  it('不分大小寫', () => {
    expect(isRisky('SETUP.EXE')).toBe(true);
    expect(isRisky('Macro.DocM')).toBe(true);
  });

  it('雙重副檔名', () => {
    const r = assessRisk('invoice.pdf.exe');
    expect(r.risky).toBe(true);
    expect(r.reason).toMatch(/雙重副檔名/);
  });

  it('結尾的點與空白（Windows 會忽略）', () => {
    expect(isRisky('a.exe.')).toBe(true);
    expect(isRisky('a.exe . ')).toBe(true);
  });

  it('RTL override 偽裝', () => {
    const r = assessRisk('invoice\u202Efdp.exe');
    expect(r.risky).toBe(true);
    expect(assessRisk('report\u202Etxt.pdf').risky).toBe(true);
  });

  it('一般檔案不警告', () => {
    expect(isRisky('report.pdf')).toBe(false);
    expect(isRisky('photo.final.jpg')).toBe(false);
    expect(isRisky('README')).toBe(false);
    expect(isRisky('.exe')).toBe(true); // 只有副檔名也要警告
    expect(isRisky('exe')).toBe(false);
  });
});

describe('fileName', () => {
  it('safeFileName 去除路徑與危險字元', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('C:\\Windows\\evil.exe')).toBe('evil.exe');
    expect(safeFileName('a:b*c?.txt')).toBe('a_b_c_.txt');
    expect(safeFileName('..')).toBe('attachment');
    expect(safeFileName('CON')).toBe('_CON');
    expect(safeFileName('nul.txt')).toBe('_nul.txt');
    expect(safeFileName('com1.pdf')).toBe('_com1.pdf');
    expect(safeFileName('console.txt')).toBe('console.txt');
    expect(safeFileName('report. ')).toBe('report');
    expect(safeFileName('.hidden')).toBe('hidden');
    expect(safeFileName('x\u0000y\u202E.txt')).toBe('xy.txt');
    expect(new TextEncoder().encode(safeFileName('中'.repeat(200) + '.pdf')).length).toBeLessThanOrEqual(255);
    expect(safeFileName('中'.repeat(200) + '.pdf').endsWith('.pdf')).toBe(true);
  });

  it('uniqueFileName', () => {
    const taken = new Set<string>();
    expect(uniqueFileName('a.txt', taken)).toBe('a.txt');
    expect(uniqueFileName('A.txt', taken)).toBe('A (1).txt');
    expect(uniqueFileName('a.txt', taken)).toBe('a (2).txt');
  });

  it('formatSize', () => {
    expect(formatSize(0)).toBe('0 B');
    expect(formatSize(1536)).toBe('1.5 KB');
    expect(formatSize(50 * 1024 * 1024)).toBe('50 MB');
  });
});
