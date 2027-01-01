import { describe, expect, it } from 'vitest';
import {
  deepUnescapeQJson,
  detectSmartDecode,
  isQJsonNumber,
  parseQJson,
  qjsonPath,
  sortQJsonKeys,
  stringifyQJson,
} from './qjson-core';

describe('qjson-core', () => {
  it('preserves 64-bit integers losslessly without IEEE-754 rounding', () => {
    const input = '{"id":9007199254740993,"neg":-9223372036854775808,"safe":42}';
    const res = parseQJson(input);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.bigIntCount).toBe(2);
    const obj = res.value as Record<string, unknown>;
    expect(isQJsonNumber(obj.id)).toBe(true);
    expect(isQJsonNumber(obj.neg)).toBe(true);
    expect(obj.safe).toBe(42);
    expect(stringifyQJson(res.value, 0)).toBe(input);
  });

  it('strips BOM, XSSI prefixes, JSONC comments, and trailing commas', () => {
    const input = "\uFEFF)]}'\n{\n  // comment\n  \"b\": 2, /* block */\n  \"a\": 1,\n}";
    const res = parseQJson(input);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.strippedBom).toBe(true);
    expect(res.strippedXssi).toContain(")]}'");
    expect(res.tolerantFixes).toBeGreaterThanOrEqual(3);
    expect(stringifyQJson(sortQJsonKeys(res.value, 'asc'), 0)).toBe('{"a":1,"b":2}');
  });

  it('reports accurate line and column on syntax errors', () => {
    const res = parseQJson('{\n  "a": 1,\n  "b": :\n}', { tolerant: false });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.line).toBe(3);
    expect(res.col).toBeGreaterThanOrEqual(7);
  });

  it('deeply unescapes nested JSON strings', () => {
    const res = parseQJson('{"outer":"{\\"inner\\":\\"{\\\\\\"k\\\\\\":9007199254740993}\\"}"}');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const expanded = deepUnescapeQJson(res.value);
    expect(stringifyQJson(expanded, 0)).toBe('{"outer":{"inner":{"k":9007199254740993}}}');
  });

  it('builds JSONPath and detects JWT, Unix timestamps, URL, and Base64', () => {
    expect(qjsonPath('$', 'items')).toBe('$.items');
    expect(qjsonPath('$.items', 0)).toBe('$.items[0]');
    expect(qjsonPath('$', 'x-header')).toBe('$["x-header"]');

    const jwt = `${btoa('{"alg":"HS256"}').replace(/=+$/, '')}.${btoa('{"sub":"u1"}').replace(/=+$/, '')}.sig`;
    expect(detectSmartDecode(jwt)?.kind).toBe('jwt');
    expect(detectSmartDecode(1700000000)?.kind).toBe('timestamp');
    expect(detectSmartDecode('hello%20world')?.decoded).toBe('hello world');
    expect(detectSmartDecode(btoa('hello world!'))?.decoded).toBe('hello world!');
  });
});
