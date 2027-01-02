// ============================================================
// Pure Rewrite Operations (Wave 2A / Issue #6)
// Zero DOM / fetch / Svelte imports so everything is unit-testable.
// ============================================================

import type { I18nKey } from '../../lib/i18n.svelte';
import {
  ensureAncestors,
  isSameOrDescendant,
  norm,
  normalizeMutexFolders,
  planImportFolders,
  enforceMutexRules,
  collectExport,
} from '../rules/rule-folder-tree';
import type { RuleCodeLanguage } from '../rules/code-editor-loader';
import type {
  ApiRewriteType,
  HeaderRow,
  ModifyAction,
  ModifyOp,
  ModifyScope,
  RewriteBodyType,
  RewritePrefill,
  RewriteRule,
  RewriteType,
} from './rewrite-types';

export const RW_MUTEX_LAST_KEY = 'qing.rw.mutexLast';

export const REWRITE_TYPES: readonly RewriteType[] = [
  'replace-req',
  'replace-resp',
  'redirect',
  'modify-req',
  'modify-resp',
];

export const HTTP_METHODS: readonly string[] = [
  'ANY',
  'GET',
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
  'HEAD',
  'OPTIONS',
];

export const REQ_LINE_METHODS: readonly string[] = [
  '',
  'GET',
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
  'HEAD',
  'OPTIONS',
];

export const REWRITE_STATUS_CODES: ReadonlyArray<{ code: number; text: string }> = [
  { code: 100, text: 'Continue' },
  { code: 101, text: 'Switching Protocols' },
  { code: 102, text: 'Processing' },
  { code: 103, text: 'Early Hints' },
  { code: 200, text: 'OK' },
  { code: 201, text: 'Created' },
  { code: 202, text: 'Accepted' },
  { code: 204, text: 'No Content' },
  { code: 206, text: 'Partial Content' },
  { code: 301, text: 'Moved Permanently' },
  { code: 302, text: 'Found' },
  { code: 303, text: 'See Other' },
  { code: 304, text: 'Not Modified' },
  { code: 307, text: 'Temporary Redirect' },
  { code: 308, text: 'Permanent Redirect' },
  { code: 400, text: 'Bad Request' },
  { code: 401, text: 'Unauthorized' },
  { code: 402, text: 'Payment Required' },
  { code: 403, text: 'Forbidden' },
  { code: 404, text: 'Not Found' },
  { code: 405, text: 'Method Not Allowed' },
  { code: 406, text: 'Not Acceptable' },
  { code: 408, text: 'Request Timeout' },
  { code: 409, text: 'Conflict' },
  { code: 410, text: 'Gone' },
  { code: 412, text: 'Precondition Failed' },
  { code: 415, text: 'Unsupported Media Type' },
  { code: 418, text: "I'm a teapot" },
  { code: 422, text: 'Unprocessable Entity' },
  { code: 429, text: 'Too Many Requests' },
  { code: 500, text: 'Internal Server Error' },
  { code: 501, text: 'Not Implemented' },
  { code: 502, text: 'Bad Gateway' },
  { code: 503, text: 'Service Unavailable' },
  { code: 504, text: 'Gateway Timeout' },
  { code: 505, text: 'HTTP Version Not Supported' },
  { code: 508, text: 'Loop Detected' },
  { code: 510, text: 'Not Extended' },
];

const API_TYPE_MAP: Record<RewriteType, ApiRewriteType> = {
  'replace-req': 'replaceRequest',
  'replace-resp': 'replaceResponse',
  redirect: 'redirect',
  'modify-req': 'modifyRequest',
  'modify-resp': 'modifyResponse',
};

const FROM_API_TYPE_MAP: Record<string, RewriteType> = {
  replaceRequest: 'replace-req',
  'replace-req': 'replace-req',
  replaceResponse: 'replace-resp',
  'replace-resp': 'replace-resp',
  redirect: 'redirect',
  modifyRequest: 'modify-req',
  'modify-req': 'modify-req',
  modifyResponse: 'modifyResponse' as unknown as RewriteType,
  'modify-resp': 'modify-resp',
};
FROM_API_TYPE_MAP.modifyResponse = 'modify-resp';

export function toApiRewriteType(type: RewriteType | ApiRewriteType | string | undefined): ApiRewriteType {
  if (!type) return 'replaceResponse';
  const ui = fromApiRewriteType(type);
  return API_TYPE_MAP[ui];
}

export function fromApiRewriteType(type: string | undefined | null): RewriteType {
  const key = String(type ?? '').trim();
  return FROM_API_TYPE_MAP[key] ?? 'replace-resp';
}

export function isReplaceType(type: RewriteType | string | undefined): boolean {
  const ui = fromApiRewriteType(type);
  return ui === 'replace-req' || ui === 'replace-resp';
}

export function isModifyType(type: RewriteType | string | undefined): boolean {
  const ui = fromApiRewriteType(type);
  return ui === 'modify-req' || ui === 'modify-resp';
}

export function isRequestSideType(type: RewriteType | string | undefined): boolean {
  const ui = fromApiRewriteType(type);
  return ui === 'replace-req' || ui === 'modify-req' || ui === 'redirect';
}

export function allowedModScopes(type: RewriteType | string | undefined): ModifyScope[] {
  return fromApiRewriteType(type) === 'modify-req' ? ['query', 'header', 'body'] : ['header', 'body'];
}

export function defaultModTab(rule: Pick<RewriteRule, 'type' | 'queryOn' | 'headersOn' | 'bodyOn' | 'mods'>): ModifyScope {
  const allowed = allowedModScopes(rule.type);
  for (const sc of allowed) {
    if (isPartEnabled(rule, sc)) return sc;
  }
  const mods = rule.mods ?? [];
  for (const sc of allowed) {
    if (mods.some((m) => m && m.scope === sc && !isModOpBlank(m))) return sc;
  }
  return allowed[0];
}

export function isPartEnabled(
  rule: Pick<RewriteRule, 'statusOn' | 'queryOn' | 'headersOn' | 'bodyOn' | 'statusValue' | 'headersValue' | 'bodyValue'>,
  part: 'url' | 'query' | 'header' | 'body',
): boolean {
  if (part === 'query') return Boolean(rule.queryOn);
  if (part === 'header') {
    if (typeof rule.headersOn === 'boolean') return rule.headersOn;
    return Boolean(rule.headersValue && rule.headersValue.trim() !== '');
  }
  if (part === 'body') {
    if (typeof rule.bodyOn === 'boolean') return rule.bodyOn;
    return Boolean(rule.bodyValue && rule.bodyValue.trim() !== '');
  }
  if (typeof rule.statusOn === 'boolean') return rule.statusOn;
  return Boolean(rule.statusValue && rule.statusValue.trim() !== '');
}

export function normalizeBodyType(raw: unknown): RewriteBodyType {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'none' || v === 'empty') return 'empty';
  if (v === 'file') return 'file';
  if (v === 'dynamic') return 'dynamic';
  if (v === 'json' || v === 'xml' || v === 'html') return v;
  return 'text';
}

export function bodyTypeToEditorLang(bodyType: RewriteBodyType | string | undefined): RuleCodeLanguage {
  const bt = normalizeBodyType(bodyType);
  if (bt === 'json' || bt === 'dynamic') return 'json';
  if (bt === 'xml') return 'xml';
  if (bt === 'html') return 'html';
  return 'text';
}

export function createRuleId(): string {
  return `r${Date.now()}${Math.floor(Math.random() * 10000)}`;
}

export function sanitizeDelayMs(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(60000, Math.round(n));
}

export function createBlankRule(type: RewriteType = 'replace-resp', folder = ''): RewriteRule {
  const apiType = toApiRewriteType(type);
  const kind = isRequestSideType(type) ? 'request' : 'response';
  return {
    id: '',
    enabled: true,
    kind,
    type: apiType,
    name: '',
    remark: '',
    folder: norm(folder),
    method: 'ANY',
    urlPattern: '',
    filter: '',
    wildcardEnabled: true,
    target: '',
    headerName: '',
    value: '',
    op: '',
    bodyType: 'text',
    statusOn: false,
    queryOn: false,
    headersOn: false,
    bodyOn: false,
    statusValue: '',
    headersValue: '',
    bodyValue: '',
    reqMethod: '',
    reqPath: '',
    redirectTo: '',
    redirectExclude: '',
    preserveHost: false,
    directResponse: false,
    directSendUpstream: true,
    delayMs: 0,
    passThrough: false,
    mods: [],
  };
}

export function normalizeLoadedRule(raw: RewriteRule): RewriteRule {
  const uiType = fromApiRewriteType(raw.type);
  const apiType = toApiRewriteType(uiType);
  const mods = Array.isArray(raw.mods)
    ? raw.mods.map((m) => ({
        ...m,
        enabled: m.enabled !== false,
        createMissing: m.createMissing !== false,
        regex: Boolean(m.regex),
        caseSensitive: Boolean(m.caseSensitive),
      }))
    : [];
  const hasFlag = (v: unknown): v is boolean => typeof v === 'boolean';
  const queryActive = hasFlag(raw.queryOn)
    ? raw.queryOn
    : mods.some((m) => m.scope === 'query' && !isModOpBlank(m));
  const headersActive = hasFlag(raw.headersOn)
    ? raw.headersOn
    : isModifyType(uiType)
      ? mods.some((m) => m.scope === 'header' && !isModOpBlank(m))
      : Boolean(raw.headersValue && raw.headersValue.trim() !== '');
  const bodyActive = hasFlag(raw.bodyOn)
    ? raw.bodyOn
    : isModifyType(uiType)
      ? mods.some((m) => m.scope === 'body' && !isModOpBlank(m))
      : Boolean(raw.bodyValue && raw.bodyValue.trim() !== '');
  const statusActive = hasFlag(raw.statusOn)
    ? raw.statusOn
    : uiType === 'replace-req'
      ? Boolean((raw.reqMethod && raw.reqMethod.trim()) || (raw.reqPath && raw.reqPath.trim()))
      : Boolean(raw.statusValue && raw.statusValue.trim() !== '');

  return {
    ...createBlankRule(uiType, raw.folder ?? ''),
    ...raw,
    type: apiType,
    kind: isRequestSideType(uiType) ? 'request' : 'response',
    enabled: raw.enabled !== false,
    method: raw.method && raw.method.trim() ? raw.method.toUpperCase() : 'ANY',
    bodyType: normalizeBodyType(raw.bodyType),
    statusOn: statusActive,
    queryOn: queryActive,
    headersOn: headersActive,
    bodyOn: bodyActive,
    directResponse: Boolean(raw.directResponse),
    directSendUpstream: raw.directSendUpstream !== false,
    delayMs: sanitizeDelayMs(raw.delayMs),
    passThrough: Boolean(raw.passThrough),
    mods,
  };
}

export function cloneRule(rule: RewriteRule): RewriteRule {
  return JSON.parse(JSON.stringify(rule)) as RewriteRule;
}

export function applyPrefillToRule(base: RewriteRule, prefill?: RewritePrefill | null): RewriteRule {
  if (!prefill) return base;
  const uiType = prefill.type ? fromApiRewriteType(prefill.type) : fromApiRewriteType(base.type);
  const next: RewriteRule = {
    ...base,
    type: toApiRewriteType(uiType),
    kind: isRequestSideType(uiType) ? 'request' : 'response',
  };
  if (prefill.name !== undefined) next.name = prefill.name;
  if (prefill.remark !== undefined) next.remark = prefill.remark;
  if (prefill.folder !== undefined) next.folder = norm(prefill.folder);
  if (prefill.method !== undefined) next.method = prefill.method || 'ANY';
  if (prefill.urlPattern !== undefined) next.urlPattern = prefill.urlPattern;
  if (prefill.filter !== undefined) next.filter = prefill.filter;
  if (prefill.statusValue !== undefined) {
    next.statusValue = prefill.statusValue;
    if (prefill.statusValue) next.statusOn = true;
  }
  if (prefill.headersValue !== undefined) {
    next.headersValue = prefill.headersValue;
    if (prefill.headersValue) next.headersOn = true;
  }
  if (prefill.bodyValue !== undefined) {
    next.bodyValue = prefill.bodyValue;
    if (prefill.bodyValue) next.bodyOn = true;
  }
  if (prefill.bodyType !== undefined) next.bodyType = normalizeBodyType(prefill.bodyType);
  if (prefill.redirectTo !== undefined) next.redirectTo = prefill.redirectTo;
  if (prefill.redirectExclude !== undefined) next.redirectExclude = prefill.redirectExclude;
  if (prefill.preserveHost !== undefined) next.preserveHost = Boolean(prefill.preserveHost);
  if (prefill.reqMethod !== undefined) {
    next.reqMethod = prefill.reqMethod;
    if (prefill.reqMethod) next.statusOn = true;
  }
  if (prefill.reqPath !== undefined) {
    next.reqPath = prefill.reqPath;
    if (prefill.reqPath) next.statusOn = true;
  }
  if (prefill.directResponse !== undefined) next.directResponse = Boolean(prefill.directResponse);
  if (prefill.directSendUpstream !== undefined) next.directSendUpstream = prefill.directSendUpstream !== false;
  if (prefill.delayMs !== undefined) next.delayMs = sanitizeDelayMs(prefill.delayMs);
  if (prefill.passThrough !== undefined) next.passThrough = Boolean(prefill.passThrough);
  if (Array.isArray(prefill.mods)) {
    next.mods = prefill.mods.map((m) => ({ ...m, enabled: m.enabled !== false }));
    if (next.mods.some((m) => m.scope === 'query')) next.queryOn = true;
    if (next.mods.some((m) => m.scope === 'header')) next.headersOn = true;
    if (next.mods.some((m) => m.scope === 'body')) next.bodyOn = true;
  }
  return next;
}

export function ruleSnapshotKey(rule: RewriteRule): string {
  return JSON.stringify({
    name: (rule.name ?? '').trim(),
    remark: (rule.remark ?? '').trim(),
    folder: norm(rule.folder ?? ''),
    type: toApiRewriteType(rule.type),
    method: (rule.method ?? 'ANY').toUpperCase(),
    urlPattern: (rule.urlPattern ?? '').trim(),
    filter: (rule.filter ?? '').trim(),
    statusOn: Boolean(rule.statusOn),
    queryOn: Boolean(rule.queryOn),
    headersOn: Boolean(rule.headersOn),
    bodyOn: Boolean(rule.bodyOn),
    statusValue: rule.statusValue ?? '',
    headersValue: rule.headersValue ?? '',
    bodyValue: rule.bodyValue ?? '',
    bodyType: normalizeBodyType(rule.bodyType),
    reqMethod: rule.reqMethod ?? '',
    reqPath: rule.reqPath ?? '',
    redirectTo: rule.redirectTo ?? '',
    redirectExclude: rule.redirectExclude ?? '',
    preserveHost: Boolean(rule.preserveHost),
    directResponse: Boolean(rule.directResponse),
    directSendUpstream: rule.directSendUpstream !== false,
    delayMs: sanitizeDelayMs(rule.delayMs),
    passThrough: Boolean(rule.passThrough),
    mods: (rule.mods ?? []).map((m) => ({
      scope: m.scope,
      action: m.action,
      field: m.field ?? '',
      key: m.key ?? '',
      value: m.value ?? '',
      valueType: m.valueType ?? '',
      createMissing: m.createMissing !== false,
      pattern: m.pattern ?? '',
      replace: m.replace ?? '',
      regex: Boolean(m.regex),
      caseSensitive: Boolean(m.caseSensitive),
      enabled: m.enabled !== false,
      remark: m.remark ?? '',
    })),
  });
}

// ---------- Headers helpers ----------
let hdrSeq = 0;

export function createHeaderRow(name = '', value = ''): HeaderRow {
  return { id: `hr-${++hdrSeq}`, name, value };
}

export function parseHeadersToRows(str: string | undefined): HeaderRow[] {
  const out: HeaderRow[] = [];
  String(str ?? '')
    .split(/\r?\n/)
    .forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const idx = line.indexOf(':');
      if (idx > 0) {
        out.push(createHeaderRow(line.slice(0, idx).trim(), line.slice(idx + 1).trim()));
      } else {
        out.push(createHeaderRow(trimmed, ''));
      }
    });
  return out;
}

export function serializeHeaderRows(rows: readonly HeaderRow[]): string {
  return rows
    .filter((r) => r && r.name.trim() !== '')
    .map((r) => `${r.name.trim()}: ${r.value.trim()}`)
    .join('\n');
}

export function parseClipboardHeaders(text: string): HeaderRow[] {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  if (raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw) as unknown;
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const out: HeaderRow[] = [];
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
          const name = k.trim();
          if (!name) continue;
          if (Array.isArray(v)) {
            v.forEach((item) => out.push(createHeaderRow(name, item == null ? '' : String(item))));
          } else {
            out.push(createHeaderRow(name, v == null ? '' : String(v)));
          }
        }
        if (out.length > 0) return out;
      }
    } catch {
      /* fall through to header-line parsing */
    }
  }
  const out: HeaderRow[] = [];
  raw.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|CONNECT|TRACE)\s+\S+\s+HTTP\/\d/i.test(trimmed)) return;
    if (/^HTTP\/\d(?:\.\d)?\s+\d{3}/i.test(trimmed)) return;
    const idx = line.indexOf(':');
    if (idx > 0) {
      const name = line.slice(0, idx).trim();
      if (name) out.push(createHeaderRow(name, line.slice(idx + 1).trim()));
    }
  });
  return out;
}

// ---------- Redirect exclusions ----------
export function parseRedirectExclusions(raw: string | undefined): string[] {
  return String(raw ?? '')
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function formatRedirectExclusions(items: readonly string[]): string {
  return items
    .map((s) => s.trim())
    .filter(Boolean)
    .join(', ');
}

export function filterHasRespPredicate(filterText: string | undefined): boolean {
  const s = String(filterText ?? '').trim();
  if (!s) return false;
  return /(?:^|[\s!(|&])(?:~s\b|~c\b|~h\s+(?!req:))/i.test(s);
}

// ---------- Partial Modify Op Helpers ----------
export function createBlankModOp(scope: ModifyScope, action?: ModifyAction): ModifyOp {
  if (scope === 'body') {
    return {
      scope: 'body',
      action: action ?? 'jsonSet',
      field: '',
      key: '',
      value: '',
      valueType: 'string',
      createMissing: true,
      pattern: '',
      replace: '',
      regex: false,
      caseSensitive: false,
      enabled: true,
      remark: '',
    };
  }
  return {
    scope,
    action: action ?? 'set',
    field: '',
    key: '',
    value: '',
    valueType: '',
    createMissing: true,
    pattern: '',
    replace: '',
    regex: false,
    caseSensitive: false,
    enabled: true,
    remark: '',
  };
}

export function isModOpBlank(m: ModifyOp | null | undefined): boolean {
  if (!m) return true;
  const f = (m.field ?? '').trim();
  const k = (m.key ?? '').trim();
  const v = (m.value ?? '').trim();
  const p = (m.pattern ?? '').trim();
  const r = (m.replace ?? '').trim();
  const rm = (m.remark ?? '').trim();
  if (m.scope === 'body' && (m.action === 'jsonSet' || m.action === 'formJsonSet')) {
    return !f && !k && !v && !rm && (m.valueType === '' || m.valueType === 'string' || m.valueType === undefined);
  }
  return !f && !k && !v && !p && !r && !rm;
}

export function modOpMatchesFilter(m: ModifyOp, kw: string): boolean {
  const q = kw.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    m.field,
    m.key,
    m.value,
    m.pattern,
    m.replace,
    m.action,
    m.valueType,
    m.remark,
  ]
    .map((x) => String(x ?? ''))
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

export interface ScopedModEntry {
  op: ModifyOp;
  globalIndex: number;
}

export interface ScopedModsState {
  all: ScopedModEntry[];
  visible: ScopedModEntry[];
  kw: string;
  isFiltered: boolean;
  enabledVisibleCount: number;
  disabledVisibleCount: number;
}

export function collectScopedMods(
  mods: readonly ModifyOp[],
  scope: ModifyScope,
  keyword = '',
): ScopedModsState {
  const all: ScopedModEntry[] = [];
  for (let i = 0; i < mods.length; i++) {
    if (mods[i] && mods[i].scope === scope) {
      all.push({ op: mods[i], globalIndex: i });
    }
  }
  const kw = keyword.trim();
  const visible = kw ? all.filter((item) => modOpMatchesFilter(item.op, kw)) : all;
  const enabledVisibleCount = visible.filter((it) => it.op.enabled !== false).length;
  return {
    all,
    visible,
    kw,
    isFiltered: kw.length > 0,
    enabledVisibleCount,
    disabledVisibleCount: visible.length - enabledVisibleCount,
  };
}

export function addModOp(mods: readonly ModifyOp[], op: ModifyOp): ModifyOp[] {
  return [...mods, { ...op, enabled: op.enabled !== false, createMissing: op.createMissing !== false }];
}

export function duplicateModOp(mods: readonly ModifyOp[], globalIndex: number): ModifyOp[] {
  if (globalIndex < 0 || globalIndex >= mods.length) return [...mods];
  const next = [...mods];
  next.splice(globalIndex + 1, 0, { ...mods[globalIndex] });
  return next;
}

export function removeModOp(mods: readonly ModifyOp[], globalIndex: number): ModifyOp[] {
  if (globalIndex < 0 || globalIndex >= mods.length) return [...mods];
  return mods.filter((_, idx) => idx !== globalIndex);
}

export function toggleModOp(mods: readonly ModifyOp[], globalIndex: number, enabled?: boolean): ModifyOp[] {
  if (globalIndex < 0 || globalIndex >= mods.length) return [...mods];
  return mods.map((m, idx) =>
    idx === globalIndex ? { ...m, enabled: enabled !== undefined ? enabled : m.enabled === false } : m,
  );
}

export function moveModOp(
  mods: readonly ModifyOp[],
  scope: ModifyScope,
  globalIndex: number,
  dir: -1 | 1,
): ModifyOp[] {
  const slots: number[] = [];
  for (let i = 0; i < mods.length; i++) {
    if (mods[i]?.scope === scope) slots.push(i);
  }
  const pos = slots.indexOf(globalIndex);
  const targetPos = pos + dir;
  if (pos < 0 || targetPos < 0 || targetPos >= slots.length) return [...mods];
  const next = [...mods];
  const a = slots[pos];
  const b = slots[targetPos];
  const tmp = next[a];
  next[a] = next[b];
  next[b] = tmp;
  return next;
}

export function reorderScopedMods(
  mods: readonly ModifyOp[],
  scope: ModifyScope,
  fromGlobalIndex: number,
  toGlobalIndex: number,
): ModifyOp[] {
  if (fromGlobalIndex === toGlobalIndex) return [...mods];
  const slots: number[] = [];
  for (let i = 0; i < mods.length; i++) {
    if (mods[i]?.scope === scope) slots.push(i);
  }
  const fromPos = slots.indexOf(fromGlobalIndex);
  const toPos = slots.indexOf(toGlobalIndex);
  if (fromPos < 0 || toPos < 0) return [...mods];
  const reordered = slots.map((i) => mods[i]);
  const [moved] = reordered.splice(fromPos, 1);
  reordered.splice(toPos, 0, moved);
  const next = [...mods];
  for (let i = 0; i < slots.length; i++) {
    next[slots[i]] = reordered[i];
  }
  return next;
}

export function batchToggleScopedMods(
  mods: readonly ModifyOp[],
  scope: ModifyScope,
  enable: boolean,
  keyword = '',
): { mods: ModifyOp[]; changed: number } {
  const st = collectScopedMods(mods, scope, keyword);
  const targetIndices = new Set(st.visible.map((it) => it.globalIndex));
  let changed = 0;
  const next = mods.map((m, idx) => {
    if (!targetIndices.has(idx)) return m;
    const cur = m.enabled !== false;
    if (cur !== enable) {
      changed++;
      return { ...m, enabled: enable };
    }
    return m;
  });
  return { mods: next, changed };
}

export interface ModValidationResult {
  ok: boolean;
  mods: ModifyOp[];
  errorIndex?: number;
  errorScope?: ModifyScope;
  errorKey?: I18nKey;
  errorParams?: Record<string, string | number>;
}

export function validateAndCleanMods(
  mods: readonly ModifyOp[],
  type: RewriteType | string | undefined,
): ModValidationResult {
  const allowed = new Set(allowedModScopes(type));
  const cleaned: ModifyOp[] = [];
  for (let i = 0; i < mods.length; i++) {
    const m = mods[i];
    if (!m || !allowed.has(m.scope)) continue;
    if (isModOpBlank(m)) continue;
    const field = (m.field ?? '').trim();
    const key = (m.key ?? '').trim();
    const pat = String(m.pattern ?? '');
    const val = String(m.value ?? '');
    const rep = String(m.replace ?? '');

    if (m.scope === 'query' || m.scope === 'header') {
      const side = m.scope === 'query' ? 'query' : 'Header';
      if (m.action === 'set' || m.action === 'remove') {
        if (!key) {
          return {
            ok: false,
            mods: [],
            errorIndex: i,
            errorScope: m.scope,
            errorKey: 're.val_fill_name',
            errorParams: { side },
          };
        }
      } else if (m.action === 'replace') {
        if (m.scope === 'header' && !key) {
          return {
            ok: false,
            mods: [],
            errorIndex: i,
            errorScope: m.scope,
            errorKey: 're.val_fill_hdr_rep',
          };
        }
        if (!pat) {
          return {
            ok: false,
            mods: [],
            errorIndex: i,
            errorScope: m.scope,
            errorKey: 're.val_fill_pat',
            errorParams: { side },
          };
        }
      }
    } else if (m.scope === 'body') {
      if (m.action === 'jsonSet' || m.action === 'jsonRemove') {
        if (!key) {
          return { ok: false, mods: [], errorIndex: i, errorScope: 'body', errorKey: 're.val_fill_jpath' };
        }
        if (m.action === 'jsonSet') {
          const vt = m.valueType || 'string';
          if (vt === 'number' && (val.trim() === '' || Number.isNaN(Number(val.trim())))) {
            return {
              ok: false,
              mods: [],
              errorIndex: i,
              errorScope: 'body',
              errorKey: 're.val_bad_num',
              errorParams: { k: key },
            };
          }
          if (vt === 'json') {
            const jRes = validateJsonValueText(val);
            if (!jRes.ok) {
              return {
                ok: false,
                mods: [],
                errorIndex: i,
                errorScope: 'body',
                errorKey: 're.val_bad_json',
                errorParams: { k: key },
              };
            }
          }
        }
      } else if (m.action === 'formSet' || m.action === 'formRemove') {
        if (!key) {
          return { ok: false, mods: [], errorIndex: i, errorScope: 'body', errorKey: 're.val_fill_fkey' };
        }
      } else if (m.action === 'formReplace') {
        if (!pat) {
          return { ok: false, mods: [], errorIndex: i, errorScope: 'body', errorKey: 're.val_fill_fpat' };
        }
      } else if (m.action === 'formJsonSet' || m.action === 'formJsonRemove') {
        if (!field) {
          return { ok: false, mods: [], errorIndex: i, errorScope: 'body', errorKey: 're.val_fill_field' };
        }
        if (!key) {
          return {
            ok: false,
            mods: [],
            errorIndex: i,
            errorScope: 'body',
            errorKey: 're.val_fill_fjpath',
            errorParams: { fd: field },
          };
        }
        if (m.action === 'formJsonSet') {
          const vt = m.valueType || 'string';
          if (vt === 'number' && (val.trim() === '' || Number.isNaN(Number(val.trim())))) {
            return {
              ok: false,
              mods: [],
              errorIndex: i,
              errorScope: 'body',
              errorKey: 're.val_bad_fnum',
              errorParams: { fd: field, k: key },
            };
          }
          if (vt === 'json') {
            const jRes = validateJsonValueText(val);
            if (!jRes.ok) {
              return {
                ok: false,
                mods: [],
                errorIndex: i,
                errorScope: 'body',
                errorKey: 're.val_bad_fjson',
                errorParams: { fd: field, k: key },
              };
            }
          }
        }
      } else if (m.action === 'textReplace') {
        if (!pat) {
          return { ok: false, mods: [], errorIndex: i, errorScope: 'body', errorKey: 're.val_fill_bpat' };
        }
      }
    }

    const item: ModifyOp = {
      scope: m.scope,
      action: m.action,
      key,
      value: val,
      enabled: m.enabled !== false,
    };
    if (m.action === 'formJsonSet' || m.action === 'formJsonRemove') {
      item.field = field;
    }
    if (m.action === 'replace' || m.action === 'textReplace' || m.action === 'formReplace') {
      item.pattern = pat;
      item.replace = rep;
      item.regex = Boolean(m.regex);
      item.caseSensitive = Boolean(m.caseSensitive);
    }
    if (m.action === 'jsonSet' || m.action === 'formJsonSet') {
      item.valueType = m.valueType || 'string';
      item.createMissing = m.createMissing !== false;
      if (item.valueType === 'null') item.value = '';
    }
    const rm = (m.remark ?? '').trim();
    if (rm) item.remark = rm;
    cleaned.push(item);
  }
  return { ok: true, mods: cleaned };
}

export function validateJsonValueText(raw: string): { ok: boolean; empty: boolean; error: string } {
  const s = String(raw ?? '');
  if (!s.trim()) return { ok: true, empty: true, error: '' };
  try {
    JSON.parse(s);
    return { ok: true, empty: false, error: '' };
  } catch (err) {
    return { ok: false, empty: false, error: err instanceof Error ? err.message : 'invalid json' };
  }
}

export function formatJsonValueText(
  raw: string,
  compact: boolean,
): { ok: boolean; text: string; error: string } {
  const s = String(raw ?? '');
  if (!s.trim()) return { ok: false, text: '', error: 'empty' };
  try {
    const parsed = JSON.parse(s) as unknown;
    return {
      ok: true,
      text: compact ? JSON.stringify(parsed) : JSON.stringify(parsed, null, 2),
      error: '',
    };
  } catch (err) {
    return { ok: false, text: '', error: err instanceof Error ? err.message : 'invalid json' };
  }
}

export interface RuleValidationResult {
  ok: boolean;
  rule?: RewriteRule;
  errorKey?: I18nKey;
  errorParams?: Record<string, string | number>;
  errorIndex?: number;
  errorScope?: ModifyScope;
}

export function validateAndBuildRule(draft: RewriteRule): RuleValidationResult {
  const uiType = fromApiRewriteType(draft.type);
  const apiType = toApiRewriteType(uiType);
  const filter = (draft.filter ?? '').trim();
  const urlPattern = (draft.urlPattern ?? '').trim();

  if (uiType === 'redirect') {
    const target = (draft.redirectTo ?? '').trim();
    if (!target) {
      return { ok: false, errorKey: 're.redirect_to' };
    }
    const built: RewriteRule = {
      id: draft.id || createRuleId(),
      enabled: draft.enabled !== false,
      kind: 'request',
      type: apiType,
      name: (draft.name ?? '').trim(),
      remark: (draft.remark ?? '').trim() || undefined,
      folder: norm(draft.folder ?? '') || undefined,
      method: filter ? '' : (draft.method ?? 'ANY').toUpperCase(),
      urlPattern: filter ? '' : urlPattern,
      filter: filter || undefined,
      wildcardEnabled: true,
      redirectTo: target,
      redirectExclude: (draft.redirectExclude ?? '').trim() || undefined,
      preserveHost: Boolean(draft.preserveHost),
    };
    return { ok: true, rule: built };
  }

  if (isModifyType(uiType)) {
    const modRes = validateAndCleanMods(draft.mods ?? [], uiType);
    if (!modRes.ok) {
      return {
        ok: false,
        errorKey: modRes.errorKey,
        errorParams: modRes.errorParams,
        errorIndex: modRes.errorIndex,
        errorScope: modRes.errorScope,
      };
    }
    const built: RewriteRule = {
      id: draft.id || createRuleId(),
      enabled: draft.enabled !== false,
      kind: uiType === 'modify-req' ? 'request' : 'response',
      type: apiType,
      name: (draft.name ?? '').trim(),
      remark: (draft.remark ?? '').trim() || undefined,
      folder: norm(draft.folder ?? '') || undefined,
      method: filter ? '' : (draft.method ?? 'ANY').toUpperCase(),
      urlPattern: filter ? '' : urlPattern,
      filter: filter || undefined,
      wildcardEnabled: true,
      queryOn: uiType === 'modify-req' ? Boolean(draft.queryOn) : undefined,
      headersOn: Boolean(draft.headersOn),
      bodyOn: Boolean(draft.bodyOn),
      mods: modRes.mods,
    };
    return { ok: true, rule: built };
  }

  // replace-req | replace-resp
  if (uiType === 'replace-resp' && draft.statusOn && draft.statusValue) {
    const code = Number(draft.statusValue);
    if (!Number.isInteger(code) || code < 100 || code > 599) {
      return { ok: false, errorKey: 'col.status' };
    }
  }
  const built: RewriteRule = {
    id: draft.id || createRuleId(),
    enabled: draft.enabled !== false,
    kind: uiType === 'replace-req' ? 'request' : 'response',
    type: apiType,
    name: (draft.name ?? '').trim(),
    remark: (draft.remark ?? '').trim() || undefined,
    folder: norm(draft.folder ?? '') || undefined,
    method: filter ? '' : (draft.method ?? 'ANY').toUpperCase(),
    urlPattern: filter ? '' : urlPattern,
    filter: filter || undefined,
    wildcardEnabled: true,
    bodyType: normalizeBodyType(draft.bodyType),
    statusOn: Boolean(draft.statusOn),
    headersOn: Boolean(draft.headersOn),
    bodyOn: Boolean(draft.bodyOn),
    statusValue: uiType === 'replace-resp' ? (draft.statusValue ?? '').trim() : undefined,
    headersValue: draft.headersValue ?? '',
    bodyValue: draft.bodyValue ?? '',
    reqMethod: uiType === 'replace-req' ? (draft.reqMethod ?? '').trim() : undefined,
    reqPath: uiType === 'replace-req' ? (draft.reqPath ?? '') : undefined,
    directResponse: uiType === 'replace-resp' ? Boolean(draft.directResponse) : undefined,
    directSendUpstream:
      uiType === 'replace-resp' && draft.directResponse ? draft.directSendUpstream !== false : undefined,
    delayMs: uiType === 'replace-resp' ? sanitizeDelayMs(draft.delayMs) || undefined : undefined,
    passThrough: draft.passThrough ? true : undefined,
  };
  return { ok: true, rule: built };
}

// ---------- Folder & list helpers ----------
export function resolveRuleFolder(rule: RewriteRule, folders: readonly string[]): string {
  const fp = norm(rule.folder ?? '');
  return fp && folders.includes(fp) ? fp : '';
}

export function ruleMatchesSearch(rule: RewriteRule, rawQuery: string): boolean {
  const kw = rawQuery.trim().toLowerCase();
  if (!kw) return true;
  if ((rule.name ?? '').toLowerCase().includes(kw)) return true;
  if ((rule.remark ?? '').toLowerCase().includes(kw)) return true;
  if ((rule.urlPattern ?? '').toLowerCase().includes(kw)) return true;
  if ((rule.filter ?? '').toLowerCase().includes(kw)) return true;
  if ((rule.redirectTo ?? '').toLowerCase().includes(kw)) return true;
  if (Array.isArray(rule.mods) && rule.mods.some((m) => m && modOpMatchesFilter(m, kw))) return true;
  return false;
}

export function moveRuleStep(
  rules: readonly RewriteRule[],
  folders: readonly string[],
  id: string,
  dir: -1 | 1,
): RewriteRule[] {
  const idx = rules.findIndex((r) => r.id === id);
  if (idx < 0) return [...rules];
  const f = resolveRuleFolder(rules[idx], folders);
  let target = -1;
  for (let i = idx + dir; i >= 0 && i < rules.length; i += dir) {
    if (resolveRuleFolder(rules[i], folders) === f) {
      target = i;
      break;
    }
  }
  if (target < 0) return [...rules];
  const next = [...rules];
  const tmp = next[idx];
  next[idx] = next[target];
  next[target] = tmp;
  return next;
}

export function ruleTypeLabelKey(type: RewriteType | ApiRewriteType | string | undefined): I18nKey {
  const ui = fromApiRewriteType(type);
  switch (ui) {
    case 'replace-req':
      return 'rw.type_replace_req';
    case 'replace-resp':
      return 'rw.type_replace_resp';
    case 'redirect':
      return 'rw.type_redirect';
    case 'modify-req':
      return 'rw.type_modify_req';
    case 'modify-resp':
      return 'rw.type_modify_resp';
  }
}

export function uniqueName(base: string, exists: (name: string) => boolean): string {
  const trimmed = base.trim();
  if (!exists(trimmed)) return trimmed;
  for (let i = 1; i < 10000; i++) {
    const cand = `${trimmed} (${i})`;
    if (!exists(cand)) return cand;
  }
  return `${trimmed} (${Date.now()})`;
}

export interface RewriteExportPayload {
  _type: 'qing-rewrite';
  _version: 2;
  enabled: boolean;
  folders: string[];
  mutexFolders: string[];
  items: RewriteRule[];
}

export function buildRewriteExportPayload(input: {
  enabled: boolean;
  folders: readonly string[];
  mutexFolders: readonly string[];
  rules: readonly RewriteRule[];
  selectedFolders?: readonly string[];
  selectedRuleIds?: readonly string[];
}): RewriteExportPayload {
  const selFolders = input.selectedFolders ?? [];
  const selIds = input.selectedRuleIds ?? [];
  const scoped = selFolders.length > 0 || selIds.length > 0;
  const picked = collectExport(input.folders, input.rules, selFolders, selIds, {
    scoped,
    getFolder: (r) => resolveRuleFolder(r, input.folders),
    getId: (r) => r.id,
  });
  return {
    _type: 'qing-rewrite',
    _version: 2,
    enabled: Boolean(input.enabled),
    folders: picked.folders,
    mutexFolders: normalizeMutexFolders(input.mutexFolders, picked.folders),
    items: picked.rules,
  };
}

export function planRewriteImport(input: {
  raw: unknown;
  existingFolders: readonly string[];
  existingMutexFolders: readonly string[];
  existingRules: readonly RewriteRule[];
}): {
  ok: boolean;
  addedCount: number;
  folders: string[];
  mutexFolders: string[];
  rules: RewriteRule[];
  addedFolders: string[];
} {
  const d = input.raw as { items?: unknown[]; folders?: unknown[]; mutexFolders?: unknown[] } | unknown[] | null;
  const items = Array.isArray(d) ? d : d && Array.isArray(d.items) ? d.items : null;
  if (!items) {
    return {
      ok: false,
      addedCount: 0,
      folders: [...input.existingFolders],
      mutexFolders: [...input.existingMutexFolders],
      rules: [...input.existingRules],
      addedFolders: [],
    };
  }
  const srcFolders = !Array.isArray(d) && d && Array.isArray(d.folders)
    ? d.folders.filter((x): x is string => typeof x === 'string')
    : [];
  const plan = planImportFolders(input.existingFolders, srcFolders, uniqueName);
  let nextFolders = ensureAncestors([...input.existingFolders, ...plan.addedFolders]);
  const nextRules: RewriteRule[] = input.existingRules.map((r) => cloneRule(r));
  const usedIds = new Set(nextRules.map((r) => r.id));
  const usedNames = new Set(nextRules.map((r) => (r.name ?? '').trim()).filter(Boolean));
  let addedCount = 0;

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const cp = normalizeLoadedRule(cloneRule(rawItem as RewriteRule));
    if (!cp.id || usedIds.has(cp.id)) {
      cp.id = createRuleId();
    }
    usedIds.add(cp.id);
    cp.folder = plan.mapFolder(cp.folder ?? '');
    if (cp.folder) {
      nextFolders = ensureAncestors([...nextFolders, cp.folder]);
    }
    if (cp.name) {
      cp.name = uniqueName(cp.name, (cand) => usedNames.has(cand));
      usedNames.add(cp.name);
    }
    nextRules.push(cp);
    addedCount++;
  }

  const srcMutex = !Array.isArray(d) && d && Array.isArray(d.mutexFolders)
    ? d.mutexFolders.filter((x): x is string => typeof x === 'string')
    : [];
  let nextMutex = [...input.existingMutexFolders];
  for (const mf of srcMutex) {
    const mapped = plan.mapFolder(mf);
    if (mapped && !nextMutex.includes(mapped)) nextMutex.push(mapped);
  }
  nextMutex = normalizeMutexFolders(nextMutex, nextFolders);
  if (srcMutex.length > 0) {
    enforceMutexRules(nextMutex, nextRules, {
      getFolder: (r) => resolveRuleFolder(r, nextFolders),
      getId: (r) => r.id,
      isEnabled: (r) => r.enabled !== false,
      setEnabled: (r, on) => {
        r.enabled = on;
      },
    });
  }

  return {
    ok: true,
    addedCount,
    folders: nextFolders,
    mutexFolders: nextMutex,
    rules: nextRules,
    addedFolders: plan.addedFolders,
  };
}

export function isSaveShortcut(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): boolean {
  return Boolean((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's');
}

export function countRulesInFolder(
  rules: readonly RewriteRule[],
  folders: readonly string[],
  folderPath: string,
): { total: number; enabled: number } {
  let total = 0;
  let enabled = 0;
  for (const r of rules) {
    const rf = resolveRuleFolder(r, folders);
    if (rf && isSameOrDescendant(rf, folderPath)) {
      total++;
      if (r.enabled !== false) enabled++;
    }
  }
  return { total, enabled };
}
