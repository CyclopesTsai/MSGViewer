// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { sanitizeHtml, sanitizeCss } from '../src/core/sanitizeHtml';
import { REMOTE_HTML, BASIC_HTML, PNG_1X1 } from './helpers/fixtures';
import { bytesToBase64 } from '../src/core/parseMsg';

const REMOTE_HOST = /evil\.example\.test|tracker\.example\.test/;

/** 取出清理結果中所有可能觸發載入的 URL */
function resourceUrls(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const urls: string[] = [];
  doc.querySelectorAll('*').forEach((el) => {
    for (const a of Array.from(el.attributes)) {
      if (/^(src|href|srcset|background|poster|data|action|formaction|xlink:href|content)$/i.test(a.name)) {
        if (el.localName === 'meta' && a.name === 'content') continue; // 我們自己加的 CSP / referrer
        urls.push(a.value);
      }
    }
  });
  return urls;
}

describe('sanitizeHtml — 遠端資源（S4）', () => {
  const r = sanitizeHtml(REMOTE_HTML);

  it('結果中完全不含遠端主機', () => {
    // 連結網址只出現在 title 提示中，不在任何會載入的屬性裡
    const withoutTitles = r.html.replace(/title="[^"]*"/g, '');
    expect(withoutTitles).not.toMatch(REMOTE_HOST);
    expect(resourceUrls(r.html).filter((u) => !u.startsWith('data:'))).toEqual([]);
  });

  it('移除 script、事件屬性、iframe、object、表單、meta refresh、base、link', () => {
    for (const bad of ['<script', 'onload', 'onclick', '<iframe', '<object', '<embed', '<form', '<input',
      'http-equiv="refresh"', '<base', '<link', '<svg', '<video', '<audio', '<source', 'javascript:', 'expression(', 'behavior']) {
      expect(r.html.toLowerCase()).not.toContain(bad);
    }
  });

  it('CSS 的 @import、@font-face、跳脫的 url()、image-set 都被移除', () => {
    expect(r.html).not.toMatch(/@import|@font-face|image-set/i);
    expect(r.html).not.toMatch(/url\((?!"data:)/i);
  });

  it('封鎖數量回報給 UI', () => {
    expect(r.blockedResources).toBeGreaterThanOrEqual(15);
  });

  it('一般內容保留', () => {
    expect(r.html).toContain('正常文字保留');
    expect(r.html).toContain('<td>cell</td>'.replace('<td>', '<td style="background:none">').slice(0, 3));
  });

  it('含 iframe 自身的 CSP 與 no-referrer', () => {
    expect(r.html).toContain("default-src 'none'");
    expect(r.html).toContain('no-referrer');
  });
});

describe('sanitizeHtml — 連結（S5）', () => {
  it('連結停用，網址另外列出', () => {
    const r = sanitizeHtml(REMOTE_HTML);
    expect(r.links).toEqual([{ text: '看起來無害的連結', url: 'https://evil.example.test/phish' }]);
    const doc = new DOMParser().parseFromString(r.html, 'text/html');
    doc.querySelectorAll('a').forEach((a) => {
      expect(a.hasAttribute('href')).toBe(false);
      expect(a.hasAttribute('target')).toBe(false);
    });
  });
});

describe('sanitizeHtml — cid 內嵌圖片', () => {
  const dataUri = `data:image/png;base64,${bytesToBase64(PNG_1X1)}`;

  it('cid 轉為 data URI，遠端圖片移除', () => {
    const r = sanitizeHtml(BASIC_HTML, { resolveCid: (c) => (c === 'cid:logo@fixture' ? dataUri : undefined) });
    expect(r.html).toContain(`src="${dataUri}"`);
    expect(r.html).not.toMatch(REMOTE_HOST);
    expect(r.html).toContain('您好，這是 <b>HTML</b> 內文。');
    expect(r.html).not.toContain('alert');
    expect(r.links).toEqual([{ text: '點我登入', url: 'https://example.test/login?id=1' }]);
  });

  it('無法解析的 cid 圖片被移除', () => {
    const r = sanitizeHtml('<img src="cid:missing">');
    expect(r.html).not.toContain('<img');
  });

  it('非點陣圖的 data URI（如 SVG、HTML）不允許', () => {
    const r = sanitizeHtml('<img src="data:image/svg+xml;base64,PHN2Zz4="><img src="data:text/html,<script>">');
    expect(r.html).not.toContain('<img');
  });
});

describe('sanitizeCss', () => {
  it('跳脫字元繞過', () => {
    expect(sanitizeCss('a{background:\\75 rl(http://x.test/a)}').css).not.toMatch(/x\.test/);
    expect(sanitizeCss('a{background:u\\rl(http://x.test/a)}').css).not.toMatch(/x\.test/);
  });
  it('註解與大小寫', () => {
    expect(sanitizeCss('a{background:URL( "http://x.test/a" )}').css).not.toMatch(/x\.test/);
    expect(sanitizeCss('@IMPORT "http://x.test/a.css"; p{color:red}').css).toBe('p{color:red}');
  });
  it('不允許跳出 <style>', () => {
    expect(sanitizeCss('p{color:red}</style><script>alert(1)</script>').css).not.toContain('<');
  });
  it('保留一般樣式', () => {
    expect(sanitizeCss('color: red; font-weight: bold').css).toBe('color: red; font-weight: bold');
  });
});
