import { describe, expect, it } from 'vitest';
import { tokenizeUrl, URL_TOKEN_COLORS } from './url-highlight';

describe('tokenizeUrl', () => {
  it('returns empty array for empty input', () => {
    expect(tokenizeUrl('')).toEqual([]);
  });

  it('splits a full URL into scheme, authority, port, path, query, and hash tokens', () => {
    const raw = 'https://api.example.com:8443/v1/users?id=42&sort=asc#top';
    const tokens = tokenizeUrl(raw);
    expect(tokens.map((t) => t.text).join('')).toBe(raw);
    expect(tokens).toEqual([
      { kind: 'scheme', text: 'https' },
      { kind: 'sep', text: '://' },
      { kind: 'host', text: 'api.example.com' },
      { kind: 'sep', text: ':' },
      { kind: 'port', text: '8443' },
      { kind: 'path', text: '/v1/users' },
      { kind: 'sep', text: '?' },
      { kind: 'queryKey', text: 'id' },
      { kind: 'queryEq', text: '=' },
      { kind: 'queryVal', text: '42' },
      { kind: 'sep', text: '&' },
      { kind: 'queryKey', text: 'sort' },
      { kind: 'queryEq', text: '=' },
      { kind: 'queryVal', text: 'asc' },
      { kind: 'hash', text: '#top' },
    ]);
  });

  it('handles IPv6 literal hosts, ports, and userinfo', () => {
    const raw = 'http://user:pw@[::1]:8080/health';
    const tokens = tokenizeUrl(raw);
    expect(tokens.map((t) => t.text).join('')).toBe(raw);
    expect(tokens).toContainEqual({ kind: 'host', text: '[::1]' });
    expect(tokens).toContainEqual({ kind: 'port', text: '8080' });
    expect(tokens).toContainEqual({ kind: 'path', text: '/health' });
  });

  it('splits query parameters only on the first equals sign and keeps valueless keys', () => {
    const raw = 'https://example.com/cb?flag&empty=&token=abc==';
    const tokens = tokenizeUrl(raw);
    expect(tokens.map((t) => t.text).join('')).toBe(raw);
    expect(tokens).toEqual([
      { kind: 'scheme', text: 'https' },
      { kind: 'sep', text: '://' },
      { kind: 'host', text: 'example.com' },
      { kind: 'path', text: '/cb' },
      { kind: 'sep', text: '?' },
      { kind: 'queryKey', text: 'flag' },
      { kind: 'sep', text: '&' },
      { kind: 'queryKey', text: 'empty' },
      { kind: 'queryEq', text: '=' },
      { kind: 'sep', text: '&' },
      { kind: 'queryKey', text: 'token' },
      { kind: 'queryEq', text: '=' },
      { kind: 'queryVal', text: 'abc==' },
    ]);
  });

  it('handles schemeless hosts, relative paths, and opaque URLs without throwing', () => {
    const schemeless = 'example.com:443/api/ping?x=1';
    expect(tokenizeUrl(schemeless)).toEqual([
      { kind: 'host', text: 'example.com' },
      { kind: 'sep', text: ':' },
      { kind: 'port', text: '443' },
      { kind: 'path', text: '/api/ping' },
      { kind: 'sep', text: '?' },
      { kind: 'queryKey', text: 'x' },
      { kind: 'queryEq', text: '=' },
      { kind: 'queryVal', text: '1' },
    ]);

    const relative = '/v2/items?limit=10#list';
    expect(tokenizeUrl(relative)).toEqual([
      { kind: 'path', text: '/v2/items' },
      { kind: 'sep', text: '?' },
      { kind: 'queryKey', text: 'limit' },
      { kind: 'queryEq', text: '=' },
      { kind: 'queryVal', text: '10' },
      { kind: 'hash', text: '#list' },
    ]);

    const mailto = 'mailto:dev@example.com';
    expect(tokenizeUrl(mailto).map((t) => t.text).join('')).toBe(mailto);
    expect(tokenizeUrl(mailto)[0]).toEqual({ kind: 'scheme', text: 'mailto' });
  });

  it('preserves whitespace and exposes --hl-* color tokens for every kind', () => {
    const raw = '  https://example.com/a  ';
    expect(tokenizeUrl(raw).map((t) => t.text).join('')).toBe(raw);
    for (const token of tokenizeUrl('https://a.com:80/p?k=v#h')) {
      expect(URL_TOKEN_COLORS[token.kind]).toContain('--hl-');
    }
  });
});
