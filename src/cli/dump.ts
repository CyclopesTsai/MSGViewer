/**
 * M1 驗證用 CLI：解析 .msg 並以 JSON 輸出欄位（輸出到 stdout，不寫任何檔案）。
 *
 *   node dist/cli/msg-dump.cjs <file.msg> [--html] [--encoding big5] [--attachment N > out.bin]
 */
import { readFileSync } from 'node:fs';
import { parseMsg } from '../core/parseMsg';
import { MsgParseError } from '../core/types';

function main(argv: string[]): number {
  const args = [...argv];
  let includeHtml = false;
  let encoding: string | undefined;
  let attachment: number | undefined;
  const files: string[] = [];
  while (args.length) {
    const a = args.shift()!;
    if (a === '--html') includeHtml = true;
    else if (a === '--encoding') encoding = args.shift();
    else if (a === '--attachment') attachment = Number(args.shift());
    else if (a === '-h' || a === '--help') {
      process.stdout.write('用法：msg-dump <file.msg> [--html] [--encoding big5] [--attachment N]\n');
      return 0;
    } else files.push(a);
  }
  if (files.length !== 1) {
    process.stderr.write('請指定一個 .msg 檔案（--help 查看用法）\n');
    return 2;
  }
  let data: Uint8Array;
  try {
    data = readFileSync(files[0]);
  } catch {
    process.stderr.write('無法讀取檔案\n');
    return 1;
  }
  try {
    const loaded = parseMsg(data, { ansiEncoding: encoding });
    if (attachment !== undefined) {
      process.stdout.write(loaded.getAttachmentContent(attachment).content);
      return 0;
    }
    const { bodyHtmlRaw, ...rest } = loaded.mail;
    const out = {
      ...rest,
      hasHtml: bodyHtmlRaw !== undefined,
      ...(includeHtml ? { bodyHtmlRaw } : {}),
      ansiEncoding: loaded.ansiEncoding,
    };
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return 0;
  } catch (e) {
    process.stderr.write((e instanceof MsgParseError ? e.message : '解析失敗') + '\n');
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
