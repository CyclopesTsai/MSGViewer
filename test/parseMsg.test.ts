import { describe, it, expect } from 'vitest';
import { buildMsg } from './helpers/msgBuilder';
import {
  basicSpec, big5Spec, nestedSpec, rtfOnlySpec, minimalSpec, buildAllFixtures, PNG_1X1,
} from './helpers/fixtures';
import { parseMsg } from '../src/core/parseMsg';
import { MsgParseError } from '../src/core/types';

describe('parseMsg — 一般欄位', () => {
  const loaded = parseMsg(buildMsg(basicSpec()));
  const { mail } = loaded;

  it('主旨、寄件者、日期', () => {
    expect(mail.subject).toBe('第三季財報（機密）');
    expect(mail.sender).toEqual({ name: '陳大文', email: 'chen@example.test' });
    expect(mail.date).toBe('2024-03-05T01:02:30.000Z');
  });

  it('收件者依 To/Cc/Bcc 分類', () => {
    expect(mail.to).toEqual([
      { name: '林小美', email: 'lin@example.test' },
      { name: 'Bob Wang', email: 'bob@example.test' },
    ]);
    expect(mail.cc).toEqual([{ name: '張經理', email: 'chang@example.test' }]);
    expect(mail.bcc).toEqual([{ name: '稽核', email: 'audit@example.test' }]);
  });

  it('純文字內文正規化換行', () => {
    expect(mail.bodyText).toBe('您好，\n這是純文字內文。\n\n陳大文');
  });

  it('HTML 內文以 internet code page 解碼', () => {
    expect(mail.bodyHtmlRaw).toContain('您好，這是 <b>HTML</b> 內文。');
  });

  it('附件清單、風險、內嵌判斷', () => {
    expect(mail.attachments.map((a) => [a.fileName, a.risky, a.isInline])).toEqual([
      ['Q3 報告.pdf', false, false],
      ['invoice.pdf.exe', true, false],
      ['logo.png', false, true],
    ]);
    expect(mail.attachments[0].size).toBe(27);
    expect(mail.attachments[0].mimeType).toBe('application/pdf');
    expect(mail.attachments[1].riskReason).toMatch(/雙重副檔名/);
  });

  it('附件內容於需要時才取出', () => {
    const c = loaded.getAttachmentContent(2);
    expect(c.fileName).toBe('logo.png');
    expect(Array.from(c.content)).toEqual(Array.from(PNG_1X1));
  });

  it('cid 轉為 data URI', () => {
    expect(loaded.resolveCid('cid:logo@fixture')).toMatch(/^data:image\/png;base64,iVBOR/);
    expect(loaded.resolveCid('cid:<LOGO@fixture>')).toMatch(/^data:image\/png;base64,/);
    expect(loaded.resolveCid('cid:nope')).toBeUndefined();
  });
});

describe('parseMsg — 編碼', () => {
  it('依 message code page (950) 自動以 Big5 解碼 PT_STRING8', () => {
    const { mail, ansiEncoding } = parseMsg(buildMsg(big5Spec()));
    expect(ansiEncoding).toBe('big5');
    expect(mail.subject).toBe('季度報告：機密');
    expect(mail.sender).toEqual({ name: '王小明', email: 'wang@example.test' });
    expect(mail.bodyText).toBe('您好，這是 Big5 編碼的內文。');
    expect(mail.to).toEqual([{ name: '王小明', email: 'wang@example.test' }]);
  });

  it('沒有 code page 時可由使用者指定編碼', () => {
    const bytes = buildMsg(big5Spec(false));
    expect(parseMsg(bytes).mail.subject).not.toBe('季度報告：機密');
    expect(parseMsg(bytes, { ansiEncoding: 'cp950' }).mail.subject).toBe('季度報告：機密');
  });

  it('Unicode (UTF-16) 欄位含繁體中文', () => {
    expect(parseMsg(buildMsg(basicSpec())).mail.subject).toBe('第三季財報（機密）');
  });
});

describe('parseMsg — 特殊結構', () => {
  it('巢狀 .msg 附件', () => {
    const outer = parseMsg(buildMsg(nestedSpec()));
    const att = outer.mail.attachments[0];
    expect(att.isEmbeddedMessage).toBe(true);
    expect(att.fileName).toBe('被轉寄的原始信件.msg');
    expect(att.size).toBeGreaterThan(0);
    const inner = outer.openEmbeddedMessage(0);
    expect(inner.mail.subject).toBe('被轉寄的原始信件');
    expect(inner.mail.sender.email).toBe('alice@example.test');
    expect(inner.mail.to).toEqual([{ name: 'Carol', email: 'carol@example.test' }]);
    expect(inner.mail.attachments[0].fileName).toBe('notes.txt');
    expect(new TextDecoder().decode(inner.getAttachmentContent(0).content)).toBe('inner attachment');
  });

  it('只有 RTF 封裝的 HTML', () => {
    const { mail } = parseMsg(buildMsg(rtfOnlySpec()));
    expect(mail.bodyHtmlRaw).toContain('<p>');
    expect(mail.bodyHtmlRaw).toContain('你好 RTF —');
    expect(mail.bodyText).toBe('你好 RTF —');
  });

  it('缺漏欄位', () => {
    const { mail } = parseMsg(buildMsg(minimalSpec()));
    expect(mail.subject).toBe('');
    expect(mail.sender).toEqual({});
    expect(mail.to).toEqual([]);
    expect(mail.date).toBeUndefined();
    expect(mail.bodyText).toBe('');
    expect(mail.bodyHtmlRaw).toBeUndefined();
    expect(mail.attachments).toEqual([]);
  });
});

describe('parseMsg — 錯誤處理', () => {
  it('非 .msg 檔', () => {
    expect(() => parseMsg(new TextEncoder().encode('hello world'))).toThrow(MsgParseError);
    expect(() => parseMsg(new Uint8Array(0))).toThrow(/不是 Outlook/);
  });

  it('損毀檔案不崩潰，回報明確錯誤', () => {
    const corrupt = buildAllFixtures()['corrupt.msg'];
    expect(() => parseMsg(corrupt)).toThrow(MsgParseError);
  });

  it('隨機位元組（CFB 標頭正確）', () => {
    const bytes = new Uint8Array(4096);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7919) & 0xff;
    bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(() => parseMsg(bytes)).toThrow(MsgParseError);
  });
});
