// ============================================================
// 7-group Workbench sidebar tree builder (Spec #1 / Ticket #4 + M1-Parity #20).
// Groups:
//   1. favorites (multi custom folders storing metadata snapshots so Clear preserves them)
//   2. bookmarks (multi custom folders with domain CRUD)
//   3. devices   (deviceName / clientModel / clientIP + backend GET/PUT /api/devices aliases)
//   4. sources   (user | ai-local | ai-driven | replay)
//   5. apps      (appName / appPackage + /api/appmeta labels + /api/appicon icons + /api/apppath)
//   6. domains   (host with counts)
//   7. struct    (scheme://host -> nested path segments with counts)
//
// Reads & writes legacy-compatible `qing.workbench.tree` shape (`fav`, `bm`,
// `active`, `structOpen`, `open`) and `qing.workbench.meta` (`pin`, `alias`).
// Zero hardcoded CJK literals.
// ============================================================
import {
  filterFlows,
  getFlowAppKey,
  getFlowDeviceKey,
  getFlowHost,
  getFlowSourceKey,
  getFlowStructParts,
  type FilterContext,
  type FlowFilterState,
  type FlowSourceKey,
  type FlowSummary,
  type StorageLike,
} from './flow-filter';

export const WORK_TREE_STORAGE_KEY = 'qing.workbench.tree';
export const WORK_META_STORAGE_KEY = 'qing.workbench.meta';
export const SIDEBAR_WIDTH_STORAGE_KEY = 'qing.workbench.sidebarWidth';
export const SIDEBAR_COLLAPSED_STORAGE_KEY = 'qing.workbench.sidebarCollapsed';
export const FAV_ROOT_FOLDER_ID = 'fav:my';
export const BM_ROOT_FOLDER_ID = 'bm:my';
export const FAV_ROOT_TAB_ID = 'fav';

export const WORKBENCH_GROUP_IDS = [
  'favorites',
  'bookmarks',
  'devices',
  'sources',
  'apps',
  'domains',
  'struct',
] as const;

export type WorkbenchGroupId = (typeof WORKBENCH_GROUP_IDS)[number];

/** White-listed flow metadata fields stored in favorite snapshots (bodies omitted for storage budget). */
const FAV_SNAPSHOT_KEYS: ReadonlyArray<keyof FlowSummary> = [
  'id',
  'method',
  'url',
  'scheme',
  'host',
  'path',
  'protocol',
  'replay',
  'isWebSocket',
  'isSSE',
  'isGrpc',
  'statusCode',
  'statusText',
  'serverIP',
  'serverPort',
  'clientIP',
  'clientPort',
  'clientAddr',
  'clientModel',
  'deviceName',
  'streamId',
  'connId',
  'reqStartMs',
  'reqEndMs',
  'respStartMs',
  'respEndMs',
  'durationMs',
  'time',
  'reqSize',
  'respSize',
  'totalSize',
  'reqBodySize',
  'respBodySize',
  'reqHeadersSize',
  'respHeadersSize',
  'reqContentType',
  'respContentType',
  'highlight',
  'remark',
  'read',
  'interceptors',
  'interceptorHits',
  'notes',
  'error',
  'directResponse',
  'directUpstream',
  'directUpstreamStatus',
  'directUpstreamError',
  'appName',
  'appPackage',
  'source',
  'origin',
  'aiRuleHit',
  '_urlOnly',
];

export function createFavFlowSnapshot(flow: FlowSummary): FlowSummary {
  const out: Partial<FlowSummary> = {};
  for (const k of FAV_SNAPSHOT_KEYS) {
    const val = flow[k];
    if (val !== undefined) {
      (out as Record<string, unknown>)[k] = val;
    }
  }
  if (!out.id) out.id = String(flow.id || `url:${flow.url || ''}`);
  if (!out.method) out.method = flow.method || 'GET';
  if (out.statusCode === undefined) out.statusCode = flow.statusCode || 0;
  return out as FlowSummary;
}

export interface FavFolderItem {
  id: string;
  url: string;
  host: string;
  method: string;
  at: number;
  flow?: FlowSummary;
}

export interface FavFolder {
  id: string;
  name: string;
  builtin?: boolean;
  open: boolean;
  items: FavFolderItem[];
}

export interface BmFolderItem {
  domain: string;
  at: number;
}

export interface BmFolder {
  id: string;
  name: string;
  builtin?: boolean;
  open: boolean;
  items: BmFolderItem[];
}

export interface WorkbenchMeta {
  pin: Record<string, string[]>;
  alias: Record<string, string>;
}

interface LegacyFolder {
  id: string;
  name?: string;
  builtin?: boolean;
  open?: boolean;
  items: unknown[];
}

interface LegacyWorkTree {
  fav?: LegacyFolder[];
  bm?: LegacyFolder[];
  open?: Record<string, boolean>;
  structOpen?: Record<string, boolean>;
  active?: { fav?: string; bm?: string };
}

export interface WorkbenchTreePersisted {
  favoriteIds: string[];
  bookmarkedDomains: string[];
  favFolders: FavFolder[];
  bmFolders: BmFolder[];
  activeFavFolderId: string;
  activeBmFolderId: string;
  groupOpen: Record<WorkbenchGroupId, boolean>;
  structOpen: Record<string, boolean>;
  meta: WorkbenchMeta;
  rawLegacy?: LegacyWorkTree;
}

export interface TreeFacetItem {
  key: string;
  label: string;
  count: number;
  pinned?: boolean;
  isPkg?: boolean;
}

export interface TreeSourceItem {
  key: FlowSourceKey;
  count: number;
}

export interface TreeDomainItem {
  host: string;
  count: number;
  pinned?: boolean;
}

export interface TreeBookmarkItem {
  domain: string;
  count: number;
  folderId?: string;
}

export interface TreeStructNode {
  path: string;
  label: string;
  count: number;
  depth: number;
  children: TreeStructNode[];
}

export interface TreeFavFolderModel {
  id: string;
  name: string;
  builtin: boolean;
  open: boolean;
  count: number;
  itemIds: string[];
}

export interface TreeBmFolderModel {
  id: string;
  name: string;
  builtin: boolean;
  open: boolean;
  domains: TreeBookmarkItem[];
}

export interface WorkbenchTreeModel {
  favorites: {
    count: number;
    ids: string[];
    folders: TreeFavFolderModel[];
  };
  bookmarks: {
    domains: TreeBookmarkItem[];
    folders: TreeBmFolderModel[];
  };
  devices: TreeFacetItem[];
  sources: TreeSourceItem[];
  apps: TreeFacetItem[];
  domains: TreeDomainItem[];
  struct: TreeStructNode[];
}

const DEFAULT_GROUP_OPEN: Record<WorkbenchGroupId, boolean> = {
  favorites: true,
  bookmarks: true,
  devices: true,
  sources: true,
  apps: true,
  domains: true,
  struct: false,
};

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function normalizeDomain(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .toLowerCase();
}

export function favTabIdOf(folderId: string): string {
  return !folderId || folderId === FAV_ROOT_FOLDER_ID ? FAV_ROOT_TAB_ID : String(folderId);
}

export function favFolderIdOfTab(tabId: string): string {
  if (tabId === FAV_ROOT_TAB_ID) return FAV_ROOT_FOLDER_ID;
  return tabId.startsWith('fav:') ? tabId : '';
}

function normalizeFavItem(raw: unknown): FavFolderItem | null {
  if (typeof raw === 'string' && raw.trim()) {
    const id = raw.trim();
    return { id, url: '', host: '', method: '', at: 0 };
  }
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const flowObj = obj.flow && typeof obj.flow === 'object' ? (obj.flow as FlowSummary) : undefined;
  const id = String(flowObj?.id ?? obj.id ?? (obj.url ? `url:${String(obj.url)}` : '')).trim();
  if (!id) return null;
  return {
    id,
    url: String(obj.url ?? flowObj?.url ?? ''),
    host: String(obj.host ?? flowObj?.host ?? ''),
    method: String(obj.method ?? flowObj?.method ?? ''),
    at: Number(obj.at) || 0,
    flow: flowObj,
  };
}

function normalizeBmItem(raw: unknown): BmFolderItem | null {
  if (typeof raw === 'string' && raw.trim()) {
    const domain = normalizeDomain(raw);
    return domain ? { domain, at: 0 } : null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const domain = normalizeDomain(String(obj.domain ?? ''));
  if (!domain) return null;
  return { domain, at: Number(obj.at) || 0 };
}

function normalizeFavFolders(raw: LegacyFolder[] | undefined): FavFolder[] {
  const out: FavFolder[] = [];
  const arr = Array.isArray(raw) ? raw : [];
  for (let i = 0; i < arr.length; i++) {
    const fo = arr[i];
    if (!fo || typeof fo !== 'object') continue;
    const builtin = Boolean(fo.builtin || fo.id === FAV_ROOT_FOLDER_ID);
    const id = builtin ? FAV_ROOT_FOLDER_ID : String(fo.id || `fav:f${i}`);
    const items: FavFolderItem[] = [];
    const rawItems = Array.isArray(fo.items) ? fo.items : [];
    for (const item of rawItems) {
      const norm = normalizeFavItem(item);
      if (norm) items.push(norm);
    }
    out.push({
      id,
      name: builtin ? '' : String(fo.name || id),
      builtin,
      open: typeof fo.open === 'boolean' ? fo.open : true,
      items,
    });
  }
  if (!out.some((fo) => fo.id === FAV_ROOT_FOLDER_ID)) {
    out.unshift({ id: FAV_ROOT_FOLDER_ID, name: '', builtin: true, open: true, items: [] });
  }
  return out;
}

function normalizeBmFolders(raw: LegacyFolder[] | undefined, activeBmId?: string): BmFolder[] {
  const out: BmFolder[] = [];
  const arr = Array.isArray(raw) ? raw : [];
  for (let i = 0; i < arr.length; i++) {
    const fo = arr[i];
    if (!fo || typeof fo !== 'object') continue;
    const builtin = Boolean(fo.builtin || fo.id === BM_ROOT_FOLDER_ID);
    const id = builtin ? BM_ROOT_FOLDER_ID : String(fo.id || `bm:f${i}`);
    const items: BmFolderItem[] = [];
    const rawItems = Array.isArray(fo.items) ? fo.items : [];
    for (const item of rawItems) {
      const norm = normalizeBmItem(item);
      if (norm) items.push(norm);
    }
    out.push({
      id,
      name: builtin ? '' : String(fo.name || id),
      builtin,
      open: typeof fo.open === 'boolean' ? fo.open : id === (activeBmId || BM_ROOT_FOLDER_ID),
      items,
    });
  }
  if (!out.some((fo) => fo.id === BM_ROOT_FOLDER_ID)) {
    out.unshift({ id: BM_ROOT_FOLDER_ID, name: '', builtin: true, open: true, items: [] });
  }
  return out;
}

function syncDerivedIds(state: WorkbenchTreePersisted): WorkbenchTreePersisted {
  const favSet = new Set<string>();
  for (const fo of state.favFolders) {
    for (const it of fo.items) favSet.add(it.id);
  }
  const bmSet = new Set<string>();
  for (const fo of state.bmFolders) {
    for (const it of fo.items) bmSet.add(it.domain.toLowerCase());
  }
  return {
    ...state,
    favoriteIds: Array.from(favSet),
    bookmarkedDomains: Array.from(bmSet),
  };
}

export function loadWorkbenchMeta(storage: StorageLike | null = defaultStorage()): WorkbenchMeta {
  const empty: WorkbenchMeta = { pin: {}, alias: {} };
  if (!storage) return empty;
  try {
    const raw = JSON.parse(storage.getItem(WORK_META_STORAGE_KEY) || 'null') as Partial<WorkbenchMeta> | null;
    if (!raw || typeof raw !== 'object') return empty;
    return {
      pin: raw.pin && typeof raw.pin === 'object' ? { ...raw.pin } : {},
      alias: raw.alias && typeof raw.alias === 'object' ? { ...raw.alias } : {},
    };
  } catch {
    return empty;
  }
}

export function saveWorkbenchMeta(
  meta: WorkbenchMeta,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(WORK_META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    /* ignore */
  }
}

export function loadWorkbenchTreeState(
  storage: StorageLike | null = defaultStorage(),
): WorkbenchTreePersisted {
  const meta = loadWorkbenchMeta(storage);
  const base: WorkbenchTreePersisted = {
    favoriteIds: [],
    bookmarkedDomains: [],
    favFolders: [{ id: FAV_ROOT_FOLDER_ID, name: '', builtin: true, open: true, items: [] }],
    bmFolders: [{ id: BM_ROOT_FOLDER_ID, name: '', builtin: true, open: true, items: [] }],
    activeFavFolderId: FAV_ROOT_FOLDER_ID,
    activeBmFolderId: BM_ROOT_FOLDER_ID,
    groupOpen: { ...DEFAULT_GROUP_OPEN },
    structOpen: {},
    meta,
  };
  if (!storage) return base;
  try {
    const text = storage.getItem(WORK_TREE_STORAGE_KEY);
    if (!text) return base;
    const raw = JSON.parse(text) as LegacyWorkTree;
    if (!raw || typeof raw !== 'object') return base;

    const groupOpen = { ...DEFAULT_GROUP_OPEN };
    if (raw.open && typeof raw.open === 'object') {
      for (const id of WORKBENCH_GROUP_IDS) {
        if (typeof raw.open[id] === 'boolean') {
          groupOpen[id] = raw.open[id];
        }
      }
    }

    const activeFav = raw.active?.fav || FAV_ROOT_FOLDER_ID;
    const activeBm = raw.active?.bm || BM_ROOT_FOLDER_ID;
    const favFolders = normalizeFavFolders(raw.fav);
    const bmFolders = normalizeBmFolders(raw.bm, activeBm);

    return syncDerivedIds({
      favoriteIds: [],
      bookmarkedDomains: [],
      favFolders,
      bmFolders,
      activeFavFolderId: activeFav,
      activeBmFolderId: activeBm,
      groupOpen,
      structOpen: raw.structOpen && typeof raw.structOpen === 'object' ? { ...raw.structOpen } : {},
      meta,
      rawLegacy: raw,
    });
  } catch {
    return base;
  }
}

export function saveWorkbenchTreeState(
  state: WorkbenchTreePersisted,
  storage: StorageLike | null = defaultStorage(),
): void {
  saveWorkbenchMeta(state.meta, storage);
  if (!storage) return;
  try {
    const prev = state.rawLegacy ?? {};
    const nextFav: LegacyFolder[] = state.favFolders.map((fo) => ({
      id: fo.id,
      ...(fo.builtin ? { builtin: true } : { name: fo.name }),
      open: fo.open,
      items: fo.items.map((it) =>
        it.flow
          ? { id: it.id, url: it.url, host: it.host, method: it.method, at: it.at, flow: it.flow }
          : it.id,
      ),
    }));
    const nextBm: LegacyFolder[] = state.bmFolders.map((fo) => ({
      id: fo.id,
      ...(fo.builtin ? { builtin: true } : { name: fo.name }),
      open: fo.open,
      items: fo.items.map((it) => (it.at > 0 ? { domain: it.domain, at: it.at } : it.domain)),
    }));
    const nextLegacy: LegacyWorkTree = {
      ...prev,
      fav: nextFav,
      bm: nextBm,
      open: { ...(prev.open ?? {}), ...state.groupOpen },
      structOpen: { ...state.structOpen },
      active: {
        fav: state.activeFavFolderId || FAV_ROOT_FOLDER_ID,
        bm: state.activeBmFolderId || BM_ROOT_FOLDER_ID,
      },
    };
    storage.setItem(WORK_TREE_STORAGE_KEY, JSON.stringify(nextLegacy));
  } catch {
    /* ignore quota errors */
  }
}

export function toggleFavoriteFlow(
  state: WorkbenchTreePersisted,
  flowIdOrFlow: string | FlowSummary,
  folderId?: string,
): WorkbenchTreePersisted {
  const isObj = typeof flowIdOrFlow === 'object' && flowIdOrFlow !== null;
  const id = String(isObj ? flowIdOrFlow.id : flowIdOrFlow).trim();
  if (!id) return state;
  const targetFolderId = folderId || state.activeFavFolderId || FAV_ROOT_FOLDER_ID;
  const existsAnywhere = state.favFolders.some((fo) =>
    folderId ? fo.id === folderId && fo.items.some((it) => it.id === id) : fo.items.some((it) => it.id === id),
  );

  let favFolders: FavFolder[];
  if (existsAnywhere) {
    favFolders = state.favFolders.map((fo) => {
      if (folderId && fo.id !== folderId) return fo;
      return { ...fo, items: fo.items.filter((it) => it.id !== id) };
    });
  } else {
    const newItem: FavFolderItem = isObj
      ? {
          id,
          url: flowIdOrFlow.url || '',
          host: getFlowHost(flowIdOrFlow),
          method: flowIdOrFlow.method || '',
          at: Date.now(),
          flow: createFavFlowSnapshot(flowIdOrFlow),
        }
      : { id, url: '', host: '', method: '', at: Date.now() };
    favFolders = state.favFolders.map((fo) => {
      if (fo.id !== targetFolderId) return fo;
      return { ...fo, open: true, items: [...fo.items.filter((it) => it.id !== id), newItem] };
    });
  }
  return syncDerivedIds({ ...state, favFolders });
}

export function addFlowsToFavoriteFolder(
  state: WorkbenchTreePersisted,
  flows: readonly FlowSummary[],
  folderId: string = FAV_ROOT_FOLDER_ID,
): WorkbenchTreePersisted {
  if (flows.length === 0) return state;
  const now = Date.now();
  const favFolders = state.favFolders.map((fo) => {
    if (fo.id !== folderId) return fo;
    const incomingIds = new Set(flows.map((f) => String(f.id)));
    const kept = fo.items.filter((it) => !incomingIds.has(it.id));
    const added: FavFolderItem[] = flows.map((f) => ({
      id: String(f.id),
      url: f.url || '',
      host: getFlowHost(f),
      method: f.method || '',
      at: now,
      flow: createFavFlowSnapshot(f),
    }));
    return { ...fo, open: true, items: [...added, ...kept] };
  });
  return syncDerivedIds({ ...state, favFolders, activeFavFolderId: folderId });
}

export function removeFlowsFromFavoriteFolder(
  state: WorkbenchTreePersisted,
  ids: readonly string[],
  folderId?: string,
): WorkbenchTreePersisted {
  const drop = new Set(ids.map(String));
  const favFolders = state.favFolders.map((fo) => {
    if (folderId && fo.id !== folderId) return fo;
    return { ...fo, items: fo.items.filter((it) => !drop.has(it.id)) };
  });
  return syncDerivedIds({ ...state, favFolders });
}

export function getFavoriteFolderFlows(
  state: WorkbenchTreePersisted,
  folderId: string,
  liveFlows: readonly FlowSummary[] = [],
): FlowSummary[] {
  const fo = state.favFolders.find((f) => f.id === folderId);
  if (!fo) return [];
  const liveById = new Map<string, FlowSummary>();
  for (const f of liveFlows) liveById.set(String(f.id), f);
  const out: FlowSummary[] = [];
  for (const it of fo.items) {
    // Prefer metadata snapshot so Clear preserves favorites; fall back to live flow when snapshot absent
    const snap = it.flow ?? liveById.get(it.id);
    if (snap) out.push(snap);
    else if (it.url) {
      out.push({
        id: it.id,
        url: it.url,
        host: it.host,
        method: it.method || 'GET',
        statusCode: 0,
        _urlOnly: true,
      });
    }
  }
  return out;
}

export function createFavFolder(
  state: WorkbenchTreePersisted,
  name: string,
): { state: WorkbenchTreePersisted; folderId: string } {
  const folderId = `fav:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const folder: FavFolder = { id: folderId, name: name.trim(), builtin: false, open: true, items: [] };
  const next = syncDerivedIds({
    ...state,
    favFolders: [...state.favFolders, folder],
    activeFavFolderId: folderId,
  });
  return { state: next, folderId };
}

export function renameFavFolder(
  state: WorkbenchTreePersisted,
  folderId: string,
  name: string,
): WorkbenchTreePersisted {
  const trimmed = name.trim();
  if (!trimmed) return state;
  return {
    ...state,
    favFolders: state.favFolders.map((fo) =>
      fo.id === folderId && !fo.builtin ? { ...fo, name: trimmed } : fo,
    ),
  };
}

export function deleteFavFolder(
  state: WorkbenchTreePersisted,
  folderId: string,
): WorkbenchTreePersisted {
  const target = state.favFolders.find((fo) => fo.id === folderId);
  if (!target || target.builtin) return state;
  const favFolders = state.favFolders.filter((fo) => fo.id !== folderId);
  const activeFavFolderId =
    state.activeFavFolderId === folderId ? FAV_ROOT_FOLDER_ID : state.activeFavFolderId;
  return syncDerivedIds({ ...state, favFolders, activeFavFolderId });
}

export function toggleBookmarkDomain(
  state: WorkbenchTreePersisted,
  domain: string,
  folderId?: string,
): WorkbenchTreePersisted {
  const d = normalizeDomain(domain);
  if (!d) return state;
  const exists = state.bmFolders.some((fo) =>
    folderId ? fo.id === folderId && fo.items.some((it) => it.domain === d) : fo.items.some((it) => it.domain === d),
  );
  let bmFolders: BmFolder[];
  if (exists) {
    bmFolders = state.bmFolders.map((fo) => {
      if (folderId && fo.id !== folderId) return fo;
      return { ...fo, items: fo.items.filter((it) => it.domain !== d) };
    });
  } else {
    const targetId = folderId || state.activeBmFolderId || BM_ROOT_FOLDER_ID;
    bmFolders = state.bmFolders.map((fo) => {
      if (fo.id !== targetId) return fo;
      return {
        ...fo,
        open: true,
        items: [{ domain: d, at: Date.now() }, ...fo.items.filter((it) => it.domain !== d)],
      };
    });
  }
  return syncDerivedIds({ ...state, bmFolders });
}

export function createBmFolder(
  state: WorkbenchTreePersisted,
  name: string,
): { state: WorkbenchTreePersisted; folderId: string } {
  const folderId = `bm:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const folder: BmFolder = { id: folderId, name: name.trim(), builtin: false, open: true, items: [] };
  const next = syncDerivedIds({
    ...state,
    bmFolders: [...state.bmFolders, folder],
    activeBmFolderId: folderId,
  });
  return { state: next, folderId };
}

export function renameBmFolder(
  state: WorkbenchTreePersisted,
  folderId: string,
  name: string,
): WorkbenchTreePersisted {
  const trimmed = name.trim();
  if (!trimmed) return state;
  return {
    ...state,
    bmFolders: state.bmFolders.map((fo) =>
      fo.id === folderId && !fo.builtin ? { ...fo, name: trimmed } : fo,
    ),
  };
}

export function deleteBmFolder(
  state: WorkbenchTreePersisted,
  folderId: string,
): WorkbenchTreePersisted {
  const target = state.bmFolders.find((fo) => fo.id === folderId);
  if (!target || target.builtin) return state;
  const bmFolders = state.bmFolders.filter((fo) => fo.id !== folderId);
  const activeBmFolderId =
    state.activeBmFolderId === folderId ? BM_ROOT_FOLDER_ID : state.activeBmFolderId;
  return syncDerivedIds({ ...state, bmFolders, activeBmFolderId });
}

export function toggleFolderOpen(
  state: WorkbenchTreePersisted,
  kind: 'fav' | 'bm',
  folderId: string,
): WorkbenchTreePersisted {
  if (kind === 'fav') {
    return {
      ...state,
      favFolders: state.favFolders.map((fo) => (fo.id === folderId ? { ...fo, open: !fo.open } : fo)),
    };
  }
  return {
    ...state,
    bmFolders: state.bmFolders.map((fo) => (fo.id === folderId ? { ...fo, open: !fo.open } : fo)),
  };
}

export function togglePinItem(
  state: WorkbenchTreePersisted,
  group: string,
  value: string,
): WorkbenchTreePersisted {
  const cur = state.meta.pin[group] ?? [];
  const nextArr = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
  return {
    ...state,
    meta: {
      ...state.meta,
      pin: { ...state.meta.pin, [group]: nextArr },
    },
  };
}

export function isItemPinned(state: WorkbenchTreePersisted, group: string, value: string): boolean {
  return Boolean(state.meta.pin[group]?.includes(value));
}

export function setLocalDeviceAlias(
  state: WorkbenchTreePersisted,
  deviceKey: string,
  alias: string,
): WorkbenchTreePersisted {
  const trimmed = alias.trim();
  const nextAlias = { ...state.meta.alias };
  if (trimmed) nextAlias[deviceKey] = trimmed;
  else delete nextAlias[deviceKey];
  return {
    ...state,
    meta: { ...state.meta, alias: nextAlias },
  };
}

export function resolveDeviceLabel(
  deviceKey: string,
  serverAliases: Readonly<Record<string, string>> = {},
  localAliases: Readonly<Record<string, string>> = {},
): string {
  const ip = (deviceKey.match(/(\d+\.\d+\.\d+\.\d+)$/) || [])[1];
  if (ip && serverAliases[ip]) return serverAliases[ip];
  if (localAliases[deviceKey]) return localAliases[deviceKey];
  return deviceKey;
}

export interface DeviceInfo {
  id: string;
  ip: string;
  name?: string;
}

export async function fetchDeviceAliases(): Promise<{
  aliases: Record<string, string>;
  ids: Record<string, string>;
}> {
  try {
    const { getJSON } = await import('./api/http');
    const list = await getJSON<DeviceInfo[]>('/api/devices', { cache: 'no-store' });
    const aliases: Record<string, string> = {};
    const ids: Record<string, string> = {};
    if (Array.isArray(list)) {
      for (const d of list) {
        if (d?.ip && d.id) ids[d.ip] = d.id;
        if (d?.ip && d.name) aliases[d.ip] = d.name;
      }
    }
    return { aliases, ids };
  } catch {
    return { aliases: {}, ids: {} };
  }
}

export async function updateDeviceAliasOnServer(id: string, name: string): Promise<boolean> {
  if (!id) return false;
  try {
    const { putJSON } = await import('./api/http');
    await putJSON('/api/devices', { id, name: name.trim() });
    return true;
  } catch {
    return false;
  }
}

export interface AppMetaPayload {
  apps: Record<string, string>;
  icons: string[];
  rev: number;
}

export async function fetchAppMeta(): Promise<AppMetaPayload | null> {
  try {
    const { getJSON } = await import('./api/http');
    const d = await getJSON<{ apps?: Record<string, string>; icons?: string[]; rev?: number }>(
      '/api/appmeta',
      { cache: 'no-store' },
    );
    if (!d || typeof d.apps !== 'object' || !d.apps) return null;
    return {
      apps: d.apps,
      icons: Array.isArray(d.icons) ? d.icons : [],
      rev: Number(d.rev) || 0,
    };
  } catch {
    return null;
  }
}

export function getAppIconUrl(value: string, isPkg: boolean, rev = 0): string {
  const q = isPkg ? `pkg=${encodeURIComponent(value)}` : `name=${encodeURIComponent(value)}`;
  const path = `/api/appicon?${q}${rev > 0 ? `&_v=${rev}` : ''}`;
  if (typeof location !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:')) {
    return `${location.origin}${path}`;
  }
  return `http://127.0.0.1:9001${path}`;
}

export async function fetchAppPath(name: string): Promise<string> {
  if (!name) return '';
  try {
    const { getJSON } = await import('./api/http');
    const d = await getJSON<{ path?: string }>(`/api/apppath?name=${encodeURIComponent(name)}`, {
      cache: 'no-store',
    });
    return d?.path || '';
  } catch {
    return '';
  }
}

export function toggleGroupOpen(
  state: WorkbenchTreePersisted,
  groupId: WorkbenchGroupId,
): WorkbenchTreePersisted {
  return {
    ...state,
    groupOpen: {
      ...state.groupOpen,
      [groupId]: !state.groupOpen[groupId],
    },
  };
}

export function toggleStructNodeOpen(
  state: WorkbenchTreePersisted,
  path: string,
  defaultOpen = false,
): WorkbenchTreePersisted {
  const cur = state.structOpen[path] ?? defaultOpen;
  return {
    ...state,
    structOpen: {
      ...state.structOpen,
      [path]: !cur,
    },
  };
}

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return 260;
  return Math.max(180, Math.min(440, Math.round(width)));
}

function sortByPinCountLabel<T extends { count: number; pinned?: boolean }>(
  items: T[],
  getLabel: (item: T) => string,
): T[] {
  return items.sort((a, b) => {
    const ap = a.pinned ? 1 : 0;
    const bp = b.pinned ? 1 : 0;
    if (ap !== bp) return bp - ap;
    if (b.count !== a.count) return b.count - a.count;
    return getLabel(a).localeCompare(getLabel(b));
  });
}

interface InternalStructNode {
  path: string;
  label: string;
  count: number;
  depth: number;
  children: Map<string, InternalStructNode>;
}

function finalizeStructNodes(map: Map<string, InternalStructNode>): TreeStructNode[] {
  const nodes = Array.from(map.values()).map((n) => ({
    path: n.path,
    label: n.label,
    count: n.count,
    depth: n.depth,
    children: finalizeStructNodes(n.children),
  }));
  return nodes.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.label.localeCompare(b.label);
  });
}

export interface BuildTreeOptions {
  /** Active filter state used to compute cross-group intersection counts (excluding each group's own selection). */
  filter?: FlowFilterState;
  filterContext?: FilterContext;
  /** Device IP -> alias map from GET /api/devices. */
  serverDeviceAliases?: Readonly<Record<string, string>>;
  /** Mobile app package -> display label map from GET /api/appmeta. */
  appMeta?: Readonly<Record<string, string>>;
}

function filterExcludingGroup(
  flows: readonly FlowSummary[],
  filter: FlowFilterState | undefined,
  ctx: FilterContext | undefined,
  excludeKey: keyof FlowFilterState['tree'],
): readonly FlowSummary[] {
  if (!filter || !ctx) return flows;
  const pruned: FlowFilterState = {
    ...filter,
    tree: {
      ...filter.tree,
      [excludeKey]: undefined,
    },
  };
  return filterFlows(flows, pruned, ctx);
}

/**
 * Build the 7-group workbench sidebar tree.
 * When `opts.filter` and `opts.filterContext` are supplied, each group's facet
 * counts reflect cross-group intersection excluding that group's own selection.
 * Pinned devices, apps, and domains remain visible with count=0 after Clear!
 */
export function buildWorkbenchTree(
  flows: readonly FlowSummary[],
  persisted: WorkbenchTreePersisted,
  opts?: BuildTreeOptions,
): WorkbenchTreeModel {
  const favSet = new Set(persisted.favoriteIds);
  const serverAliases = opts?.serverDeviceAliases ?? {};
  const appMeta = opts?.appMeta ?? {};
  const pinnedDevices = new Set(persisted.meta.pin.devices ?? []);
  const pinnedApps = new Set(persisted.meta.pin.apps ?? []);
  const pinnedDomains = new Set(persisted.meta.pin.domains ?? []);

  const devFlows = filterExcludingGroup(flows, opts?.filter, opts?.filterContext, 'devices');
  const srcFlows = filterExcludingGroup(flows, opts?.filter, opts?.filterContext, 'sources');
  const appFlows = filterExcludingGroup(flows, opts?.filter, opts?.filterContext, 'apps');
  const domFlows = filterExcludingGroup(flows, opts?.filter, opts?.filterContext, 'domains');
  const bmFlows = filterExcludingGroup(flows, opts?.filter, opts?.filterContext, 'bookmarkDomains');
  const structFlows = filterExcludingGroup(flows, opts?.filter, opts?.filterContext, 'structPrefixes');

  const deviceCounts = new Map<string, number>();
  for (const f of devFlows) {
    const dev = getFlowDeviceKey(f);
    deviceCounts.set(dev, (deviceCounts.get(dev) ?? 0) + 1);
  }
  for (const p of pinnedDevices) {
    if (!deviceCounts.has(p)) deviceCounts.set(p, 0);
  }

  const sourceCounts = new Map<FlowSourceKey, number>();
  for (const f of srcFlows) {
    const src = getFlowSourceKey(f);
    sourceCounts.set(src, (sourceCounts.get(src) ?? 0) + 1);
  }

  const appCounts = new Map<string, { count: number; isPkg: boolean }>();
  for (const f of appFlows) {
    const app = getFlowAppKey(f);
    if (!app) continue;
    const isPkg = Boolean(f.appPackage && f.appPackage.trim());
    const prev = appCounts.get(app);
    appCounts.set(app, { count: (prev?.count ?? 0) + 1, isPkg: prev?.isPkg || isPkg });
  }
  for (const p of pinnedApps) {
    if (!appCounts.has(p)) appCounts.set(p, { count: 0, isPkg: p.includes('.') && !p.toLowerCase().endsWith('.exe') });
  }

  const domainCounts = new Map<string, number>();
  for (const f of domFlows) {
    const host = getFlowHost(f);
    if (host) domainCounts.set(host, (domainCounts.get(host) ?? 0) + 1);
  }
  for (const p of pinnedDomains) {
    if (!domainCounts.has(p)) domainCounts.set(p, 0);
  }

  const bmDomainCounts = new Map<string, number>();
  for (const f of bmFlows) {
    const host = getFlowHost(f);
    if (host) bmDomainCounts.set(host, (bmDomainCounts.get(host) ?? 0) + 1);
  }

  const structRoots = new Map<string, InternalStructNode>();
  for (const f of structFlows) {
    const parts = getFlowStructParts(f);
    if (!parts) continue;
    let root = structRoots.get(parts.origin);
    if (!root) {
      root = { path: parts.origin, label: parts.origin, count: 0, depth: 0, children: new Map() };
      structRoots.set(parts.origin, root);
    }
    root.count += 1;
    let cur = root;
    let curPath = parts.origin;
    for (let s = 0; s < parts.segments.length; s++) {
      const seg = parts.segments[s];
      curPath = `${curPath}/${seg}`;
      let child = cur.children.get(seg);
      if (!child) {
        child = { path: curPath, label: seg, count: 0, depth: s + 1, children: new Map() };
        cur.children.set(seg, child);
      }
      child.count += 1;
      cur = child;
    }
  }

  // Favorite folder counts: use snapshot items count so Clear preserves them!
  const activeLiveFavCount = flows.reduce((acc, f) => acc + (favSet.has(f.id) ? 1 : 0), 0);
  const favFolders: TreeFavFolderModel[] = persisted.favFolders.map((fo) => ({
    id: fo.id,
    name: fo.name,
    builtin: Boolean(fo.builtin),
    open: fo.open,
    count: fo.items.length,
    itemIds: fo.items.map((it) => it.id),
  }));

  const bmFolders: TreeBmFolderModel[] = persisted.bmFolders.map((fo) => ({
    id: fo.id,
    name: fo.name,
    builtin: Boolean(fo.builtin),
    open: fo.open,
    domains: fo.items.map((it) => ({
      domain: it.domain,
      count: bmDomainCounts.get(it.domain) ?? 0,
      folderId: fo.id,
    })),
  }));

  const bookmarkDomains: TreeBookmarkItem[] = persisted.bookmarkedDomains.map((d) => ({
    domain: d,
    count: bmDomainCounts.get(d) ?? 0,
  }));

  const devices = sortByPinCountLabel(
    Array.from(deviceCounts.entries()).map(([key, count]) => ({
      key,
      label: resolveDeviceLabel(key, serverAliases, persisted.meta.alias),
      count,
      ...(pinnedDevices.has(key) ? { pinned: true } : {}),
    })),
    (item) => item.label,
  );

  const sourceOrder: FlowSourceKey[] = ['user', 'ai-local', 'ai-driven', 'replay'];
  const sources: TreeSourceItem[] = sourceOrder
    .filter((key) => (sourceCounts.get(key) ?? 0) > 0)
    .map((key) => ({ key, count: sourceCounts.get(key) ?? 0 }));

  const apps = sortByPinCountLabel(
    Array.from(appCounts.entries()).map(([key, info]) => {
      const label = info.isPkg
        ? appMeta[key] || key
        : /\.exe$/i.test(key)
          ? key.slice(0, -4)
          : key;
      return {
        key,
        label,
        count: info.count,
        ...(pinnedApps.has(key) ? { pinned: true } : {}),
        ...(info.isPkg ? { isPkg: true } : {}),
      };
    }),
    (item) => item.label,
  );

  const domains = sortByPinCountLabel(
    Array.from(domainCounts.entries()).map(([host, count]) => ({
      host,
      count,
      ...(pinnedDomains.has(host) ? { pinned: true } : {}),
    })),
    (item) => item.host,
  );

  return {
    favorites: {
      count: activeLiveFavCount > 0 ? activeLiveFavCount : persisted.favoriteIds.length,
      ids: [...persisted.favoriteIds],
      folders: favFolders,
    },
    bookmarks: {
      domains: bookmarkDomains,
      folders: bmFolders,
    },
    devices,
    sources,
    apps,
    domains,
    struct: finalizeStructNodes(structRoots),
  };
}

/**
 * 400ms throttled scheduler for in-place sidebar refresh under burst traffic.
 */
export function createThrottledRefresh(fn: () => void, intervalMs = 400): {
  schedule(): void;
  cancel(): void;
  flush(): void;
} {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastRun = 0;

  function run(): void {
    timer = null;
    lastRun = Date.now();
    fn();
  }

  return {
    schedule(): void {
      if (timer !== null) return;
      const elapsed = Date.now() - lastRun;
      const wait = Math.max(0, intervalMs - elapsed);
      timer = setTimeout(run, wait);
    },
    cancel(): void {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
    flush(): void {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      run();
    },
  };
}
