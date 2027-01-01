<script lang="ts">
  // Tabs bar + structured filter pills (protocol, content-type, status, saved presets)
  // + keyword search + removable active filter chips + clear-all (Spec #1 / Ticket #4).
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
  import Icon from '../../lib/ui/Icon.svelte';
  import Qsel, { type QselOption } from '../../lib/ui/Qsel.svelte';

  interface Props {
    filter: FlowFilterState;
    debugCount: number;
    favoritesCount: number;
    chips: FilterChip[];
    presets: SavedFilterPreset[];
    capturing: boolean;
    onTabChange: (tab: FlowTab) => void;
    onToggleProtocol: (p: ProtocolFilter) => void;
    onToggleContentType: (c: ContentTypeFilter) => void;
    onToggleStatus: (s: StatusFilter) => void;
    onKeywordChange: (keyword: string) => void;
    onRemoveChip: (chip: FilterChip) => void;
    onClearAll: () => void;
    onApplyPreset: (presetId: string) => void;
    onSavePreset: (name: string) => void;
  }

  let {
    filter,
    debugCount,
    favoritesCount,
    chips,
    presets,
    capturing,
    onTabChange,
    onToggleProtocol,
    onToggleContentType,
    onToggleStatus,
    onKeywordChange,
    onRemoveChip,
    onClearAll,
    onApplyPreset,
    onSavePreset,
  }: Props = $props();

  let activeFacetPanel = $state<'none' | 'protocol' | 'contentType' | 'status'>('none');
  let savingPreset = $state(false);
  let presetName = $state('');
  let selectedPresetId = $state('');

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
      selectedPresetId = '';
    }
  }
</script>

<div class="wb-ftb" data-testid="wb-flow-tabs">
  <!-- Row 1: Tabs (debug / favorites) + live indicator -->
  <div class="wb-ftb-tabs">
    <div class="wb-ftb-tab-list" role="tablist">
      <button
        type="button"
        role="tab"
        class="wb-tab"
        class:wb-tab-active={filter.tab === 'debug'}
        data-testid="wb-tab-debug"
        aria-selected={filter.tab === 'debug'}
        onclick={() => onTabChange('debug')}
      >
        <span class="wb-tabular">{t('fv.debug_tab', { n: debugCount })}</span>
      </button>

      <button
        type="button"
        role="tab"
        class="wb-tab"
        class:wb-tab-active={filter.tab === 'favorites'}
        data-testid="wb-tab-favorites"
        aria-selected={filter.tab === 'favorites'}
        onclick={() => onTabChange('favorites')}
      >
        <Icon name="ui_star_fill" />
        <span>{t('fx.my_favorites')}</span>
        <span class="wb-tab-count wb-tabular">({favoritesCount})</span>
      </button>
    </div>

    <span class="wb-live-badge wb-mono" data-capturing={capturing ? '1' : '0'}>
      <span class="wb-live-dot" class:wb-live-dot-on={capturing} aria-hidden="true"></span>
      <span>{capturing ? t('cap.listening') : t('cap.paused')}</span>
    </span>
  </div>

  <!-- Row 2: Keyword search + Structured Filter Triggers + Saved Presets -->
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
  }

  .wb-tab {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 6px 12px;
    border: 0;
    border-top: 2px solid transparent;
    border-radius: var(--wb-r-sm) var(--wb-r-sm) 0 0;
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-sm);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      border-top-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-tab :global(svg) {
    width: 12px;
    height: 12px;
    color: var(--wb-warning);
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

  .wb-live-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    align-self: center;
    margin-bottom: 4px;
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
    flex: 1 1 180px;
    min-width: 140px;
    max-width: 300px;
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
