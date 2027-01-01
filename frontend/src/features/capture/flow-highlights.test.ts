import { describe, expect, it, vi } from 'vitest';
import type { FlowSummary } from '../../lib/flow-filter';
import {
  buildDiffFlowRef,
  countAutoHighlightConditions,
  createEmptyAutoHighlightConfig,
  createReadBatchWriter,
  diffEndpointKey,
  evaluateAutoHighlight,
  findPrevSameEndpoint,
  isDiffBaseFlow,
  normalizeDiffPath,
  parseHighlightHotkey,
} from './flow-highlights';

function makeFlow(id: string, overrides: Partial<FlowSummary> = {}): FlowSummary {
  return {
    id,
    method: 'GET',
    scheme: 'https',
    host: 'api.example.com',
    path: '/v1/users/42',
    url: 'https://api.example.com/v1/users/42?page=1',
    statusCode: 200,
    respContentType: 'application/json',
    reqStartMs: 1000,
    ...overrides,
  };
}

describe('flow-highlights', () => {
  it('maps Alt+1..5/-/0 hotkeys accurately and ignores modified combos', () => {
    expect(parseHighlightHotkey({ key: '1', altKey: true })).toBe('red');
    expect(parseHighlightHotkey({ key: '2', altKey: true })).toBe('yellow');
    expect(parseHighlightHotkey({ key: '3', altKey: true })).toBe('green');
    expect(parseHighlightHotkey({ key: '4', altKey: true })).toBe('blue');
    expect(parseHighlightHotkey({ key: '5', altKey: true })).toBe('teal');
    expect(parseHighlightHotkey({ key: '-', altKey: true })).toBe('strike');
    expect(parseHighlightHotkey({ key: '0', altKey: true })).toBe('');
    expect(parseHighlightHotkey({ key: '1', altKey: true, ctrlKey: true })).toBeUndefined();
    expect(parseHighlightHotkey({ key: '1', altKey: false })).toBeUndefined();
  });

  it('evaluates auto-highlight rules in strict priority order (AND across categories, OR within)', () => {
    const cfg = createEmptyAutoHighlightConfig();
    cfg.enabled = true;
    cfg.colors.red.status = ['5xx', '429'];
    cfg.colors.yellow.method = ['POST', 'PUT'];
    cfg.colors.yellow.status = ['4xx'];
    cfg.colors.green.type = ['json'];
    cfg.colors.blue.interceptor = ['rewrite'];

    expect(countAutoHighlightConditions(cfg)).toBe(7);

    // Priority: red wins over green even though response is JSON
    expect(evaluateAutoHighlight(makeFlow('1', { statusCode: 502 }), cfg)).toBe('red');
    expect(evaluateAutoHighlight(makeFlow('2', { statusCode: 429 }), cfg)).toBe('red');
    // Yellow requires POST|PUT AND 4xx
    expect(evaluateAutoHighlight(makeFlow('3', { method: 'POST', statusCode: 400 }), cfg)).toBe('yellow');
    expect(evaluateAutoHighlight(makeFlow('4', { method: 'GET', statusCode: 400 }), cfg)).toBe('green');
    // Disabled config returns empty
    expect(evaluateAutoHighlight(makeFlow('5', { statusCode: 500 }), { ...cfg, enabled: false })).toBe('');
  });

  it('coalesces auto-read writes within batch window', async () => {
    vi.useFakeTimers();
    const sent: string[][] = [];
    const writer = createReadBatchWriter(async (ids) => {
      sent.push(ids);
      return true;
    }, 200);

    writer.enqueue('1');
    writer.enqueue('2');
    writer.enqueue('1');
    expect(sent).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(200);
    expect(sent).toEqual([['1', '2']]);
    vi.useRealTimers();
  });

  it('matches diff baseline and normalizes dynamic path segments', () => {
    const f1 = makeFlow('10', { reqStartMs: 1000 });
    const f2 = makeFlow('11', { reqStartMs: 2000 });
    const ref = buildDiffFlowRef(f1, '');
    expect(isDiffBaseFlow(f1, ref, '')).toBe(true);
    expect(isDiffBaseFlow(f2, ref, '')).toBe(false);
    expect(isDiffBaseFlow(f1, ref, 'batch:h1')).toBe(false);

    expect(normalizeDiffPath('/v1/users/12345/orders/550e8400-e29b-41d4-a716-446655440000', true)).toBe(
      '/v1/users/:id/orders/:uuid',
    );
    expect(diffEndpointKey(f1, false)).toBe(diffEndpointKey(f2, false));
    expect(findPrevSameEndpoint(f2, [f1, f2])?.id).toBe('10');
    expect(findPrevSameEndpoint(f1, [f1, f2])).toBeNull();
  });
});
