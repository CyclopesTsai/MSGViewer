import { describe, it, expect } from 'vitest';
import { buildMsg, PID, PT } from './helpers/msgBuilder';
import { parseMsg } from '../src/core/parseMsg';

describe('效能（SPEC §11）', () => {
  it('10 MB 信件解析 < 1 秒，附件內容延後取出', () => {
    const big = new Uint8Array(10 * 1024 * 1024);
    for (let i = 0; i < big.length; i += 4096) big[i] = i & 0xff;
    const bytes = buildMsg({
      props: [
        { id: PID.SUBJECT, type: PT.UNICODE, value: '大附件' },
        { id: PID.BODY, type: PT.UNICODE, value: '內文'.repeat(5000) },
      ],
      attachments: [
        {
          props: [
            { id: PID.ATTACH_METHOD, type: PT.INT32, value: 1 },
            { id: PID.ATTACH_LONG_FILENAME, type: PT.UNICODE, value: 'big.bin' },
            { id: PID.ATTACH_DATA, type: PT.BINARY, value: big },
          ],
        },
      ],
    });
    const t0 = performance.now();
    const loaded = parseMsg(bytes);
    const elapsed = performance.now() - t0;
    expect(loaded.mail.attachments[0].size).toBe(big.length);
    expect(elapsed).toBeLessThan(1000);
    const content = loaded.getAttachmentContent(0).content;
    expect(content.length).toBe(big.length);
    expect(content[4096]).toBe(big[4096]);
  });
});
