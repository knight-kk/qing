// ============================================================
// 10-row Structured Search builder + pure matcher + server full-text
// search (`/api/flows/search` + history/file cursor chunking + SSE rescan).
// Ported from legacy `flow_list.js` + `main_events_search.js` (M1-Parity #20).
// Zero hardcoded CJK literals.
// ============================================================
import type { FlowSummary } from '../../lib/flow-filter';
import type { I18nKey } from '../../lib/i18n.svelte';
import { flowURL, getHeaderValue } from './flow-columns';
import { HIGHLIGHT_LABEL_KEYS, type HighlightColor } from './flow-highlights';

export type SearchTranslator = (key: I18nKey, params?: Record<string, string | number>) => string;
const fallbackSearchTr: SearchTranslator = (key, params) => {
  if (!params) return key;
  return `${key}(${Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join(',')})`;
};

export const FIND_MAX_RULES = 10;

export const FIND_FIELDS = [
  { value: 'all', labelKey: 'common.all' },
  { value: 'url', staticLabel: 'URL' },
  { value: 'method', labelKey: 'fl.find_method' },
  { value: 'reqType', labelKey: 'fl.find_req_type' },
  { value: 'reqHeader', labelKey: 'fl.find_req_header' },
  { value: 'reqBody', labelKey: 'fl.find_req_body' },
  { value: 'respType', labelKey: 'fl.find_resp_type' },
  { value: 'respHeader', labelKey: 'fl.find_resp_header' },
  { value: 'respBody', labelKey: 'fl.find_resp_body' },
  { value: 'status', labelKey: 'fl.find_status' },
  { value: 'server', labelKey: 'fl.find_server' },
  { value: 'client', labelKey: 'fl.find_client' },
  { value: 'highlight', labelKey: 'fl.find_highlight' },
  { value: 'interceptor', labelKey: 'fl.find_interceptor' },
  { value: 'note', labelKey: 'fl.find_note' },
  { value: 'console', labelKey: 'fl.find_console' },
] as const;

export type SearchField = (typeof FIND_FIELDS)[number]['value'];

export const FIND_OPS = [
  { value: 'contains', labelKey: 'fl.op_contains' },
  { value: 'ncontains', labelKey: 'fl.op_ncontains' },
  { value: 'eq', labelKey: 'fl.op_eq' },
  { value: 'neq', labelKey: 'fl.op_neq' },
  { value: 'startsWith', labelKey: 'fl.op_starts_with' },
  { value: 'endsWith', labelKey: 'fl.op_ends_with' },
  { value: 'wildcard', labelKey: 'fl.op_wildcard' },
  { value: 'nwildcard', labelKey: 'fl.op_nwildcard' },
  { value: 'regex', labelKey: 'fl.op_regex' },
  { value: 'nregex', labelKey: 'fl.op_nregex' },
] as const;

export type SearchOp = (typeof FIND_OPS)[number]['value'];

export const FIND_OPS_TWO: ReadonlyArray<(typeof FIND_OPS)[number]> = FIND_OPS.slice(0, 2);

export const FIND_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'CONNECT', 'TRACE'] as const;
export const FIND_STATUSES = [
  '100', '101', '200', '201', '202', '204', '206',
  '301', '302', '303', '304', '307', '308',
  '400', '401', '403', '404', '405', '406', '408', '409', '410', '412', '413', '415', '418', '422', '429',
  '500', '501', '502', '503', '504', '505',
] as const;

export const FIND_PICK_FIELDS: ReadonlySet<SearchField> = new Set<SearchField>([
  'method',
  'status',
  'highlight',
  'interceptor',
]);

export const FIND_BODY_FIELDS: ReadonlySet<SearchField> = new Set<SearchField>([
  'all',
  'reqBody',
  'respBody',
]);

export const FIND_SERVER_FIELDS: ReadonlySet<SearchField> = new Set<SearchField>([
  'all', 'url', 'method', 'status', 'reqType', 'reqHeader', 'reqBody',
  'respType', 'respHeader', 'respBody', 'highlight', 'interceptor',
  'note', 'console', 'server', 'client',
]);

export interface SearchRule {
  id: string;
  enabled: boolean;
  field: SearchField;
  op: SearchOp;
  value: string | string[];
  cs: boolean;
  deep: boolean;
}

export interface ServerSearchState {
  ids: Set<string> | null;
  total: number;
  scanned: number;
  fileScanned: number;
  totalFlows: number;
  truncated: boolean;
  pending: boolean;
  err: string;
  searchGen: number;
}

export interface SearchProgressStatus {
  visible: boolean;
  text: string;
  pending: boolean;
  error: string;
  hits: number;
  scanned: number;
  totalFlows: number;
  truncated: boolean;
}

let ruleSeq = 0;

export function createSearchRule(partial: Partial<SearchRule> = {}): SearchRule {
  const field = partial.field ?? 'all';
  const isPick = FIND_PICK_FIELDS.has(field);
  return {
    id: partial.id ?? `sr-${++ruleSeq}`,
    enabled: partial.enabled ?? true,
    field,
    op: partial.op ?? 'contains',
    value: partial.value ?? (isPick ? [] : ''),
    cs: partial.cs ?? false,
    deep: partial.deep ?? false,
  };
}

export function createEmptyServerSearchState(): ServerSearchState {
  return {
    ids: null,
    total: 0,
    scanned: 0,
    fileScanned: 0,
    totalFlows: 0,
    truncated: false,
    pending: false,
    err: '',
    searchGen: 0,
  };
}

export function isSearchRuleActive(r: SearchRule): boolean {
  if (!r || !r.enabled) return false;
  if (Array.isArray(r.value)) return r.value.length > 0;
  return String(r.value || '').trim().length > 0;
}

export function getPickValues(field: SearchField, tr: SearchTranslator = fallbackSearchTr): string[] {
  if (field === 'method') return [...FIND_METHODS];
  if (field === 'status') return [...FIND_STATUSES];
  if (field === 'highlight') {
    const keys: HighlightColor[] = ['', 'red', 'yellow', 'green', 'blue', 'teal', 'strike'];
    return keys.map((k) => tr(HIGHLIGHT_LABEL_KEYS[k] as I18nKey));
  }
  if (field === 'interceptor') {
    return [
      tr('fl.itc_mirror'),
      tr('fl.itc_gate'),
      tr('fl.itc_rewrite'),
      tr('fl.itc_breakpoint'),
      tr('fl.itc_script'),
    ];
  }
  return [];
}

// ============================================================
// Pure Body Hygiene & Regex Cache (matches legacy `flow_list.js`)
// ============================================================
const BINARY_CT_RE =
  /^(image\/(?!svg\+xml\b)|audio\/|video\/|font\/|application\/(x-protobuf|protobuf|grpc|zip|gzip|x-7z-compressed|x-rar-compressed|x-tar|pdf|wasm|vnd\.ms-|x-msdownload|x-font-))/i;
const B64_RUN_RE = /[A-Za-z0-9+/]{64,}={0,2}|eyJ[A-Za-z0-9\-_]{20,}(?:\.[A-Za-z0-9\-_]{20,}){1,2}/g;

export function unEscapeUnicode(s: string): string {
  if (!s || !s.includes('\\u')) return s;
  return s.replace(/\\u([0-9a-fA-F]{4})/g, (_m, h: string) => String.fromCharCode(Number.parseInt(h, 16)));
}

export function bodyOpaqueForSearch(text: string, contentType: string): boolean {
  if (!text) return false;
  if (BINARY_CT_RE.test(String(contentType || ''))) return true;
  const probe = text.length > 4096 ? text.slice(0, 4096) : text;
  if (probe.includes('\uFFFD')) return true;
  let printable = 0;
  for (let i = 0; i < probe.length; i++) {
    const c = probe.charCodeAt(i);
    if (c === 9 || c === 10 || c === 13 || (c >= 32 && c !== 127) || c >= 0x2e80) printable++;
  }
  return printable / probe.length < 0.85;
}

function looksLikeBase64(run: string): boolean {
  let cls = 0;
  if (/[a-z]/.test(run)) cls++;
  if (/[A-Z]/.test(run)) cls++;
  if (/[0-9]/.test(run)) cls++;
  if (/[+/]/.test(run)) cls++;
  return cls >= 2;
}

export function stripLargeBase64(text: string): string {
  if (!text) return text;
  return text.replace(B64_RUN_RE, (m) => (looksLikeBase64(m) ? '' : m));
}

function bodyValues(f: FlowSummary, side: 'req' | 'resp', deep: boolean): string[] {
  const isReq = side === 'req';
  const text = isReq ? f.reqBody || '' : f.respBody || '';
  if (!text) return [''];
  const ct = isReq
    ? getHeaderValue(f.reqHeaders, 'content-type') || f.reqContentType || ''
    : f.respContentType || getHeaderValue(f.respHeaders, 'content-type') || '';
  if (bodyOpaqueForSearch(text, ct)) return [''];
  const clean = stripLargeBase64(text);
  if (!deep) return [clean.slice(0, 4000)];
  const out = [clean];
  const un = unEscapeUnicode(clean);
  if (un !== clean) out.push(un);
  return out;
}

function headerValues(list: ReadonlyArray<readonly [string, string]> | undefined): string[] {
  if (!list || list.length === 0) return [''];
  const arr: string[] = [];
  for (const h of list) {
    if (!h || h.length < 2) continue;
    arr.push(`${h[0]}: ${h[1]}`);
    arr.push(`${h[0]}:${h[1]}`);
  }
  return arr.length > 0 ? arr : [''];
}

function hostPortValues(ip: string | undefined, port: number | undefined): string[] {
  if (!ip) return [''];
  return port ? [ip, `${ip}:${port}`] : [ip];
}

function interceptorValues(f: FlowSummary, tr: SearchTranslator = fallbackSearchTr): string[] {
  const list = f.interceptors || [];
  if (list.length === 0) return [''];
  const labelMap: Record<string, string> = {
    gate: tr('fl.itc_gate'),
    rewrite: tr('fl.itc_rewrite'),
    mapLocal: tr('fl.itc_rewrite'),
    breakpoint: tr('fl.itc_breakpoint'),
    mirror: tr('fl.itc_mirror'),
    script: tr('fl.itc_script'),
  };
  const out: string[] = [];
  for (const k of list) {
    const lbl = labelMap[k] || k;
    if (lbl && !out.includes(lbl)) out.push(lbl);
  }
  return out.length > 0 ? out : [''];
}

function consoleValues(f: FlowSummary): string[] {
  const lines: string[] = [];
  if (Array.isArray(f.notes)) {
    for (const n of f.notes) if (n) lines.push(String(n));
  }
  if (f.error) lines.push(String(f.error));
  if (Array.isArray(f.scriptLogs)) {
    for (const e of f.scriptLogs) {
      if (e?.ruleName) lines.push(String(e.ruleName));
      if (Array.isArray(e?.logs)) {
        for (const l of e.logs) if (l != null && l !== '') lines.push(String(l));
      }
      if (e?.error) lines.push(String(e.error));
    }
  }
  return lines;
}

export function getSearchFieldValues(
  f: FlowSummary,
  field: SearchField,
  deep = false,
  tr: SearchTranslator = fallbackSearchTr,
): string[] {
  switch (field) {
    case 'all': {
      const parts = [
        flowURL(f),
        f.host || '',
        f.method || '',
        String(f.statusCode || ''),
        getHeaderValue(f.reqHeaders, 'content-type') || f.reqContentType || '',
        f.respContentType || '',
        f.remark || '',
      ];
      if (f.highlight) {
        const key = HIGHLIGHT_LABEL_KEYS[f.highlight as HighlightColor];
        if (key) parts.push(tr(key as I18nKey));
      }
      parts.push(...interceptorValues(f, tr));
      parts.push(...hostPortValues(f.serverIP, f.serverPort));
      parts.push(...hostPortValues(f.clientIP, f.clientPort));
      parts.push(...consoleValues(f));
      parts.push(...headerValues(f.reqHeaders), ...headerValues(f.respHeaders));
      parts.push(...bodyValues(f, 'req', deep), ...bodyValues(f, 'resp', deep));
      const out = parts.filter(Boolean);
      return out.length > 0 ? out : [''];
    }
    case 'url':
      return [flowURL(f)];
    case 'method':
      return [f.method || ''];
    case 'reqType':
      return [getHeaderValue(f.reqHeaders, 'content-type') || f.reqContentType || ''];
    case 'reqHeader':
      return headerValues(f.reqHeaders);
    case 'reqBody':
      return bodyValues(f, 'req', deep);
    case 'respType':
      return [f.respContentType || getHeaderValue(f.respHeaders, 'content-type') || ''];
    case 'respHeader':
      return headerValues(f.respHeaders);
    case 'respBody':
      return bodyValues(f, 'resp', deep);
    case 'status':
      return [String(f.statusCode || '')];
    case 'server':
      return hostPortValues(f.serverIP, f.serverPort);
    case 'client':
      return hostPortValues(f.clientIP, f.clientPort);
    case 'highlight': {
      const k = (f.highlight || '') as HighlightColor;
      const lblKey = HIGHLIGHT_LABEL_KEYS[k] ?? 'fl.hl_none';
      return [tr(lblKey as I18nKey)];
    }
    case 'interceptor':
      return interceptorValues(f, tr);
    case 'note':
      return [f.remark || ''];
    case 'console': {
      const lines = consoleValues(f);
      return lines.length > 0 ? lines : [''];
    }
  }
}

// Bounded LRU regex cache
const RX_CACHE_MAX = 128;
const rxCache = new Map<string, RegExp | null>();

function getCachedRx(key: string, build: () => RegExp): RegExp | null {
  const hit = rxCache.get(key);
  if (hit !== undefined) {
    rxCache.delete(key);
    rxCache.set(key, hit);
    return hit;
  }
  let rx: RegExp | null = null;
  try {
    rx = build();
  } catch {
    rx = null;
  }
  rxCache.set(key, rx);
  if (rxCache.size > RX_CACHE_MAX) {
    const oldest = rxCache.keys().next().value;
    if (oldest !== undefined) rxCache.delete(oldest);
  }
  return rx;
}

export function wildcardToRegExp(pat: string, cs = false): RegExp | null {
  const key = `w${cs ? '1' : '0'}\0${pat}`;
  return getCachedRx(key, () => {
    const escaped = pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${escaped}$`, cs ? '' : 'i');
  });
}

export function compileSearchRegExp(pat: string, cs = false): RegExp | null {
  const key = `r${cs ? '1' : '0'}\0${pat}`;
  return getCachedRx(key, () => new RegExp(pat, cs ? '' : 'i'));
}

export function matchSearchRule(
  f: FlowSummary,
  r: SearchRule,
  tr: SearchTranslator = fallbackSearchTr,
): boolean {
  const op = r.op;
  const cs = r.cs;
  const negate = op === 'ncontains' || op === 'neq' || op === 'nwildcard' || op === 'nregex';
  const targets = Array.isArray(r.value) ? r.value : [String(r.value ?? '')];
  const vals = getSearchFieldValues(f, r.field, r.deep, tr);

  let hit = false;
  outer: for (let vi = 0; vi < vals.length; vi++) {
    const s = String(vals[vi]);
    const sLow = cs ? s : s.toLowerCase();
    for (let ti = 0; ti < targets.length; ti++) {
      const tgt = String(targets[ti]);
      const tLow = cs ? tgt : tgt.toLowerCase();
      let matched = false;
      switch (op) {
        case 'contains':
        case 'ncontains':
          matched = cs ? s.includes(tgt) : sLow.includes(tLow);
          break;
        case 'eq':
        case 'neq':
          matched = cs ? s === tgt : sLow === tLow;
          break;
        case 'startsWith':
          matched = cs ? s.startsWith(tgt) : sLow.startsWith(tLow);
          break;
        case 'endsWith':
          matched = cs ? s.endsWith(tgt) : sLow.endsWith(tLow);
          break;
        case 'wildcard':
        case 'nwildcard': {
          const rx = wildcardToRegExp(tgt, cs);
          matched = Boolean(rx && rx.test(s));
          break;
        }
        case 'regex':
        case 'nregex': {
          const rx = compileSearchRegExp(tgt, cs);
          matched = Boolean(rx && rx.test(s));
          break;
        }
      }
      if (matched) {
        hit = true;
        break outer;
      }
    }
  }
  return negate ? !hit : hit;
}

export function matchesSearchRules(
  f: FlowSummary,
  rules: readonly SearchRule[],
  orMode: boolean,
  srvIds?: ReadonlySet<string> | null,
  useServerForRule?: (r: SearchRule) => boolean,
  tr: SearchTranslator = fallbackSearchTr,
): boolean {
  const active = rules.filter(isSearchRuleActive);
  if (active.length === 0) return true;
  const isOr = orMode && active.length > 1;

  if (isOr) {
    for (const r of active) {
      if (srvIds && useServerForRule?.(r)) {
        if (srvIds.has(String(f.id))) return true;
        continue;
      }
      if (matchSearchRule(f, r, tr)) return true;
    }
    return false;
  }

  for (const r of active) {
    if (srvIds && useServerForRule?.(r)) {
      if (!srvIds.has(String(f.id))) return false;
      continue;
    }
    if (!matchSearchRule(f, r, tr)) return false;
  }
  return true;
}

// ============================================================
// Server Search API (`/api/flows/search`, history/file cursor chunking, SSE rescan)
// ============================================================
export function mapServerOp(op: SearchOp): { op: string; negate: boolean } {
  switch (op) {
    case 'ncontains':
      return { op: 'contains', negate: true };
    case 'neq':
      return { op: 'eq', negate: true };
    case 'nwildcard':
      return { op: 'wildcard', negate: true };
    case 'nregex':
      return { op: 'regex', negate: true };
    case 'eq':
    case 'startsWith':
    case 'endsWith':
    case 'wildcard':
    case 'regex':
      return { op, negate: false };
    default:
      return { op: 'contains', negate: false };
  }
}

interface SearchApiResponse {
  ids?: string[];
  truncated?: boolean;
  scanned?: number;
  fileScanned?: number;
  totalFlows?: number;
  nextCursor?: number;
}

export function buildServerSearchPath(
  basePath: string,
  value: string,
  field: SearchField,
  op: string,
  negate: boolean,
  cs: boolean,
  deep: boolean,
  extra?: { cursor?: number; chunk?: number; ids?: string[] },
): string {
  const qs = new URLSearchParams();
  qs.set('q', value);
  qs.set('fields', field);
  qs.set('op', op);
  qs.set('cs', cs ? '1' : '0');
  qs.set('deep', deep ? '1' : '0');
  qs.set('negate', negate ? '1' : '0');
  if (extra?.cursor !== undefined) qs.set('cursor', String(extra.cursor));
  if (extra?.chunk !== undefined) qs.set('chunk', String(extra.chunk));
  if (extra?.ids && extra.ids.length > 0) qs.set('ids', extra.ids.join(','));
  return `${basePath}?${qs.toString()}`;
}

async function runSingleRuleOnServer(
  basePath: string,
  rule: SearchRule,
  signal: AbortSignal,
  extra?: { cursor?: number; chunk?: number; ids?: string[] },
): Promise<{
  ids: Set<string>;
  truncated: boolean;
  scanned: number;
  fileScanned: number;
  totalFlows: number;
  nextCursor: number;
}> {
  const vals = Array.isArray(rule.value) ? rule.value : [String(rule.value ?? '')];
  const m = mapServerOp(rule.op);
  let acc: Set<string> | null = null;
  let truncated = false;
  let scanned = 0;
  let fileScanned = 0;
  let totalFlows = 0;
  let nextCursor = extra?.cursor ?? 0;

  const { getJSON } = await import('../../lib/api/http');
  for (const v of vals) {
    const path = buildServerSearchPath(basePath, v, rule.field, m.op, m.negate, rule.cs, rule.deep, extra);
    const j = await getJSON<SearchApiResponse>(path, { signal, cache: 'no-store' });
    const set = new Set((Array.isArray(j.ids) ? j.ids : []).map(String));
    if (acc === null) {
      acc = set;
    } else if (m.negate) {
      for (const id of Array.from(acc)) {
        if (!set.has(id)) acc.delete(id);
      }
    } else {
      for (const id of set) acc.add(id);
    }
    truncated = truncated || Boolean(j.truncated);
    scanned = Math.max(scanned, Number(j.scanned) || 0);
    fileScanned = Math.max(fileScanned, Number(j.fileScanned) || 0);
    totalFlows = Math.max(totalFlows, Number(j.totalFlows) || 0);
    nextCursor = Math.max(nextCursor, Number(j.nextCursor) || 0);
  }
  return { ids: acc ?? new Set(), truncated, scanned, fileScanned, totalFlows, nextCursor };
}

export async function runServerSearch(
  basePath: string,
  rules: readonly SearchRule[],
  orMode: boolean,
  signal: AbortSignal,
  extra?: { cursor?: number; chunk?: number; ids?: string[] },
): Promise<{
  ids: Set<string>;
  truncated: boolean;
  scanned: number;
  fileScanned: number;
  totalFlows: number;
  nextCursor: number;
}> {
  const active = rules.filter((r) => isSearchRuleActive(r) && FIND_SERVER_FIELDS.has(r.field));
  if (active.length === 0) {
    return { ids: new Set(), truncated: false, scanned: 0, fileScanned: 0, totalFlows: 0, nextCursor: 0 };
  }
  const parts = await Promise.all(active.map((r) => runSingleRuleOnServer(basePath, r, signal, extra)));
  let combined: Set<string> | null = null;
  let truncated = false;
  let scanned = 0;
  let fileScanned = 0;
  let totalFlows = 0;
  let nextCursor = 0;
  for (const p of parts) {
    if (combined === null) {
      combined = new Set(p.ids);
    } else if (orMode && active.length > 1) {
      for (const id of p.ids) combined.add(id);
    } else {
      for (const id of Array.from(combined)) {
        if (!p.ids.has(id)) combined.delete(id);
      }
    }
    truncated = truncated || p.truncated;
    scanned = Math.max(scanned, p.scanned);
    fileScanned = Math.max(fileScanned, p.fileScanned);
    totalFlows = Math.max(totalFlows, p.totalFlows);
    nextCursor = Math.max(nextCursor, p.nextCursor);
  }
  return { ids: combined ?? new Set(), truncated, scanned, fileScanned, totalFlows, nextCursor };
}

/** Format `#stFind` progress indicator text matching legacy `updateFindStats`. */
export function formatSearchProgress(
  sf: ServerSearchState,
  hasActiveServerRule: boolean,
  tr: SearchTranslator = fallbackSearchTr,
): SearchProgressStatus {
  const visible = hasActiveServerRule && (sf.pending || sf.ids !== null || Boolean(sf.err));
  if (!visible) {
    return { visible: false, text: '', pending: false, error: '', hits: 0, scanned: 0, totalFlows: 0, truncated: false };
  }
  let text = '';
  const hits = sf.ids?.size ?? 0;
  if (sf.err) {
    text = tr('ms.server_search_err', { err: sf.err });
  } else if (sf.ids === null) {
    text = tr('fl.searching');
  } else if (sf.totalFlows > 0) {
    text = tr('ms.scan_progress_total', { hits, scanned: sf.scanned, total: sf.totalFlows });
    if (sf.fileScanned > 0) text += tr('ms.scan_file_part', { n: sf.fileScanned });
    if (sf.pending) text += ` · ${tr('fl.searching')}`;
  } else {
    text = tr('ms.scan_progress', { hits, scanned: sf.scanned });
    if (sf.fileScanned > 0) text += tr('ms.scan_file_part', { n: sf.fileScanned });
    if (sf.truncated) text += tr('ms.scan_truncated');
    if (sf.pending) text += ` ${tr('fl.searching')}`;
  }
  return {
    visible: true,
    text,
    pending: sf.pending,
    error: sf.err,
    hits,
    scanned: sf.scanned,
    totalFlows: sf.totalFlows,
    truncated: sf.truncated,
  };
}

// ============================================================
// Legacy `/api/listui` RQ filter serialization round-trip
// ============================================================
const FIND_TO_RQ: Readonly<Record<SearchField, string>> = {
  all: 'all',
  url: 'url',
  method: 'method',
  status: 'status',
  reqType: 'reqMime',
  respType: 'resMime',
  reqHeader: 'reqHeader',
  reqBody: 'reqBody',
  respHeader: 'respHeader',
  respBody: 'respBody',
  server: 'remoteAddress',
  client: 'localAddress',
  highlight: 'highlight',
  interceptor: 'interceptor',
  note: 'comment',
  console: 'console',
};

const FIND_OP_TO_RQ: Readonly<Record<SearchOp, string>> = {
  contains: 'contains',
  ncontains: 'notContains',
  eq: 'equals',
  neq: 'notEquals',
  startsWith: 'startsWith',
  endsWith: 'endsWith',
  wildcard: 'wildcard',
  nwildcard: 'notWildcard',
  regex: 'regex',
  nregex: 'notRegex',
};

const RQ_TO_FIND: Record<string, SearchField> = Object.fromEntries(
  Object.entries(FIND_TO_RQ).map(([k, v]) => [v, k as SearchField]),
);
const RQ_OP_TO_FIND: Record<string, SearchOp> = Object.fromEntries(
  Object.entries(FIND_OP_TO_RQ).map(([k, v]) => [v, k as SearchOp]),
);

export interface LegacySavedFilterWire {
  name: string;
  options: {
    options: Array<{
      type: string;
      isEnabled: boolean;
      payload: {
        keyword: string;
        caseSensitive: boolean;
        deepSearch: boolean;
        matchType: string;
      };
    }>;
    logic: number;
  };
}

export function serializeSearchRulesToWire(
  name: string,
  rules: readonly SearchRule[],
  orMode: boolean,
): LegacySavedFilterWire {
  const active = rules.filter(isSearchRuleActive);
  return {
    name,
    options: {
      options: active.map((r) => ({
        type: FIND_TO_RQ[r.field] || 'all',
        isEnabled: r.enabled,
        payload: {
          keyword: Array.isArray(r.value) ? r.value.join(',') : String(r.value ?? ''),
          caseSensitive: r.cs,
          deepSearch: r.deep,
          matchType: FIND_OP_TO_RQ[r.op] || 'contains',
        },
      })),
      logic: orMode ? 1 : 0,
    },
  };
}

export function deserializeSearchRulesFromWire(
  wire: LegacySavedFilterWire,
): { rules: SearchRule[]; orMode: boolean; truncated: boolean } {
  const raw = wire.options?.options ?? [];
  const rules: SearchRule[] = [];
  for (const o of raw) {
    const field = RQ_TO_FIND[o.type] ?? 'all';
    const op = RQ_OP_TO_FIND[o.payload?.matchType] ?? 'contains';
    const kw = String(o.payload?.keyword ?? '');
    const value = FIND_PICK_FIELDS.has(field) ? kw.split(',').filter(Boolean) : kw;
    const rule = createSearchRule({
      enabled: o.isEnabled !== false,
      field,
      op,
      value,
      cs: Boolean(o.payload?.caseSensitive),
      deep: Boolean(o.payload?.deepSearch),
    });
    if (isSearchRuleActive(rule)) rules.push(rule);
  }
  const truncated = rules.length > FIND_MAX_RULES;
  return {
    rules: rules.slice(0, FIND_MAX_RULES),
    orMode: wire.options?.logic === 1,
    truncated,
  };
}
