<script lang="ts">
  // Grouped 3-cluster quick toolbar rendered inside the topbar when
  // tool layout mode is "topbar" (Spec #1 / Ticket #3).
  import { t } from '../../lib/i18n.svelte';
  import {
    TOOL_GROUPS,
    TOOL_REGISTRY,
    applyQuickBarToTools,
    type QuickBarDisplayMode,
    type ToolBadgeState,
    type ToolDrawerId,
    type ToolEntry,
    type ToolId,
    type ToolRichBadgeMeta,
  } from '../../lib/tool-registry';
  import Icon from '../../lib/ui/Icon.svelte';
  import LowFreqToolsMenu from './LowFreqToolsMenu.svelte';

  interface Props {
    badges: Record<ToolId, ToolBadgeState>;
    openDrawer: ToolDrawerId | null;
    onToolClick: (tool: ToolEntry) => void;
    onToolToggle: (tool: ToolEntry) => void;
    order?: readonly ToolId[];
    hiddenIds?: ReadonlySet<ToolId>;
    displayMode?: QuickBarDisplayMode;
    grouped?: boolean;
    badgeMeta?: Partial<Record<ToolId, ToolRichBadgeMeta>>;
    onToolContextMenu?: (e: MouseEvent, tool: ToolEntry) => void;
    onCustomize?: () => void;
    onOpenToolPage?: (id: string) => void;
    onOpenScriptEnv?: () => void;
    onOpenAccessTokens?: () => void;
    onBpPauseClick?: () => void;
  }

  let {
    badges,
    openDrawer,
    onToolClick,
    onToolToggle,
    order,
    hiddenIds,
    displayMode = 'auto',
    grouped = true,
    badgeMeta,
    onToolContextMenu,
    onCustomize,
    onOpenToolPage,
    onOpenScriptEnv,
    onOpenAccessTokens,
    onBpPauseClick,
  }: Props = $props();

  let flatTools = $derived(applyQuickBarToTools(TOOL_REGISTRY, order, hiddenIds));

  type ToolbarTone = 'success' | 'warning' | 'error' | 'primary';

  function resolveTone(tool: ToolEntry, badge?: ToolBadgeState, meta?: ToolRichBadgeMeta): ToolbarTone {
    if (meta?.alert === 'error' || meta?.upstreamState === 'failed') return 'error';
    if (meta?.alert === 'warning' || meta?.upstreamState === 'degraded') return 'warning';
    const rawTone: string | undefined = badge?.tone;
    if (rawTone === 'error' || tool.id === 'breakpoint') return 'error';
    if (rawTone === 'warning' || tool.id === 'throttle') return 'warning';
    if (rawTone === 'primary') return 'primary';
    return 'success';
  }

  function toolTip(tool: ToolEntry, active: boolean, meta?: ToolRichBadgeMeta): string {
    if (meta?.tip) return meta.tip;
    const label = t(tool.labelKey);
    if (!tool.toggleable) return label;
    return t(active ? 'rule.state_enabled' : 'rule.state_disabled', { label });
  }

  function handleContextMenu(e: MouseEvent, tool: ToolEntry): void {
    e.preventDefault();
    if (onToolContextMenu) {
      onToolContextMenu(e, tool);
      return;
    }
    if (tool.toggleable) {
      onToolToggle(tool);
    }
  }
</script>

{#snippet renderToolButton(tool: ToolEntry)}
  {@const badge = badges[tool.id]}
  {@const meta = badgeMeta?.[tool.id]}
  {@const active = badge?.active ?? false}
  {@const tone = resolveTone(tool, badge, meta)}
  {@const drawerOpen = tool.drawerId !== undefined && openDrawer === tool.drawerId}
  {@const iconName = !active && tool.inactiveIcon ? tool.inactiveIcon : tool.icon}
  <button
    type="button"
    class="wb-tb-btn"
    class:wb-tb-btn-on={active && tone === 'success'}
    class:wb-tb-btn-warn={(active && tone === 'warning') || meta?.alert === 'warning'}
    class:wb-tb-btn-err={(active && tone === 'error') || meta?.alert === 'error'}
    class:wb-tb-btn-primary={active && tone === 'primary'}
    class:wb-tb-btn-drawer={drawerOpen && !active}
    data-testid="wb-tool-{tool.id}"
    data-tool-id={tool.id}
    data-tool-layout="topbar"
    data-active={active ? '1' : '0'}
    data-alert={meta?.alert ?? ''}
    data-upstream-state={meta?.upstreamState ?? ''}
    data-tip={toolTip(tool, active, meta)}
    aria-label={t(tool.labelKey)}
    aria-pressed={tool.toggleable ? active : drawerOpen}
    onclick={(e) => {
      const hitPause = (e.target as HTMLElement | null)?.closest?.('#bpPause');
      if (hitPause && onBpPauseClick) {
        e.stopPropagation();
        onBpPauseClick();
        return;
      }
      onToolClick(tool);
    }}
    oncontextmenu={(e) => handleContextMenu(e, tool)}
  >
    <span class="wb-tb-icon" aria-hidden="true">
      <Icon name={iconName} />
    </span>
    <span class="wb-tb-label">{t(tool.labelKey)}</span>
    {#if tool.id === 'breakpoint' && meta?.count && meta.count > 0}
      <span id="bpPause" class="wb-tb-count wb-tb-count-err show" data-testid="wb-bp-pause">
        <span class="n">{meta.count > 99 ? '99+' : meta.count}</span>
      </span>
    {:else if tool.id === 'ssl' && meta?.count && meta.count > 0}
      <span
        id="sslMainAbWatch"
        class="wb-tb-count"
        class:wb-tb-count-warn={tone === 'warning'}
        class:wb-tb-count-err={tone === 'error'}
        data-testid="wb-ssl-ab-watch"
      >
        {meta.count > 99 ? '99+' : meta.count}
      </span>
    {:else if meta?.count && meta.count > 0}
      <span
        class="wb-tb-count"
        class:wb-tb-count-warn={tone === 'warning'}
        class:wb-tb-count-err={tone === 'error'}
        data-testid="wb-badge-count-{tool.id}"
      >
        {meta.count > 99 ? '99+' : meta.count}
      </span>
    {:else if active || meta?.alert}
      <span
        class="wb-tb-dot"
        class:wb-tb-dot-warn={tone === 'warning'}
        class:wb-tb-dot-err={tone === 'error'}
        class:wb-tb-dot-primary={tone === 'primary'}
        aria-hidden="true"
      ></span>
    {/if}
  </button>
{/snippet}

<div
  class="wb-topbar-groups"
  data-testid="wb-topbar-grouped"
  data-display-mode={displayMode}
  data-grouped={grouped ? 'true' : 'false'}
  role="toolbar"
  aria-label={t('menu.tools')}
>
  {#if grouped}
    {#each TOOL_GROUPS as group (group.id)}
      {@const items = applyQuickBarToTools(group.items, order, hiddenIds)}
      {#if items.length > 0}
        <div class="wb-tb-cluster" data-testid="wb-tb-group-{group.id}">
          {#each items as tool (tool.id)}
            {@render renderToolButton(tool)}
          {/each}
        </div>
      {/if}
    {/each}
  {:else if flatTools.length > 0}
    <div class="wb-tb-cluster wb-tb-flat" data-testid="wb-tb-group-flat">
      {#each flatTools as tool (tool.id)}
        {@render renderToolButton(tool)}
      {/each}
    </div>
  {/if}

  <LowFreqToolsMenu
    placement="topbar"
    {onOpenToolPage}
    {onOpenScriptEnv}
    {onOpenAccessTokens}
  />

  {#if onCustomize}
    <button
      type="button"
      class="wb-tb-tune"
      data-testid="wb-toolbar-customize"
      data-tip={t('qb.title')}
      aria-label={t('qb.title')}
      onclick={onCustomize}
    >
      <Icon name="ic_action_tune" />
    </button>
  {/if}
</div>

<style>
  .wb-topbar-groups {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex-wrap: nowrap;
  }

  .wb-tb-cluster {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container);
    border: 1px solid var(--wb-outline-variant);
    flex-shrink: 0;
  }

  .wb-tb-btn {
    position: relative;
    height: 28px;
    min-width: 28px;
    padding: 0 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    border: 1px solid transparent;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      border-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-tb-btn:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-tb-btn:focus-visible {
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-tb-btn-on {
    background: var(--wb-success-container);
    color: var(--wb-on-success-container);
    border-color: color-mix(in srgb, var(--wb-success) 28%, transparent);
  }

  .wb-tb-btn-warn {
    background: var(--wb-warning-container);
    color: var(--wb-on-warning-container);
    border-color: color-mix(in srgb, var(--wb-warning) 28%, transparent);
  }

  .wb-tb-btn-err {
    background: var(--wb-error-container);
    color: var(--wb-on-error-container);
    border-color: color-mix(in srgb, var(--wb-error) 28%, transparent);
  }

  .wb-tb-btn-primary,
  .wb-tb-btn-drawer {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    border-color: color-mix(in srgb, var(--wb-primary) 26%, transparent);
  }

  .wb-tb-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .wb-tb-icon :global(svg) {
    width: 15px;
    height: 15px;
  }

  .wb-tb-label {
    line-height: 1;
  }

  .wb-tb-dot {
    width: 5px;
    height: 5px;
    border-radius: var(--wb-r-full);
    background: var(--wb-success);
    flex-shrink: 0;
    pointer-events: none;
  }

  .wb-tb-dot-warn {
    background: var(--wb-warning);
  }

  .wb-tb-dot-err {
    background: var(--wb-error);
  }

  .wb-tb-dot-primary {
    background: var(--wb-primary);
  }

  .wb-tb-count {
    min-width: 14px;
    height: 14px;
    padding: 0 3px;
    border-radius: var(--wb-r-full);
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    font-size: 9px;
    font-weight: 600;
    line-height: 14px;
    text-align: center;
    flex-shrink: 0;
  }

  .wb-tb-count-warn {
    background: var(--wb-warning);
    color: var(--wb-on-warning);
  }

  .wb-tb-count-err {
    background: var(--wb-error);
    color: var(--wb-on-error);
  }

  .wb-tb-tune {
    width: 28px;
    height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid transparent;
    border-radius: var(--wb-r-sm);
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
    flex-shrink: 0;
  }

  .wb-tb-tune :global(svg) {
    width: 16px;
    height: 16px;
  }

  .wb-tb-tune:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-topbar-groups[data-display-mode='icon'] .wb-tb-label {
    display: none;
  }

  .wb-topbar-groups[data-display-mode='icon'] .wb-tb-btn {
    width: 28px;
    height: 28px;
    padding: 0;
    gap: 0;
  }

  .wb-topbar-groups[data-display-mode='icon'] .wb-tb-icon :global(svg) {
    width: 16px;
    height: 16px;
  }

  .wb-topbar-groups[data-display-mode='icon'] .wb-tb-dot {
    position: absolute;
    top: -1px;
    right: -1px;
    width: 7px;
    height: 7px;
    box-shadow: 0 0 0 1.5px var(--wb-surface-container);
  }

  @media (max-width: 1360px) {
    .wb-topbar-groups[data-display-mode='auto'] .wb-tb-label {
      display: none;
    }

    .wb-topbar-groups[data-display-mode='auto'] .wb-tb-btn {
      width: 28px;
      height: 28px;
      padding: 0;
      gap: 0;
    }

    .wb-topbar-groups[data-display-mode='auto'] .wb-tb-icon :global(svg) {
      width: 16px;
      height: 16px;
    }

    .wb-topbar-groups[data-display-mode='auto'] .wb-tb-dot {
      position: absolute;
      top: -1px;
      right: -1px;
      width: 7px;
      height: 7px;
      box-shadow: 0 0 0 1.5px var(--wb-surface-container);
    }
  }
</style>
