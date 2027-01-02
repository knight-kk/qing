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
  headerBadgeNames: [],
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
  const headers = side === 'req' ? flow.reqHeaders : flow.respHeaders;
  const trailers = side === 'req' ? flow.reqTrailers : flow.respTrailers;

  const tabs: SideTabId[] =
    side === 'req'
      ? ['overview', 'raw']
      : ['raw'];

  if (side === 'req') {
    if (parseQueryString(flow.url || flow.path || '').length > 0) tabs.push('query');
    tabs.push('headers');
    if (trailers && trailers.length > 0) tabs.push('trailers');
    tabs.push('body');
    if (getHeaderValue(headers, 'cookie')) tabs.push('cookies');
    if (
      flow.error ||
      flow.tls?.handshakeError ||
      flow.tls?.certWarning ||
      (flow.notes && flow.notes.length > 0)
    ) {
      tabs.push('notices');
    }
    if (
      (flow.interceptors && flow.interceptors.length > 0) ||
      (flow.interceptorHits && flow.interceptorHits.length > 0)
    ) {
      tabs.push('interceptor');
    }
  } else {
    if (flow.earlyHints && flow.earlyHints.length > 0) tabs.push('early-hints');
    tabs.push('headers');
    tabs.push('body');
    if (getHeaderValue(headers, 'set-cookie')) tabs.push('cookies');
    if (trailers && trailers.length > 0) tabs.push('trailers');
    if (flow.isWebSocket || flow.isSSE || (flow.tcpChunkCount ?? 0) > 0 || flow.scheme === 'tcp') {
      tabs.push('stream');
    }
    if (
      (flow.interceptors && flow.interceptors.length > 0) ||
      (flow.interceptorHits && flow.interceptorHits.length > 0) ||
      Boolean(flow.gatewayAction)
    ) {
      tabs.push('interceptor');
    }
    if (
      flow.error ||
      flow.tls?.handshakeError ||
      flow.tls?.certWarning ||
      (flow.notes && flow.notes.length > 0) ||
      (flow.scriptLogs && flow.scriptLogs.length > 0)
    ) {
      tabs.push('notices');
    }
  }

  return tabs.filter((id) => id === 'overview' || id === 'headers' || !hidden.has(id));
}

export type DetailSubViewId = 'json' | 'tree' | 'text' | 'hex' | 'preview' | 'proto' | 'form' | 'multipart';

export function getSubViewCategory(
  subViews: readonly DetailSubViewId[],
  previewKind: PreviewKind | null,
): string {
  if (subViews.includes('preview')) {
    if (previewKind === 'image' || previewKind === 'svg') return 'image';
    if (previewKind === 'download') return 'download';
    return 'preview';
  }
  if (subViews.includes('json')) return 'json';
  if (subViews.includes('proto')) return 'proto';
  if (subViews.includes('form')) return 'form';
  if (subViews.includes('multipart')) return 'multipart';
  return 'text';
}

export function getSubViewsForTab(
  flow: FlowDetail,
  side: 'req' | 'resp',
  primaryTab: SideTabId,
  opts: {
    reqContentType: string;
    respContentType: string;
    reqBodyText: string;
    respBodyText: string;
    prefs: DetailTabPrefs;
    forceText?: boolean;
  },
): DetailSubViewId[] {
  const hidden = new Set(opts.prefs.hiddenTabs);
  const ct = side === 'req' ? opts.reqContentType : opts.respContentType;
  const body = side === 'req' ? opts.reqBodyText : opts.respBodyText;
  const headers = side === 'req' ? flow.reqHeaders : flow.respHeaders;
  const mime = stripMime(ct || '');

  if (primaryTab === 'raw') {
    const out: DetailSubViewId[] = ['text'];
    if (opts.prefs.alwaysShowHex || body.length > 0 || !hidden.has('hex')) out.push('hex');
    return out;
  }

  if (primaryTab === 'body') {
    const out: DetailSubViewId[] = [];
    if (!opts.forceText && !hidden.has('preview') && detectPreviewKind(ct, flow.path || flow.url || '', body, headers, flow.statusCode)) {
      out.push('preview');
    }
    if (!hidden.has('json') && looksLikeJson(ct, body)) {
      out.push('json', 'tree');
    }
    if (!hidden.has('proto') && detectProtoMode(flow, side, ct, body)) {
      out.push('proto');
    }
    if (mime === 'application/x-www-form-urlencoded') {
      out.push('form');
    }
    if (mime === 'multipart/form-data' && extractMultipartBoundary(ct)) {
      out.push('multipart');
    }
    out.push('text');
    const size = side === 'req' ? (flow.reqBodySize ?? flow.reqSize ?? 0) : (flow.respBodySize ?? flow.respSize ?? 0);
    if (!hidden.has('hex') && (opts.prefs.alwaysShowHex || size > 0 || body.length > 0)) {
      out.push('hex');
    }
    return out;
  }

  return [];
}
