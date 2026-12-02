/**
 * 信件 HTML 白名單清理（SPEC §7、S4、S5）。
 *
 * 做法：以惰性的 DOMParser 解析（不執行腳本、不載入資源），再「逐一複製」允許的節點與屬性
 * 到全新的文件，不在原文件上就地刪除，避免漏網之魚。
 *
 * - 移除 <script>、事件屬性、<link>、<meta>、<base>、<iframe>/<object>/<embed>、表單、媒體、SVG…
 * - 移除所有遠端 src/href/srcset/background 與 CSS url()/@import/image-set()
 * - cid: 圖片改為本機 data URI（由呼叫端提供 resolveCid）
 * - 連結一律停用（移除 href），網址另外回傳給 UI 顯示／複製
 */

export interface LinkInfo {
  text: string;
  url: string;
}

export interface SanitizeOptions {
  /** 將 cid: 解析成 data:image/...;base64 URI */
  resolveCid?: (cid: string) => string | undefined;
  /** 測試或非瀏覽器環境可自行提供解析器 */
  parse?: (html: string) => Document;
}

export interface SanitizeResult {
  /** 完整 HTML 文件字串，供 <iframe sandbox srcdoc> 使用 */
  html: string;
  links: LinkInfo[];
  /** 被封鎖的外部資源數量（圖片、樣式、字型…） */
  blockedResources: number;
}

/** 內文 iframe 自己的 CSP（與上層頁面的 CSP 疊加，兩者都必須允許） */
export const MAIL_FRAME_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; " +
  "media-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'acronym', 'address', 'b', 'bdi', 'bdo', 'big', 'blockquote', 'br', 'caption',
  'center', 'cite', 'code', 'col', 'colgroup', 'dd', 'del', 'dfn', 'div', 'dl', 'dt', 'em',
  'figcaption', 'figure', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins',
  'kbd', 'label', 'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'samp', 'small', 'span', 'strike',
  'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'tt', 'u', 'ul',
  'var', 'wbr', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'details',
  'summary', 'time',
]);

/** 連同內容一起移除 */
const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'head', 'title', 'meta', 'link', 'base', 'iframe', 'frame', 'frameset',
  'object', 'embed', 'applet', 'param', 'noscript', 'noembed', 'noframes', 'template', 'svg',
  'math', 'textarea', 'select', 'option', 'button', 'input', 'audio', 'video', 'source', 'track',
  'canvas', 'map', 'area', 'portal', 'dialog', 'xml', 'xmp', 'plaintext', 'listing',
]);

/** 會載入外部資源的元素（移除時計入封鎖數） */
const RESOURCE_TAGS = new Set([
  'script', 'link', 'iframe', 'frame', 'object', 'embed', 'applet', 'audio', 'video', 'source',
  'track', 'svg', 'portal',
]);

const GLOBAL_ATTRS = new Set(['style', 'class', 'dir', 'lang', 'title', 'align', 'valign']);

const TAG_ATTRS: Record<string, Set<string>> = {
  img: new Set(['src', 'alt', 'width', 'height', 'border', 'hspace', 'vspace']),
  table: new Set(['width', 'height', 'border', 'cellpadding', 'cellspacing', 'bgcolor', 'background', 'frame', 'rules', 'summary']),
  td: new Set(['width', 'height', 'colspan', 'rowspan', 'bgcolor', 'background', 'nowrap', 'abbr', 'scope', 'headers']),
  th: new Set(['width', 'height', 'colspan', 'rowspan', 'bgcolor', 'background', 'nowrap', 'abbr', 'scope', 'headers']),
  tr: new Set(['height', 'bgcolor', 'background']),
  thead: new Set(['bgcolor']),
  tbody: new Set(['bgcolor']),
  tfoot: new Set(['bgcolor']),
  col: new Set(['width', 'span']),
  colgroup: new Set(['width', 'span']),
  font: new Set(['color', 'face', 'size']),
  div: new Set(['bgcolor']),
  hr: new Set(['width', 'size', 'noshade', 'color']),
  ol: new Set(['start', 'type', 'reversed']),
  ul: new Set(['type']),
  li: new Set(['value', 'type']),
  blockquote: new Set(['cite']),
  q: new Set(['cite']),
  pre: new Set(['width']),
  time: new Set(['datetime']),
  details: new Set(['open']),
  bdo: new Set(['dir']),
};

const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|bmp|webp);base64,[a-z0-9+/=\s]*$/i;

function cssUnescape(css: string): string {
  return css.replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\n\r\f]?|([\s\S]))/g, (_m, hex: string, ch: string) => {
    if (hex) {
      const cp = parseInt(hex, 16);
      return cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '�' : String.fromCodePoint(cp);
    }
    return ch === '\n' ? '' : ch;
  });
}

export interface CssResult {
  css: string;
  blocked: number;
}

/**
 * 清理 CSS（樣式表或 style 屬性皆可）。
 * 只保留 data:image 的 url()，其他一律換成 none；移除 @import、@font-face、image-set()、
 * IE 的 expression()/behavior 等。處理完若仍出現可疑字樣則整段丟棄。
 */
export function sanitizeCss(input: string, resolveCid?: (cid: string) => string | undefined): CssResult {
  let blocked = 0;
  let css = input.replace(/\/\*[\s\S]*?\*\//g, ' ');
  css = cssUnescape(css);
  css = css.replace(/</g, ' ');

  css = css.replace(/@import\b[^;]*;?/gi, () => {
    blocked++;
    return '';
  });
  css = css.replace(/@font-face\s*\{[^}]*\}/gi, () => {
    blocked++;
    return '';
  });
  css = css.replace(/@namespace\b[^;]*;?/gi, '');

  css = css.replace(
    /url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi,
    (_m, d: string | undefined, s: string | undefined, b: string | undefined) => {
      const raw = (d ?? s ?? b ?? '').trim();
      if (/^cid:/i.test(raw) && resolveCid) {
        const uri = resolveCid(raw);
        if (uri && SAFE_DATA_IMAGE.test(uri)) return `url("${uri}")`;
      }
      if (SAFE_DATA_IMAGE.test(raw)) return `url("${raw.replace(/\s+/g, '')}")`;
      if (raw.startsWith('#')) return 'none';
      blocked++;
      return 'none';
    },
  );
  css = css.replace(/(?:-webkit-)?image-set\s*\([^)]*\)/gi, () => {
    blocked++;
    return 'none';
  });
  css = css.replace(/\bsrc\s*\([^)]*\)/gi, () => {
    blocked++;
    return 'none';
  });
  css = css.replace(/expression\s*\([^)]*\)/gi, 'none');
  css = css.replace(/(?:behavior|-moz-binding)\s*:[^;}]*;?/gi, '');

  // 最後防線：還有可疑字樣就整段捨棄
  const stripped = css.replace(/url\("data:image\/[^"]*"\)/gi, '');
  if (/url\s*\(|@import|image-set|expression\s*\(|javascript:|\bsrc\s*\(/i.test(stripped)) {
    return { css: '', blocked: blocked + 1 };
  }
  return { css: css.trim(), blocked };
}

function defaultParse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function isExternalLink(href: string): boolean {
  return /^(https?:|mailto:|tel:|ftp:)/i.test(href.trim());
}

export function sanitizeHtml(raw: string, options: SanitizeOptions = {}): SanitizeResult {
  const parse = options.parse ?? defaultParse;
  const src = parse(raw);
  const out = src.implementation.createHTMLDocument('');
  const links: LinkInfo[] = [];
  let blocked = 0;

  const resolveImage = (value: string): string | undefined => {
    const v = value.trim();
    if (/^cid:/i.test(v)) {
      const uri = options.resolveCid?.(v);
      if (uri && SAFE_DATA_IMAGE.test(uri)) return uri;
      return undefined;
    }
    if (SAFE_DATA_IMAGE.test(v)) return v.replace(/\s+/g, '');
    return undefined;
  };

  // 樣式表
  const styles: string[] = [];
  src.querySelectorAll('style').forEach((el) => {
    const r = sanitizeCss(el.textContent ?? '', options.resolveCid);
    blocked += r.blocked;
    if (r.css) styles.push(r.css);
  });

  const copyChildren = (from: Node, to: Node) => {
    from.childNodes.forEach((child) => copyNode(child, to));
  };

  const copyNode = (node: Node, parent: Node) => {
    if (node.nodeType === 3 /* TEXT */) {
      parent.appendChild(out.createTextNode(node.nodeValue ?? ''));
      return;
    }
    if (node.nodeType !== 1 /* ELEMENT */) return;
    const el = node as Element;
    const tag = el.localName.toLowerCase();

    if (DROP_WITH_CONTENT.has(tag)) {
      if (RESOURCE_TAGS.has(tag)) blocked++;
      else if (tag === 'meta' && /refresh/i.test(el.getAttribute('http-equiv') ?? '')) blocked++;
      return;
    }
    if (tag === 'picture') {
      // <source srcset> 一律丟棄，僅保留內部 <img>（其 src 仍需通過檢查）
      el.querySelectorAll('source').forEach(() => blocked++);
      el.querySelectorAll('img').forEach((img) => copyNode(img, parent));
      return;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      // 未知或不需要的容器（html/body/o:p/form…）：拆掉外殼、保留內容
      copyChildren(el, parent);
      return;
    }

    if (tag === 'img') {
      const srcAttr = el.getAttribute('src');
      const resolved = srcAttr ? resolveImage(srcAttr) : undefined;
      if (el.hasAttribute('srcset')) blocked++;
      if (!resolved) {
        if (srcAttr && srcAttr.trim() !== '') blocked++;
        return; // 無法安全顯示的圖片整個移除
      }
    }

    const copy = out.createElement(tag);
    const allowed = TAG_ATTRS[tag];
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (name.startsWith('on')) continue;
      if (!GLOBAL_ATTRS.has(name) && !(allowed && allowed.has(name))) {
        if (name === 'srcset' || name === 'poster' || name === 'dynsrc' || name === 'lowsrc') blocked++;
        continue;
      }
      if (name === 'style') {
        const r = sanitizeCss(value, options.resolveCid);
        blocked += r.blocked;
        if (r.css) copy.setAttribute('style', r.css);
        continue;
      }
      if (name === 'src' || name === 'background') {
        const resolved = resolveImage(value);
        if (resolved) copy.setAttribute(name, resolved);
        else if (value.trim() !== '') blocked++;
        continue;
      }
      if (name === 'cite') continue; // 只是網址，不需要
      if (/javascript:|vbscript:|data:|url\s*\(|expression\s*\(/i.test(value)) continue;
      copy.setAttribute(name, value);
    }

    if (tag === 'a') {
      const href = (el.getAttribute('href') ?? '').trim();
      if (href && isExternalLink(href)) {
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        links.push({ text, url: href });
        copy.setAttribute('title', `連結已停用：${href}`);
        copy.setAttribute('data-link-index', String(links.length - 1));
      }
      copy.setAttribute('class', 'mv-disabled-link');
    }

    parent.appendChild(copy);
    copyChildren(el, copy);
  };

  const body = src.body ?? src.documentElement;
  // body 上的背景屬性
  const bodyBg = body?.getAttribute?.('background');
  if (bodyBg && !resolveImage(bodyBg)) blocked++;
  if (body?.getAttribute?.('style')) {
    const r = sanitizeCss(body.getAttribute('style') ?? '', options.resolveCid);
    blocked += r.blocked;
    if (r.css) styles.push(`body{${r.css}}`);
  }
  if (body) copyChildren(body, out.body);

  const baseCss =
    'html,body{margin:0;padding:12px;background:#fff;color:#000;' +
    'font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang TC","Helvetica Neue",sans-serif;' +
    'word-wrap:break-word;overflow-wrap:anywhere}' +
    'img{max-width:100%;height:auto}table{max-width:100%}' +
    'a.mv-disabled-link{color:#0a58ca;text-decoration:underline dotted;cursor:not-allowed}';

  const styleTags = [baseCss, ...styles].map((s) => `<style>${s}</style>`).join('');
  const html =
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${MAIL_FRAME_CSP}">` +
    '<meta name="referrer" content="no-referrer">' +
    styleTags +
    `</head><body>${out.body.innerHTML}</body></html>`;

  return { html, links, blockedResources: blocked };
}
