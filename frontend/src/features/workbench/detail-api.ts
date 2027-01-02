// ============================================================
// Flow detail, decoded body, Range bytes, IP query, DNS/CBOR, and
// native streaming binary save API.
// Uses centralized lib/api/http.ts (never raw fetch).
// ============================================================
import {
  getBlob,
  getBytesWithHeaders,
  getJSON,
  getRawResponse,
  getTextWithHeaders,
  postJSON,
} from '../../lib/api/http';
import {
  parseBodyPreviewHeaders,
  type BodyPreviewMeta,
  type FlowDetail,
} from '../../lib/flow-detail';
import { downloadFile, type QSaveStatus } from '../../lib/save';

export const DEFAULT_BODY_PREVIEW_BYTES = 256 * 1024;
export const HEX_RANGE_BYTES = 256 * 1024;

export interface DecodedBodyResult extends BodyPreviewMeta {
  text: string;
}

export interface RangeBytesResult {
  bytes: Uint8Array;
  totalBytes: number;
  status: number;
  contentType: string;
  contentRange: string;
  isPartial: boolean;
}

export interface IpQueryResult {
  ip?: string;
  query?: string;
  country?: string;
  region?: string;
  province?: string;
  city?: string;
  isp?: string;
  org?: string;
  asn?: string;
  ptr?: string[];
  location?: string;
  error?: string;
  [key: string]: unknown;
}

export async function fetchFlowDetail(id: string, signal?: AbortSignal): Promise<FlowDetail> {
  return getJSON<FlowDetail>(`/api/flow/${encodeURIComponent(id)}?lite=1`, {
    cache: 'no-store',
    signal,
    timeoutMs: 12_000,
  });
}

export async function fetchFullFlowDetail(id: string, signal?: AbortSignal): Promise<FlowDetail> {
  return getJSON<FlowDetail>(`/api/flow/${encodeURIComponent(id)}`, {
    cache: 'no-store',
    signal,
    timeoutMs: 25_000,
  });
}

export async function fetchDecodedBody(
  id: string,
  side: 'req' | 'resp' | 'orig' | 'draft',
  maxBytes: number = DEFAULT_BODY_PREVIEW_BYTES,
  signal?: AbortSignal,
): Promise<DecodedBodyResult> {
  const qs = new URLSearchParams();
  if (side !== 'resp') qs.set('side', side);
  if (maxBytes > 0) qs.set('maxBytes', String(maxBytes));
  const query = qs.toString();
  const path = `/api/flow/${encodeURIComponent(id)}/body/decoded${query ? `?${query}` : ''}`;
  const res = await getTextWithHeaders(path, {
    cache: 'no-store',
    signal,
    timeoutMs: 20_000,
  });
  const meta = parseBodyPreviewHeaders(res.headers);
  return {
    text: res.text,
    ...meta,
  };
}

export async function fetchDecodedBodyFull(
  id: string,
  side: 'req' | 'resp' | 'orig' | 'draft',
  signal?: AbortSignal,
): Promise<DecodedBodyResult> {
  // maxBytes=0 requests full decoded payload from the backend.
  return fetchDecodedBody(id, side, 0, signal);
}

export function parseContentRangeTotal(contentRange: string): number {
  const m = /\/(\d+)\s*$/.exec(contentRange || '');
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export async function fetchBodyBytes(
  id: string,
  side: 'req' | 'resp' | 'orig' | 'draft',
  opts?: { start?: number; end?: number; decoded?: boolean; signal?: AbortSignal },
): Promise<RangeBytesResult> {
  const qs = new URLSearchParams();
  if (side !== 'resp') qs.set('side', side);
  const basePath = opts?.decoded
    ? `/api/flow/${encodeURIComponent(id)}/body/decoded`
    : `/api/flow/${encodeURIComponent(id)}/body`;
  const path = `${basePath}${qs.toString() ? `?${qs.toString()}` : ''}`;
  const headers: Record<string, string> = {};
  if (opts?.start !== undefined && opts?.end !== undefined && opts.end >= opts.start) {
    headers.Range = `bytes=${Math.max(0, Math.floor(opts.start))}-${Math.floor(opts.end)}`;
  }
  const res = await getBytesWithHeaders(path, {
    cache: 'no-store',
    headers,
    signal: opts?.signal,
    timeoutMs: 25_000,
  });
  const contentRange = res.headers.get('Content-Range') || '';
  const totalFromRange = parseContentRangeTotal(contentRange);
  const totalFromQing = Number(res.headers.get('X-Qing-Body-Total') || '0');
  const totalFromLen = Number(res.headers.get('Content-Length') || '0');
  const totalBytes = totalFromRange || totalFromQing || totalFromLen || res.bytes.byteLength;
  const contentType =
    res.headers.get('X-Qing-Body-Type') || res.headers.get('Content-Type') || 'application/octet-stream';
  return {
    bytes: res.bytes,
    totalBytes,
    status: res.status,
    contentType,
    contentRange,
    isPartial: res.status === 206 || Boolean(contentRange),
  };
}

export async function fetchBodyBlob(
  id: string,
  side: 'req' | 'resp' | 'orig' | 'draft',
  opts?: { decoded?: boolean; signal?: AbortSignal },
): Promise<Blob> {
  const qs = new URLSearchParams();
  if (side !== 'resp') qs.set('side', side);
  const basePath = opts?.decoded
    ? `/api/flow/${encodeURIComponent(id)}/body/decoded`
    : `/api/flow/${encodeURIComponent(id)}/body`;
  return getBlob(`${basePath}${qs.toString() ? `?${qs.toString()}` : ''}`, {
    cache: 'no-store',
    signal: opts?.signal,
    timeoutMs: 30_000,
  });
}

/**
 * Stream raw or decoded body from `/api/flow/{id}/body` (or `/body/decoded`)
 * into a Blob using `ReadableStream` when available, then persist via `downloadFile`.
 */
export async function streamSaveBody(
  id: string,
  side: 'req' | 'resp' | 'orig' | 'draft',
  filename: string,
  opts?: {
    decoded?: boolean;
    onProgress?: (loadedBytes: number, totalBytes: number) => void;
    signal?: AbortSignal;
  },
): Promise<QSaveStatus> {
  const qs = new URLSearchParams();
  if (side !== 'resp') qs.set('side', side);
  const basePath = opts?.decoded
    ? `/api/flow/${encodeURIComponent(id)}/body/decoded`
    : `/api/flow/${encodeURIComponent(id)}/body`;
  const path = `${basePath}${qs.toString() ? `?${qs.toString()}` : ''}`;

  const res = await getRawResponse(path, {
    cache: 'no-store',
    signal: opts?.signal,
    timeoutMs: 120_000,
  });
  const totalBytes = Number(res.headers.get('Content-Length') || res.headers.get('X-Qing-Body-Total') || '0');
  const contentType = res.headers.get('X-Qing-Body-Type') || res.headers.get('Content-Type') || 'application/octet-stream';

  let blob: Blob;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: BlobPart[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        opts?.onProgress?.(loaded, totalBytes);
      }
    }
    blob = new Blob(chunks, { type: contentType });
  } else {
    blob = await res.blob();
    opts?.onProgress?.(blob.size, totalBytes || blob.size);
  }
  return downloadFile(filename, blob);
}

export async function fetchIpQuery(ipOrHost: string, signal?: AbortSignal): Promise<IpQueryResult> {
  const qs = ipOrHost ? `?q=${encodeURIComponent(ipOrHost)}` : '';
  return getJSON<IpQueryResult>(`/api/ipquery${qs}`, {
    cache: 'no-store',
    signal,
    timeoutMs: 10_000,
  });
}

export async function fetchFlowDNS(id: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  return getJSON<Record<string, unknown>>(`/api/flow/${encodeURIComponent(id)}/dns`, {
    cache: 'no-store',
    signal,
    timeoutMs: 10_000,
  });
}

export async function fetchFlowCBOR(
  id: string,
  side: 'req' | 'resp',
  signal?: AbortSignal,
): Promise<{ ok: boolean; value?: unknown; error?: string }> {
  const qs = side === 'req' ? '?side=req' : '?side=resp';
  return getJSON<{ ok: boolean; value?: unknown; error?: string }>(
    `/api/flow/${encodeURIComponent(id)}/cbor${qs}`,
    {
      cache: 'no-store',
      signal,
      timeoutMs: 10_000,
    },
  );
}

export async function openExternalUrl(url: string): Promise<void> {
  await postJSON('/api/open-url', { url }, { timeoutMs: 8_000 });
}

export async function promoteSslAutoBypass(host: string): Promise<unknown> {
  return postJSON('/api/sslproxying/autobypass', { action: 'promote', host }, { timeoutMs: 10_000 });
}

export async function removeSslAutoBypass(host: string): Promise<unknown> {
  return postJSON('/api/sslproxying/autobypass', { action: 'remove', host }, { timeoutMs: 10_000 });
}

export function bodyDownloadUrl(id: string, side: 'req' | 'resp' | 'orig' | 'draft', decoded = false): string {
  const qs = side !== 'resp' ? `?side=${encodeURIComponent(side)}` : '';
  return decoded
    ? `/api/flow/${encodeURIComponent(id)}/body/decoded${qs}`
    : `/api/flow/${encodeURIComponent(id)}/body${qs}`;
}
