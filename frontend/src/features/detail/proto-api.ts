// ============================================================
// Proto / gRPC Backend Client API (M1-Parity #21)
// Uses centralized lib/api/http.ts (never raw fetch).
// ============================================================
import { getJSON, postJSON } from '../../lib/api/http';

export interface ProtoDecodeRequest {
  message?: string;
  flowId?: string;
  side?: 'req' | 'resp';
  rawB64?: string;
  format?: 'raw' | 'grpc' | 'grpc-web' | 'grpc-web-text';
  wsSeq?: number;
}

export interface ProtoDecodeResponse {
  ok?: boolean;
  message?: string;
  json?: string;
  data?: unknown;
  error?: string;
  grpcStatus?: string;
  grpcMessage?: string;
}

export async function protoTree(): Promise<{
  messages?: string[];
  services?: unknown[];
  files?: unknown[];
}> {
  return getJSON('/api/proto/tree', { cache: 'no-store', timeoutMs: 10_000 });
}

export async function protoMatch(
  host: string,
  path: string,
): Promise<{ message?: string; reqMessage?: string; respMessage?: string; rule?: unknown }> {
  const qs = new URLSearchParams({ host, path });
  return getJSON(`/api/proto/match?${qs.toString()}`, { cache: 'no-store', timeoutMs: 8_000 });
}

export async function protoDecode(req: ProtoDecodeRequest): Promise<ProtoDecodeResponse> {
  return postJSON<ProtoDecodeResponse>('/api/proto/decode', req, { timeoutMs: 12_000 });
}

export async function protoEncode(req: {
  message: string;
  json: string;
  format?: 'raw' | 'grpc' | 'grpc-web' | 'grpc-web-text';
}): Promise<{ rawB64?: string; hex?: string; error?: string }> {
  return postJSON('/api/proto/encode', req, { timeoutMs: 12_000 });
}

export async function protoReflectionFetch(target: string, tls = true): Promise<unknown> {
  return postJSON('/api/proto/reflection/fetch', { target, tls }, { timeoutMs: 15_000 });
}

export async function protoConfigGet(): Promise<Record<string, unknown>> {
  return getJSON('/api/proto/config', { cache: 'no-store', timeoutMs: 8_000 });
}
