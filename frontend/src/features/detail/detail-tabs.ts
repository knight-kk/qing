// ============================================================
// Dual-Side Detail Tab Classifier, Preview Detector & Tab Preferences
// (M1-Parity #21)
// Zero DOM / fetch dependencies.
// ============================================================
import { getHeaderValue, type FlowDetail, type HeaderPair } from '../../lib/flow-detail';
import { extractMultipartBoundary, parseQueryString } from './form-multipart';

export type PreviewKind =
  | 'html'
  | 'image'
  | 'svg'
  | 'audio'
  | 'video'
  | 'pdf'
  | 'markdown'
  | 'xml'
  | 'font'
  | 'download';

export type ProtoPaneMode = 'proto' | 'graphql' | 'msgpack' | 'cbor' | 'dns';

export type SideTabId =
  | 'overview'
  | 'headers'
  | 'query'
  | 'cookies'
  | 'form'
  | 'multipart'
  | 'body'
  | 'json'
  | 'preview'
  | 'proto'
  | 'hex'
  | 'raw'
  | 'trailers'
  | 'early-hints'
  | 'stream'
  | 'timing'
  | 'notices'
  | 'interceptor';

export interface DetailTabPrefs {
  hiddenTabs: string[];
  alwaysShowHex: boolean;
  headerBadgeNames: string[];
}

export const DEFAULT_DETAIL_TAB_PREFS: DetailTabPrefs = {
  hiddenTabs: [],
  alwaysShowHex: true,
  headerBadgeNames: ['cache-control', 'content-encoding'],
};

function stripMime(ct: string): string {
  const i = ct.indexOf(';');
  return (i >= 0 ? ct.slice(0, i) : ct).trim().toLowerCase();
}

export function detectPreviewKind(
  contentType: string,
  pathOrUrl: string,
  body: string,
  headers: readonly HeaderPair[] | undefined,
  statusCode: number,
): PreviewKind | null {
  const mime = stripMime(contentType || '');
  const cleanUrl = (pathOrUrl || '').split('#', 1)[0].split('?', 1)[0].toLowerCase();
  const disp = getHeaderValue(headers, 'content-disposition').toLowerCase();

  if (statusCode === 206 || disp.includes('attachment')) {
    return 'download';
  }
  if (mime === 'image/svg+xml' || cleanUrl.endsWith('.svg')) {
    return 'svg';
  }
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif|ico|bmp)$/i.test(cleanUrl)) {
    return 'image';
  }
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|aac|m4a|flac|opus)$/i.test(cleanUrl)) {
    return 'audio';
  }
  if (mime.startsWith('video/') || /\.(mp4|webm|mov|m4v|ogv)$/i.test(cleanUrl)) {
    return 'video';
  }
  if (mime === 'application/pdf' || cleanUrl.endsWith('.pdf')) {
    return 'pdf';
  }
  if (
    mime.startsWith('font/') ||
    mime.includes('font-woff') ||
    mime.includes('fontobject') ||
    mime.includes('truetype') ||
    mime.includes('opentype') ||
    /\.(woff2?|ttf|otf|eot)$/i.test(cleanUrl)
  ) {
    return 'font';
  }
  if (mime === 'text/html' || mime === 'application/xhtml+xml' || /\.html?$/i.test(cleanUrl)) {
    return 'html';
  }
  if (mime === 'text/markdown' || mime === 'text/x-markdown' || /\.(md|markdown)$/i.test(cleanUrl)) {
    return 'markdown';
  }
  if (mime.includes('xml') || mime.includes('rss') || mime.includes('atom') || /\.(xml|rss|atom|plist)$/i.test(cleanUrl)) {
    return 'xml';
  }
  if (
    mime === 'application/octet-stream' ||
    mime === 'application/zip' ||
    mime === 'application/x-gzip' ||
    /\.(zip|tar|gz|7z|rar|apk|ipa|exe|dmg|pkg|bin)$/i.test(cleanUrl)
  ) {
    return 'download';
  }
  const head = (body || '').trimStart().slice(0, 64).toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html')) return 'html';
  if (head.startsWith('<svg')) return 'svg';
  if (head.startsWith('<?xml') || head.startsWith('<rss') || head.startsWith('<feed')) return 'xml';
  return null;
}

export function detectProtoMode(
  flow: FlowDetail,
  side: 'req' | 'resp',
  contentType: string,
  body: string,
): ProtoPaneMode | null {
  const mime = stripMime(contentType || '');
  const pathLow = (flow.path || flow.url || '').toLowerCase();
  if (
    flow.isGrpc ||
    mime.includes('grpc') ||
    mime.includes('protobuf') ||
    mime === 'application/x-proto'
  ) {
    return 'proto';
  }
  if (mime === 'application/dns-message' || pathLow.includes('/dns-query')) {
    return 'dns';
  }
  if (mime.includes('msgpack')) {
    return 'msgpack';
  }
  if (mime.includes('cbor')) {
    return 'cbor';
  }
  if (mime === 'application/graphql' || (side === 'req' && pathLow.includes('graphql') && body.includes('query'))) {
    return 'graphql';
  }
  if (side === 'req' && body && body.trimStart().startsWith('{')) {
    try {
      const obj = JSON.parse(body) as { query?: unknown };
      if (typeof obj.query === 'string' && /\b(query|mutation|subscription)\b/.test(obj.query)) {
        return 'graphql';
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

export function looksLikeJson(contentType: string, body: string): boolean {
  const mime = stripMime(contentType || '');
  if (mime.includes('json')) return true;
  const s = (body || '').trimStart();
  if (!s) return false;
  return s.startsWith('{') || s.startsWith('[') || s.startsWith(")]}'");
}

export function getVisibleSideTabs(
  flow: FlowDetail,
  side: 'req' | 'resp',
  opts: {
    reqContentType: string;
    respContentType: string;
    reqBodyText: string;
    respBodyText: string;
    prefs: DetailTabPrefs;
    forceText?: boolean;
  },
): SideTabId[] {
  const hidden = new Set(opts.prefs.hiddenTabs);
  const ct = side === 'req' ? opts.reqContentType : opts.respContentType;
  const body = side === 'req' ? opts.reqBodyText : opts.respBodyText;
  const headers = side === 'req' ? flow.reqHeaders : flow.respHeaders;
  const trailers = side === 'req' ? flow.reqTrailers : flow.respTrailers;
  const mime = stripMime(ct || '');

  const tabs: SideTabId[] = ['overview', 'headers'];

  if (side === 'req') {
    if (parseQueryString(flow.url || flow.path || '').length > 0) tabs.push('query');
    if (getHeaderValue(headers, 'cookie')) tabs.push('cookies');
    if (mime === 'application/x-www-form-urlencoded') tabs.push('form');
    if (mime === 'multipart/form-data' && extractMultipartBoundary(ct)) tabs.push('multipart');
    const hasReqBody = Boolean(body || (flow.reqBodySize ?? 0) > 0 || (flow.reqBodyBase64 ?? '').length > 0);
    if (hasReqBody) tabs.push('body');
    if (looksLikeJson(ct, body)) tabs.push('json');
    if (detectProtoMode(flow, 'req', ct, body)) tabs.push('proto');
    if (!opts.forceText && detectPreviewKind(ct, flow.path || flow.url || '', body, headers, flow.statusCode)) {
      tabs.push('preview');
    }
    if (opts.prefs.alwaysShowHex || hasReqBody) tabs.push('hex');
    tabs.push('raw');
    if (trailers && trailers.length > 0) tabs.push('trailers');
  } else {
    if (getHeaderValue(headers, 'set-cookie')) tabs.push('cookies');
    if (flow.isWebSocket || flow.isSSE || (flow.tcpChunkCount ?? 0) > 0 || flow.scheme === 'tcp') {
      tabs.push('stream');
    }
    tabs.push('body');
    if (looksLikeJson(ct, body)) tabs.push('json');
    if (!opts.forceText && detectPreviewKind(ct, flow.path || flow.url || '', body, headers, flow.statusCode)) {
      tabs.push('preview');
    }
    if (detectProtoMode(flow, 'resp', ct, body)) tabs.push('proto');
    if (opts.prefs.alwaysShowHex || (flow.respBodySize ?? 0) > 0 || body.length > 0) tabs.push('hex');
    tabs.push('raw');
    if (trailers && trailers.length > 0) tabs.push('trailers');
    if (flow.earlyHints && flow.earlyHints.length > 0) tabs.push('early-hints');
    tabs.push('timing');
    if (
      flow.error ||
      flow.tls?.handshakeError ||
      flow.tls?.certWarning ||
      (flow.notes && flow.notes.length > 0) ||
      (flow.scriptLogs && flow.scriptLogs.length > 0)
    ) {
      tabs.push('notices');
    }
    if (
      (flow.interceptors && flow.interceptors.length > 0) ||
      (flow.interceptorHits && flow.interceptorHits.length > 0) ||
      Boolean(flow.gatewayAction)
    ) {
      tabs.push('interceptor');
    }
  }

  return tabs.filter((id) => id === 'overview' || id === 'headers' || !hidden.has(id));
}
