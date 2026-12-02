import MsgReader, { type FieldsData } from '@kenjiuno/msgreader';
import { decompressRTF } from '@kenjiuno/decompressrtf';
import type { Attachment, ParsedMail, Recipient } from './types';
import { MsgParseError } from './types';
import { assessRisk } from './riskyExt';
import { codepageToLabel, decodeBytes, hasUtf8Bom, sniffHtmlCharset } from './encoding';
import { rtfToHtml, rtfToText } from './rtf';

export interface ParseOptions {
  /**
   * 非 Unicode（PT_STRING8）欄位的編碼，例如 'big5'、'cp950'。
   * 不指定時依信件內的 code page 自動判斷。
   */
  ansiEncoding?: string;
}

export interface AttachmentContent {
  fileName: string;
  content: Uint8Array;
}

export interface LoadedMail {
  mail: ParsedMail;
  /** 實際採用的 ANSI 編碼（若有） */
  ansiEncoding?: string;
  /** 另存時才取出附件內容 */
  getAttachmentContent(index: number): AttachmentContent;
  /** 將 cid: 參照解析為本機 data URI（僅限點陣圖），找不到回傳 undefined */
  resolveCid(cid: string): string | undefined;
  /** 解析附件中的內嵌信件 */
  openEmbeddedMessage(index: number, options?: ParseOptions): LoadedMail;
}

const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

const INLINE_IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  webp: 'image/webp',
};
const SAFE_IMAGE_MIME = new Set(Object.values(INLINE_IMAGE_MIME));

function isCfb(bytes: Uint8Array): boolean {
  if (bytes.length < 512) return false;
  return CFB_SIGNATURE.every((b, i) => bytes[i] === b);
}

function toArrayBuffer(input: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (input instanceof ArrayBuffer) return input;
  return input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;
}

function readFields(buffer: ArrayBuffer, ansiEncoding?: string): { reader: MsgReader; data: FieldsData } {
  let reader: MsgReader;
  let data: FieldsData;
  try {
    reader = new MsgReader(buffer);
    if (ansiEncoding) reader.parserConfig = { ansiEncoding };
    data = reader.getFileData();
  } catch {
    throw new MsgParseError('檔案已損毀或格式不正確，無法解析。');
  }
  if (data.error) {
    throw new MsgParseError(
      data.error === 'Unsupported file type!' ? '這不是 Outlook .msg 檔案。' : '檔案已損毀或格式不正確，無法解析。',
    );
  }
  if (data.dataType !== 'msg') throw new MsgParseError('這不是 Outlook .msg 檔案。');
  return { reader, data };
}

const looksLikeEmail = (s: string | undefined): s is string =>
  !!s && /^[^\s@<>]+@[^\s@<>]+$/.test(s.trim());

function pickEmail(...candidates: (string | undefined)[]): string | undefined {
  for (const c of candidates) if (looksLikeEmail(c)) return c.trim();
  return undefined;
}

function clean(s: string | undefined): string | undefined {
  if (s === undefined) return undefined;
  const t = s.replace(/\u0000/g, '').trim();
  return t === '' ? undefined : t;
}

function toIso(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function headerValue(headers: string | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const re = new RegExp(`^${name}:[ \\t]*((?:.*)(?:\\r?\\n[ \\t].*)*)`, 'im');
  const m = re.exec(headers);
  return m ? m[1].replace(/\r?\n[ \t]+/g, ' ').trim() : undefined;
}

function normalizeCid(cid: string): string {
  let c = cid.trim();
  if (/^cid:/i.test(c)) c = c.slice(4);
  try {
    c = decodeURIComponent(c);
  } catch {
    /* 保留原值 */
  }
  return c.replace(/^<|>$/g, '').toLowerCase();
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** 沒有 DOM 時的簡易 HTML → 純文字（僅作為沒有純文字內文時的備援） */
export function htmlToTextFallback(html: string): string {
  return html
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeRtf(data: FieldsData): { html?: string; text?: string } {
  if (!data.compressedRtf || data.compressedRtf.length < 16) return {};
  try {
    const raw = Uint8Array.from(decompressRTF(Array.from(data.compressedRtf)));
    // RTF 本身為 7-bit ASCII，非 ASCII 字元以 \'hh / \uN 表示
    const rtf = decodeBytes(raw, 'windows-1252');
    const html = rtfToHtml(rtf);
    if (html !== undefined) return { html };
    return { text: rtfToText(rtf) };
  } catch {
    return {};
  }
}

function extractHtml(data: FieldsData, warnings: string[]): string | undefined {
  if (data.html && data.html.length > 0) {
    const bytes = data.html;
    let label: string | undefined;
    if (hasUtf8Bom(bytes)) label = 'utf-8';
    else label = codepageToLabel(data.internetCodepage) ?? sniffHtmlCharset(bytes);
    if (!label) warnings.push('HTML 內文未標示編碼，以 UTF-8 顯示。');
    return decodeBytes(bytes, label ?? 'utf-8');
  }
  if (clean(data.bodyHtml)) return data.bodyHtml;
  return undefined;
}

function buildRecipients(data: FieldsData): { to: Recipient[]; cc: Recipient[]; bcc: Recipient[] } {
  const out = { to: [] as Recipient[], cc: [] as Recipient[], bcc: [] as Recipient[] };
  for (const r of data.recipients ?? []) {
    const email = pickEmail(r.smtpAddress, r.addressType === 'EX' ? undefined : r.email, r.email);
    let name = clean(r.name);
    if (name && email && name.replace(/^'|'$/g, '') === email) name = undefined;
    const entry: Recipient = {};
    if (name) entry.name = name;
    if (email) entry.email = email;
    if (!entry.name && !entry.email) continue;
    out[r.recipType ?? 'to'].push(entry);
  }
  return out;
}

function attachmentName(a: FieldsData, index: number): string {
  let name = clean(a.fileName) ?? clean(a.fileNameShort) ?? clean(a.name);
  if (a.innerMsgContent) {
    name = name ?? clean(a.innerMsgContentFields?.subject) ?? '內嵌信件';
    if (!/\.msg$/i.test(name)) name += '.msg';
  }
  return name ?? `附件 ${index + 1}`;
}

function mimeForInline(a: FieldsData, fileName: string): string | undefined {
  const tag = clean(a.attachMimeTag)?.toLowerCase();
  if (tag && SAFE_IMAGE_MIME.has(tag === 'image/jpg' ? 'image/jpeg' : tag)) {
    return tag === 'image/jpg' ? 'image/jpeg' : tag;
  }
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  return INLINE_IMAGE_MIME[ext];
}

export function parseMsg(input: ArrayBuffer | Uint8Array, options: ParseOptions = {}): LoadedMail {
  const buffer = toArrayBuffer(input);
  if (!isCfb(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 512)))) {
    throw new MsgParseError('這不是 Outlook .msg 檔案。');
  }

  let { reader, data } = readFields(buffer, options.ansiEncoding);
  let ansiEncoding = options.ansiEncoding;
  if (!ansiEncoding) {
    // 依信件 code page 決定 PT_STRING8 欄位的編碼，再解析一次
    const label = codepageToLabel(data.messageCodepage) ?? codepageToLabel(data.internetCodepage);
    if (label && label !== 'utf-16le' && label !== 'utf-16be') {
      ({ reader, data } = readFields(buffer, label));
      ansiEncoding = label;
    }
  }
  return buildLoadedMail(reader, data, ansiEncoding);
}

function buildLoadedMail(reader: MsgReader, data: FieldsData, ansiEncoding: string | undefined): LoadedMail {
  const warnings: string[] = [];

  let bodyHtmlRaw = extractHtml(data, warnings);
  let bodyText = data.body ?? '';
  if (!bodyHtmlRaw || !bodyText.trim()) {
    const fromRtf = decodeRtf(data);
    if (!bodyHtmlRaw && fromRtf.html) bodyHtmlRaw = fromRtf.html;
    if (!bodyText.trim() && fromRtf.text) bodyText = fromRtf.text;
  }
  if (!bodyText.trim() && bodyHtmlRaw) bodyText = htmlToTextFallback(bodyHtmlRaw);
  bodyText = bodyText.replace(/\r\n?/g, '\n').replace(/\u0000+$/, '');

  const headers = data.headers;
  const fromHeader = headerValue(headers, 'From');
  const senderEmail = pickEmail(
    data.senderSmtpAddress,
    data.sentRepresentingSmtpAddress,
    data.senderAddressType === 'EX' ? undefined : data.senderEmail,
    /<([^>]+)>/.exec(fromHeader ?? '')?.[1],
    data.creatorSMTPAddress,
  );
  let senderName = clean(data.senderName);
  if (senderName && senderName === senderEmail) senderName = undefined;

  const date =
    toIso(data.messageDeliveryTime) ??
    toIso(data.clientSubmitTime) ??
    toIso(headerValue(headers, 'Date')) ??
    toIso(data.creationTime);

  const rawAttachments = data.attachments ?? [];
  const htmlLower = bodyHtmlRaw?.toLowerCase() ?? '';
  const attachments: Attachment[] = rawAttachments.map((a, index) => {
    const fileName = attachmentName(a, index);
    const contentId = clean(a.pidContentId);
    const referenced = !!contentId && htmlLower.includes(`cid:${normalizeCid(contentId)}`);
    let size = a.contentLength ?? 0;
    if (a.innerMsgContent && !a.contentLength) {
      try {
        size = reader.getAttachment(a).content.length;
      } catch {
        size = 0;
      }
    }
    const risk = assessRisk(fileName);
    const att: Attachment = {
      index,
      fileName,
      size,
      risky: risk.risky,
      isInline: referenced || (a.attachmentHidden === true && !!contentId),
      isEmbeddedMessage: a.innerMsgContent === true,
    };
    const mime = clean(a.attachMimeTag);
    if (mime) att.mimeType = mime;
    else if (a.innerMsgContent) att.mimeType = 'application/vnd.ms-outlook';
    if (risk.reason) att.riskReason = risk.reason;
    if (contentId) att.contentId = contentId;
    return att;
  });

  const mail: ParsedMail = {
    subject: clean(data.subject) ?? '',
    sender: {
      ...(senderName ? { name: senderName } : {}),
      ...(senderEmail ? { email: senderEmail } : {}),
    },
    ...buildRecipients(data),
    date,
    bodyText,
    bodyHtmlRaw,
    attachments,
    warnings,
  };

  const getAttachmentContent = (index: number): AttachmentContent => {
    const a = rawAttachments[index];
    if (!a) throw new RangeError(`attachment ${index} not found`);
    const res = reader.getAttachment(a);
    return { fileName: attachments[index].fileName, content: res.content };
  };

  const cidCache = new Map<string, string | undefined>();
  const resolveCid = (cid: string): string | undefined => {
    const key = normalizeCid(cid);
    if (cidCache.has(key)) return cidCache.get(key);
    let result: string | undefined;
    const idx = rawAttachments.findIndex(
      (a) => a.pidContentId && normalizeCid(a.pidContentId) === key && !a.innerMsgContent,
    );
    if (idx >= 0) {
      const mime = mimeForInline(rawAttachments[idx], attachments[idx].fileName);
      if (mime) {
        try {
          result = `data:${mime};base64,${bytesToBase64(getAttachmentContent(idx).content)}`;
        } catch {
          result = undefined;
        }
      }
    }
    cidCache.set(key, result);
    return result;
  };

  return {
    mail,
    ansiEncoding,
    getAttachmentContent,
    resolveCid,
    openEmbeddedMessage(index: number, options?: ParseOptions): LoadedMail {
      if (!attachments[index]?.isEmbeddedMessage) throw new MsgParseError('此附件不是內嵌信件。');
      return parseMsg(getAttachmentContent(index).content, options);
    },
  };
}
