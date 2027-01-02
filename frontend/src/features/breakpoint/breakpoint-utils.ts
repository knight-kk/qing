// ============================================================
// Breakpoint Rules & Executor Pure Helpers (Issue #9)
// Zero DOM mutations, zero fetch, zero CJK literals.
// ============================================================
import type { RuleCodeLanguage } from '../rules/code-editor-loader';
import { ensureAncestors, norm, planImportFolders } from '../rules/rule-folder-tree';

export type BreakpointPhase = 'request' | 'response';
export type BreakpointBodySide = 'req' | 'resp';
export type BreakpointBodyKind =
  | 'none'
  | 'text'
  | 'json'
  | 'form'
  | 'multipart'
  | 'image'
  | 'binary';
export type CountdownState = 'normal' | 'warn' | 'expired';
export type BreakpointExecTab = 'param' | 'stat' | 'hdr' | 'body' | 'raw';

export interface BreakpointItem {
  id: string;
  name: string;
  enabled: boolean;
  method: string;
  urlPattern: string;
  matchType?: string;
  wildcardEnabled?: boolean;
  filter?: string;
  onRequest: boolean;
  onResponse: boolean;
  folder?: string;
}

export interface BreakpointStore {
  enabled: boolean;
  folders: string[];
  items: BreakpointItem[];
}

export interface BpPart {
  index: number;
  name?: string;
  filename?: string;
  contentType?: string;
  size: number;
  origSize?: number;
  isImage?: boolean;
  isText?: boolean;
  replaced?: boolean;
  replacedSize?: number;
  replacedName?: string;
}

export interface PendingBreakpoint {
  id: string;
  seq: number;
  flowId: string;
  phase: BreakpointPhase;
  ruleId: string;
  ruleName: string;
  method: string;
  url: string;
  host: string;
  reqHeaders?: [string, string][];
  reqBody?: string;
  reqBodyType?: string;
  reqTruncated?: boolean;
  reqBodySize?: number;
  reqContentType?: string;
  reqBodyKind?: BreakpointBodyKind;
  reqBodyInline?: boolean;
  reqParts?: BpPart[];
  reqHasReplacement?: boolean;
  statusCode?: number;
  statusText?: string;
  respHeaders?: [string, string][];
  respBody?: string;
  respBodyType?: string;
  respBodySize?: number;
  respContentType?: string;
  respBodyKind?: BreakpointBodyKind;
  respBodyInline?: boolean;
  respParts?: BpPart[];
  respHasReplacement?: boolean;
  createdMs: number;
  deadlineMs: number;
  timeoutSec: number;
}

export interface BreakpointResolution {
  id: string;
  action: 'resume' | 'abort' | 'timeout';
  atMs: number;
  flowId: string;
  ruleName: string;
}

export interface BreakpointPendingResponse {
  enabled: boolean;
  pending: PendingBreakpoint[];
  resolutions: BreakpointResolution[];
}

export interface BreakpointAction {
  action: 'resume' | 'abort';
  noEdits?: boolean;
  draftOnly?: boolean;
  method?: string;
  url?: string;
  reqHeaders?: [string, string][];
  reqBody?: string;
  statusCode?: number;
  statusText?: string;
  respHeaders?: [string, string][];
  respBody?: string;
}

export interface BreakpointDraft {
  phase: BreakpointPhase;
  method: string;
  url: string;
  reqHeaders: [string, string][];
  reqBody: string;
  reqBodyType: string;
  statusCode: number;
  statusText: string;
  respHeaders: [string, string][];
  respBody: string;
  respBodyType: string;
  bodyLoaded: boolean;
  bodyDirty: boolean;
  bodyOrig: string;
  rawLoaded: boolean;
  rawText: string;
}

export interface CountdownInfo {
  leftSec: number;
  state: CountdownState;
  expired: boolean;
}

export interface PhaseToggleResult {
  ok: boolean;
  onRequest: boolean;
  onResponse: boolean;
}

export interface BreakpointExportPayload {
  _type: 'qing-breakpoints';
  _version: 2;
  folders: string[];
  items: BreakpointItem[];
}

export interface BreakpointImportResult {
  ok: boolean;
  folders: string[];
  addedItems: BreakpointItem[];
  addedCount: number;
}

export const BP_METHODS: readonly string[] = [
  '',
  'GET',
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
  'HEAD',
  'OPTIONS',
];

export const BP_STATUS_LIST: readonly number[] = [
  200, 201, 202, 204, 301, 302, 304, 400, 401, 403, 404, 405, 409, 418, 422, 429, 500, 501, 502,
  503, 504,
];

export const BP_STATUS_TEXTS: Readonly<Record<number, string>> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  304: 'Not Modified',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  418: "I'm a teapot",
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

export const BP_EXTEND_MAX_MS = 5 * 60 * 1000;
export const BP_INLINE_SYNC_MAX = 65_536;
export const BP_PREFILL_TTL_MS = 5_000;

export function newBreakpointId(): string {
  return `bp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function normalizeBreakpointMethod(raw: unknown): string {
  const s = String(raw ?? '')
    .trim()
    .toUpperCase();
  return s === 'ANY' ? '' : s;
}

export function normalizeBreakpointItem(
  raw: Partial<BreakpointItem>,
  fallbackName = 'Unnamed',
): BreakpointItem {
  const item: BreakpointItem = {
    id: String(raw.id ?? '').trim() || newBreakpointId(),
    name: String(raw.name ?? '').trim() || fallbackName,
    enabled: raw.enabled !== false,
    method: normalizeBreakpointMethod(raw.method),
    urlPattern: String(raw.urlPattern ?? '').trim(),
    onRequest: Boolean(raw.onRequest),
    onResponse: Boolean(raw.onResponse),
    folder: raw.folder ? norm(raw.folder) : '',
  };
  if (raw.matchType) item.matchType = String(raw.matchType);
  if (typeof raw.wildcardEnabled === 'boolean') item.wildcardEnabled = raw.wildcardEnabled;
  if (raw.filter) item.filter = String(raw.filter);
  return item;
}

export function normalizeBreakpointStore(raw: Partial<BreakpointStore> | null | undefined): BreakpointStore {
  const folders = ensureAncestors(Array.isArray(raw?.folders) ? raw.folders : []);
  const items = Array.isArray(raw?.items)
    ? raw.items
        .filter((it): it is BreakpointItem => Boolean(it && typeof it === 'object'))
        .map((it) => normalizeBreakpointItem(it))
    : [];
  return {
    enabled: Boolean(raw?.enabled),
    folders,
    items,
  };
}

export function folderOfBreakpoint(
  item: Pick<BreakpointItem, 'folder'>,
  folders: readonly string[],
): string {
  const fp = item.folder ? norm(item.folder) : '';
  return fp && folders.includes(fp) ? fp : '';
}

export function togglePhaseKeepingOne(
  current: { onRequest: boolean; onResponse: boolean },
  side: BreakpointPhase,
  checked: boolean,
): PhaseToggleResult {
  const nextReq = side === 'request' ? checked : current.onRequest;
  const nextResp = side === 'response' ? checked : current.onResponse;
  if (!nextReq && !nextResp) {
    return {
      ok: false,
      onRequest: current.onRequest,
      onResponse: current.onResponse,
    };
  }
  return {
    ok: true,
    onRequest: nextReq,
    onResponse: nextResp,
  };
}

export function matchBreakpointQuery(item: BreakpointItem, queryLower: string): boolean {
  const q = queryLower.trim().toLowerCase();
  if (!q) return true;
  return (
    (item.name || '').toLowerCase().includes(q) ||
    (item.urlPattern || '').toLowerCase().includes(q) ||
    (item.filter || '').toLowerCase().includes(q) ||
    (item.method || '').toLowerCase().includes(q)
  );
}

export function formatMatchCondition(
  item: Pick<BreakpointItem, 'method' | 'urlPattern' | 'filter'>,
  anyMethodLabel: string,
  anyUrlLabel: string,
): { isFilter: boolean; method: string; text: string } {
  if (item.filter && item.filter.trim()) {
    return { isFilter: true, method: anyMethodLabel, text: item.filter.trim() };
  }
  const normMethod = normalizeBreakpointMethod(item.method);
  return {
    isFilter: false,
    method: normMethod || anyMethodLabel,
    text: item.urlPattern?.trim() || anyUrlLabel,
  };
}

export function moveItemWithinFolder(
  items: readonly BreakpointItem[],
  id: string,
  dir: -1 | 1,
  folders: readonly string[],
): BreakpointItem[] {
  const arr = items.slice();
  const i = arr.findIndex((x) => x.id === id);
  if (i < 0) return arr;
  const f = folderOfBreakpoint(arr[i], folders);
  let j = i + dir;
  while (j >= 0 && j < arr.length && folderOfBreakpoint(arr[j], folders) !== f) {
    j += dir;
  }
  if (j < 0 || j >= arr.length) return arr;
  const tmp = arr[i];
  arr[i] = arr[j];
  arr[j] = tmp;
  return arr;
}

export function statusTextForCode(code: number): string {
  return BP_STATUS_TEXTS[code] ?? '';
}

export function formatByteSize(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

export function isPendingExpired(
  p: Pick<PendingBreakpoint, 'deadlineMs'> | null | undefined,
  nowMs = Date.now(),
): boolean {
  return Boolean(p && p.deadlineMs && nowMs > Number(p.deadlineMs));
}

export function computeCountdown(
  deadlineMs: number | undefined,
  nowMs = Date.now(),
): CountdownInfo {
  const dl = Number(deadlineMs) || 0;
  if (dl <= 0) return { leftSec: 0, state: 'normal', expired: false };
  if (nowMs > dl) return { leftSec: 0, state: 'expired', expired: true };
  const leftSec = Math.max(0, Math.ceil((dl - nowMs) / 1000));
  return {
    leftSec,
    state: leftSec <= 10 ? 'warn' : 'normal',
    expired: false,
  };
}

export function isExtendCapped(
  p: Pick<PendingBreakpoint, 'createdMs' | 'timeoutSec' | 'deadlineMs'> | null | undefined,
): boolean {
  if (!p) return false;
  const cap = Number(p.createdMs || 0) + Number(p.timeoutSec || 60) * 1000 + BP_EXTEND_MAX_MS;
  return Number(p.deadlineMs || 0) >= cap;
}

export function filterPendingByPhase(
  list: readonly PendingBreakpoint[],
  phase: BreakpointPhase,
): PendingBreakpoint[] {
  return list.filter((p) => (p.phase || 'request') === phase);
}

export function bodySideOf(p: Pick<PendingBreakpoint, 'phase'>): BreakpointBodySide {
  return p.phase === 'response' ? 'resp' : 'req';
}

export function bodyKindOf(p: PendingBreakpoint): BreakpointBodyKind {
  return (p.phase === 'response' ? p.respBodyKind : p.reqBodyKind) || 'none';
}

export function bodyPartsOf(p: PendingBreakpoint): BpPart[] {
  return (p.phase === 'response' ? p.respParts : p.reqParts) || [];
}

export function bodySizeOf(p: PendingBreakpoint): number {
  return Number(p.phase === 'response' ? p.respBodySize : p.reqBodySize) || 0;
}

export function bodyContentTypeOf(p: PendingBreakpoint): string {
  return (p.phase === 'response' ? p.respContentType : p.reqContentType) || '';
}

export function hasBodyReplacement(p: PendingBreakpoint): boolean {
  return Boolean(p.phase === 'response' ? p.respHasReplacement : p.reqHasReplacement);
}

export function isBinaryOrMultipartKind(kind: BreakpointBodyKind): boolean {
  return kind === 'multipart' || kind === 'image' || kind === 'binary';
}

export function createDraftFromPending(p: PendingBreakpoint): BreakpointDraft {
  const isResp = p.phase === 'response';
  const bodySize = Number(isResp ? p.respBodySize : p.reqBodySize) || 0;
  const bodyInline = Boolean(isResp ? p.respBodyInline : p.reqBodyInline);
  const origBody = isResp ? p.respBody || '' : p.reqBody || '';
  return {
    phase: isResp ? 'response' : 'request',
    method: p.method || '',
    url: p.url || '',
    reqHeaders: (p.reqHeaders || []).map(([k, v]) => [k, v]),
    reqBody: p.reqBody || '',
    reqBodyType: p.reqBodyType || 'text',
    statusCode: p.statusCode || 200,
    statusText: p.statusText || '',
    respHeaders: (p.respHeaders || []).map(([k, v]) => [k, v]),
    respBody: p.respBody || '',
    respBodyType: p.respBodyType || 'text',
    bodyLoaded: bodyInline || bodySize === 0,
    bodyDirty: false,
    bodyOrig: origBody,
    rawLoaded: false,
    rawText: '',
  };
}

function serializePairs(arr: readonly [string, string][] | undefined): string {
  return (arr || []).map((kv) => `${kv[0] ?? ''}=${kv[1] ?? ''}`).join('\u0001');
}

export function isDraftDirty(
  p: PendingBreakpoint | null | undefined,
  d: BreakpointDraft | null | undefined,
): boolean {
  if (!p || !d) return false;
  const normVal = (v: unknown): string => String(v == null ? '' : v);
  if (p.phase === 'request') {
    if (normVal(d.method) !== normVal(p.method) || normVal(d.url) !== normVal(p.url)) return true;
    if (d.bodyDirty || hasBodyReplacement(p)) return true;
    return serializePairs(d.reqHeaders) !== serializePairs(p.reqHeaders);
  }
  if (
    normVal(d.statusCode) !== normVal(p.statusCode) ||
    normVal(d.statusText) !== normVal(p.statusText)
  ) {
    return true;
  }
  if (d.bodyDirty || hasBodyReplacement(p)) return true;
  return serializePairs(d.respHeaders) !== serializePairs(p.respHeaders);
}

export function buildResolveAction(
  action: 'resume' | 'abort',
  p: PendingBreakpoint,
  d: BreakpointDraft,
  opts?: { applyEdits?: boolean; draftOnly?: boolean },
): BreakpointAction {
  const payload: BreakpointAction = { action };
  if (opts?.draftOnly) payload.draftOnly = true;
  if (action !== 'resume') return payload;
  if (opts?.applyEdits === false) {
    payload.noEdits = true;
    return payload;
  }
  const normVal = (v: unknown): string => String(v == null ? '' : v);
  if (p.phase === 'request') {
    if (normVal(d.method) !== normVal(p.method)) payload.method = d.method || '';
    if (normVal(d.url) !== normVal(p.url)) payload.url = d.url || '';
    if (serializePairs(d.reqHeaders) !== serializePairs(p.reqHeaders)) {
      payload.reqHeaders = d.reqHeaders.filter(([k]) => String(k).trim() !== '');
    }
    if (d.bodyDirty && d.bodyLoaded) {
      payload.reqBody = d.reqBody ?? '';
    }
  } else {
    if (normVal(d.statusCode) !== normVal(p.statusCode)) payload.statusCode = d.statusCode || 200;
    if (normVal(d.statusText) !== normVal(p.statusText)) payload.statusText = d.statusText || '';
    if (serializePairs(d.respHeaders) !== serializePairs(p.respHeaders)) {
      payload.respHeaders = d.respHeaders.filter(([k]) => String(k).trim() !== '');
    }
    if (d.bodyDirty && d.bodyLoaded) {
      payload.respBody = d.respBody ?? '';
    }
  }
  return payload;
}

export function shouldDraftSyncBody(text: string): boolean {
  return (text || '').length <= BP_INLINE_SYNC_MAX;
}

export function draftBodyOf(d: BreakpointDraft): string {
  return d.phase === 'response' ? d.respBody : d.reqBody;
}

export function withDraftBody(d: BreakpointDraft, value: string): BreakpointDraft {
  const bodyDirty = value !== (d.bodyOrig ?? '');
  return d.phase === 'response'
    ? { ...d, respBody: value, bodyLoaded: true, bodyDirty }
    : { ...d, reqBody: value, bodyLoaded: true, bodyDirty };
}

export function parseQueryUrl(url: string): { base: string; pairs: [string, string][] } {
  const raw = String(url ?? '');
  const idx = raw.indexOf('?');
  if (idx < 0) return { base: raw, pairs: [] };
  const base = raw.slice(0, idx);
  const query = raw.slice(idx + 1);
  const pairs: [string, string][] = [];
  for (const part of query.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq < 0) {
      pairs.push([safeDecodeURIComponent(part), '']);
    } else {
      pairs.push([safeDecodeURIComponent(part.slice(0, eq)), safeDecodeURIComponent(part.slice(eq + 1))]);
    }
  }
  return { base, pairs };
}

function safeDecodeURIComponent(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function buildQueryUrl(base: string, pairs: readonly [string, string][]): string {
  const parts = pairs
    .filter(([k]) => String(k).trim() !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  return parts.length > 0 ? `${base}?${parts.join('&')}` : base;
}

function decodeFormComponent(s: string): string {
  return safeDecodeURIComponent(String(s ?? '').replace(/\+/g, '%20'));
}

export function parseFormBody(raw: string): [string, string][] {
  if (!raw) return [];
  return String(raw)
    .split('&')
    .filter((seg) => seg !== '')
    .map((seg) => {
      const eq = seg.indexOf('=');
      if (eq < 0) return [decodeFormComponent(seg), ''] as [string, string];
      return [decodeFormComponent(seg.slice(0, eq)), decodeFormComponent(seg.slice(eq + 1))] as [
        string,
        string,
      ];
    });
}

export function buildFormBody(pairs: readonly [string, string][]): string {
  return pairs
    .filter(([k]) => String(k).trim() !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

export function tryParseJsonObject(raw: string): unknown | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function patchPendingPart(p: PendingBreakpoint, meta: BpPart): PendingBreakpoint {
  const isResp = p.phase === 'response';
  const prevParts = (isResp ? p.respParts : p.reqParts) || [];
  let nextParts = prevParts;
  if (meta.index >= 0) {
    const idx = prevParts.findIndex((x) => x.index === meta.index);
    if (idx >= 0) {
      nextParts = prevParts.map((x, i) => (i === idx ? { ...x, ...meta } : x));
    } else {
      nextParts = [...prevParts, meta];
    }
  }
  return isResp
    ? { ...p, respParts: nextParts, respHasReplacement: true }
    : { ...p, reqParts: nextParts, reqHasReplacement: true };
}

export function clearPendingPartReplacement(
  p: PendingBreakpoint,
  partIndex: number,
): PendingBreakpoint {
  const isResp = p.phase === 'response';
  const prevParts = (isResp ? p.respParts : p.reqParts) || [];
  const nextParts = prevParts.map((part) => {
    if (partIndex === -2 || part.index === partIndex) {
      return {
        ...part,
        replaced: false,
        replacedSize: 0,
        replacedName: '',
        size: part.origSize ?? part.size,
      };
    }
    return part;
  });
  const anyReplaced = partIndex === -2 ? false : nextParts.some((x) => x.replaced);
  return isResp
    ? { ...p, respParts: nextParts, respHasReplacement: anyReplaced }
    : { ...p, reqParts: nextParts, reqHasReplacement: anyReplaced };
}

export function splitUrlDisplay(
  rawUrl: string,
  fallbackHost = '',
): { host: string; shortPath: string } {
  try {
    const u = new URL(rawUrl);
    return { host: u.host || fallbackHost, shortPath: `${u.pathname}${u.search || ''}` };
  } catch {
    return { host: fallbackHost, shortPath: rawUrl || '' };
  }
}

export function editorLangForBody(
  bodyType: string,
  contentType: string,
  bodyKind?: BreakpointBodyKind,
): RuleCodeLanguage {
  if (bodyType === 'json' || bodyKind === 'json') return 'json';
  if (bodyType === 'html') return 'html';
  if (bodyType === 'xml') return 'xml';
  if (bodyType === 'none') return 'text';
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('json')) return 'json';
  if (ct.includes('html')) return 'html';
  if (ct.includes('xml')) return 'xml';
  if (ct.includes('javascript') || ct.includes('ecmascript')) return 'javascript';
  if (ct.includes('css')) return 'css';
  if (ct.includes('yaml')) return 'yaml';
  return 'text';
}

export function buildBreakpointExportPayload(
  folders: readonly string[],
  items: readonly BreakpointItem[],
): BreakpointExportPayload {
  return {
    _type: 'qing-breakpoints',
    _version: 2,
    folders: folders.slice(),
    items: items.map((it) => ({ ...it })),
  };
}

function uniqueName(baseName: string, exists: (name: string) => boolean): string {
  if (!exists(baseName)) return baseName;
  let n = 2;
  while (exists(`${baseName} (${n})`)) n++;
  return `${baseName} (${n})`;
}

export function parseBreakpointImport(
  raw: unknown,
  existingFolders: readonly string[],
  existingItems: readonly BreakpointItem[],
  unnamedLabel = 'Unnamed',
): BreakpointImportResult {
  const rawItems = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : null;
  if (!rawItems) {
    return { ok: false, folders: existingFolders.slice(), addedItems: [], addedCount: 0 };
  }
  const srcFolders =
    raw && typeof raw === 'object' && Array.isArray((raw as { folders?: unknown }).folders)
      ? (raw as { folders: unknown[] }).folders.filter((x): x is string => typeof x === 'string')
      : [];
  const plan = planImportFolders(existingFolders, srcFolders, uniqueName);
  const nextFolders = ensureAncestors([...existingFolders, ...plan.addedFolders]);
  const usedNames = new Set(existingItems.map((b) => String(b.name || '')));
  const addedItems: BreakpointItem[] = [];

  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const mappedFolder = plan.mapFolder(String(obj.folder || ''));
    if (mappedFolder && !nextFolders.includes(mappedFolder)) {
      nextFolders.push(mappedFolder);
    }
    const baseName = String(obj.name || unnamedLabel).trim() || unnamedLabel;
    const name = uniqueName(baseName, (candidate) => usedNames.has(candidate));
    usedNames.add(name);
    const onReq = Boolean(obj.onRequest);
    const onResp = Boolean(obj.onResponse);
    addedItems.push({
      id: newBreakpointId(),
      name,
      enabled: obj.enabled !== false,
      method: normalizeBreakpointMethod(obj.method),
      urlPattern: String(obj.urlPattern || obj.pattern || '').trim(),
      matchType: typeof obj.matchType === 'string' ? obj.matchType : undefined,
      filter: typeof obj.filter === 'string' && obj.filter.trim() ? obj.filter.trim() : undefined,
      onRequest: onReq || !onResp,
      onResponse: onResp,
      folder: mappedFolder,
    });
  }

  return {
    ok: true,
    folders: ensureAncestors(nextFolders),
    addedItems,
    addedCount: addedItems.length,
  };
}

export function parseBreakpointPrefill(raw: string | null, nowMs = Date.now()): string {
  if (!raw) return '';
  try {
    const obj = JSON.parse(raw) as {
      kind?: string;
      ts?: number;
      value?: unknown;
      values?: unknown;
    };
    if (!obj || obj.kind !== 'breakpoint') return '';
    if (nowMs - Number(obj.ts || 0) > BP_PREFILL_TTL_MS) return '';
    if (typeof obj.value === 'string') return obj.value;
    if (Array.isArray(obj.values) && obj.values.length > 0) return String(obj.values[0] || '');
    return '';
  } catch {
    return '';
  }
}

export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : '');
    };
    reader.onerror = () => reject(reader.error || new Error('File read failed'));
    reader.readAsDataURL(file);
  });
}
