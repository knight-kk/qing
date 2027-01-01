<script lang="ts">
  import {
    CONTENT_TYPE_FILTERS,
    PROTOCOL_FILTERS,
    STATUS_FILTERS,
    type ContentTypeFilter,
    type FilterChip,
    type FlowFilterState,
    type FlowTab,
    type ProtocolFilter,
    type SavedFilterPreset,
    type StatusFilter,
  } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import { showContextMenu, type ContextMenuItem } from '../../lib/ui/context-menu-types';
  import Icon from '../../lib/ui/Icon.svelte';
  import Qsel, { type QselOption } from '../../lib/ui/Qsel.svelte';

  export interface DynamicTabItem {
    key: string;
    kind: 'debug' | 'favorites' | 'fav-folder' | 'history' | 'file' | 'rest' | 'ws';
    label: string;
    count?: number;
    closable?: boolean;
    loading?: boolean;
    missing?: boolean;
    error?: string;
    path?: string;
  }

  interface Props {
    filter: FlowFilterState;
    debugCount: number;
    favoritesCount: number;
    chips: FilterChip[];
    presets: SavedFilterPreset[];
    capturing: boolean;
    dynamicTabs?: readonly DynamicTabItem[];
    activeTabKey?: string;
    structuredOpen?: boolean;
    structuredActiveCount?: number;
    searchProgressText?: string;
    searchProgressError?: boolean;
    onTabChange: (tab: FlowTab) => void;
    onSelectTabKey?: (key: string) => void;
    onCloseTab?: (key: string) => void;
    onCloseTabsBatch?: (keys: string[]) => void;
    onReorderTabs?: (srcKey: string, dstKey: string) => void;
    onSaveTabHar?: (key: string) => void;
    onClearLive?: () => void;
    onOpenMergeHar?: (key: string) => void;
    onToggleProtocol: (p: ProtocolFilter) => void;
    onToggleContentType: (c: ContentTypeFilter) => void;
    onToggleStatus: (s: StatusFilter) => void;
    onKeywordChange: (keyword: string) => void;
    onRemoveChip: (chip: FilterChip) => void;
    onClearAll: () => void;
    onApplyPreset: (presetId: string) => void;
    onSavePreset: (name: string) => void;
    onDeletePreset?: (presetId: string) => void;
    onToggleStructuredSearch?: () => void;
    onImportFile?: () => void;
    onExportAll?: () => void;
    onOpenAutoHighlight?: () => void;
  }

  let {
    filter,
    debugCount,
    favoritesCount,
    chips,
    presets,
    capturing,
    dynamicTabs = [],
    activeTabKey,
    structuredOpen = false,
    structuredActiveCount = 0,
    searchProgressText = '',
    searchProgressError = false,
    onTabChange,
    onSelectTabKey,
    onCloseTab,
    onCloseTabsBatch,
    onReorderTabs,
    onSaveTabHar,
    onClearLive,
    onOpenMergeHar,
    onToggleProtocol,
    onToggleContentType,
    onToggleStatus,
    onKeywordChange,
    onRemoveChip,
    onClearAll,
    onApplyPreset,
    onSavePreset,
    onDeletePreset,
    onToggleStructuredSearch,
    onImportFile,
    onExportAll,
    onOpenAutoHighlight,
  }: Props = $props();

  let activeFacetPanel = $state<'none' | 'protocol' | 'contentType' | 'status'>('none');
  let savingPreset = $state(false);
  let presetName = $state('');
  let selectedPresetId = $state('');
  let tabListEl: HTMLDivElement | null = $state(null);
  let draggingTabKey = $state<string | null>(null);
  let hasRightOverflow = $state(false);

  let effectiveTabKey = $derived(activeTabKey || filter.tab);

  let allTabs = $derived<DynamicTabItem[]>([
    {
      key: 'debug',
      kind: 'debug',
      label: t('fv.debug_tab', { n: debugCount }),
      closable: false,
    },
    {
      key: 'favorites',
      kind: 'favorites',
      label: t('fx.my_favorites'),
      count: favoritesCount,
      closable: false,
    },
    ...dynamicTabs,
  ]);

  let presetOptions = $derived<QselOption[]>([
    { value: '', text: t('ms.saved_cond') },
    ...presets.map((p) => ({ value: p.id, text: p.name })),
  ]);

  function togglePanel(panel: 'protocol' | 'contentType' | 'status'): void {
    activeFacetPanel = activeFacetPanel === panel ? 'none' : panel;
  }

  function submitPreset(): void {
    const trimmed = presetName.trim();
    if (!trimmed) return;
    onSavePreset(trimmed);
    presetName = '';
    savingPreset = false;
  }

  function handlePresetSelect(id: string): void {
    selectedPresetId = id;
    if (id) {
      onApplyPreset(id);
    }
  }

  function selectTab(key: string): void {
    if (onSelectTabKey) {
      onSelectTabKey(key);
    } else if (key === 'debug' || key === 'favorites') {
      onTabChange(key);
    }
  }

  function syncTabOverflow(): void {
    if (!tabListEl) {
      hasRightOverflow = false;
      return;
    }
    hasRightOverflow = tabListEl.scrollLeft + tabListEl.clientWidth < tabListEl.scrollWidth - 4;
  }

  $effect(() => {
    void allTabs.length;
    queueMicrotask(syncTabOverflow);
  });

  function onTabWheel(ev: WheelEvent): void {
    if (!tabListEl) return;
    if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
      tabListEl.scrollLeft += ev.deltaY;
      syncTabOverflow();
    }
  }

  function openTabContextMenu(ev: MouseEvent, tab: DynamicTabItem): void {
    ev.preventDefault();
    ev.stopPropagation();
    const closableKeys = allTabs.filter((x) => x.closable).map((x) => x.key);
    const idx = allTabs.findIndex((x) => x.key === tab.key);
    const leftClosable = allTabs.slice(0, idx).filter((x) => x.closable).map((x) => x.key);
    const rightClosable = allTabs.slice(idx + 1).filter((x) => x.closable).map((x) => x.key);
    const otherClosable = allTabs.filter((x) => x.closable && x.key !== tab.key).map((x) => x.key);
    const fileTabsCount = allTabs.filter((x) => x.kind === 'file').length;

    const items: ContextMenuItem[] = [];
    if (tab.kind === 'debug') {
      items.push({
        id: 'tab-save-har',
        label: t('tse.save_all_har', { n: debugCount }),
        disabled: debugCount === 0,
        action: () => onSaveTabHar?.(tab.key),
      });
      if (onClearLive) {
        items.push({
          id: 'tab-clear-live',
          label: t('tse.clear'),
          disabled: debugCount === 0,
          danger: true,
          action: () => onClearLive(),
        });
      }
      items.push({ kind: 'separator' });
    } else if (tab.kind === 'file' || tab.kind === 'history') {
      items.push({
        id: 'tab-save-har',
        label: t('tse.save_all_har', { n: tab.count ?? 0 }),
        action: () => onSaveTabHar?.(tab.key),
      });
      if (fileTabsCount > 1 && onOpenMergeHar) {
        items.push({
          id: 'tab-merge-har',
          label: t('tse.merge_har'),
          action: () => onOpenMergeHar(tab.key),
        });
      }
      items.push({ kind: 'separator' });
    }

    if (tab.closable) {
      items.push({
        id: 'tab-close-one',
        label: t('common.close'),
        action: () => onCloseTab?.(tab.key),
      });
    }
    items.push(
      {
        id: 'tab-close-others',
        label: t('tab.close_other'),
        disabled: otherClosable.length === 0,
        action: () => onCloseTabsBatch?.(otherClosable),
      },
      {
        id: 'tab-close-left',
        label: t('tab.close_left'),
        disabled: leftClosable.length === 0,
        action: () => onCloseTabsBatch?.(leftClosable),
      },
      {
        id: 'tab-close-right',
        label: t('tab.close_right'),
        disabled: rightClosable.length === 0,
        action: () => onCloseTabsBatch?.(rightClosable),
      },
      {
        id: 'tab-close-all',
        label: t('tab.close_all'),
        disabled: closableKeys.length === 0,
        action: () => onCloseTabsBatch?.(closableKeys),
      },
    );

    showContextMenu(ev.clientX, ev.clientY, items, { minWidth: 180 });
  }
</script>

<div class="wb-ftb" data-testid="wb-flow-tabs">
  <!-- Row 1: Dynamic Tabs (debug / favorites / history / file / custom fav) + actions + live badge -->
  <div class="wb-ftb-tabs">
    <div
      class="wb-ftb-tab-list"
      class:wb-ftb-fade-right={hasRightOverflow}
      role="tablist"
      bind:this={tabListEl}
      onwheel={onTabWheel}
      onscroll={syncTabOverflow}
    >
      {#each allTabs as tab (tab.key)}
        {@const active = effectiveTabKey === tab.key}
        {@const testid =
          tab.key === 'debug'
            ? 'wb-tab-debug'
            : tab.key === 'favorites'
              ? 'wb-tab-favorites'
              : `wb-tab-dyn-${tab.key}`}
        <div
          class="wb-tab-wrap"
          draggable={Boolean(tab.closable)}
          ondragstart={(e) => {
            if (!tab.closable) return;
            draggingTabKey = tab.key;
            if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
          }}
          ondragover={(e) => {
            if (draggingTabKey && tab.closable && draggingTabKey !== tab.key) {
              e.preventDefault();
            }
          }}
          ondrop={(e) => {
            if (draggingTabKey && tab.closable && draggingTabKey !== tab.key) {
              e.preventDefault();
              onReorderTabs?.(draggingTabKey, tab.key);
            }
            draggingTabKey = null;
          }}
          ondragend={() => (draggingTabKey = null)}
          role="presentation"
        >
          <button
            type="button"
            role="tab"
            class="wb-tab"
            class:wb-tab-active={active}
            data-testid={testid}
            data-tab-key={tab.key}
            aria-selected={active}
            data-tip={tab.path || undefined}
            onclick={() => selectTab(tab.key)}
            onauxclick={(e) => {
              if (e.button === 1 && tab.closable) {
                e.preventDefault();
                onCloseTab?.(tab.key);
              }
            }}
            oncontextmenu={(e) => openTabContextMenu(e, tab)}
          >
            {#if tab.kind === 'favorites' || tab.kind === 'fav-folder'}
              <Icon name="ui_star_fill" size={12} />
            {:else if tab.kind === 'file'}
              <Icon name="ic_tab_file" size={12} />
            {:else if tab.kind === 'history'}
              <Icon name="ic_tab_history" size={12} />
            {/if}
            <span class="wb-tab-label wb-tabular">{tab.label}</span>
            {#if tab.count !== undefined && tab.kind !== 'debug'}
              <span class="wb-tab-count wb-tabular">({tab.count})</span>
            {/if}
          </button>
          {#if tab.closable}
            <button
              type="button"
              class="wb-tab-close"
              data-testid={`wb-tab-close-${tab.key}`}
              aria-label={t('common.close')}
              onclick={(e) => {
                e.stopPropagation();
                onCloseTab?.(tab.key);
              }}
            >
              <Icon name="ic_close" size={10} />
            </button>
          {/if}
        </div>
      {/each}
    </div>

    <div class="wb-ftb-right">
      {#if onImportFile}
        <button
          type="button"
          class="wb-mini-action"
          data-testid="wb-import-btn"
          data-tip={t('htmlui.import_ctrl_i')}
          aria-label={t('htmlui.import_ctrl_i')}
          onclick={onImportFile}
        >
          <Icon name="ic_action_import" size={13} />
        </button>
      {/if}
      {#if onExportAll}
        <button
          type="button"
          class="wb-mini-action"
          data-testid="wb-export-btn"
          data-tip={t('htmlui.export_ctrl_e')}
          aria-label={t('htmlui.export_ctrl_e')}
          onclick={onExportAll}
        >
          <Icon name="ic_action_export" size={13} />
        </button>
      {/if}
      {#if onOpenAutoHighlight}
        <button
          type="button"
          class="wb-mini-action"
          data-testid="wb-autohl-btn"
          data-tip={t('htmlui.ah_config_title')}
          aria-label={t('htmlui.ah_config_title')}
          onclick={onOpenAutoHighlight}
        >
          <Icon name="ic_action_tune" size={13} />
        </button>
      {/if}
      <span class="wb-live-badge wb-mono" data-capturing={capturing ? '1' : '0'}>
        <span class="wb-live-dot" class:wb-live-dot-on={capturing} aria-hidden="true"></span>
        <span>{capturing ? t('cap.listening') : t('cap.paused')}</span>
      </span>
    </div>
  </div>

  <!-- Row 2: Keyword search + Structured Filter Triggers + Advanced Search Toggle + Saved Presets -->
  <div class="wb-ftb-bar">
    <div class="wb-search-box">
      <Icon name="ui_search" />
      <input
        type="search"
        class="wb-search-input"
        data-testid="wb-filter-keyword"
        placeholder={t('da.filter_url_ph')}
        aria-label={t('common.search')}
        value={filter.keyword}
        oninput={(e) => onKeywordChange((e.currentTarget as HTMLInputElement).value)}
      />
    </div>

    <div class="wb-facet-triggers">
      <button
        type="button"
        class="wb-pill-btn"
        class:wb-pill-btn-on={activeFacetPanel === 'protocol' || filter.protocols.length > 0}
        data-testid="wb-filter-toggle-proto"
        aria-expanded={activeFacetPanel === 'protocol'}
        onclick={() => togglePanel('protocol')}
      >
        <span>{t('col.proto')}</span>
        {#if filter.protocols.length > 0}
          <span class="wb-pill-count wb-tabular">{filter.protocols.length}</span>
        {/if}
      </button>

      <button
        type="button"
        class="wb-pill-btn"
        class:wb-pill-btn-on={activeFacetPanel === 'contentType' || filter.contentTypes.length > 0}
        data-testid="wb-filter-toggle-ctype"
        aria-expanded={activeFacetPanel === 'contentType'}
        onclick={() => togglePanel('contentType')}
      >
        <span>{t('ms.content_type')}</span>
        {#if filter.contentTypes.length > 0}
          <span class="wb-pill-count wb-tabular">{filter.contentTypes.length}</span>
        {/if}
      </button>

      <button
        type="button"
        class="wb-pill-btn"
        class:wb-pill-btn-on={activeFacetPanel === 'status' || filter.statuses.length > 0}
        data-testid="wb-filter-toggle-status"
        aria-expanded={activeFacetPanel === 'status'}
        onclick={() => togglePanel('status')}
      >
        <span>{t('fl.find_status')}</span>
        {#if filter.statuses.length > 0}
          <span class="wb-pill-count wb-tabular">{filter.statuses.length}</span>
        {/if}
      </button>
    </div>

    {#if onToggleStructuredSearch}
      <button
        type="button"
        class="wb-pill-btn"
        class:wb-pill-btn-on={structuredOpen || structuredActiveCount > 0}
        data-testid="wb-ss-toggle"
        aria-expanded={structuredOpen}
        onclick={onToggleStructuredSearch}
      >
        <Icon name="ic_action_dig" size={12} />
        <span>{t('common.search')}</span>
        {#if structuredActiveCount > 0}
          <span class="wb-pill-count wb-tabular">{structuredActiveCount}</span>
        {/if}
      </button>
    {/if}

    {#if searchProgressText}
      <span
        class="wb-stfind wb-mono"
        class:wb-stfind-err={searchProgressError}
        data-testid="wb-stfind-inline"
      >
        {searchProgressText}
      </span>
    {/if}

    <div class="wb-preset-controls">
      <div class="wb-preset-sel">
        <Qsel
          options={presetOptions}
          value={selectedPresetId}
          selectTestid="wb-preset-select"
          ariaLabel={t('ms.saved_cond')}
          onchange={handlePresetSelect}
        />
      </div>

      {#if selectedPresetId && onDeletePreset}
        <button
          type="button"
          class="wb-mini-action wb-mini-danger"
          data-testid="wb-preset-delete"
          data-tip={t('common.delete')}
          aria-label={t('common.delete')}
          onclick={() => {
            onDeletePreset(selectedPresetId);
            selectedPresetId = '';
          }}
        >
          <Icon name="ic_action_delete" size={12} />
        </button>
      {/if}

      {#if savingPreset}
        <form
          class="wb-preset-form"
          onsubmit={(e) => {
            e.preventDefault();
            submitPreset();
          }}
        >
          <input
            type="text"
            class="wb-preset-input"
            data-testid="wb-preset-name"
            placeholder={t('wt.new_title')}
            bind:value={presetName}
          />
          <button
            type="submit"
            class="wb-pill-btn wb-pill-btn-on"
            data-testid="wb-preset-confirm"
          >
            {t('common.save')}
          </button>
          <button
            type="button"
            class="wb-pill-btn"
            onclick={() => {
              savingPreset = false;
              presetName = '';
            }}
          >
            {t('common.cancel')}
          </button>
        </form>
      {:else}
        <button
          type="button"
          class="wb-pill-btn"
          data-testid="wb-preset-save"
          onclick={() => (savingPreset = true)}
        >
          {t('ms.save_cond')}
        </button>
      {/if}
    </div>
  </div>

  <!-- Row 3 (expandable): Structured pill options -->
  {#if activeFacetPanel === 'protocol'}
    <div class="wb-facet-tray" data-testid="wb-facet-tray-proto">
      {#each PROTOCOL_FILTERS as proto (proto)}
        {@const active = filter.protocols.includes(proto)}
        <button
          type="button"
          class="wb-opt-pill wb-mono"
          class:wb-opt-pill-active={active}
          data-testid={`wb-filter-proto-${proto}`}
          aria-pressed={active}
          onclick={() => onToggleProtocol(proto)}
        >
          {proto}
        </button>
      {/each}
    </div>
  {:else if activeFacetPanel === 'contentType'}
    <div class="wb-facet-tray" data-testid="wb-facet-tray-ctype">
      {#each CONTENT_TYPE_FILTERS as ctype (ctype)}
        {@const active = filter.contentTypes.includes(ctype)}
        <button
          type="button"
          class="wb-opt-pill"
          class:wb-opt-pill-active={active}
          data-testid={`wb-filter-ctype-${ctype}`}
          aria-pressed={active}
          onclick={() => onToggleContentType(ctype)}
        >
          {ctype === 'Form' ? t('be.kind_form') : ctype === 'Other' ? t('al.cat_other') : ctype}
        </button>
      {/each}
    </div>
  {:else if activeFacetPanel === 'status'}
    <div class="wb-facet-tray" data-testid="wb-facet-tray-status">
      {#each STATUS_FILTERS as st (st)}
        {@const active = filter.statuses.includes(st)}
        <button
          type="button"
          class="wb-opt-pill wb-mono"
          class:wb-opt-pill-active={active}
          data-testid={`wb-filter-status-${st}`}
          aria-pressed={active}
          onclick={() => onToggleStatus(st)}
        >
          {st}
        </button>
      {/each}
    </div>
  {/if}

  <!-- Row 4 (conditional): Active stacked filter chips + clear all -->
  {#if chips.length > 0}
    <div class="wb-chips-row" data-testid="wb-filter-chips">
      <div class="wb-chips-list">
        {#each chips as chip (chip.id)}
          <span class="wb-chip" data-testid="wb-filter-chip" data-dimension={chip.dimension}>
            <span class="wb-chip-label">{chip.label}</span>
            <button
              type="button"
              class="wb-chip-rm"
              aria-label={t('common.delete')}
              onclick={() => onRemoveChip(chip)}
            >
              <Icon name="ic_close" />
            </button>
          </span>
        {/each}
      </div>
      <button
        type="button"
        class="wb-clear-all"
        data-testid="wb-filter-clear-all"
        onclick={onClearAll}
      >
        {t('ms.clear_filter')}
      </button>
    </div>
  {/if}
</div>

<style>
  .wb-ftb {
    display: flex;
    flex-direction: column;
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
    flex-shrink: 0;
  }

  .wb-ftb-tabs {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 10px 0;
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .wb-ftb-tab-list {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    flex: 1 1 auto;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .wb-ftb-tab-list::-webkit-scrollbar {
    display: none;
  }

  .wb-ftb-fade-right {
    mask-image: linear-gradient(to right, #000 90%, transparent 100%);
  }

  .wb-tab-wrap {
    display: inline-flex;
    align-items: center;
    position: relative;
    flex-shrink: 0;
  }

  .wb-tab {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 6px 10px;
    border: 0;
    border-top: 2px solid transparent;
    border-radius: var(--wb-r-sm) var(--wb-r-sm) 0 0;
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-sm);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    max-width: 190px;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      border-top-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-tab-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .wb-tab :global(svg) {
    width: 12px;
    height: 12px;
    color: var(--wb-warning);
    flex-shrink: 0;
  }

  .wb-tab:hover {
    color: var(--wb-on-surface);
    background: color-mix(in srgb, var(--wb-surface-container-lowest) 60%, transparent);
  }

  .wb-tab-active,
  .wb-tab-active:hover {
    z-index: 1;
    margin-bottom: -1px;
    padding-bottom: 7px;
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    font-weight: 600;
    border-top: 2px solid var(--wb-primary);
    box-shadow:
      inset 1px 0 0 var(--wb-outline-variant),
      inset -1px 0 0 var(--wb-outline-variant);
  }

  .wb-tab-close {
    width: 16px;
    height: 16px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-left: -4px;
    margin-right: 4px;
    border: 0;
    border-radius: var(--wb-r-full);
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
    opacity: 0.7;
  }

  .wb-tab-close:hover {
    opacity: 1;
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-tab-count {
    font-family: var(--wb-font-mono);
    font-variant-numeric: tabular-nums;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
  }

  .wb-tab-active .wb-tab-count {
    color: var(--wb-primary);
    font-weight: 600;
  }

  .wb-ftb-right {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    align-self: center;
    margin-bottom: 4px;
    flex-shrink: 0;
  }

  .wb-mini-action {
    width: 24px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    cursor: pointer;
  }

  .wb-mini-action:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-mini-danger:hover {
    color: var(--wb-error);
  }

  .wb-live-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container);
    border: 1px solid var(--wb-outline-variant);
    font-size: var(--wb-fs-xs);
    line-height: 1.25;
    color: var(--wb-on-surface-variant);
    white-space: nowrap;
  }

  .wb-live-dot {
    width: 6px;
    height: 6px;
    border-radius: var(--wb-r-full);
    background: var(--wb-warning);
  }

  .wb-live-dot-on {
    background: var(--wb-success);
  }

  .wb-ftb-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    background: var(--wb-surface-container-lowest);
    flex-wrap: wrap;
  }

  .wb-search-box {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: 1 1 170px;
    min-width: 130px;
    max-width: 280px;
    height: 28px;
    padding: 0 9px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container-lowest);
    border: 1px solid var(--wb-outline-variant);
    color: var(--wb-on-surface-variant);
    transition:
      border-color var(--wb-dur-state) var(--wb-ease-state),
      box-shadow var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-search-box:focus-within {
    border-color: var(--wb-primary);
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-search-box :global(svg) {
    width: 13px;
    height: 13px;
    flex-shrink: 0;
  }

  .wb-search-input {
    flex: 1 1 auto;
    min-width: 0;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--wb-on-surface);
    font-family: var(--wb-font-mono);
    font-size: var(--wb-fs-xs);
  }

  .wb-facet-triggers {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container);
    border: 1px solid var(--wb-outline-variant);
    flex-wrap: wrap;
  }

  .wb-pill-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 26px;
    padding: 0 10px;
    border-radius: var(--wb-r-full);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      border-color var(--wb-dur-state) var(--wb-ease-state),
      box-shadow var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-pill-btn:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-pill-btn-on {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    border-color: color-mix(in srgb, var(--wb-primary) 45%, transparent);
  }

  .wb-facet-triggers .wb-pill-btn {
    height: 22px;
    padding: 0 9px;
    border-color: transparent;
    background: transparent;
  }

  .wb-facet-triggers .wb-pill-btn:hover {
    background: color-mix(in srgb, var(--wb-surface-container-lowest) 70%, transparent);
    color: var(--wb-on-surface);
  }

  .wb-facet-triggers .wb-pill-btn-on,
  .wb-facet-triggers .wb-pill-btn-on:hover {
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-primary-container);
    border-color: color-mix(in srgb, var(--wb-primary) 35%, transparent);
    box-shadow: var(--wb-shadow-pill);
  }

  .wb-pill-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 16px;
    height: 15px;
    padding: 0 4px;
    border-radius: var(--wb-r-full);
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    font-size: var(--wb-fs-xs);
    line-height: 1;
    font-family: var(--wb-font-mono);
    font-variant-numeric: tabular-nums;
  }

  .wb-stfind {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    white-space: nowrap;
  }

  .wb-stfind-err {
    color: var(--wb-error);
  }

  .wb-preset-controls {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;
  }

  .wb-preset-sel {
    min-width: 120px;
  }

  .wb-preset-form {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .wb-preset-input {
    width: 110px;
    height: 26px;
    padding: 0 8px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    outline: none;
  }

  .wb-preset-input:focus {
    border-color: var(--wb-primary);
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-facet-tray {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
    padding: 6px 10px;
    background: var(--wb-surface-container-low);
    border-top: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .wb-opt-pill {
    height: 22px;
    padding: 0 9px;
    border-radius: var(--wb-r-full);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      border-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-opt-pill:hover {
    color: var(--wb-on-surface);
    border-color: var(--wb-outline);
  }

  .wb-opt-pill-active {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    border-color: var(--wb-primary);
    font-weight: 500;
  }

  .wb-chips-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 10px;
    border-top: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
    background: var(--wb-surface-container-low);
  }

  .wb-chips-list {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
    min-width: 0;
  }

  .wb-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 21px;
    padding: 0 4px 0 8px;
    border-radius: var(--wb-r-full);
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    border: 1px solid color-mix(in srgb, var(--wb-primary) 28%, transparent);
    font-family: var(--wb-font-mono);
    font-size: var(--wb-fs-xs);
    max-width: 240px;
  }

  .wb-chip-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .wb-chip-rm {
    width: 14px;
    height: 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--wb-r-full);
    background: transparent;
    color: inherit;
    padding: 0;
    cursor: pointer;
    opacity: 0.75;
    transition: opacity var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-chip-rm :global(svg) {
    width: 10px;
    height: 10px;
  }

  .wb-chip-rm:hover {
    opacity: 1;
  }

  .wb-clear-all {
    border: 0;
    background: transparent;
    color: var(--wb-primary);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    padding: 2px 6px;
    border-radius: var(--wb-r-xs);
  }

  .wb-clear-all:hover {
    background: var(--wb-primary-container);
  }
</style>
