// Formatting & semantic color helpers for high-density flow rows.
import { classifyProtocol, type FlowSummary, type ProtocolFilter } from '../../lib/flow-filter';

export function formatBytes(bytes: number | undefined): string {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(ms: number | undefined, pending?: boolean): string {
  if (pending) return '…';
  const n = Number(ms) || 0;
  if (n <= 0) return '0 ms';
  if (n < 1000) return `${Math.round(n)} ms`;
  return `${(n / 1000).toFixed(2)} s`;
}

export function formatTimeShort(raw: string | undefined, startMs?: number): string {
  const d = startMs && startMs > 0 ? new Date(startMs) : raw ? new Date(raw) : null;
  if (!d || Number.isNaN(d.getTime())) return '--:--:--';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export type StatusTone = 'ok' | 'redirect' | 'warn' | 'error' | 'pending' | 'neutral';

export function statusTone(code: number, pending?: boolean): StatusTone {
  if (pending || code === 0) return 'pending';
  if (code === 429) return 'warn';
  if (code >= 500) return 'error';
  if (code >= 400) return 'warn';
  if (code >= 300) return 'redirect';
  if (code >= 200) return 'ok';
  return 'neutral';
}

export function methodTone(method: string | undefined): string {
  const m = (method || 'GET').toUpperCase();
  if (m === 'POST') return 'post';
  if (m === 'PUT') return 'put';
  if (m === 'PATCH') return 'patch';
  if (m === 'DELETE') return 'delete';
  if (m === 'HEAD') return 'head';
  if (m === 'OPTIONS') return 'options';
  return 'get';
}

export function protocolTone(proto: ProtocolFilter): string {
  switch (proto) {
    case 'HTTP/2':
      return 'h2';
    case 'WS':
      return 'ws';
    case 'SSE':
      return 'sse';
    case 'gRPC':
      return 'grpc';
    case 'Protobuf':
      return 'pb';
    default:
      return 'h1';
  }
}

export function displayFlowPath(flow: FlowSummary): string {
  if (flow.path && flow.path.trim()) return flow.path;
  if (flow.url) {
    try {
      const u = new URL(flow.url);
      return `${u.pathname}${u.search}` || '/';
    } catch {
      return flow.url;
    }
  }
  return '/';
}

export function flowProtocolLabel(flow: FlowSummary): ProtocolFilter {
  return classifyProtocol(flow);
}
