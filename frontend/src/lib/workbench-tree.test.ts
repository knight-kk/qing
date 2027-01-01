import { describe, expect, it } from 'vitest';
import {
  WORK_TREE_STORAGE_KEY,
  buildWorkbenchTree,
  loadWorkbenchTreeState,
  saveWorkbenchTreeState,
  toggleBookmarkDomain,
  toggleFavoriteFlow,
  toggleStructNodeOpen,
  type WorkbenchTreePersisted,
} from './workbench-tree';
import type { FlowSummary } from './flow-filter';

function makeFlow(overrides: Partial<FlowSummary> = {}): FlowSummary {
  return {
    id: '1',
    method: 'GET',
    scheme: 'https',
    host: 'api.example.com',
    path: '/v1/users/profile',
    url: 'https://api.example.com/v1/users/profile',
    statusCode: 200,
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

describe('workbench-tree 7-group builder', () => {
  it('builds all 7 groups with accurate counts and nested structure paths', () => {
    const flows: FlowSummary[] = [
      makeFlow({
        id: '1',
        host: 'api.example.com',
        path: '/v1/users',
        url: 'https://api.example.com/v1/users',
        deviceName: 'local',
        appName: 'Chrome',
        origin: '',
      }),
      makeFlow({
        id: '2',
        host: 'api.example.com',
        path: '/v1/orders',
        url: 'https://api.example.com/v1/orders',
        deviceName: 'Pixel 9',
        appPackage: 'com.demo.app',
        origin: 'ai-local',
      }),
      makeFlow({
        id: '3',
        host: 'cdn.example.com',
        path: '/img/logo.png',
        url: 'https://cdn.example.com/img/logo.png',
        deviceName: 'local',
        appName: 'Chrome',
        replay: true,
      }),
    ];

    let persisted: WorkbenchTreePersisted = loadWorkbenchTreeState(makeMemoryStorage());
    persisted = toggleFavoriteFlow(persisted, '2');
    persisted = toggleBookmarkDomain(persisted, 'api.example.com');

    const tree = buildWorkbenchTree(flows, persisted);
    expect(tree.favorites.count).toBe(1);
    expect(tree.bookmarks.domains).toEqual([{ domain: 'api.example.com', count: 2 }]);
    expect(tree.devices).toEqual([
      { key: 'local', label: 'local', count: 2 },
      { key: 'Pixel 9', label: 'Pixel 9', count: 1 },
    ]);
    expect(tree.sources.map((s) => [s.key, s.count])).toEqual([
      ['user', 1],
      ['ai-local', 1],
      ['replay', 1],
    ]);
    expect(tree.apps.map((a) => [a.key, a.count])).toEqual([
      ['Chrome', 2],
      ['com.demo.app', 1],
    ]);
    expect(tree.domains).toEqual([
      { host: 'api.example.com', count: 2 },
      { host: 'cdn.example.com', count: 1 },
    ]);

    const apiNode = tree.struct.find((n) => n.path === 'https://api.example.com');
    expect(apiNode?.count).toBe(2);
    const v1Node = apiNode?.children.find((n) => n.path === 'https://api.example.com/v1');
    expect(v1Node?.count).toBe(2);
    expect(v1Node?.children.map((c) => c.label)).toEqual(['orders', 'users']);
  });

  it('persists and reloads legacy-compatible qing.workbench.tree shape', () => {
    const storage = makeMemoryStorage();
    let state = loadWorkbenchTreeState(storage);
    state = toggleFavoriteFlow(state, '42');
    state = toggleBookmarkDomain(state, 'api.aurora.dev');
    saveWorkbenchTreeState(state, storage);

    const raw = JSON.parse(storage.getItem(WORK_TREE_STORAGE_KEY) || '{}') as {
      fav?: Array<{ id: string; items: unknown[] }>;
      bm?: Array<{ id: string; items: unknown[] }>;
    };
    expect(raw.fav?.[0]?.id).toBe('fav:my');
    expect(raw.bm?.[0]?.id).toBe('bm:my');

    const reloaded = loadWorkbenchTreeState(storage);
    expect(reloaded.favoriteIds).toContain('42');
    expect(reloaded.bookmarkedDomains).toContain('api.aurora.dev');
  });

  it('does not duplicate multi-folder legacy entries into folder 0 and persists structOpen', () => {
    const storage = makeMemoryStorage();
    storage.setItem(
      WORK_TREE_STORAGE_KEY,
      JSON.stringify({
        fav: [
          { id: 'fav:my', builtin: true, open: true, items: ['1'] },
          { id: 'fav:custom', open: true, items: ['2'] },
        ],
        bm: [
          { id: 'bm:my', builtin: true, open: true, items: ['a.dev'] },
          { id: 'bm:custom', open: true, items: ['b.dev'] },
        ],
        structOpen: {},
      }),
    );

    let state = loadWorkbenchTreeState(storage);
    state = toggleFavoriteFlow(state, '3');
    state = toggleStructNodeOpen(state, 'https://a.dev', false);
    saveWorkbenchTreeState(state, storage);

    const raw = JSON.parse(storage.getItem(WORK_TREE_STORAGE_KEY) || '{}') as {
      fav?: Array<{ id: string; items: string[] }>;
      bm?: Array<{ id: string; items: string[] }>;
      structOpen?: Record<string, boolean>;
    };
    expect(raw.fav?.[0]?.items).toEqual(['1', '3']);
    expect(raw.fav?.[1]?.items).toEqual(['2']);
    expect(raw.bm?.[0]?.items).toEqual(['a.dev']);
    expect(raw.bm?.[1]?.items).toEqual(['b.dev']);
    expect(raw.structOpen?.['https://a.dev']).toBe(true);
  });
});
