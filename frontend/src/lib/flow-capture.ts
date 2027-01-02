// ============================================================
// Browser SSE live capture controller (Spec #1 / Ticket #4 + M1-Parity #20).
// Connects to `GET /api/flows/stream?batch=1` via EventSource and syncs
// backlog/pause/clear/older/maxFlows/perf-throttle via `lib/api/http.ts`.
// ============================================================
import { ApiError, apiUrl, deleteJSON, getJSON, postJSON } from './api/http';
import type { FlowSummary } from './flow-filter';
import {
  applyClear,
  createBatchFlushQueue,
  createFlowBatchState,
  isFlowAfterClear,
  parseFlowNumId,
  prependFlowBatch,
  replaceFlowBatch,
  trimFlowBatch,
  upsertFlowBatch,
} from './flow-store';

export const CAPTURE_PERF_STORAGE_KEY = 'qing.capture.perf';
export const DEFAULT_MAX_FLOWS_FALLBACK = 3000;
export const OLDER_PAGE_SIZE = 800;

export const PERF_DEGRADE_ENTER_PER_SEC = 500;
export const PERF_DEGRADE_EXIT_PER_SEC = 250;
export const PERF_DEGRADE_PER_FRAME = 40;
export const FLUSH_PER_FRAME_MAX = 200;

export type CapturePerfId = 'high' | 'mid' | 'low';

export interface CapturePerfLevel {
  id: CapturePerfId;
  intervalMs: number;
  maxPending: number;
}

export const CAPTURE_PERF_LEVELS: readonly CapturePerfLevel[] = [
  { id: 'high', intervalMs: 0, maxPending: 8 },
  { id: 'mid', intervalMs: 100, maxPending: 40 },
  { id: 'low', intervalMs: 500, maxPending: 200 },
] as const;

export function getCapturePerfLevel(id: CapturePerfId): CapturePerfLevel {
  return CAPTURE_PERF_LEVELS.find((l) => l.id === id) ?? CAPTURE_PERF_LEVELS[0];
}

export function loadCapturePerf(): CapturePerfId {
  try {
    const raw = localStorage.getItem(CAPTURE_PERF_STORAGE_KEY);
    if (raw === 'high' || raw === 'mid' || raw === 'low') return raw;
  } catch {
    /* ignore */
  }
  return 'high';
}

export function saveCapturePerf(id: CapturePerfId): void {
  try {
    localStorage.setItem(CAPTURE_PERF_STORAGE_KEY, id);
  } catch {
    /* ignore */
  }
}

export interface CapturePortConflict {
  conflictPort?: number;
  suggestedPort?: number;
  error?: string;
}

export interface FlowCaptureSnapshot {
  flows: FlowSummary[];
  version: number;
  capturing: boolean;
  connected: boolean;
  clearedSeq: number;
  error: string;
  maxFlows: number;
  perfLevel: CapturePerfId;
  perfDegraded: boolean;
  olderLoaded: number;
  olderDone: boolean;
  olderBusy: boolean;
  portConflict: CapturePortConflict | null;
}

export interface FlowCaptureOptions {
  /** Initial backlog limit for `GET /api/flows?limit=...` (0 = full server buffer). */
  backlogLimit?: number;
  /** Optional set of locally read flow IDs preserved across SSE completion updates. */
  readSeen?: Set<string>;
  /** Fired on SSE `event: appmeta` (new mobile app icon/label pushed). */
  onAppMeta?: () => void;
  /** Fired on SSE `event: open-file` (OS double-click / open-with file paths). */
  onOpenFile?: (paths: string[]) => void;
  /** Fired on SSE `event: config_changed` (proxy/rule/theme change from another client). */
  onConfigChanged?: (payload: unknown) => void;
  /** Fired on newly arrived/updated flow IDs after flush (for incremental server search rescan). */
  onFlowsDelta?: (changed: Array<{ id: string; completed: boolean }>) => void;
}

export interface FlowCaptureController {
  start(): void;
  stop(): void;
  reload(): Promise<void>;
  loadOlderFlows(): Promise<number>;
  setCapturing(enable: boolean): Promise<boolean>;
  clearFlows(): Promise<number>;
  setPerfLevel(id: CapturePerfId): void;
  setMaxFlows(maxFlows: number): void;
  markLocalRead(ids: readonly string[], read: boolean): void;
  applyLocalMetaPatch(ids: readonly string[], patch: Partial<Pick<FlowSummary, 'highlight' | 'remark' | 'read'>>): void;
  removeFlowsLocal(ids: readonly string[]): void;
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
  maxFlows?: number;
}

function streamUrl(): string {
  return apiUrl('/api/flows/stream?batch=1');
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function postPerfLog(msg: string, kv: Record<string, unknown>): void {
  void postJSON('/api/perf-log', {
    tag: 'perf',
    kv: { msg, ...kv },
  }).catch(() => {
    /* silent diagnostic log */
  });
}

function resolveMaxFlowsCap(rawMaxFlows: number | undefined, current: number): number {
  if (rawMaxFlows === 0) return 0; // 0 = unlimited
  if (typeof rawMaxFlows === 'number' && Number.isFinite(rawMaxFlows) && rawMaxFlows > 0) {
    return Math.floor(rawMaxFlows);
  }
  return current;
}

export function createFlowCaptureController(
  backlogLimitOrOptions: number | FlowCaptureOptions = 2000,
): FlowCaptureController {
  const opts: FlowCaptureOptions =
    typeof backlogLimitOrOptions === 'number'
      ? { backlogLimit: backlogLimitOrOptions }
      : backlogLimitOrOptions;
  const backlogLimit = opts.backlogLimit ?? 2000;
  const readSeen = opts.readSeen ?? new Set<string>();

  let batchState = createFlowBatchState();
  let capturing = false;
  let connected = false;
  let error = '';
  let maxFlows = DEFAULT_MAX_FLOWS_FALLBACK;
  let perfLevel: CapturePerfId = loadCapturePerf();
  let perfDegraded = false;
  let olderLoaded = 0;
  let olderDone = false;
  let olderBusy = false;
  let portConflict: CapturePortConflict | null = null;

  let clearEpoch = 0;
  let clearInFlight = false;
  let framesDuringClear = false;
  let hadStreamError = false;
  let reloadArrivals: FlowSummary[] | null = null;
  let es: EventSource | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let flushRaf: number | null = null;
  let lastFlushAt = 0;
  let bgDirty = false;
  let visBound = false;

  // Flood throttle accounting (1s window with hysteresis)
  let perfWinStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let perfWinCount = 0;
  let perfLowSecs = 0;
  let perfDeferred = 0;

  const listeners = new Set<(snap: FlowCaptureSnapshot) => void>();

  function nowMs(): number {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  function effectiveCap(): number {
    if (maxFlows === 0) return 0; // unlimited
    return maxFlows + olderLoaded;
  }

  function isWindowHidden(): boolean {
    if (typeof document === 'undefined') return false;
    const winHidden =
      typeof window !== 'undefined' &&
      Boolean((window as unknown as { __qingWinHidden?: boolean }).__qingWinHidden);
    return Boolean(document.hidden || winHidden);
  }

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
      maxFlows,
      perfLevel,
      perfDegraded,
      olderLoaded,
      olderDone,
      olderBusy,
      portConflict,
    };
  }

  function perfTick(): void {
    const now = nowMs();
    const span = now - perfWinStart;
    if (span < 1000) return;
    const rate = Math.round((perfWinCount * 1000) / span);
    perfWinStart = now;
    perfWinCount = 0;
    if (!perfDegraded) {
      if (rate > PERF_DEGRADE_ENTER_PER_SEC) {
        perfDegraded = true;
        perfLowSecs = 0;
        postPerfLog('degrade-on', { rate, pending: queue.pendingCount() });
      }
      return;
    }
    if (rate < PERF_DEGRADE_EXIT_PER_SEC) {
      perfLowSecs += 1;
      if (perfLowSecs >= 2) {
        perfDegraded = false;
        perfLowSecs = 0;
        postPerfLog('degrade-off', { rate, deferredTotal: perfDeferred });
        perfDeferred = 0;
      }
    } else if (perfLowSecs > 0) {
      perfLowSecs = 0;
    }
  }

  const queue = createBatchFlushQueue((batch) => {
    if (clearInFlight) {
      framesDuringClear = true;
      return;
    }
    const cap = effectiveCap();
    const limitPerFrame = perfDegraded ? PERF_DEGRADE_PER_FRAME : FLUSH_PER_FRAME_MAX;
    let toApply = batch;
    if (batch.length > limitPerFrame) {
      toApply = batch.slice(0, limitPerFrame);
      const rest = batch.slice(limitPerFrame);
      perfDeferred += rest.length;
      queue.enqueueMany(rest);
    }

    if (reloadArrivals) {
      reloadArrivals.push(...toApply);
    }
    batchState = upsertFlowBatch(batchState, toApply, {
      maxFlows: cap > 0 ? cap : undefined,
      enforceClearedSeq: true,
      readSeen,
    });
    if (opts.onFlowsDelta && toApply.length > 0) {
      const delta = toApply.map((f) => ({ id: String(f.id), completed: !f.pending }));
      opts.onFlowsDelta(delta);
    }
    lastFlushAt = nowMs();
    if (!isWindowHidden()) {
      emit();
    } else {
      bgDirty = true;
    }
    if (queue.pendingCount() > 0) {
      scheduleFlush();
    }
  });

  function cancelFlush(): void {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (flushRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(flushRaf);
      flushRaf = null;
    }
  }

  function runFlush(): void {
    cancelFlush();
    if (isWindowHidden()) {
      bgDirty = true;
      return;
    }
    queue.flush();
  }

  function scheduleFlush(): void {
    if (isWindowHidden()) {
      bgDirty = true;
      return;
    }
    if (flushTimer !== null || flushRaf !== null) return;
    const lv = getCapturePerfLevel(perfLevel);
    const pending = queue.pendingCount();
    const wait =
      pending >= lv.maxPending ? 0 : Math.max(0, lv.intervalMs - (nowMs() - lastFlushAt));
    if (wait > 0) {
      flushTimer = setTimeout(runFlush, wait);
      return;
    }
    if (typeof requestAnimationFrame === 'function') {
      flushRaf = requestAnimationFrame(runFlush);
    }
    // Dual-insurance timer fallback so hidden/throttled compositors never stall completion frames
    flushTimer = setTimeout(runFlush, 33);
  }

  function onVisibilityResume(): void {
    if (isWindowHidden()) return;
    if (!bgDirty && queue.pendingCount() === 0) return;
    bgDirty = false;
    queue.flush();
    emit();
  }

  function bindVisibility(): void {
    if (visBound || typeof document === 'undefined' || typeof window === 'undefined') return;
    visBound = true;
    document.addEventListener('visibilitychange', onVisibilityResume);
    window.addEventListener('focus', onVisibilityResume);
  }

  function unbindVisibility(): void {
    if (!visBound || typeof document === 'undefined' || typeof window === 'undefined') return;
    visBound = false;
    document.removeEventListener('visibilitychange', onVisibilityResume);
    window.removeEventListener('focus', onVisibilityResume);
  }

  function handleFlowPayload(raw: string): void {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (clearInFlight) {
        if (
          Array.isArray(parsed)
            ? parsed.length > 0
            : parsed && typeof parsed === 'object' && 'id' in parsed
        ) {
          framesDuringClear = true;
        }
        return;
      }
      if (Array.isArray(parsed)) {
        const items = parsed as FlowSummary[];
        const accepted: FlowSummary[] = [];
        for (let i = 0; i < items.length; i++) {
          const f = items[i];
          if (!f || !f.id) continue;
          if (!isFlowAfterClear(f, batchState.clearedSeq)) continue;
          accepted.push(f);
        }
        if (accepted.length > 0) {
          perfWinCount += accepted.length;
          perfTick();
          queue.enqueueMany(accepted);
          scheduleFlush();
        }
      } else if (parsed && typeof parsed === 'object' && 'id' in parsed) {
        const f = parsed as FlowSummary;
        if (!isFlowAfterClear(f, batchState.clearedSeq)) return;
        perfWinCount += 1;
        perfTick();
        queue.enqueue(f);
        scheduleFlush();
      }
    } catch {
      /* ignore malformed SSE frames */
    }
  }

  function handleOpenFileEvent(raw: string): void {
    if (!opts.onOpenFile) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const paths = parsed.map((p) => String(p || '').trim()).filter(Boolean);
        if (paths.length > 0) opts.onOpenFile(paths);
      } else if (parsed && typeof parsed === 'object' && 'paths' in parsed) {
        const arr = (parsed as { paths?: unknown }).paths;
        if (Array.isArray(arr)) {
          const paths = arr.map((p) => String(p || '').trim()).filter(Boolean);
          if (paths.length > 0) opts.onOpenFile(paths);
        }
      } else if (typeof parsed === 'string' && parsed.trim()) {
        opts.onOpenFile([parsed.trim()]);
      }
    } catch {
      const trimmed = String(raw || '').trim();
      if (trimmed) opts.onOpenFile([trimmed]);
    }
  }

  function handleConfigChangedEvent(raw: string): void {
    let payload: unknown = null;
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = raw;
    }
    if (payload && typeof payload === 'object' && 'maxFlows' in payload) {
      const mf = (payload as { maxFlows?: number }).maxFlows;
      maxFlows = resolveMaxFlowsCap(mf, maxFlows);
      const cap = effectiveCap();
      if (cap > 0) {
        batchState = trimFlowBatch(batchState, cap);
        emit();
      }
    }
    opts.onConfigChanged?.(payload);
  }

  function connectStream(): void {
    if (es) return;
    if (typeof EventSource === 'undefined') return;
    const source = new EventSource(streamUrl());
    es = source;

    source.onopen = () => {
      connected = true;
      error = '';
      if (hadStreamError) {
        hadStreamError = false;
        void reload();
      }
      emit();
    };

    source.onmessage = (ev: MessageEvent<string>) => {
      handleFlowPayload(ev.data);
    };

    source.addEventListener('batch', (ev: Event) => {
      const msg = ev as MessageEvent<string>;
      handleFlowPayload(msg.data);
    });

    source.addEventListener('appmeta', () => {
      opts.onAppMeta?.();
    });

    source.addEventListener('open-file', (ev: Event) => {
      const msg = ev as MessageEvent<string>;
      handleOpenFileEvent(msg.data);
    });

    source.addEventListener('config_changed', (ev: Event) => {
      const msg = ev as MessageEvent<string>;
      handleConfigChangedEvent(msg.data);
    });

    source.onerror = () => {
      hadStreamError = true;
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
    hadStreamError = false;
  }

  async function reload(): Promise<void> {
    const epochAtStart = clearEpoch;
    const arrivals: FlowSummary[] = [];
    reloadArrivals = arrivals;
    const query = backlogLimit > 0 ? `/api/flows?limit=${backlogLimit}` : '/api/flows';

    const [flowsRes, cfgRes] = await Promise.allSettled([
      getJSON<FlowSummary[] | null>(query, { cache: 'no-store' }),
      getJSON<ProxyConfigStatus>('/api/proxy/config', { cache: 'no-store' }),
    ]);

    if (reloadArrivals === arrivals) {
      reloadArrivals = null;
    }
    if (epochAtStart !== clearEpoch) return;

    const errors: string[] = [];
    if (cfgRes.status === 'fulfilled' && cfgRes.value) {
      const cfg = cfgRes.value;
      capturing = Boolean(cfg.liveRunning ?? cfg.capturing);
      maxFlows = resolveMaxFlowsCap(cfg.maxFlows, maxFlows);
    } else if (cfgRes.status === 'rejected') {
      errors.push(errorMessage(cfgRes.reason));
    }

    if (flowsRes.status === 'fulfilled') {
      const list = Array.isArray(flowsRes.value) ? flowsRes.value : [];
      olderLoaded = 0;
      olderDone = backlogLimit > 0 ? list.length < backlogLimit : true;
      const cap = effectiveCap();
      let nextState = replaceFlowBatch(batchState, list, {
        maxFlows: cap > 0 ? cap : undefined,
        readSeen,
      });
      // Reset clearedSeq if core restarted with lower IDs
      const maxNum = nextState.flows.reduce((m, f) => Math.max(m, parseFlowNumId(f.id)), 0);
      if (nextState.clearedSeq > 0 && (maxNum === 0 || maxNum < nextState.clearedSeq)) {
        nextState = { ...nextState, clearedSeq: 0 };
      }
      if (arrivals.length > 0) {
        nextState = upsertFlowBatch(nextState, arrivals, {
          maxFlows: cap > 0 ? cap : undefined,
          enforceClearedSeq: true,
          readSeen,
        });
      }
      batchState = nextState;
    } else if (flowsRes.status === 'rejected') {
      errors.push(errorMessage(flowsRes.reason));
    }

    error = errors.join('; ');
    emit();
  }

  async function loadOlderFlows(): Promise<number> {
    if (olderBusy || olderDone) return 0;
    const oldest = batchState.flows[0];
    if (!oldest?.id) {
      olderDone = true;
      emit();
      return 0;
    }
    olderBusy = true;
    emit();
    try {
      const url = `/api/flows?limit=${OLDER_PAGE_SIZE}&before=${encodeURIComponent(oldest.id)}`;
      const res = await getJSON<FlowSummary[] | null>(url, { cache: 'no-store' });
      const list = Array.isArray(res) ? res : [];
      if (list.length === 0) {
        olderDone = true;
        return 0;
      }
      batchState = prependFlowBatch(batchState, list, readSeen);
      olderLoaded += list.length;
      if (list.length < OLDER_PAGE_SIZE) olderDone = true;
      return list.length;
    } catch (err) {
      error = errorMessage(err);
      return 0;
    } finally {
      olderBusy = false;
      emit();
    }
  }

  async function setCapturing(enable: boolean): Promise<boolean> {
    portConflict = null;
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
      if (err instanceof ApiError && err.rawDetail) {
        try {
          const parsed = JSON.parse(err.rawDetail) as {
            portConflict?: boolean;
            conflictPort?: number;
            suggestedPort?: number;
            error?: string;
          };
          if (parsed?.portConflict) {
            portConflict = {
              conflictPort:
                typeof parsed.conflictPort === 'number' ? parsed.conflictPort : undefined,
              suggestedPort:
                typeof parsed.suggestedPort === 'number' ? parsed.suggestedPort : undefined,
              error: parsed.error || err.detail,
            };
          }
        } catch {
          /* ignore */
        }
      }
      error = err instanceof Error ? err.message : String(err);
      emit();
      return false;
    }
  }

  async function clearFlows(): Promise<number> {
    clearEpoch += 1;
    const myEpoch = clearEpoch;
    clearInFlight = true;
    framesDuringClear = false;
    reloadArrivals = null;
    olderLoaded = 0;
    olderDone = true;
    cancelFlush();
    queue.clear();
    batchState = applyClear(batchState);
    emit();
    try {
      const res = await deleteJSON<ClearFlowsResponse>('/api/flows');
      const seq = typeof res?.clearedSeq === 'number' ? res.clearedSeq : batchState.clearedSeq;
      if (myEpoch === clearEpoch) {
        clearInFlight = false;
        batchState = applyClear(batchState, seq);
        error = '';
        emit();
        if (framesDuringClear) {
          framesDuringClear = false;
          void reload();
        }
      }
      return seq;
    } catch (err) {
      if (myEpoch === clearEpoch) {
        clearInFlight = false;
        framesDuringClear = false;
        error = err instanceof Error ? err.message : String(err);
        emit();
      }
      return batchState.clearedSeq;
    }
  }

  function setPerfLevel(id: CapturePerfId): void {
    perfLevel = id;
    saveCapturePerf(id);
    emit();
  }

  function setMaxFlows(nextMax: number): void {
    maxFlows = resolveMaxFlowsCap(nextMax, maxFlows);
    const cap = effectiveCap();
    if (cap > 0) {
      batchState = trimFlowBatch(batchState, cap);
    }
    emit();
  }

  function markLocalRead(ids: readonly string[], read: boolean): void {
    if (ids.length === 0) return;
    const idSet = new Set(ids.map(String));
    for (const id of idSet) {
      if (read) readSeen.add(id);
      else readSeen.delete(id);
    }
    const flows = batchState.flows.slice();
    let changed = false;
    for (const id of idSet) {
      const idx = batchState.indexById.get(id);
      if (idx === undefined) continue;
      if (Boolean(flows[idx].read) !== read) {
        flows[idx] = { ...flows[idx], read };
        changed = true;
      }
    }
    if (changed) {
      batchState = { ...batchState, flows, version: batchState.version + 1 };
      emit();
    }
  }

  function applyLocalMetaPatch(
    ids: readonly string[],
    patch: Partial<Pick<FlowSummary, 'highlight' | 'remark' | 'read'>>,
  ): void {
    if (ids.length === 0) return;
    const flows = batchState.flows.slice();
    let changed = false;
    for (const rawId of ids) {
      const id = String(rawId);
      const idx = batchState.indexById.get(id);
      if (idx === undefined) continue;
      flows[idx] = { ...flows[idx], ...patch };
      changed = true;
      if ('read' in patch) {
        if (patch.read) readSeen.add(id);
        else readSeen.delete(id);
      }
    }
    if (changed) {
      batchState = { ...batchState, flows, version: batchState.version + 1 };
      emit();
    }
  }

  function removeFlowsLocal(ids: readonly string[]): void {
    if (ids.length === 0) return;
    const removeSet = new Set(ids.map(String));
    const flows = batchState.flows.filter((f) => !removeSet.has(String(f.id)));
    if (flows.length === batchState.flows.length) return;
    const indexById = new Map<string, number>();
    for (let i = 0; i < flows.length; i++) {
      indexById.set(String(flows[i].id), i);
    }
    batchState = {
      ...batchState,
      flows,
      indexById,
      version: batchState.version + 1,
    };
    emit();
  }

  return {
    start() {
      bindVisibility();
      void reload();
      connectStream();
    },
    stop() {
      unbindVisibility();
      cancelFlush();
      queue.clear();
      reloadArrivals = null;
      disconnectStream();
    },
    reload,
    loadOlderFlows,
    setCapturing,
    clearFlows,
    setPerfLevel,
    setMaxFlows,
    markLocalRead,
    applyLocalMetaPatch,
    removeFlowsLocal,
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
