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

export function createFlowBatchState(clearedSeq = 0): FlowBatchState {
  return {
    flows: [],
    indexById: new Map(),
    clearedSeq,
    version: 0,
  };
}

export function upsertFlowBatch(
  state: FlowBatchState,
  incoming: readonly FlowSummary[],
): FlowBatchState {
  if (incoming.length === 0) return state;
  const flows = state.flows.slice();
  const indexById = new Map(state.indexById);

  for (let i = 0; i < incoming.length; i++) {
    const f = incoming[i];
    if (!f || !f.id) continue;
    const id = String(f.id);
    const existingIdx = indexById.get(id);
    if (existingIdx !== undefined) {
      flows[existingIdx] = f;
    } else {
      indexById.set(id, flows.length);
      flows.push(f);
    }
  }

  return {
    flows,
    indexById,
    clearedSeq: state.clearedSeq,
    version: state.version + 1,
  };
}

export function replaceFlowBatch(
  state: FlowBatchState,
  incoming: readonly FlowSummary[],
): FlowBatchState {
  const flows: FlowSummary[] = [];
  const indexById = new Map<string, number>();

  for (let i = 0; i < incoming.length; i++) {
    const f = incoming[i];
    if (!f || !f.id) continue;
    const id = String(f.id);
    const existingIdx = indexById.get(id);
    if (existingIdx !== undefined) {
      flows[existingIdx] = f;
    } else {
      indexById.set(id, flows.length);
      flows.push(f);
    }
  }

  return {
    flows,
    indexById,
    clearedSeq: state.clearedSeq,
    version: state.version + 1,
  };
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
