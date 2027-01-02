import { describe, expect, it } from 'vitest';
import type { FlowDetail } from '../../lib/flow-detail';
import {
  DEFAULT_DETAIL_TAB_PREFS,
  detectPreviewKind,
  detectProtoMode,
  getSubViewCategory,
  getSubViewsForTab,
  getVisibleSideTabs,
} from './detail-tabs';

function baseFlow(overrides: Partial<FlowDetail> = {}): FlowDetail {
  return {
    id: 'f1',
    method: 'POST',
    scheme: 'https',
    host: 'api.example.com',
    path: '/v1/items?page=2',
    url: 'https://api.example.com/v1/items?page=2',
    statusCode: 200,
    statusText: 'OK',
    reqSize: 50,
    respSize: 120,
    durationMs: 30,
    time: '2027-01-01T00:00:00Z',
    protocol: 'HTTP/2',
    clientAddr: '127.0.0.1:5000',
    ...overrides,
  };
}

describe('detail-tabs', () => {
  it('detects preview kinds including 206 download, svg, markdown, xml, font, and html', () => {
    expect(detectPreviewKind('application/octet-stream', '/file.bin', '', [], 206)).toBe('download');
    expect(detectPreviewKind('image/svg+xml', '/logo.svg', '', [], 200)).toBe('svg');
    expect(detectPreviewKind('text/markdown', '/README.md', '# hi', [], 200)).toBe('markdown');
    expect(detectPreviewKind('font/woff2', '/a.woff2', '', [], 200)).toBe('font');
    expect(detectPreviewKind('text/html; charset=utf-8', '/index.html', '<html></html>', [], 200)).toBe('html');
    expect(detectPreviewKind('application/rss+xml', '/feed.xml', '<rss></rss>', [], 200)).toBe('xml');
  });

  it('detects protocol decoder modes', () => {
    expect(detectProtoMode(baseFlow({ isGrpc: true }), 'resp', 'application/grpc', '')).toBe('proto');
    expect(detectProtoMode(baseFlow(), 'req', 'application/msgpack', '')).toBe('msgpack');
    expect(detectProtoMode(baseFlow(), 'resp', 'application/cbor', '')).toBe('cbor');
    expect(detectProtoMode(baseFlow({ path: '/dns-query' }), 'resp', 'application/dns-message', '')).toBe('dns');
    expect(
      detectProtoMode(
        baseFlow({ path: '/graphql' }),
        'req',
        'application/json',
        '{"query":"query { me { id } }"}',
      ),
    ).toBe('graphql');
  });

  it('auto-shows contextual tabs on request and response sides independently', () => {
    const flow = baseFlow({
      reqHeaders: [['Cookie', 'sid=1']],
      respHeaders: [['Set-Cookie', 'a=b']],
      isWebSocket: true,
      earlyHints: [{ code: 103, headers: [['Link', '</app.css>; rel=preload']] }],
      notes: ['warn'],
      interceptors: ['rewrite'],
    });
    const opts = {
      reqContentType: 'application/x-www-form-urlencoded',
      respContentType: 'application/json',
      reqBodyText: 'a=1',
      respBodyText: '{"ok":true}',
      prefs: DEFAULT_DETAIL_TAB_PREFS,
    };
    const reqTabs = getVisibleSideTabs(flow, 'req', opts);
    expect(reqTabs).toContain('overview');
    expect(reqTabs).toContain('raw');
    expect(reqTabs).toContain('query');
    expect(reqTabs).toContain('headers');
    expect(reqTabs).toContain('body');
    expect(reqTabs).toContain('cookies');
    expect(reqTabs).toContain('notices');
    expect(reqTabs).toContain('interceptor');
    expect(reqTabs).not.toContain('stream');
    expect(reqTabs).not.toContain('form');
    expect(reqTabs).not.toContain('hex');

    expect(DEFAULT_DETAIL_TAB_PREFS.headerBadgeNames).toEqual([]);

    const reqBodySubs = getSubViewsForTab(flow, 'req', 'body', opts);
    expect(reqBodySubs).toEqual(['form', 'text', 'hex']);

    const reqRawSubs = getSubViewsForTab(flow, 'req', 'raw', opts);
    expect(reqRawSubs).toEqual(['text', 'hex']);

    const respTabs = getVisibleSideTabs(flow, 'resp', opts);
    expect(respTabs).not.toContain('overview');
    expect(respTabs).not.toContain('timing');
    expect(respTabs).toContain('raw');
    expect(respTabs).toContain('headers');
    expect(respTabs).toContain('body');
    expect(respTabs).toContain('cookies');
    expect(respTabs).toContain('stream');
    expect(respTabs).toContain('early-hints');
    expect(respTabs).toContain('notices');
    expect(respTabs).toContain('interceptor');
    expect(respTabs).not.toContain('json');

    const respBodySubs = getSubViewsForTab(flow, 'resp', 'body', opts);
    expect(respBodySubs).toEqual(['json', 'tree', 'text', 'hex']);
  });

  it('supports form and multipart sub-views on both req and resp sides', () => {
    const flow = baseFlow();
    const formOpts = {
      reqContentType: 'application/x-www-form-urlencoded',
      respContentType: 'application/x-www-form-urlencoded',
      reqBodyText: 'a=1',
      respBodyText: 'b=2',
      prefs: DEFAULT_DETAIL_TAB_PREFS,
    };
    expect(getSubViewsForTab(flow, 'req', 'body', formOpts)).toEqual(['form', 'text', 'hex']);
    expect(getSubViewsForTab(flow, 'resp', 'body', formOpts)).toEqual(['form', 'text', 'hex']);

    const mpOpts = {
      reqContentType: 'multipart/form-data; boundary=---abc',
      respContentType: 'multipart/form-data; boundary=---xyz',
      reqBodyText: '-----abc--',
      respBodyText: '-----xyz--',
      prefs: DEFAULT_DETAIL_TAB_PREFS,
    };
    expect(getSubViewsForTab(flow, 'req', 'body', mpOpts)).toEqual(['multipart', 'text', 'hex']);
    expect(getSubViewsForTab(flow, 'resp', 'body', mpOpts)).toEqual(['multipart', 'text', 'hex']);
  });

  it('classifies sub-view categories for per-category preference memory', () => {
    expect(getSubViewCategory(['json', 'tree', 'text', 'hex'], null)).toBe('json');
    expect(getSubViewCategory(['form', 'text', 'hex'], null)).toBe('form');
    expect(getSubViewCategory(['multipart', 'text', 'hex'], null)).toBe('multipart');
    expect(getSubViewCategory(['preview', 'text', 'hex'], 'image')).toBe('image');
    expect(getSubViewCategory(['preview', 'text', 'hex'], 'svg')).toBe('image');
    expect(getSubViewCategory(['preview', 'text', 'hex'], 'download')).toBe('download');
    expect(getSubViewCategory(['preview', 'text', 'hex'], 'html')).toBe('preview');
    expect(getSubViewCategory(['proto', 'text', 'hex'], null)).toBe('proto');
    expect(getSubViewCategory(['text', 'hex'], null)).toBe('text');
  });
});
