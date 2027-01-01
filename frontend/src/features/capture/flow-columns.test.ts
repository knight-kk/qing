import { describe, expect, it } from 'vitest';
import type { FlowSummary } from '../../lib/flow-filter';
import {
  FLOW_COLUMNS,
  applyColumnPrefsDoc,
  applyColumnSort,
  buildColumnHeaderMenuItems,
  createDefaultColumnState,
  getVisibleColumns,
  loadColumnPrefs,
  reorderColumns,
  resetColumnWidth,
  resetColumns,
  resizeColumn,
  saveColumnPrefs,
  sortFlowsByColumn,
  toColumnPrefsDoc,
  toggleColumn,
} from './flow-columns';

function makeFlow(id: string, overrides: Partial<FlowSummary> = {}): FlowSummary {
  return {
    id,
    method: 'GET',
    scheme: 'https',
    host: 'api.example.com',
    path: `/v1/${id}`,
    url: `https://api.example.com/v1/${id}`,
    statusCode: 200,
    durationMs: 10,
    reqSize: 100,
    respSize: 200,
    ...overrides,
  };
}

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe('flow-columns 32+ column specs & persistence', () => {
  it('defines all 36 active legacy columns plus disabled appId', () => {
    const active = FLOW_COLUMNS.filter((c) => !c.disabled);
    const disabled = FLOW_COLUMNS.filter((c) => c.disabled);
    expect(active.length).toBeGreaterThanOrEqual(32);
    expect(disabled.map((c) => c.key)).toEqual(['appId']);
    expect(FLOW_COLUMNS.find((c) => c.key === 'result')?.pinned).toBe(true);
  });

  it('uses Precision defaults for new users with pinned result first', () => {
    const st = createDefaultColumnState();
    const vis = getVisibleColumns(st);
    expect(vis[0].key).toBe('result');
    expect(vis.map((c) => c.key)).toEqual([
      'result',
      'id',
      'icon',
      'method',
      'status',
      'protocol',
      'host',
      'path',
      'reqStart',
      'duration',
      'size',
    ]);
  });

  it('losslessly migrates legacy /api/listui column docs and forces result visible', () => {
    const legacy = {
      visible: ['id', 'url', 'method', 'status', 'serverIP', 'duration', 'appId'],
      widths: { url: 420, method: 95 },
      order: ['result', 'id', 'method', 'url', 'status', 'serverIP', 'duration'],
      sort: { key: 'duration', dir: 'asc' },
    };
    const st = applyColumnPrefsDoc(legacy);
    expect(st.visible.has('result')).toBe(true);
    expect(st.visible.has('appId')).toBe(false);
    expect(st.widths.url).toBe(420);
    expect(st.widths.method).toBe(95);
    expect(st.sort).toEqual({ key: 'duration', dir: 'asc' });
    expect(getVisibleColumns(st).map((c) => c.key)).toEqual([
      'result',
      'id',
      'method',
      'url',
      'status',
      'serverIP',
      'duration',
    ]);
  });

  it('supports toggle with keep-one guard, resize, reset single width, reorder, and reset all', () => {
    let st = createDefaultColumnState();
    st = toggleColumn(st, 'serverIP').state;
    expect(st.visible.has('serverIP')).toBe(true);
    st = resizeColumn(st, 'host', 260);
    expect(st.widths.host).toBe(260);
    st = resetColumnWidth(st, 'host');
    expect(st.widths.host).toBeUndefined();

    st = reorderColumns(st, 'host', 'method', false);
    const visKeys = getVisibleColumns(st).map((c) => c.key);
    expect(visKeys.indexOf('host')).toBeLessThan(visKeys.indexOf('method'));
    expect(visKeys[0]).toBe('result');

    // Keep-one guard: cannot hide the very last non-pinned column
    let slim = applyColumnPrefsDoc({ visible: ['result', 'id'] });
    const res = toggleColumn(slim, 'id');
    expect(res.rejected).toBe('keep_one');
    expect(res.state.visible.has('id')).toBe(true);

    slim = resetColumns();
    expect(slim.sort).toEqual({ key: 'id', dir: 'desc' });
    expect(Object.keys(slim.widths)).toHaveLength(0);
  });

  it('sorts flows by numeric ID, duration, and string host', () => {
    const flows = [
      makeFlow('f-1', { durationMs: 50, host: 'b.example.com' }),
      makeFlow('f-2', { durationMs: 10, host: 'a.example.com' }),
      makeFlow('f-3', { durationMs: 90, host: 'c.example.com' }),
    ];

    let st = createDefaultColumnState();
    expect(sortFlowsByColumn(flows, st.sort).map((f) => f.id)).toEqual(['f-3', 'f-2', 'f-1']);

    st = applyColumnSort(st, 'duration');
    expect(sortFlowsByColumn(flows, st.sort).map((f) => f.id)).toEqual(['f-3', 'f-1', 'f-2']);

    st = applyColumnSort(st, 'duration');
    expect(sortFlowsByColumn(flows, st.sort).map((f) => f.id)).toEqual(['f-2', 'f-1', 'f-3']);

    st = applyColumnSort(st, 'host');
    st = applyColumnSort(st, 'host');
    expect(sortFlowsByColumn(flows, st.sort).map((f) => f.host)).toEqual([
      'a.example.com',
      'b.example.com',
      'c.example.com',
    ]);
  });

  it('persists prefs to localStorage and builds header context menu with group submenus', () => {
    const storage = makeMemoryStorage();
    let st = createDefaultColumnState();
    st = resizeColumn(st, 'path', 310);
    saveColumnPrefs(st, storage, false);
    const loaded = loadColumnPrefs(storage);
    expect(toColumnPrefsDoc(loaded)).toEqual(toColumnPrefsDoc(st));

    const menu = buildColumnHeaderMenuItems(st, 'path', {
      onToggleColumn: () => {},
      onResetColumnWidth: () => {},
      onResetAll: () => {},
    });
    expect(menu.some((m) => m.kind !== 'separator' && m.kind !== 'header' && m.id === 'colgrp:addr')).toBe(true);
    expect(menu.some((m) => m.kind !== 'separator' && m.kind !== 'header' && m.id === 'colgrp:time')).toBe(true);
    expect(menu.some((m) => m.kind !== 'separator' && m.kind !== 'header' && m.id === 'colgrp:size')).toBe(true);
    expect(menu.some((m) => m.kind !== 'separator' && m.kind !== 'header' && m.id === 'colgrp:header')).toBe(true);
    expect(menu.some((m) => m.kind !== 'separator' && m.kind !== 'header' && m.id === 'col-dis:appId' && m.disabled)).toBe(true);
    expect(menu.some((m) => m.kind !== 'separator' && m.kind !== 'header' && m.id === 'col-reset-one')).toBe(true);
    expect(menu.some((m) => m.kind !== 'separator' && m.kind !== 'header' && m.id === 'col-reset-all')).toBe(true);
  });
});
