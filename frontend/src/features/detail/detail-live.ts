// ============================================================
// Live Streaming Client for WS / SSE / TCP (M1-Parity #21)
//
// Connects to `/api/flow/{id}/live?kind=ws|sse|tcp&after=N` over WebSocket
// for sub-40ms coalesced pushes, and seamlessly falls back to HTTP GET polling
// (`/api/flow/{id}/ws|sse|tcp?after=N`) when WebSocket fails or closes early.
// Also exposes WS active send, hold intercept rules, and hold release/modify/drop APIs.
// ============================================================
import { baseOrigin, getJSON, getTextWithHeaders, postJSON } from '../../lib/api/http';

export type LiveStreamKind = 'ws' | 'sse' | 'tcp';

export interface WsMessage {
  seq: number;
  dir: 'send' | 'recv' | 'up' | 'down' | string;
  opcode?: number;
  type?: string;
  text?: string;
  rawB64?: string;
  size?: number;
  time?: string;
  ts?: number;
  truncated?: boolean;
  fileLen?: number;
  closeCode?: number;
  closeReason?: string;
}

export interface WsHoldView {
  id: string;
  dir?: string;
  type?: string;
  text?: string;
  rawB64?: string;
  size?: number;
  time?: string;
  rule?: string;
}

export interface WsState {
  canSend?: boolean;
  holdEnabled?: boolean;
  holdRule?: string;
  holdDir?: string;
  closeCode?: number;
  closeReason?: string;
  closedBy?: string;
}

export interface WsSnapshot {
  kind: 'ws';
  messages: WsMessage[];
  open: boolean;
  total: number;
  dropped: number;
  holds: WsHoldView[];
  state?: WsState;
}

export interface SseEvent {
  seq: number;
  id?: string;
  event?: string;
  data?: string;
  retry?: number;
  raw?: string;
  time?: string;
  ts?: number;
  size?: number;
}

export interface SseSnapshot {
  kind: 'sse';
  events: SseEvent[];
  open: boolean;
  total: number;
  dropped: number;
}

export interface TcpChunk {
  seq: number;
  dir: 'send' | 'recv' | 'up' | 'down' | string;
  text?: string;
  rawB64?: string;
  hex?: string;
  size?: number;
  time?: string;
  ts?: number;
}

export interface TcpSnapshot {
  kind: 'tcp';
  chunks: TcpChunk[];
  open: boolean;
  total: number;
  dropped: number;
  appProto?: string;
  appSummary?: string;
}

export type LiveSnapshot = WsSnapshot | SseSnapshot | TcpSnapshot;

export const WS_CLOSE_CODES: Record<number, string> = {
  1000: 'Normal Closure',
  1001: 'Going Away',
  1002: 'Protocol Error',
  1003: 'Unsupported Data',
  1005: 'No Status Rcvd',
  1006: 'Abnormal Closure',
  1007: 'Invalid Payload',
  1008: 'Policy Violation',
  1009: 'Message Too Big',
  1010: 'Mandatory Extension',
  1011: 'Internal Error',
  1012: 'Service Restart',
  1013: 'Try Again Later',
  1014: 'Bad Gateway',
  1015: 'TLS Handshake',
};

export function describeWsCloseCode(code?: number): string {
  if (!code) return '';
  return WS_CLOSE_CODES[code] || `Code ${code}`;
}

export function isHeartbeatMessage(msg: WsMessage): boolean {
  if (msg.opcode === 9 || msg.opcode === 10) return true;
  const typ = (msg.type || '').toLowerCase();
  if (typ === 'ping' || typ === 'pong') return true;
  const txt = (msg.text || '').trim().toLowerCase();
  if (txt === 'ping' || txt === 'pong' || txt === '{"type":"ping"}' || txt === '{"type":"pong"}') {
    return true;
  }
  return false;
}

export interface LiveSubscription {
  close(): void;
}

export function subscribeFlowLive(
  flowId: string,
  kind: LiveStreamKind,
  opts: {
    after?: number;
    pollIntervalMs?: number;
    onData: (snap: LiveSnapshot) => void;
    onTransport?: (mode: 'ws' | 'poll') => void;
    onError?: (err: unknown) => void;
  },
): LiveSubscription {
  let closed = false;
  let after = Math.max(0, opts.after ?? 0);
  let ws: WebSocket | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let openedOnce = false;
  let fallbackStarted = false;
  const pollInterval = opts.pollIntervalMs ?? 900;

  const advanceAfter = (snap: LiveSnapshot): void => {
    if (snap.kind === 'ws' && snap.messages?.length) {
      const last = snap.messages[snap.messages.length - 1].seq;
      if (last + 1 > after) after = last + 1;
    } else if (snap.kind === 'sse' && snap.events?.length) {
      const last = snap.events[snap.events.length - 1].seq;
      if (last + 1 > after) after = last + 1;
    } else if (snap.kind === 'tcp' && snap.chunks?.length) {
      const last = snap.chunks[snap.chunks.length - 1].seq;
      if (last + 1 > after) after = last + 1;
    }
  };

  const stopPoll = (): void => {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const runPoll = async (): Promise<void> => {
    if (closed) return;
    try {
      const url = `/api/flow/${encodeURIComponent(flowId)}/${kind}?after=${after}`;
      const raw = await getJSON<Record<string, unknown>>(url, { cache: 'no-store', timeoutMs: 8_000 });
      if (closed) return;
      const snap = { ...raw, kind } as LiveSnapshot;
      advanceAfter(snap);
      opts.onData(snap);
      const stillOpen = Boolean(raw.open) || (kind === 'ws' && Array.isArray(raw.holds) && raw.holds.length > 0);
      if (!stillOpen) return;
    } catch (err) {
      if (closed) return;
      opts.onError?.(err);
    }
    if (!closed) {
      pollTimer = setTimeout(() => void runPoll(), pollInterval);
    }
  };

  const startFallbackPoll = (): void => {
    if (closed || fallbackStarted) return;
    fallbackStarted = true;
    opts.onTransport?.('poll');
    void runPoll();
  };

  // Prefer WebSocket push channel `/api/flow/{id}/live`
  try {
    const origin = baseOrigin();
    const wsProto = origin.startsWith('https://') ? 'wss://' : 'ws://';
    const wsHost = origin.replace(/^https?:\/\//i, '');
    const wsUrl = `${wsProto}${wsHost}/api/flow/${encodeURIComponent(flowId)}/live?kind=${kind}&after=${after}`;
    ws = new WebSocket(wsUrl);
    ws.onopen = () => {
      if (closed) {
        ws?.close();
        return;
      }
      openedOnce = true;
      opts.onTransport?.('ws');
    };
    ws.onmessage = (ev) => {
      if (closed || typeof ev.data !== 'string') return;
      try {
        const parsed = JSON.parse(ev.data) as Record<string, unknown>;
        const snap = { ...parsed, kind: (parsed.kind as LiveStreamKind) || kind } as LiveSnapshot;
        advanceAfter(snap);
        opts.onData(snap);
      } catch (err) {
        opts.onError?.(err);
      }
    };
    ws.onerror = () => {
      if (!openedOnce) startFallbackPoll();
    };
    ws.onclose = () => {
      if (!closed && !openedOnce) startFallbackPoll();
    };
  } catch {
    startFallbackPoll();
  }

  return {
    close() {
      closed = true;
      stopPoll();
      if (ws) {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        ws = null;
      }
    },
  };
}

export async function fetchWsMessageFull(flowId: string, seq: number): Promise<string> {
  const res = await getTextWithHeaders(
    `/api/flow/${encodeURIComponent(flowId)}/wsmsg?seq=${encodeURIComponent(String(seq))}`,
    { cache: 'no-store', timeoutMs: 12_000 },
  );
  return res.text;
}

export async function sendWsFrame(
  flowId: string,
  payload: { dir?: 'send' | 'recv' | 'up' | 'down'; type: 'text' | 'binary'; text?: string; rawB64?: string },
): Promise<unknown> {
  return postJSON(`/api/flow/${encodeURIComponent(flowId)}/ws/send`, payload, { timeoutMs: 10_000 });
}

export async function updateWsHoldRule(
  flowId: string,
  rule: { enabled: boolean; dir?: string; pattern?: string },
): Promise<unknown> {
  return postJSON(`/api/flow/${encodeURIComponent(flowId)}/ws/hold`, rule, { timeoutMs: 10_000 });
}

export async function actWsHold(
  flowId: string,
  payload: { id: string; action: 'release' | 'drop' | 'modify'; text?: string; rawB64?: string },
): Promise<unknown> {
  return postJSON(`/api/flow/${encodeURIComponent(flowId)}/ws/act`, payload, { timeoutMs: 10_000 });
}
