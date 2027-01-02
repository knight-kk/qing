import { describe, expect, it } from 'vitest';
import {
  buildMirrorExportPayload,
  createBlankMirrorRule,
  isTargetRelatedErrorMessage,
  mirrorMatchRule,
  mirrorRuleFolderOf,
  normalizeMirrorRule,
  normalizeMirrorStrategy,
  parseMirrorPrefill,
  planMirrorImport,
  validateMirrorDraft,
} from './mirror-api';

describe('mirror-api normalization', () => {
  it('defaults headerHost and sni to mirror and locks certCN to preserve', () => {
    const r = normalizeMirrorRule({
      id: 'm1',
      filter: '~d api.example.com',
      target: 'http://127.0.0.1:8080',
      headerHost: 'unknown' as never,
      sni: '',
      certCN: 'mirror',
    });
    expect(r.kind).toBe('mirror');
    expect(r.headerHost).toBe('mirror');
    expect(r.sni).toBe('mirror');
    expect(r.certCN).toBe('preserve');
    expect(r.enabled).toBe(true);
  });

  it('accepts valid mirror strategies (mirror | connect | preserve)', () => {
    expect(normalizeMirrorStrategy('mirror')).toBe('mirror');
    expect(normalizeMirrorStrategy('CONNECT')).toBe('connect');
    expect(normalizeMirrorStrategy(' preserve ')).toBe('preserve');
    expect(normalizeMirrorStrategy('invalid')).toBe('mirror');
  });

  it('forces certCN=preserve on blank rules', () => {
    const r = createBlankMirrorRule('dev/local', '~d test.local');
    expect(r.kind).toBe('mirror');
    expect(r.folder).toBe('dev/local');
    expect(r.filter).toBe('~d test.local');
    expect(r.certCN).toBe('preserve');
    expect(r.headerHost).toBe('mirror');
    expect(r.sni).toBe('mirror');
  });

  it('falls back to root when folder does not exist', () => {
    const r = normalizeMirrorRule({ folder: 'ghost/sub', filter: '~d a.com', target: 'http://b.com' });
    expect(mirrorRuleFolderOf(r, ['dev', 'prod'])).toBe('');
    expect(mirrorRuleFolderOf(r, ['ghost', 'ghost/sub'])).toBe('ghost/sub');
  });
});

describe('mirror-api validation (independent error slots)', () => {
  it('separates filter and target errors when both are empty', () => {
    const res = validateMirrorDraft({ filter: '  ', target: '' });
    expect(res.ok).toBe(false);
    expect(res.filterErrKey).toBe('mr.fill_filter');
    expect(res.targetErrKey).toBe('mr.fill_target');
  });

  it('reports target error ONLY in targetErrKey when filter is valid', () => {
    const emptyTarget = validateMirrorDraft({ filter: '~d a.com', target: '   ' });
    expect(emptyTarget.ok).toBe(false);
    expect(emptyTarget.filterErrKey).toBe('');
    expect(emptyTarget.targetErrKey).toBe('mr.fill_target');

    const badTarget = validateMirrorDraft({ filter: '~d a.com', target: 'ftp://example.com' });
    expect(badTarget.ok).toBe(false);
    expect(badTarget.filterErrKey).toBe('');
    expect(badTarget.targetErrKey).toBe('mr.target_http');
  });

  it('reports filter error ONLY in filterErrKey when target is valid', () => {
    const res = validateMirrorDraft({ filter: '', target: 'https://staging.example.com:8443' });
    expect(res.ok).toBe(false);
    expect(res.filterErrKey).toBe('mr.fill_filter');
    expect(res.targetErrKey).toBe('');
  });

  it('passes valid filter and http/https target URL', () => {
    expect(validateMirrorDraft({ filter: '~d a.com', target: 'http://127.0.0.1:9000' })).toEqual({
      ok: true,
      filterErrKey: '',
      targetErrKey: '',
    });
    expect(validateMirrorDraft({ filter: '~d a.com', target: 'https://mirror.local/prefix' }).ok).toBe(
      true,
    );
  });

  it('detects target-related server error messages', () => {
    expect(isTargetRelatedErrorMessage('rule #1: target must be http:// or https://')).toBe(true);
    expect(isTargetRelatedErrorMessage('rule #1: bad filter syntax')).toBe(false);
  });
});

describe('mirror-api search, import/export, and prefill', () => {
  it('matches name, filter, or target case-insensitively', () => {
    const r = normalizeMirrorRule({
      name: 'Staging API',
      filter: '~d prod.example.com',
      target: 'https://stage.internal:8443',
    });
    expect(mirrorMatchRule(r, 'staging')).toBe(true);
    expect(mirrorMatchRule(r, 'prod.example')).toBe(true);
    expect(mirrorMatchRule(r, '8443')).toBe(true);
    expect(mirrorMatchRule(r, 'nope')).toBe(false);
  });

  it('builds export payload locking kind and certCN', () => {
    const payload = buildMirrorExportPayload(
      ['a/b'],
      [normalizeMirrorRule({ id: 'm1', filter: '~d a.com', target: 'http://b.com', certCN: 'mirror' })],
    );
    expect(payload._type).toBe('qing-interceptor');
    expect(payload._version).toBe(2);
    expect(payload.kind).toBe('mirror');
    expect(payload.folders).toEqual(['a', 'a/b']);
    expect(payload.rules[0].certCN).toBe('preserve');
  });

  it('plans import skipping rules without filter and locking certCN to preserve', () => {
    const existing = [
      normalizeMirrorRule({ id: 'm1', name: 'API', filter: '~d api.com', target: 'http://1.2.3.4' }),
    ];
    const plan = planMirrorImport(
      {
        folders: ['env/stage'],
        rules: [
          { id: 'm1', name: 'API', filter: '~d api2.com', target: 'http://5.6.7.8', folder: 'env/stage', certCN: 'connect' },
          { name: 'Broken', filter: '', target: 'http://9.9.9.9' },
        ],
      },
      ['env'],
      existing,
    );
    expect(plan.skipped).toBe(1);
    expect(plan.rulesToAdd).toHaveLength(1);
    expect(plan.rulesToAdd[0].id).not.toBe('m1');
    expect(plan.rulesToAdd[0].name).toBe('API (1)');
    expect(plan.rulesToAdd[0].certCN).toBe('preserve');
    expect(plan.folders).toContain('env');
  });

  it('parses mirror prefill payloads only', () => {
    expect(parseMirrorPrefill({ kind: 'mirror', value: 'api.example.com' })).toBe('api.example.com');
    expect(parseMirrorPrefill({ kind: 'script', value: 'api.example.com' })).toBeNull();
    expect(parseMirrorPrefill('example.com')).toBe('example.com');
    expect(parseMirrorPrefill({ kind: 'mirror', value: '   ' })).toBeNull();
  });
});
