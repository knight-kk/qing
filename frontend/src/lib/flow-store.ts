// ============================================================
// Pure incremental batching & flow state machine (Spec #1 / Ticket #4).
// DOM-free so Vitest can test batching, deduplication, ordering, clear
// watermarks, and burst coalescing directly in Node.
// Browser SSE & REST wiring lives in `./flow-capture.ts`.
// ============================================================
import type { FlowSummary } from './flow-filter';

export interface FlowBatchState {
  flows: FlowSummary[];
  indexById: Map<string, number>;
  clearedSeq: number;
  version: number;
}

/** Parse numeric flow ID (strips optional `f-` prefix, matching legacy `numId`). */
export function parseFlowNumId(id: string | number | null | undefined): number {
  if (typeof id === 'number') return Number.isFinite(id) ? id | 0 : 0;
  if (!id) return 0;
  const s = String(id);
  const start = s.charCodeAt(0) === 102 && s.charCodeAt(1) === 45 ? 2 : 0;
  let n = 0;
  let digits = 0;
  for (let i = start; i < s.length; i++) {
    const d = s.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return Number.parseInt(start ? s.slice(start) : s, 10) || 0;
    n = n * 10 + d;
    digits++;
  }
  return digits ? n : 0;
}

/** Returns true when a flow should be accepted under the active clearedSeq watermark. */
export function isFlowAfterClear(flow: FlowSummary, clearedSeq: number): boolean {
  if (!(clearedSeq > 0)) return true;
  const nid = parseFlowNumId(flow?.id);
  if (!(nid > 0)) return true;
  return nid > clearedSeq;
}

/**
 * Preserve locally set metadata (`read`, `highlight`, `remark`) when an SSE
 * completion frame omits them (legacy `publish` creates a fresh object with omitEmpty).
 */
export function mergeFlowPreservingLocalMeta(
  existing: FlowSummary | undefined,
  incoming: FlowSummary,
  readSeen?: ReadonlySet<string>,
): FlowSummary {
  if (!existing && (!readSeen || !readSeen.has(String(incoming.id)))) return incoming;
  let next = incoming;
  const shouldBeRead = Boolean(incoming.read || existing?.read || readSeen?.has(String(incoming.id)));
  const keepHighlight = !incoming.highlight && existing?.highlight ? existing.highlight : incoming.highlight;
  const keepRemark = !incoming.remark && existing?.remark ? existing.remark : incoming.remark;
  if (
    shouldBeRead !== Boolean(incoming.read) ||
    keepHighlight !== incoming.highlight ||
    keepRemark !== incoming.remark
  ) {
    next = {
      ...incoming,
      read: shouldBeRead ? true : incoming.read,
      highlight: keepHighlight,
      remark: keepRemark,
    };
  }
  return next;
}

export function createFlowBatchState(clearedSeq = 0): FlowBatchState {
  return {
    flows: [],
    indexById: new Map(),
    clearedSeq,
    version: 0,
  };
}

/**
 * Trim oldest flows when `flows.length > cap`. `cap === 0` or non-finite means unlimited.
 */
export function trimFlowBatch(state: FlowBatchState, maxFlows: number): FlowBatchState {
  const cap = maxFlows === 0 ? Infinity : maxFlows > 0 ? maxFlows : Infinity;
  if (!Number.isFinite(cap) || state.flows.length <= cap) return state;
  const drop = state.flows.length - cap;
  const flows = state.flows.slice(drop);
  const indexById = new Map<string, number>();
  for (let i = 0; i < flows.length; i++) {
    indexById.set(String(flows[i].id), i);
  }
  return {
    flows,
    indexById,
    clearedSeq: state.clearedSeq,
    version: state.version + 1,
  };
}

export interface UpsertBatchOptions {
  /** Maximum flows to keep in memory (0 or omitted = unlimited). */
  maxFlows?: number;
  /** Filter out flows whose numeric ID <= clearedSeq. */
  enforceClearedSeq?: boolean;
  /** Locally marked read IDs to protect from SSE completion overwrite. */
  readSeen?: ReadonlySet<string>;
}

export function upsertFlowBatch(
  state: FlowBatchState,
  incoming: readonly FlowSummary[],
  opts?: UpsertBatchOptions,
): FlowBatchState {
  if (incoming.length === 0) return state;
  const flows = state.flows.slice();
  const indexById = new Map(state.indexById);
  const enforceClear = Boolean(opts?.enforceClearedSeq && state.clearedSeq > 0);
  let changed = false;

  for (let i = 0; i < incoming.length; i++) {
    const raw = incoming[i];
    if (!raw || !raw.id) continue;
    if (enforceClear && !isFlowAfterClear(raw, state.clearedSeq)) continue;
    const id = String(raw.id);
    const existingIdx = indexById.get(id);
    if (existingIdx !== undefined) {
      flows[existingIdx] = mergeFlowPreservingLocalMeta(flows[existingIdx], raw, opts?.readSeen);
    } else {
      indexById.set(id, flows.length);
      flows.push(mergeFlowPreservingLocalMeta(undefined, raw, opts?.readSeen));
    }
    changed = true;
  }

  if (!changed) return state;

  let next: FlowBatchState = {
    flows,
    indexById,
    clearedSeq: state.clearedSeq,
    version: state.version + 1,
  };
  if (opts?.maxFlows !== undefined && opts.maxFlows > 0) {
    next = trimFlowBatch(next, opts.maxFlows);
  }
  return next;
}

export function replaceFlowBatch(
  state: FlowBatchState,
  incoming: readonly FlowSummary[],
  opts?: { maxFlows?: number; readSeen?: ReadonlySet<string> },
): FlowBatchState {
  const flows: FlowSummary[] = [];
  const indexById = new Map<string, number>();

  for (let i = 0; i < incoming.length; i++) {
    const raw = incoming[i];
    if (!raw || !raw.id) continue;
    const id = String(raw.id);
    const existingIdx = indexById.get(id);
    if (existingIdx !== undefined) {
      flows[existingIdx] = mergeFlowPreservingLocalMeta(flows[existingIdx], raw, opts?.readSeen);
    } else {
      indexById.set(id, flows.length);
      flows.push(mergeFlowPreservingLocalMeta(undefined, raw, opts?.readSeen));
    }
  }

  let next: FlowBatchState = {
    flows,
    indexById,
    clearedSeq: state.clearedSeq,
    version: state.version + 1,
  };
  if (opts?.maxFlows !== undefined && opts.maxFlows > 0) {
    next = trimFlowBatch(next, opts.maxFlows);
  }
  return next;
}

/**
 * Prepend older flows loaded via cursor pagination (`before=<oldestId>`), deduplicating by ID.
 */
export function prependFlowBatch(
  state: FlowBatchState,
  older: readonly FlowSummary[],
  readSeen?: ReadonlySet<string>,
): FlowBatchState {
  if (older.length === 0) return state;
  const seen = new Set<string>();
  const merged: FlowSummary[] = [];
  for (let i = 0; i < older.length; i++) {
    const raw = older[i];
    if (!raw || !raw.id) continue;
    const id = String(raw.id);
    if (seen.has(id) || state.indexById.has(id)) continue;
    seen.add(id);
    merged.push(mergeFlowPreservingLocalMeta(undefined, raw, readSeen));
  }
  if (merged.length === 0) return state;
  const flows = merged.concat(state.flows);
  const indexById = new Map<string, number>();
  for (let i = 0; i < flows.length; i++) {
    indexById.set(String(flows[i].id), i);
  }
  return {
    flows,
    indexById,
    clearedSeq: state.clearedSeq,
    version: state.version + 1,
  };
}

/** Sort helper returning newest flow first by numeric ID (fallback to original order). */
export function sortFlowsNewestFirst(flows: readonly FlowSummary[]): FlowSummary[] {
  if (flows.length <= 1) return flows.slice();
  // Fast path: check monotonic ascending numeric IDs
  let monoAsc = true;
  let prev = parseFlowNumId(flows[0].id);
  for (let i = 1; i < flows.length; i++) {
    const cur = parseFlowNumId(flows[i].id);
    if (cur < prev) {
      monoAsc = false;
      break;
    }
    prev = cur;
  }
  if (monoAsc) {
    const rev = new Array<FlowSummary>(flows.length);
    for (let i = 0; i < flows.length; i++) rev[i] = flows[flows.length - 1 - i];
    return rev;
  }
  return flows.slice().sort((a, b) => parseFlowNumId(b.id) - parseFlowNumId(a.id));
}

export function applyClear(state: FlowBatchState, clearedSeq?: number): FlowBatchState {
  const nextSeq =
    typeof clearedSeq === 'number' && Number.isFinite(clearedSeq)
      ? Math.max(state.clearedSeq, clearedSeq)
      : state.clearedSeq;
  return {
    flows: [],
    indexById: new Map(),
    clearedSeq: nextSeq,
    version: state.version + 1,
  };
}

export function removeFlowById(state: FlowBatchState, id: string): FlowBatchState {
  const idx = state.indexById.get(id);
  if (idx === undefined) return state;
  const flows = state.flows.slice();
  flows.splice(idx, 1);
  const indexById = new Map<string, number>();
  for (let i = 0; i < flows.length; i++) {
    indexById.set(String(flows[i].id), i);
  }
  return {
    flows,
    indexById,
    clearedSeq: state.clearedSeq,
    version: state.version + 1,
  };
}

export interface BatchFlushQueue {
  enqueue(flow: FlowSummary): void;
  enqueueMany(flows: readonly FlowSummary[]): void;
  flush(): void;
  clear(): void;
  pendingCount(): number;
}

/**
 * Pure coalescing queue: preserves insertion order for new IDs while merging
 * duplicate ID updates within the same flush window.
 */
export function createBatchFlushQueue(
  onFlush: (batch: FlowSummary[]) => void,
): BatchFlushQueue {
  const order: string[] = [];
  const latestById = new Map<string, FlowSummary>();

  function enqueue(flow: FlowSummary): void {
    if (!flow || !flow.id) return;
    const id = String(flow.id);
    if (!latestById.has(id)) {
      order.push(id);
    }
    latestById.set(id, flow);
  }

  function enqueueMany(flows: readonly FlowSummary[]): void {
    for (let i = 0; i < flows.length; i++) {
      enqueue(flows[i]);
    }
  }

  function flush(): void {
    if (order.length === 0) return;
    const batch: FlowSummary[] = [];
    for (let i = 0; i < order.length; i++) {
      const f = latestById.get(order[i]);
      if (f) batch.push(f);
    }
    order.length = 0;
    latestById.clear();
    if (batch.length > 0) onFlush(batch);
  }

  function clear(): void {
    order.length = 0;
    latestById.clear();
  }

  return {
    enqueue,
    enqueueMany,
    flush,
    clear,
    pendingCount: () => latestById.size,
  };
}
