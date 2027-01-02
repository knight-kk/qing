// ============================================================
// Breakpoint HTTP API Client (Issue #9)
// All network calls go through frontend/src/lib/api/http.ts.
// ============================================================
import {
  ApiError,
  deleteJSON,
  getBlob,
  getJSON,
  getTextWithHeaders,
  postJSON,
  putJSON,
} from '../../lib/api/http';
import {
  normalizeBreakpointStore,
  type BpPart,
  type BreakpointAction,
  type BreakpointBodySide,
  type BreakpointItem,
  type BreakpointPendingResponse,
  type BreakpointStore,
} from './breakpoint-utils';

export interface UpsertBreakpointResponse {
  ok: boolean;
  status: string;
  item: BreakpointItem;
}

export interface ExtendBreakpointResponse {
  status: string;
  deadlineMs: number;
  capped: boolean;
}

export interface DraftSyncResponse {
  status: string;
  reason?: string;
}

export interface ReplaceBodyResponse {
  status: string;
  part: BpPart;
}

export function isBreakpointGoneError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409;
}

export async function loadBreakpoints(): Promise<BreakpointStore> {
  const data = await getJSON<Partial<BreakpointStore>>('/api/breakpoints');
  return normalizeBreakpointStore(data);
}

export async function saveBreakpoints(store: BreakpointStore): Promise<void> {
  await putJSON('/api/breakpoints', store);
}

export async function upsertBreakpoint(
  item: BreakpointItem,
  prevId?: string,
): Promise<UpsertBreakpointResponse> {
  return postJSON<UpsertBreakpointResponse>('/api/breakpoints/upsert', {
    item,
    prevId: prevId || '',
  });
}

export async function fetchPendingBreakpoints(): Promise<BreakpointPendingResponse> {
  const data = await getJSON<Partial<BreakpointPendingResponse>>('/api/breakpoints/pending');
  return {
    enabled: Boolean(data?.enabled),
    pending: Array.isArray(data?.pending) ? data.pending : [],
    resolutions: Array.isArray(data?.resolutions) ? data.resolutions : [],
  };
}

export async function extendPendingBreakpoint(id: string): Promise<ExtendBreakpointResponse> {
  return postJSON<ExtendBreakpointResponse>(
    `/api/breakpoints/extend?id=${encodeURIComponent(id)}`,
    {},
  );
}

export async function resolvePendingBreakpoint(
  id: string,
  action: BreakpointAction,
): Promise<void> {
  await postJSON(`/api/breakpoints/resolve?id=${encodeURIComponent(id)}`, action);
}

export async function syncPendingDraft(
  id: string,
  action: BreakpointAction,
): Promise<DraftSyncResponse> {
  return postJSON<DraftSyncResponse>(`/api/breakpoints/draft-sync?id=${encodeURIComponent(id)}`, {
    ...action,
    draftOnly: true,
  });
}

export function breakpointBodyPath(
  id: string,
  side: BreakpointBodySide,
  part: number,
  asText = false,
): string {
  const qs = `id=${encodeURIComponent(id)}&side=${encodeURIComponent(side)}&part=${part}`;
  return asText ? `/api/breakpoints/body?${qs}&as=text` : `/api/breakpoints/body?${qs}`;
}

export async function fetchPendingBodyText(
  id: string,
  side: BreakpointBodySide,
  part: number,
  asText = false,
): Promise<string> {
  const res = await getTextWithHeaders(breakpointBodyPath(id, side, part, asText));
  return res.text;
}

export async function fetchPendingBodyBlob(
  id: string,
  side: BreakpointBodySide,
  part: number,
): Promise<Blob> {
  return getBlob(breakpointBodyPath(id, side, part, false));
}

export async function replacePendingBody(
  id: string,
  side: BreakpointBodySide,
  part: number,
  payload: { data: string; filename: string; contentType: string },
): Promise<ReplaceBodyResponse> {
  return postJSON<ReplaceBodyResponse>(breakpointBodyPath(id, side, part, false), payload);
}

export async function clearPendingBody(
  id: string,
  side: BreakpointBodySide,
  part: number,
): Promise<void> {
  await deleteJSON(breakpointBodyPath(id, side, part, false));
}
