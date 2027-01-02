import { describe, expect, it } from 'vitest';
import {
  addModOp,
  applyPrefillToRule,
  batchToggleScopedMods,
  bodyTypeToEditorLang,
  buildRewriteExportPayload,
  collectScopedMods,
  createBlankModOp,
  createBlankRule,
  duplicateModOp,
  filterHasRespPredicate,
  formatJsonValueText,
  fromApiRewriteType,
  isModOpBlank,
  isSaveShortcut,
  moveModOp,
  moveRuleStep,
  normalizeBodyType,
  normalizeLoadedRule,
  parseClipboardHeaders,
  parseHeadersToRows,
  parseRedirectExclusions,
  planRewriteImport,
  removeModOp,
  reorderScopedMods,
  ruleMatchesSearch,
  ruleSnapshotKey,
  sanitizeDelayMs,
  serializeHeaderRows,
  toApiRewriteType,
  toggleModOp,
  validateAndBuildRule,
  validateAndCleanMods,
  validateJsonValueText,
} from './rewrite-ops';
import type { ModifyOp, RewriteRule } from './rewrite-types';

describe('rewrite-ops type mapping', () => {
  it('maps between UI kebab-case types and Go camelCase wire types', () => {
    expect(toApiRewriteType('replace-req')).toBe('replaceRequest');
    expect(toApiRewriteType('replace-resp')).toBe('replaceResponse');
    expect(toApiRewriteType('redirect')).toBe('redirect');
    expect(toApiRewriteType('modify-req')).toBe('modifyRequest');
    expect(toApiRewriteType('modify-resp')).toBe('modifyResponse');

    expect(fromApiRewriteType('replaceRequest')).toBe('replace-req');
    expect(fromApiRewriteType('replaceResponse')).toBe('replace-resp');
    expect(fromApiRewriteType('redirect')).toBe('redirect');
    expect(fromApiRewriteType('modifyRequest')).toBe('modify-req');
    expect(fromApiRewriteType('modifyResponse')).toBe('modify-resp');
    expect(fromApiRewriteType('unknown')).toBe('replace-resp');
  });

  it('normalizes body types and editor languages', () => {
    expect(normalizeBodyType('none')).toBe('empty');
    expect(normalizeBodyType('FILE')).toBe('file');
    expect(normalizeBodyType('dynamic')).toBe('dynamic');
    expect(normalizeBodyType('json')).toBe('json');
    expect(normalizeBodyType('xml')).toBe('xml');
    expect(normalizeBodyType('html')).toBe('html');
    expect(normalizeBodyType('plain')).toBe('text');

    expect(bodyTypeToEditorLang('dynamic')).toBe('json');
    expect(bodyTypeToEditorLang('xml')).toBe('xml');
    expect(bodyTypeToEditorLang('html')).toBe('html');
    expect(bodyTypeToEditorLang('text')).toBe('text');
  });
});

describe('rewrite-ops headers & redirect helpers', () => {
  it('parses and serializes header lines cleanly', () => {
    const rows = parseHeadersToRows('Content-Type: application/json\nX-Test: a:b\n\nEmpty');
    expect(rows).toHaveLength(3);
    expect(rows[0].name).toBe('Content-Type');
    expect(rows[0].value).toBe('application/json');
    expect(rows[1].name).toBe('X-Test');
    expect(rows[1].value).toBe('a:b');
    expect(serializeHeaderRows(rows)).toBe('Content-Type: application/json\nX-Test: a:b\nEmpty: ');
  });

  it('parses clipboard headers from JSON or raw HTTP block', () => {
    const fromJson = parseClipboardHeaders('{"X-A":"1","Set-Cookie":["a=1","b=2"]}');
    expect(fromJson.map((r) => `${r.name}=${r.value}`)).toEqual(['X-A=1', 'Set-Cookie=a=1', 'Set-Cookie=b=2']);

    const fromRaw = parseClipboardHeaders('GET /api HTTP/1.1\nHost: example.com\nAccept: */*');
    expect(fromRaw.map((r) => `${r.name}:${r.value}`)).toEqual(['Host:example.com', 'Accept:*/*']);
  });

  it('parses redirect exclusions and detects response filter predicates', () => {
    expect(parseRedirectExclusions('https://a.com/*, https://b.com/*\nhttps://c.com/*')).toEqual([
      'https://a.com/*',
      'https://b.com/*',
      'https://c.com/*',
    ]);
    expect(filterHasRespPredicate('~s 500')).toBe(true);
    expect(filterHasRespPredicate('~c json')).toBe(true);
    expect(filterHasRespPredicate('~h X-Foo: bar')).toBe(true);
    expect(filterHasRespPredicate('~h req:X-Foo: bar')).toBe(false);
    expect(filterHasRespPredicate('~m POST')).toBe(false);
  });
});

describe('rewrite-ops partial modify op CRUD / reorder / filter', () => {
  it('supports add, duplicate, toggle, move, reorder, remove, and batch toggle', () => {
    const a: ModifyOp = { ...createBlankModOp('header', 'set'), key: 'X-A', value: '1' };
    const b: ModifyOp = { ...createBlankModOp('body', 'jsonSet'), key: 'data.v', value: '2', valueType: 'number' };
    const c: ModifyOp = { ...createBlankModOp('header', 'set'), key: 'X-C', value: '3' };

    let mods = addModOp([], a);
    mods = addModOp(mods, b);
    mods = addModOp(mods, c);
    expect(mods).toHaveLength(3);

    // Move header X-A down past X-C while preserving body op slot
    const moved = moveModOp(mods, 'header', 0, 1);
    expect(moved.map((m) => m.key)).toEqual(['X-C', 'data.v', 'X-A']);

    // Reorder scoped header ops back
    const reordered = reorderScopedMods(moved, 'header', 2, 0);
    expect(reordered.map((m) => m.key)).toEqual(['X-A', 'data.v', 'X-C']);

    // Duplicate & toggle & filter
    const duped = duplicateModOp(reordered, 0);
    expect(duped).toHaveLength(4);
    expect(duped[1].key).toBe('X-A');

    const toggled = toggleModOp(duped, 1, false);
    expect(toggled[1].enabled).toBe(false);

    const scoped = collectScopedMods(toggled, 'header', 'x-a');
    expect(scoped.isFiltered).toBe(true);
    expect(scoped.visible).toHaveLength(2);
    expect(scoped.enabledVisibleCount).toBe(1);
    expect(scoped.disabledVisibleCount).toBe(1);

    const batch = batchToggleScopedMods(toggled, 'header', false, 'x-a');
    expect(batch.changed).toBe(1);
    expect(batch.mods[0].enabled).toBe(false);
    expect(batch.mods[3].enabled).toBe(true);

    const removed = removeModOp(batch.mods, 1);
    expect(removed).toHaveLength(3);
  });

  it('validates and cleans modify ops, ignoring blank placeholders', () => {
    expect(isModOpBlank(createBlankModOp('header', 'set'))).toBe(true);
    const badNum = validateAndCleanMods(
      [{ scope: 'body', action: 'jsonSet', key: 'a.b', value: 'not-a-num', valueType: 'number' }],
      'modify-resp',
    );
    expect(badNum.ok).toBe(false);
    expect(badNum.errorKey).toBe('re.val_bad_num');

    const badJson = validateAndCleanMods(
      [{ scope: 'body', action: 'jsonSet', key: 'a.b', value: '{bad', valueType: 'json' }],
      'modify-resp',
    );
    expect(badJson.ok).toBe(false);
    expect(badJson.errorKey).toBe('re.val_bad_json');

    const okRes = validateAndCleanMods(
      [
        createBlankModOp('header', 'set'),
        { scope: 'query', action: 'set', key: 'foo', value: 'bar', enabled: true },
        {
          scope: 'header',
          action: 'replace',
          key: 'User-Agent',
          pattern: 'Old',
          replace: 'New',
          regex: true,
          caseSensitive: true,
        },
        { scope: 'body', action: 'jsonSet', key: 'ok', value: 'true', valueType: 'null', createMissing: false },
      ],
      'modify-req',
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.mods).toHaveLength(3);
    expect(okRes.mods[2].value).toBe('');
    expect(okRes.mods[2].createMissing).toBe(false);
  });

  it('validates and formats JSON values', () => {
    expect(validateJsonValueText('').empty).toBe(true);
    expect(validateJsonValueText('{"a":1}').ok).toBe(true);
    expect(validateJsonValueText('{a:1}').ok).toBe(false);

    expect(formatJsonValueText('{"a":1}', false).text).toBe('{\n  "a": 1\n}');
    expect(formatJsonValueText('{\n  "a": 1\n}', true).text).toBe('{"a":1}');
  });
});

describe('rewrite-ops rules, prefill, dirty snapshot, import/export', () => {
  it('applies prefill and produces valid API payloads for all 5 types', () => {
    const base = createBlankRule('replace-resp', 'Mocks');
    const filled = applyPrefillToRule(base, {
      name: 'Mock User',
      urlPattern: 'https://api.example.com/user',
      statusValue: '200',
      bodyValue: '{"id":1}',
      bodyType: 'json',
      directResponse: true,
      delayMs: 120,
      passThrough: false,
    });
    expect(filled.statusOn).toBe(true);
    expect(filled.bodyOn).toBe(true);
    expect(filled.delayMs).toBe(120);

    const built = validateAndBuildRule(filled);
    expect(built.ok).toBe(true);
    expect(built.rule?.type).toBe('replaceResponse');
    expect(built.rule?.directResponse).toBe(true);
    expect(built.rule?.delayMs).toBe(120);

    const redirBad = validateAndBuildRule(createBlankRule('redirect'));
    expect(redirBad.ok).toBe(false);

    const redirOk = validateAndBuildRule({
      ...createBlankRule('redirect'),
      urlPattern: 'https://a.com/*',
      redirectTo: 'https://b.com/*',
      preserveHost: true,
    });
    expect(redirOk.ok).toBe(true);
    expect(redirOk.rule?.preserveHost).toBe(true);
  });

  it('tracks dirty state via deterministic snapshots and clamps delayMs', () => {
    const r = normalizeLoadedRule({ id: 'r1', enabled: true, type: 'replaceResponse', name: 'A' });
    const k1 = ruleSnapshotKey(r);
    const k2 = ruleSnapshotKey({ ...r, delayMs: 0 });
    expect(k1).toBe(k2);
    expect(ruleSnapshotKey({ ...r, name: 'B' })).not.toBe(k1);
    expect(sanitizeDelayMs(-50)).toBe(0);
    expect(sanitizeDelayMs(999999)).toBe(60000);
    expect(isSaveShortcut({ key: 's', ctrlKey: true })).toBe(true);
    expect(isSaveShortcut({ key: 's', metaKey: true, altKey: true })).toBe(false);
  });

  it('searches, reorders within folder, and exports/imports with mutex enforcement', () => {
    const rules: RewriteRule[] = [
      normalizeLoadedRule({ id: '1', enabled: true, folder: 'Env', name: 'Prod', urlPattern: 'prod.api' }),
      normalizeLoadedRule({ id: '2', enabled: true, folder: 'Other', name: 'Log', remark: 'debug trace' }),
      normalizeLoadedRule({ id: '3', enabled: false, folder: 'Env', name: 'Stage', urlPattern: 'stage.api' }),
    ];
    expect(ruleMatchesSearch(rules[1], 'trace')).toBe(true);
    expect(ruleMatchesSearch(rules[0], 'stage')).toBe(false);

    const moved = moveRuleStep(rules, ['Env', 'Other'], '1', 1);
    expect(moved.map((r) => r.id)).toEqual(['3', '2', '1']);

    const exported = buildRewriteExportPayload({
      enabled: true,
      folders: ['Env', 'Other'],
      mutexFolders: ['Env'],
      rules,
      selectedFolders: ['Env'],
    });
    expect(exported.items.map((r) => r.id)).toEqual(['1', '3']);
    expect(exported.mutexFolders).toEqual(['Env']);

    const imported = planRewriteImport({
      raw: {
        _type: 'qing-rewrite',
        folders: ['Env'],
        mutexFolders: ['Env'],
        items: [
          { id: 'x1', enabled: true, folder: 'Env', name: 'A' },
          { id: 'x2', enabled: true, folder: 'Env', name: 'B' },
        ],
      },
      existingFolders: ['Env'],
      existingMutexFolders: [],
      existingRules: [],
    });
    expect(imported.ok).toBe(true);
    expect(imported.addedCount).toBe(2);
    expect(imported.mutexFolders).toHaveLength(1);
    const enabledInImported = imported.rules.filter((r) => r.enabled).length;
    expect(enabledInImported).toBe(1);
  });
});
