// ============================================================
// Pure session detail data types, parsers, and formatters (Spec #1 / Ticket #5).
// Matches proxy.Flow JSON from GET /api/flow/{id}?lite=1 and preview headers
// from GET /api/flow/{id}/body/decoded. Zero DOM / fetch dependencies.
// ============================================================
import type { FlowSummary } from './flow-filter';

export type HeaderPair = readonly [name: string, value: string];

export interface EarlyHint {
  code: number;
  status?: string;
  headers?: HeaderPair[];
}

export interface CertInfo {
  subject?: string;
  issuer?: string;
  commonName?: string;
  organization?: string;
  organizationalUnit?: string;
  country?: string;
  stateOrProvince?: string;
  locality?: string;
  issuerCommonName?: string;
  serialNumber?: string;
  notBefore?: string;
  notAfter?: string;
  fingerprintSha1?: string;
  fingerprintSha256?: string;
  dnsNames?: string[];
  isCa?: boolean;
}

export interface TLSInfo {
  version?: string;
  versionId?: number;
  cipher?: string;
  cipherSuite?: string;
  cipherSuiteId?: number;
  alpn?: string;
  alpnOffered?: string[];
  serverName?: string;
  subjectCN?: string;
  issuer?: string;
  serverCert?: CertInfo;
  clientCert?: CertInfo;
  chainLen?: number;
  handshakeError?: string;
  certWarning?: string;
}

export interface FlowScriptLog {
  /** Go wire fields (src/core/internal/proxy/flow.go FlowScriptLog) */
  ruleId?: string;
  ruleName?: string;
  phase?: string;
  action?: string;
  durationMs?: number;
  timeMs?: number;
  logs?: string[];
  error?: string;
  /** Legacy / optional fields */
  ts?: number;
  level?: string;
  script?: string;
  message?: string;
  msg?: string;
  data?: unknown;
}

export interface InterceptorHit {
  kind?: string;
  category?: string;
  name?: string;
  rule?: string;
  ruleId?: string;
  id?: string;
  phase?: string;
  action?: string;
  count?: number;
  detail?: string;
  reqCount?: number;
  respCount?: number;
  reqStatus?: string;
  respStatus?: string;
  reqStatusNote?: string;
  respStatusNote?: string;
}

export interface RespSnapshot {
  statusCode?: number;
  statusText?: string;
  headers?: HeaderPair[];
  contentType?: string;
  body?: string;
  bodyBase64?: string;
  bodySize?: number;
  origSize?: number;
  truncated?: boolean;
  hasBodyFile?: boolean;
}

export interface FlowDetail extends FlowSummary {
  reqHeaders?: HeaderPair[];
  respHeaders?: HeaderPair[];
  reqTrailers?: HeaderPair[];
  respTrailers?: HeaderPair[];
  earlyHints?: EarlyHint[];
  reqBody?: string;
  respBody?: string;
  reqBodyRaw?: string;
  reqBodyBase64?: string;
  respBodyBase64?: string;
  reqTruncated?: boolean;
  respTruncated?: boolean;
  bodyLite?: boolean;
  reqBodyLite?: boolean;
  respBodyLite?: boolean;
  reqBodySniff?: string;
  respBodySniff?: string;
  reqBodyKept?: number;
  respBodyKept?: number;
  reqBodyOmitted?: string;
  respBodyOmitted?: string;
  reqBodyFile?: string;
  respBodyFile?: string;
  reqBodyFileSize?: number;
  respBodyFileSize?: number;
  reqBodyFileCapped?: boolean;
  respBodyFileCapped?: boolean;
  reqBodySize?: number;
  respBodySize?: number;
  reqHeadersSize?: number;
  respHeadersSize?: number;
  notes?: string[];
  scriptLogs?: FlowScriptLog[];
  respOrig?: RespSnapshot;
  respDraft?: RespSnapshot;
  hasRespOrig?: boolean;
  hasRespDraft?: boolean;
  respRev?: number;
  breakpointDraftDirty?: boolean;
  interceptors?: string[];
  interceptorHits?: InterceptorHit[];
  gatewayAction?: string;
  gatewayRule?: string;
  directResponse?: boolean;
  directUpstream?: string;
  directUpstreamStatus?: number;
  directUpstreamError?: string;
  serverIP?: string;
  serverPort?: number;
  clientPort?: number;
  appPackage?: string;
  clientModel?: string;
  streamId?: number;
  connId?: number;
  proxyProto?: string;
  source?: string;
  origin?: string;
  aiSession?: string;
  aiRuleHit?: boolean;
  incognito?: boolean;
  replay?: boolean;
  tunnel?: boolean;
  isWebSocket?: boolean;
  wsClosed?: boolean;
  isSSE?: boolean;
  sseCount?: number;
  tcpChunkCount?: number;
  appProto?: string;
  isGrpc?: boolean;
  grpcStatus?: string;
  grpcMessage?: string;
  reqHeaderCount?: number;
  respHeaderCount?: number;
  reqCookieCount?: number;
  respSetCookieCount?: number;
  tls?: TLSInfo;
}

export type CodeLanguage = 'json' | 'html' | 'xml' | 'javascript' | 'css' | 'yaml' | 'http-raw' | 'text';

export interface ParsedCookie {
  name: string;
  value: string;
}

export interface ParsedSetCookie {
  name: string;
  value: string;
  path?: string;
  domain?: string;
  maxAge?: string;
  expires?: string;
  sameSite?: string;
  secure: boolean;
  httpOnly: boolean;
}

export interface TimingBreakdown {
  sendMs: number;
  ttfbMs: number;
  downloadMs: number;
  totalMs: number;
  sendPct: number;
  ttfbPct: number;
  downloadPct: number;
  hasDetailedPhases: boolean;
}

export type JsonTransformResult =
  | { ok: true; text: string }
  | { ok: false; error: string };

export interface BodyPreviewMeta {
  isPreview: boolean;
  isTruncated?: boolean;
  totalBytes: number;
  contentType: string;
}

export function getHeaderValue(headers: readonly HeaderPair[] | undefined, name: string): string {
  if (!headers || !name) return '';
  const target = name.toLowerCase();
  for (const [k, v] of headers) {
    if (String(k).toLowerCase() === target) return String(v ?? '');
  }
  return '';
}

function stripMimeParams(contentType: string): string {
  const semi = contentType.indexOf(';');
  return (semi >= 0 ? contentType.slice(0, semi) : contentType).trim().toLowerCase();
}

function detectLangFromExtension(pathOrUrl: string): CodeLanguage | null {
  const clean = pathOrUrl.split('#', 1)[0].split('?', 1)[0].toLowerCase();
  const dot = clean.lastIndexOf('.');
  if (dot < 0 || dot < clean.lastIndexOf('/')) return null;
  const ext = clean.slice(dot + 1);
  if (ext === 'json' || ext === 'ndjson' || ext === 'jsonl' || ext === 'har') return 'json';
  if (ext === 'html' || ext === 'htm' || ext === 'xhtml') return 'html';
  if (ext === 'xml' || ext === 'svg' || ext === 'plist') return 'xml';
  if (ext === 'js' || ext === 'mjs' || ext === 'cjs' || ext === 'jsx' || ext === 'ts' || ext === 'tsx') {
    return 'javascript';
  }
  if (ext === 'css') return 'css';
  if (ext === 'yaml' || ext === 'yml') return 'yaml';
  return null;
}

function detectLangFromBody(body: string): CodeLanguage | null {
  const trimmed = body.trimStart();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      /* fall through */
    }
  }
  const head = trimmed.slice(0, 64).toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html')) return 'html';
  if (head.startsWith('<?xml') || head.startsWith('<svg')) return 'xml';
  return null;
}

export function detectCodeLanguage(
  contentType?: string,
  pathOrUrl?: string,
  body?: string,
): CodeLanguage {
  const mime = stripMimeParams(contentType || '');
  if (mime) {
    if (mime.includes('json')) return 'json';
    if (mime === 'text/html' || mime === 'application/xhtml+xml') return 'html';
    if (mime.includes('xml')) return 'xml';
    if (mime.includes('javascript') || mime.includes('ecmascript')) return 'javascript';
    if (mime === 'text/css') return 'css';
    if (mime.includes('yaml')) return 'yaml';
  }
  if (pathOrUrl) {
    const extLang = detectLangFromExtension(pathOrUrl);
    if (extLang) return extLang;
  }
  if (body) {
    const sniff = detectLangFromBody(body);
    if (sniff) return sniff;
  }
  return 'text';
}

export function languageExtension(lang: CodeLanguage): string {
  switch (lang) {
    case 'json':
      return 'json';
    case 'html':
      return 'html';
    case 'xml':
      return 'xml';
    case 'javascript':
      return 'js';
    case 'css':
      return 'css';
    case 'yaml':
      return 'yaml';
    default:
      return 'txt';
  }
}

export function parseRequestCookies(headers: readonly HeaderPair[] | undefined): ParsedCookie[] {
  if (!headers) return [];
  const out: ParsedCookie[] = [];
  for (const [rawName, rawVal] of headers) {
    if (String(rawName).toLowerCase() !== 'cookie') continue;
    const parts = String(rawVal ?? '').split(';');
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq < 0) {
        out.push({ name: trimmed, value: '' });
      } else {
        out.push({
          name: trimmed.slice(0, eq).trim(),
          value: trimmed.slice(eq + 1).trim(),
        });
      }
    }
  }
  return out;
}

export function parseResponseSetCookies(
  headers: readonly HeaderPair[] | undefined,
): ParsedSetCookie[] {
  if (!headers) return [];
  const out: ParsedSetCookie[] = [];
  for (const [rawName, rawVal] of headers) {
    if (String(rawName).toLowerCase() !== 'set-cookie') continue;
    const parts = String(rawVal ?? '').split(';');
    if (parts.length === 0) continue;
    const first = parts[0].trim();
    if (!first) continue;
    const eq = first.indexOf('=');
    const cookie: ParsedSetCookie = {
      name: eq < 0 ? first : first.slice(0, eq).trim(),
      value: eq < 0 ? '' : first.slice(eq + 1).trim(),
      secure: false,
      httpOnly: false,
    };
    for (let i = 1; i < parts.length; i++) {
      const attr = parts[i].trim();
      if (!attr) continue;
      const aEq = attr.indexOf('=');
      const aKey = (aEq < 0 ? attr : attr.slice(0, aEq)).trim().toLowerCase();
      const aVal = aEq < 0 ? '' : attr.slice(aEq + 1).trim();
      switch (aKey) {
        case 'path':
          if (aVal) cookie.path = aVal;
          break;
        case 'domain':
          if (aVal) cookie.domain = aVal;
          break;
        case 'max-age':
          if (aVal) cookie.maxAge = aVal;
          break;
        case 'expires':
          if (aVal) cookie.expires = aVal;
          break;
        case 'samesite':
          if (aVal) cookie.sameSite = aVal;
          break;
        case 'secure':
          cookie.secure = true;
          break;
        case 'httponly':
          cookie.httpOnly = true;
          break;
      }
    }
    out.push(cookie);
  }
  return out;
}

function formatHeaderLines(headers: readonly HeaderPair[] | undefined): string[] {
  if (!headers || headers.length === 0) return [];
  return headers.map(([k, v]) => `${k}: ${v}`);
}

export function buildRawRequest(flow: FlowDetail, bodyOverride?: string): string {
  const target = flow.path && flow.path.trim() ? flow.path : '/';
  const proto = flow.protocol && flow.protocol.trim() ? flow.protocol : 'HTTP/1.1';
  const lines = [`${flow.method || 'GET'} ${target} ${proto}`, ...formatHeaderLines(flow.reqHeaders)];
  const body = bodyOverride !== undefined ? bodyOverride : flow.reqBody ?? '';
  return body ? `${lines.join('\r\n')}\r\n\r\n${body}` : `${lines.join('\r\n')}\r\n`;
}

export function buildRawResponse(flow: FlowDetail, bodyOverride?: string): string {
  const proto = flow.protocol && flow.protocol.trim() ? flow.protocol : 'HTTP/1.1';
  const statusText = flow.statusText ? ` ${flow.statusText}` : '';
  const lines = [`${proto} ${flow.statusCode}${statusText}`, ...formatHeaderLines(flow.respHeaders)];
  const body = bodyOverride !== undefined ? bodyOverride : flow.respBody ?? '';
  return body ? `${lines.join('\r\n')}\r\n\r\n${body}` : `${lines.join('\r\n')}\r\n`;
}

export function computeTimingBreakdown(
  flow: Pick<FlowDetail, 'reqStartMs' | 'reqEndMs' | 'respStartMs' | 'respEndMs' | 'durationMs'>,
): TimingBreakdown {
  const reqStart = Number(flow.reqStartMs) || 0;
  const reqEnd = Number(flow.reqEndMs) || 0;
  const respStart = Number(flow.respStartMs) || 0;
  const respEnd = Number(flow.respEndMs) || 0;
  const fallbackTotal = Math.max(0, Number(flow.durationMs) || 0);

  if (reqStart > 0 && respEnd >= reqStart) {
    if (respStart <= 0) {
      const totalMs = Math.max(respEnd - reqStart, fallbackTotal);
      return {
        sendMs: 0,
        ttfbMs: 0,
        downloadMs: 0,
        totalMs,
        sendPct: 0,
        ttfbPct: 0,
        downloadPct: 0,
        hasDetailedPhases: false,
      };
    }
    const sendMs = reqEnd >= reqStart ? reqEnd - reqStart : 0;
    const ttfbBase = reqEnd >= reqStart ? reqEnd : reqStart;
    const ttfbMs = respStart >= ttfbBase ? respStart - ttfbBase : 0;
    const dlBase = respStart >= ttfbBase ? respStart : ttfbBase;
    const downloadMs = respEnd >= dlBase ? respEnd - dlBase : 0;
    const totalMs = Math.max(respEnd - reqStart, sendMs + ttfbMs + downloadMs, fallbackTotal);
    const denom = totalMs > 0 ? totalMs : 1;
    return {
      sendMs,
      ttfbMs,
      downloadMs,
      totalMs,
      sendPct: (sendMs / denom) * 100,
      ttfbPct: (ttfbMs / denom) * 100,
      downloadPct: (downloadMs / denom) * 100,
      hasDetailedPhases: true,
    };
  }

  return {
    sendMs: 0,
    ttfbMs: 0,
    downloadMs: 0,
    totalMs: fallbackTotal,
    sendPct: 0,
    ttfbPct: 0,
    downloadPct: 0,
    hasDetailedPhases: false,
  };
}

export function formatJsonSafe(text: string): JsonTransformResult {
  try {
    const parsed = JSON.parse(text);
    return { ok: true, text: JSON.stringify(parsed, null, 2) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function minifyJsonSafe(text: string): JsonTransformResult {
  try {
    const parsed = JSON.parse(text);
    return { ok: true, text: JSON.stringify(parsed) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function sanitizeDownloadFilename(
  raw: string,
  fallbackExt = 'txt',
  forceExt = false,
): string {
  const trimmed = String(raw ?? '').trim();
  const baseName = trimmed.replace(/^.*[/\\]/, '');
  let cleaned = '';
  for (let i = 0; i < baseName.length; i++) {
    const ch = baseName[i];
    const code = baseName.charCodeAt(i);
    if (code <= 0x1f || '<>:"/\\|?*'.includes(ch)) cleaned += '_';
    else cleaned += ch;
  }
  const base = cleaned.trim();
  const ext = fallbackExt.replace(/^\.+/, '') || 'txt';
  if (!base || base === '.' || base === '..') return `payload.${ext}`;
  if (forceExt) {
    if (base.toLowerCase().endsWith(`.${ext.toLowerCase()}`)) return base;
    return `${base}.${ext}`;
  }
  const dot = base.lastIndexOf('.');
  const candidateExt = dot > 0 ? base.slice(dot + 1) : '';
  if (dot <= 0 || !/^[a-z0-9]{1,10}$/i.test(candidateExt)) return `${base}.${ext}`;
  return base;
}

export function parseBodyPreviewHeaders(headers: Headers): BodyPreviewMeta {
  const isPreview = headers.get('X-Qing-Body-Preview') === '1';
  const isTruncated = headers.get('X-Qing-Body-Truncated') === '1';
  const rawTotal = Number(headers.get('X-Qing-Body-Total') || '0');
  const totalBytes = Number.isFinite(rawTotal) && rawTotal > 0 ? rawTotal : 0;
  const contentType = headers.get('Content-Type') || '';
  return { isPreview, isTruncated, totalBytes, contentType };
}

export function resolveFlowBodyTruncated(opts: {
  flowTruncated?: boolean;
  hasBodyFile?: boolean;
  bodyFileCapped?: boolean;
  previewMeta?: Pick<BodyPreviewMeta, 'isPreview' | 'isTruncated'> | null;
}): boolean {
  const captureTruncated = opts.hasBodyFile
    ? Boolean(opts.bodyFileCapped)
    : Boolean(opts.flowTruncated);
  return Boolean(opts.previewMeta?.isPreview || opts.previewMeta?.isTruncated || captureTruncated);
}
