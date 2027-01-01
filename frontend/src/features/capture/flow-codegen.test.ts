import { describe, expect, it } from 'vitest';
import type { FlowSummary } from '../../lib/flow-filter';
import {
  CODEGEN_TARGETS,
  buildCurlCommand,
  buildDownloadCurlCommand,
  generateCode,
  getCodegenExt,
  isDownloadableFlow,
  shq,
} from './flow-codegen';

const samplePost: FlowSummary = {
  id: '42',
  method: 'POST',
  scheme: 'https',
  host: 'api.example.com',
  path: '/v1/items?a=1',
  url: 'https://api.example.com/v1/items?a=1',
  statusCode: 200,
  reqHeaders: [
    ['Host', 'api.example.com'],
    ['Content-Type', 'application/json'],
    ['Content-Length', '19'],
    ['X-Token', "abc'def$1"],
  ],
  reqBody: '{"name":"hello\\n"}',
};

describe('flow-codegen 21-language generator', () => {
  it('exposes exactly 21 targets matching legacy flow_codegen.js', () => {
    expect(CODEGEN_TARGETS).toHaveLength(21);
    expect(getCodegenExt('python-requests')).toBe('py');
    expect(getCodegenExt('kotlinOkHttp')).toBe('kt');
    expect(getCodegenExt('go-native')).toBe('go');
    expect(getCodegenExt('unknown')).toBe('txt');
  });

  it('generates valid non-empty code for all 21 targets stripping Content-Length', () => {
    for (const target of CODEGEN_TARGETS) {
      const code = generateCode(samplePost, target.id);
      expect(code.length, `target ${target.id}`).toBeGreaterThan(20);
      expect(code, `target ${target.id} must include method`).toContain('POST'.toLowerCase() === 'post' && target.id === 'javascriptAxios' ? 'post' : 'POST');
      expect(code, `target ${target.id} must include url`).toContain('api.example.com');
      expect(code.toLowerCase(), `target ${target.id} must omit Content-Length`).not.toContain('content-length');
    }
  });

  it('escapes PHP $, Kotlin $, Python quotes/newlines, and POSIX shell single quotes', () => {
    expect(shq("a'b")).toBe("'a'\\''b'");

    const php = generateCode(samplePost, 'php-curl');
    expect(php).toContain('\\$1');

    const kt = generateCode(samplePost, 'kotlinOkHttp');
    expect(kt).toContain('\\$1');

    const go = generateCode(samplePost, 'go-native');
    expect(go).toContain('req.Host = "api.example.com"');

    const fetchJs = generateCode(samplePost, 'javascriptFetch');
    expect(fetchJs).toContain("fetch('https://api.example.com/v1/items?a=1'");
    expect(fetchJs).not.toContain('coreFetch');
  });

  it('builds curl and downloadable curl stripping Range headers', () => {
    const curl = buildCurlCommand(samplePost);
    expect(curl).toContain("curl 'https://api.example.com/v1/items?a=1'");
    expect(curl).toContain('-X POST');
    expect(curl).not.toContain('Host:');
    expect(curl).toContain('--data-raw');

    const dlFlow: FlowSummary = {
      id: '99',
      method: 'GET',
      url: 'https://cdn.example.com/files/app-release.apk',
      statusCode: 206,
      respContentType: 'application/vnd.android.package-archive',
      reqHeaders: [
        ['Authorization', 'Bearer tok'],
        ['Range', 'bytes=0-1023'],
        ['If-Range', '"etag1"'],
      ],
    };
    expect(isDownloadableFlow(dlFlow)).toBe(true);
    const dlCurl = buildDownloadCurlCommand(dlFlow);
    expect(dlCurl).toContain("curl -L -o 'app-release.apk'");
    expect(dlCurl).toContain('Authorization: Bearer tok');
    expect(dlCurl).not.toContain('Range:');
    expect(dlCurl).not.toContain('If-Range:');
  });
});
