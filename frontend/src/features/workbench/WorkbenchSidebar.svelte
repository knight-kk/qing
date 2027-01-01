<script lang="ts">
  // Collapsible, resizable 7-group Workbench sidebar (Spec #1 / Ticket #4).
  // Groups: Favorites, Bookmarks, Devices, Sources, Apps, Domains, Structure.
  // Resizing uses pointer capture directly on the handle element (no document listeners).
  import type { FlowSourceKey, WorkbenchTreeSelection } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import { createSplitterHandlers } from '../../lib/ui/splitter';
  import {
    clampSidebarWidth,
    type TreeStructNode,
    type WorkbenchGroupId,
    type WorkbenchTreeModel,
  } from '../../lib/workbench-tree';

  interface Props {
    tree: WorkbenchTreeModel;
    selection: WorkbenchTreeSelection;
    groupOpen: Record<WorkbenchGroupId, boolean>;
    structOpen: Record<string, boolean>;
    width: number;
    collapsed: boolean;
    onWidthChange: (width: number) => void;
    onToggleCollapse: () => void;
    onToggleGroup: (groupId: WorkbenchGroupId) => void;
    onToggleStructNode: (path: string, defaultOpen: boolean) => void;
    onToggleSelection: (
      group: 'favoriteIds' | 'bookmarkDomains' | 'devices' | 'sources' | 'apps' | 'domains' | 'structPrefixes',
      value: string,
    ) => void;
    onToggleBookmarkDomain: (domain: string) => void;
    onClearSelection: () => void;
  }

  let {
    tree,
    selection,
    groupOpen,
    structOpen,
    width,
    collapsed,
    onWidthChange,
    onToggleCollapse,
    onToggleGroup,
    onToggleStructNode,
    onToggleSelection,
    onToggleBookmarkDomain,
    onClearSelection,
  }: Props = $props();

  let dragging = $state(false);

  function sourceLabel(key: FlowSourceKey): string {
    switch (key) {
      case 'ai-local':
        return t('fc.origin_ai_local');
      case 'ai-driven':
        return t('fc.origin_ai_driven');
      case 'replay':
        return t('fc.replay');
      case 'user':
      default:
        return t('fc.origin_user');
    }
  }

  function isSelected(
    group: keyof WorkbenchTreeSelection,
    value: string,
  ): boolean {
    const arr = selection[group] as readonly string[] | undefined;
    return Boolean(arr && arr.includes(value));
  }

  function hasAnySelection(): boolean {
    return Boolean(
      (selection.favoriteIds?.length ?? 0) > 0 ||
        (selection.bookmarkDomains?.length ?? 0) > 0 ||
        (selection.devices?.length ?? 0) > 0 ||
        (selection.sources?.length ?? 0) > 0 ||
        (selection.apps?.length ?? 0) > 0 ||
        (selection.domains?.length ?? 0) > 0 ||
        (selection.structPrefixes?.length ?? 0) > 0,
    );
  }

  const splitterHandlers = createSplitterHandlers({
    axis: 'x',
    direction: 1,
    getSize: () => width,
    setSize: (next) => onWidthChange(next),
    clamp: clampSidebarWidth,
    onActiveChange: (active) => {
      dragging = active;
    },
  });

  interface FlatStructRow {
    node: TreeStructNode;
    expanded: boolean;
  }

  let flatStructRows = $derived.by<FlatStructRow[]>(() => {
    const out: FlatStructRow[] = [];
    const visit = (nodes: readonly TreeStructNode[]): void => {
      for (const node of nodes) {
        const expanded = structOpen[node.path] ?? node.depth === 0;
        out.push({ node, expanded });
        if (expanded && node.children.length > 0) {
          visit(node.children);
        }
      }
    };
    visit(tree.struct);
    return out;
  });

  const bookmarkedSet = $derived(new Set(tree.bookmarks.domains.map((d) => d.domain)));
</script>

{#if collapsed}
  <aside
    class="wb-sb-collapsed"
    data-testid="wb-sidebar"
    data-collapsed="1"
    aria-label={t('tool.workbench')}
  >
    <button
      type="button"
      class="wb-sb-expand-btn"
      data-testid="wb-sidebar-toggle"
      aria-label={t('menu.view.expand_sidebar')}
      data-tip={t('menu.view.expand_sidebar')}
      onclick={onToggleCollapse}
    >
      <Icon name="ic_action_expand" />
    </button>
  </aside>
{:else}
  <div class="wb-sb-wrap" style:width={`${width}px`}>
    <aside
      class="wb-sb"
      data-testid="wb-sidebar"
      data-collapsed="0"
      data-width={width}
      aria-label={t('tool.workbench')}
    >
      <div class="wb-sb-head">
        <span class="wb-sb-title">{t('tool.workbench')}</span>
        <div class="wb-sb-head-actions">
          {#if hasAnySelection()}
            <button
              type="button"
              class="wb-sb-mini-btn"
              data-testid="wb-sidebar-clear"
              onclick={onClearSelection}
            >
              {t('ms.clear_filter')}
            </button>
          {/if}
          <button
            type="button"
            class="wb-sb-icon-btn"
            data-testid="wb-sidebar-toggle"
            aria-label={t('menu.view.collapse_sidebar')}
            data-tip={t('menu.view.collapse_sidebar')}
            onclick={onToggleCollapse}
          >
            <Icon name="ic_action_folder_collapse" />
          </button>
        </div>
      </div>

      <div class="wb-sb-scroll">
        <!-- 1. Favorites -->
        <section class="wb-tg" data-testid="wb-tree-group-favorites" data-open={groupOpen.favorites ? '1' : '0'}>
          <button
            type="button"
            class="wb-tg-head"
            data-testid="wb-tree-toggle-favorites"
            aria-expanded={groupOpen.favorites}
            onclick={() => onToggleGroup('favorites')}
          >
            <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.favorites} aria-hidden="true">
              <Icon name="ui_chevron_down" />
            </span>
            <span>{t('wt.fav_group')}</span>
          </button>
          {#if groupOpen.favorites}
            <div class="wb-tg-body">
              <button
                type="button"
                class="wb-ti"
                class:wb-ti-active={isSelected('favoriteIds', '__all__')}
                data-testid="wb-tree-item-favorites-all"
                aria-pressed={isSelected('favoriteIds', '__all__')}
                onclick={() => onToggleSelection('favoriteIds', '__all__')}
              >
                <span class="wb-ti-label">
                  <span class="wb-star-ico" aria-hidden="true"><Icon name="ui_star_fill" /></span>
                  <span>{t('fx.my_favorites')}</span>
                </span>
                <span class="wb-ti-count wb-tabular">{tree.favorites.count}</span>
              </button>
            </div>
          {/if}
        </section>

        <!-- 2. Bookmarks -->
        <section class="wb-tg" data-testid="wb-tree-group-bookmarks" data-open={groupOpen.bookmarks ? '1' : '0'}>
          <button
            type="button"
            class="wb-tg-head"
            data-testid="wb-tree-toggle-bookmarks"
            aria-expanded={groupOpen.bookmarks}
            onclick={() => onToggleGroup('bookmarks')}
          >
            <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.bookmarks} aria-hidden="true">
              <Icon name="ui_chevron_down" />
            </span>
            <span>{t('fx.bookmark_label')}</span>
          </button>
          {#if groupOpen.bookmarks}
            <div class="wb-tg-body">
              {#if tree.bookmarks.domains.length === 0}
                <div class="wb-tg-empty">{t('wt.my_bookmarks')}</div>
              {:else}
                {#each tree.bookmarks.domains as item (item.domain)}
                  {@const active = isSelected('bookmarkDomains', item.domain)}
                  <button
                    type="button"
                    class="wb-ti wb-ti-mono"
                    class:wb-ti-active={active}
                    data-testid="wb-tree-item-bookmarks"
                    data-value={item.domain}
                    aria-pressed={active}
                    onclick={() => onToggleSelection('bookmarkDomains', item.domain)}
                  >
                    <span class="wb-ti-label">
                      <Icon name="ic_action_folder_bookmark" />
                      <span class="wb-trunc">{item.domain}</span>
                    </span>
                    <span class="wb-ti-count wb-tabular">{item.count}</span>
                  </button>
                {/each}
              {/if}
            </div>
          {/if}
        </section>

        <!-- 3. Devices -->
        <section class="wb-tg" data-testid="wb-tree-group-devices" data-open={groupOpen.devices ? '1' : '0'}>
          <button
            type="button"
            class="wb-tg-head"
            data-testid="wb-tree-toggle-devices"
            aria-expanded={groupOpen.devices}
            onclick={() => onToggleGroup('devices')}
          >
            <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.devices} aria-hidden="true">
              <Icon name="ui_chevron_down" />
            </span>
            <span>{t('col.device')}</span>
          </button>
          {#if groupOpen.devices}
            <div class="wb-tg-body">
              {#if tree.devices.length === 0}
                <div class="wb-tg-empty">{t('dv.no_data')}</div>
              {:else}
                {#each tree.devices as dev (dev.key)}
                  {@const active = isSelected('devices', dev.key)}
                  <button
                    type="button"
                    class="wb-ti"
                    class:wb-ti-active={active}
                    data-testid="wb-tree-item-devices"
                    data-value={dev.key}
                    aria-pressed={active}
                    onclick={() => onToggleSelection('devices', dev.key)}
                  >
                    <span class="wb-ti-label">
                      <Icon name={dev.key === 'local' ? 'ic_device_desktop' : 'ic_device_iphone'} />
                      <span class="wb-trunc">{dev.key === 'local' ? t('fc.local') : dev.label}</span>
                    </span>
                    <span class="wb-ti-count wb-tabular">{dev.count}</span>
                  </button>
                {/each}
              {/if}
            </div>
          {/if}
        </section>

        <!-- 4. Sources -->
        <section class="wb-tg" data-testid="wb-tree-group-sources" data-open={groupOpen.sources ? '1' : '0'}>
          <button
            type="button"
            class="wb-tg-head"
            data-testid="wb-tree-toggle-sources"
            aria-expanded={groupOpen.sources}
            onclick={() => onToggleGroup('sources')}
          >
            <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.sources} aria-hidden="true">
              <Icon name="ui_chevron_down" />
            </span>
            <span>{t('fc.origin')}</span>
          </button>
          {#if groupOpen.sources}
            <div class="wb-tg-body">
              {#if tree.sources.length === 0}
                <div class="wb-tg-empty">{t('dv.no_data')}</div>
              {:else}
                {#each tree.sources as src (src.key)}
                  {@const active = isSelected('sources', src.key)}
                  <button
                    type="button"
                    class="wb-ti"
                    class:wb-ti-active={active}
                    data-testid="wb-tree-item-sources"
                    data-value={src.key}
                    aria-pressed={active}
                    onclick={() => onToggleSelection('sources', src.key)}
                  >
                    <span class="wb-ti-label wb-trunc">{sourceLabel(src.key)}</span>
                    <span class="wb-ti-count wb-tabular">{src.count}</span>
                  </button>
                {/each}
              {/if}
            </div>
          {/if}
        </section>

        <!-- 5. Applications -->
        <section class="wb-tg" data-testid="wb-tree-group-apps" data-open={groupOpen.apps ? '1' : '0'}>
          <button
            type="button"
            class="wb-tg-head"
            data-testid="wb-tree-toggle-apps"
            aria-expanded={groupOpen.apps}
            onclick={() => onToggleGroup('apps')}
          >
            <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.apps} aria-hidden="true">
              <Icon name="ui_chevron_down" />
            </span>
            <span>{t('fc.app')}</span>
          </button>
          {#if groupOpen.apps}
            <div class="wb-tg-body">
              {#if tree.apps.length === 0}
                <div class="wb-tg-empty">{t('fc.unknown_app')}</div>
              {:else}
                {#each tree.apps as app (app.key)}
                  {@const active = isSelected('apps', app.key)}
                  <button
                    type="button"
                    class="wb-ti"
                    class:wb-ti-active={active}
                    data-testid="wb-tree-item-apps"
                    data-value={app.key}
                    aria-pressed={active}
                    onclick={() => onToggleSelection('apps', app.key)}
                  >
                    <span class="wb-ti-label wb-trunc">{app.label}</span>
                    <span class="wb-ti-count wb-tabular">{app.count}</span>
                  </button>
                {/each}
              {/if}
            </div>
          {/if}
        </section>

        <!-- 6. Domains -->
        <section class="wb-tg" data-testid="wb-tree-group-domains" data-open={groupOpen.domains ? '1' : '0'}>
          <button
            type="button"
            class="wb-tg-head"
            data-testid="wb-tree-toggle-domains"
            aria-expanded={groupOpen.domains}
            onclick={() => onToggleGroup('domains')}
          >
            <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.domains} aria-hidden="true">
              <Icon name="ui_chevron_down" />
            </span>
            <span>{t('col.host')}</span>
          </button>
          {#if groupOpen.domains}
            <div class="wb-tg-body">
              {#if tree.domains.length === 0}
                <div class="wb-tg-empty">{t('dv.no_data')}</div>
              {:else}
                {#each tree.domains as dom (dom.host)}
                  {@const active = isSelected('domains', dom.host)}
                  {@const isBm = bookmarkedSet.has(dom.host)}
                  <div class="wb-ti-row" class:wb-ti-row-active={active}>
                    <button
                      type="button"
                      class="wb-ti wb-ti-mono wb-ti-grow"
                      class:wb-ti-active={active}
                      data-testid="wb-tree-item-domains"
                      data-value={dom.host}
                      aria-pressed={active}
                      onclick={() => onToggleSelection('domains', dom.host)}
                    >
                      <span class="wb-ti-label wb-trunc">{dom.host}</span>
                      <span class="wb-ti-count wb-tabular">{dom.count}</span>
                    </button>
                    <button
                      type="button"
                      class="wb-ti-bm"
                      class:wb-ti-bm-on={isBm}
                      data-testid="wb-tree-bookmark-toggle"
                      data-value={dom.host}
                      aria-label={isBm ? t('fx.remove_bookmark') : t('fx.add_bookmark')}
                      aria-pressed={isBm}
                      onclick={() => onToggleBookmarkDomain(dom.host)}
                    >
                      <Icon name="ic_action_folder_bookmark" />
                    </button>
                  </div>
                {/each}
              {/if}
            </div>
          {/if}
        </section>

        <!-- 7. Structure Tree -->
        <section class="wb-tg" data-testid="wb-tree-group-struct" data-open={groupOpen.struct ? '1' : '0'}>
          <button
            type="button"
            class="wb-tg-head"
            data-testid="wb-tree-toggle-struct"
            aria-expanded={groupOpen.struct}
            onclick={() => onToggleGroup('struct')}
          >
            <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.struct} aria-hidden="true">
              <Icon name="ui_chevron_down" />
            </span>
            <span>{t('wt.struct_group')}</span>
          </button>
          {#if groupOpen.struct}
            <div class="wb-tg-body">
              {#if flatStructRows.length === 0}
                <div class="wb-tg-empty">{t('dv.no_data')}</div>
              {:else}
                {#each flatStructRows as row (row.node.path)}
                  {@const active = isSelected('structPrefixes', row.node.path)}
                  <div class="wb-st-row" style:padding-left={`${row.node.depth * 12 + 4}px`}>
                    {#if row.node.children.length > 0}
                      <button
                        type="button"
                        class="wb-st-chev"
                        class:wb-tg-chev-open={row.expanded}
                        aria-label={t('wt.toggle_expand_aria')}
                        onclick={() => onToggleStructNode(row.node.path, row.node.depth === 0)}
                      >
                        <Icon name="ui_chevron_down" />
                      </button>
                    {:else}
                      <span class="wb-st-spacer" aria-hidden="true"></span>
                    {/if}
                    <button
                      type="button"
                      class="wb-ti wb-ti-mono wb-ti-grow"
                      class:wb-ti-active={active}
                      data-testid="wb-tree-item-struct"
                      data-value={row.node.path}
                      aria-pressed={active}
                      onclick={() => onToggleSelection('structPrefixes', row.node.path)}
                    >
                      <span class="wb-ti-label wb-trunc">{row.node.label}</span>
                      <span class="wb-ti-count wb-tabular">{row.node.count}</span>
                    </button>
                  </div>
                {/each}
              {/if}
            </div>
          {/if}
        </section>
      </div>
    </aside>

    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="wb-sb-resize"
      class:wb-sb-resize-active={dragging}
      data-testid="wb-sidebar-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('ui.drag_width')}
      aria-valuemin={180}
      aria-valuemax={440}
      aria-valuenow={width}
      tabindex="0"
      onpointerdown={splitterHandlers.onpointerdown}
      onpointermove={splitterHandlers.onpointermove}
      onpointerup={splitterHandlers.onpointerup}
      onpointercancel={splitterHandlers.onpointercancel}
      onkeydown={splitterHandlers.onkeydown}
    ></div>
  </div>
{/if}

<style>
  .wb-sb-wrap {
    display: flex;
    flex-shrink: 0;
    min-width: 180px;
    max-width: 440px;
    min-height: 0;
  }

  .wb-sb {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-radius: var(--wb-r-lg);
    background: var(--wb-surface-container-lowest);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-card, 0 1px 2px rgba(0, 0, 0, 0.18));
    overflow: hidden;
  }

  .wb-sb-collapsed {
    width: 34px;
    flex-shrink: 0;
    margin-right: var(--wb-space-xs);
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-top: var(--wb-space-xs);
    border-radius: var(--wb-r-lg);
    background: var(--wb-surface-container-lowest);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-card, 0 1px 2px rgba(0, 0, 0, 0.18));
  }

  .wb-sb-expand-btn,
  .wb-sb-icon-btn {
    width: 24px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-sb-expand-btn :global(svg),
  .wb-sb-icon-btn :global(svg) {
    width: 14px;
    height: 14px;
  }

  .wb-sb-expand-btn:hover,
  .wb-sb-icon-btn:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-sb-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 34px;
    padding: 5px 10px;
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
    flex-shrink: 0;
  }

  .wb-sb-title {
    font-size: var(--wb-fs-sm);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--wb-on-surface);
  }

  .wb-sb-head-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .wb-sb-mini-btn {
    height: 20px;
    padding: 0 6px;
    border-radius: var(--wb-r-xs);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
  }

  .wb-sb-mini-btn:hover {
    color: var(--wb-on-surface);
    background: var(--wb-surface-container-high);
  }

  .wb-sb-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .wb-tg {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .wb-tg-head {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 4px 6px;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
    text-align: left;
    cursor: pointer;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-tg-head:hover {
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
  }

  .wb-tg-chev,
  .wb-st-chev {
    width: 14px;
    height: 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transform: rotate(-90deg);
    transition: transform var(--wb-dur-state) var(--wb-ease-state);
    border: 0;
    background: transparent;
    color: inherit;
    padding: 0;
    cursor: pointer;
  }

  .wb-tg-chev :global(svg),
  .wb-st-chev :global(svg) {
    width: 12px;
    height: 12px;
  }

  .wb-tg-chev-open {
    transform: rotate(0deg);
  }

  .wb-tg-body {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding-left: 8px;
  }

  .wb-tg-empty {
    padding: 3px 8px;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    opacity: 0.7;
  }

  .wb-ti-row {
    display: flex;
    align-items: center;
    gap: 2px;
    border-radius: var(--wb-r-xs);
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-ti-row:hover {
    background: var(--wb-surface-container-low);
  }

  .wb-ti-row-active,
  .wb-ti-row-active:hover {
    background: var(--wb-primary-container);
  }

  .wb-ti {
    position: relative;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 4px 8px;
    border: 0;
    border-left: 2px solid transparent;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-sm);
    text-align: left;
    cursor: pointer;
    min-width: 0;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      border-left-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-ti-grow {
    flex: 1 1 auto;
    width: auto;
  }

  .wb-ti-mono {
    font-family: var(--wb-font-mono);
    font-size: var(--wb-fs-xs);
  }

  .wb-ti:hover {
    background: var(--wb-surface-container-low);
  }

  .wb-ti-row:hover .wb-ti:hover {
    background: transparent;
  }

  .wb-ti-active,
  .wb-ti-active:hover {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    font-weight: 500;
    border-left-color: var(--wb-row-sel-indicator);
  }

  .wb-ti-row-active .wb-ti-active,
  .wb-ti-row-active .wb-ti-active:hover {
    background: transparent;
  }

  .wb-ti-label {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }

  .wb-ti-label :global(svg) {
    width: 13px;
    height: 13px;
    flex-shrink: 0;
    color: var(--wb-on-surface-variant);
  }

  .wb-ti-active .wb-ti-label :global(svg) {
    color: var(--wb-primary);
  }

  .wb-star-ico {
    display: inline-flex;
    color: var(--wb-warning);
  }

  .wb-star-ico :global(svg) {
    color: var(--wb-warning);
  }

  .wb-ti-count {
    font-family: var(--wb-font-mono);
    font-variant-numeric: tabular-nums;
    font-size: var(--wb-fs-xs);
    line-height: 1;
    color: var(--wb-on-surface-variant);
    padding: 2px 5px;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container);
    flex-shrink: 0;
  }

  .wb-ti-active .wb-ti-count {
    color: var(--wb-primary);
    background: color-mix(in srgb, var(--wb-primary) 12%, transparent);
    font-weight: 600;
  }

  .wb-ti-bm {
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    opacity: 0.45;
    cursor: pointer;
  }

  .wb-ti-bm :global(svg) {
    width: 12px;
    height: 12px;
  }

  .wb-ti-bm:hover,
  .wb-ti-bm-on {
    opacity: 1;
    color: var(--wb-primary);
  }

  .wb-st-row {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
  }

  .wb-st-spacer {
    width: 14px;
    flex-shrink: 0;
  }

  .wb-trunc {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .wb-sb-resize {
    width: 8px;
    flex-shrink: 0;
    cursor: col-resize;
    position: relative;
    background: transparent;
    outline: none;
  }

  .wb-sb-resize::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    width: 3px;
    height: 36px;
    border-radius: var(--wb-r-full);
    background: transparent;
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-sb-resize:hover::after,
  .wb-sb-resize:focus-visible::after,
  .wb-sb-resize-active::after {
    background: var(--wb-primary);
  }
</style>
