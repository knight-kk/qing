// ============================================================
// Python Script Interceptor API Client & Pure Helpers (Issue #10)
// All HTTP calls go strictly through frontend/src/lib/api/http.ts.
// Python-ONLY: Go backend rejects node/nodejs/deno/ruby runtimes.
// ============================================================
import { ApiError, apiUrl, deleteJSON, getJSON, postJSON, putJSON } from '../../lib/api/http';

export type ScriptPhase = 'request' | 'response' | 'both';
export type ScriptLogFilter = 'all' | 'errors' | 'dryrun';
export type ScriptAction = 'modified' | 'mock' | 'killed' | 'noop' | 'error';
export type HeaderPair = [string, string];

export interface ScriptEnvConfig {
  python?: string;
  timeoutSec?: number;
}

export interface ScriptEnvInfo {
  python: string;
  pythonPath?: string;
  pythonVersion?: string;
  pythonError?: string;
  timeoutSec: number;
}

export interface InterceptorsConfig {
  mirrorEnabled?: boolean;
  scriptEnabled?: boolean;
  mirrorFolders?: string[];
  scriptFolders?: string[];
  scriptEnv?: ScriptEnvConfig;
}

export interface ExtRule {
  id: string;
  kind: 'mirror' | 'script';
  enabled: boolean;
  name?: string;
  folder?: string;
  filter?: string;
  method?: string;
  url?: string;
  // Mirror-only fields (preserved untouched when present)
  target?: string;
  headerHost?: string;
  sni?: string;
  certCN?: string;
  // Script-only fields
  script?: string;
  runtime?: string;
  phase?: ScriptPhase | string;
}

export interface InterceptorsResponse {
  config: InterceptorsConfig;
  rules: ExtRule[];
}

export interface InterceptorsPatch {
  config?: Partial<InterceptorsConfig>;
  rules?: ExtRule[];
  rulesKind?: 'mirror' | 'script';
}

export interface InterceptorUpsertPayload {
  item: ExtRule;
  prevId?: string;
  scriptFile?: string;
  scriptContent?: string;
}

export interface InterceptorUpsertResponse {
  ok: boolean;
  status: string;
  item: ExtRule;
  scriptPath?: string;
}

export interface ScriptFileResponse {
  name: string;
  path: string;
  external: boolean;
  exists: boolean;
  content: string;
}

export interface ScriptFileSaveResponse {
  ok: boolean;
  name: string;
  path: string;
}

export interface ScriptFileDeleteResponse {
  ok: boolean;
  deleted: boolean;
}

export interface ScriptLogEntry {
  id: number;
  timeMs: number;
  ruleId: string;
  ruleName?: string;
  script?: string;
  flowId?: string;
  phase: string;
  method?: string;
  url?: string;
  durationMs: number;
  action: ScriptAction | string;
  logs?: string[];
  error?: string;
  dryRun?: boolean;
}

export interface ScriptLogsResponse {
  items: ScriptLogEntry[];
}

export interface ScriptDryRunSample {
  method?: string;
  url?: string;
  headers?: HeaderPair[];
  body?: string;
  bodyBase64?: string;
  statusCode?: number;
  respHeaders?: HeaderPair[];
  respBody?: string;
  respBodyBase64?: string;
}

export interface ScriptDryRunRequest {
  ruleId?: string;
  ruleName?: string;
  code?: string;
  scriptPath?: string;
  phase?: ScriptPhase | string;
  flowId?: string;
  sample?: ScriptDryRunSample;
}

export interface ScriptDryRunSnapshot {
  method?: string;
  url?: string;
  statusCode?: number;
  reason?: string;
  headers?: HeaderPair[];
  body?: string;
  bodySize: number;
}

export interface ScriptDryRunResult {
  action: ScriptAction | string;
  durationMs: number;
  logs?: string[];
  error?: string;
  reqBefore?: ScriptDryRunSnapshot;
  reqAfter?: ScriptDryRunSnapshot;
  respBefore?: ScriptDryRunSnapshot;
  respAfter?: ScriptDryRunSnapshot;
  metadata?: Record<string, unknown>;
}

export interface ScriptDiagnostic {
  code: string;
  severity: 'error' | 'warning' | 'info' | string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  message: string;
  params?: Record<string, string>;
}

export interface ScriptCheckResult {
  ok: boolean;
  pythonAvailable: boolean;
  diagnostics: ScriptDiagnostic[];
}

export interface ScriptRecentFlowItem {
  id: string;
  method: string;
  url: string;
  statusCode: number;
  contentType?: string;
  timeMs: number;
}

export interface ScriptRecentFlowsResponse {
  items: ScriptRecentFlowItem[];
}

export interface ScriptTemplate {
  id: string;
  name: string;
  code: string;
  updated?: string;
}

export interface ScriptTemplatesResponse {
  items: ScriptTemplate[];
}

export interface PickFileResponse {
  canceled?: boolean;
  path?: string;
}

export interface FilterValidateResponse {
  ok: boolean;
  error?: string;
}

export interface BuiltinScriptTemplate {
  id: string;
  nameKey:
    | 'sc.tpl_b1_name'
    | 'sc.tpl_b2_name'
    | 'sc.tpl_b3_name'
    | 'sc.tpl_b4_name'
    | 'sc.tpl_b5_name'
    | 'sc.tpl_b6_name';
  author: string;
  code: string;
}

// ---------- Cross-window localStorage keys (legacy compatible) ----------
export const SCRIPT_EDIT_KEY = 'qing.script.edit';
export const SCRIPT_EDIT_TS_KEY = 'qing.script.edit.ts';
export const SCRIPT_TPL_INSERT_KEY = 'qing.script.tpl.insert';
export const SCRIPT_BUMP_KEY = 'qing.script.bump';
export const SCRIPT_ADD_KEY = 'qing.script.add';
export const SCRIPT_CONSOLE_WIDTH_KEY = 'qing.script.console.w';

export function bumpScriptSync(): void {
  try {
    localStorage.setItem(SCRIPT_BUMP_KEY, String(Date.now()));
  } catch {
    /* ignore storage errors */
  }
}

export function writeEditTarget(ruleId: string): void {
  try {
    localStorage.setItem(SCRIPT_EDIT_KEY, ruleId);
    localStorage.setItem(SCRIPT_EDIT_TS_KEY, String(Date.now()));
  } catch {
    /* ignore storage errors */
  }
}

export function readEditTarget(): string {
  try {
    return localStorage.getItem(SCRIPT_EDIT_KEY) || '';
  } catch {
    return '';
  }
}

export function writeTemplateInsert(code: string): void {
  try {
    localStorage.setItem(SCRIPT_TPL_INSERT_KEY, code);
  } catch {
    /* ignore storage errors */
  }
}

export function consumeTemplateInsert(): string {
  try {
    const val = localStorage.getItem(SCRIPT_TPL_INSERT_KEY) || '';
    if (val) localStorage.removeItem(SCRIPT_TPL_INSERT_KEY);
    return val;
  } catch {
    return '';
  }
}

// ---------- API endpoints ----------
export const SCRIPT_API = {
  interceptors: '/api/interceptors',
  interceptorsUpsert: '/api/interceptors/upsert',
  file: '/api/script/file',
  fileCopy: '/api/script/file/copy',
  env: '/api/script/env',
  tpl: '/api/script/tpl',
  logs: '/api/script/logs',
  logsStream: '/api/script/logs/stream',
  recent: '/api/script/recent',
  dryrun: '/api/script/dryrun',
  check: '/api/script/check',
  pickfile: '/api/pickfile',
  filterValidate: '/api/filter/validate',
} as const;

export function getInterceptors(): Promise<InterceptorsResponse> {
  return getJSON<InterceptorsResponse>(SCRIPT_API.interceptors, { cache: 'no-store' });
}

export function putInterceptors(patch: InterceptorsPatch): Promise<InterceptorsResponse> {
  return putJSON<InterceptorsResponse>(SCRIPT_API.interceptors, patch);
}

export function upsertInterceptor(payload: InterceptorUpsertPayload): Promise<InterceptorUpsertResponse> {
  return postJSON<InterceptorUpsertResponse>(SCRIPT_API.interceptorsUpsert, payload);
}

export function getScriptFile(name: string): Promise<ScriptFileResponse> {
  return getJSON<ScriptFileResponse>(`${SCRIPT_API.file}?name=${encodeURIComponent(name)}`, {
    cache: 'no-store',
  });
}

export function getScriptFileByRule(ruleId: string): Promise<ScriptFileResponse> {
  return getJSON<ScriptFileResponse>(`${SCRIPT_API.file}?ruleId=${encodeURIComponent(ruleId)}`, {
    cache: 'no-store',
  });
}

export function saveScriptFile(name: string, content: string): Promise<ScriptFileSaveResponse> {
  return putJSON<ScriptFileSaveResponse>(SCRIPT_API.file, { name, content });
}

export function deleteScriptFile(name: string): Promise<ScriptFileDeleteResponse> {
  return deleteJSON<ScriptFileDeleteResponse>(`${SCRIPT_API.file}?name=${encodeURIComponent(name)}`);
}

export function copyScriptFile(from: string, to: string): Promise<ScriptFileSaveResponse> {
  return postJSON<ScriptFileSaveResponse>(SCRIPT_API.fileCopy, { from, to });
}

export function getScriptEnv(): Promise<ScriptEnvInfo> {
  return getJSON<ScriptEnvInfo>(SCRIPT_API.env, { cache: 'no-store' });
}

export function saveScriptEnv(
  python: string,
  timeoutSec: number,
): Promise<{ ok: boolean; python: string; timeoutSec: number }> {
  return putJSON(SCRIPT_API.env, { python, timeoutSec });
}

export function getScriptTemplates(): Promise<ScriptTemplatesResponse> {
  return getJSON<ScriptTemplatesResponse>(SCRIPT_API.tpl, { cache: 'no-store' });
}

export function saveScriptTemplates(
  items: ScriptTemplate[],
): Promise<{ ok: boolean; items: ScriptTemplate[] }> {
  return putJSON(SCRIPT_API.tpl, { items });
}

export function getScriptLogs(ruleId: string, limit = 200): Promise<ScriptLogsResponse> {
  return getJSON<ScriptLogsResponse>(
    `${SCRIPT_API.logs}?ruleId=${encodeURIComponent(ruleId)}&limit=${limit}`,
    { cache: 'no-store' },
  );
}

export function clearScriptLogs(ruleId: string): Promise<{ ok: boolean }> {
  return deleteJSON<{ ok: boolean }>(`${SCRIPT_API.logs}?ruleId=${encodeURIComponent(ruleId)}`);
}

export function buildScriptLogsStreamUrl(ruleId: string): string {
  return apiUrl(`${SCRIPT_API.logsStream}?ruleId=${encodeURIComponent(ruleId)}`);
}

export function getRecentFlows(): Promise<ScriptRecentFlowsResponse> {
  return getJSON<ScriptRecentFlowsResponse>(SCRIPT_API.recent, { cache: 'no-store' });
}

export function runScriptDryRun(payload: ScriptDryRunRequest): Promise<ScriptDryRunResult> {
  return postJSON<ScriptDryRunResult>(SCRIPT_API.dryrun, payload);
}

export function checkScriptCode(
  code: string,
  phase: string,
  signal?: AbortSignal,
): Promise<ScriptCheckResult> {
  return postJSON<ScriptCheckResult>(SCRIPT_API.check, { code, phase }, { signal, timeoutMs: 4000 });
}

export function pickLocalFile(title: string, exts: string[] = []): Promise<PickFileResponse> {
  return postJSON<PickFileResponse>(SCRIPT_API.pickfile, { title, exts });
}

export function validateFilterExpr(expr: string): Promise<FilterValidateResponse> {
  const s = String(expr || '').trim();
  if (!s) return Promise.resolve({ ok: true, error: '' });
  return postJSON<FilterValidateResponse>(SCRIPT_API.filterValidate, { filter: s });
}

export function isPickfileUnsupported(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof ApiError) {
    if (err.status === 501) return true;
    return err.rawDetail.includes('no-native-dialog') || err.detail.includes('no-native-dialog');
  }
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('no-native-dialog') || msg.includes('501');
}

// ---------- Pure helpers ----------
export function generateScriptId(): string {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function generateTemplateId(): string {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export function managedScriptName(raw: string | undefined | null): string {
  const s = String(raw || '').replace(/\\/g, '/').trim();
  const m = /^scripts\/([^/]+)$/.exec(s);
  if (m) return m[1];
  if (s && !s.includes('/') && !s.includes(':')) return s;
  return '';
}

export function isExternalScript(rule: Pick<ExtRule, 'script'> | null | undefined): boolean {
  if (!rule) return false;
  return !managedScriptName(rule.script);
}

export function normalizePhase(raw: string | undefined | null): ScriptPhase {
  const p = String(raw || 'both').toLowerCase();
  if (p === 'request') return 'request';
  if (p === 'response') return 'response';
  return 'both';
}

export function defaultPythonScriptCode(): string {
  return [
    'from mitmproxy import http, ctx',
    '',
    '',
    'def request(flow: http.HTTPFlow) -> None:',
    '    # Called before the request is sent upstream.',
    '    flow.request.headers["X-Qing-Script"] = "1"',
    '    ctx.log.info(f"request: {flow.request.method} {flow.request.pretty_url}")',
    '',
    '',
    'def response(flow: http.HTTPFlow) -> None:',
    '    # Called after the response is received from upstream.',
    '    if flow.response is not None:',
    '        flow.response.headers["X-Qing-Script"] = "1"',
    '',
  ].join('\n');
}

export function nowTimestamp(): string {
  try {
    return new Date().toLocaleString(undefined, { hour12: false });
  } catch {
    return new Date().toISOString();
  }
}

export function formatLogTime(ms?: number): string {
  const d = ms ? new Date(ms) : new Date();
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export async function cleanupDeletedManagedFiles(
  deletedRules: readonly ExtRule[],
  remainingRules: readonly ExtRule[],
): Promise<void> {
  const inUse = new Set<string>();
  for (const r of remainingRules) {
    if (r.kind === 'script') {
      const m = managedScriptName(r.script);
      if (m) inUse.add(m);
    }
  }
  const toDelete = new Set<string>();
  for (const r of deletedRules) {
    if (r.kind === 'script') {
      const m = managedScriptName(r.script);
      if (m && !inUse.has(m)) toDelete.add(m);
    }
  }
  if (toDelete.size === 0) return;
  await Promise.all(
    Array.from(toDelete).map((name) => deleteScriptFile(name).catch(() => undefined)),
  );
}

export interface HeaderDiffLine {
  kind: 'add' | 'rem' | 'mod';
  text: string;
}

export function normalizeHeaderPairs(
  raw: HeaderPair[] | Record<string, string | string[]> | undefined | null,
): { map: Map<string, { name: string; vals: string[] }>; order: string[] } {
  const map = new Map<string, { name: string; vals: string[] }>();
  const order: string[] = [];
  const push = (k: unknown, v: unknown) => {
    const key = String(k ?? '');
    if (!key) return;
    const lk = key.toLowerCase();
    let entry = map.get(lk);
    if (!entry) {
      entry = { name: key, vals: [] };
      map.set(lk, entry);
      order.push(lk);
    }
    entry.vals.push(String(v ?? ''));
  };
  if (Array.isArray(raw)) {
    for (const pair of raw) {
      if (Array.isArray(pair) && pair.length >= 2) {
        push(pair[0], pair[1]);
      }
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (Array.isArray(v)) {
        for (const item of v) push(k, item);
      } else {
        push(k, v);
      }
    }
  }
  return { map, order };
}

export function diffHeaderPairs(
  beforeH: HeaderPair[] | Record<string, string | string[]> | undefined | null,
  afterH: HeaderPair[] | Record<string, string | string[]> | undefined | null,
): HeaderDiffLine[] {
  const b = normalizeHeaderPairs(beforeH);
  const a = normalizeHeaderPairs(afterH);
  const keys = Array.from(new Set([...b.order, ...a.order])).sort();
  const lines: HeaderDiffLine[] = [];
  for (const lk of keys) {
    const eb = b.map.get(lk);
    const ea = a.map.get(lk);
    const name = ea?.name || eb?.name || lk;
    if (!eb && ea) {
      for (const v of ea.vals) {
        lines.push({ kind: 'add', text: `+ ${name}: ${v}` });
      }
    } else if (eb && !ea) {
      for (const v of eb.vals) {
        lines.push({ kind: 'rem', text: `- ${name}: ${v}` });
      }
    } else if (eb && ea) {
      const vb = eb.vals.join(', ');
      const va = ea.vals.join(', ');
      if (vb !== va) {
        lines.push({ kind: 'mod', text: `~ ${name}: ${vb} -> ${va}` });
      }
    }
  }
  return lines;
}

export function truncBody(txt: string | undefined | null, limit = 600): { text: string; truncated: boolean; total: number } {
  const s = String(txt ?? '');
  if (s.length <= limit) return { text: s, truncated: false, total: s.length };
  return { text: s.slice(0, limit), truncated: true, total: s.length };
}

// ---------- 6 Built-in Python Templates (ported from rules_scripts.js) ----------
export const BUILTIN_SCRIPT_TEMPLATES: readonly BuiltinScriptTemplate[] = [
  {
    id: 'b1',
    nameKey: 'sc.tpl_b1_name',
    author: '@qing',
    code: [
      'import time',
      'from mitmproxy import http, ctx',
      '',
      '',
      'def request(flow: http.HTTPFlow) -> None:',
      '    flow.request.headers["X-Qing-Client"] = "desktop"',
      '    flow.request.headers["X-Request-Time"] = str(int(time.time() * 1000))',
      '    ctx.log.info(f"injected headers for {flow.request.method} {flow.request.pretty_url}")',
      '',
    ].join('\n'),
  },
  {
    id: 'b2',
    nameKey: 'sc.tpl_b2_name',
    author: '@qing',
    code: [
      'import json',
      'from mitmproxy import http, ctx',
      '',
      '',
      'def response(flow: http.HTTPFlow) -> None:',
      '    if flow.response is None:',
      '        return',
      '    ctype = (flow.response.headers.get("content-type") or "").lower()',
      '    if "json" not in ctype:',
      '        return',
      '    try:',
      '        data = json.loads(flow.response.text or "{}")',
      '    except Exception as exc:',
      '        ctx.log.info(f"skip invalid JSON: {exc}")',
      '        return',
      '    if isinstance(data, dict):',
      '        data["_debug"] = {"patched": True, "url": flow.request.pretty_url}',
      '        flow.response.text = json.dumps(data, ensure_ascii=False, indent=2)',
      '        flow.response.headers["Content-Type"] = "application/json; charset=utf-8"',
      '        flow.response.headers.pop("content-length", None)',
      '        ctx.log.info(f"patched JSON response for {flow.request.pretty_url}")',
      '',
    ].join('\n'),
  },
  {
    id: 'b3',
    nameKey: 'sc.tpl_b3_name',
    author: '@qing',
    code: [
      'import json',
      'from mitmproxy import http, ctx',
      '',
      '',
      'def request(flow: http.HTTPFlow) -> None:',
      '    if "/mock/ping" in flow.request.path:',
      '        payload = json.dumps({"ok": True, "source": "qing-mock"}).encode("utf-8")',
      '        flow.response = http.Response.make(',
      '            200,',
      '            payload,',
      '            {"Content-Type": "application/json; charset=utf-8"},',
      '        )',
      '        ctx.log.info(f"mocked {flow.request.pretty_url}")',
      '    elif "/block/" in flow.request.path:',
      '        flow.kill()',
      '        ctx.log.info(f"killed {flow.request.pretty_url}")',
      '',
    ].join('\n'),
  },
  {
    id: 'b4',
    nameKey: 'sc.tpl_b4_name',
    author: '@qing',
    code: [
      'import hashlib',
      'import time',
      'from mitmproxy import http, ctx',
      '',
      'SECRET = "change-me"',
      '',
      '',
      'def request(flow: http.HTTPFlow) -> None:',
      '    ts = str(int(time.time()))',
      '    flow.request.query["ts"] = ts',
      '    pairs = sorted(',
      '        (k, v) for k, v in flow.request.query.items() if k != "sign"',
      '    )',
      '    canonical = "&".join(f"{k}={v}" for k, v in pairs) + f"&secret={SECRET}"',
      '    sign = hashlib.md5(canonical.encode("utf-8")).hexdigest()',
      '    flow.request.query["sign"] = sign',
      '    ctx.log.info(f"signed query: sign={sign}")',
      '',
    ].join('\n'),
  },
  {
    id: 'b5',
    nameKey: 'sc.tpl_b5_name',
    author: '@qing',
    code: [
      'import base64',
      'import hashlib',
      'import hmac',
      'import time',
      'import uuid',
      'from mitmproxy import http, ctx',
      '',
      'SECRET_KEY = b"change-me-secret"',
      '',
      '',
      'def request(flow: http.HTTPFlow) -> None:',
      '    nonce = uuid.uuid4().hex[:16]',
      '    start_ms = int(time.time() * 1000)',
      '    body = flow.request.text or ""',
      '    msg = f"{flow.request.method}\\n{flow.request.path}\\n{nonce}\\n{body}".encode("utf-8")',
      '    digest = hmac.new(SECRET_KEY, msg, hashlib.sha256).digest()',
      '    sig = base64.b64encode(digest).decode("ascii")',
      '    flow.request.headers["X-Qing-Nonce"] = nonce',
      '    flow.request.headers["X-Qing-Signature"] = sig',
      '    flow.metadata["qing_nonce"] = nonce',
      '    flow.metadata["qing_start_ms"] = start_ms',
      '    ctx.log.info(f"hmac signed nonce={nonce}")',
      '',
      '',
      'def response(flow: http.HTTPFlow) -> None:',
      '    if flow.response is None:',
      '        return',
      '    start_ms = flow.metadata.get("qing_start_ms")',
      '    nonce = flow.metadata.get("qing_nonce")',
      '    if nonce:',
      '        flow.response.headers["X-Qing-Req-Nonce"] = str(nonce)',
      '    if start_ms is not None:',
      '        elapsed = int(time.time() * 1000) - int(start_ms)',
      '        flow.response.headers["X-Qing-Elapsed-Ms"] = str(elapsed)',
      '',
    ].join('\n'),
  },
  {
    id: 'b6',
    nameKey: 'sc.tpl_b6_name',
    author: '@qing',
    code: [
      'import time',
      'from mitmproxy import http, ctx',
      '',
      '',
      'class RequestCounter:',
      '    def __init__(self, delay_sec: float = 0.2) -> None:',
      '        self.count = 0',
      '        self.delay_sec = delay_sec',
      '',
      '    def request(self, flow: http.HTTPFlow) -> None:',
      '        self.count += 1',
      '        flow.metadata["seq"] = self.count',
      '        flow.request.headers["X-Qing-Seq"] = str(self.count)',
      '        ctx.log.info(f"#{self.count} {flow.request.method} {flow.request.pretty_url}")',
      '',
      '    def response(self, flow: http.HTTPFlow) -> None:',
      '        if self.delay_sec > 0:',
      '            time.sleep(self.delay_sec)',
      '        if flow.response is not None:',
      '            seq = flow.metadata.get("seq", self.count)',
      '            flow.response.headers["X-Qing-Seq"] = str(seq)',
      '',
      '',
      'addons = [RequestCounter(delay_sec=0.2)]',
      '',
    ].join('\n'),
  },
];
