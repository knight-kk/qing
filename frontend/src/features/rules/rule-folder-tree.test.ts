import { describe, expect, it, beforeEach } from 'vitest';
import {
  norm,
  validateSegment,
  parent,
  base,
  depth,
  join,
  ancestors,
  isSameOrDescendant,
  indentPx,
  depthClass,
  ensureAncestors,
  renamePrefix,
  subtreeCheckState,
  buildTreeNodes,
  flattenTree,
  addFolder,
  renameFolder,
  deleteFolderSummary,
  deleteFolder,
  deleteSelection,
  moveFolder,
  reorderSiblingFolder,
  moveRules,
  toggleFolderRules,
  normalizeMutexFolders,
  directSlotOf,
  enforceMutexRules,
  enableRulesWithMutex,
  filterIncomingToMutex,
  resolveMutexFolderActivateTargets,
  mutexLastStore,
  collectExport,
  planImportFolders,
  formatFolderOptions,
  computeDropContext,
  planRuleDrop,
  planFolderDrop,
  type StorageLike,
} from './rule-folder-tree';

interface TestRule {
  id: string;
  name: string;
  folder?: string;
  enabled?: boolean;
}

function createMemoryStorage(): StorageLike & { data: Record<string, string> } {
  const data: Record<string, string> = {};
  return {
    data,
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => {
      data[k] = v;
    },
    removeItem: (k: string) => {
      delete data[k];
    },
  };
}

describe('rule-folder-tree path helpers', () => {
  it('normalizes paths and trims segments', () => {
    expect(norm(' / a / / b /c/ ')).toBe('a/b/c');
    expect(norm('')).toBe('');
    expect(norm('   /   ')).toBe('');
  });

  it('validates folder segment names', () => {
    expect(validateSegment('  api  ')).toEqual({ ok: true, name: 'api', errKey: '' });
    expect(validateSegment('')).toEqual({ ok: false, name: '', errKey: 'common.empty' });
    expect(validateSegment('   ')).toEqual({ ok: false, name: '', errKey: 'common.empty' });
    expect(validateSegment('a/b')).toEqual({ ok: false, name: '', errKey: 'rl.folder_no_slash' });
  });

  it('computes parent, base, depth, join, ancestors, and descendants', () => {
    expect(parent('a/b/c')).toBe('a/b');
    expect(parent('a')).toBe('');
    expect(base('a/b/c')).toBe('c');
    expect(base('a')).toBe('a');
    expect(depth('')).toBe(0);
    expect(depth('a')).toBe(0);
    expect(depth('a/b/c')).toBe(2);
    expect(join('a/b', 'c')).toBe('a/b/c');
    expect(join('', 'c')).toBe('c');
    expect(join('a', '')).toBe('a');
    expect(ancestors('a/b/c')).toEqual(['a', 'a/b']);
    expect(ancestors('a')).toEqual([]);
    expect(isSameOrDescendant('a/b/c', 'a/b')).toBe(true);
    expect(isSameOrDescendant('a/b', 'a/b')).toBe(true);
    expect(isSameOrDescendant('a/bc', 'a/b')).toBe(false);
    expect(isSameOrDescendant('', 'a')).toBe(false);
  });

  it('clamps indentation and depth class to max 6', () => {
    expect(indentPx(-1)).toBe(0);
    expect(indentPx(2)).toBe(32);
    expect(indentPx(99)).toBe(96);
    expect(depthClass(0)).toBe('');
    expect(depthClass(3)).toBe('qrf-d3');
    expect(depthClass(10)).toBe('qrf-d6');
  });

  it('ensures ancestor folders exist in insertion order', () => {
    expect(ensureAncestors(['a/b/c', 'a/d', 'a/b'])).toEqual(['a', 'a/b', 'a/b/c', 'a/d']);
  });

  it('renames prefixes safely without partial segment collisions', () => {
    expect(renamePrefix('a/b/c', 'a/b', 'x/y')).toBe('x/y/c');
    expect(renamePrefix('a/b', 'a/b', 'x')).toBe('x');
    expect(renamePrefix('a/bc', 'a/b', 'x')).toBe('a/bc');
    expect(renamePrefix('a/b/c', 'a/b', '')).toBe('c');
  });

  it('formats folder select options with indentation', () => {
    expect(formatFolderOptions(['a/b'], 'Root')).toEqual([
      { value: '', label: 'Root', depth: 0 },
      { value: 'a', label: 'a', depth: 0 },
      { value: 'a/b', label: '\u3000└ b', depth: 1 },
    ]);
  });
});

describe('rule-folder-tree build & flatten', () => {
  const folders = ['auth', 'auth/oauth', 'mock'];
  const rules: TestRule[] = [
    { id: 'r1', name: 'Login', folder: 'auth', enabled: true },
    { id: 'r2', name: 'Token', folder: 'auth/oauth', enabled: false },
    { id: 'r3', name: 'Stub', folder: 'mock', enabled: true },
    { id: 'r4', name: 'Orphan', folder: 'missing', enabled: false },
    { id: 'r5', name: 'Root', folder: '', enabled: true },
  ];

  it('computes subtreeCheckState accurately', () => {
    expect(subtreeCheckState(rules, 'auth')).toEqual({ total: 2, enabled: 1, checkState: 'some' });
    expect(subtreeCheckState(rules, 'auth/oauth')).toEqual({ total: 1, enabled: 0, checkState: 'none' });
    expect(subtreeCheckState(rules, 'mock')).toEqual({ total: 1, enabled: 1, checkState: 'all' });
    expect(subtreeCheckState(rules, 'empty')).toEqual({ total: 0, enabled: 0, checkState: 'none' });
    expect(subtreeCheckState(rules, '')).toEqual({ total: 1, enabled: 1, checkState: 'all' });
  });

  it('builds tree nodes placing orphan rules at root', () => {
    const tree = buildTreeNodes(folders, rules);
    expect(tree.roots.map((n) => n.path)).toEqual(['auth', 'mock']);
    expect(tree.nodeMap.get('auth')?.children.map((c) => c.path)).toEqual(['auth/oauth']);
    expect(tree.rootRules.map((r) => r.id)).toEqual(['r4', 'r5']);
  });

  it('flattens collapsed and expanded trees with mutex flags', () => {
    const collapsed = flattenTree({
      folders,
      rules,
      openSet: new Set<string>(),
      mutexSet: new Set(['auth']),
    });
    expect(collapsed.map((r) => (r.kind === 'folder' ? `F:${r.path}` : `R:${r.rule.id}`))).toEqual([
      'F:auth',
      'F:mock',
      'R:r4',
      'R:r5',
    ]);
    const authRow = collapsed[0];
    expect(authRow.kind).toBe('folder');
    if (authRow.kind === 'folder') {
      expect(authRow.isMutex).toBe(true);
      expect(authRow.checkState).toBe('some');
      expect(authRow.enabledRuleCount).toBe(1);
      expect(authRow.subtreeRuleCount).toBe(2);
    }

    const expanded = flattenTree({
      folders,
      rules,
      openSet: new Set(['auth', 'auth/oauth']),
      mutexSet: new Set(['auth']),
    });
    expect(expanded.map((r) => (r.kind === 'folder' ? `F:${r.path}` : `R:${r.rule.id}`))).toEqual([
      'F:auth',
      'F:auth/oauth',
      'R:r2',
      'R:r1',
      'F:mock',
      'R:r4',
      'R:r5',
    ]);
    const nested = expanded[1];
    expect(nested.kind === 'folder' && nested.inMutex).toBe(true);
  });

  it('auto-expands ancestors when searching', () => {
    const rows = flattenTree({
      folders,
      rules,
      openSet: new Set(),
      query: 'token',
      matchRule: (r, q) => r.name.toLowerCase().includes(q),
    });
    expect(rows.map((r) => (r.kind === 'folder' ? `F:${r.path}` : `R:${r.rule.id}`))).toEqual([
      'F:auth',
      'F:auth/oauth',
      'R:r2',
    ]);
    expect(rows[0].kind === 'folder' && rows[0].open).toBe(true);
    expect(rows[1].kind === 'folder' && rows[1].open).toBe(true);
  });
});

describe('rule-folder-tree CRUD & drag helpers', () => {
  it('adds folders maintaining parent subtree locality', () => {
    const r1 = addFolder(['a', 'b'], 'a', 'sub1');
    expect(r1).toEqual({ ok: true, folders: ['a', 'a/sub1', 'b'], path: 'a/sub1', errKey: '' });
    const dup = addFolder(r1.folders, 'a', 'sub1');
    expect(dup.ok).toBe(false);
    expect(dup.errKey).toBe('rl.folder_exists');
  });

  it('renames folders and cascades prefix to rules, sets, mutex, and storage', () => {
    const store = createMemoryStorage();
    mutexLastStore.set('k', 'a', 'r:r1', store);
    mutexLastStore.set('k', 'a/sub', 'r:r2', store);

    const openSet = new Set(['a', 'a/sub']);
    const selSet = new Set(['a/sub']);
    const mutexSet = new Set(['a']);
    const rules: TestRule[] = [
      { id: 'r1', name: 'R1', folder: 'a' },
      { id: 'r2', name: 'R2', folder: 'a/sub' },
      { id: 'r3', name: 'R3', folder: 'b' },
    ];
    const res = renameFolder(['a', 'a/sub', 'b'], rules, 'a', 'alpha', {
      openSet,
      selSet,
      mutexSet,
      mutexFolders: ['a'],
      mutexLastKey: 'k',
      storage: store,
    });
    expect(res.ok).toBe(true);
    expect(res.newPath).toBe('alpha');
    expect(res.folders).toEqual(['alpha', 'alpha/sub', 'b']);
    expect(res.mutexFolders).toEqual(['alpha']);
    expect(rules.map((r) => r.folder)).toEqual(['alpha', 'alpha/sub', 'b']);
    expect(openSet.has('alpha/sub')).toBe(true);
    expect(selSet.has('alpha/sub')).toBe(true);
    expect(mutexSet.has('alpha')).toBe(true);
    expect(mutexLastStore.get('k', 'alpha', store)).toBe('r:r1');
    expect(mutexLastStore.get('k', 'alpha/sub', store)).toBe('r:r2');
  });

  it('deletes folders and computes summary', () => {
    const rules: TestRule[] = [
      { id: 'r1', name: 'R1', folder: 'a' },
      { id: 'r2', name: 'R2', folder: 'a/sub' },
      { id: 'r3', name: 'R3', folder: 'b' },
    ];
    expect(deleteFolderSummary(['a', 'a/sub', 'b'], rules, 'a')).toEqual({
      subFolderCount: 1,
      ruleCount: 2,
    });
    const res = deleteFolder(['a', 'a/sub', 'b'], rules, 'a', { mutexFolders: ['a'] });
    expect(res.folders).toEqual(['b']);
    expect(res.rules.map((r) => r.id)).toEqual(['r3']);
    expect(res.mutexFolders).toEqual([]);
  });

  it('deletes mixed selection of folders and rules', () => {
    const rules: TestRule[] = [
      { id: 'r1', name: 'R1', folder: 'a' },
      { id: 'r2', name: 'R2', folder: 'a/sub' },
      { id: 'r3', name: 'R3', folder: 'b' },
      { id: 'r4', name: 'R4', folder: '' },
    ];
    const res = deleteSelection(['a', 'a/sub', 'b'], rules, ['a', 'a/sub'], ['r3']);
    expect(res.deletedFolders).toBe(2);
    expect(res.deletedRules).toBe(3);
    expect(res.folders).toEqual(['b']);
    expect(res.rules.map((r) => r.id)).toEqual(['r4']);
  });

  it('moves folders and rejects moving into self/descendant', () => {
    const rules: TestRule[] = [{ id: 'r1', name: 'R1', folder: 'a/sub' }];
    const bad = moveFolder(['a', 'a/sub', 'b'], rules, 'a', 'a/sub');
    expect(bad.ok).toBe(false);
    expect(bad.errKey).toBe('rl.move_self_descendant');

    const ok = moveFolder(['a', 'a/sub', 'b'], rules, 'a', 'b');
    expect(ok.ok).toBe(true);
    expect(ok.newPath).toBe('b/a');
    expect(ok.folders).toEqual(['b', 'b/a', 'b/a/sub']);
    expect(rules[0].folder).toBe('b/a/sub');
  });

  it('reorders sibling folders up and down', () => {
    const rUp = reorderSiblingFolder(['a', 'a/1', 'b', 'c'], 'b', -1);
    expect(rUp).toEqual({ ok: true, folders: ['b', 'a', 'a/1', 'c'], errKey: '' });
    const first = reorderSiblingFolder(['a', 'b'], 'a', -1);
    expect(first.ok).toBe(false);
    expect(first.errKey).toBe('rl.already_first_folder');
    const last = reorderSiblingFolder(['a', 'b'], 'b', 1);
    expect(last.ok).toBe(false);
    expect(last.errKey).toBe('rl.already_last_folder');
  });

  it('moves rules across folders and reorders relative to target rule', () => {
    const rules: TestRule[] = [
      { id: 'r1', name: 'R1', folder: 'a' },
      { id: 'r2', name: 'R2', folder: 'a' },
      { id: 'r3', name: 'R3', folder: 'b' },
    ];
    const moved = moveRules(rules, ['r1'], 'b', { insertAfterId: 'r3' });
    expect(moved.changed).toBe(true);
    expect(moved.rules.map((r) => `${r.id}:${r.folder}`)).toEqual(['r2:a', 'r3:b', 'r1:b']);
  });

  it('toggles all rules under a folder', () => {
    const rules: TestRule[] = [
      { id: 'r1', name: 'R1', folder: 'a', enabled: true },
      { id: 'r2', name: 'R2', folder: 'a/sub', enabled: false },
      { id: 'r3', name: 'R3', folder: 'b', enabled: false },
    ];
    const res = toggleFolderRules(rules, 'a', true);
    expect(res).toEqual({ changed: true, count: 2 });
    expect(rules.map((r) => r.enabled)).toEqual([true, true, false]);
  });

  it('computes pure drag drop context and plans rule/folder drops', () => {
    expect(
      computeDropContext(
        { kind: 'folder', folder: 'env' },
        { kind: 'rule', id: 'r1', folder: 'env' },
        false,
      ),
    ).toEqual({ targetFolder: 'env', previewDepth: 1 });

    expect(computeDropContext({ kind: 'rule', id: 'r1', folder: 'a' }, null, true)).toEqual({
      targetFolder: '',
      previewDepth: 0,
    });

    const rulePlan = planRuleDrop({
      ids: ['r1'],
      origFolder: 'a',
      intoFolder: null,
      dropToRoot: false,
      destFolder: 'b',
      above: { kind: 'rule', id: 'r2', folder: 'b' },
      below: null,
      posChanged: true,
    });
    expect(rulePlan).toEqual({
      shouldCommit: true,
      destFolder: 'b',
      ref: { pos: 'after', refId: 'r2' },
    });

    const selfFolderPlan = planFolderDrop({
      srcFolder: 'a',
      intoFolder: 'a/sub',
      dropToRoot: false,
      destFolder: 'a/sub',
      above: null,
      below: null,
      posChanged: true,
    });
    expect(selfFolderPlan.shouldCommit).toBe(false);
    expect(selfFolderPlan.rejected).toBe(true);
  });
});

describe('rule-folder-tree mutex state machine', () => {
  let store: StorageLike & { data: Record<string, string> };

  beforeEach(() => {
    store = createMemoryStorage();
  });

  it('normalizes mutex folders against valid folders', () => {
    expect(normalizeMutexFolders(['a', 'missing', 'a', ' b '], ['a', 'b'])).toEqual(['a', 'b']);
  });

  it('computes directSlotOf for direct rule and direct subfolder', () => {
    expect(directSlotOf('env', 'env', 'r1')).toBe('r:r1');
    expect(directSlotOf('env/prod', 'env', 'r1')).toBe('f:prod');
    expect(directSlotOf('env/prod/deep', 'env', 'r1')).toBe('f:prod');
    expect(directSlotOf('other', 'env', 'r1')).toBe('');
  });

  it('enforces single active slot per mutex folder', () => {
    const rules: TestRule[] = [
      { id: 'r1', name: 'Prod', folder: 'env/prod', enabled: true },
      { id: 'r2', name: 'ProdSub', folder: 'env/prod/api', enabled: true },
      { id: 'r3', name: 'Stage', folder: 'env/stage', enabled: true },
      { id: 'r4', name: 'Direct', folder: 'env', enabled: true },
    ];
    const res = enforceMutexRules(['env'], rules);
    expect(res.changed).toBe(true);
    expect(res.disabled.map((r) => r.id)).toEqual(['r3', 'r4']);
    expect(rules.map((r) => r.enabled)).toEqual([true, true, false, false]);
  });

  it('enables target rule and disables competing slots while remembering last active slot', () => {
    const rules: TestRule[] = [
      { id: 'r1', name: 'Prod', folder: 'env', enabled: true },
      { id: 'r2', name: 'Stage', folder: 'env', enabled: false },
    ];
    const res = enableRulesWithMutex(['env'], rules, [rules[1]], {
      mutexLastKey: 'mutex-test',
      storage: store,
    });
    expect(res.changed).toBe(true);
    expect(res.disabledOthers.map((r) => r.id)).toEqual(['r1']);
    expect(rules.map((r) => r.enabled)).toEqual([false, true]);
    expect(mutexLastStore.get('mutex-test', 'env', store)).toBe('r:r2');

    // Simulate turning all off and restoring last active rule
    rules.forEach((r) => {
      r.enabled = false;
    });
    const lastSlot = mutexLastStore.get('mutex-test', 'env', store);
    const restore = resolveMutexFolderActivateTargets('env', ['env'], rules, lastSlot);
    expect(restore.slot).toBe('r:r2');
    expect(restore.rules.map((r) => r.id)).toEqual(['r2']);
  });

  it('auto-disables incoming rules when mutex folder already has active slot', () => {
    const existing: TestRule[] = [{ id: 'r1', name: 'Active', folder: 'env', enabled: true }];
    const incoming: TestRule = { id: 'r2', name: 'New', folder: 'env', enabled: true };
    const res = filterIncomingToMutex(['env'], existing, [incoming], 'env');
    expect(res.autoDisabled).toEqual([incoming]);
    expect(incoming.enabled).toBe(false);
  });

  it('falls back to first slot when remembered slot no longer exists', () => {
    const rules: TestRule[] = [
      { id: 'r1', name: 'First', folder: 'env', enabled: false },
      { id: 'r2', name: 'Second', folder: 'env', enabled: false },
    ];
    const res = resolveMutexFolderActivateTargets('env', ['env'], rules, 'r:deleted');
    expect(res.slot).toBe('r:r1');
    expect(res.rules).toEqual([rules[0]]);
  });
});

describe('rule-folder-tree export & import planning', () => {
  it('collects scoped export including required ancestor folders', () => {
    const rules: TestRule[] = [
      { id: 'r1', name: 'R1', folder: 'a/b' },
      { id: 'r2', name: 'R2', folder: 'c' },
    ];
    const scoped = collectExport(['a', 'a/b', 'c'], rules, [], ['r1'], { scoped: true });
    expect(scoped.folders).toEqual(['a', 'a/b']);
    expect(scoped.rules.map((r) => r.id)).toEqual(['r1']);
  });

  it('renames colliding top-level imported folders while keeping subtree intact', () => {
    const plan = planImportFolders(['env'], ['env', 'env/prod', 'new']);
    expect(plan.mapFolder('env')).toBe('env (1)');
    expect(plan.mapFolder('env/prod')).toBe('env (1)/prod');
    expect(plan.mapFolder('new')).toBe('new');
    expect(plan.addedFolders).toContain('env (1)/prod');
  });
});
