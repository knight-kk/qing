import { describe, expect, it } from 'vitest';
import {
  buildRawRequest,
  buildRawResponse,
  computeTimingBreakdown,
  detectCodeLanguage,
  formatJsonSafe,
  getHeaderValue,
  minifyJsonSafe,
  parseBodyPreviewHeaders,
  parseRequestCookies,
  parseResponseSetCookies,
  resolveFlowBodyTruncated,
  sanitizeDownloadFilename,
  type FlowDetail,
} from './flow-detail';

describe('detectCodeLanguage', () => {
  it('detects language from content-type header with charset parameters', () => {
    expect(detectCodeLanguage('application/json; charset=utf-8')).toBe('json');
    expect(detectCodeLanguage('application/problem+json')).toBe('json');
    expect(detectCodeLanguage('text/html; charset=utf-8')).toBe('html');
    expect(detectCodeLanguage('application/xhtml+xml')).toBe('html');
    expect(detectCodeLanguage('application/xml')).toBe('xml');
    expect(detectCodeLanguage('image/svg+xml')).toBe('xml');
    expect(detectCodeLanguage('application/javascript')).toBe('javascript');
    expect(detectCodeLanguage('text/javascript; charset=utf-8')).toBe('javascript');
    expect(detectCodeLanguage('text/css')).toBe('css');
    expect(detectCodeLanguage('application/x-yaml')).toBe('yaml');
    expect(detectCodeLanguage('text/yaml')).toBe('yaml');
  });

  it('falls back to URL extension and body sniff when content-type is absent or generic', () => {
    expect(detectCodeLanguage('', '/api/config.yaml?v=1')).toBe('yaml');
    expect(detectCodeLanguage('text/plain', '/assets/app.mjs')).toBe('javascript');
    expect(detectCodeLanguage('application/octet-stream', '/style/main.css')).toBe('css');
    expect(detectCodeLanguage('', '/data', '{"ok":true}')).toBe('json');
    expect(detectCodeLanguage('', '/page', '<!DOCTYPE html><html></html>')).toBe('html');
    expect(detectCodeLanguage('text/plain', '/notes', 'plain hello')).toBe('text');
  });
});

describe('getHeaderValue', () => {
  it('matches header names case-insensitively and ignores empty lists', () => {
    expect(getHeaderValue(undefined, 'content-type')).toBe('');
    expect(
      getHeaderValue(
        [
          ['Content-Type', 'application/json'],
          ['X-Custom', 'abc'],
        ],
        'content-type',
      ),
    ).toBe('application/json');
  });
});

describe('parseRequestCookies', () => {
  it('parses single and multiple Cookie headers preserving = inside values', () => {
    const cookies = parseRequestCookies([
      ['Cookie', 'sid=abc=123; theme=dark'],
      ['cookie', 'lang=zh-CN; empty='],
      ['Accept', '*/*'],
    ]);
    expect(cookies).toEqual([
      { name: 'sid', value: 'abc=123' },
      { name: 'theme', value: 'dark' },
      { name: 'lang', value: 'zh-CN' },
      { name: 'empty', value: '' },
    ]);
  });

  it('returns empty array when no Cookie header exists', () => {
    expect(parseRequestCookies([['Host', 'example.com']])).toEqual([]);
    expect(parseRequestCookies(undefined)).toEqual([]);
  });
});

describe('parseResponseSetCookies', () => {
  it('parses Set-Cookie name, value, and standard attributes', () => {
    const parsed = parseResponseSetCookies([
      [
        'Set-Cookie',
        'qing_session=tok%3D1; Path=/api; Domain=example.com; Max-Age=3600; Expires=Wed, 21 Oct 2026 07:28:00 GMT; SameSite=Lax; Secure; HttpOnly',
      ],
      ['set-cookie', 'simple=1; HttpOnly'],
    ]);
    expect(parsed).toEqual([
      {
        name: 'qing_session',
        value: 'tok%3D1',
        path: '/api',
        domain: 'example.com',
        maxAge: '3600',
        expires: 'Wed, 21 Oct 2026 07:28:00 GMT',
        sameSite: 'Lax',
        secure: true,
        httpOnly: true,
      },
      {
        name: 'simple',
        value: '1',
        secure: false,
        httpOnly: true,
      },
    ]);
  });
});

describe('buildRawRequest / buildRawResponse', () => {
  const sampleFlow: FlowDetail = {
    id: '101',
    method: 'POST',
    scheme: 'http',
    host: 'api.example.com',
    path: '/v1/items?limit=10',
    url: 'http://api.example.com/v1/items?limit=10',
    protocol: 'HTTP/1.1',
    statusCode: 201,
    statusText: 'Created',
    reqHeaders: [
      ['Host', 'api.example.com'],
      ['Content-Type', 'application/json'],
    ],
    reqBody: '{"name":"alpha"}',
    respHeaders: [
      ['Content-Type', 'application/json'],
      ['X-Trace', 't-1'],
    ],
    respBody: '{"id":42}',
  };

  it('builds raw HTTP request with start line, headers, CRLF separation, and body', () => {
    expect(buildRawRequest(sampleFlow)).toBe(
      'POST /v1/items?limit=10 HTTP/1.1\r\nHost: api.example.com\r\nContent-Type: application/json\r\n\r\n{"name":"alpha"}',
    );
  });

  it('builds raw HTTP response and honors bodyOverride', () => {
    expect(buildRawResponse(sampleFlow, '{"id":99}')).toBe(
      'HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nX-Trace: t-1\r\n\r\n{"id":99}',
    );
  });
});

describe('computeTimingBreakdown', () => {
  it('computes send, ttfb, download durations and percentages summing to 100', () => {
    const t = computeTimingBreakdown({
      reqStartMs: 1000,
      reqEndMs: 1020,
      respStartMs: 1080,
      respEndMs: 1120,
      durationMs: 120,
    });
    expect(t.sendMs).toBe(20);
    expect(t.ttfbMs).toBe(60);
    expect(t.downloadMs).toBe(40);
    expect(t.totalMs).toBe(120);
    expect(t.hasDetailedPhases).toBe(true);
    expect(Math.round(t.sendPct + t.ttfbPct + t.downloadPct)).toBe(100);
  });

  it('falls back cleanly when only durationMs is available or respStartMs is missing', () => {
    const t = computeTimingBreakdown({ durationMs: 45 });
    expect(t.hasDetailedPhases).toBe(false);
    expect(t.totalMs).toBe(45);
    expect(t.sendMs).toBe(0);
    expect(t.ttfbMs).toBe(0);
    expect(t.downloadMs).toBe(0);

    const noRespStart = computeTimingBreakdown({
      reqStartMs: 1000,
      reqEndMs: 1010,
      respStartMs: 0,
      respEndMs: 1120,
      durationMs: 120,
    });
    expect(noRespStart.hasDetailedPhases).toBe(false);
    expect(noRespStart.totalMs).toBe(120);
    expect(noRespStart.downloadMs).toBe(0);
  });
});

describe('formatJsonSafe / minifyJsonSafe', () => {
  it('pretty-prints and minifies valid JSON', () => {
    const fmt = formatJsonSafe('{"a":1,"b":[2,3]}');
    expect(fmt.ok).toBe(true);
    if (fmt.ok) {
      expect(fmt.text).toBe('{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}');
      const min = minifyJsonSafe(fmt.text);
      expect(min).toEqual({ ok: true, text: '{"a":1,"b":[2,3]}' });
    }
  });

  it('returns structured error without throwing on invalid JSON', () => {
    const bad = formatJsonSafe('{not-json');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.length).toBeGreaterThan(0);
    expect(minifyJsonSafe('{bad').ok).toBe(false);
  });
});

describe('sanitizeDownloadFilename', () => {
  it('strips path separators and illegal characters while preserving extension', () => {
    expect(sanitizeDownloadFilename('../../api/user:profile?.json', 'json')).toBe('user_profile_.json');
    expect(sanitizeDownloadFilename('   ', 'txt')).toBe('payload.txt');
    expect(sanitizeDownloadFilename('response-data', 'json')).toBe('response-data.json');
    expect(sanitizeDownloadFilename('api.example.com-42-req', 'json')).toBe('api.example.com-42-req.json');
    expect(sanitizeDownloadFilename('api.example.com', 'json', true)).toBe('api.example.com.json');
    expect(sanitizeDownloadFilename('api.example.com-42-resp.json', 'json', true)).toBe(
      'api.example.com-42-resp.json',
    );
  });
});

describe('parseBodyPreviewHeaders', () => {
  it('reads X-Qing-Body-Preview, X-Qing-Body-Truncated, X-Qing-Body-Total, and Content-Type', () => {
    const h = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'X-Qing-Body-Preview': '1',
      'X-Qing-Body-Total': '524288',
    });
    expect(parseBodyPreviewHeaders(h)).toEqual({
      isPreview: true,
      isTruncated: false,
      totalBytes: 524288,
      contentType: 'application/json; charset=utf-8',
    });

    const t = new Headers({
      'Content-Type': 'application/octet-stream',
      'X-Qing-Body-Truncated': '1',
      'X-Qing-Body-Total': '1048576',
    });
    expect(parseBodyPreviewHeaders(t)).toEqual({
      isPreview: false,
      isTruncated: true,
      totalBytes: 1048576,
      contentType: 'application/octet-stream',
    });
  });
});

describe('resolveFlowBodyTruncated', () => {
  it('returns false for small gzipped or multi-byte inline responses', () => {
    expect(
      resolveFlowBodyTruncated({
        flowTruncated: false,
        hasBodyFile: false,
      }),
    ).toBe(false);
  });

  it('clears memory-cap truncation when a spooled medium body is returned in full', () => {
    expect(
      resolveFlowBodyTruncated({
        flowTruncated: true,
        hasBodyFile: true,
        bodyFileCapped: false,
        previewMeta: { isPreview: false, isTruncated: false },
      }),
    ).toBe(false);
  });

  it('returns true while previewing a large spooled body and clears after full load', () => {
    expect(
      resolveFlowBodyTruncated({
        flowTruncated: true,
        hasBodyFile: true,
        bodyFileCapped: false,
        previewMeta: { isPreview: true, isTruncated: false },
      }),
    ).toBe(true);
    expect(
      resolveFlowBodyTruncated({
        flowTruncated: true,
        hasBodyFile: true,
        bodyFileCapped: false,
        previewMeta: { isPreview: false, isTruncated: false },
      }),
    ).toBe(false);
  });

  it('returns true when memory capture is truncated without a spool file', () => {
    expect(
      resolveFlowBodyTruncated({
        flowTruncated: true,
        hasBodyFile: false,
      }),
    ).toBe(true);
  });

  it('returns true when a spooled file hit the per-file cap', () => {
    expect(
      resolveFlowBodyTruncated({
        flowTruncated: false,
        hasBodyFile: true,
        bodyFileCapped: true,
        previewMeta: { isPreview: false, isTruncated: false },
      }),
    ).toBe(true);
  });

  it('returns true when the backend sets X-Qing-Body-Truncated', () => {
    expect(
      resolveFlowBodyTruncated({
        flowTruncated: false,
        hasBodyFile: false,
        previewMeta: { isPreview: false, isTruncated: true },
      }),
    ).toBe(true);
  });
});
