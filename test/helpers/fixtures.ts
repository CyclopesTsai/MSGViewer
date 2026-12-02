/**
 * 自製測試信件。全部內容皆為虛構，不含任何真實資料。
 * `npm run fixtures` 會把這些寫成 test/fixtures/*.msg 供手動測試。
 */
import { buildMsg, PID, PT, uncompressedRtf, type AttachmentSpec, type MsgSpec, type Prop } from './msgBuilder';

// 1x1 透明 PNG
export const PNG_1X1 = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0),
);

const u = (id: number, value: string): Prop => ({ id, type: PT.UNICODE, value });
const i32 = (id: number, value: number): Prop => ({ id, type: PT.INT32, value });

function recipient(name: string, email: string, type: 1 | 2 | 3): Prop[] {
  return [
    u(PID.DISPLAY_NAME, name),
    u(PID.ADDRTYPE, 'SMTP'),
    u(PID.EMAIL_ADDRESS, email),
    u(PID.SMTP_ADDRESS, email),
    i32(PID.RECIPIENT_TYPE, type),
  ];
}

function fileAttachment(name: string, data: Uint8Array, mime?: string, cid?: string): AttachmentSpec {
  const props: Prop[] = [
    i32(PID.ATTACH_METHOD, 1),
    u(PID.ATTACH_LONG_FILENAME, name),
    u(PID.DISPLAY_NAME, name),
    { id: PID.ATTACH_DATA, type: PT.BINARY, value: data },
  ];
  if (mime) props.push(u(PID.ATTACH_MIME_TAG, mime));
  if (cid) props.push(u(PID.ATTACH_CONTENT_ID, cid));
  return { props };
}

const enc = (s: string) => new TextEncoder().encode(s);

export const BASIC_HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>t</title>
<style>p { color: #333; } .x { background: url(https://tracker.example.test/bg.png); }</style>
<script>alert('x')</script>
</head>
<body>
<p onclick="alert(1)">您好，這是 <b>HTML</b> 內文。</p>
<p><img src="cid:logo@fixture" alt="logo"></p>
<p><img src="https://tracker.example.test/pixel.gif" width="1" height="1"></p>
<p><a href="https://example.test/login?id=1">點我登入</a></p>
</body></html>`;

export function basicSpec(): MsgSpec {
  return {
    props: [
      u(PID.MESSAGE_CLASS, 'IPM.Note'),
      u(PID.SUBJECT, '第三季財報（機密）'),
      u(PID.SENDER_NAME, '陳大文'),
      u(PID.SENDER_ADDRTYPE, 'SMTP'),
      u(PID.SENDER_EMAIL, 'chen@example.test'),
      u(PID.SENDER_SMTP_ADDRESS, 'chen@example.test'),
      { id: PID.CLIENT_SUBMIT_TIME, type: PT.SYSTIME, value: new Date('2024-03-05T01:02:03Z') },
      { id: PID.MESSAGE_DELIVERY_TIME, type: PT.SYSTIME, value: new Date('2024-03-05T01:02:30Z') },
      u(PID.BODY, '您好，\r\n這是純文字內文。\r\n\r\n陳大文'),
      { id: PID.HTML, type: PT.BINARY, value: enc(BASIC_HTML) },
      i32(PID.INTERNET_CODEPAGE, 65001),
    ],
    recipients: [
      recipient('林小美', 'lin@example.test', 1),
      recipient('Bob Wang', 'bob@example.test', 1),
      recipient('張經理', 'chang@example.test', 2),
      recipient('稽核', 'audit@example.test', 3),
    ],
    attachments: [
      fileAttachment('Q3 報告.pdf', enc('%PDF-1.4 fake pdf for tests'), 'application/pdf'),
      fileAttachment('invoice.pdf.exe', enc('MZ fake exe'), 'application/octet-stream'),
      fileAttachment('logo.png', PNG_1X1, 'image/png', 'logo@fixture'),
    ],
  };
}

const BIG5 = {
  subject: [169, 117, 171, 215, 179, 248, 167, 105, 161, 71, 190, 247, 177, 75], // 季度報告：機密
  sender: [164, 253, 164, 112, 169, 250], // 王小明
  body: [177, 122, 166, 110, 161, 65, 179, 111, 172, 79, 32, 66, 105, 103, 53, 32, 189, 115, 189, 88, 170, 186, 164, 186, 164, 229, 161, 67], // 您好，這是 Big5 編碼的內文。
};

/** 舊版 Outlook：PT_STRING8 欄位以 Big5 (cp950) 編碼 */
export function big5Spec(withCodepage = true): MsgSpec {
  const s8 = (id: number, bytes: number[]): Prop => ({ id, type: PT.STRING8, value: Uint8Array.from(bytes) });
  const props: Prop[] = [
    { id: PID.MESSAGE_CLASS, type: PT.STRING8, value: enc('IPM.Note') },
    s8(PID.SUBJECT, BIG5.subject),
    s8(PID.SENDER_NAME, BIG5.sender),
    { id: PID.SENDER_EMAIL, type: PT.STRING8, value: enc('wang@example.test') },
    { id: PID.SENDER_ADDRTYPE, type: PT.STRING8, value: enc('SMTP') },
    s8(PID.BODY, BIG5.body),
  ];
  if (withCodepage) props.push(i32(PID.MESSAGE_CODEPAGE, 950));
  return {
    props,
    recipients: [[
      s8(PID.DISPLAY_NAME, BIG5.sender),
      { id: PID.SMTP_ADDRESS, type: PT.STRING8, value: enc('wang@example.test') },
      i32(PID.RECIPIENT_TYPE, 1),
    ]],
  };
}

export function nestedSpec(): MsgSpec {
  const inner: MsgSpec = {
    props: [
      u(PID.MESSAGE_CLASS, 'IPM.Note'),
      u(PID.SUBJECT, '被轉寄的原始信件'),
      u(PID.SENDER_NAME, 'Alice'),
      u(PID.SENDER_SMTP_ADDRESS, 'alice@example.test'),
      u(PID.BODY, '這是內嵌信件的內文。'),
    ],
    recipients: [recipient('Carol', 'carol@example.test', 1)],
    attachments: [fileAttachment('notes.txt', enc('inner attachment'), 'text/plain')],
  };
  return {
    props: [
      u(PID.MESSAGE_CLASS, 'IPM.Note'),
      u(PID.SUBJECT, 'FW: 被轉寄的原始信件'),
      u(PID.SENDER_NAME, 'Dave'),
      u(PID.SENDER_SMTP_ADDRESS, 'dave@example.test'),
      u(PID.BODY, '請看附件。'),
    ],
    recipients: [recipient('Eve', 'eve@example.test', 1)],
    attachments: [
      {
        props: [i32(PID.ATTACH_METHOD, 5), u(PID.DISPLAY_NAME, '被轉寄的原始信件'), { id: PID.ATTACH_DATA, type: PT.OBJECT, value: 0 }],
        embedded: inner,
      },
    ],
  };
}

export const RTF_FROM_HTML = String.raw`{\rtf1\ansi\ansicpg950\fromhtml1 \deff0{\fonttbl{\f0\fswiss Arial;}}
{\*\htmltag19 <html>}{\*\htmltag34 <head>}{\*\htmltag41 </head>}{\*\htmltag50 <body>}\htmlrtf {\htmlrtf0
{\*\htmltag64 <p>}\htmlrtf {\htmlrtf0 \'a7\'41\'a6\'6e RTF ${'\\'}u8212?\htmlrtf\par}\htmlrtf0
{\*\htmltag72 </p>}
{\*\htmltag58 </body>}{\*\htmltag27 </html>}\htmlrtf }\htmlrtf0 }`;

/** 只有 RTF 封裝 HTML（無 PR_HTML、無純文字內文） */
export function rtfOnlySpec(): MsgSpec {
  return {
    props: [
      u(PID.MESSAGE_CLASS, 'IPM.Note'),
      u(PID.SUBJECT, 'RTF only'),
      { id: PID.RTF_COMPRESSED, type: PT.BINARY, value: uncompressedRtf(RTF_FROM_HTML) },
    ],
  };
}

export const REMOTE_HTML = String.raw`<html><head>
<meta http-equiv="refresh" content="0;url=https://evil.example.test/">
<base href="https://evil.example.test/">
<link rel="stylesheet" href="https://evil.example.test/a.css">
<link rel="dns-prefetch" href="//evil.example.test">
<style>@import url("https://evil.example.test/b.css"); @import 'https://evil.example.test/c.css';
@font-face { font-family: X; src: url(https://evil.example.test/f.woff); }
body { background-image: u\72l(https://evil.example.test/escaped.png); }
.y { background: -webkit-image-set("https://evil.example.test/set.png" 1x); }</style>
<script src="https://evil.example.test/s.js"></script>
</head>
<body background="https://evil.example.test/bodybg.png" onload="fetch('https://evil.example.test')">
<img src="https://evil.example.test/i.png" srcset="https://evil.example.test/i2.png 2x">
<img src="//evil.example.test/protocol-relative.png">
<picture><source srcset="https://evil.example.test/p.webp"><img src="x.png"></picture>
<table background="https://evil.example.test/tbg.png"><tr><td style="background:url('https://evil.example.test/td.png')">cell</td></tr></table>
<iframe src="https://evil.example.test/frame"></iframe>
<object data="https://evil.example.test/o.swf"></object>
<embed src="https://evil.example.test/e.swf">
<video src="https://evil.example.test/v.mp4" poster="https://evil.example.test/poster.png"></video>
<audio src="https://evil.example.test/a.mp3"></audio>
<svg><image href="https://evil.example.test/svg.png"/></svg>
<form action="https://evil.example.test/post"><input name="pw"></form>
<a href="javascript:alert(1)">js link</a>
<a href="https://evil.example.test/phish" target="_blank">看起來無害的連結</a>
<div style="width: expression(alert(1)); behavior: url(x.htc)">old IE</div>
<p>正常文字保留</p>
</body></html>`;

export function remoteContentSpec(): MsgSpec {
  return {
    props: [
      u(PID.MESSAGE_CLASS, 'IPM.Note'),
      u(PID.SUBJECT, '安全測試：遠端資源'),
      u(PID.BODY, 'plain'),
      { id: PID.HTML, type: PT.BINARY, value: enc(REMOTE_HTML) },
    ],
  };
}

/** 幾乎沒有欄位的信件 */
export function minimalSpec(): MsgSpec {
  return { props: [u(PID.MESSAGE_CLASS, 'IPM.Note')] };
}

export function buildAllFixtures(): Record<string, Uint8Array> {
  const basic = buildMsg(basicSpec());
  return {
    'basic.msg': basic,
    'big5-ansi.msg': buildMsg(big5Spec()),
    'nested.msg': buildMsg(nestedSpec()),
    'rtf-only.msg': buildMsg(rtfOnlySpec()),
    'remote-content.msg': buildMsg(remoteContentSpec()),
    'minimal.msg': buildMsg(minimalSpec()),
    // 損毀：CFB 標頭正確但其餘被截斷
    'corrupt.msg': basic.slice(0, 1024),
  };
}
