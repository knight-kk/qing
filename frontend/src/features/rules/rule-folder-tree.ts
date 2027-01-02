// ============================================================
// Multi-level Rule Folder Tree & Mutex State Machine
// Strict TypeScript port of src/core/internal/uisrv/web/js/rule_folders.js
// plus pure drag-reorder / cross-folder drop helpers.
// ============================================================

export type CheckState = 'none' | 'some' | 'all';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface RuleFolderAccessors<T> {
  getFolder?: (rule: T) => string;
  setFolder?: (rule: T, folder: string) => void;
  getId?: (rule: T, index: number) => string;
  isEnabled?: (rule: T) => boolean;
  setEnabled?: (rule: T, enabled: boolean) => void;
}

export interface DefaultRuleShape {
  id?: string;
  folder?: string;
  enabled?: boolean;
}

export interface ValidateSegmentResult {
  ok: boolean;
  name: string;
  errKey: string;
}

export interface SubtreeCheckStats {
  total: number;
  enabled: number;
  checkState: CheckState;
}

export interface FolderTreeNode<T> {
  path: string;
  name: string;
  depth: number;
  children: FolderTreeNode<T>[];
  rules: T[];
}

export interface BuiltFolderTree<T> {
  normFolders: string[];
  nodeMap: Map<string, FolderTreeNode<T>>;
  roots: FolderTreeNode<T>[];
  rootRules: T[];
}

export interface FlatFolderRow {
  kind: 'folder';
  path: string;
  name: string;
  depth: number;
  indentPx: number;
  hasChildren: boolean;
  open: boolean;
  isMutex: boolean;
  inMutex: boolean;
  subtreeRuleCount: number;
  enabledRuleCount: number;
  checkState: CheckState;
}

export interface FlatRuleRow<T> {
  kind: 'rule';
  rule: T;
  folder: string;
  depth: number;
  indentPx: number;
  inMutex: boolean;
}

export type FlatTreeRow<T> = FlatFolderRow | FlatRuleRow<T>;

export interface FlattenTreeConfig<T> extends RuleFolderAccessors<T> {
  folders: readonly string[];
  rules: readonly T[];
  openSet?: Set<string>;
  mutexSet?: Set<string>;
  mutexFolders?: readonly string[];
  query?: string;
  matchRule?: (rule: T, queryLower: string) => boolean;
}

export interface FolderMutationSets {
  openSet?: Set<string>;
  selSet?: Set<string>;
  mutexSet?: Set<string>;
  collapsedMap?: Record<string, boolean>;
  mutexFolders?: readonly string[];
  mutexLastKey?: string;
  storage?: StorageLike;
}

export interface AddFolderResult {
  ok: boolean;
  folders: string[];
  path: string;
  errKey: string;
}

export interface RenameFolderResult {
  ok: boolean;
  folders: string[];
  newPath: string;
  errKey: string;
  mutexFolders?: string[];
}

export interface DeleteFolderSummary {
  subFolderCount: number;
  ruleCount: number;
}

export interface DeleteFolderResult<T> {
  folders: string[];
  rules: T[];
  mutexFolders?: string[];
}

export interface DeleteSelectionResult<T> extends DeleteFolderResult<T> {
  deletedFolders: number;
  deletedRules: number;
}

export interface MoveFolderOptions<T> extends RuleFolderAccessors<T>, FolderMutationSets {
  insertBefore?: string;
  insertAfter?: string;
}

export interface MoveFolderResult {
  ok: boolean;
  folders: string[];
  newPath: string;
  errKey: string;
  mutexFolders?: string[];
}

export interface ReorderSiblingResult {
  ok: boolean;
  folders: string[];
  errKey: string;
}

export interface MoveRulesOptions<T> extends RuleFolderAccessors<T> {
  insertBeforeId?: string;
  insertAfterId?: string;
}

export interface MoveRulesResult<T> {
  changed: boolean;
  rules: T[];
}

export interface ToggleFolderRulesResult {
  changed: boolean;
  count: number;
}

export interface MutexEnforceResult<T> {
  changed: boolean;
  disabled: T[];
  keptByFolder: Map<string, { slot: string; rule: T }>;
}

export interface EnableMutexOptions<T> extends RuleFolderAccessors<T> {
  mutexLastKey?: string;
  storage?: StorageLike;
}

export interface EnableMutexResult<T> {
  changed: boolean;
  disabledOthers: T[];
}

export interface FilterIncomingMutexResult<T> {
  autoDisabled: T[];
}

export interface MutexActivateTargets<T> {
  slot: string;
  rules: T[];
}

export interface FolderOption {
  value: string;
  label: string;
  depth: number;
}

export interface ExportCollectionResult<T> {
  folders: string[];
  rules: T[];
}

export interface ImportFolderPlan {
  addedFolders: string[];
  mapFolder: (raw: string) => string;
}

export type DropRowInfo =
  | { kind: 'folder'; folder: string }
  | { kind: 'rule'; id: string; folder: string };

export interface DropContext {
  targetFolder: string;
  previewDepth: number;
}

export type RuleDropRef =
  | { pos: 'before'; refId: string }
  | { pos: 'after'; refId: string }
  | null;

export interface PlanRuleDropInput {
  ids: readonly string[];
  origFolder: string;
  intoFolder: string | null;
  dropToRoot: boolean;
  destFolder: string;
  above: DropRowInfo | null;
  below: DropRowInfo | null;
  posChanged: boolean;
}

export interface PlanRuleDropResult {
  shouldCommit: boolean;
  destFolder: string;
  ref: RuleDropRef;
}

export type FolderDropRef =
  | { insertBefore: string }
  | { insertAfter: string }
  | null;

export interface PlanFolderDropInput {
  srcFolder: string;
  intoFolder: string | null;
  dropToRoot: boolean;
  destFolder: string;
  above: DropRowInfo | null;
  below: DropRowInfo | null;
  posChanged: boolean;
}

export interface PlanFolderDropResult {
  shouldCommit: boolean;
  rejected: boolean;
  destParent: string;
  ref: FolderDropRef;
}

const defaultGetFolder = <T>(r: T): string => norm((r as DefaultRuleShape | null)?.folder);
const defaultSetFolder = <T>(r: T, v: string): void => {
  if (r && typeof r === 'object') {
    (r as DefaultRuleShape).folder = v;
  }
};
const defaultGetId = <T>(r: T, idx: number): string => {
  const id = (r as DefaultRuleShape | null)?.id;
  return id !== undefined && id !== '' ? String(id) : String(idx);
};
const defaultIsEnabled = <T>(r: T): boolean => Boolean(r && (r as DefaultRuleShape).enabled !== false);
const defaultSetEnabled = <T>(r: T, on: boolean): void => {
  if (r && typeof r === 'object') {
    (r as DefaultRuleShape).enabled = on;
  }
};

export function norm(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('/');
}

export function validateSegment(raw: unknown): ValidateSegmentResult {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: false, name: '', errKey: 'common.empty' };
  if (s.includes('/')) return { ok: false, name: '', errKey: 'rl.folder_no_slash' };
  return { ok: true, name: s, errKey: '' };
}

export function parent(p: string): string {
  const n = norm(p);
  const idx = n.lastIndexOf('/');
  return idx >= 0 ? n.slice(0, idx) : '';
}

export function base(p: string): string {
  const n = norm(p);
  const idx = n.lastIndexOf('/');
  return idx >= 0 ? n.slice(idx + 1) : n;
}

export function depth(p: string): number {
  const n = norm(p);
  return n ? n.split('/').length - 1 : 0;
}

export function join(parentPath: string, name: string): string {
  const p = norm(parentPath);
  const s = norm(name);
  if (!s) return p;
  return p ? `${p}/${s}` : s;
}

export function ancestors(p: string): string[] {
  const n = norm(p);
  if (!n) return [];
  const parts = n.split('/');
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    out.push(parts.slice(0, i).join('/'));
  }
  return out;
}

export function isSameOrDescendant(path: string, anc: string): boolean {
  const p = norm(path);
  const a = norm(anc);
  if (!p || !a) return false;
  return p === a || p.startsWith(`${a}/`);
}

export function indentPx(d: number): number {
  return Math.min(Math.max(0, Number(d) || 0), 6) * 16;
}

export function depthClass(d: number): string {
  const c = Math.min(Math.max(0, Number(d) || 0), 6);
  return c > 0 ? `qrf-d${c}` : '';
}

export function ensureAncestors(folders: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  if (!Array.isArray(folders)) return out;
  for (const raw of folders) {
    const n = norm(raw);
    if (!n) continue;
    const parts = n.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const anc = parts.slice(0, i).join('/');
      if (!seen.has(anc)) {
        seen.add(anc);
        out.push(anc);
      }
    }
  }
  return out;
}

export function renamePrefix(path: string, oldPrefix: string, newPrefix: string): string {
  const p = norm(path);
  const o = norm(oldPrefix);
  const n = norm(newPrefix);
  if (!p || !o) return p;
  if (p === o) return n;
  if (p.startsWith(`${o}/`)) {
    const suffix = p.slice(o.length + 1);
    return n ? `${n}/${suffix}` : suffix;
  }
  return p;
}

export function subtreeCheckState<T>(
  rules: readonly T[],
  targetPath: string,
  opts: RuleFolderAccessors<T> = {},
): SubtreeCheckStats {
  const getFolder = opts.getFolder ?? defaultGetFolder;
  const isEnabled = opts.isEnabled ?? defaultIsEnabled;
  const tp = norm(targetPath);
  let total = 0;
  let enabled = 0;
  for (const r of rules) {
    if (!r) continue;
    const rf = norm(getFolder(r));
    if (tp ? isSameOrDescendant(rf, tp) : !rf) {
      total++;
      if (isEnabled(r)) enabled++;
    }
  }
  const checkState: CheckState =
    total === 0 ? 'none' : enabled === total ? 'all' : enabled === 0 ? 'none' : 'some';
  return { total, enabled, checkState };
}

function toMutexSet(val?: Set<string> | readonly string[]): Set<string> {
  const set = new Set<string>();
  if (val instanceof Set) {
    val.forEach((v) => {
      const n = norm(v);
      if (n) set.add(n);
    });
  } else if (Array.isArray(val)) {
    for (const v of val) {
      const n = norm(v);
      if (n) set.add(n);
    }
  }
  return set;
}

export function buildTreeNodes<T>(
  folders: readonly string[],
  rules: readonly T[],
  opts: RuleFolderAccessors<T> = {},
): BuiltFolderTree<T> {
  const normFolders = ensureAncestors(folders);
  const getFolder = opts.getFolder ?? defaultGetFolder;
  const folderSet = new Set(normFolders);
  const nodeMap = new Map<string, FolderTreeNode<T>>();
  const roots: FolderTreeNode<T>[] = [];

  for (const fp of normFolders) {
    const nd: FolderTreeNode<T> = {
      path: fp,
      name: base(fp),
      depth: depth(fp),
      children: [],
      rules: [],
    };
    nodeMap.set(fp, nd);
    const p = parent(fp);
    const parentNode = p ? nodeMap.get(p) : undefined;
    if (parentNode) {
      parentNode.children.push(nd);
    } else {
      roots.push(nd);
    }
  }

  const rootRules: T[] = [];
  for (const r of rules) {
    if (!r) continue;
    const fp = norm(getFolder(r));
    const targetNode = fp && folderSet.has(fp) ? nodeMap.get(fp) : undefined;
    if (targetNode) {
      targetNode.rules.push(r);
    } else {
      rootRules.push(r);
    }
  }

  return { normFolders, nodeMap, roots, rootRules };
}

export function flattenTree<T>(cfg: FlattenTreeConfig<T>): FlatTreeRow<T>[] {
  const folders = ensureAncestors(cfg.folders);
  const allRules = cfg.rules ?? [];
  const getFolder = cfg.getFolder ?? defaultGetFolder;
  const isEnabled = cfg.isEnabled ?? defaultIsEnabled;
  const openSet = cfg.openSet ?? new Set<string>();
  const mutexSet = toMutexSet(cfg.mutexSet ?? cfg.mutexFolders);
  const q = String(cfg.query ?? '').trim().toLowerCase();
  const matchRule = cfg.matchRule ?? (() => true);

  const { nodeMap, roots, rootRules } = buildTreeNodes(folders, allRules, { getFolder });

  const statsMap = new Map<string, SubtreeCheckStats>();
  const computeStats = (nd: FolderTreeNode<T>): SubtreeCheckStats => {
    let total = 0;
    let enabled = 0;
    for (const ch of nd.children) {
      const st = computeStats(ch);
      total += st.total;
      enabled += st.enabled;
    }
    for (const r of nd.rules) {
      total++;
      if (isEnabled(r)) enabled++;
    }
    const checkState: CheckState =
      total === 0 ? 'none' : enabled === total ? 'all' : enabled === 0 ? 'none' : 'some';
    const st = { total, enabled, checkState };
    statsMap.set(nd.path, st);
    return st;
  };
  roots.forEach(computeStats);

  const visibleFolders = new Set<string>();
  const forceOpenFolders = new Set<string>();
  const matchedRules = new Set<T>();
  if (q) {
    for (const r of allRules) {
      if (!r || !matchRule(r, q)) continue;
      matchedRules.add(r);
      const fp = norm(getFolder(r));
      if (fp && nodeMap.has(fp)) {
        visibleFolders.add(fp);
        forceOpenFolders.add(fp);
        for (const a of ancestors(fp)) {
          visibleFolders.add(a);
          forceOpenFolders.add(a);
        }
      }
    }
    nodeMap.forEach((nd, fp) => {
      if (nd.name.toLowerCase().includes(q)) {
        visibleFolders.add(fp);
        for (const a of ancestors(fp)) {
          visibleFolders.add(a);
          forceOpenFolders.add(a);
        }
      }
    });
  }

  const rows: FlatTreeRow<T>[] = [];
  const emitNode = (nd: FolderTreeNode<T>): void => {
    if (q && !visibleFolders.has(nd.path)) return;
    const st = statsMap.get(nd.path) ?? { total: 0, enabled: 0, checkState: 'none' as CheckState };
    const hasChildren = nd.children.length > 0 || nd.rules.length > 0;
    const isOpen = q ? forceOpenFolders.has(nd.path) || openSet.has(nd.path) : openSet.has(nd.path);
    rows.push({
      kind: 'folder',
      path: nd.path,
      name: nd.name,
      depth: nd.depth,
      indentPx: indentPx(nd.depth),
      hasChildren,
      open: isOpen,
      isMutex: mutexSet.has(nd.path),
      inMutex: mutexSet.has(parent(nd.path)),
      subtreeRuleCount: st.total,
      enabledRuleCount: st.enabled,
      checkState: st.checkState,
    });
    if (!isOpen) return;
    nd.children.forEach(emitNode);
    for (const r of nd.rules) {
      if (q && !matchedRules.has(r) && !nd.name.toLowerCase().includes(q)) continue;
      rows.push({
        kind: 'rule',
        rule: r,
        folder: nd.path,
        depth: nd.depth + 1,
        indentPx: indentPx(nd.depth + 1),
        inMutex: mutexSet.has(nd.path),
      });
    }
  };

  roots.forEach(emitNode);
  for (const r of rootRules) {
    if (q && !matchedRules.has(r)) continue;
    rows.push({
      kind: 'rule',
      rule: r,
      folder: '',
      depth: 0,
      indentPx: 0,
      inMutex: false,
    });
  }
  return rows;
}

function replaceSetPrefix(setObj: Set<string> | undefined, oldPath: string, newPath: string): void {
  if (!(setObj instanceof Set)) return;
  const toUpdate: string[] = [];
  setObj.forEach((v) => {
    if (isSameOrDescendant(v, oldPath)) toUpdate.push(v);
  });
  for (const v of toUpdate) {
    setObj.delete(v);
    const nv = renamePrefix(v, oldPath, newPath);
    if (nv) setObj.add(nv);
  }
}

function cleanSetPrefix(setObj: Set<string> | undefined, targetPath: string): void {
  if (!(setObj instanceof Set)) return;
  for (const v of Array.from(setObj)) {
    if (isSameOrDescendant(v, targetPath)) setObj.delete(v);
  }
}

function extractSubtreeBlock(list: readonly string[], rootPath: string): { block: string[]; rest: string[] } {
  const block: string[] = [];
  const rest: string[] = [];
  for (const f of list) {
    if (isSameOrDescendant(f, rootPath)) block.push(f);
    else rest.push(f);
  }
  return { block, rest };
}

export function addFolder(
  folders: readonly string[],
  parentPath: string,
  rawName: string,
): AddFolderResult {
  const val = validateSegment(rawName);
  const list = ensureAncestors(folders);
  if (!val.ok) return { ok: false, folders: list, path: '', errKey: val.errKey };
  const p = norm(parentPath);
  const nextPath = join(p, val.name);
  if (list.includes(nextPath)) {
    return { ok: false, folders: list, path: '', errKey: 'rl.folder_exists' };
  }
  if (!p) {
    list.push(nextPath);
  } else {
    let insertAt = list.length;
    const pIdx = list.indexOf(p);
    if (pIdx >= 0) {
      insertAt = pIdx + 1;
      while (insertAt < list.length && isSameOrDescendant(list[insertAt], p)) insertAt++;
    }
    list.splice(insertAt, 0, nextPath);
  }
  return { ok: true, folders: ensureAncestors(list), path: nextPath, errKey: '' };
}

export function renameFolder<T>(
  folders: readonly string[],
  rules: readonly T[],
  oldPath: string,
  rawNewName: string,
  opts: RuleFolderAccessors<T> & FolderMutationSets = {},
): RenameFolderResult {
  const oldP = norm(oldPath);
  const list = ensureAncestors(folders);
  if (!oldP || !list.includes(oldP)) {
    return { ok: false, folders: list, newPath: '', errKey: 'common.not_found' };
  }
  const val = validateSegment(rawNewName);
  if (!val.ok) return { ok: false, folders: list, newPath: '', errKey: val.errKey };
  const newP = join(parent(oldP), val.name);
  if (newP === oldP) return { ok: true, folders: list, newPath: oldP, errKey: '' };
  if (list.includes(newP)) {
    return { ok: false, folders: list, newPath: '', errKey: 'rl.folder_exists' };
  }

  const nextFolders = list.map((f) => renamePrefix(f, oldP, newP));
  const getFolder = opts.getFolder ?? defaultGetFolder;
  const setFolder = opts.setFolder ?? defaultSetFolder;
  for (const r of rules) {
    if (!r) continue;
    const rf = norm(getFolder(r));
    if (isSameOrDescendant(rf, oldP)) setFolder(r, renamePrefix(rf, oldP, newP));
  }
  replaceSetPrefix(opts.openSet, oldP, newP);
  replaceSetPrefix(opts.selSet, oldP, newP);
  replaceSetPrefix(opts.mutexSet, oldP, newP);
  if (opts.collapsedMap) {
    for (const k of Object.keys(opts.collapsedMap)) {
      if (isSameOrDescendant(k, oldP)) {
        const v = opts.collapsedMap[k];
        delete opts.collapsedMap[k];
        opts.collapsedMap[renamePrefix(k, oldP, newP)] = v;
      }
    }
  }
  const normNext = ensureAncestors(nextFolders);
  const res: RenameFolderResult = { ok: true, folders: normNext, newPath: newP, errKey: '' };
  if (Array.isArray(opts.mutexFolders)) {
    res.mutexFolders = normalizeMutexFolders(
      opts.mutexFolders.map((m) => renamePrefix(m, oldP, newP)),
      normNext,
    );
  }
  if (opts.mutexLastKey) {
    mutexLastStore.renamePrefix(opts.mutexLastKey, oldP, newP, opts.storage);
  }
  return res;
}

export function deleteFolderSummary<T>(
  folders: readonly string[],
  rules: readonly T[],
  targetPath: string,
  getFolder: (rule: T) => string = defaultGetFolder,
): DeleteFolderSummary {
  const tp = norm(targetPath);
  const list = ensureAncestors(folders);
  let subFolderCount = 0;
  for (const f of list) {
    if (f !== tp && isSameOrDescendant(f, tp)) subFolderCount++;
  }
  let ruleCount = 0;
  for (const r of rules) {
    if (r && isSameOrDescendant(getFolder(r), tp)) ruleCount++;
  }
  return { subFolderCount, ruleCount };
}

export function deleteFolder<T>(
  folders: readonly string[],
  rules: readonly T[],
  targetPath: string,
  opts: RuleFolderAccessors<T> & FolderMutationSets = {},
): DeleteFolderResult<T> {
  const tp = norm(targetPath);
  const getFolder = opts.getFolder ?? defaultGetFolder;
  const nextFolders = ensureAncestors(folders).filter((f) => !isSameOrDescendant(f, tp));
  const nextRules = rules.filter((r) => !r || !isSameOrDescendant(getFolder(r), tp));
  cleanSetPrefix(opts.openSet, tp);
  cleanSetPrefix(opts.selSet, tp);
  cleanSetPrefix(opts.mutexSet, tp);
  if (opts.collapsedMap) {
    for (const k of Object.keys(opts.collapsedMap)) {
      if (isSameOrDescendant(k, tp)) delete opts.collapsedMap[k];
    }
  }
  const res: DeleteFolderResult<T> = { folders: nextFolders, rules: nextRules };
  if (Array.isArray(opts.mutexFolders)) {
    res.mutexFolders = normalizeMutexFolders(
      opts.mutexFolders.filter((m) => !isSameOrDescendant(m, tp)),
      nextFolders,
    );
  }
  if (opts.mutexLastKey) {
    mutexLastStore.removePrefix(opts.mutexLastKey, tp, opts.storage);
  }
  return res;
}

export function deleteSelection<T>(
  folders: readonly string[],
  rules: readonly T[],
  selFolders: readonly string[],
  selRuleIds: readonly string[],
  opts: RuleFolderAccessors<T> & FolderMutationSets = {},
): DeleteSelectionResult<T> {
  const getFolder = opts.getFolder ?? defaultGetFolder;
  const getId = opts.getId ?? defaultGetId;
  const folderRoots = ensureAncestors(selFolders).filter(
    (f, _, arr) => !arr.some((other) => other !== f && isSameOrDescendant(f, other)),
  );
  const ruleIdSet = new Set(selRuleIds);
  const list = ensureAncestors(folders);
  const deletedFolders = list.filter((f) => folderRoots.some((root) => isSameOrDescendant(f, root))).length;
  const nextFolders = list.filter((f) => !folderRoots.some((root) => isSameOrDescendant(f, root)));
  let deletedRules = 0;
  const nextRules = rules.filter((r, idx) => {
    if (!r) return false;
    const rf = norm(getFolder(r));
    const inDelFolder = folderRoots.some((root) => isSameOrDescendant(rf, root));
    const inDelRule = ruleIdSet.has(getId(r, idx));
    if (inDelFolder || inDelRule) {
      deletedRules++;
      return false;
    }
    return true;
  });
  for (const fp of folderRoots) {
    cleanSetPrefix(opts.openSet, fp);
    cleanSetPrefix(opts.selSet, fp);
    cleanSetPrefix(opts.mutexSet, fp);
    if (opts.mutexLastKey) mutexLastStore.removePrefix(opts.mutexLastKey, fp, opts.storage);
  }
  const res: DeleteSelectionResult<T> = {
    folders: nextFolders,
    rules: nextRules,
    deletedFolders,
    deletedRules,
  };
  if (Array.isArray(opts.mutexFolders)) {
    res.mutexFolders = normalizeMutexFolders(
      opts.mutexFolders.filter((m) => !folderRoots.some((root) => isSameOrDescendant(m, root))),
      nextFolders,
    );
  }
  return res;
}

export function moveFolder<T>(
  folders: readonly string[],
  rules: readonly T[],
  srcPath: string,
  destParentPath: string,
  opts: MoveFolderOptions<T> = {},
): MoveFolderResult {
  const src = norm(srcPath);
  const destParent = norm(destParentPath);
  const list = ensureAncestors(folders);
  if (!src || !list.includes(src)) {
    return { ok: false, folders: list, newPath: '', errKey: 'common.not_found' };
  }
  if (destParent && isSameOrDescendant(destParent, src)) {
    return { ok: false, folders: list, newPath: '', errKey: 'rl.move_self_descendant' };
  }
  const newPath = join(destParent, base(src));
  if (newPath !== src && list.includes(newPath)) {
    return { ok: false, folders: list, newPath: '', errKey: 'rl.folder_exists' };
  }

  const { block, rest } = extractSubtreeBlock(list, src);
  const renamedBlock = block.map((f) => renamePrefix(f, src, newPath));

  let insertAt = rest.length;
  const insBefore = opts.insertBefore ? norm(opts.insertBefore) : '';
  const insAfter = opts.insertAfter ? norm(opts.insertAfter) : '';
  if (insBefore && rest.includes(insBefore)) {
    insertAt = rest.indexOf(insBefore);
  } else if (insAfter && rest.includes(insAfter)) {
    insertAt = rest.indexOf(insAfter) + 1;
    while (insertAt < rest.length && isSameOrDescendant(rest[insertAt], insAfter)) insertAt++;
  } else if (destParent) {
    const pIdx = rest.indexOf(destParent);
    if (pIdx >= 0) {
      insertAt = pIdx + 1;
      while (insertAt < rest.length && isSameOrDescendant(rest[insertAt], destParent)) insertAt++;
    }
  }
  rest.splice(insertAt, 0, ...renamedBlock);

  if (newPath !== src) {
    const getFolder = opts.getFolder ?? defaultGetFolder;
    const setFolder = opts.setFolder ?? defaultSetFolder;
    for (const r of rules) {
      if (!r) continue;
      const rf = norm(getFolder(r));
      if (isSameOrDescendant(rf, src)) setFolder(r, renamePrefix(rf, src, newPath));
    }
    replaceSetPrefix(opts.openSet, src, newPath);
    replaceSetPrefix(opts.selSet, src, newPath);
    replaceSetPrefix(opts.mutexSet, src, newPath);
    if (opts.mutexLastKey) {
      mutexLastStore.renamePrefix(opts.mutexLastKey, src, newPath, opts.storage);
    }
  }
  if (destParent && opts.openSet instanceof Set) opts.openSet.add(destParent);

  const normRest = ensureAncestors(rest);
  const res: MoveFolderResult = { ok: true, folders: normRest, newPath, errKey: '' };
  if (Array.isArray(opts.mutexFolders)) {
    res.mutexFolders = normalizeMutexFolders(
      newPath !== src ? opts.mutexFolders.map((m) => renamePrefix(m, src, newPath)) : opts.mutexFolders,
      normRest,
    );
  }
  return res;
}

export function reorderSiblingFolder(
  folders: readonly string[],
  path: string,
  dir: number,
): ReorderSiblingResult {
  const p = norm(path);
  const list = ensureAncestors(folders);
  const par = parent(p);
  const siblings = list.filter((f) => parent(f) === par);
  const si = siblings.indexOf(p);
  const sj = si + (dir < 0 ? -1 : 1);
  if (si < 0 || sj < 0 || sj >= siblings.length) {
    return {
      ok: false,
      folders: list,
      errKey: dir < 0 ? 'rl.already_first_folder' : 'rl.already_last_folder',
    };
  }
  const targetSib = siblings[sj];
  const { block, rest } = extractSubtreeBlock(list, p);
  let insertAt = rest.indexOf(targetSib);
  if (dir > 0) {
    insertAt++;
    while (insertAt < rest.length && isSameOrDescendant(rest[insertAt], targetSib)) insertAt++;
  }
  rest.splice(insertAt, 0, ...block);
  return { ok: true, folders: rest, errKey: '' };
}

export function moveRules<T>(
  rules: readonly T[],
  ids: readonly string[] | string,
  destFolder: string,
  opts: MoveRulesOptions<T> = {},
): MoveRulesResult<T> {
  const getId = opts.getId ?? defaultGetId;
  const getFolder = opts.getFolder ?? defaultGetFolder;
  const setFolder = opts.setFolder ?? defaultSetFolder;
  const dest = norm(destFolder);
  const idSet = new Set(Array.isArray(ids) ? ids : ids ? [ids] : []);
  if (!idSet.size) return { changed: false, rules: [...rules] };

  let changed = false;
  const moving: T[] = [];
  const remain: T[] = [];
  rules.forEach((r, idx) => {
    if (r && idSet.has(getId(r, idx))) {
      if (norm(getFolder(r)) !== dest) {
        setFolder(r, dest);
        changed = true;
      }
      moving.push(r);
    } else {
      remain.push(r);
    }
  });

  if (!moving.length) return { changed: false, rules: [...rules] };

  if (opts.insertBeforeId || opts.insertAfterId) {
    const refId = opts.insertBeforeId || opts.insertAfterId;
    const idx = remain.findIndex((r, i) => r && getId(r, i) === refId);
    if (idx >= 0) {
      const at = opts.insertBeforeId ? idx : idx + 1;
      remain.splice(at, 0, ...moving);
      return { changed: true, rules: remain };
    }
  }
  return { changed, rules: [...rules] };
}

export function toggleFolderRules<T>(
  rules: readonly T[],
  targetPath: string,
  wantEnabled: boolean,
  opts: RuleFolderAccessors<T> = {},
): ToggleFolderRulesResult {
  const getFolder = opts.getFolder ?? defaultGetFolder;
  const isEnabled = opts.isEnabled ?? defaultIsEnabled;
  const setEnabled = opts.setEnabled ?? defaultSetEnabled;
  const tp = norm(targetPath);
  let count = 0;
  let changed = false;
  for (const r of rules) {
    if (!r) continue;
    if (isSameOrDescendant(getFolder(r), tp)) {
      count++;
      if (isEnabled(r) !== Boolean(wantEnabled)) {
        setEnabled(r, Boolean(wantEnabled));
        changed = true;
      }
    }
  }
  return { changed, count };
}

// ============================================================
// Mutex Folders State Machine
// ============================================================

export function normalizeMutexFolders(
  mutexFolders: readonly string[] | undefined,
  validFolders: readonly string[],
): string[] {
  const valid = new Set(ensureAncestors(validFolders));
  if (!valid.size || !Array.isArray(mutexFolders)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of mutexFolders) {
    const n = norm(raw);
    if (!n || !valid.has(n) || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

export function directSlotOf(ruleFolder: string, mutexPath: string, ruleId: string): string {
  const m = norm(mutexPath);
  const rf = norm(ruleFolder);
  if (!m || !rf) return '';
  if (rf === m) return `r:${ruleId || ''}`;
  const prefix = `${m}/`;
  if (rf.startsWith(prefix)) {
    const rest = rf.slice(prefix.length);
    const cut = rest.indexOf('/');
    return `f:${cut >= 0 ? rest.slice(0, cut) : rest}`;
  }
  return '';
}

function sortedMutexPaths(mutexFolders?: Set<string> | readonly string[]): string[] {
  return Array.from(toMutexSet(mutexFolders)).sort((a, b) => {
    const da = depth(a);
    const db = depth(b);
    if (da !== db) return da - db;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

export function enforceMutexRules<T>(
  mutexFolders: readonly string[] | Set<string>,
  rules: readonly T[],
  opts: RuleFolderAccessors<T> = {},
): MutexEnforceResult<T> {
  const sorted = sortedMutexPaths(mutexFolders);
  if (!sorted.length || !rules.length) {
    return { changed: false, disabled: [], keptByFolder: new Map() };
  }
  const getFolder = opts.getFolder ?? defaultGetFolder;
  const getId = opts.getId ?? defaultGetId;
  const isEnabled = opts.isEnabled ?? defaultIsEnabled;
  const setEnabled = opts.setEnabled ?? defaultSetEnabled;

  const disabled: T[] = [];
  const keptByFolder = new Map<string, { slot: string; rule: T }>();
  for (const m of sorted) {
    let winner = '';
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      if (!r || !isEnabled(r)) continue;
      const slot = directSlotOf(getFolder(r), m, getId(r, i));
      if (!slot) continue;
      if (!winner) {
        winner = slot;
        keptByFolder.set(m, { slot, rule: r });
      } else if (slot !== winner) {
        setEnabled(r, false);
        disabled.push(r);
      }
    }
  }
  return { changed: disabled.length > 0, disabled, keptByFolder };
}

export function enableRulesWithMutex<T>(
  mutexFolders: readonly string[] | Set<string>,
  rules: readonly T[],
  targetRules: readonly T[],
  opts: EnableMutexOptions<T> = {},
): EnableMutexResult<T> {
  const mutexSet = toMutexSet(mutexFolders);
  const targets = targetRules.filter(Boolean);
  const getFolder = opts.getFolder ?? defaultGetFolder;
  const getId = opts.getId ?? defaultGetId;
  const isEnabled = opts.isEnabled ?? defaultIsEnabled;
  const setEnabled = opts.setEnabled ?? defaultSetEnabled;

  const targetSet = new Set<T>(targets);
  const disabledOthers: T[] = [];
  const disabledSet = new Set<T>();

  targets.forEach((r) => setEnabled(r, true));
  if (mutexSet.size && targets.length) {
    const activeSlotsByMutex = new Map<string, string>();
    targets.forEach((r, idx) => {
      const rf = norm(getFolder(r));
      if (!rf) return;
      const realIdx = rules.indexOf(r);
      const id = getId(r, realIdx >= 0 ? realIdx : idx);
      for (const m of [rf, ...ancestors(rf)]) {
        if (!mutexSet.has(m)) continue;
        const slot = directSlotOf(rf, m, id);
        if (!slot) continue;
        if (!activeSlotsByMutex.has(m)) activeSlotsByMutex.set(m, slot);
        if (opts.mutexLastKey) mutexLastStore.set(opts.mutexLastKey, m, slot, opts.storage);
      }
    });

    activeSlotsByMutex.forEach((winSlot, m) => {
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        if (!r || targetSet.has(r) || disabledSet.has(r) || !isEnabled(r)) continue;
        const slot = directSlotOf(getFolder(r), m, getId(r, i));
        if (slot && slot !== winSlot) {
          setEnabled(r, false);
          disabledSet.add(r);
          disabledOthers.push(r);
        }
      }
    });

    const inner = enforceMutexRules(mutexSet, rules, opts);
    for (const r of inner.disabled) {
      if (!disabledSet.has(r) && !targetSet.has(r)) {
        disabledSet.add(r);
        disabledOthers.push(r);
      }
    }
  }
  return { changed: targets.length > 0 || disabledOthers.length > 0, disabledOthers };
}

export function filterIncomingToMutex<T>(
  mutexFolders: readonly string[] | Set<string>,
  existingRules: readonly T[],
  incomingRules: readonly T[],
  destFolder: string,
  opts: RuleFolderAccessors<T> = {},
): FilterIncomingMutexResult<T> {
  const mutexSet = toMutexSet(mutexFolders);
  const dest = norm(destFolder);
  const incoming = incomingRules.filter(Boolean);
  if (!mutexSet.size || !dest || !incoming.length) return { autoDisabled: [] };
  const getFolder = opts.getFolder ?? defaultGetFolder;
  const getId = opts.getId ?? defaultGetId;
  const isEnabled = opts.isEnabled ?? defaultIsEnabled;
  const setEnabled = opts.setEnabled ?? defaultSetEnabled;

  const incomingSet = new Set<T>(incoming);
  const chain = [dest, ...ancestors(dest)].filter((m) => mutexSet.has(m));
  if (!chain.length) return { autoDisabled: [] };

  const autoDisabled: T[] = [];
  const disabledSet = new Set<T>();
  for (const m of chain) {
    let existingWinSlot = '';
    for (let i = 0; i < existingRules.length; i++) {
      const r = existingRules[i];
      if (!r || incomingSet.has(r) || !isEnabled(r)) continue;
      const slot = directSlotOf(getFolder(r), m, getId(r, i));
      if (slot) {
        existingWinSlot = slot;
        break;
      }
    }
    incoming.forEach((r, idx) => {
      if (!r || disabledSet.has(r) || !isEnabled(r)) return;
      const slot = directSlotOf(dest, m, getId(r, idx));
      if (!slot) return;
      if (!existingWinSlot) {
        existingWinSlot = slot;
      } else if (slot !== existingWinSlot) {
        setEnabled(r, false);
        disabledSet.add(r);
        autoDisabled.push(r);
      }
    });
  }
  return { autoDisabled };
}

export function resolveMutexFolderActivateTargets<T>(
  mutexPath: string,
  _folders: readonly string[],
  rules: readonly T[],
  lastSlot: string,
  opts: RuleFolderAccessors<T> = {},
): MutexActivateTargets<T> {
  const m = norm(mutexPath);
  if (!m) return { slot: '', rules: [] };
  const getFolder = opts.getFolder ?? defaultGetFolder;
  const getId = opts.getId ?? defaultGetId;

  const rulesBySlot = new Map<string, T[]>();
  const slotOrder: string[] = [];
  rules.forEach((r, idx) => {
    if (!r) return;
    const slot = directSlotOf(getFolder(r), m, getId(r, idx));
    if (!slot) return;
    let bucket = rulesBySlot.get(slot);
    if (!bucket) {
      bucket = [];
      rulesBySlot.set(slot, bucket);
      slotOrder.push(slot);
    }
    bucket.push(r);
  });

  if (lastSlot) {
    const saved = rulesBySlot.get(lastSlot);
    if (saved && saved.length > 0) {
      return { slot: lastSlot, rules: saved };
    }
  }
  if (slotOrder.length > 0) {
    const firstSlot = slotOrder[0];
    return { slot: firstSlot, rules: rulesBySlot.get(firstSlot) ?? [] };
  }
  return { slot: '', rules: [] };
}

function defaultStorage(custom?: StorageLike): StorageLike | null {
  if (custom) return custom;
  if (typeof localStorage !== 'undefined') return localStorage;
  return null;
}

function readLastMap(storageKey: string, storage?: StorageLike): Record<string, string> {
  const st = defaultStorage(storage);
  if (!storageKey || !st) return {};
  try {
    const raw = st.getItem(storageKey);
    const obj: unknown = raw ? JSON.parse(raw) : {};
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      return obj as Record<string, string>;
    }
  } catch {
    /* ignore corrupt storage */
  }
  return {};
}

function writeLastMap(storageKey: string, map: Record<string, string>, storage?: StorageLike): void {
  const st = defaultStorage(storage);
  if (!storageKey || !st) return;
  try {
    st.setItem(storageKey, JSON.stringify(map));
  } catch {
    /* ignore quota errors */
  }
}

export const mutexLastStore = {
  get(storageKey: string, folderPath: string, storage?: StorageLike): string {
    const fp = norm(folderPath);
    if (!storageKey || !fp) return '';
    const map = readLastMap(storageKey, storage);
    return typeof map[fp] === 'string' ? map[fp] : '';
  },
  set(storageKey: string, folderPath: string, slot: string, storage?: StorageLike): void {
    const fp = norm(folderPath);
    if (!storageKey || !fp) return;
    const map = readLastMap(storageKey, storage);
    if (slot) map[fp] = String(slot);
    else delete map[fp];
    writeLastMap(storageKey, map, storage);
  },
  rememberActive<T>(
    storageKey: string,
    mutexFolders: readonly string[] | Set<string>,
    rules: readonly T[],
    opts: RuleFolderAccessors<T> & { storage?: StorageLike } = {},
  ): void {
    const sorted = sortedMutexPaths(mutexFolders);
    if (!storageKey || !sorted.length) return;
    const getFolder = opts.getFolder ?? defaultGetFolder;
    const getId = opts.getId ?? defaultGetId;
    const isEnabled = opts.isEnabled ?? defaultIsEnabled;
    const map = readLastMap(storageKey, opts.storage);
    for (const m of sorted) {
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        if (!r || !isEnabled(r)) continue;
        const slot = directSlotOf(getFolder(r), m, getId(r, i));
        if (slot) {
          map[m] = slot;
          break;
        }
      }
    }
    writeLastMap(storageKey, map, opts.storage);
  },
  renamePrefix(storageKey: string, oldPrefix: string, newPrefix: string, storage?: StorageLike): void {
    if (!storageKey) return;
    const oldP = norm(oldPrefix);
    const newP = norm(newPrefix);
    if (!oldP) return;
    const map = readLastMap(storageKey, storage);
    let changed = false;
    for (const k of Object.keys(map)) {
      if (isSameOrDescendant(k, oldP)) {
        const nk = renamePrefix(k, oldP, newP);
        if (nk !== k) {
          map[nk] = map[k];
          delete map[k];
          changed = true;
        }
      }
    }
    if (changed) writeLastMap(storageKey, map, storage);
  },
  removePrefix(storageKey: string, targetPrefix: string, storage?: StorageLike): void {
    if (!storageKey) return;
    const tp = norm(targetPrefix);
    if (!tp) return;
    const map = readLastMap(storageKey, storage);
    let changed = false;
    for (const k of Object.keys(map)) {
      if (isSameOrDescendant(k, tp)) {
        delete map[k];
        changed = true;
      }
    }
    if (changed) writeLastMap(storageKey, map, storage);
  },
};

export function formatFolderOptions(folders: readonly string[], rootLabel = '/'): FolderOption[] {
  const list = ensureAncestors(folders);
  const out: FolderOption[] = [{ value: '', label: rootLabel || '/', depth: 0 }];
  for (const fp of list) {
    const d = depth(fp);
    const pad = d > 0 ? `${'\u3000'.repeat(Math.min(d, 6))}\u2514 ` : '';
    out.push({ value: fp, label: `${pad}${base(fp)}`, depth: d });
  }
  return out;
}

// ============================================================
// Export / Import Folder Helpers
// ============================================================

export function collectExport<T>(
  folders: readonly string[],
  rules: readonly T[],
  selFolders: readonly string[],
  selRuleIds: readonly string[],
  opts: RuleFolderAccessors<T> & { scoped?: boolean } = {},
): ExportCollectionResult<T> {
  const getFolder = opts.getFolder ?? defaultGetFolder;
  const getId = opts.getId ?? defaultGetId;
  const allFolders = ensureAncestors(folders);
  if (!opts.scoped) {
    return { folders: allFolders, rules: [...rules] };
  }
  const selF = selFolders.map(norm).filter(Boolean);
  const idSet = new Set(selRuleIds);
  const pickedRules = rules.filter((r, idx) => {
    if (!r) return false;
    if (idSet.has(getId(r, idx))) return true;
    const rf = norm(getFolder(r));
    return Boolean(rf && selF.some((f) => isSameOrDescendant(rf, f)));
  });
  const usedSet = new Set<string>();
  const markWithAncestors = (fp: string): void => {
    const n = norm(fp);
    if (!n) return;
    for (const a of ancestors(n)) usedSet.add(a);
    usedSet.add(n);
  };
  selF.forEach(markWithAncestors);
  for (const fp of allFolders) {
    if (selF.some((f) => isSameOrDescendant(fp, f))) markWithAncestors(fp);
  }
  for (const r of pickedRules) {
    const rf = norm(getFolder(r));
    if (rf) markWithAncestors(rf);
  }
  return {
    folders: allFolders.filter((fp) => usedSet.has(fp)),
    rules: pickedRules,
  };
}

export function planImportFolders(
  existingFolders: readonly string[],
  incomingFolders: readonly string[],
  uniqNameFn?: (baseName: string, exists: (name: string) => boolean) => string,
): ImportFolderPlan {
  const uniq =
    uniqNameFn ??
    ((baseName: string, exists: (name: string) => boolean): string => {
      if (!exists(baseName)) return baseName;
      let i = 1;
      while (exists(`${baseName} (${i})`)) i++;
      return `${baseName} (${i})`;
    });
  const existingSet = new Set(ensureAncestors(existingFolders));
  const incoming = ensureAncestors(incomingFolders);
  const rootMap = new Map<string, string>();
  const pathMap = new Map<string, string>();
  const added: string[] = [];

  const allocRoot = (top: string): string => {
    const hit = rootMap.get(top);
    if (hit !== undefined) return hit;
    const mapped = uniq(top, (x) => existingSet.has(x));
    rootMap.set(top, mapped);
    existingSet.add(mapped);
    return mapped;
  };

  const registerPath = (rawPath: string): string => {
    const n = norm(rawPath);
    if (!n) return '';
    const hit = pathMap.get(n);
    if (hit !== undefined) return hit;
    const top = n.split('/')[0];
    const mappedTop = allocRoot(top);
    const mapped = renamePrefix(n, top, mappedTop);
    const parts = mapped.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const seg = parts.slice(0, i).join('/');
      if (!existingSet.has(seg)) existingSet.add(seg);
      if (!added.includes(seg)) added.push(seg);
    }
    pathMap.set(n, mapped);
    return mapped;
  };

  incoming.forEach(registerPath);
  return {
    addedFolders: added,
    mapFolder: (raw: string) => registerPath(raw),
  };
}

// ============================================================
// Pure Drag-Reorder / Cross-Folder Move Helpers
// ============================================================

export function computeDropContext(
  above: DropRowInfo | null,
  below: DropRowInfo | null,
  dropToRoot: boolean,
): DropContext {
  if (dropToRoot || !above) {
    return { targetFolder: '', previewDepth: 0 };
  }
  if (above.kind === 'folder') {
    const af = norm(above.folder);
    const belowInsideAbove = Boolean(
      below &&
        ((below.kind === 'folder' && norm(below.folder) !== af && isSameOrDescendant(below.folder, af)) ||
          (below.kind === 'rule' && isSameOrDescendant(below.folder, af))),
    );
    if (belowInsideAbove) {
      return { targetFolder: af, previewDepth: depth(af) + 1 };
    }
    return { targetFolder: parent(af), previewDepth: depth(af) };
  }
  const rf = norm(above.folder);
  return { targetFolder: rf, previewDepth: rf ? depth(rf) + 1 : 0 };
}

export function planRuleDrop(input: PlanRuleDropInput): PlanRuleDropResult {
  const { ids, origFolder, intoFolder, dropToRoot, destFolder, above, below, posChanged } = input;
  if (intoFolder !== null) {
    return { shouldCommit: true, destFolder: norm(intoFolder), ref: null };
  }
  const target = dropToRoot ? '' : norm(destFolder);
  const folderChanged = target !== norm(origFolder) || ids.length > 1;
  if (!posChanged && !folderChanged) {
    return { shouldCommit: false, destFolder: target, ref: null };
  }
  let ref: RuleDropRef = null;
  if (below && below.kind === 'rule' && norm(below.folder) === target) {
    ref = { pos: 'before', refId: below.id };
  } else if (above && above.kind === 'rule' && norm(above.folder) === target) {
    ref = { pos: 'after', refId: above.id };
  }
  if (!posChanged && !ref && target === norm(origFolder)) {
    return { shouldCommit: false, destFolder: target, ref: null };
  }
  return { shouldCommit: true, destFolder: target, ref };
}

export function planFolderDrop(input: PlanFolderDropInput): PlanFolderDropResult {
  const src = norm(input.srcFolder);
  const origParent = parent(src);
  if (input.intoFolder !== null) {
    const into = norm(input.intoFolder);
    if (into === origParent || isSameOrDescendant(into, src)) {
      return { shouldCommit: false, rejected: true, destParent: origParent, ref: null };
    }
    return { shouldCommit: true, rejected: false, destParent: into, ref: null };
  }
  const destParent = input.dropToRoot ? '' : norm(input.destFolder);
  if (destParent && isSameOrDescendant(destParent, src)) {
    return { shouldCommit: false, rejected: true, destParent: origParent, ref: null };
  }
  const parentChanged = destParent !== origParent;
  if (!input.posChanged && !parentChanged) {
    return { shouldCommit: false, rejected: false, destParent, ref: null };
  }
  let ref: FolderDropRef = null;
  if (input.below && input.below.kind === 'folder' && parent(input.below.folder) === destParent) {
    ref = { insertBefore: norm(input.below.folder) };
  } else if (input.above && input.above.kind === 'folder' && parent(input.above.folder) === destParent) {
    ref = { insertAfter: norm(input.above.folder) };
  }
  return { shouldCommit: true, rejected: false, destParent, ref };
}
