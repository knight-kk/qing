import { describe, expect, it } from 'vitest';
import {
  applyClear,
  createBatchFlushQueue,
  createFlowBatchState,
  isFlowAfterClear,
  parseFlowNumId,
  prependFlowBatch,
  removeFlowById,
  sortFlowsNewestFirst,
  trimFlowBatch,
  upsertFlowBatch,
} from './flow-store';
import type { FlowSummary } from './flow-filter';

function makeFlow(id: string, overrides: Partial<FlowSummary> = {}): FlowSummary {
  return {
    id,
    method: 'GET',
    host: 'api.example.com',
    path: `/${id}`,
    url: `https://api.example.com/${id}`,
    statusCode: 200,
    durationMs: 12,
    reqSize: 100,
    respSize: 200,
    ...overrides,
  };
}

describe('flow-store pure batching & dedup state', () => {
  it('appends new flows in arrival order and updates existing IDs in place', () => {
    let state = createFlowBatchState();
    state = upsertFlowBatch(state, [
      makeFlow('1', { pending: true, statusCode: 0 }),
      makeFlow('2', { statusCode: 201 }),
    ]);
    expect(state.flows.map((f) => f.id)).toEqual(['1', '2']);
    expect(state.flows[0].pending).toBe(true);

    // Update flow 1 from pending -> complete and append flow 3
    state = upsertFlowBatch(state, [
      makeFlow('1', { pending: false, statusCode: 200, durationMs: 45 }),
      makeFlow('3', { statusCode: 404 }),
    ]);
    expect(state.flows.map((f) => f.id)).toEqual(['1', '2', '3']);
    expect(state.flows[0].pending).toBe(false);
    expect(state.flows[0].statusCode).toBe(200);
    expect(state.flows[0].durationMs).toBe(45);
    expect(state.version).toBe(2);
  });

  it('deduplicates multiple updates for the same ID within a single batch', () => {
    let state = createFlowBatchState();
    state = upsertFlowBatch(state, [
      makeFlow('10', { statusCode: 0, pending: true }),
      makeFlow('11', { statusCode: 200 }),
      makeFlow('10', { statusCode: 502, pending: false }),
    ]);
    expect(state.flows.map((f) => f.id)).toEqual(['10', '11']);
    expect(state.flows[0].statusCode).toBe(502);
    expect(state.flows[0].pending).toBe(false);
  });

  it('clears flows and advances clearedSeq monotonically', () => {
    let state = createFlowBatchState();
    state = upsertFlowBatch(state, [makeFlow('1'), makeFlow('2')]);
    state = applyClear(state, 5);
    expect(state.flows).toEqual([]);
    expect(state.clearedSeq).toBe(5);
    expect(state.indexById.size).toBe(0);

    // Older seq must not roll back clearedSeq
    state = applyClear(state, 2);
    expect(state.clearedSeq).toBe(5);
  });

  it('removes a single flow by ID and keeps index map consistent', () => {
    let state = createFlowBatchState();
    state = upsertFlowBatch(state, [makeFlow('a'), makeFlow('b'), makeFlow('c')]);
    state = removeFlowById(state, 'b');
    expect(state.flows.map((f) => f.id)).toEqual(['a', 'c']);
    expect(state.indexById.get('a')).toBe(0);
    expect(state.indexById.get('c')).toBe(1);
    expect(state.indexById.has('b')).toBe(false);
  });

  it('coalesces burst updates in batch flush queue without dropping order', () => {
    const flushed: FlowSummary[][] = [];
    const queue = createBatchFlushQueue((batch) => flushed.push(batch));

    queue.enqueue(makeFlow('1', { pending: true }));
    queue.enqueue(makeFlow('2'));
    queue.enqueue(makeFlow('1', { pending: false, statusCode: 200 }));
    expect(queue.pendingCount()).toBe(2);

    queue.flush();
    expect(queue.pendingCount()).toBe(0);
    expect(flushed).toHaveLength(1);
    expect(flushed[0].map((f) => f.id)).toEqual(['1', '2']);
    expect(flushed[0][0].pending).toBe(false);
    expect(flushed[0][0].statusCode).toBe(200);
  });

  it('discards queued pre-clear items when reset is called', () => {
    const flushed: FlowSummary[][] = [];
    const queue = createBatchFlushQueue((batch) => flushed.push(batch));
    queue.enqueue(makeFlow('1'));
    queue.clear();
    queue.flush();
    expect(flushed).toEqual([]);
  });

  it('enforces clearedSeq filter, preserves local meta on SSE completion, trims maxFlows, and sorts newest first', () => {
    expect(parseFlowNumId('f-42')).toBe(42);
    expect(isFlowAfterClear(makeFlow('f-5'), 5)).toBe(false);
    expect(isFlowAfterClear(makeFlow('f-6'), 5)).toBe(true);

    let state = createFlowBatchState(5);
    const readSeen = new Set(['f-7']);
    state = upsertFlowBatch(
      state,
      [
        makeFlow('f-4'),
        makeFlow('f-6', { pending: true }),
        makeFlow('f-7', { pending: true, highlight: 'red', remark: 'important' }),
      ],
      { enforceClearedSeq: true, readSeen },
    );
    expect(state.flows.map((f) => f.id)).toEqual(['f-6', 'f-7']);
    expect(state.flows[1].read).toBe(true);

    // Completion frame omits highlight/remark/read -> preserved
    state = upsertFlowBatch(state, [makeFlow('f-7', { pending: false, statusCode: 200 })], { readSeen });
    expect(state.flows[1].highlight).toBe('red');
    expect(state.flows[1].remark).toBe('important');
    expect(state.flows[1].read).toBe(true);

    // Trim cap=1 drops oldest, cap=0 means unlimited
    expect(trimFlowBatch(state, 0).flows).toHaveLength(2);
    expect(trimFlowBatch(state, 1).flows.map((f) => f.id)).toEqual(['f-7']);

    // Prepend older batch deduplicating
    state = prependFlowBatch(state, [makeFlow('f-2'), makeFlow('f-6')]);
    expect(state.flows.map((f) => f.id)).toEqual(['f-2', 'f-6', 'f-7']);
    expect(sortFlowsNewestFirst(state.flows).map((f) => f.id)).toEqual(['f-7', 'f-6', 'f-2']);
  });
});
