// ============================================================
// Flow detail & decoded body preview API (Spec #1 / Ticket #5).
// Uses centralized lib/api/http.ts (never raw fetch).
// ============================================================
import { getJSON, getTextWithHeaders } from '../../lib/api/http';
import {
  parseBodyPreviewHeaders,
  type BodyPreviewMeta,
  type FlowDetail,
} from '../../lib/flow-detail';

export const DEFAULT_BODY_PREVIEW_BYTES = 256 * 1024;

export interface DecodedBodyResult extends BodyPreviewMeta {
  text: string;
}

export async function fetchFlowDetail(id: string, signal?: AbortSignal): Promise<FlowDetail> {
  return getJSON<FlowDetail>(`/api/flow/${encodeURIComponent(id)}?lite=1`, {
    cache: 'no-store',
    signal,
    timeoutMs: 12_000,
  });
}

export async function fetchDecodedBody(
  id: string,
  side: 'req' | 'resp',
  maxBytes: number = DEFAULT_BODY_PREVIEW_BYTES,
  signal?: AbortSignal,
): Promise<DecodedBodyResult> {
  const qs = new URLSearchParams();
  if (side === 'req') qs.set('side', 'req');
  if (maxBytes > 0) qs.set('maxBytes', String(maxBytes));
  const query = qs.toString();
  const path = `/api/flow/${encodeURIComponent(id)}/body/decoded${query ? `?${query}` : ''}`;
  const res = await getTextWithHeaders(path, {
    cache: 'no-store',
    signal,
    timeoutMs: 15_000,
  });
  const meta = parseBodyPreviewHeaders(res.headers);
  return {
    text: res.text,
    ...meta,
  };
}
