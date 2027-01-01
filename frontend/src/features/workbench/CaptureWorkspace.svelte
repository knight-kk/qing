<script lang="ts">
  // Live capture workspace inside the `workbench` view (Spec #1 / Ticket #4).
  // Composes collapsible/resizable 7-group WorkbenchSidebar + main column with
  // FlowTabsBar + FlowVirtualList + optional `detailSlot` snippet for Ticket #5.
  import type { Snippet } from 'svelte';
  import {
    applySavedPreset,
    buildActiveFilterChips,
    clearAllFilters,
    createEmptyFilter,
    filterFlows,
    loadSavedPresets,
    removeFilterChip,
    saveSavedPresets,
    type ContentTypeFilter,
    type FilterChip,
    type FlowFilterState,
    type FlowSummary,
    type FlowTab,
    type ProtocolFilter,
    type SavedFilterPreset,
    type StatusFilter,
  } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import {
    buildWorkbenchTree,
    clampSidebarWidth,
    loadWorkbenchTreeState,
    saveWorkbenchTreeState,
    SIDEBAR_COLLAPSED_STORAGE_KEY,
    SIDEBAR_WIDTH_STORAGE_KEY,
    toggleBookmarkDomain,
    toggleFavoriteFlow,
    toggleGroupOpen,
    toggleStructNodeOpen,
    type WorkbenchGroupId,
    type WorkbenchTreePersisted,
  } from '../../lib/workbench-tree';
  import FlowTabsBar from './FlowTabsBar.svelte';
  import FlowVirtualList from './FlowVirtualList.svelte';
  import WorkbenchSidebar from './WorkbenchSidebar.svelte';

  export interface CaptureCounts {
    total: number;
    visible: number;
    selected: number;
  }

  interface Props {
    flows: FlowSummary[];
    capturing: boolean;
    selectedFlow?: FlowSummary | null;
    onSelectFlow?: (flow: FlowSummary | null) => void;
    onCountsChange?: (counts: CaptureCounts) => void;
    /** Extension point for Ticket #5 split Request/Response detail inspector. */
    detailSlot?: Snippet<[FlowSummary]>;
  }

  let {
    flows,
    capturing,
    selectedFlow = $bindable<FlowSummary | null>(null),
    onSelectFlow,
    onCountsChange,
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

  let sidebarWidth = $state(loadInitialSidebarWidth());
  let sidebarCollapsed = $state(loadInitialCollapsed());
  let treePersisted = $state<WorkbenchTreePersisted>(loadWorkbenchTreeState());
  let filter = $state<FlowFilterState>(createEmptyFilter('debug'));
  let presets = $state<SavedFilterPreset[]>(loadSavedPresets());
  let selectedId = $derived(selectedFlow?.id ?? '');

  function persistTree(next: WorkbenchTreePersisted): void {
    treePersisted = next;
    saveWorkbenchTreeState(next);
  }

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
    persistTree(toggleFavoriteFlow(treePersisted, flowId));
  }

  function handleToggleBookmarkDomain(domain: string): void {
    persistTree(toggleBookmarkDomain(treePersisted, domain));
  }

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
    filter = { ...filter, tab };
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
  }

  function handleApplyPreset(presetId: string): void {
    const preset = presets.find((p) => p.id === presetId);
    if (!preset) return;
    filter = applySavedPreset(filter, preset);
  }

  function handleSelectFlow(flow: FlowSummary): void {
    selectedFlow = flow;
    onSelectFlow?.(flow);
  }

  let favoriteSet = $derived(new Set(treePersisted.favoriteIds));
  let bookmarkedSet = $derived(new Set(treePersisted.bookmarkedDomains));
  let treeModel = $derived(buildWorkbenchTree(flows, treePersisted));
  let visibleFlows = $derived(
    filterFlows(flows, filter, {
      favoriteFlowIds: favoriteSet,
      bookmarkedDomains: bookmarkedSet,
    }),
  );
  let activeChips = $derived(
    buildActiveFilterChips(filter, { favoritesAll: t('fx.my_favorites') }),
  );

  $effect(() => {
    // Keep selection coherent when flows are cleared or updated
    if (!selectedFlow) return;
    const curId = selectedFlow.id;
    const found = flows.find((f) => f.id === curId) ?? null;
    if (!found) {
      selectedFlow = null;
      onSelectFlow?.(null);
    } else if (found !== selectedFlow) {
      selectedFlow = found;
    }
  });

  $effect(() => {
    onCountsChange?.({
      total: flows.length,
      visible: visibleFlows.length,
      selected: selectedId && visibleFlows.some((f) => f.id === selectedId) ? 1 : 0,
    });
  });
</script>

<div class="wb-cap-ws" data-testid="wb-capture-workspace">
  <WorkbenchSidebar
    tree={treeModel}
    selection={filter.tree}
    groupOpen={treePersisted.groupOpen}
    structOpen={treePersisted.structOpen}
    width={sidebarWidth}
    collapsed={sidebarCollapsed}
    onWidthChange={handleSidebarWidth}
    onToggleCollapse={handleToggleCollapse}
    onToggleGroup={handleToggleGroup}
    onToggleStructNode={handleToggleStructNode}
    onToggleSelection={handleToggleTreeSelection}
    onToggleBookmarkDomain={handleToggleBookmarkDomain}
    onClearSelection={handleClearTreeSelection}
  />

  <section class="wb-cap-main" data-testid="wb-capture-main">
    <div class="wb-cap-list-card">
      <FlowTabsBar
        {filter}
        debugCount={flows.length}
        favoritesCount={treeModel.favorites.count}
        chips={activeChips}
        {presets}
        {capturing}
        onTabChange={handleTabChange}
        onToggleProtocol={handleToggleProtocol}
        onToggleContentType={handleToggleContentType}
        onToggleStatus={handleToggleStatus}
        onKeywordChange={handleKeywordChange}
        onRemoveChip={handleRemoveChip}
        onClearAll={handleClearAll}
        onApplyPreset={handleApplyPreset}
        onSavePreset={handleSavePreset}
      />

      <div class="wb-cap-list-pane">
        <FlowVirtualList
          flows={visibleFlows}
          {selectedId}
          favoriteIds={favoriteSet}
          onSelect={handleSelectFlow}
          onToggleFavorite={handleToggleFavorite}
        />
      </div>
    </div>

    {#if detailSlot && selectedFlow}
      <div class="wb-detail-slot" data-testid="wb-detail-slot">
        {@render detailSlot(selectedFlow)}
      </div>
    {/if}
  </section>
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
    gap: 0;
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
</style>
