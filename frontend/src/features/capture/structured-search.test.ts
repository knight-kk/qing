import { describe, expect, it } from 'vitest';
import type { FlowSummary } from '../../lib/flow-filter';
import {
  FIND_FIELDS,
  FIND_MAX_RULES,
  FIND_OPS,
  bodyOpaqueForSearch,
  buildServerSearchPath,
  createEmptyServerSearchState,
  createSearchRule,
  deserializeSearchRulesFromWire,
  formatSearchProgress,
  mapServerOp,
  matchSearchRule,
  matchesSearchRules,
  serializeSearchRulesToWire,
  stripLargeBase64,
  unEscapeUnicode,
} from './structured-search';

const sampleFlow: FlowSummary = {
  id: '101',
  method: 'POST',
  scheme: 'https',
  host: 'api.example.com',
  path: '/v2/orders/create',
  url: 'https://api.example.com/v2/orders/create',
  statusCode: 201,
  serverIP: '10.0.0.5',
  serverPort: 443,
  clientIP: '192.168.1.9',
  clientPort: 54321,
  reqContentType: 'application/json',
  respContentType: 'application/json',
  reqHeaders: [['X-Custom', 'AlphaBeta']],
  respHeaders: [['Content-Type', 'application/json']],
  reqBody: '{"greeting":"\\u4f60\\u597d","note":"hello world"}',
  respBody: '{"id":123,"status":"created"}',
  highlight: 'green',
  remark: 'checkout test',
  interceptors: ['rewrite'],
  notes: ['slow response warning'],
};

describe('structured-search 16 fields × 10 ops × AND/OR × deep', () => {
  it('defines 16 fields, 10 operators, and max 10 rules', () => {
    expect(FIND_FIELDS).toHaveLength(16);
    expect(FIND_OPS).toHaveLength(10);
    expect(FIND_MAX_RULES).toBe(10);
  });

  it('matches all 10 operators including negate, wildcard, regex, and case sensitivity', () => {
    expect(matchSearchRule(sampleFlow, createSearchRule({ field: 'url', op: 'contains', value: '/v2/orders' }))).toBe(true);
    expect(matchSearchRule(sampleFlow, createSearchRule({ field: 'url', op: 'ncontains', value: '/admin' }))).toBe(true);
    expect(matchSearchRule(sampleFlow, createSearchRule({ field: 'status', op: 'eq', value: '201' }))).toBe(true);
    expect(matchSearchRule(sampleFlow, createSearchRule({ field: 'status', op: 'neq', value: '404' }))).toBe(true);
    expect(matchSearchRule(sampleFlow, createSearchRule({ field: 'url', op: 'startsWith', value: 'https://' }))).toBe(true);
    expect(matchSearchRule(sampleFlow, createSearchRule({ field: 'url', op: 'endsWith', value: '/create' }))).toBe(true);
    expect(matchSearchRule(sampleFlow, createSearchRule({ field: 'server', op: 'wildcard', value: '10.0.0.*:443' }))).toBe(true);
    expect(matchSearchRule(sampleFlow, createSearchRule({ field: 'server', op: 'nwildcard', value: '192.168.*' }))).toBe(true);
    expect(matchSearchRule(sampleFlow, createSearchRule({ field: 'reqHeader', op: 'regex', value: 'Alpha[A-Z]+' , cs: true }))).toBe(true);
    expect(matchSearchRule(sampleFlow, createSearchRule({ field: 'reqHeader', op: 'regex', value: 'alphabeta', cs: true }))).toBe(false);
    expect(matchSearchRule(sampleFlow, createSearchRule({ field: 'reqHeader', op: 'nregex', value: '^missing' }))).toBe(true);
  });

  it('supports deep unicode unescape and ignores opaque binary / large base64 runs', () => {
    expect(unEscapeUnicode('\\u0048\\u0065\\u006c\\u006c\\u006f')).toBe('Hello');
    const uFlow = { ...sampleFlow, reqBody: '{"msg":"\\u0048\\u0065\\u006c\\u006c\\u006f"}' };
    expect(matchSearchRule(uFlow, createSearchRule({ field: 'reqBody', op: 'contains', value: 'Hello', deep: true }))).toBe(true);
    expect(matchSearchRule(uFlow, createSearchRule({ field: 'reqBody', op: 'contains', value: 'Hello', deep: false }))).toBe(false);

    expect(bodyOpaqueForSearch('binary', 'image/png')).toBe(true);
    expect(bodyOpaqueForSearch('{"ok":true}', 'application/json')).toBe(false);

    const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    expect(stripLargeBase64(`{"img":"${b64}","k":"v"}`)).toBe('{"img":"","k":"v"}');
    // Monotonous repeated letters must NOT be stripped
    expect(stripLargeBase64('A'.repeat(100))).toBe('A'.repeat(100));
  });

  it('combines rules with global AND/OR and server hit set', () => {
    const r1 = createSearchRule({ field: 'method', op: 'contains', value: ['POST'] });
    const r2 = createSearchRule({ field: 'status', op: 'contains', value: ['500'] });
    expect(matchesSearchRules(sampleFlow, [r1, r2], false)).toBe(false);
    expect(matchesSearchRules(sampleFlow, [r1, r2], true)).toBe(true);

    const srvHit = new Set(['101']);
    const rBody = createSearchRule({ field: 'respBody', op: 'contains', value: 'created' });
    expect(matchesSearchRules(sampleFlow, [rBody], false, srvHit, (r) => r.field === 'respBody')).toBe(true);
    expect(matchesSearchRules(sampleFlow, [rBody], false, new Set(), (r) => r.field === 'respBody')).toBe(false);
  });

  it('maps server ops, builds search URL, formats progress, and round-trips RQ wire format', () => {
    expect(mapServerOp('nregex')).toEqual({ op: 'regex', negate: true });
    expect(mapServerOp('startsWith')).toEqual({ op: 'startsWith', negate: false });

    const p = buildServerSearchPath('/api/flows/search', 'tok', 'reqHeader', 'contains', false, true, true, {
      cursor: 100,
      chunk: 1500,
      ids: ['1', '2'],
    });
    expect(p).toContain('q=tok');
    expect(p).toContain('fields=reqHeader');
    expect(p).toContain('cs=1');
    expect(p).toContain('deep=1');
    expect(p).toContain('cursor=100');
    expect(p).toContain('ids=1%2C2');

    const sf = createEmptyServerSearchState();
    sf.ids = new Set(['1', '2']);
    sf.scanned = 50;
    sf.totalFlows = 100;
    sf.pending = true;
    const prog = formatSearchProgress(sf, true);
    expect(prog.visible).toBe(true);
    expect(prog.hits).toBe(2);

    const rules = [
      createSearchRule({ field: 'url', op: 'wildcard', value: '*api*', cs: true, deep: false }),
      createSearchRule({ field: 'method', op: 'ncontains', value: ['DELETE', 'TRACE'] }),
    ];
    const wire = serializeSearchRulesToWire('MyFilter', rules, true);
    expect(wire.options.logic).toBe(1);
    const back = deserializeSearchRulesFromWire(wire);
    expect(back.orMode).toBe(true);
    expect(back.rules).toHaveLength(2);
    expect(back.rules[0].field).toBe('url');
    expect(back.rules[0].op).toBe('wildcard');
    expect(back.rules[1].value).toEqual(['DELETE', 'TRACE']);
  });
});
