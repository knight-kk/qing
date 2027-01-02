import { describe, expect, it } from 'vitest';
import {
  buildFormBody,
  buildQueryUrl,
  buildResolveAction,
  clearPendingPartReplacement,
  computeCountdown,
  createDraftFromPending,
  editorLangForBody,
  filterPendingByPhase,
  folderOfBreakpoint,
  formatByteSize,
  formatMatchCondition,
  isDraftDirty,
  isExtendCapped,
  moveItemWithinFolder,
  normalizeBreakpointItem,
  normalizeBreakpointStore,
  parseBreakpointImport,
  parseBreakpointPrefill,
  parseFormBody,
  parseQueryUrl,
  patchPendingPart,
  shouldDraftSyncBody,
  togglePhaseKeepingOne,
  withDraftBody,
  type BreakpointItem,
  type PendingBreakpoint,
} from './breakpoint-utils';

function makePending(overrides: Partial<PendingBreakpoint> = {}): PendingBreakpoint {
  return {
    id: 'bp-1',
    seq: 1,
    flowId: 'flow-1',
    phase: 'request',
    ruleId: 'r-1',
    ruleName: 'Auth Intercept',
    method: 'POST',
    url: 'https://api.example.com/v1/login?a=1&b=2',
    host: 'api.example.com',
    reqHeaders: [['Content-Type', 'application/json']],
    reqBody: '{"ok":true}',
    reqBodyType: 'json',
    reqBodySize: 11,
    reqBodyKind: 'json',
    reqBodyInline: true,
    createdMs: 1_000_000,
    deadlineMs: 1_060_000,
    timeoutSec: 60,
    ...overrides,
  };
}

describe('breakpoint-utils rule normalization', () => {
  it('normalizes ANY method to empty string and preserves legacy filter', () => {
    const item = normalizeBreakpointItem({
      id: 'b1',
      name: '  Login  ',
      method: 'ANY',
      urlPattern: '  *api.example.com/*  ',
      filter: 'host == "example.com"',
      onRequest: true,
      onResponse: false,
      folder: 'Auth//Sub/',
    });
    expect(item.name).toBe('Login');
    expect(item.method).toBe('');
    expect(item.urlPattern).toBe('*api.example.com/*');
    expect(item.filter).toBe('host == "example.com"');
    expect(item.folder).toBe('Auth/Sub');
    expect(item.enabled).toBe(true);
  });

  it('normalizes store and ensures ancestor folders', () => {
    const store = normalizeBreakpointStore({
      enabled: true,
      folders: ['Team/Backend'],
      items: [{ id: '1', name: 'A', enabled: false, method: 'get', urlPattern: '*', onRequest: true, onResponse: false }],
    });
    expect(store.enabled).toBe(true);
    expect(store.folders).toEqual(['Team', 'Team/Backend']);
    expect(store.items[0].method).toBe('GET');
    expect(store.items[0].enabled).toBe(false);
  });

  it('falls back to root when folder does not exist in store', () => {
    const item = normalizeBreakpointItem({ id: '1', folder: 'Missing/Folder', onRequest: true, onResponse: false });
    expect(folderOfBreakpoint(item, ['Other'])).toBe('');
    expect(folderOfBreakpoint(item, ['Missing', 'Missing/Folder'])).toBe('Missing/Folder');
  });

  it('enforces at least one phase checked when toggling', () => {
    expect(togglePhaseKeepingOne({ onRequest: true, onResponse: false }, 'request', false)).toEqual({
      ok: false,
      onRequest: true,
      onResponse: false,
    });
    expect(togglePhaseKeepingOne({ onRequest: false, onResponse: true }, 'response', false)).toEqual({
      ok: false,
      onRequest: false,
      onResponse: true,
    });
    expect(togglePhaseKeepingOne({ onRequest: true, onResponse: true }, 'request', false)).toEqual({
      ok: true,
      onRequest: false,
      onResponse: true,
    });
    expect(togglePhaseKeepingOne({ onRequest: true, onResponse: false }, 'response', true)).toEqual({
      ok: true,
      onRequest: true,
      onResponse: true,
    });
  });

  it('formats match condition prioritizing legacy filter', () => {
    expect(
      formatMatchCondition({ method: 'POST', urlPattern: '*foo*', filter: '' }, 'ANY', '*'),
    ).toEqual({ isFilter: false, method: 'POST', text: '*foo*' });
    expect(
      formatMatchCondition({ method: 'POST', urlPattern: '*foo*', filter: 'status >= 400' }, 'ANY', '*'),
    ).toEqual({ isFilter: true, method: 'ANY', text: 'status >= 400' });
  });

  it('moves items only within the same folder', () => {
    const items: BreakpointItem[] = [
      normalizeBreakpointItem({ id: '1', name: 'R1', folder: 'A', onRequest: true, onResponse: false }),
      normalizeBreakpointItem({ id: '2', name: 'R2', folder: 'B', onRequest: true, onResponse: false }),
      normalizeBreakpointItem({ id: '3', name: 'R3', folder: 'A', onRequest: true, onResponse: false }),
    ];
    const moved = moveItemWithinFolder(items, '1', 1, ['A', 'B']);
    expect(moved.map((x) => x.id)).toEqual(['3', '2', '1']);
  });
});

describe('breakpoint-utils countdown & extend', () => {
  it('computes normal, warn (<=10s), and expired states', () => {
    expect(computeCountdown(1_060_000, 1_000_000)).toEqual({ leftSec: 60, state: 'normal', expired: false });
    expect(computeCountdown(1_010_000, 1_000_000)).toEqual({ leftSec: 10, state: 'warn', expired: false });
    expect(computeCountdown(1_000_000, 1_000_001)).toEqual({ leftSec: 0, state: 'expired', expired: true });
  });

  it('detects 5-minute extend cap anchored on createdMs + timeoutSec', () => {
    const p = makePending({ createdMs: 1_000_000, timeoutSec: 60, deadlineMs: 1_060_000 });
    expect(isExtendCapped(p)).toBe(false);
    expect(isExtendCapped({ ...p, deadlineMs: 1_060_000 + 300_000 })).toBe(true);
  });
});

describe('breakpoint-utils draft, dirty tracking & serialization', () => {
  it('filters pending items strictly by phase', () => {
    const req = makePending({ id: 'r1', phase: 'request' });
    const resp = makePending({ id: 's1', phase: 'response' });
    expect(filterPendingByPhase([req, resp], 'request').map((x) => x.id)).toEqual(['r1']);
    expect(filterPendingByPhase([req, resp], 'response').map((x) => x.id)).toEqual(['s1']);
  });

  it('tracks dirty state accurately across fields and replacements', () => {
    const p = makePending();
    const d = createDraftFromPending(p);
    expect(isDraftDirty(p, d)).toBe(false);

    const dUrl = { ...d, url: 'https://api.example.com/v2/login' };
    expect(isDraftDirty(p, dUrl)).toBe(true);

    const dBody = withDraftBody(d, '{"ok":false}');
    expect(dBody.bodyDirty).toBe(true);
    expect(isDraftDirty(p, dBody)).toBe(true);

    const dBack = withDraftBody(dBody, '{"ok":true}');
    expect(dBack.bodyDirty).toBe(false);
    expect(isDraftDirty(p, dBack)).toBe(false);

    expect(isDraftDirty({ ...p, reqHasReplacement: true }, d)).toBe(true);
  });

  it('builds minimal resolve payload for resume, noEdits, draftOnly, and abort', () => {
    const p = makePending();
    const d = withDraftBody({ ...createDraftFromPending(p), url: 'https://api.example.com/new' }, '{"x":1}');

    expect(buildResolveAction('abort', p, d)).toEqual({ action: 'abort' });
    expect(buildResolveAction('resume', p, d, { applyEdits: false })).toEqual({
      action: 'resume',
      noEdits: true,
    });
    expect(buildResolveAction('resume', p, d, { draftOnly: true })).toEqual({
      action: 'resume',
      draftOnly: true,
      url: 'https://api.example.com/new',
      reqBody: '{"x":1}',
    });
  });

  it('builds response resolve payload when phase is response', () => {
    const p = makePending({
      phase: 'response',
      statusCode: 200,
      statusText: 'OK',
      respHeaders: [['X-A', '1']],
      respBody: 'hello',
      respBodyInline: true,
      respBodySize: 5,
    });
    const d = withDraftBody({ ...createDraftFromPending(p), statusCode: 403 }, 'denied');
    expect(buildResolveAction('resume', p, d)).toEqual({
      action: 'resume',
      statusCode: 403,
      respBody: 'denied',
    });
  });

  it('caps draft sync body threshold at 64KB', () => {
    expect(shouldDraftSyncBody('x'.repeat(65_536))).toBe(true);
    expect(shouldDraftSyncBody('x'.repeat(65_537))).toBe(false);
  });
});

describe('breakpoint-utils query, form, multipart & import helpers', () => {
  it('round-trips query URL and form body pairs', () => {
    const parsed = parseQueryUrl('https://a.test/path?foo=1&bar=hello%20world');
    expect(parsed.base).toBe('https://a.test/path');
    expect(parsed.pairs).toEqual([
      ['foo', '1'],
      ['bar', 'hello world'],
    ]);
    expect(buildQueryUrl(parsed.base, parsed.pairs)).toBe(
      'https://a.test/path?foo=1&bar=hello%20world',
    );

    const form = parseFormBody('k1=v+1&k2=a%26b');
    expect(form).toEqual([
      ['k1', 'v 1'],
      ['k2', 'a&b'],
    ]);
    expect(buildFormBody(form)).toBe('k1=v%201&k2=a%26b');
  });

  it('patches and clears multipart part replacements', () => {
    const p = makePending({
      reqBodyKind: 'multipart',
      reqParts: [
        { index: 0, name: 'avatar', filename: 'a.png', size: 100, origSize: 100, isImage: true },
        { index: 1, name: 'note', size: 20, origSize: 20, isText: true },
      ],
    });
    const patched = patchPendingPart(p, {
      index: 0,
      size: 250,
      replaced: true,
      replacedSize: 250,
      replacedName: 'b.png',
    });
    expect(patched.reqHasReplacement).toBe(true);
    expect(patched.reqParts?.[0].replaced).toBe(true);
    expect(patched.reqParts?.[0].replacedName).toBe('b.png');
    expect(patched.reqParts?.[0].size).toBe(250);

    const reverted = clearPendingPartReplacement(patched, 0);
    expect(reverted.reqHasReplacement).toBe(false);
    expect(reverted.reqParts?.[0].replaced).toBe(false);
    expect(reverted.reqParts?.[0].size).toBe(100);
  });

  it('parses prefill signal respecting 5s TTL and kind guard', () => {
    const now = 10_000;
    expect(
      parseBreakpointPrefill(JSON.stringify({ kind: 'breakpoint', value: '*api*', ts: now - 1000 }), now),
    ).toBe('*api*');
    expect(
      parseBreakpointPrefill(JSON.stringify({ kind: 'breakpoint', value: '*api*', ts: now - 6000 }), now),
    ).toBe('');
    expect(
      parseBreakpointPrefill(JSON.stringify({ kind: 'rewrite', value: '*api*', ts: now }), now),
    ).toBe('');
  });

  it('imports breakpoint JSON with folder planning and unique names', () => {
    const existing = [
      normalizeBreakpointItem({ id: '1', name: 'RuleA', onRequest: true, onResponse: false }),
    ];
    const res = parseBreakpointImport(
      {
        _type: 'qing-breakpoints',
        folders: ['Imported'],
        items: [{ name: 'RuleA', urlPattern: '*x*', onResponse: true, folder: 'Imported' }],
      },
      [],
      existing,
      'Unnamed',
    );
    expect(res.ok).toBe(true);
    expect(res.addedCount).toBe(1);
    expect(res.folders).toContain('Imported');
    expect(res.addedItems[0].name).toBe('RuleA (2)');
    expect(res.addedItems[0].onResponse).toBe(true);
  });

  it('formats byte sizes and maps editor languages', () => {
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(2048)).toBe('2.0 KB');
    expect(formatByteSize(2 * 1024 * 1024)).toBe('2.0 MB');
    expect(editorLangForBody('json', '')).toBe('json');
    expect(editorLangForBody('text', 'text/html; charset=utf-8')).toBe('html');
    expect(editorLangForBody('text', 'application/xml')).toBe('xml');
  });
});
