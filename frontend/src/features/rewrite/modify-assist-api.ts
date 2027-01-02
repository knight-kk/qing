// ============================================================
// Modify Assist API client & pure diff/path helpers.
// Strictly uses lib/api/http.ts (never raw fetch) and reuses
// QJSONCore for lossless BigInt JSON parsing & formatting.
// ============================================================
import { getJSON, postJSON } from '../../lib/api/http';
import {
  isQJsonNumber,
  parseQJson,
  sortQJsonKeys,
  stringifyQJson,
  type QJsonValue,
} from '../detail/qjson-core';
import type { AssistModifyOpPayload } from './assist-channel';

export type ModifySide = 'request' | 'response';
export type ModifyRawType = 'auto' | 'http' | 'json' | 'form' | 'query' | 'headers' | 'text';
export type ModifyScope = 'query' | 'header' | 'body';

export interface ModifyRecentFlowItem {
  id: string;
  method: string;
  url: string;
  path: string;
  statusCode: number;
  contentType?: string;
  reqSize: number;
  matched: boolean;
}

export interface ModifyRecentResp {
  ok: boolean;
  items: ModifyRecentFlowItem[];
  total: number;
}

export interface ModifyKVItem {
  key: string;
  value: string;
}

export interface ModifyJSONNode {
  key: string;
  path: string;
  wildPath?: string;
  valueType: 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array';
  rawValue: string;
  preview: string;
  children?: ModifyJSONNode[];
}

export interface ModifyFormField {
  index: number;
  key: string;
  value: string;
  rawValue?: string;
  isJSON?: boolean;
  jsonTree?: ModifyJSONNode[];
}

export interface ModifyInspectResp {
  ok: boolean;
  error?: string;
  side: ModifySide;
  detectedFormat: string;
  method?: string;
  url?: string;
  statusCode?: number;
  rawQuery: string;
  query: ModifyKVItem[];
  headers: ModifyKVItem[];
  body: string;
  bodyIsJSON: boolean;
  jsonTree?: ModifyJSONNode[];
  bodyIsForm?: boolean;
  formFields?: ModifyFormField[];
}

export interface ModifyOpHit {
  index: number;
  scope: string;
  action: string;
  summary: string;
  remark?: string;
  enabled: boolean;
  changed: boolean;
  error?: string;
}

export interface ModifyPreviewResp {
  ok: boolean;
  error?: string;
  side: ModifySide;
  beforeQuery: string;
  afterQuery: string;
  beforeQItems: ModifyKVItem[];
  afterQItems: ModifyKVItem[];
  beforeHeaders: ModifyKVItem[];
  afterHeaders: ModifyKVItem[];
  beforeBody: string;
  afterBody: string;
  beforeBodyIsForm?: boolean;
  afterBodyIsForm?: boolean;
  beforeFormFields?: ModifyFormField[];
  afterFormFields?: ModifyFormField[];
  opHits: ModifyOpHit[];
  changedCount: number;
  queryChanged: boolean;
  headerChanged: boolean;
  bodyChanged: boolean;
}

export interface ModifyRecentQuery {
  url?: string;
  method?: string;
  wildcard?: boolean;
  q?: string;
  limit?: number;
}

export function fetchModifyRecent(
  query: ModifyRecentQuery,
  signal?: AbortSignal,
): Promise<ModifyRecentResp> {
  const qs = new URLSearchParams();
  if (query.url) qs.set('url', query.url);
  if (query.method) qs.set('method', query.method);
  qs.set('wildcard', query.wildcard === false ? '0' : '1');
  if (query.q) qs.set('q', query.q);
  qs.set('limit', String(query.limit ?? 25));
  return getJSON<ModifyRecentResp>(`/api/rewrite/modify/recent?${qs.toString()}`, {
    cache: 'no-store',
    signal,
  });
}

export function inspectModifySample(
  req: {
    flowId?: string;
    side: ModifySide;
    raw?: string;
    rawType?: ModifyRawType;
  },
  signal?: AbortSignal,
): Promise<ModifyInspectResp> {
  return postJSON<ModifyInspectResp>('/api/rewrite/modify/inspect', req, { signal });
}

export function previewModifySample(
  req: {
    flowId?: string;
    side: ModifySide;
    raw?: string;
    rawType?: ModifyRawType;
    mods: AssistModifyOpPayload[];
  },
  signal?: AbortSignal,
): Promise<ModifyPreviewResp> {
  return postJSON<ModifyPreviewResp>('/api/rewrite/modify/preview', req, { signal });
}

/** Converts a DetailJsonTree `$`-rooted path into backend ModifyOp path syntax. */
export function djtPathToModPath(djtPath: string): string {
  const s = djtPath.trim();
  if (!s || s === '$') return '';
  if (s.startsWith('$.')) return s.slice(2);
  if (s.startsWith('$[')) return s.slice(1);
  if (s.startsWith('$')) return s.slice(1);
  return s;
}

/** Converts numeric array indices in a ModifyOp JSON path to `[*]` wildcard segments. */
export function toWildcardPath(modPath: string): string {
  const replaced = modPath.replace(/\[\d+\]/g, '[*]');
  return replaced === modPath ? '' : replaced;
}

/** Parses segments of a DetailJsonTree path (e.g. `$.data.items[0]["a.b"]`). */
function parseDjtSegments(djtPath: string): Array<string | number> {
  const out: Array<string | number> = [];
  let i = djtPath.startsWith('$') ? 1 : 0;
  const len = djtPath.length;
  while (i < len) {
    const ch = djtPath[i];
    if (ch === '.') {
      i++;
      const start = i;
      while (i < len && djtPath[i] !== '.' && djtPath[i] !== '[') i++;
      if (i > start) out.push(djtPath.slice(start, i));
      continue;
    }
    if (ch === '[') {
      i++;
      if (djtPath[i] === '"' || djtPath[i] === "'") {
        const quote = djtPath[i];
        i++;
        let raw = '';
        while (i < len && djtPath[i] !== quote) {
          if (djtPath[i] === '\\' && i + 1 < len) {
            raw += djtPath[i] + djtPath[i + 1];
            i += 2;
          } else {
            raw += djtPath[i++];
          }
        }
        i++; // closing quote
        if (djtPath[i] === ']') i++;
        try {
          out.push(JSON.parse(`"${raw}"`) as string);
        } catch {
          out.push(raw);
        }
      } else {
        const start = i;
        while (i < len && djtPath[i] !== ']') i++;
        const tok = djtPath.slice(start, i).trim();
        if (djtPath[i] === ']') i++;
        if (/^\d+$/.test(tok)) out.push(Number(tok));
        else if (tok) out.push(tok);
      }
      continue;
    }
    const start = i;
    while (i < len && djtPath[i] !== '.' && djtPath[i] !== '[') i++;
    if (i > start) out.push(djtPath.slice(start, i));
  }
  return out;
}

export interface QJsonLookupResult {
  found: boolean;
  value: QJsonValue;
  valueType: 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array';
  rawValue: string;
}

/** Losslessly looks up a node in a parsed QJSONCore tree by its DetailJsonTree path. */
export function lookupQJsonByDjtPath(root: QJsonValue, djtPath: string): QJsonLookupResult | null {
  const segs = parseDjtSegments(djtPath);
  let cur: QJsonValue = root;
  for (const seg of segs) {
    if (cur === null || typeof cur !== 'object' || isQJsonNumber(cur)) return null;
    if (Array.isArray(cur)) {
      if (typeof seg !== 'number' || seg < 0 || seg >= cur.length) return null;
      cur = cur[seg];
    } else {
      if (typeof seg === 'number') return null;
      if (!Object.prototype.hasOwnProperty.call(cur, seg)) return null;
      cur = cur[seg];
    }
  }
  if (cur === null) {
    return { found: true, value: null, valueType: 'null', rawValue: 'null' };
  }
  if (typeof cur === 'boolean') {
    return { found: true, value: cur, valueType: 'boolean', rawValue: cur ? 'true' : 'false' };
  }
  if (isQJsonNumber(cur)) {
    return { found: true, value: cur, valueType: 'number', rawValue: cur.raw };
  }
  if (typeof cur === 'number') {
    return { found: true, value: cur, valueType: 'number', rawValue: String(cur) };
  }
  if (typeof cur === 'string') {
    return { found: true, value: cur, valueType: 'string', rawValue: cur };
  }
  if (Array.isArray(cur)) {
    return { found: true, value: cur, valueType: 'array', rawValue: stringifyQJson(cur, 2) };
  }
  return { found: true, value: cur, valueType: 'object', rawValue: stringifyQJson(cur, 2) };
}

/** Losslessly canonicalizes JSON strings (sorting keys, keeping 64-bit BigInts intact). */
export function prettyCanonicalJson(text: string): string {
  const trimmed = (text ?? '').trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
    return text.replace(/\r\n/g, '\n');
  }
  const parsed = parseQJson(trimmed, { tolerant: false });
  if (!parsed.ok) return text.replace(/\r\n/g, '\n');
  return stringifyQJson(sortQJsonKeys(parsed.value, 'asc'), 2);
}

interface DiffOp {
  kind: 'eq' | 'del' | 'add';
  text: string;
  lineA?: number;
  lineB?: number;
}

function lcsDiffLines(a: string[], b: string[], offA: number, offB: number): DiffOp[] {
  const m = a.length;
  const n = b.length;
  if (!m && !n) return [];
  if (!m) return b.map((t, j) => ({ kind: 'add', text: t, lineB: offB + j + 1 }));
  if (!n) return a.map((t, i) => ({ kind: 'del', text: t, lineA: offA + i + 1 }));

  if (m * n <= 250_000) {
    const cols = n + 1;
    const dp = new Int32Array((m + 1) * cols);
    for (let i = m - 1; i >= 0; i--) {
      const row = i * cols;
      const next = (i + 1) * cols;
      for (let j = n - 1; j >= 0; j--) {
        if (a[i] === b[j]) {
          dp[row + j] = dp[next + j + 1] + 1;
        } else {
          dp[row + j] = dp[next + j] >= dp[row + j + 1] ? dp[next + j] : dp[row + j + 1];
        }
      }
    }
    const ops: DiffOp[] = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ kind: 'eq', text: a[i], lineA: offA + i + 1, lineB: offB + j + 1 });
        i++;
        j++;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        ops.push({ kind: 'del', text: a[i], lineA: offA + i + 1 });
        i++;
      } else {
        ops.push({ kind: 'add', text: b[j], lineB: offB + j + 1 });
        j++;
      }
    }
    while (i < m) {
      ops.push({ kind: 'del', text: a[i], lineA: offA + i + 1 });
      i++;
    }
    while (j < n) {
      ops.push({ kind: 'add', text: b[j], lineB: offB + j + 1 });
      j++;
    }
    return ops;
  }

  // Fallback for very large diffs: emit deletions then additions.
  const ops: DiffOp[] = [];
  for (let i = 0; i < m; i++) ops.push({ kind: 'del', text: a[i], lineA: offA + i + 1 });
  for (let j = 0; j < n; j++) ops.push({ kind: 'add', text: b[j], lineB: offB + j + 1 });
  return ops;
}

export interface UnifiedDiffOptions {
  contextLines?: number;
  labelBefore?: string;
  labelAfter?: string;
  canonicalizeJson?: boolean;
}

/**
 * Computes a clean unified diff string compatible with RuleCodeEditor diffMode.
 * Returns empty string when inputs are semantically identical.
 */
export function buildUnifiedDiff(
  beforeRaw: string,
  afterRaw: string,
  opts: UnifiedDiffOptions = {},
): string {
  const canonical = opts.canonicalizeJson !== false;
  const before = canonical ? prettyCanonicalJson(beforeRaw) : beforeRaw.replace(/\r\n/g, '\n');
  const after = canonical ? prettyCanonicalJson(afterRaw) : afterRaw.replace(/\r\n/g, '\n');
  if (before === after) return '';

  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < start; i++) ops.push({ kind: 'eq', text: a[i], lineA: i + 1, lineB: i + 1 });
  if (start <= endA || start <= endB) {
    ops.push(...lcsDiffLines(a.slice(start, endA + 1), b.slice(start, endB + 1), start, start));
  }
  for (let i = endA + 1, j = endB + 1; i < a.length; i++, j++) {
    ops.push({ kind: 'eq', text: a[i], lineA: i + 1, lineB: j + 1 });
  }

  const ctx = Math.max(0, opts.contextLines ?? 2);
  const keep = new Uint8Array(ops.length);
  let hasChange = false;
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].kind === 'eq') continue;
    hasChange = true;
    const from = Math.max(0, i - ctx);
    const to = Math.min(ops.length - 1, i + ctx);
    for (let k = from; k <= to; k++) keep[k] = 1;
  }
  if (!hasChange) return '';

  const lines: string[] = [];
  if (opts.labelBefore || opts.labelAfter) {
    lines.push(`--- ${opts.labelBefore ?? 'before'}`);
    lines.push(`+++ ${opts.labelAfter ?? 'after'}`);
  }

  let i = 0;
  while (i < ops.length) {
    if (!keep[i]) {
      i++;
      continue;
    }
    const hunkStart = i;
    while (i < ops.length && keep[i]) i++;
    const slice = ops.slice(hunkStart, i);

    let startA = 0;
    let startB = 0;
    let countA = 0;
    let countB = 0;
    for (const op of slice) {
      if (op.kind !== 'add') {
        if (!startA) startA = op.lineA ?? 1;
        countA++;
      }
      if (op.kind !== 'del') {
        if (!startB) startB = op.lineB ?? 1;
        countB++;
      }
    }
    lines.push(`@@ -${startA || 1},${countA} +${startB || 1},${countB} @@`);
    for (const op of slice) {
      if (op.kind === 'del') lines.push(`-${op.text}`);
      else if (op.kind === 'add') lines.push(`+${op.text}`);
      else lines.push(` ${op.text}`);
    }
  }

  return lines.join('\n');
}

function kvListToText(items: ModifyKVItem[], sep: string): string {
  return (items ?? []).map((it) => `${it.key}${sep}${it.value}`).join('\n');
}

/** Builds a combined unified diff across Query, Headers, and Body sections. */
export function buildModifyPreviewDiffText(
  preview: ModifyPreviewResp | null,
  showContext: boolean,
): string {
  if (!preview || !preview.ok) return '';
  const ctx = showContext ? 2 : 0;
  const sections: string[] = [];

  if (preview.queryChanged) {
    const qBefore = kvListToText(preview.beforeQItems, '=');
    const qAfter = kvListToText(preview.afterQItems, '=');
    const diff = buildUnifiedDiff(qBefore, qAfter, {
      contextLines: ctx,
      labelBefore: 'query (before)',
      labelAfter: 'query (after)',
      canonicalizeJson: false,
    });
    if (diff) sections.push(diff);
  }

  if (preview.headerChanged) {
    const hBefore = kvListToText(preview.beforeHeaders, ': ');
    const hAfter = kvListToText(preview.afterHeaders, ': ');
    const diff = buildUnifiedDiff(hBefore, hAfter, {
      contextLines: ctx,
      labelBefore: 'headers (before)',
      labelAfter: 'headers (after)',
      canonicalizeJson: false,
    });
    if (diff) sections.push(diff);
  }

  if (preview.bodyChanged) {
    const diff = buildUnifiedDiff(preview.beforeBody, preview.afterBody, {
      contextLines: ctx,
      labelBefore: 'body (before)',
      labelAfter: 'body (after)',
      canonicalizeJson: true,
    });
    if (diff) sections.push(diff);
  }

  return sections.join('\n\n');
}

/** Formats a concise English summary for toast/broadcast fallback when op hits arrive. */
export function formatModifyOpSummary(op: AssistModifyOpPayload): string {
  const k = op.key || op.field || '';
  switch (op.action) {
    case 'set':
    case 'formSet':
    case 'jsonSet':
      return `${op.scope}.${op.action} ${k}=${op.value ?? ''}`;
    case 'formJsonSet':
      return `form[${op.field ?? ''}].${k}=${op.value ?? ''}`;
    case 'remove':
    case 'formRemove':
    case 'jsonRemove':
      return `${op.scope}.${op.action} ${k}`;
    case 'formJsonRemove':
      return `form[${op.field ?? ''}].remove ${k}`;
    case 'replace':
    case 'formReplace':
    case 'textReplace':
      return `${op.scope}.${op.action} ${op.pattern ?? ''} -> ${op.replace ?? ''}`;
    default:
      return `${op.scope}.${op.action}`;
  }
}
