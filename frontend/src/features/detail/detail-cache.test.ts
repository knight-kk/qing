import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FlowDetail } from '../../lib/flow-detail';
import {
  DetailCache,
  DetailPrefetcher,
  MAX_DETAIL_ENTRIES,
  SwitchDebouncer,
} from './detail-cache';

function makeFlow(id: string, respRev = 0): FlowDetail {
  return {
    id,
    method: 'GET',
    scheme: 'https',
    host: 'example.com',
    path: `/${id}`,
    url: `https://example.com/${id}`,
    statusCode: 200,
    statusText: 'OK',
    reqSize: 100,
    respSize: 200,
    durationMs: 25,
    time: '2027-01-01T00:00:00Z',
    protocol: 'HTTP/1.1',
    clientAddr: '127.0.0.1:5000',
    respRev,
  };
}

describe('DetailCache', () => {
  it('enforces 20-flow LRU capacity and refreshes access order', () => {
    const cache = new DetailCache();
    for (let i = 0; i < MAX_DETAIL_ENTRIES; i++) {
      cache.setDetail(makeFlow(`f-${i}`));
    }
    expect(cache.detailCount).toBe(20);
    // Touch f-0 so f-1 becomes oldest
    expect(cache.getDetail('f-0')?.id).toBe('f-0');
    cache.setDetail(makeFlow('f-20'));
    expect(cache.detailCount).toBe(20);
    expect(cache.getDetail('f-0')).not.toBeNull();
    expect(cache.getDetail('f-1')).toBeNull();
    expect(cache.getDetail('f-20')).not.toBeNull();
  });

  it('invalidates cached detail and bodies when respRev changes', () => {
    const cache = new DetailCache();
    cache.setDetail(makeFlow('f-1', 1));
    cache.setBody('f-1', 'resp', 'preview', {
      text: '{"v":1}',
      isPreview: false,
      totalBytes: 7,
      respRev: 1,
    });
    expect(cache.getDetail('f-1', 2)).toBeNull();
    expect(cache.getBody('f-1', 'resp', 'preview', 2)).toBeNull();
  });

  it('evicts oldest bodies when exceeding byte budget and skips oversized single item', () => {
    const cache = new DetailCache({ maxBodyBytes: 2048 });
    const chunk = 'a'.repeat(500); // ~1000 bytes
    expect(cache.setBody('f-1', 'resp', 'preview', { text: chunk, isPreview: false, totalBytes: 500 })).toBe(true);
    expect(cache.setBody('f-2', 'resp', 'preview', { text: chunk, isPreview: false, totalBytes: 500 })).toBe(true);
    expect(cache.bodyCount).toBe(2);
    // Adding a 3rd evicts f-1
    expect(cache.setBody('f-3', 'resp', 'preview', { text: chunk, isPreview: false, totalBytes: 500 })).toBe(true);
    expect(cache.getBody('f-1', 'resp', 'preview')).toBeNull();
    expect(cache.getBody('f-2', 'resp', 'preview')).not.toBeNull();
    // Single item larger than budget does not wipe cache
    const huge = 'x'.repeat(2000);
    expect(cache.setBody('f-huge', 'resp', 'full', { text: huge, isPreview: false, totalBytes: 2000 })).toBe(false);
    expect(cache.getBody('f-2', 'resp', 'preview')).not.toBeNull();
  });
});

describe('SwitchDebouncer & DetailPrefetcher', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires first switch immediately and debounces rapid consecutive switches by 120ms', () => {
    vi.useFakeTimers();
    const d = new SwitchDebouncer(120);
    const seen: string[] = [];
    d.schedule(() => seen.push('first'));
    expect(seen).toEqual(['first']);
    d.schedule(() => seen.push('second'));
    d.schedule(() => seen.push('third'));
    expect(seen).toEqual(['first']);
    vi.advanceTimersByTime(119);
    expect(seen).toEqual(['first']);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(['first', 'third']);
  });

  it('prefetches neighbor flows with deduplication', async () => {
    const cache = new DetailCache();
    const loader = vi.fn(async (id: string) => makeFlow(id));
    const prefetcher = new DetailPrefetcher(cache, loader);
    prefetcher.prefetchNeighbors(['a', 'b', 'c', 'd'], 1, 1);
    prefetcher.prefetch('a');
    await Promise.resolve();
    await Promise.resolve();
    expect(loader).toHaveBeenCalledTimes(2);
    expect(cache.getDetail('a')?.id).toBe('a');
    expect(cache.getDetail('c')?.id).toBe('c');
    expect(cache.getDetail('d')).toBeNull();
  });
});
