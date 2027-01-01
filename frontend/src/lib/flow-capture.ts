// ============================================================
// Browser SSE live capture controller (Spec #1 / Ticket #4).
// Connects to `GET /api/flows/stream?batch=1` via EventSource and syncs
// backlog/pause/clear via `lib/api/http.ts`.
// ============================================================
import { deleteJSON, getJSON, postJSON } from './api/http';
import type { FlowSummary } from './flow-filter';
import {
  applyClear,
  createBatchFlushQueue,
  createFlowBatchState,
  upsertFlowBatch,
} from './flow-store';

export interface FlowCaptureSnapshot {
  flows: FlowSummary[];
  version: number;
  capturing: boolean;
  connected: boolean;
  clearedSeq: number;
  error: string;
}

export interface FlowCaptureController {
  start(): void;
  stop(): void;
  reload(): Promise<void>;
  setCapturing(enable: boolean): Promise<boolean>;
  clearFlows(): Promise<number>;
  getSnapshot(): FlowCaptureSnapshot;
  subscribe(listener: (snap: FlowCaptureSnapshot) => void): () => void;
}

interface ProxyCapturingResponse {
  ok?: boolean;
  enable?: boolean;
}

interface ClearFlowsResponse {
  status?: string;
  clearedSeq?: number;
}

interface ProxyConfigStatus {
  capturing?: boolean;
  liveRunning?: boolean;
}

function streamUrl(): string {
  const proto = location.protocol;
  const origin = proto === 'http:' || proto === 'https:' ? location.origin : 'http://127.0.0.1:9001';
  return `${origin}/api/flows/stream?batch=1`;
}

export function createFlowCaptureController(backlogLimit = 2000): FlowCaptureController {
  let batchState = createFlowBatchState();
  let capturing = false;
  let connected = false;
  let error = '';
  let clearEpoch = 0;
  let es: EventSource | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<(snap: FlowCaptureSnapshot) => void>();

  function emit(): void {
    const snap = getSnapshot();
    listeners.forEach((cb) => cb(snap));
  }

  function getSnapshot(): FlowCaptureSnapshot {
    return {
      flows: batchState.flows,
      version: batchState.version,
      capturing,
      connected,
      clearedSeq: batchState.clearedSeq,
      error,
    };
  }

  const queue = createBatchFlushQueue((batch) => {
    batchState = upsertFlowBatch(batchState, batch);
    emit();
  });

  function scheduleFlush(): void {
    if (flushTimer !== null) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      queue.flush();
    }, 16);
  }

  function cancelFlush(): void {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  }

  function handleFlowPayload(raw: string): void {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        queue.enqueueMany(parsed as FlowSummary[]);
        scheduleFlush();
      } else if (parsed && typeof parsed === 'object' && 'id' in parsed) {
        queue.enqueue(parsed as FlowSummary);
        scheduleFlush();
      }
    } catch {
      /* ignore malformed SSE frames */
    }
  }

  function connectStream(): void {
    if (es) return;
    if (typeof EventSource === 'undefined') return;
    const source = new EventSource(streamUrl());
    es = source;

    source.onopen = () => {
      connected = true;
      error = '';
      emit();
    };

    source.onmessage = (ev: MessageEvent<string>) => {
      handleFlowPayload(ev.data);
    };

    source.addEventListener('batch', (ev: Event) => {
      const msg = ev as MessageEvent<string>;
      handleFlowPayload(msg.data);
    });

    source.onerror = () => {
      connected = false;
      emit();
    };
  }

  function disconnectStream(): void {
    if (es) {
      es.close();
      es = null;
    }
    connected = false;
  }

  async function reload(): Promise<void> {
    const epochAtStart = clearEpoch;
    try {
      const [flowsRes, cfgRes] = await Promise.allSettled([
        getJSON<FlowSummary[]>(`/api/flows?limit=${backlogLimit}`, { cache: 'no-store' }),
        getJSON<ProxyConfigStatus>('/api/proxy/config', { cache: 'no-store' }),
      ]);
      if (epochAtStart !== clearEpoch) return;
      if (cfgRes.status === 'fulfilled' && cfgRes.value) {
        const cfg = cfgRes.value;
        capturing = Boolean(cfg.liveRunning ?? cfg.capturing);
      }
      if (flowsRes.status === 'fulfilled' && Array.isArray(flowsRes.value)) {
        batchState = upsertFlowBatch(batchState, flowsRes.value);
        error = '';
      }
      emit();
    } catch (err) {
      if (epochAtStart !== clearEpoch) return;
      error = err instanceof Error ? err.message : String(err);
      emit();
    }
  }

  async function setCapturing(enable: boolean): Promise<boolean> {
    try {
      const res = await postJSON<ProxyCapturingResponse>('/api/capturing', { enable });
      capturing = typeof res?.enable === 'boolean' ? res.enable : enable;
      if (res?.ok === false) {
        error = 'capture_toggle_failed';
      } else {
        error = '';
      }
      emit();
      return Boolean(res?.ok ?? true);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      emit();
      return false;
    }
  }

  async function clearFlows(): Promise<number> {
    clearEpoch += 1;
    cancelFlush();
    queue.clear();
    batchState = applyClear(batchState);
    emit();
    try {
      const res = await deleteJSON<ClearFlowsResponse>('/api/flows');
      const seq = typeof res?.clearedSeq === 'number' ? res.clearedSeq : batchState.clearedSeq;
      if (seq > batchState.clearedSeq) {
        batchState = applyClear(batchState, seq);
      }
      error = '';
      emit();
      return seq;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      emit();
      return batchState.clearedSeq;
    }
  }

  return {
    start() {
      void reload();
      connectStream();
    },
    stop() {
      cancelFlush();
      queue.clear();
      disconnectStream();
    },
    reload,
    setCapturing,
    clearFlows,
    getSnapshot,
    subscribe(listener) {
      listeners.add(listener);
      listener(getSnapshot());
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
