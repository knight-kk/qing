import { describe, expect, it } from 'vitest';
import {
  applySavedPreset,
  buildActiveFilterChips,
  classifyContentType,
  classifyProtocol,
  clearAllFilters,
  createEmptyFilter,
  deleteSavedPreset,
  filterFlows,
  loadSavedPresets,
  matchesContentType,
  matchesProtocol,
  matchesStatus,
  removeFilterChip,
  saveSavedPresets,
  type FlowSummary,
} from './flow-filter';

function makeFlow(overrides: Partial<FlowSummary> = {}): FlowSummary {
  return {
    id: '1',
    method: 'GET',
    scheme: 'https',
    host: 'api.example.com',
    path: '/v1/users',
    url: 'https://api.example.com/v1/users',
    statusCode: 200,
    statusText: 'OK',
    reqSize: 120,
    respSize: 640,
    durationMs: 42,
    time: '2027-01-01T12:00:00Z',
    protocol: 'HTTP/1.1',
    respContentType: 'application/json; charset=utf-8',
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

describe('protocol and content-type classification', () => {
  it('classifies HTTP/1.1, HTTP/2, WS, SSE, gRPC, and Protobuf', () => {
    expect(classifyProtocol(makeFlow({ protocol: 'HTTP/1.1' }))).toBe('HTTP/1.1');
    expect(classifyProtocol(makeFlow({ protocol: 'HTTP/2.0' }))).toBe('HTTP/2');
    expect(classifyProtocol(makeFlow({ protocol: 'h2' }))).toBe('HTTP/2');
    expect(classifyProtocol(makeFlow({ isWebSocket: true }))).toBe('WS');
    expect(classifyProtocol(makeFlow({ isSSE: true }))).toBe('SSE');
    expect(classifyProtocol(makeFlow({ respContentType: 'text/event-stream' }))).toBe('SSE');
    expect(classifyProtocol(makeFlow({ isGrpc: true }))).toBe('gRPC');
    expect(classifyProtocol(makeFlow({ respContentType: 'application/grpc' }))).toBe('gRPC');
    expect(classifyProtocol(makeFlow({ respContentType: 'application/x-protobuf' }))).toBe('Protobuf');
    expect(classifyProtocol(makeFlow({ appProto: 'protobuf' }))).toBe('Protobuf');
  });

  it('classifies JSON, HTML, JS, CSS, Image, Form, and Other content types', () => {
    expect(classifyContentType(makeFlow({ respContentType: 'application/json' }))).toBe('JSON');
    expect(classifyContentType(makeFlow({ respContentType: 'text/html; charset=utf-8' }))).toBe('HTML');
    expect(classifyContentType(makeFlow({ respContentType: 'application/javascript' }))).toBe('JS');
    expect(classifyContentType(makeFlow({ respContentType: 'text/css' }))).toBe('CSS');
    expect(classifyContentType(makeFlow({ respContentType: 'image/png' }))).toBe('Image');
    expect(
      classifyContentType(
        makeFlow({ respContentType: '', reqContentType: 'application/x-www-form-urlencoded' }),
      ),
    ).toBe('Form');
    expect(classifyContentType(makeFlow({ respContentType: 'application/octet-stream' }))).toBe('Binary');
    expect(classifyContentType(makeFlow({ respContentType: 'application/x-custom' }))).toBe('Other');
  });
});

describe('multi-dimensional filterFlows', () => {
  const sample: FlowSummary[] = [
    makeFlow({
      id: '1',
      method: 'GET',
      host: 'api.alpha.dev',
      path: '/v1/orders',
      url: 'https://api.alpha.dev/v1/orders',
      protocol: 'HTTP/2.0',
      statusCode: 200,
      respContentType: 'application/json',
      deviceName: 'local',
      clientIP: '127.0.0.1',
      appName: 'Chrome',
      origin: '',
    }),
    makeFlow({
      id: '2',
      method: 'POST',
      host: 'api.alpha.dev',
      path: '/v1/orders/create',
      url: 'https://api.alpha.dev/v1/orders/create',
      protocol: 'HTTP/1.1',
      statusCode: 429,
      respContentType: 'application/json',
      deviceName: 'Pixel 9',
      clientIP: '192.168.1.42',
      appPackage: 'com.example.app',
      origin: 'ai-local',
    }),
    makeFlow({
      id: '3',
      method: 'GET',
      host: 'cdn.beta.dev',
      path: '/static/app.js',
      url: 'https://cdn.beta.dev/static/app.js',
      protocol: 'HTTP/2.0',
      statusCode: 304,
      respContentType: 'text/javascript',
      deviceName: 'local',
      clientIP: '127.0.0.1',
      appName: 'Safari',
      replay: true,
    }),
    makeFlow({
      id: '4',
      method: 'GET',
      host: 'ws.gamma.dev',
      path: '/live/events',
      url: 'wss://ws.gamma.dev/live/events',
      scheme: 'wss',
      isWebSocket: true,
      statusCode: 502,
      respContentType: 'text/plain',
      deviceName: 'local',
      clientIP: '127.0.0.1',
      appName: 'Chrome',
      origin: 'ai-driven',
    }),
  ];

  const ctx = {
    favoriteFlowIds: new Set(['2', '4']),
    bookmarkedDomains: new Set(['api.alpha.dev']),
  };

  it('filters by active tab (debug vs favorites)', () => {
    expect(filterFlows(sample, createEmptyFilter('debug'), ctx).map((f) => f.id)).toEqual([
      '1',
      '2',
      '3',
      '4',
    ]);
    expect(filterFlows(sample, createEmptyFilter('favorites'), ctx).map((f) => f.id)).toEqual([
      '2',
      '4',
    ]);
  });

  it('supports OR within a pill dimension and AND across dimensions', () => {
    const filter = {
      ...createEmptyFilter('debug'),
      protocols: ['HTTP/1.1' as const, 'WS' as const],
      statuses: ['429' as const],
    };
    expect(filterFlows(sample, filter, ctx).map((f) => f.id)).toEqual(['2']);
  });

  it('matches 4xx/5xx/429 status pills accurately', () => {
    const f4xx = { ...createEmptyFilter(), statuses: ['4xx' as const] };
    const f5xx = { ...createEmptyFilter(), statuses: ['5xx' as const] };
    const f429 = { ...createEmptyFilter(), statuses: ['429' as const] };
    expect(filterFlows(sample, f4xx, ctx).map((f) => f.id)).toEqual(['2']);
    expect(filterFlows(sample, f5xx, ctx).map((f) => f.id)).toEqual(['4']);
    expect(filterFlows(sample, f429, ctx).map((f) => f.id)).toEqual(['2']);
  });

  it('intersects all 7 sidebar tree groups with keyword search', () => {
    const filter = {
      ...createEmptyFilter('debug'),
      keyword: 'create',
      tree: {
        favoriteIds: ['2'],
        bookmarkDomains: ['api.alpha.dev'],
        devices: ['Pixel 9'],
        sources: ['ai-local' as const],
        apps: ['com.example.app'],
        domains: ['api.alpha.dev'],
        structPrefixes: ['https://api.alpha.dev/v1'],
      },
    };
    expect(filterFlows(sample, filter, ctx).map((f) => f.id)).toEqual(['2']);
  });

  it('produces removable filter chips and clears all dimensions while preserving tab', () => {
    const filter = {
      ...createEmptyFilter('favorites'),
      protocols: ['HTTP/2' as const],
      statuses: ['2xx' as const, '429' as const],
      contentTypes: ['JSON' as const],
      keyword: 'orders',
      tree: {
        domains: ['api.alpha.dev'],
        structPrefixes: ['https://api.alpha.dev/v1'],
      },
    };
    const chips = buildActiveFilterChips(filter);
    expect(chips.map((c) => c.dimension)).toEqual([
      'protocol',
      'contentType',
      'status',
      'status',
      'keyword',
      'domain',
      'struct',
    ]);

    const afterRemoveStatus = removeFilterChip(filter, chips[2]);
    expect(afterRemoveStatus.statuses).toEqual(['429']);
    expect(afterRemoveStatus.protocols).toEqual(['HTTP/2']);

    const cleared = clearAllFilters(filter);
    expect(cleared.tab).toBe('favorites');
    expect(buildActiveFilterChips(cleared)).toEqual([]);

    const favChips = buildActiveFilterChips(
      { ...createEmptyFilter('debug'), tree: { favoriteIds: ['__all__'] } },
      { favoritesAll: 'My Favorites' },
    );
    expect(favChips).toEqual([
      { id: 'favorite:__all__', dimension: 'favorite', value: '__all__', label: 'My Favorites' },
    ]);
  });

  it('persists, loads, and applies saved filter presets', () => {
    const storage = makeMemoryStorage();
    const presets = [
      {
        id: 'p1',
        name: 'Rate limited JSON',
        filter: {
          protocols: ['HTTP/1.1' as const],
          contentTypes: ['JSON' as const],
          statuses: ['429' as const],
          keyword: '',
          tree: { domains: ['api.alpha.dev'] },
        },
      },
    ];
    saveSavedPresets(presets, storage);
    const loaded = loadSavedPresets(storage);
    expect(loaded).toEqual(presets);

    const applied = applySavedPreset(createEmptyFilter('debug'), loaded[0]);
    expect(filterFlows(sample, applied, ctx).map((f) => f.id)).toEqual(['2']);

    const afterDel = deleteSavedPreset(loaded, 'p1', storage);
    expect(afterDel).toEqual([]);
    expect(loadSavedPresets(storage)).toEqual([]);
  });

  it('supports extended HTTP/HTTPS, XML/Text/Media/Binary, and 1xx quick pills', () => {
    expect(matchesProtocol(makeFlow({ scheme: 'http' }), 'HTTP')).toBe(true);
    expect(matchesProtocol(makeFlow({ scheme: 'https' }), 'HTTPS')).toBe(true);
    expect(matchesContentType(makeFlow({ respContentType: 'application/xml' }), 'XML')).toBe(true);
    expect(matchesContentType(makeFlow({ respContentType: 'text/plain' }), 'Text')).toBe(true);
    expect(matchesContentType(makeFlow({ respContentType: 'video/mp4' }), 'Media')).toBe(true);
    expect(matchesContentType(makeFlow({ respContentType: 'application/octet-stream' }), 'Binary')).toBe(true);
    expect(matchesStatus(makeFlow({ statusCode: 101 }), '1xx')).toBe(true);
  });
});
