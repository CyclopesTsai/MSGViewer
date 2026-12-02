/**
 * 測試用 .msg 產生器（僅供測試／fixtures，不打包進 App）。
 * 依 [MS-OXMSG] 以 CFB 結構寫出屬性串流，使用 msgreader 內建的 CFB burner。
 */
import { burn, type Entry } from '@kenjiuno/msgreader/lib/Burner';

const DIRECTORY = 1;
const DOCUMENT = 2;
const ROOT = 5;

export const PT = {
  INT32: 0x0003,
  BOOLEAN: 0x000b,
  OBJECT: 0x000d,
  STRING8: 0x001e,
  UNICODE: 0x001f,
  SYSTIME: 0x0040,
  BINARY: 0x0102,
} as const;

export interface Prop {
  id: number;
  type: number;
  /** STRING8 請直接給已編碼的 bytes */
  value: string | Uint8Array | number | boolean | Date;
}

export interface AttachmentSpec {
  props: Prop[];
  /** 內嵌信件（PR_ATTACH_DATA_OBJ） */
  embedded?: MsgSpec;
}

export interface MsgSpec {
  props: Prop[];
  recipients?: Prop[][];
  attachments?: AttachmentSpec[];
}

const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');
const hex8 = (n: number) => n.toString(16).toUpperCase().padStart(8, '0');

function utf16z(s: string): Uint8Array {
  const out = new Uint8Array((s.length + 1) * 2);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out[i * 2] = c & 0xff;
    out[i * 2 + 1] = c >> 8;
  }
  return out;
}

function filetime(d: Date): [number, number] {
  const ft = BigInt(d.getTime()) * 10000n + 116444736000000000n;
  return [Number(ft & 0xffffffffn), Number(ft >> 32n)];
}

interface Node {
  name: string;
  data?: Uint8Array;
  children?: Node[];
}

function propertyNodes(props: Prop[], headerSize: number, header?: (dv: DataView) => void): Node[] {
  const nodes: Node[] = [];
  const stream = new Uint8Array(headerSize + props.length * 16);
  const dv = new DataView(stream.buffer);
  header?.(dv);
  props.forEach((p, i) => {
    const off = headerSize + i * 16;
    dv.setUint32(off, ((p.id << 16) | p.type) >>> 0, true);
    dv.setUint32(off + 4, 0x6, true);
    let bytes: Uint8Array | undefined;
    switch (p.type) {
      case PT.INT32:
        dv.setInt32(off + 8, p.value as number, true);
        break;
      case PT.BOOLEAN:
        dv.setUint32(off + 8, p.value ? 1 : 0, true);
        break;
      case PT.SYSTIME: {
        const [lo, hi] = filetime(p.value as Date);
        dv.setUint32(off + 8, lo, true);
        dv.setUint32(off + 12, hi, true);
        break;
      }
      case PT.UNICODE:
        bytes = utf16z(p.value as string);
        break;
      case PT.STRING8: {
        const raw = p.value instanceof Uint8Array ? p.value : new TextEncoder().encode(p.value as string);
        bytes = new Uint8Array(raw.length + 1);
        bytes.set(raw);
        break;
      }
      case PT.BINARY:
        bytes = p.value instanceof Uint8Array ? p.value : new TextEncoder().encode(String(p.value));
        break;
      case PT.OBJECT:
        dv.setUint32(off + 8, 0xffffffff, true);
        break;
      default:
        throw new Error(`unsupported type ${p.type}`);
    }
    if (bytes) {
      dv.setUint32(off + 8, bytes.length, true);
      nodes.push({ name: `__substg1.0_${hex4(p.id)}${hex4(p.type)}`, data: bytes });
    }
  });
  nodes.unshift({ name: '__properties_version1.0', data: stream });
  return nodes;
}

function messageNodes(spec: MsgSpec, topLevel: boolean): Node[] {
  const recips = spec.recipients ?? [];
  const atts = spec.attachments ?? [];
  const nodes = propertyNodes(spec.props, topLevel ? 32 : 24, (dv) => {
    dv.setUint32(8, recips.length, true); // next recipient id
    dv.setUint32(12, atts.length, true); // next attachment id
    dv.setUint32(16, recips.length, true);
    dv.setUint32(20, atts.length, true);
  });
  if (topLevel) {
    nodes.push({
      name: '__nameid_version1.0',
      children: [
        { name: '__substg1.0_00020102', data: new Uint8Array(0) },
        { name: '__substg1.0_00030102', data: new Uint8Array(0) },
        { name: '__substg1.0_00040102', data: new Uint8Array(0) },
      ],
    });
  }
  recips.forEach((r, i) => {
    nodes.push({ name: `__recip_version1.0_#${hex8(i)}`, children: propertyNodes(r, 8) });
  });
  atts.forEach((a, i) => {
    const children = propertyNodes(a.props, 8);
    if (a.embedded) {
      children.push({ name: '__substg1.0_3701000D', children: messageNodes(a.embedded, false) });
    }
    nodes.push({ name: `__attach_version1.0_#${hex8(i)}`, children });
  });
  return nodes;
}

export function buildMsg(spec: MsgSpec): Uint8Array {
  const entries: Entry[] = [{ name: 'Root Entry', type: ROOT, children: [], length: 0 }];
  const add = (parent: number, node: Node) => {
    const idx = entries.length;
    entries[parent].children!.push(idx);
    if (node.children) {
      entries.push({ name: node.name, type: DIRECTORY, children: [], length: 0 });
      node.children.forEach((c) => add(idx, c));
    } else {
      const data = node.data!;
      entries.push({ name: node.name, type: DOCUMENT, length: data.length, binaryProvider: () => data });
    }
  };
  messageNodes(spec, true).forEach((n) => add(0, n));
  return burn(entries);
}

/** 未壓縮（MELA）格式的 PidTagRtfCompressed */
export function uncompressedRtf(rtf: string): Uint8Array {
  const body = new TextEncoder().encode(rtf);
  const out = new Uint8Array(16 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, body.length + 12, true);
  dv.setUint32(4, body.length, true);
  dv.setUint32(8, 0x414c454d, true);
  dv.setUint32(12, 0, true);
  out.set(body, 16);
  return out;
}

// 常用屬性 ID
export const PID = {
  MESSAGE_CLASS: 0x001a,
  SUBJECT: 0x0037,
  CLIENT_SUBMIT_TIME: 0x0039,
  SENDER_NAME: 0x0c1a,
  SENDER_EMAIL: 0x0c1f,
  SENDER_ADDRTYPE: 0x0c1e,
  RECIPIENT_TYPE: 0x0c15,
  MESSAGE_DELIVERY_TIME: 0x0e06,
  BODY: 0x1000,
  RTF_COMPRESSED: 0x1009,
  HTML: 0x1013,
  DISPLAY_NAME: 0x3001,
  ADDRTYPE: 0x3002,
  EMAIL_ADDRESS: 0x3003,
  ATTACH_DATA: 0x3701,
  ATTACH_EXTENSION: 0x3703,
  ATTACH_FILENAME: 0x3704,
  ATTACH_METHOD: 0x3705,
  ATTACH_LONG_FILENAME: 0x3707,
  ATTACH_MIME_TAG: 0x370e,
  ATTACH_CONTENT_ID: 0x3712,
  SMTP_ADDRESS: 0x39fe,
  INTERNET_CODEPAGE: 0x3fde,
  MESSAGE_CODEPAGE: 0x3ffd,
  SENDER_SMTP_ADDRESS: 0x5d01,
  ATTACHMENT_HIDDEN: 0x7ffe,
} as const;
