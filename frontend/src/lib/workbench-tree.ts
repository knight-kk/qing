// ============================================================
// 7-group Workbench sidebar tree builder (Spec #1 / Ticket #4).
// Groups:
//   1. favorites (localStorage key: qing.workbench.tree)
//   2. bookmarks (localStorage key: qing.workbench.tree)
//   3. devices   (deviceName / clientModel / clientIP)
//   4. sources   (user | ai-local | ai-driven | replay)
//   5. apps      (appName / appPackage)
//   6. domains   (host with counts)
//   7. struct    (scheme://host -> nested path segments with counts)
//
// Reads & writes legacy-compatible `qing.workbench.tree` shape (`fav`, `bm`,
// `active`, `structOpen`, `open`) without embedding CJK literals.
// ============================================================
import {
  getFlowAppKey,
  getFlowDeviceKey,
  getFlowHost,
  getFlowSourceKey,
  getFlowStructParts,
  type FlowSourceKey,
  type FlowSummary,
  type StorageLike,
} from './flow-filter';

export const WORK_TREE_STORAGE_KEY = 'qing.workbench.tree';
export const SIDEBAR_WIDTH_STORAGE_KEY = 'qing.workbench.sidebarWidth';
export const SIDEBAR_COLLAPSED_STORAGE_KEY = 'qing.workbench.sidebarCollapsed';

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

interface LegacyFolder {
  id: string;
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
  groupOpen: Record<WorkbenchGroupId, boolean>;
  structOpen: Record<string, boolean>;
  rawLegacy?: LegacyWorkTree;
}

export interface TreeFacetItem {
  key: string;
  label: string;
  count: number;
}

export interface TreeSourceItem {
  key: FlowSourceKey;
  count: number;
}

export interface TreeDomainItem {
  host: string;
  count: number;
}

export interface TreeBookmarkItem {
  domain: string;
  count: number;
}

export interface TreeStructNode {
  path: string;
  label: string;
  count: number;
  depth: number;
  children: TreeStructNode[];
}

export interface WorkbenchTreeModel {
  favorites: {
    count: number;
    ids: string[];
  };
  bookmarks: {
    domains: TreeBookmarkItem[];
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

function extractFavIds(raw: LegacyWorkTree): string[] {
  const out = new Set<string>();
  const folders = Array.isArray(raw.fav) ? raw.fav : [];
  for (const fo of folders) {
    if (!fo || !Array.isArray(fo.items)) continue;
    for (const item of fo.items) {
      if (typeof item === 'string' && item.trim()) {
        out.add(item.trim());
      } else if (item && typeof item === 'object' && 'id' in item) {
        const id = String((item as { id?: unknown }).id ?? '').trim();
        if (id) out.add(id);
      }
    }
  }
  return Array.from(out);
}

function extractBookmarkDomains(raw: LegacyWorkTree): string[] {
  const out = new Set<string>();
  const folders = Array.isArray(raw.bm) ? raw.bm : [];
  for (const fo of folders) {
    if (!fo || !Array.isArray(fo.items)) continue;
    for (const item of fo.items) {
      if (typeof item === 'string' && item.trim()) {
        out.add(item.trim().toLowerCase());
      } else if (item && typeof item === 'object' && 'domain' in item) {
        const d = String((item as { domain?: unknown }).domain ?? '').trim().toLowerCase();
        if (d) out.add(d);
      }
    }
  }
  return Array.from(out);
}

export function loadWorkbenchTreeState(
  storage: StorageLike | null = defaultStorage(),
): WorkbenchTreePersisted {
  const base: WorkbenchTreePersisted = {
    favoriteIds: [],
    bookmarkedDomains: [],
    groupOpen: { ...DEFAULT_GROUP_OPEN },
    structOpen: {},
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

    return {
      favoriteIds: extractFavIds(raw),
      bookmarkedDomains: extractBookmarkDomains(raw),
      groupOpen,
      structOpen: raw.structOpen && typeof raw.structOpen === 'object' ? { ...raw.structOpen } : {},
      rawLegacy: raw,
    };
  } catch {
    return base;
  }
}

function collectFolderIds(folders: readonly LegacyFolder[], field: 'id' | 'domain'): Set<string> {
  const out = new Set<string>();
  for (const fo of folders) {
    if (!fo || !Array.isArray(fo.items)) continue;
    for (const item of fo.items) {
      if (typeof item === 'string' && item.trim()) {
        out.add(field === 'domain' ? item.trim().toLowerCase() : item.trim());
      } else if (item && typeof item === 'object' && field in item) {
        const val = String((item as Record<string, unknown>)[field] ?? '').trim();
        if (val) out.add(field === 'domain' ? val.toLowerCase() : val);
      }
    }
  }
  return out;
}

export function saveWorkbenchTreeState(
  state: WorkbenchTreePersisted,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const prev = state.rawLegacy ?? {};
    const prevFavFolders = Array.isArray(prev.fav) && prev.fav.length > 0 ? prev.fav.slice() : [{ id: 'fav:my', builtin: true, open: true, items: [] }];
    const prevBmFolders = Array.isArray(prev.bm) && prev.bm.length > 0 ? prev.bm.slice() : [{ id: 'bm:my', builtin: true, open: true, items: [] }];

    // Preserve multi-folder legacy entries: keep items living in folders 1..N-1 in place
    // (dropping any that were removed from state), and place remaining items in folder 0.
    const favKeep = new Set(state.favoriteIds);
    const favRestFolders = prevFavFolders.slice(1).map((fo) => ({
      ...fo,
      items: Array.isArray(fo.items)
        ? fo.items.filter((item) => {
            const id =
              typeof item === 'string'
                ? item.trim()
                : item && typeof item === 'object' && 'id' in item
                  ? String((item as { id?: unknown }).id ?? '').trim()
                  : '';
            return Boolean(id && favKeep.has(id));
          })
        : [],
    }));
    const favInRest = collectFolderIds(favRestFolders, 'id');
    const favRootItems = state.favoriteIds.filter((id) => !favInRest.has(id));
    const nextFavFolders = [
      { ...prevFavFolders[0], id: prevFavFolders[0].id || 'fav:my', builtin: true, items: favRootItems },
      ...favRestFolders,
    ];

    const bmKeep = new Set(state.bookmarkedDomains.map((d) => d.toLowerCase()));
    const bmRestFolders = prevBmFolders.slice(1).map((fo) => ({
      ...fo,
      items: Array.isArray(fo.items)
        ? fo.items.filter((item) => {
            const d =
              typeof item === 'string'
                ? item.trim().toLowerCase()
                : item && typeof item === 'object' && 'domain' in item
                  ? String((item as { domain?: unknown }).domain ?? '').trim().toLowerCase()
                  : '';
            return Boolean(d && bmKeep.has(d));
          })
        : [],
    }));
    const bmInRest = collectFolderIds(bmRestFolders, 'domain');
    const bmRootItems = state.bookmarkedDomains.filter((d) => !bmInRest.has(d.toLowerCase()));
    const nextBmFolders = [
      { ...prevBmFolders[0], id: prevBmFolders[0].id || 'bm:my', builtin: true, items: bmRootItems },
      ...bmRestFolders,
    ];

    const nextLegacy: LegacyWorkTree = {
      ...prev,
      fav: nextFavFolders,
      bm: nextBmFolders,
      open: { ...(prev.open ?? {}), ...state.groupOpen },
      structOpen: { ...state.structOpen },
      active: {
        fav: prev.active?.fav || 'fav:my',
        bm: prev.active?.bm || 'bm:my',
      },
    };
    storage.setItem(WORK_TREE_STORAGE_KEY, JSON.stringify(nextLegacy));
  } catch {
    /* ignore quota errors */
  }
}

export function toggleFavoriteFlow(
  state: WorkbenchTreePersisted,
  flowId: string,
): WorkbenchTreePersisted {
  const id = String(flowId).trim();
  if (!id) return state;
  const exists = state.favoriteIds.includes(id);
  const favoriteIds = exists
    ? state.favoriteIds.filter((item) => item !== id)
    : [...state.favoriteIds, id];
  return { ...state, favoriteIds };
}

export function toggleBookmarkDomain(
  state: WorkbenchTreePersisted,
  domain: string,
): WorkbenchTreePersisted {
  const d = domain.trim().toLowerCase();
  if (!d) return state;
  const exists = state.bookmarkedDomains.includes(d);
  const bookmarkedDomains = exists
    ? state.bookmarkedDomains.filter((item) => item !== d)
    : [...state.bookmarkedDomains, d];
  return { ...state, bookmarkedDomains };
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

function sortByCountThenLabel<T extends { count: number }>(
  items: T[],
  getLabel: (item: T) => string,
): T[] {
  return items.sort((a, b) => {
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

export function buildWorkbenchTree(
  flows: readonly FlowSummary[],
  persisted: WorkbenchTreePersisted,
): WorkbenchTreeModel {
  const favSet = new Set(persisted.favoriteIds);
  const deviceCounts = new Map<string, number>();
  const sourceCounts = new Map<FlowSourceKey, number>();
  const appCounts = new Map<string, number>();
  const domainCounts = new Map<string, number>();
  const structRoots = new Map<string, InternalStructNode>();

  let activeFavCount = 0;

  for (let i = 0; i < flows.length; i++) {
    const f = flows[i];
    if (favSet.has(f.id)) activeFavCount += 1;

    const dev = getFlowDeviceKey(f);
    deviceCounts.set(dev, (deviceCounts.get(dev) ?? 0) + 1);

    const src = getFlowSourceKey(f);
    sourceCounts.set(src, (sourceCounts.get(src) ?? 0) + 1);

    const app = getFlowAppKey(f);
    if (app) {
      appCounts.set(app, (appCounts.get(app) ?? 0) + 1);
    }

    const host = getFlowHost(f);
    if (host) {
      domainCounts.set(host, (domainCounts.get(host) ?? 0) + 1);
    }

    const parts = getFlowStructParts(f);
    if (parts) {
      let root = structRoots.get(parts.origin);
      if (!root) {
        root = {
          path: parts.origin,
          label: parts.origin,
          count: 0,
          depth: 0,
          children: new Map(),
        };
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
          child = {
            path: curPath,
            label: seg,
            count: 0,
            depth: s + 1,
            children: new Map(),
          };
          cur.children.set(seg, child);
        }
        child.count += 1;
        cur = child;
      }
    }
  }

  const bookmarkDomains: TreeBookmarkItem[] = persisted.bookmarkedDomains.map((d) => ({
    domain: d,
    count: domainCounts.get(d) ?? 0,
  }));

  const devices = sortByCountThenLabel(
    Array.from(deviceCounts.entries()).map(([key, count]) => ({ key, label: key, count })),
    (item) => item.label,
  );

  const sourceOrder: FlowSourceKey[] = ['user', 'ai-local', 'ai-driven', 'replay'];
  const sources: TreeSourceItem[] = sourceOrder
    .filter((key) => (sourceCounts.get(key) ?? 0) > 0)
    .map((key) => ({ key, count: sourceCounts.get(key) ?? 0 }));

  const apps = sortByCountThenLabel(
    Array.from(appCounts.entries()).map(([key, count]) => ({ key, label: key, count })),
    (item) => item.label,
  );

  const domains = sortByCountThenLabel(
    Array.from(domainCounts.entries()).map(([host, count]) => ({ host, count })),
    (item) => item.host,
  );

  return {
    favorites: {
      count: activeFavCount,
      ids: [...persisted.favoriteIds],
    },
    bookmarks: {
      domains: bookmarkDomains,
    },
    devices,
    sources,
    apps,
    domains,
    struct: finalizeStructNodes(structRoots),
  };
}
