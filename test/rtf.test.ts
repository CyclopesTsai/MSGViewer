import { describe, it, expect } from 'vitest';
import { rtfToHtml, rtfToText, detectRtfKind } from '../src/core/rtf';
import { RTF_FROM_HTML } from './helpers/fixtures';

describe('rtf', () => {
  it('反封裝 \\fromhtml1', () => {
    expect(detectRtfKind(RTF_FROM_HTML)).toBe('html');
    const html = rtfToHtml(RTF_FROM_HTML)!;
    expect(html.replace(/\s+/g, '')).toBe('<html><head></head><body><p>你好RTF—</p></body></html>');
    expect(html).not.toContain('Arial');
  });

  it('一般 RTF 擷取純文字', () => {
    const rtf = String.raw`{\rtf1\ansi\ansicpg1252{\fonttbl{\f0 Arial;}}{\colortbl;\red0\green0\blue0;}\f0 Hello \b world\b0\par Caf\'e9 \{x\}\par\u20320?\u22909?}`;
    expect(detectRtfKind(rtf)).toBe('rtf');
    expect(rtfToHtml(rtf)).toBeUndefined();
    expect(rtfToText(rtf)).toBe('Hello world\nCafé {x}\n你好');
  });

  it('略過 \\* 目的地與 \\bin', () => {
    const rtf = String.raw`{\rtf1{\*\generator Foo;}{\*\unknowndest secret}A\bin3 xyzB}`;
    expect(rtfToText(rtf)).toBe('AB');
  });
});
