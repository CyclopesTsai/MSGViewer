/**
 * Windows code page → WHATWG Encoding label（供 TextDecoder 使用）。
 * 僅使用平台內建的 TextDecoder，瀏覽器、Electron、Node 行為一致。
 */
const CODEPAGE_LABELS: Record<number, string> = {
  437: 'ibm866', // 無直接對應，退而求其次
  866: 'ibm866',
  874: 'windows-874',
  932: 'shift_jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  1200: 'utf-16le',
  1201: 'utf-16be',
  1250: 'windows-1250',
  1251: 'windows-1251',
  1252: 'windows-1252',
  1253: 'windows-1253',
  1254: 'windows-1254',
  1255: 'windows-1255',
  1256: 'windows-1256',
  1257: 'windows-1257',
  1258: 'windows-1258',
  10000: 'macintosh',
  20127: 'windows-1252',
  20866: 'koi8-r',
  21866: 'koi8-u',
  28591: 'windows-1252',
  28592: 'iso-8859-2',
  28593: 'iso-8859-3',
  28594: 'iso-8859-4',
  28595: 'iso-8859-5',
  28596: 'iso-8859-6',
  28597: 'iso-8859-7',
  28598: 'iso-8859-8',
  28599: 'windows-1254',
  28603: 'iso-8859-13',
  28605: 'iso-8859-15',
  50220: 'iso-2022-jp',
  50221: 'iso-2022-jp',
  50222: 'iso-2022-jp',
  51932: 'euc-jp',
  51936: 'gbk',
  51949: 'euc-kr',
  52936: 'gbk',
  54936: 'gb18030',
  65001: 'utf-8',
};

export function codepageToLabel(codepage: number | undefined): string | undefined {
  if (codepage === undefined || !Number.isFinite(codepage)) return undefined;
  return CODEPAGE_LABELS[codepage];
}

/** 正規化各種寫法（cp950、950、windows-1252、big5…）成 TextDecoder 可用的 label */
export function normalizeEncodingLabel(encoding: string): string {
  const e = encoding.trim().toLowerCase();
  const m = /^(?:cp|ms|windows-?|win)?(\d{3,5})$/.exec(e);
  if (m) {
    const label = codepageToLabel(Number(m[1]));
    if (label) return label;
  }
  if (e === 'utf8') return 'utf-8';
  if (e === 'utf16le' || e === 'ucs2') return 'utf-16le';
  return e;
}

export function isSupportedEncoding(label: string): boolean {
  try {
    new TextDecoder(normalizeEncodingLabel(label));
    return true;
  } catch {
    return false;
  }
}

export function decodeBytes(bytes: ArrayLike<number>, encoding: string | undefined): string {
  const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes as ArrayLike<number>);
  let label = 'utf-8';
  if (encoding) {
    const normalized = normalizeEncodingLabel(encoding);
    if (isSupportedEncoding(normalized)) label = normalized;
  }
  return new TextDecoder(label).decode(arr);
}

/** 由 HTML 的 <meta charset> 嗅探編碼（只看前 2KB，比照瀏覽器做法） */
export function sniffHtmlCharset(bytes: Uint8Array): string | undefined {
  const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 2048));
  const m =
    /<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9_\-:.]+)/i.exec(head);
  return m ? m[1] : undefined;
}

export function hasUtf8Bom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}
