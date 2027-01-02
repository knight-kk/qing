<script lang="ts">
  // Live & Archive Capture Workspace (Spec #1 / Ticket #4 + M1-Parity #20).
  // Integrates:
  // - 7-group WorkbenchSidebar (multi fav/bm folders, pin, aliases, app icons, cross-group counts)
  // - FlowTabsBar (dynamic debug/favorites/fav-folder/history/file tabs, drag reorder, wheel scroll, context menu)
  // - StructuredSearchBar (10-row builder, server full-text + chunked search + #stFind progress)
  // - FlowVirtualList (32+ columns, header menu, sort, resize, reorder, highlights, unread, Load Older)
  // - 22-item flow context menu + 6 lazy-loaded helper modals (UrlView, CodeGen, Replay, EditResend, AutoHighlight, MergeHar)
  import { onDestroy, onMount, untrack, type Component, type Snippet } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import { deleteJSON, getJSON } from '../../lib/api/http';
  import {
    applySavedPreset,
    buildActiveFilterChips,
    clearAllFilters,
    createEmptyFilter,
    deleteSavedPreset,
    filterFlows,
    loadSavedPresets,
    removeFilterChip,
    saveSavedPresets,
    type ContentTypeFilter,
    type FilterChip,
    type FilterContext,
    type FlowFilterState,
    type FlowSummary,
    type FlowTab,
    type ProtocolFilter,
    type SavedFilterPreset,
    type StatusFilter,
  } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import { confirmDialog, nameDialog } from '../../lib/ui/dialog-service';
  import { toast, toastError } from '../../lib/ui/toast';
  import {
    addFlowsToFavoriteFolder,
    buildWorkbenchTree,
    clampSidebarWidth,
    createBmFolder,
    createFavFolder,
    createThrottledRefresh,
    deleteBmFolder,
    deleteFavFolder,
    FAV_ROOT_FOLDER_ID,
    favFolderIdOfTab,
    favTabIdOf,
    fetchAppMeta,
    fetchAppPath,
    fetchDeviceAliases,
    getFavoriteFolderFlows,
    loadWorkbenchTreeState,
    normalizeDomain,
    removeFlowsFromFavoriteFolder,
    renameBmFolder,
    renameFavFolder,
    saveWorkbenchTreeState,
    setLocalDeviceAlias,
    SIDEBAR_COLLAPSED_STORAGE_KEY,
    SIDEBAR_WIDTH_STORAGE_KEY,
    toggleBookmarkDomain,
    toggleFavoriteFlow,
    toggleFolderOpen,
    toggleGroupOpen,
    togglePinItem,
    toggleStructNodeOpen,
    updateDeviceAliasOnServer,
    type WorkbenchGroupId,
    type WorkbenchTreePersisted,
  } from '../../lib/workbench-tree';
  import {
    applyColumnPrefsDoc,
    loadColumnPrefs,
    loadListUiFromServer,
    pushListUiPatch,
    saveColumnPrefs,
    type ColumnState,
  } from '../capture/flow-columns';
  import { buildCurlCommand } from '../capture/flow-codegen';
  import { openFlowContextMenu } from '../capture/flow-context-menu';
  import {
    countAutoHighlightConditions,
    createReadBatchWriter,
    diffBaseSignal,
    evaluateAutoHighlight,
    fetchAutoHighlightConfig,
    setFlowsHighlight,
    setFlowsRead,
    setFlowsRemark,
    type AutoHighlightConfig,
    type HighlightColor,
  } from '../capture/flow-highlights';
  import {
    closeImportTabOnServer,
    consumePendingExternalOpenFiles,
    enqueueExternalOpenPaths,
    exportFlowsArchive,
    importDroppedFiles,
    openImportFilePicker,
    type FileTabEntry,
  } from '../capture/flow-import-export';
  import type { MergeHarTabCandidate } from '../capture/MergeHarModal.svelte';
  import {
    createEmptyServerSearchState,
    createSearchRule,
    FIND_SERVER_FIELDS,
    formatSearchProgress,
    isSearchRuleActive,
    matchesSearchRules,
    runServerSearch,
    type SearchProgressStatus,
    type SearchRule,
    type ServerSearchState,
  } from '../capture/structured-search';
  import StructuredSearchBar from '../capture/StructuredSearchBar.svelte';
  import FlowTabsBar, { type DynamicTabItem } from './FlowTabsBar.svelte';
  import FlowVirtualList from './FlowVirtualList.svelte';
  import WorkbenchSidebar from './WorkbenchSidebar.svelte';

  export interface CaptureCounts {
    total: number;
    visible: number;
    selected: number;
  }

  interface DynamicTabRecord {
    meta: DynamicTabItem;
    flows: FlowSummary[];
  }

  interface TabViewSnapshot {
    filter: FlowFilterState;
    searchRules: SearchRule[];
    searchOrMode: boolean;
    selectedIds: string[];
    primaryId: string;
  }

  interface Props {
    flows: FlowSummary[];
    capturing: boolean;
    selectedFlow?: FlowSummary | null;
    batchId?: string;
    olderLoaded?: number;
    olderDone?: boolean;
    olderBusy?: boolean;
    externalOpenPaths?: readonly string[];
    onSelectFlow?: (flow: FlowSummary | null) => void;
    onCountsChange?: (counts: CaptureCounts) => void;
    onLoadOlder?: () => void;
    onClearLive?: () => void;
    onOpenDetail?: (flow: FlowSummary) => void;
    onHoverPrefetchFlow?: (flow: FlowSummary) => void;
    onSearchProgress?: (progress: SearchProgressStatus) => void;
    onSelectedCountChange?: (count: number) => void;
    onConfigChanged?: (ev: unknown) => void;
    onLocalMetaPatch?: (
      ids: readonly string[],
      patch: Partial<Pick<FlowSummary, 'highlight' | 'remark' | 'read'>>,
    ) => void;
    onRemoveFlowsLocal?: (ids: readonly string[]) => void;
    onMarkLocalRead?: (ids: readonly string[], read: boolean) => void;
    onAppMetaChange?: (apps: Record<string, string>, rev: number) => void;
    detailSlot?: Snippet<[FlowSummary]>;
  }

  let {
    flows,
    capturing,
    selectedFlow = $bindable<FlowSummary | null>(null),
    batchId = '',
    olderLoaded = 0,
    olderDone = false,
    olderBusy = false,
    externalOpenPaths = [],
    onSelectFlow,
    onCountsChange,
    onLoadOlder,
    onClearLive,
    onOpenDetail,
    onHoverPrefetchFlow,
    onSearchProgress,
    onSelectedCountChange,
    onConfigChanged,
    onLocalMetaPatch,
    onRemoveFlowsLocal,
    onMarkLocalRead,
    onAppMetaChange,
    detailSlot,
  }: Props = $props();

  function loadInitialSidebarWidth(): number {
    try {
      const raw = Number(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY));
      if (Number.isFinite(raw) && raw > 0) return clampSidebarWidth(raw);
    } catch {
      /* ignore */
    }
    return 250;
  }

  function loadInitialCollapsed(): boolean {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  // Persisted UI state
  let sidebarWidth = $state(loadInitialSidebarWidth());
  let sidebarCollapsed = $state(loadInitialCollapsed());
  let treePersisted = $state<WorkbenchTreePersisted>(loadWorkbenchTreeState());
  let columnState = $state<ColumnState>(loadColumnPrefs());
  let presets = $state<SavedFilterPreset[]>(loadSavedPresets());

  // Tab & Filter isolation
  let activeTabKey = $state<string>('debug');
  let dynamicRecords = $state<DynamicTabRecord[]>([]);
  let filter = $state<FlowFilterState>(createEmptyFilter('debug'));
  let selectedIds = new SvelteSet<string>();
  const tabSnapshots = new SvelteMap<string, TabViewSnapshot>();

  // Structured search & server search state
  let structuredOpen = $state(false);
  let searchRules = $state<SearchRule[]>([createSearchRule()]);
  let searchOrMode = $state(false);
  let serverSearch = $state<ServerSearchState>(createEmptyServerSearchState());
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let searchAbort: AbortController | null = null;
  let searchGenSeq = 0;
  let lastSeenFlowIds = new SvelteSet<string>();

  const ruleNeedsServer = (r: SearchRule): boolean => FIND_SERVER_FIELDS.has(r.field);

  // Local patches (highlight/remark/read) & deleted set so UI reflects actions even when parent passes raw flows
  let localPatches = $state<Record<string, Partial<Pick<FlowSummary, 'highlight' | 'remark' | 'read'>>>>({});
  let localDeleted = new SvelteSet<string>();

  // Remote metadata (device aliases, appmeta icons/labels, auto-highlight rules, diff base)
  let serverDeviceAliases = $state<Record<string, string>>({});
  let serverDeviceIds = $state<Record<string, string>>({});
  let appMeta = $state<Record<string, string>>({});
  let appMetaRev = $state(0);
  let autoHighlightCfg = $state<AutoHighlightConfig | null>(null);
  let diffBaseId = $state('');

  // Throttled tree computation tick (400ms ceiling under burst traffic)
  let treeVersion = $state(0);
  const treeRefresher = createThrottledRefresh(() => {
    treeVersion += 1;
  }, 400);

  // Lazy-loaded helper modals (loaded only on first open to protect initial bundle)
  let UrlViewModalComp = $state<Component<{ open?: boolean; flow: FlowSummary | null }> | null>(null);
  let CodeGenModalComp = $state<Component<{ open?: boolean; flow: FlowSummary | null }> | null>(null);
  let ReplayModalComp = $state<Component<{ open?: boolean; flows: readonly FlowSummary[]; onReplayed?: (ids: string[]) => void }> | null>(null);
  let EditResendModalComp = $state<Component<{ open?: boolean; flow: FlowSummary | null; blank?: boolean; onSent?: (newFlowId?: string) => void }> | null>(null);
  let AutoHighlightModalComp = $state<Component<{ open?: boolean; onSaved?: (cfg: AutoHighlightConfig) => void }> | null>(null);
  let MergeHarModalComp = $state<Component<{ open?: boolean; tabs: readonly MergeHarTabCandidate[]; initialTabKey?: string }> | null>(null);

  let urlViewOpen = $state(false);
  let urlViewFlow = $state<FlowSummary | null>(null);
  let codeGenOpen = $state(false);
  let codeGenFlow = $state<FlowSummary | null>(null);
  let replayFlows = $state<FlowSummary[]>([]);
  let replayOpen = $state(false);
  let editResendOpen = $state(false);
  let editResendFlow = $state<FlowSummary | null>(null);
  let editResendBlank = $state(false);
  let autoHighlightOpen = $state(false);
  let mergeHarOpen = $state(false);
  let mergeHarInitialKey = $state('');

  const readWriter = createReadBatchWriter(setFlowsRead, 200);

  let selectedId = $derived(selectedFlow?.id ?? '');

  let effectiveBatchId = $derived.by(() => {
    if (activeTabKey.startsWith('batch:file:')) return activeTabKey.slice('batch:file:'.length);
    if (activeTabKey.startsWith('batch:')) return activeTabKey.slice('batch:'.length);
    if (activeTabKey === 'debug') return batchId;
    return '';
  });

  function persistTree(next: WorkbenchTreePersisted): void {
    treePersisted = next;
    saveWorkbenchTreeState(next);
  }

  function persistFiltersToListUi(list: SavedFilterPreset[]): void {
    pushListUiPatch({ filters: list });
  }

  async function refreshAppMeta(): Promise<void> {
    const data = await fetchAppMeta();
    if (!data) return;
    appMeta = data.apps;
    appMetaRev = data.rev;
    onAppMetaChange?.(data.apps, data.rev);
  }

  async function refreshDevices(): Promise<void> {
    const dev = await fetchDeviceAliases();
    serverDeviceAliases = dev.aliases;
    serverDeviceIds = dev.ids;
  }

  async function refreshAutoHighlight(): Promise<void> {
    const res = await fetchAutoHighlightConfig();
    if (res) autoHighlightCfg = res.config;
  }

  function addOrFocusDynamicTab(record: DynamicTabRecord, focus = true): void {
    const idx = dynamicRecords.findIndex((r) => r.meta.key === record.meta.key);
    if (idx >= 0) {
      dynamicRecords = dynamicRecords.map((r, i) => (i === idx ? record : r));
    } else {
      dynamicRecords = [...dynamicRecords, record];
    }
    if (focus) switchTab(record.meta.key);
  }

  function addOrFocusFileTab(tab: FileTabEntry): void {
    const key = `batch:file:${tab.id}`;
    addOrFocusDynamicTab({
      meta: {
        key,
        kind: 'file',
        label: tab.name,
        count: tab.count,
        closable: true,
        loading: tab.loading,
        missing: tab.missing,
        error: tab.loadErr,
        path: tab.path,
      },
      flows: tab.flows ?? [],
    });
  }

  async function openHistoryBatchTab(targetBatchId: string, label?: string): Promise<void> {
    const key = `batch:${targetBatchId}`;
    const existing = dynamicRecords.find((r) => r.meta.key === key);
    if (existing && existing.flows.length > 0) {
      switchTab(key);
      return;
    }
    addOrFocusDynamicTab({
      meta: {
        key,
        kind: 'history',
        label: label || targetBatchId,
        closable: true,
        loading: true,
      },
      flows: [],
    });
    try {
      const list = await getJSON<FlowSummary[] | null>(
        `/api/history/batch/${encodeURIComponent(targetBatchId)}`,
        { cache: 'no-store' },
      );
      const loaded = Array.isArray(list) ? list : [];
      addOrFocusDynamicTab(
        {
          meta: {
            key,
            kind: 'history',
            label: label || targetBatchId,
            count: loaded.length,
            closable: true,
            loading: false,
          },
          flows: loaded,
        },
        false,
      );
    } catch (err) {
      addOrFocusDynamicTab(
        {
          meta: {
            key,
            kind: 'history',
            label: label || targetBatchId,
            closable: true,
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          },
          flows: [],
        },
        false,
      );
    }
  }

  function openFavFolderTab(folderId: string): void {
    const tid = favTabIdOf(folderId);
    if (tid === 'fav') {
      addOrFocusDynamicTab({
        meta: {
          key: 'favorites',
          kind: 'favorites',
          label: t('fx.my_favorites'),
          count: treePersisted.favFolders[0]?.items.length ?? treeModel.favorites.count,
          closable: true,
        },
        flows: [],
      });
      return;
    }
    const fo = treePersisted.favFolders.find((f) => f.id === folderId);
    const key = folderId;
    addOrFocusDynamicTab({
      meta: {
        key,
        kind: 'fav-folder',
        label: fo?.name || folderId,
        count: fo?.items.length ?? 0,
        closable: true,
      },
      flows: [],
    });
  }

  function switchTab(nextKey: string): void {
    if (nextKey === activeTabKey) return;
    tabSnapshots.set(activeTabKey, {
      filter: {
        ...filter,
        protocols: [...filter.protocols],
        contentTypes: [...filter.contentTypes],
        statuses: [...filter.statuses],
        tree: { ...filter.tree },
      },
      searchRules: searchRules.map((r) => ({
        ...r,
        value: Array.isArray(r.value) ? [...r.value] : r.value,
      })),
      searchOrMode,
      selectedIds: Array.from(selectedIds),
      primaryId: selectedFlow?.id ?? '',
    });

    activeTabKey = nextKey;
    const saved = tabSnapshots.get(nextKey);
    const baseTab: FlowTab = nextKey === 'favorites' ? 'favorites' : 'debug';
    if (saved) {
      filter = { ...saved.filter, tab: baseTab };
      searchRules = saved.searchRules;
      searchOrMode = saved.searchOrMode;
      selectedIds.clear();
      for (const id of saved.selectedIds) selectedIds.add(id);
    } else {
      filter = createEmptyFilter(baseTab);
      searchRules = [createSearchRule()];
      searchOrMode = false;
      selectedIds.clear();
    }
    scheduleServerSearch(true);
  }

  function closeDynamicTab(key: string): void {
    const rec = dynamicRecords.find((r) => r.meta.key === key);
    if (!rec || !rec.meta.closable) return;
    if (rec.meta.kind === 'file' && key.startsWith('batch:file:')) {
      void closeImportTabOnServer(key.slice('batch:file:'.length));
    }
    const idx = dynamicRecords.findIndex((r) => r.meta.key === key);
    dynamicRecords = dynamicRecords.filter((r) => r.meta.key !== key);
    tabSnapshots.delete(key);
    if (activeTabKey === key) {
      const fallback = dynamicRecords[Math.min(idx, dynamicRecords.length - 1)]?.meta.key || 'debug';
      switchTab(fallback);
    }
  }

  function closeDynamicTabsBatch(keys: string[]): void {
    if (keys.length === 0) return;
    const drop = new SvelteSet(keys);
    for (const r of dynamicRecords) {
      if (drop.has(r.meta.key) && r.meta.kind === 'file' && r.meta.key.startsWith('batch:file:')) {
        void closeImportTabOnServer(r.meta.key.slice('batch:file:'.length));
      }
      if (drop.has(r.meta.key)) tabSnapshots.delete(r.meta.key);
    }
    dynamicRecords = dynamicRecords.filter((r) => !drop.has(r.meta.key));
    if (drop.has(activeTabKey)) {
      switchTab('debug');
    }
  }

  function reorderDynamicTabs(srcKey: string, dstKey: string): void {
    const si = dynamicRecords.findIndex((r) => r.meta.key === srcKey);
    const di = dynamicRecords.findIndex((r) => r.meta.key === dstKey);
    if (si < 0 || di < 0 || si === di) return;
    const next = dynamicRecords.slice();
    const [moved] = next.splice(si, 1);
    next.splice(di, 0, moved);
    dynamicRecords = next;
  }

  // ============================================================
  // Lazy Modal Loaders
  // ============================================================
  async function openUrlViewModal(flow: FlowSummary): Promise<void> {
    if (!UrlViewModalComp) {
      const mod = await import('../capture/UrlViewModal.svelte');
      UrlViewModalComp = mod.default;
    }
    urlViewFlow = flow;
    urlViewOpen = true;
  }

  async function openCodeGenModal(flow: FlowSummary): Promise<void> {
    if (!CodeGenModalComp) {
      const mod = await import('../capture/CodeGenModal.svelte');
      CodeGenModalComp = mod.default;
    }
    codeGenFlow = flow;
    codeGenOpen = true;
  }

  async function openReplayModal(targetFlows: FlowSummary[]): Promise<void> {
    if (!ReplayModalComp) {
      const mod = await import('../capture/ReplayModal.svelte');
      ReplayModalComp = mod.default;
    }
    replayFlows = targetFlows;
    replayOpen = true;
  }

  async function openEditResendModal(flow: FlowSummary | null, blank = false): Promise<void> {
    if (!EditResendModalComp) {
      const mod = await import('../capture/EditResendModal.svelte');
      EditResendModalComp = mod.default;
    }
    editResendFlow = flow;
    editResendBlank = blank;
    editResendOpen = true;
  }

  async function openAutoHighlightModal(): Promise<void> {
    if (!AutoHighlightModalComp) {
      const mod = await import('../capture/AutoHighlightModal.svelte');
      AutoHighlightModalComp = mod.default;
    }
    autoHighlightOpen = true;
  }

  async function openMergeHarModal(initialKey: string): Promise<void> {
    if (!MergeHarModalComp) {
      const mod = await import('../capture/MergeHarModal.svelte');
      MergeHarModalComp = mod.default;
    }
    mergeHarInitialKey = initialKey;
    mergeHarOpen = true;
  }

  // ============================================================
  // Mutations (highlight, remark, read, favorites, bookmarks, delete)
  // ============================================================
  function patchFlowsLocal(
    targetFlows: readonly FlowSummary[],
    patch: Partial<Pick<FlowSummary, 'highlight' | 'remark' | 'read'>>,
  ): void {
    const ids = targetFlows.map((f) => String(f.id));
    if (ids.length === 0) return;
    onLocalMetaPatch?.(ids, patch);
    const nextPatches = { ...localPatches };
    for (const id of ids) {
      nextPatches[id] = { ...(nextPatches[id] ?? {}), ...patch };
    }
    localPatches = nextPatches;
  }

  async function applyHighlight(targetFlows: FlowSummary[], color: HighlightColor): Promise<void> {
    if (targetFlows.length === 0) return;
    patchFlowsLocal(targetFlows, { highlight: color });
    try {
      await setFlowsHighlight(
        targetFlows.map((f) => f.id),
        color,
      );
    } catch (err) {
      toastError(t('fl.find_highlight'), err);
    }
  }

  async function applyRemark(targetFlows: FlowSummary[], remark: string): Promise<void> {
    if (targetFlows.length === 0) return;
    patchFlowsLocal(targetFlows, { remark });
    try {
      await setFlowsRemark(
        targetFlows.map((f) => f.id),
        remark,
      );
    } catch (err) {
      toastError(t('fx.add_remark'), err);
    }
  }

  async function applyReadState(targetFlows: FlowSummary[], read: boolean): Promise<void> {
    if (targetFlows.length === 0) return;
    const ids = targetFlows.map((f) => f.id);
    patchFlowsLocal(targetFlows, { read });
    onMarkLocalRead?.(ids, read);
    try {
      await setFlowsRead(ids, read);
    } catch {
      /* best-effort */
    }
  }

  async function deleteTargetFlows(targetFlows: FlowSummary[]): Promise<void> {
    if (targetFlows.length === 0) return;
    const ids = targetFlows.map((f) => String(f.id));
    if (activeTabKey === 'favorites' || activeTabKey.startsWith('fav:')) {
      const fid = favFolderIdOfTab(activeTabKey === 'favorites' ? 'fav' : activeTabKey) || FAV_ROOT_FOLDER_ID;
      persistTree(removeFlowsFromFavoriteFolder(treePersisted, ids, fid));
      return;
    }
    if (activeTabKey.startsWith('batch:file:')) {
      const bid = activeTabKey.slice('batch:file:'.length);
      const idSet = new SvelteSet(ids);
      dynamicRecords = dynamicRecords.map((r) =>
        r.meta.key === activeTabKey
          ? {
              meta: { ...r.meta, count: r.flows.filter((f) => !idSet.has(String(f.id))).length },
              flows: r.flows.filter((f) => !idSet.has(String(f.id))),
            }
          : r,
      );
      for (const id of ids) {
        void deleteJSON(
          `/api/import/tab/${encodeURIComponent(bid)}/flow/${encodeURIComponent(id)}`,
        ).catch(() => {});
      }
      return;
    }
    if (activeTabKey.startsWith('batch:')) {
      const bid = activeTabKey.slice('batch:'.length);
      const idSet = new SvelteSet(ids);
      dynamicRecords = dynamicRecords.map((r) =>
        r.meta.key === activeTabKey
          ? {
              meta: { ...r.meta, count: r.flows.filter((f) => !idSet.has(String(f.id))).length },
              flows: r.flows.filter((f) => !idSet.has(String(f.id))),
            }
          : r,
      );
      for (const id of ids) {
        void deleteJSON(
          `/api/history/batch/${encodeURIComponent(bid)}/flow/${encodeURIComponent(id)}`,
        ).catch(() => {});
      }
      return;
    }
    const nextDel = new SvelteSet(localDeleted);
    for (const id of ids) nextDel.add(id);
    localDeleted.clear();
    for (const id of nextDel) localDeleted.add(id);
    onRemoveFlowsLocal?.(ids);
    for (const id of ids) selectedIds.delete(id);
    if (selectedFlow && nextDel.has(String(selectedFlow.id))) {
      selectedFlow = null;
      onSelectFlow?.(null);
    }
    if (!effectiveBatchId) {
      for (const id of ids) {
        void deleteJSON(`/api/flow/${encodeURIComponent(id)}`).catch(() => {});
      }
    }
  }

  function resolveEffectiveFlow(f: FlowSummary): FlowSummary {
    const patch = localPatches[f.id];
    const patched = patch ? { ...f, ...patch } : f;
    if (!patched.highlight && autoHighlightCfg?.enabled) {
      const autoColor = evaluateAutoHighlight(patched, autoHighlightCfg);
      if (autoColor) return { ...patched, highlight: autoColor };
    }
    return patched;
  }

  // ============================================================
  // Lifecycle & Subscriptions
  // ============================================================
  let unsubDiff: (() => void) | null = null;
  let broadcastChan: BroadcastChannel | null = null;

  onMount(() => {
    void (async () => {
      const doc = await loadListUiFromServer();
      if (doc?.columns) {
        columnState = applyColumnPrefsDoc(doc.columns);
      }
      await Promise.all([refreshDevices(), refreshAppMeta(), refreshAutoHighlight()]);
      await consumePendingExternalOpenFiles((tab) => addOrFocusFileTab(tab));
    })();

    unsubDiff = diffBaseSignal.subscribe((ref) => {
      diffBaseId = ref && (ref.batch || '') === effectiveBatchId ? ref.id : '';
    });

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        broadcastChan = new BroadcastChannel('qing.config.stream');
        broadcastChan.onmessage = (ev: MessageEvent) => {
          const data = ev.data as { kind?: string; payload?: unknown } | null;
          if (data?.kind === 'main_alive' || data?.kind === 'ping_main') return;
          const payload = data?.kind === 'cfg' && data.payload ? data.payload : ev.data;
          onConfigChanged?.(payload);
          void refreshAutoHighlight();
        };
      } catch {
        /* ignore */
      }
    }
  });

  onDestroy(() => {
    readWriter.cancel();
    treeRefresher.cancel();
    if (searchTimer !== null) clearTimeout(searchTimer);
    if (searchAbort) searchAbort.abort();
    unsubDiff?.();
    try {
      broadcastChan?.close();
    } catch {
      /* ignore */
    }
  });

  $effect(() => {
    if (externalOpenPaths.length > 0) {
      void enqueueExternalOpenPaths(externalOpenPaths, (tab) => addOrFocusFileTab(tab));
    }
  });

  // Reset local deleted markers when capture flows are cleared
  $effect(() => {
    if (flows.length === 0 && localDeleted.size > 0) {
      localDeleted.clear();
      localPatches = {};
    }
  });

  // Schedule 400ms throttled sidebar rebuild on flow updates (immediate for small sets)
  $effect(() => {
    void flows.length;
    void flows;
    if (flows.length <= 40) {
      treeVersion = untrack(() => treeVersion) + 1;
    } else {
      treeRefresher.schedule();
    }
  });

  // ============================================================
  // Server Full-Text Search + Chunked History/File Search
  // ============================================================
  function searchEndpointBase(): string {
    if (activeTabKey.startsWith('batch:file:')) {
      const id = activeTabKey.slice('batch:file:'.length);
      return `/api/import/tab/${encodeURIComponent(id)}/search`;
    }
    if (activeTabKey.startsWith('batch:')) {
      const id = activeTabKey.slice('batch:'.length);
      return `/api/history/batch/${encodeURIComponent(id)}/search`;
    }
    return '/api/flows/search';
  }

  async function executeServerSearch(deltaIds?: string[]): Promise<void> {
    const active = searchRules.some((r) => isSearchRuleActive(r) && ruleNeedsServer(r));
    if (!active) {
      if (searchAbort) searchAbort.abort();
      serverSearch = createEmptyServerSearchState();
      return;
    }
    if (!deltaIds && searchAbort) searchAbort.abort();
    const ctrl = new AbortController();
    if (!deltaIds) searchAbort = ctrl;
    const gen = ++searchGenSeq;

    const base = searchEndpointBase();
    const isChunked = base !== '/api/flows/search';

    serverSearch = {
      ...serverSearch,
      pending: true,
      err: '',
      searchGen: gen,
      ...(deltaIds ? {} : { ids: null, total: 0, scanned: 0, fileScanned: 0, totalFlows: 0, truncated: false }),
    };

    try {
      if (deltaIds && deltaIds.length > 0 && base === '/api/flows/search') {
        const res = await runServerSearch(base, searchRules, searchOrMode, ctrl.signal, { ids: deltaIds });
        const merged = new SvelteSet(serverSearch.ids ?? []);
        for (const id of res.ids) merged.add(id);
        serverSearch = {
          pending: false,
          ids: merged,
          total: merged.size,
          truncated: serverSearch.truncated || res.truncated,
          scanned: serverSearch.scanned + res.scanned,
          fileScanned: serverSearch.fileScanned + res.fileScanned,
          totalFlows: flows.length,
          err: '',
          searchGen: gen,
        };
        return;
      }

      if (!isChunked) {
        const res = await runServerSearch(base, searchRules, searchOrMode, ctrl.signal);
        serverSearch = {
          pending: false,
          ids: res.ids,
          total: res.ids.size,
          truncated: res.truncated,
          scanned: res.scanned,
          fileScanned: res.fileScanned,
          totalFlows: res.totalFlows,
          err: '',
          searchGen: gen,
        };
        return;
      }

      // History / File tab chunked scanning via cursor
      let cursor = 0;
      const accumulated = new SvelteSet<string>();
      for (;;) {
        const res = await runServerSearch(base, searchRules, searchOrMode, ctrl.signal, {
          cursor,
          chunk: 500,
        });
        for (const id of res.ids) accumulated.add(id);
        serverSearch = {
          pending: res.nextCursor > 0,
          ids: new SvelteSet(accumulated),
          total: accumulated.size,
          truncated: res.truncated,
          scanned: res.scanned,
          fileScanned: res.fileScanned,
          totalFlows: res.totalFlows,
          err: '',
          searchGen: gen,
        };
        if (ctrl.signal.aborted || res.nextCursor <= 0 || res.nextCursor <= cursor) break;
        cursor = res.nextCursor;
      }
    } catch (err) {
      if (ctrl.signal.aborted) return;
      serverSearch = {
        ...serverSearch,
        pending: false,
        err: err instanceof Error ? err.message : String(err),
      };
    }
  }

  function scheduleServerSearch(immediate = false): void {
    if (searchTimer !== null) clearTimeout(searchTimer);
    if (immediate) {
      void executeServerSearch();
    } else {
      searchTimer = setTimeout(() => {
        searchTimer = null;
        void executeServerSearch();
      }, 180);
    }
  }

  // Incremental server search rescan for newly arrived live flows
  $effect(() => {
    const active = activeTabKey === 'debug' && searchRules.some((r) => isSearchRuleActive(r) && ruleNeedsServer(r));
    if (!active) {
      lastSeenFlowIds = new SvelteSet(flows.map((f) => String(f.id)));
      return;
    }
    const delta: string[] = [];
    for (const f of flows) {
      const sid = String(f.id);
      if (!lastSeenFlowIds.has(sid) && !f.pending) {
        delta.push(sid);
      }
    }
    if (delta.length > 0 && serverSearch.ids !== null) {
      lastSeenFlowIds = new SvelteSet(flows.map((f) => String(f.id)));
      void executeServerSearch(delta);
    }
  });

  // ============================================================
  // Sidebar Handlers
  // ============================================================
  function handleSidebarWidth(next: number): void {
    const clamped = clampSidebarWidth(next);
    sidebarWidth = clamped;
    try {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped));
    } catch {
      /* ignore */
    }
  }

  function handleToggleCollapse(): void {
    sidebarCollapsed = !sidebarCollapsed;
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, sidebarCollapsed ? '1' : '0');
    } catch {
      /* ignore */
    }
  }

  function handleToggleGroup(groupId: WorkbenchGroupId): void {
    persistTree(toggleGroupOpen(treePersisted, groupId));
  }

  function handleToggleStructNode(path: string, defaultOpen: boolean): void {
    persistTree(toggleStructNodeOpen(treePersisted, path, defaultOpen));
  }

  function handleToggleFavorite(flowId: string): void {
    const flow = rawLiveAndPatched.find((f) => f.id === flowId);
    persistTree(toggleFavoriteFlow(treePersisted, flow ?? flowId, FAV_ROOT_FOLDER_ID));
  }

  function handleToggleBookmarkDomain(domain: string): void {
    persistTree(toggleBookmarkDomain(treePersisted, domain));
  }

  async function handleCreateFavFolder(): Promise<void> {
    const name = await nameDialog({
      title: t('wp.new_folder'),
      label: t('wp.name_label'),
      placeholder: t('wt.new_title'),
      maxLength: 40,
    });
    if (!name) return;
    const { state } = createFavFolder(treePersisted, name);
    persistTree(state);
  }

  async function handleRenameFavFolder(folderId: string, currentName: string): Promise<void> {
    const next = await nameDialog({
      title: t('wp.rename'),
      label: t('wp.name_label'),
      initialValue: currentName,
      maxLength: 40,
    });
    if (!next) return;
    persistTree(renameFavFolder(treePersisted, folderId, next));
  }

  async function handleDeleteFavFolder(folderId: string, folderName: string): Promise<void> {
    const ok = await confirmDialog({
      title: t('common.delete'),
      text: t('wp.del_folder_confirm', { name: folderName }),
      okText: t('common.delete'),
      cancelText: t('common.cancel'),
    });
    if (!ok) return;
    persistTree(deleteFavFolder(treePersisted, folderId));
    if (activeTabKey === folderId) closeDynamicTab(folderId);
  }

  async function handleCreateBmFolder(): Promise<void> {
    const name = await nameDialog({
      title: t('wp.new_folder'),
      label: t('wp.name_label'),
      placeholder: t('wt.new_title'),
      maxLength: 40,
    });
    if (!name) return;
    const { state } = createBmFolder(treePersisted, name);
    persistTree(state);
  }

  async function handleRenameBmFolder(folderId: string, currentName: string): Promise<void> {
    const next = await nameDialog({
      title: t('wp.rename'),
      label: t('wp.name_label'),
      initialValue: currentName,
      maxLength: 40,
    });
    if (!next) return;
    persistTree(renameBmFolder(treePersisted, folderId, next));
  }

  async function handleDeleteBmFolder(folderId: string, folderName: string): Promise<void> {
    const ok = await confirmDialog({
      title: t('common.delete'),
      text: t('wp.del_folder_confirm', { name: folderName }),
      okText: t('common.delete'),
      cancelText: t('common.cancel'),
    });
    if (!ok) return;
    persistTree(deleteBmFolder(treePersisted, folderId));
  }

  async function handleAddBookmarkToFolder(folderId: string): Promise<void> {
    const val = await nameDialog({
      title: t('fx.add_bookmark'),
      label: t('fx.domain'),
      placeholder: 'api.example.com',
    });
    if (!val) return;
    const norm = normalizeDomain(val);
    if (!norm) {
      toast(t('wp.enter_valid_domain'));
      return;
    }
    const existing = treePersisted.bmFolders
      .find((fo) => fo.id === folderId)
      ?.items.some((it) => it.domain === norm);
    if (existing) {
      toast(t('wp.domain_merged'));
      return;
    }
    persistTree(toggleBookmarkDomain(treePersisted, norm, folderId));
  }

  async function handleEditBookmarkDomain(folderId: string, oldDomain: string): Promise<void> {
    const val = await nameDialog({
      title: t('wp.edit_bookmark'),
      label: t('fx.domain'),
      initialValue: oldDomain,
    });
    if (!val) return;
    const norm = normalizeDomain(val);
    if (!norm) {
      toast(t('wp.enter_valid_domain'));
      return;
    }
    let next = toggleBookmarkDomain(treePersisted, oldDomain, folderId);
    next = toggleBookmarkDomain(next, norm, folderId);
    persistTree(next);
  }

  async function handleSetDeviceAlias(deviceKey: string, currentLabel: string): Promise<void> {
    const next = await nameDialog({
      title: t('wp.set_alias'),
      label: t('wp.device_alias'),
      initialValue: currentLabel,
      allowEmpty: true,
    });
    if (next === null) return;
    const ip = (deviceKey.match(/(\d+\.\d+\.\d+\.\d+)$/) || [])[1];
    if (ip && serverDeviceIds[ip]) {
      await updateDeviceAliasOnServer(serverDeviceIds[ip], next);
      await refreshDevices();
    } else {
      persistTree(setLocalDeviceAlias(treePersisted, deviceKey, next));
    }
  }

  async function handleCopyAppDir(appName: string): Promise<void> {
    const dir = await fetchAppPath(appName);
    if (!dir) {
      toast(t('wp.app_dir_unavailable'));
      return;
    }
    copyText(dir, t('wp.copied_dir'));
  }

  // ============================================================
  // Filter & Preset Handlers
  // ============================================================
  function toggleInList<T extends string>(list: readonly T[] | undefined, value: T): T[] {
    const cur = list ?? [];
    return cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
  }

  function handleToggleTreeSelection(
    group: 'favoriteIds' | 'bookmarkDomains' | 'devices' | 'sources' | 'apps' | 'domains' | 'structPrefixes',
    value: string,
  ): void {
    const current = (filter.tree[group] as string[] | undefined) ?? [];
    const nextArr = toggleInList(current, value);
    filter = {
      ...filter,
      tree: {
        ...filter.tree,
        [group]: nextArr.length > 0 ? nextArr : undefined,
      },
    };
  }

  function handleClearTreeSelection(): void {
    filter = { ...filter, tree: {} };
  }

  function handleTabChange(tab: FlowTab): void {
    switchTab(tab);
  }

  function handleToggleProtocol(p: ProtocolFilter): void {
    filter = { ...filter, protocols: toggleInList(filter.protocols, p) };
  }

  function handleToggleContentType(c: ContentTypeFilter): void {
    filter = { ...filter, contentTypes: toggleInList(filter.contentTypes, c) };
  }

  function handleToggleStatus(s: StatusFilter): void {
    filter = { ...filter, statuses: toggleInList(filter.statuses, s) };
  }

  function handleKeywordChange(keyword: string): void {
    filter = { ...filter, keyword };
  }

  function handleRemoveChip(chip: FilterChip): void {
    filter = removeFilterChip(filter, chip);
  }

  function handleClearAll(): void {
    filter = clearAllFilters(filter);
    searchRules = [createSearchRule()];
    searchOrMode = false;
    scheduleServerSearch(true);
  }

  function handleSavePreset(name: string): void {
    const next: SavedFilterPreset[] = [
      ...presets,
      {
        id: `preset-${Date.now()}`,
        name,
        filter: {
          protocols: [...filter.protocols],
          contentTypes: [...filter.contentTypes],
          statuses: [...filter.statuses],
          keyword: filter.keyword,
          tree: { ...filter.tree },
        },
      },
    ];
    presets = next;
    saveSavedPresets(next);
    persistFiltersToListUi(next);
  }

  function handleApplyPreset(presetId: string): void {
    const preset = presets.find((p) => p.id === presetId);
    if (!preset) return;
    filter = applySavedPreset(filter, preset);
  }

  function handleDeletePreset(presetId: string): void {
    presets = deleteSavedPreset(presets, presetId);
    persistFiltersToListUi(presets);
  }

  function handleColumnStateChange(next: ColumnState): void {
    columnState = next;
    saveColumnPrefs(next);
  }

  function handleSelectFlow(flow: FlowSummary): void {
    selectedFlow = flow;
    onSelectFlow?.(flow);
    if (activeTabKey === 'debug' && !flow.read) {
      readWriter.enqueue(flow.id);
      patchFlowsLocal([flow], { read: true });
      onMarkLocalRead?.([flow.id], true);
    }
  }

  function handleSelectIdsChange(ids: Set<string>, primary: FlowSummary | null): void {
    selectedIds.clear();
    for (const id of ids) selectedIds.add(id);
    if (primary) {
      selectedFlow = primary;
      onSelectFlow?.(primary);
    }
  }

  function handleSearchRulesChange(nextRules: SearchRule[], nextOr: boolean): void {
    searchRules = nextRules;
    searchOrMode = nextOr;
    scheduleServerSearch(false);
  }

  function handleRowContextMenu(ev: MouseEvent, rightClickedFlow: FlowSummary): void {
    const selList = visibleFlows.filter((f) => selectedIds.has(f.id));
    const targetFlows = selList.length > 0 ? selList : [rightClickedFlow];
    openFlowContextMenu(ev.clientX, ev.clientY, {
      flows: targetFlows,
      allVisibleFlows: visibleFlows,
      batchId: effectiveBatchId,
      favFolders: treePersisted.favFolders,
      bookmarkedDomains: bookmarkedSet,
      onSelectAll: () => {
        selectedIds.clear();
        for (const f of visibleFlows) selectedIds.add(f.id);
      },
      onInvertSelection: () => {
        const inv = visibleFlows.filter((f) => !selectedIds.has(f.id)).map((f) => f.id);
        selectedIds.clear();
        for (const id of inv) selectedIds.add(id);
      },
      onSelectSameHost: (host) => {
        const hLow = host.toLowerCase();
        const same = visibleFlows.filter((f) => (f.host || '').toLowerCase() === hLow).map((f) => f.id);
        selectedIds.clear();
        for (const id of same) selectedIds.add(id);
      },
      onOpenUrlView: (f) => void openUrlViewModal(f),
      onOpenCodeGen: (f) => void openCodeGenModal(f),
      onOpenReplayModal: (list) => void openReplayModal(list),
      onOpenEditResend: (f) => void openEditResendModal(f),
      onOpenAutoHighlight: () => void openAutoHighlightModal(),
      onApplyHighlight: (list, color) => void applyHighlight(list, color),
      onToggleRead: (list, read) => void applyReadState(list, read),
      onApplyRemark: (list, remark) => void applyRemark(list, remark),
      onToggleBookmark: (hosts, add) => {
        let next = treePersisted;
        for (const h of hosts) {
          const has = bookmarkedSet.has(h.toLowerCase());
          if ((add && !has) || (!add && has)) {
            next = toggleBookmarkDomain(next, h);
          }
        }
        persistTree(next);
      },
      onAddToFavFolder: (list, folderId) => {
        persistTree(addFlowsToFavoriteFolder(treePersisted, list, folderId));
      },
      onDeleteFlows: (list) => void deleteTargetFlows(list),
      onDiffChanged: () => {
        const cur = diffBaseSignal.get();
        diffBaseId = cur && (cur.batch || '') === effectiveBatchId ? cur.id : '';
      },
    });
  }

  function handleWorkspaceKeyDown(ev: KeyboardEvent): void {
    const tag = (ev.target as HTMLElement | null)?.tagName;
    const inInput = tag === 'INPUT' || tag === 'TEXTAREA';
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'f') {
      ev.preventDefault();
      structuredOpen = !structuredOpen;
      return;
    }
    if (inInput) return;

    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'i') {
      ev.preventDefault();
      openImportFilePicker((tab) => addOrFocusFileTab(tab));
    } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'e') {
      ev.preventDefault();
      void exportFlowsArchive(
        'har',
        visibleFlows.map((f) => f.id),
        effectiveBatchId,
      );
    } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'u' && selectedFlow) {
      ev.preventDefault();
      void openUrlViewModal(selectedFlow);
    } else if (ev.altKey && ev.key.toLowerCase() === 's' && selectedFlow) {
      ev.preventDefault();
      void openCodeGenModal(selectedFlow);
    } else if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 'c' && selectedFlow) {
      ev.preventDefault();
      const cmd = buildCurlCommand(selectedFlow);
      if (cmd) copyText(cmd, t('fg.copied_curl'));
    } else if (
      (ev.ctrlKey || ev.metaKey) &&
      ev.shiftKey &&
      ev.key === 'Enter' &&
      selectedFlow
    ) {
      ev.preventDefault();
      void openEditResendModal(selectedFlow);
    }
  }

  function handleDrop(ev: DragEvent): void {
    const files = ev.dataTransfer?.files ? Array.from(ev.dataTransfer.files) : [];
    if (files.length === 0) return;
    ev.preventDefault();
    void importDroppedFiles(files, (tab) => addOrFocusFileTab(tab));
  }

  // Expose helper to open a History batch programmatically if needed
  export function openHistoryTab(targetBatchId: string, label?: string): Promise<void> {
    return openHistoryBatchTab(targetBatchId, label);
  }

  export function toggleSidebar(): void {
    handleToggleCollapse();
  }

  export function refreshMetaFromServer(): void {
    void refreshAppMeta();
  }

  export function triggerImportFile(): void {
    openImportFilePicker((tab) => addOrFocusFileTab(tab));
  }

  export function importFiles(files: File[]): void {
    if (files.length === 0) return;
    void importDroppedFiles(files, (tab) => addOrFocusFileTab(tab));
  }

  export function openNewRequest(): void {
    void openEditResendModal(null, true);
  }

  export function closeCurrentTab(): void {
    closeDynamicTab(activeTabKey);
  }

  export function closeAllDynamicTabs(): void {
    const closable = dynamicRecords.filter((r) => r.meta.closable).map((r) => r.meta.key);
    if (closable.length > 0) closeDynamicTabsBatch(closable);
  }

  export function getVisibleFlowIds(): string[] {
    return visibleFlows.map((f) => String(f.id));
  }

  export function rescanSearchDelta(ids: readonly string[]): void {
    const active = activeTabKey === 'debug' && searchRules.some((r) => isSearchRuleActive(r) && ruleNeedsServer(r));
    if (!active || serverSearch.ids === null || ids.length === 0) return;
    void executeServerSearch([...ids]);
  }

  // Derived data pipelines
  let rawLiveAndPatched = $derived(
    flows.filter((f) => !localDeleted.has(String(f.id))).map(resolveEffectiveFlow),
  );

  let favoriteSet = $derived(new SvelteSet(treePersisted.favoriteIds));
  let bookmarkedSet = $derived(new SvelteSet(treePersisted.bookmarkedDomains));
  let filterCtx = $derived<FilterContext>({
    favoriteFlowIds: favoriteSet,
    bookmarkedDomains: bookmarkedSet,
  });

  // Base flows for the active tab (snapshots keep Favorites & custom fav folders intact after Clear!)
  let tabBaseFlows = $derived.by<FlowSummary[]>(() => {
    if (activeTabKey === 'debug') return rawLiveAndPatched;
    if (activeTabKey === 'favorites') {
      return getFavoriteFolderFlows(treePersisted, FAV_ROOT_FOLDER_ID, rawLiveAndPatched).map(
        resolveEffectiveFlow,
      );
    }
    if (activeTabKey.startsWith('fav:')) {
      return getFavoriteFolderFlows(treePersisted, activeTabKey, rawLiveAndPatched).map(
        resolveEffectiveFlow,
      );
    }
    const rec = dynamicRecords.find((r) => r.meta.key === activeTabKey);
    return (rec?.flows ?? []).map(resolveEffectiveFlow);
  });

  // Throttled tree build using cross-group intersection counts + /api/devices aliases + /api/appmeta
  let treeModel = $derived.by(() => {
    void treeVersion;
    return buildWorkbenchTree(rawLiveAndPatched, treePersisted, {
      filter,
      filterContext: filterCtx,
      serverDeviceAliases,
      appMeta,
    });
  });

  let hasActiveServerRule = $derived(
    searchRules.some((r) => isSearchRuleActive(r) && ruleNeedsServer(r)),
  );
  let structuredActiveCount = $derived(searchRules.filter(isSearchRuleActive).length);
  let searchProgress = $derived(formatSearchProgress(serverSearch, hasActiveServerRule, t));

  let visibleFlows = $derived.by(() => {
    // When on favorites/fav-folder tab, filterFlows must not double-filter by live treePersisted unless debug tab
    const effectiveFilter = activeTabKey === 'debug' ? filter : { ...filter, tab: 'debug' as FlowTab };
    const facetFiltered = filterFlows(tabBaseFlows, effectiveFilter, filterCtx);
    if (structuredActiveCount === 0) return facetFiltered;
    return facetFiltered.filter((f) =>
      matchesSearchRules(f, searchRules, searchOrMode, serverSearch.ids, ruleNeedsServer, t),
    );
  });

  let activeChips = $derived(
    buildActiveFilterChips(filter, { favoritesAll: t('fx.my_favorites') }),
  );

  let dynamicTabItems = $derived(dynamicRecords.map((r) => r.meta));

  let mergeHarTabs = $derived<MergeHarTabCandidate[]>(
    dynamicRecords
      .filter((r) => r.meta.kind === 'file' || r.meta.kind === 'history')
      .map((r) => ({
        key: r.meta.key,
        batchId: r.meta.key.startsWith('batch:') ? r.meta.key.slice(6) : r.meta.key,
        name: r.meta.label,
        path: r.meta.path || '',
        count: r.meta.count ?? r.flows.length,
        loaded: !r.meta.loading,
        loading: Boolean(r.meta.loading),
        error: r.meta.error || '',
        flows: r.flows,
      })),
  );

  $effect(() => {
    const progress = searchProgress;
    untrack(() => onSearchProgress?.(progress));
  });

  $effect(() => {
    const base = tabBaseFlows;
    const cur = untrack(() => selectedFlow);
    if (!cur) return;
    const curId = cur.id;
    const found = base.find((f) => f.id === curId) ?? null;
    if (!found) {
      selectedFlow = null;
      untrack(() => onSelectFlow?.(null));
    } else if (
      found.read !== cur.read ||
      found.highlight !== cur.highlight ||
      found.remark !== cur.remark ||
      found.statusCode !== cur.statusCode ||
      found.pending !== cur.pending ||
      found.respRev !== cur.respRev ||
      found.durationMs !== cur.durationMs ||
      found.respSize !== cur.respSize
    ) {
      selectedFlow = found;
    }
  });

  $effect(() => {
    const visibleSet = new SvelteSet(visibleFlows.map((f) => f.id));
    let selCount = 0;
    for (const id of selectedIds) {
      if (visibleSet.has(id)) selCount += 1;
    }
    if (selCount === 0 && selectedId && visibleSet.has(selectedId)) selCount = 1;
    const total = tabBaseFlows.length;
    const visible = visibleFlows.length;
    untrack(() => {
      onSelectedCountChange?.(selCount);
      onCountsChange?.({
        total,
        visible,
        selected: selCount,
      });
    });
  });

  export function getAutoHighlightSummary(): number {
    return autoHighlightCfg ? countAutoHighlightConditions(autoHighlightCfg) : 0;
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="wb-cap-ws"
  data-testid="wb-capture-workspace"
  role="region"
  aria-label={t('tool.workbench')}
  onkeydown={handleWorkspaceKeyDown}
  ondragover={(e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  }}
  ondrop={handleDrop}
>
  <WorkbenchSidebar
    tree={treeModel}
    selection={filter.tree}
    groupOpen={treePersisted.groupOpen}
    structOpen={treePersisted.structOpen}
    width={sidebarWidth}
    collapsed={sidebarCollapsed}
    {appMetaRev}
    onWidthChange={handleSidebarWidth}
    onToggleCollapse={handleToggleCollapse}
    onToggleGroup={handleToggleGroup}
    onToggleStructNode={handleToggleStructNode}
    onToggleSelection={handleToggleTreeSelection}
    onToggleBookmarkDomain={handleToggleBookmarkDomain}
    onClearSelection={handleClearTreeSelection}
    onCreateFavFolder={() => void handleCreateFavFolder()}
    onRenameFavFolder={(fid, name) => void handleRenameFavFolder(fid, name)}
    onDeleteFavFolder={(fid, name) => void handleDeleteFavFolder(fid, name)}
    onOpenFavFolderTab={openFavFolderTab}
    onCreateBmFolder={() => void handleCreateBmFolder()}
    onRenameBmFolder={(fid, name) => void handleRenameBmFolder(fid, name)}
    onDeleteBmFolder={(fid, name) => void handleDeleteBmFolder(fid, name)}
    onAddBookmarkToFolder={(fid) => void handleAddBookmarkToFolder(fid)}
    onEditBookmarkDomain={(fid, dom) => void handleEditBookmarkDomain(fid, dom)}
    onRemoveBookmarkFromFolder={(fid, dom) => persistTree(toggleBookmarkDomain(treePersisted, dom, fid))}
    onToggleFolderOpen={(kind, fid) => persistTree(toggleFolderOpen(treePersisted, kind, fid))}
    onSetDeviceAlias={(key, label) => void handleSetDeviceAlias(key, label)}
    onTogglePin={(grp, val) => persistTree(togglePinItem(treePersisted, grp, val))}
    onCopyAppDir={(name) => void handleCopyAppDir(name)}
  />

  <section class="wb-cap-main" data-testid="wb-capture-main">
    <div class="wb-cap-list-card">
      <FlowTabsBar
        {filter}
        debugCount={rawLiveAndPatched.length}
        favoritesCount={treePersisted.favFolders[0]?.items.length ?? treeModel.favorites.count}
        chips={activeChips}
        {presets}
        {capturing}
        dynamicTabs={dynamicTabItems}
        {activeTabKey}
        {structuredOpen}
        {structuredActiveCount}
        searchProgressText={searchProgress.visible ? searchProgress.text : ''}
        searchProgressError={Boolean(searchProgress.error)}
        onTabChange={handleTabChange}
        onSelectTabKey={switchTab}
        onCloseTab={closeDynamicTab}
        onCloseTabsBatch={closeDynamicTabsBatch}
        onReorderTabs={reorderDynamicTabs}
        onSaveTabHar={(key) => {
          const bid = key.startsWith('batch:file:')
            ? key.slice('batch:file:'.length)
            : key.startsWith('batch:')
              ? key.slice('batch:'.length)
              : '';
          void exportFlowsArchive(
            'har',
            tabBaseFlows.map((f) => f.id),
            bid,
          );
        }}
        {onClearLive}
        onOpenMergeHar={(key) => void openMergeHarModal(key)}
        onNewTab={() => void openEditResendModal(null, true)}
        onToggleProtocol={handleToggleProtocol}
        onToggleContentType={handleToggleContentType}
        onToggleStatus={handleToggleStatus}
        onKeywordChange={handleKeywordChange}
        onRemoveChip={handleRemoveChip}
        onClearAll={handleClearAll}
        onApplyPreset={handleApplyPreset}
        onSavePreset={handleSavePreset}
        onDeletePreset={handleDeletePreset}
        onToggleStructuredSearch={() => (structuredOpen = !structuredOpen)}
        onImportFile={() => openImportFilePicker((tab) => addOrFocusFileTab(tab))}
        onExportAll={() =>
          void exportFlowsArchive(
            'har',
            visibleFlows.map((f) => f.id),
            effectiveBatchId,
          )
        }
        onOpenAutoHighlight={() => void openAutoHighlightModal()}
      />

      {#if structuredOpen}
        <StructuredSearchBar
          rules={searchRules}
          orMode={searchOrMode}
          progress={searchProgress}
          onChange={handleSearchRulesChange}
          onTriggerSearch={() => scheduleServerSearch(true)}
        />
      {/if}

      <div class="wb-cap-list-pane">
        <FlowVirtualList
          flows={visibleFlows}
          {selectedId}
          {selectedIds}
          favoriteIds={favoriteSet}
          {columnState}
          {diffBaseId}
          {appMeta}
          {appMetaRev}
          hasOlder={activeTabKey === 'debug' && Boolean(onLoadOlder) && (!olderDone || olderLoaded > 0)}
          {olderBusy}
          {olderDone}
          onSelect={handleSelectFlow}
          onSelectIdsChange={handleSelectIdsChange}
          {onOpenDetail}
          {onHoverPrefetchFlow}
          onToggleFavorite={handleToggleFavorite}
          onColumnStateChange={handleColumnStateChange}
          onRowContextMenu={handleRowContextMenu}
          onHighlightShortcut={(hl) => {
            const targets = visibleFlows.filter((f) => selectedIds.has(f.id));
            const list = targets.length > 0 ? targets : selectedFlow ? [selectedFlow] : [];
            if (list.length > 0) void applyHighlight(list, hl);
          }}
          onDeleteSelected={() => {
            const targets = visibleFlows.filter((f) => selectedIds.has(f.id));
            const list = targets.length > 0 ? targets : selectedFlow ? [selectedFlow] : [];
            if (list.length > 0) void deleteTargetFlows(list);
          }}
          {onLoadOlder}
        />
      </div>
    </div>

    {#if detailSlot && selectedFlow}
      <div class="wb-detail-slot" data-testid="wb-detail-slot">
        {@render detailSlot(selectedFlow)}
      </div>
    {/if}
  </section>

  <!-- Lazy-loaded helper modals -->
  {#if UrlViewModalComp}
    <UrlViewModalComp bind:open={urlViewOpen} flow={urlViewFlow} />
  {/if}

  {#if CodeGenModalComp}
    <CodeGenModalComp bind:open={codeGenOpen} flow={codeGenFlow} />
  {/if}

  {#if ReplayModalComp}
    <ReplayModalComp bind:open={replayOpen} flows={replayFlows} />
  {/if}

  {#if EditResendModalComp}
    <EditResendModalComp bind:open={editResendOpen} flow={editResendFlow} blank={editResendBlank} />
  {/if}

  {#if AutoHighlightModalComp}
    <AutoHighlightModalComp
      bind:open={autoHighlightOpen}
      onSaved={(cfg) => (autoHighlightCfg = cfg)}
    />
  {/if}

  {#if MergeHarModalComp}
    <MergeHarModalComp
      bind:open={mergeHarOpen}
      tabs={mergeHarTabs}
      initialTabKey={mergeHarInitialKey}
    />
  {/if}
</div>

<style>
  .wb-cap-ws {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    gap: 0;
    overflow: visible;
  }

  .wb-cap-main {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: transparent;
    border: 0;
    border-radius: 0;
    overflow: visible;
    gap: var(--wb-space-xs);
  }

  .wb-cap-list-card {
    flex: 1 1 auto;
    min-height: 120px;
    display: flex;
    flex-direction: column;
    border-radius: var(--wb-r-lg);
    background: var(--wb-surface-container-lowest);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-card, 0 1px 2px rgba(0, 0, 0, 0.18));
    overflow: hidden;
  }

  .wb-cap-list-pane {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .wb-detail-slot {
    flex-shrink: 0;
    background: transparent;
    border-top: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .wb-cap-main:has(> .wb-detail-slot > :global([data-dock='right']:not([data-maximized='1']))) {
    flex-direction: row;
  }

  .wb-cap-main:has(> .wb-detail-slot > :global([data-dock='right']:not([data-maximized='1'])))
    .wb-cap-list-card {
    flex: 1 1 auto;
    min-width: 240px;
    min-height: 0;
  }

  .wb-cap-main:has(> .wb-detail-slot > :global([data-dock='right']:not([data-maximized='1'])))
    > .wb-detail-slot {
    height: 100%;
    min-width: 0;
  }

  .wb-cap-main:has(> .wb-detail-slot > :global([data-maximized='1'])) > .wb-cap-list-card {
    display: none;
  }

  .wb-cap-main:has(> .wb-detail-slot > :global([data-maximized='1'])) > .wb-detail-slot {
    flex: 1 1 auto;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
  }
</style>
