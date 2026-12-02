/**
 * 從 RTF 取出內文。
 *
 * Outlook 常把 HTML 信件以「RTF 封裝的 HTML」（\fromhtml1，見 MS-OXRTFEX）存放於
 * PidTagRtfCompressed，沒有獨立的 HTML 屬性。這裡實作反封裝，以及一般 RTF 的純文字擷取。
 * 不處理圖片、物件等內嵌資料（一律略過）。
 */
import { decodeBytes, codepageToLabel } from './encoding';

/** 遇到這些 destination 時，整個群組略過 */
const SKIP_DESTINATIONS = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata',
  'fldinst', 'themedata', 'colorschememapping', 'latentstyles', 'datastore',
  'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'xmlnstbl', 'filetbl',
  'revtbl', 'header', 'footer', 'headerl', 'headerr', 'headerf', 'footerl',
  'footerr', 'footerf', 'pgdsctbl', 'userprops', 'mhtmltag', 'bkmkstart',
  'bkmkend', 'nonshppict', 'shppict', 'shpinst', 'atnauthor', 'annotation',
  'xe', 'tc', 'private', 'blipuid', 'passwordhash', 'wgrffmtfilter', 'mmathPr',
]);

export type RtfKind = 'html' | 'text' | 'rtf';

export function detectRtfKind(rtf: string): RtfKind {
  const head = rtf.slice(0, 1024);
  if (/\\fromhtml1/.test(head)) return 'html';
  if (/\\fromtext/.test(head)) return 'text';
  return 'rtf';
}

interface GroupState {
  skip: boolean;
  inHtmlTag: boolean;
  htmlrtf: boolean;
  uc: number;
}

/**
 * @param mode 'html'：反封裝 \fromhtml1；'text'：擷取純文字
 */
function walk(rtf: string, mode: 'html' | 'text'): string {
  let out = '';
  let bytes: number[] = [];
  let encoding = 'windows-1252';
  let state: GroupState = { skip: false, inHtmlTag: false, htmlrtf: false, uc: 1 };
  const stack: GroupState[] = [];
  let pendingSkip = 0; // \uN 之後要略過的字元數
  let destinationPending = false; // 剛遇到 \* 或剛進群組，下一個控制字決定 destination
  let justOpened = false;

  const visible = () => {
    if (state.skip) return false;
    if (mode === 'text') return true;
    return state.inHtmlTag || !state.htmlrtf;
  };
  const flushBytes = () => {
    if (bytes.length) {
      if (visible()) out += decodeBytes(bytes, encoding);
      bytes = [];
    }
  };
  const emit = (s: string) => {
    flushBytes();
    if (visible()) out += s;
  };

  const n = rtf.length;
  let i = 0;
  while (i < n) {
    const ch = rtf[i];
    if (ch === '{') {
      flushBytes();
      stack.push(state);
      state = { ...state };
      justOpened = true;
      destinationPending = false;
      i++;
      continue;
    }
    if (ch === '}') {
      flushBytes();
      state = stack.pop() ?? state;
      justOpened = false;
      destinationPending = false;
      i++;
      continue;
    }
    if (ch === '\\') {
      const next = rtf[i + 1];
      if (next === undefined) break;
      // \'hh
      if (next === "'") {
        const hex = rtf.slice(i + 2, i + 4);
        i += 4;
        if (pendingSkip > 0) {
          pendingSkip--;
          continue;
        }
        const v = parseInt(hex, 16);
        if (!Number.isNaN(v) && visible()) bytes.push(v);
        justOpened = false;
        continue;
      }
      // control word
      if (/[a-zA-Z]/.test(next)) {
        let j = i + 1;
        while (j < n && /[a-zA-Z]/.test(rtf[j])) j++;
        const word = rtf.slice(i + 1, j);
        let param: number | undefined;
        const m = /^-?\d+/.exec(rtf.slice(j, j + 12));
        if (m) {
          param = Number(m[0]);
          j += m[0].length;
        }
        if (rtf[j] === ' ') j++;
        i = j;

        const isDestinationStart = justOpened || destinationPending;
        const starred = destinationPending;
        justOpened = false;
        destinationPending = false;

        if (isDestinationStart) {
          if (word === 'htmltag') {
            flushBytes();
            state.inHtmlTag = true;
            continue;
          }
          // \* 開頭的未知 destination 依 RTF 規範一律略過
          if (starred || SKIP_DESTINATIONS.has(word)) {
            flushBytes();
            state.skip = true;
            continue;
          }
        }

        switch (word) {
          case 'ansicpg': {
            const label = codepageToLabel(param);
            if (label) encoding = label;
            break;
          }
          case 'htmlrtf':
            flushBytes();
            state.htmlrtf = param !== 0;
            break;
          case 'uc':
            state.uc = param ?? 1;
            break;
          case 'u': {
            flushBytes();
            let code = param ?? 0;
            if (code < 0) code += 65536;
            if (visible()) out += String.fromCharCode(code);
            pendingSkip = state.uc;
            break;
          }
          case 'par':
          case 'line':
            emit(mode === 'html' ? '\r\n' : '\n');
            break;
          case 'tab':
            emit('\t');
            break;
          case 'emdash':
            emit('—');
            break;
          case 'endash':
            emit('–');
            break;
          case 'bullet':
            emit('•');
            break;
          case 'lquote':
            emit('‘');
            break;
          case 'rquote':
            emit('’');
            break;
          case 'ldblquote':
            emit('“');
            break;
          case 'rdblquote':
            emit('”');
            break;
          case 'emspace':
          case 'enspace':
          case 'qmspace':
            emit(' ');
            break;
          case 'bin': {
            // 二進位資料：略過 param 個位元組
            i += Math.max(0, param ?? 0);
            break;
          }
          default:
            break;
        }
        continue;
      }
      // control symbol
      i += 2;
      justOpened = false;
      if (next === '*') {
        destinationPending = true;
        continue;
      }
      if (pendingSkip > 0) {
        pendingSkip--;
        continue;
      }
      if (next === '\\' || next === '{' || next === '}') emit(next);
      else if (next === '~') emit(' ');
      else if (next === '_') emit('‑');
      else if (next === '\r' || next === '\n') emit(mode === 'html' ? '\r\n' : '\n');
      // 其他（\- 可選連字號、\| 等）忽略
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    justOpened = false;
    if (pendingSkip > 0) {
      pendingSkip--;
      i++;
      continue;
    }
    // 一般文字：RTF 本身是 7-bit，但仍以目前編碼處理高位元
    const code = ch.charCodeAt(0);
    if (code < 0x80) emit(ch);
    else {
      flushBytes();
      if (visible()) out += ch;
    }
    i++;
  }
  flushBytes();
  return out;
}

/** 反封裝 \fromhtml1 的 RTF，回傳 HTML；若不是封裝 HTML 回傳 undefined */
export function rtfToHtml(rtf: string): string | undefined {
  if (detectRtfKind(rtf) !== 'html') return undefined;
  return walk(rtf, 'html');
}

export function rtfToText(rtf: string): string {
  return walk(rtf, 'text')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
