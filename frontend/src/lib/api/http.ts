// ============================================================
// 请求封装层（工单 #26）：全应用唯一允许出现 fetch 的位置（spec #18「治理」；
// ESLint 规则归工单 #27，本层的存在保证规则可执行）。
//
// 内核硬契约（middleware.go csrfGuard）：所有非 GET/HEAD/OPTIONS 请求必须带
// `Content-Type: application/json`，否则 415——**没有 body 的写请求也要带头**
// （浏览器不会自动补）。所以本层对一切写方法统一补 JSON 头，业务代码没有机会漏。
//
// 错误统一处理：非 2xx 一律抛 ApiError（带 category、status、method、path、原始详情与脱敏诊断 JSON），
// 网络层失败、超时、取消、JSON 解析失败精准分类，不再一刀切报「内核未连接」。
// 提示类反馈（toast / toastError）归共享 UI 原语，本层只负责抛错。
// ============================================================

import { t } from '../i18n.svelte';

export type ApiErrorCategory = 'http' | 'timeout' | 'aborted' | 'decode' | 'transport' | 'unconfigured';

const SENSITIVE_KEY_RE =
  /^(authorization|proxy-authorization|x-qing-collab-token|cookie|set-cookie|token|access_?token|refresh_?token|api_?key|secret|password|passwd)$/i;

function sanitizePath(p: string): string {
  return p.replace(
    /([?&](?:token|access_token|refresh_token|api_?key|key|secret|password)=)[^&#]*/gi,
    '$1***',
  );
}

function sanitizeValue(val: unknown, depth = 0): unknown {
  if (depth > 4) return '[depth-limit]';
  if (val == null) return val;
  if (typeof val === 'string') {
    return val
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***')
      .replace(/((?:token|api_?key|secret|password)\s*[=:]\s*["']?)[^\s"',;}]+/gi, '$1***');
  }
  if (Array.isArray(val)) return val.map((v) => sanitizeValue(v, depth + 1));
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '***' : sanitizeValue(v, depth + 1);
    }
    return out;
  }
  return val;
}

function compactDetail(text: string, maxLen = 150): string {
  const s = text.replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
}

function categoryLabel(category: ApiErrorCategory, status: number, timeoutMs?: number): string {
  switch (category) {
    case 'http':
      return t('err.cat_http', { status });
    case 'timeout': {
      const sec = timeoutMs ? Math.max(1, Math.round(timeoutMs / 1000)) : 0;
      return sec ? t('err.cat_timeout_sec', { sec }) : t('err.cat_timeout');
    }
    case 'aborted':
      return t('err.cat_aborted');
    case 'decode':
      return t('err.cat_decode');
    case 'unconfigured':
      return t('err.cat_unconfigured');
    case 'transport':
    default:
      return t('err.cat_transport');
  }
}

export interface ApiErrorInit {
  category: ApiErrorCategory;
  status: number;
  method: string;
  path: string;
  detail: string;
  rawDetail?: string;
  timeoutMs?: number;
  cause?: unknown;
}

/** 统一请求错误：非 2xx 响应、超时、取消、解析失败或网络层失败 */
export class ApiError extends Error {
  readonly category: ApiErrorCategory;
  /** HTTP 状态码；非 HTTP 类错误时为 0 */
  readonly status: number;
  readonly method: string;
  /** 请求路径（不含 origin，且敏感参数已脱敏），供日志与上层提示定位 */
  readonly path: string;
  /** 界面紧凑摘要（最多约 150 字） */
  readonly detail: string;
  /** 完整未截断原始报错或服务端正文 */
  readonly rawDetail: string;
  readonly timeoutMs?: number;
  readonly timestamp: string;

  constructor(init: ApiErrorInit);
  constructor(status: number, path: string, message: string);
  constructor(a: ApiErrorInit | number, b?: string, c?: string) {
    if (typeof a === 'number') {
      const status = a;
      const path = sanitizePath(b ?? '');
      const rawDetail = String(c ?? '').trim();
      const detail = compactDetail(rawDetail);
      const category: ApiErrorCategory = status > 0 ? 'http' : 'transport';
      const cat = categoryLabel(category, status);
      const msg = detail ? t('err.summary_with_detail', { category: cat, detail }) : cat;
      super(msg);
      this.name = 'ApiError';
      this.category = category;
      this.status = status;
      this.method = 'GET';
      this.path = path;
      this.detail = detail;
      this.rawDetail = rawDetail;
      this.timestamp = new Date().toISOString();
      return;
    }
    const cleanPath = sanitizePath(a.path);
    const rawDetail = String(a.rawDetail ?? a.detail ?? '').trim();
    const detail = compactDetail(a.detail || rawDetail);
    const cat = categoryLabel(a.category, a.status, a.timeoutMs);
    const msg = detail
      ? t('err.summary_with_detail', { category: cat, detail })
      : cleanPath
        ? t('err.summary_with_detail', { category: cat, detail: `${a.method} ${cleanPath}` })
        : cat;
    super(msg, a.cause !== undefined ? { cause: a.cause } : undefined);
    this.name = 'ApiError';
    this.category = a.category;
    this.status = a.status;
    this.method = a.method.toUpperCase();
    this.path = cleanPath;
    this.detail = detail;
    this.rawDetail = rawDetail;
    this.timeoutMs = a.timeoutMs;
    this.timestamp = new Date().toISOString();
  }

  toDisplaySummary(): string {
    return this.message;
  }

  toDiagnosticJson(): string {
    const win = window as unknown as { QING_VERSION?: string; __qingMeta?: { version?: string } };
    const appVersion = win.QING_VERSION || win.__qingMeta?.version || '';
    const causeText =
      this.cause instanceof Error
        ? `${this.cause.name}: ${this.cause.message}`.trim()
        : this.cause != null
          ? String(this.cause)
          : undefined;
    const payload = sanitizeValue({
      category: this.category,
      target: t('err.target_local_core'),
      method: this.method,
      path: this.path,
      status: this.status || undefined,
      timeoutMs: this.timeoutMs || undefined,
      detail: this.rawDetail || this.detail || undefined,
      cause: causeText,
      timestamp: this.timestamp,
      appVersion,
    });
    return JSON.stringify(payload, null, 2);
  }
}

/** 由响应体提取人类可读的错误信息与完整原文（csrfGuard 的 415 回 text/plain，其余多为 JSON） */
async function readResponseError(res: Response): Promise<{ detail: string; rawDetail: string }> {
  let text = '';
  try {
    text = (await res.text()).trim();
  } catch {
    /* 无 body */
  }
  if (!text) {
    const fallback = res.statusText || '';
    return { detail: fallback, rawDetail: fallback };
  }
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const msg = j.error ?? j.message ?? j.msg ?? j.detail;
    if (typeof msg === 'string' && msg.trim()) {
      return { detail: msg.trim(), rawDetail: text };
    }
  } catch {
    /* 非 JSON */
  }
  return { detail: text.split('\n', 1)[0], rawDetail: text };
}

/** 与旧前端 CORE 同口径：内核同源提供 UI 时用同源地址；非 http(s)（独立调试）回退固定内核地址 */
function baseOrigin(): string {
  const proto = location.protocol;
  if (proto === 'http:' || proto === 'https:') return location.origin;
  return 'http://127.0.0.1:9001';
}

function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return baseOrigin() + path;
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface RequestOptions {
  /** 请求体（自动 JSON.stringify）；写方法即使不带 body 也带 JSON 头 */
  body?: unknown;
  /** 页面卸载时仍要发出的请求（boot-mark 上报用，同旧前端口径） */
  keepalive?: boolean;
  signal?: AbortSignal;
  cache?: RequestCache;
  /** 请求超时（毫秒）；未传外部 signal 时自动挂 AbortSignal.timeout */
  timeoutMs?: number;
}

/**
 * 发请求并解析 JSON 响应。写方法统一带 `Content-Type: application/json`；
 * 非 2xx / 超时 / 解析失败 / 网络层失败均抛结构化 ApiError。
 */
export async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const m = method.toUpperCase();
  const headers: Record<string, string> = {};
  if (WRITE_METHODS.has(m)) {
    // 无 body 的 POST/DELETE 也必须带头（内核 415 的硬契约），见文件头说明
    headers['Content-Type'] = 'application/json';
  }
  let body: string | undefined;
  if (opts.body !== undefined) body = JSON.stringify(opts.body);

  let signal = opts.signal;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  if (opts.timeoutMs && opts.timeoutMs > 0 && !signal) {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      signal = AbortSignal.timeout(opts.timeoutMs);
    } else if (typeof AbortController !== 'undefined') {
      const ctrl = new AbortController();
      signal = ctrl.signal;
      timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, opts.timeoutMs);
    }
  }

  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method: m,
      headers,
      body,
      keepalive: opts.keepalive,
      signal,
      cache: opts.cache,
    });
  } catch (err) {
    if (timer) clearTimeout(timer);
    const errName = err instanceof Error ? err.name : '';
    const errMsg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    if (timedOut || errName === 'TimeoutError') {
      throw new ApiError({
        category: 'timeout',
        status: 0,
        method: m,
        path,
        timeoutMs: opts.timeoutMs,
        detail: `${m} ${sanitizePath(path)}`,
        rawDetail: errMsg,
        cause: err,
      });
    }
    if (errName === 'AbortError') throw err;
    throw new ApiError({
      category: 'transport',
      status: 0,
      method: m,
      path,
      detail: `${errMsg} [${m} ${sanitizePath(path)}]`,
      rawDetail: `${errMsg} [${m} ${sanitizePath(path)}]`,
      cause: err,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res.ok) {
    const { detail, rawDetail } = await readResponseError(res);
    throw new ApiError({
      category: 'http',
      status: res.status,
      method: m,
      path,
      detail,
      rawDetail,
    });
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch (err) {
    throw new ApiError({
      category: 'decode',
      status: res.status,
      method: m,
      path,
      detail: text.trim().slice(0, 120),
      rawDetail: text.trim().slice(0, 2000),
      cause: err,
    });
  }
}

export const getJSON = <T>(path: string, opts: Omit<RequestOptions, 'body'> = {}): Promise<T> =>
  request<T>('GET', path, opts);

export const postJSON = <T>(path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> =>
  request<T>('POST', path, { ...opts, body });

export const putJSON = <T>(path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> =>
  request<T>('PUT', path, { ...opts, body });

export const patchJSON = <T>(path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> =>
  request<T>('PATCH', path, { ...opts, body });

export const deleteJSON = <T>(path: string, opts: RequestOptions = {}): Promise<T> =>
  request<T>('DELETE', path, opts);

export interface TextWithHeadersResponse {
  text: string;
  headers: Headers;
  status: number;
}

/**
 * Fetch raw text response together with response headers (used by decoded body previews
 * that expose X-Qing-Body-Preview / X-Qing-Body-Total). Keeps fetch centralized in http.ts.
 */
export async function getTextWithHeaders(
  path: string,
  opts: Omit<RequestOptions, 'body'> = {},
): Promise<TextWithHeadersResponse> {
  let signal = opts.signal;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  if (opts.timeoutMs && opts.timeoutMs > 0 && !signal) {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      signal = AbortSignal.timeout(opts.timeoutMs);
    } else if (typeof AbortController !== 'undefined') {
      const ctrl = new AbortController();
      signal = ctrl.signal;
      timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, opts.timeoutMs);
    }
  }

  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method: 'GET',
      keepalive: opts.keepalive,
      signal,
      cache: opts.cache,
    });
  } catch (err) {
    if (timer) clearTimeout(timer);
    const errName = err instanceof Error ? err.name : '';
    const errMsg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    if (timedOut || errName === 'TimeoutError') {
      throw new ApiError({
        category: 'timeout',
        status: 0,
        method: 'GET',
        path,
        timeoutMs: opts.timeoutMs,
        detail: `GET ${sanitizePath(path)}`,
        rawDetail: errMsg,
        cause: err,
      });
    }
    if (errName === 'AbortError') throw err;
    throw new ApiError({
      category: 'transport',
      status: 0,
      method: 'GET',
      path,
      detail: `${errMsg} [GET ${sanitizePath(path)}]`,
      rawDetail: `${errMsg} [GET ${sanitizePath(path)}]`,
      cause: err,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res.ok) {
    const { detail, rawDetail } = await readResponseError(res);
    throw new ApiError({
      category: 'http',
      status: res.status,
      method: 'GET',
      path,
      detail,
      rawDetail,
    });
  }
  return {
    text: await res.text(),
    headers: res.headers,
    status: res.status,
  };
}
