// ============================================================
// Dynamic Variable Assist API client, JSON-lexical smart body
// replacement planner, and built-in syntax reference catalog.
// Strictly uses lib/api/http.ts (never raw fetch).
// ============================================================
import { getJSON, postJSON } from '../../lib/api/http';

export type DynamicScope = 'auto' | 'data' | 'json' | 'form' | 'query' | 'headers';

export interface DynamicRecentFlowItem {
  id: string;
  method: string;
  url: string;
  path: string;
  statusCode: number;
  contentType?: string;
  reqSize: number;
  matched: boolean;
}

export interface DynamicRecentResp {
  ok: boolean;
  items: DynamicRecentFlowItem[];
  total: number;
}

export interface DynamicVarNode {
  key: string;
  path: string;
  expr: string;
  listExpr?: string;
  scope: string;
  valueType: string;
  preview: string;
  rawValue?: string;
  rendered?: string;
  renderedList?: string;
  selectable: boolean;
  children?: DynamicVarNode[];
}

export interface DynamicVarGroup {
  scope: string;
  label: string;
  nodes: DynamicVarNode[];
}

export interface DynamicMatchItem {
  key: string;
  path: string;
  expr: string;
  listExpr: string;
  scope: string;
  valueType: string;
  matchKind: 'exact_value' | 'list_item' | 'exact_key' | 'contains_value' | 'contains_key';
  preview: string;
  rawValue: string;
  rendered: string;
  renderedList: string;
  score: number;
}

export interface DynamicInspectReq {
  flowId?: string;
  raw?: string;
  scope?: DynamicScope;
  method?: string;
  url?: string;
  headers?: [string, string][];
  contentType?: string;
  target?: string;
  expr?: string;
  template?: string;
}

export interface DynamicInspectResp {
  ok: boolean;
  error?: string;
  detectedFormat: string;
  scopeUsed: string;
  sampleSummary?: string;
  sampleRaw?: string;
  groups: DynamicVarGroup[];
  matches: DynamicMatchItem[];
  totalVars: number;
  truncated?: boolean;
  exprPreview?: string;
  exprError?: string;
  templatePreview?: string;
  templateError?: string;
}

export function fetchDynamicRecent(
  query: {
    url?: string;
    method?: string;
    wildcard?: boolean;
    q?: string;
    limit?: number;
  },
  signal?: AbortSignal,
): Promise<DynamicRecentResp> {
  const qs = new URLSearchParams({
    url: query.url ?? '',
    method: query.method ?? '',
    wildcard: query.wildcard === false ? '0' : '1',
    limit: String(query.limit ?? 20),
    q: (query.q ?? '').trim(),
  });
  return getJSON<DynamicRecentResp>(`/api/rewrite/dynamic/recent?${qs.toString()}`, {
    cache: 'no-store',
    signal,
  });
}

export function inspectDynamicSample(
  req: DynamicInspectReq,
  signal?: AbortSignal,
): Promise<DynamicInspectResp> {
  return postJSON<DynamicInspectResp>('/api/rewrite/dynamic/inspect', req, { signal });
}

// ---- JSON-lexical smart body replacement planner ----

export interface DynamicReplacePreview {
  line: number;
  before: string;
  after: string;
  isArrWrap: boolean;
}

export interface DynamicReplacePlan {
  nextText: string;
  count: number;
  arrayWrappedHits: number;
  previews: DynamicReplacePreview[];
}

export interface DynamicReplaceOptions {
  expr: string;
  useList?: boolean;
  valueType?: string;
}

function skipWsAndComments(s: string, pos: number): number {
  let i = pos;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
      i++;
      continue;
    }
    if (c === '/' && s[i + 1] === '/') {
      i += 2;
      while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++;
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      i = end >= 0 ? end + 2 : s.length;
      continue;
    }
    break;
  }
  return i;
}

function readJsonString(s: string, start: number): { end: number; raw: string; value: string } | null {
  let i = start + 1;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '"') {
      const rawLit = s.slice(start, i + 1);
      let val = s.slice(start + 1, i);
      try {
        val = String(JSON.parse(rawLit));
      } catch {
        /* keep raw slice */
      }
      return { end: i + 1, raw: rawLit, value: val };
    }
    i++;
  }
  return null;
}

function isKeyPosition(s: string, strEnd: number): boolean {
  const next = skipWsAndComments(s, strEnd);
  return next < s.length && s[next] === ':';
}

function isBareDelimiter(ch: string): boolean {
  return !ch || /[\s,:[\]{}]/.test(ch);
}

/**
 * Replaces occurrences of `needle` inside JSON/JSONC body text using lexical scanning:
 * - Never modifies JSON object keys
 * - Skips JSONC line/block comments and existing `{{...}}` placeholders
 * - Handles single-element array wrapping (`["val"]` -> `{{path | list}}`)
 * - Strips outer quotes when `useList` is true or valueType is non-string
 */
export function planDynamicBodyReplace(
  bodyText: string,
  needle: string,
  opts: DynamicReplaceOptions,
): DynamicReplacePlan {
  const src = String(bodyText ?? '');
  const rawNeedle = String(needle ?? '');
  if (!src || !rawNeedle || !opts?.expr) {
    return { nextText: src, count: 0, arrayWrappedHits: 0, previews: [] };
  }
  const expr = String(opts.expr);
  const useList = Boolean(opts.useList);
  const valueType = String(opts.valueType ?? 'string');
  const unquoted =
    rawNeedle.length >= 2 &&
    ((rawNeedle[0] === '"' && rawNeedle[rawNeedle.length - 1] === '"') ||
      (rawNeedle[0] === "'" && rawNeedle[rawNeedle.length - 1] === "'"))
      ? rawNeedle.slice(1, -1)
      : rawNeedle;
  if (!unquoted) {
    return { nextText: src, count: 0, arrayWrappedHits: 0, previews: [] };
  }

  const phRanges: Array<[number, number]> = [];
  const phRe = /\{\{[^{}]*\}\}/g;
  let pm: RegExpExecArray | null;
  while ((pm = phRe.exec(src)) !== null) {
    phRanges.push([pm.index, pm.index + pm[0].length]);
  }
  const overlapsPlaceholder = (a: number, b: number): boolean =>
    phRanges.some(([ps, pe]) => a < pe && b > ps);

  const edits: Array<{ from: number; to: number; repl: string; isArrWrap?: boolean }> = [];
  let arrayWrappedHits = 0;
  let i = 0;

  while (i < src.length) {
    if (src[i] === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++;
      continue;
    }
    if (src[i] === '/' && src[i + 1] === '*') {
      const cEnd = src.indexOf('*/', i + 2);
      i = cEnd >= 0 ? cEnd + 2 : src.length;
      continue;
    }
    if (src[i] === '{' && src[i + 1] === '{') {
      const close = src.indexOf('}}', i + 2);
      if (close >= 0) {
        i = close + 2;
        continue;
      }
    }

    // 1) Single-element array ["needle"] or [needle], or whole array match.
    if (src[i] === '[') {
      const innerStart = skipWsAndComments(src, i + 1);
      let matchedArr = false;
      if (innerStart < src.length && src[innerStart] === '"') {
        const strTok = readJsonString(src, innerStart);
        if (strTok) {
          const afterVal = skipWsAndComments(src, strTok.end);
          if (afterVal < src.length && src[afterVal] === ']' && strTok.value === unquoted) {
            if (!overlapsPlaceholder(i, afterVal + 1)) {
              arrayWrappedHits++;
              if (useList) {
                edits.push({ from: i, to: afterVal + 1, repl: expr, isArrWrap: true });
                i = afterVal + 1;
                matchedArr = true;
              }
            }
          }
        }
      } else if (innerStart < src.length && src[innerStart] !== '{' && src[innerStart] !== '[') {
        let j = innerStart;
        while (j < src.length && !/[\s,\]]/.test(src[j])) j++;
        const lit = src.slice(innerStart, j);
        const afterVal = skipWsAndComments(src, j);
        if (lit && afterVal < src.length && src[afterVal] === ']' && lit === unquoted) {
          if (!overlapsPlaceholder(i, afterVal + 1)) {
            arrayWrappedHits++;
            if (useList) {
              edits.push({ from: i, to: afterVal + 1, repl: expr, isArrWrap: true });
              i = afterVal + 1;
              matchedArr = true;
            }
          }
        }
      }

      if (!matchedArr && valueType === 'array' && unquoted.startsWith('[')) {
        let depth = 0;
        let inS = false;
        let escCh = false;
        let endIdx = -1;
        for (let k = i; k < src.length; k++) {
          const c = src[k];
          if (inS) {
            if (escCh) escCh = false;
            else if (c === '\\') escCh = true;
            else if (c === '"') inS = false;
          } else {
            if (c === '/' && src[k + 1] === '/') {
              k += 2;
              while (k < src.length && src[k] !== '\n' && src[k] !== '\r') k++;
              continue;
            }
            if (c === '/' && src[k + 1] === '*') {
              const ce = src.indexOf('*/', k + 2);
              k = ce >= 0 ? ce + 1 : src.length;
              continue;
            }
            if (c === '"') inS = true;
            else if (c === '[') depth++;
            else if (c === ']') {
              depth--;
              if (depth === 0) {
                endIdx = k + 1;
                break;
              }
            }
          }
        }
        if (endIdx > i && !overlapsPlaceholder(i, endIdx)) {
          const candRaw = src.slice(i, endIdx);
          try {
            if (JSON.stringify(JSON.parse(candRaw)) === JSON.stringify(JSON.parse(unquoted))) {
              edits.push({ from: i, to: endIdx, repl: expr, isArrWrap: true });
              i = endIdx;
              matchedArr = true;
            }
          } catch {
            /* ignore invalid array slice */
          }
        }
      }
      if (matchedArr) continue;
      i++;
      continue;
    }

    // 2) JSON string literal value.
    if (src[i] === '"') {
      const tok = readJsonString(src, i);
      if (!tok) {
        i++;
        continue;
      }
      if (!isKeyPosition(src, tok.end) && !overlapsPlaceholder(i, tok.end)) {
        if (tok.value === unquoted) {
          if (useList || valueType !== 'string') {
            edits.push({ from: i, to: tok.end, repl: expr });
          } else {
            edits.push({ from: i, to: tok.end, repl: `"${expr}"` });
          }
        } else if (!useList && valueType === 'string' && unquoted.length >= 2 && tok.value.includes(unquoted)) {
          const escNeedle = JSON.stringify(unquoted).slice(1, -1);
          const inner = tok.raw.slice(1, -1);
          if (escNeedle && inner.includes(escNeedle)) {
            const replacedInner = inner.split(escNeedle).join(expr);
            edits.push({ from: i, to: tok.end, repl: `"${replacedInner}"` });
          }
        }
      }
      i = tok.end;
      continue;
    }

    // 3) Bare JSON scalar (number / boolean / null).
    if (!useList || valueType !== 'string') {
      if (src.slice(i, i + unquoted.length) === unquoted) {
        const prevCh = i > 0 ? src[i - 1] : '';
        const nextCh = i + unquoted.length < src.length ? src[i + unquoted.length] : '';
        if (
          isBareDelimiter(prevCh) &&
          isBareDelimiter(nextCh) &&
          !overlapsPlaceholder(i, i + unquoted.length) &&
          /^(true|false|null|-?\d+(\.\d+)?([eE][+-]?\d+)?)$/.test(unquoted)
        ) {
          edits.push({ from: i, to: i + unquoted.length, repl: expr });
          i += unquoted.length;
          continue;
        }
      }
    }

    i++;
  }

  if (edits.length === 0) {
    return { nextText: src, count: 0, arrayWrappedHits, previews: [] };
  }

  let out = '';
  let cur = 0;
  const previews: DynamicReplacePreview[] = [];
  for (const e of edits) {
    out += src.slice(cur, e.from) + e.repl;
    cur = e.to;
    if (previews.length < 6) {
      const line = src.slice(0, e.from).split('\n').length;
      const ctxStart = Math.max(0, e.from - 24);
      const ctxEnd = Math.min(src.length, e.to + 24);
      const before =
        (ctxStart > 0 ? '...' : '') +
        src.slice(ctxStart, ctxEnd).replace(/\s+/g, ' ') +
        (ctxEnd < src.length ? '...' : '');
      const after =
        (ctxStart > 0 ? '...' : '') +
        (src.slice(ctxStart, e.from) + e.repl + src.slice(e.to, ctxEnd)).replace(/\s+/g, ' ') +
        (ctxEnd < src.length ? '...' : '');
      previews.push({ line, before, after, isArrWrap: Boolean(e.isArrWrap) });
    }
  }
  out += src.slice(cur);
  return { nextText: out, count: edits.length, arrayWrappedHits, previews };
}

/**
 * Formats an expression for cursor insertion, adding JSON double quotes when
 * inserting a plain string variable immediately after `:`, `[`, or `,`.
 */
export function formatSmartInsertExpr(
  bodyText: string,
  cursorPos: number,
  expr: string,
  valueType: string,
  useList: boolean,
): { inserted: string; autoQuoted: boolean } {
  const from = Math.max(0, Math.min(bodyText.length, cursorPos));
  let inStr = false;
  let escCh = false;
  for (let i = 0; i < from; i++) {
    const c = bodyText[i];
    if (inStr) {
      if (escCh) escCh = false;
      else if (c === '\\') escCh = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
    }
  }
  if (!inStr && !useList && valueType === 'string') {
    const before = bodyText.slice(0, from).replace(/\s+$/, '');
    const lastCh = before ? before[before.length - 1] : '';
    if (lastCh === ':' || lastCh === '[' || lastCh === ',') {
      return { inserted: `"${expr}"`, autoQuoted: true };
    }
  }
  return { inserted: expr, autoQuoted: false };
}

// ---- Built-in Dynamic Variable & Template Syntax Catalog ----
// Grounded strictly in src/core/internal/proxy/dynamic_response.go

export interface DynamicCatalogEntry {
  id: string;
  category: 'context' | 'meta' | 'filter' | 'syntax';
  expr: string;
  title: string;
  description: string;
  example: string;
}

export const BUILTIN_DYNAMIC_CATALOG: readonly DynamicCatalogEntry[] = [
  {
    id: 'req-data',
    category: 'context',
    expr: '{{req.data.field}}',
    title: 'req.data.*',
    description: 'Unwrapped JSON object from form/multipart "data" field or root JSON "data" key.',
    example: '{{req.data.order_no}}',
  },
  {
    id: 'req-json',
    category: 'context',
    expr: '{{req.json.field}}',
    title: 'req.json.*',
    description: 'Parsed JSON request body value by dot or bracket path.',
    example: '{{req.json.user.id}}',
  },
  {
    id: 'req-form',
    category: 'context',
    expr: '{{req.form.field}}',
    title: 'req.form.*',
    description: 'URL-encoded or multipart/form-data field value.',
    example: '{{req.form.token}}',
  },
  {
    id: 'req-query',
    category: 'context',
    expr: '{{req.query.param}}',
    title: 'req.query.*',
    description: 'URL query parameter extracted from the incoming request.',
    example: '{{req.query.page}}',
  },
  {
    id: 'req-headers',
    category: 'context',
    expr: '{{req.headers.name}}',
    title: 'req.headers.*',
    description: 'Case-insensitive request header value.',
    example: '{{req.headers.Authorization}}',
  },
  {
    id: 'req-method',
    category: 'meta',
    expr: '{{req.method}}',
    title: 'req.method',
    description: 'HTTP method of the matched request (GET, POST, PUT, etc.).',
    example: '{"method": "{{req.method}}"}',
  },
  {
    id: 'req-path',
    category: 'meta',
    expr: '{{req.path}}',
    title: 'req.path',
    description: 'Request URL path without query string.',
    example: '{"path": "{{req.path}}"}',
  },
  {
    id: 'req-url',
    category: 'meta',
    expr: '{{req.url}}',
    title: 'req.url',
    description: 'Full request URL including scheme, host, path, and query.',
    example: '{"url": "{{req.url}}"}',
  },
  {
    id: 'req-body',
    category: 'meta',
    expr: '{{req.body}}',
    title: 'req.body',
    description: 'Raw request body string (available when length <= 2048 bytes).',
    example: '{{req.body}}',
  },
  {
    id: 'filter-list',
    category: 'filter',
    expr: '{{req.data.id | list}}',
    title: '| list filter',
    description: 'Wraps a scalar value into a JSON array, splits comma-separated lists, or keeps arrays as-is.',
    example: '{"ids": {{req.data.order_no | list}}}',
  },
  {
    id: 'syntax-index',
    category: 'syntax',
    expr: '{{req.json.items[0].id}}',
    title: 'Array indexing [i]',
    description: 'Accesses zero-based array elements inside JSON or multi-value query/form fields.',
    example: '{{req.json.items[0].sku}}',
  },
  {
    id: 'syntax-jsonc',
    category: 'syntax',
    expr: '// comment',
    title: 'JSONC comments',
    description: 'Single-line (//) and block (/* */) comments plus trailing commas are stripped before runtime rendering.',
    example: '{"ok": true, // ignored at runtime\n}',
  },
] as const;

export function filterDynamicCatalog(query: string): DynamicCatalogEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...BUILTIN_DYNAMIC_CATALOG];
  return BUILTIN_DYNAMIC_CATALOG.filter(
    (item) =>
      item.title.toLowerCase().includes(q) ||
      item.expr.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) ||
      item.example.toLowerCase().includes(q),
  );
}
