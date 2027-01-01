import { describe, expect, it } from 'vitest';
import type { FlowDetail } from '../../lib/flow-detail';
import {
  DEFAULT_DETAIL_TAB_PREFS,
  detectPreviewKind,
  detectProtoMode,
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
    const reqTabs = getVisibleSideTabs(flow, 'req', {
      reqContentType: 'application/x-www-form-urlencoded',
      respContentType: 'application/json',
      reqBodyText: 'a=1',
      respBodyText: '{"ok":true}',
      prefs: DEFAULT_DETAIL_TAB_PREFS,
    });
    expect(reqTabs).toContain('query');
    expect(reqTabs).toContain('cookies');
    expect(reqTabs).toContain('form');
    expect(reqTabs).not.toContain('stream');

    const respTabs = getVisibleSideTabs(flow, 'resp', {
      reqContentType: 'application/x-www-form-urlencoded',
      respContentType: 'application/json',
      reqBodyText: 'a=1',
      respBodyText: '{"ok":true}',
      prefs: DEFAULT_DETAIL_TAB_PREFS,
    });
    expect(respTabs).toContain('stream');
    expect(respTabs).toContain('json');
    expect(respTabs).toContain('early-hints');
    expect(respTabs).toContain('notices');
    expect(respTabs).toContain('interceptor');
  });
});
