// ============================================================
// Flow Detail & Body LRU Cache + Prefetch + Switch Debounce
// (M1-Parity #21)
//
// - 20-flow detail LRU cache (invalidated when respRev changes)
// - 16MB body LRU cache (tracks approximate byte size, evicts oldest)
// - Hover / neighbor prefetch queue with deduplication
// - 120ms fast-switch debounce controller
// ============================================================
import type { FlowDetail } from '../../lib/flow-detail';

export const MAX_DETAIL_ENTRIES = 20;
export const MAX_BODY_BYTES = 16 * 1024 * 1024;
export const SWITCH_DEBOUNCE_MS = 120;

export interface CachedBodyEntry {
  text: string;
  isPreview: boolean;
  isTruncated?: boolean;
  totalBytes: number;
  contentType: string;
  byteSize: number;
  respRev: number;
}

export interface DetailCacheOptions {
  maxDetails?: number;
  maxBodyBytes?: number;
}

export function estimateUtf8Bytes(text: string): number {
  if (!text) return 0;
  // Fast conservative approximation (UTF-16 length <= 2 * ascii or up to 3 bytes/char for CJK).
  // Exact enough for LRU budget accounting without allocating a TextEncoder buffer.
  return text.length * 2;
}

function bodyCacheKey(flowId: string, side: string, variant: string): string {
  return `${flowId}::${side}::${variant}`;
}

export class DetailCache {
  private readonly maxDetails: number;
  private readonly maxBodyBytes: number;
  private readonly details = new Map<string, { detail: FlowDetail; respRev: number }>();
  private readonly bodies = new Map<string, CachedBodyEntry>();
  private bodyBytesUsed = 0;

  constructor(opts: DetailCacheOptions = {}) {
    this.maxDetails = Math.max(1, opts.maxDetails ?? MAX_DETAIL_ENTRIES);
    this.maxBodyBytes = Math.max(1024, opts.maxBodyBytes ?? MAX_BODY_BYTES);
  }

  get detailCount(): number {
    return this.details.size;
  }

  get bodyCount(): number {
    return this.bodies.size;
  }

  get bodyBytes(): number {
    return this.bodyBytesUsed;
  }

  getDetail(flowId: string, expectedRespRev?: number): FlowDetail | null {
    const entry = this.details.get(flowId);
    if (!entry) return null;
    if (expectedRespRev !== undefined && entry.respRev !== expectedRespRev) {
      this.invalidateFlow(flowId);
      return null;
    }
    // Refresh LRU position
    this.details.delete(flowId);
    this.details.set(flowId, entry);
    return entry.detail;
  }

  setDetail(detail: FlowDetail): void {
    const rev = Number(detail.respRev ?? 0);
    const prev = this.details.get(detail.id);
    if (prev && prev.respRev !== rev) {
      this.invalidateBodiesForFlow(detail.id);
    }
    this.details.delete(detail.id);
    this.details.set(detail.id, { detail, respRev: rev });
    while (this.details.size > this.maxDetails) {
      const oldestKey = this.details.keys().next().value;
      if (oldestKey === undefined) break;
      this.details.delete(oldestKey);
    }
  }

  getBody(
    flowId: string,
    side: 'req' | 'resp' | 'orig' | 'draft',
    variant: 'preview' | 'full' = 'preview',
    expectedRespRev?: number,
  ): CachedBodyEntry | null {
    const key = bodyCacheKey(flowId, side, variant);
    const entry = this.bodies.get(key);
    if (!entry) return null;
    if (expectedRespRev !== undefined && entry.respRev !== expectedRespRev) {
      this.deleteBodyKey(key);
      return null;
    }
    this.bodies.delete(key);
    this.bodies.set(key, entry);
    return entry;
  }

  setBody(
    flowId: string,
    side: 'req' | 'resp' | 'orig' | 'draft',
    variant: 'preview' | 'full',
    data: {
      text: string;
      isPreview: boolean;
      isTruncated?: boolean;
      totalBytes: number;
      contentType?: string;
      respRev?: number;
    },
  ): boolean {
    const byteSize = estimateUtf8Bytes(data.text);
    // Single item larger than budget is never cached so it does not wipe the entire cache.
    if (byteSize > this.maxBodyBytes) return false;
    const key = bodyCacheKey(flowId, side, variant);
    this.deleteBodyKey(key);
    const entry: CachedBodyEntry = {
      text: data.text,
      isPreview: data.isPreview,
      isTruncated: Boolean(data.isTruncated),
      totalBytes: data.totalBytes,
      contentType: data.contentType ?? '',
      byteSize,
      respRev: Number(data.respRev ?? 0),
    };
    this.bodies.set(key, entry);
    this.bodyBytesUsed += byteSize;
    this.evictBodies();
    return true;
  }

  private deleteBodyKey(key: string): void {
    const prev = this.bodies.get(key);
    if (!prev) return;
    this.bodyBytesUsed = Math.max(0, this.bodyBytesUsed - prev.byteSize);
    this.bodies.delete(key);
  }

  private evictBodies(): void {
    while (this.bodyBytesUsed > this.maxBodyBytes && this.bodies.size > 0) {
      const oldestKey = this.bodies.keys().next().value;
      if (oldestKey === undefined) break;
      this.deleteBodyKey(oldestKey);
    }
  }

  invalidateBodiesForFlow(flowId: string): void {
    const prefix = `${flowId}::`;
    for (const key of Array.from(this.bodies.keys())) {
      if (key.startsWith(prefix)) this.deleteBodyKey(key);
    }
  }

  invalidateFlow(flowId: string): void {
    this.details.delete(flowId);
    this.invalidateBodiesForFlow(flowId);
  }

  clear(): void {
    this.details.clear();
    this.bodies.clear();
    this.bodyBytesUsed = 0;
  }
}

export class SwitchDebouncer {
  private readonly delayMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastImmediate = false;

  constructor(delayMs = SWITCH_DEBOUNCE_MS) {
    this.delayMs = Math.max(0, delayMs);
  }

  /**
   * Schedule a flow detail load. The first call or calls after idle fire immediately;
   * rapid consecutive switches coalesce behind a `delayMs` timer.
   */
  schedule(fn: () => void, immediate = false): void {
    this.cancel();
    if (immediate || !this.lastImmediate || this.delayMs === 0) {
      this.lastImmediate = true;
      fn();
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      fn();
    }, this.delayMs);
  }

  cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  reset(): void {
    this.cancel();
    this.lastImmediate = false;
  }
}

export class DetailPrefetcher {
  private readonly cache: DetailCache;
  private readonly loader: (flowId: string, signal: AbortSignal) => Promise<FlowDetail>;
  private readonly inFlight = new Map<string, AbortController>();
  private hoverTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    cache: DetailCache,
    loader: (flowId: string, signal: AbortSignal) => Promise<FlowDetail>,
  ) {
    this.cache = cache;
    this.loader = loader;
  }

  prefetch(flowId: string, respRev?: number): void {
    if (!flowId) return;
    if (this.cache.getDetail(flowId, respRev)) return;
    if (this.inFlight.has(flowId)) return;
    const ctrl = new AbortController();
    this.inFlight.set(flowId, ctrl);
    void this.loader(flowId, ctrl.signal)
      .then((detail) => {
        if (!ctrl.signal.aborted) {
          this.cache.setDetail(detail);
        }
      })
      .catch(() => {
        /* best-effort prefetch */
      })
      .finally(() => {
        if (this.inFlight.get(flowId) === ctrl) {
          this.inFlight.delete(flowId);
        }
      });
  }

  scheduleHoverPrefetch(flowId: string, delayMs = 90, respRev?: number): void {
    this.cancelHover();
    this.hoverTimer = setTimeout(() => {
      this.hoverTimer = null;
      this.prefetch(flowId, respRev);
    }, Math.max(0, delayMs));
  }

  cancelHover(): void {
    if (this.hoverTimer !== null) {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = null;
    }
  }

  prefetchNeighbors(flowIds: readonly string[], currentIndex: number, radius = 1): void {
    if (currentIndex < 0 || currentIndex >= flowIds.length) return;
    for (let offset = 1; offset <= radius; offset++) {
      const next = flowIds[currentIndex + offset];
      if (next) this.prefetch(next);
      const prev = flowIds[currentIndex - offset];
      if (prev) this.prefetch(prev);
    }
  }

  cancelAll(): void {
    this.cancelHover();
    for (const ctrl of this.inFlight.values()) ctrl.abort();
    this.inFlight.clear();
  }
}

export const sharedDetailCache = new DetailCache();
