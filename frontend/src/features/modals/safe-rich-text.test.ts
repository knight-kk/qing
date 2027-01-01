import { describe, expect, it } from 'vitest';
import { parseMarkdownInline, parseSafeMarkdown, parseSafeRichText, sanitizeHref } from './safe-rich-text';

describe('safe-rich-text', () => {
  it('allows only http(s) and mailto URLs', () => {
    expect(sanitizeHref('https://github.com/qover12/qing')).toBe('https://github.com/qover12/qing');
    expect(sanitizeHref('mailto:hi@example.com')).toBe('mailto:hi@example.com');
    expect(sanitizeHref('javascript:alert(1)')).toBe('');
    expect(sanitizeHref('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(sanitizeHref('vbscript:msgbox(1)')).toBe('');
  });

  it('strips unsafe HTML tags in i18n rich text', () => {
    const blocks = parseSafeRichText(
      '<b>Tip</b> <script>alert(1)</script> <img src=x onerror=alert(2)> <code>foo</code><br>line2',
    );
    expect(blocks).toHaveLength(1);
    const para = blocks[0];
    expect(para.kind).toBe('paragraph');
    if (para.kind === 'paragraph') {
      expect(para.tokens.some((tok) => tok.kind === 'bold')).toBe(true);
      expect(para.tokens.some((tok) => tok.kind === 'code' && tok.text === 'foo')).toBe(true);
      expect(para.tokens.some((tok) => tok.kind === 'br')).toBe(true);
      expect(JSON.stringify(para.tokens)).not.toContain('<script');
      expect(JSON.stringify(para.tokens)).not.toContain('onerror');
    }
  });

  it('parses ordered list HTML snippets safely', () => {
    const blocks = parseSafeRichText('<ol><li>One <b>two</b></li><li><code>three</code></li></ol>');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe('list');
    if (blocks[0].kind === 'list') {
      expect(blocks[0].items).toHaveLength(2);
    }
  });

  it('renders Markdown changelog XSS payloads strictly as plain text / dropped links', () => {
    const md = [
      '## Release v2.0',
      '',
      '- [x] Fix [bad](javascript:alert(1)) and [ok](https://example.com)',
      '- ![pic](https://evil.example/a.png)',
      '- <script>alert(1)</script>',
      '',
      '| Col | Val |',
      '| --- | --- |',
      '| A | `B` |',
      '',
      '```js',
      'const x = "<img src=x onerror=alert(1)>";',
      '```',
    ].join('\n');

    const blocks = parseSafeMarkdown(md);
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'list', 'table', 'code']);

    const listBlock = blocks[1];
    expect(listBlock.kind).toBe('list');
    if (listBlock.kind === 'list') {
      expect(listBlock.items[0].checked).toBe(true);
      const links = listBlock.items[0].tokens.filter((tok) => tok.kind === 'link');
      expect(links).toHaveLength(1);
      if (links[0].kind === 'link') {
        expect(links[0].href).toBe('https://example.com');
      }
      // Image becomes alt text only
      expect(listBlock.items[1].tokens).toEqual([{ kind: 'text', text: 'pic' }]);
    }

    const inline = parseMarkdownInline('Click **here** and `code`');
    expect(inline.some((tok) => tok.kind === 'bold')).toBe(true);
    expect(inline.some((tok) => tok.kind === 'code' && tok.text === 'code')).toBe(true);
  });
});
