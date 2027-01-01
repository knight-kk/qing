// ============================================================
// Safe Rich Text & Markdown AST Parser (ZERO {@html} / innerHTML)
// Parses a tiny allowlist of tags for i18n *_html strings and
// GitHub-style Markdown changelogs into structured tokens rendered
// strictly as Svelte elements.
// ============================================================

export type InlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; children: InlineToken[] }
  | { kind: 'italic'; children: InlineToken[] }
  | { kind: 'strike'; children: InlineToken[] }
  | { kind: 'code'; text: string }
  | { kind: 'link'; href: string; children: InlineToken[] }
  | { kind: 'br' };

export type RichBlock =
  | { kind: 'paragraph'; tokens: InlineToken[] }
  | { kind: 'list'; items: InlineToken[][] };

export interface MdListItem {
  tokens: InlineToken[];
  checked?: boolean;
  children: MdBlock[];
}

export type MdBlock =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; tokens: InlineToken[] }
  | { kind: 'paragraph'; tokens: InlineToken[] }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'blockquote'; lines: InlineToken[][] }
  | { kind: 'hr' }
  | { kind: 'list'; ordered: boolean; items: MdListItem[] }
  | { kind: 'table'; headers: InlineToken[][]; rows: InlineToken[][][] };

export function sanitizeHref(raw: string): string {
  const s = String(raw || '').trim();
  if (/^(https?:\/\/|mailto:)/i.test(s)) return s;
  return '';
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Parses constrained i18n HTML snippets (`<b>`, `<code>`, `<br>`, `<ol>`, `<li>`)
 * into safe structured blocks without ever inserting raw HTML into the DOM.
 */
export function parseSafeRichText(raw: string): RichBlock[] {
  const src = String(raw || '');
  if (!src.trim()) return [];

  const blocks: RichBlock[] = [];
  const liRegex = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  const hasList = /<li\b/i.test(src);

  if (hasList) {
    const items: InlineToken[][] = [];
    let m: RegExpExecArray | null;
    while ((m = liRegex.exec(src)) !== null) {
      items.push(parseSimpleHtmlInline(m[1]));
    }
    if (items.length > 0) {
      blocks.push({ kind: 'list', items });
    }
    return blocks;
  }

  blocks.push({ kind: 'paragraph', tokens: parseSimpleHtmlInline(src) });
  return blocks;
}

function parseSimpleHtmlInline(raw: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const re = /<(b|strong|code)\b[^>]*>([\s\S]*?)<\/\1>|<br\s*\/?>|<\/?[a-z][^>]*>/gi;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (m.index > last) {
      const txt = decodeBasicEntities(raw.slice(last, m.index));
      if (txt) tokens.push({ kind: 'text', text: txt });
    }
    const full = m[0];
    const tag = (m[1] || '').toLowerCase();
    if (/^<br/i.test(full)) {
      tokens.push({ kind: 'br' });
    } else if (tag === 'b' || tag === 'strong') {
      tokens.push({ kind: 'bold', children: parseSimpleHtmlInline(m[2] ?? '') });
    } else if (tag === 'code') {
      tokens.push({ kind: 'code', text: decodeBasicEntities(m[2] ?? '') });
    }
    // Any other tag (script, img, iframe, style, etc.) is dropped silently.
    last = re.lastIndex;
  }
  if (last < raw.length) {
    const txt = decodeBasicEntities(raw.slice(last));
    if (txt) tokens.push({ kind: 'text', text: txt });
  }
  return tokens;
}

function parsePlainInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  // Combined matcher for inline code, image (alt only), markdown link, bold, italic, strike, bare URL
  const re =
    /`([^`\n]+)`|!\[([^\]]*)\]\([^)\s]+\)|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|\*([^*\n]+)\*|(https?:\/\/[^\s<>"']+)/gi;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      tokens.push({ kind: 'text', text: text.slice(last, m.index) });
    }
    if (m[1] !== undefined) {
      tokens.push({ kind: 'code', text: m[1] });
    } else if (m[2] !== undefined) {
      // Do not inline remote images; keep alt text only.
      if (m[2]) tokens.push({ kind: 'text', text: m[2] });
    } else if (m[3] !== undefined && m[4] !== undefined) {
      const href = sanitizeHref(m[4]);
      const inner = parsePlainInline(m[3]);
      if (href) {
        tokens.push({ kind: 'link', href, children: inner });
      } else {
        tokens.push(...inner);
      }
    } else if (m[5] !== undefined) {
      tokens.push({ kind: 'bold', children: parsePlainInline(m[5]) });
    } else if (m[6] !== undefined) {
      tokens.push({ kind: 'bold', children: parsePlainInline(m[6]) });
    } else if (m[7] !== undefined) {
      tokens.push({ kind: 'strike', children: parsePlainInline(m[7]) });
    } else if (m[8] !== undefined) {
      tokens.push({ kind: 'italic', children: parsePlainInline(m[8]) });
    } else if (m[9] !== undefined) {
      let clean = m[9];
      let trail = '';
      while (clean.length > 8 && /[.,;:!?)\].,;!?]/.test(clean.slice(-1))) {
        const lastCh = clean.slice(-1);
        if (!/[.,;:!?)\]]/.test(lastCh)) break;
        trail = lastCh + trail;
        clean = clean.slice(0, -1);
      }
      const href = sanitizeHref(clean);
      if (href) {
        tokens.push({ kind: 'link', href, children: [{ kind: 'text', text: clean }] });
        if (trail) tokens.push({ kind: 'text', text: trail });
      } else {
        tokens.push({ kind: 'text', text: m[9] });
      }
    }
    last = re.lastIndex;
  }
  if (last < text.length) {
    tokens.push({ kind: 'text', text: text.slice(last) });
  }
  return tokens;
}

export function parseMarkdownInline(text: string): InlineToken[] {
  return parsePlainInline(String(text || ''));
}

function indentWidth(line: string): number {
  let n = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === ' ') n += 1;
    else if (line[i] === '\t') n += 2;
    else break;
  }
  return n;
}

function stripIndent(line: string, count: number): string {
  let removed = 0;
  let idx = 0;
  while (idx < line.length && removed < count) {
    if (line[idx] === ' ') {
      removed += 1;
      idx += 1;
    } else if (line[idx] === '\t') {
      removed += 2;
      idx += 1;
    } else {
      break;
    }
  }
  return line.slice(idx);
}

function parseMdList(
  lines: string[],
  startIdx: number,
  baseIndent: number,
  ordered: boolean,
): { block: MdBlock; nextIdx: number } {
  const listRe = ordered ? /^([ \t]*)\d+\.\s+(.*)$/ : /^([ \t]*)[-*+]\s+(.*)$/;
  const anyListRe = /^([ \t]*)(?:[-*+]|\d+\.)\s+(.*)$/;
  const items: MdListItem[] = [];
  let i = startIdx;

  while (i < lines.length) {
    const m = lines[i].match(listRe);
    if (!m || indentWidth(m[1]) !== baseIndent) break;

    const lead = m[2];
    const chk = lead.match(/^\[( |x|X)\]\s+(.*)$/);
    const item: MdListItem = chk
      ? { checked: chk[1].toLowerCase() === 'x', tokens: parseMarkdownInline(chk[2]), children: [] }
      : { tokens: parseMarkdownInline(lead), children: [] };
    i += 1;

    while (i < lines.length) {
      const cur = lines[i];
      if (!cur.trim()) {
        let peek = i + 1;
        while (peek < lines.length && !lines[peek].trim()) peek += 1;
        if (peek < lines.length && indentWidth(lines[peek]) > baseIndent) {
          i = peek;
          continue;
        }
        break;
      }
      const curIndent = indentWidth(cur);
      if (curIndent <= baseIndent) break;

      const fenceM = cur.match(/^[ \t]*```+[ \t]*(\S*)[ \t]*$/);
      if (fenceM) {
        const lang = fenceM[1] || '';
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !/^[ \t]*```+[ \t]*$/.test(lines[i])) {
          codeLines.push(stripIndent(lines[i], curIndent));
          i += 1;
        }
        if (i < lines.length) i += 1;
        item.children.push({ kind: 'code', lang, code: codeLines.join('\n') });
        continue;
      }

      if (anyListRe.test(cur)) {
        const subOrdered = /^[ \t]*\d+\.\s+/.test(cur);
        const subRes = parseMdList(lines, i, curIndent, subOrdered);
        item.children.push(subRes.block);
        i = subRes.nextIdx;
        continue;
      }

      item.children.push({ kind: 'paragraph', tokens: parseMarkdownInline(cur.trim()) });
      i += 1;
    }

    items.push(item);
  }

  return {
    block: { kind: 'list', ordered, items },
    nextIdx: i,
  };
}

/**
 * Parses Markdown changelog into safe structured blocks (zero raw HTML).
 */
export function parseSafeMarkdown(src: string): MdBlock[] {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const out: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const ln = lines[i];
    if (!ln.trim()) {
      i += 1;
      continue;
    }

    const fence = ln.match(/^[ \t]*```+[ \t]*(\S*)[ \t]*$/);
    if (fence) {
      const lang = fence[1] || '';
      const baseInd = indentWidth(ln);
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !/^[ \t]*```+[ \t]*$/.test(lines[i])) {
        buf.push(stripIndent(lines[i], baseInd));
        i += 1;
      }
      if (i < lines.length) i += 1;
      out.push({ kind: 'code', lang, code: buf.join('\n') });
      continue;
    }

    const hm = ln.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (hm) {
      const level = Math.min(6, hm[1].length) as 1 | 2 | 3 | 4 | 5 | 6;
      out.push({ kind: 'heading', level, tokens: parseMarkdownInline(hm[2]) });
      i += 1;
      continue;
    }

    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(ln)) {
      out.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    if (/^\s*>\s?/.test(ln)) {
      const qLines: InlineToken[][] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(parseMarkdownInline(lines[i].replace(/^\s*>\s?/, '')));
        i += 1;
      }
      out.push({ kind: 'blockquote', lines: qLines });
      continue;
    }

    if (
      ln.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]) &&
      lines[i + 1].includes('-')
    ) {
      const splitCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headerTexts = splitCells(ln);
      i += 2;
      const rows: InlineToken[][][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        const cols = splitCells(lines[i]);
        rows.push(headerTexts.map((_h, ci) => parseMarkdownInline(cols[ci] || '')));
        i += 1;
      }
      out.push({
        kind: 'table',
        headers: headerTexts.map((h) => parseMarkdownInline(h)),
        rows,
      });
      continue;
    }

    const ulM = ln.match(/^([ \t]*)[-*+]\s+(.*)$/);
    if (ulM) {
      const res = parseMdList(lines, i, indentWidth(ulM[1]), false);
      out.push(res.block);
      i = res.nextIdx;
      continue;
    }

    const olM = ln.match(/^([ \t]*)\d+\.\s+(.*)$/);
    if (olM) {
      const res = parseMdList(lines, i, indentWidth(olM[1]), true);
      out.push(res.block);
      i = res.nextIdx;
      continue;
    }

    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(?:#{1,6}\s|[ \t]*```|[ \t]*>|[ \t]*[-*+]\s|[ \t]*\d+\.\s|\s*([-*_])(?:\s*\1){2,}\s*$)/.test(lines[i])
    ) {
      pLines.push(lines[i]);
      i += 1;
    }
    const tokens: InlineToken[] = [];
    pLines.forEach((pLine, idx) => {
      if (idx > 0) tokens.push({ kind: 'br' });
      tokens.push(...parseMarkdownInline(pLine));
    });
    out.push({ kind: 'paragraph', tokens });
  }

  return out;
}
