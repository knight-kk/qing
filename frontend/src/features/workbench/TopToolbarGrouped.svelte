<script lang="ts">
  // Grouped 3-cluster quick toolbar rendered inside the topbar when
  // tool layout mode is "topbar" (Spec #1 / Ticket #3).
  import { t } from '../../lib/i18n.svelte';
  import {
    TOOL_GROUPS,
    type ToolBadgeState,
    type ToolDrawerId,
    type ToolEntry,
    type ToolId,
  } from '../../lib/tool-registry';
  import Icon from '../../lib/ui/Icon.svelte';
  import LowFreqToolsMenu from './LowFreqToolsMenu.svelte';

  interface Props {
    badges: Record<ToolId, ToolBadgeState>;
    openDrawer: ToolDrawerId | null;
    onToolClick: (tool: ToolEntry) => void;
    onToolToggle: (tool: ToolEntry) => void;
  }

  let { badges, openDrawer, onToolClick, onToolToggle }: Props = $props();

  type ToolbarTone = 'success' | 'warning' | 'error' | 'primary';

  function resolveTone(tool: ToolEntry, badge?: ToolBadgeState): ToolbarTone {
    const rawTone: string | undefined = badge?.tone;
    if (rawTone === 'error' || tool.id === 'breakpoint') return 'error';
    if (rawTone === 'warning' || tool.id === 'throttle') return 'warning';
    if (rawTone === 'primary') return 'primary';
    return 'success';
  }

  function toolTip(tool: ToolEntry, active: boolean): string {
    const label = t(tool.labelKey);
    if (!tool.toggleable) return label;
    return t(active ? 'rule.state_enabled' : 'rule.state_disabled', { label });
  }

  function handleContextMenu(e: MouseEvent, tool: ToolEntry): void {
    e.preventDefault();
    if (tool.toggleable) {
      onToolToggle(tool);
    }
  }
</script>

<div class="wb-topbar-groups" data-testid="wb-topbar-grouped" role="toolbar" aria-label={t('menu.tools')}>
  {#each TOOL_GROUPS as group (group.id)}
    <div class="wb-tb-cluster" data-testid="wb-tb-group-{group.id}">
      {#each group.items as tool (tool.id)}
        {@const badge = badges[tool.id]}
        {@const active = badge?.active ?? false}
        {@const tone = resolveTone(tool, badge)}
        {@const drawerOpen = tool.drawerId !== undefined && openDrawer === tool.drawerId}
        {@const iconName = !active && tool.inactiveIcon ? tool.inactiveIcon : tool.icon}
        <button
          type="button"
          class="wb-tb-btn"
          class:wb-tb-btn-on={active && tone === 'success'}
          class:wb-tb-btn-warn={active && tone === 'warning'}
          class:wb-tb-btn-err={active && tone === 'error'}
          class:wb-tb-btn-primary={active && tone === 'primary'}
          class:wb-tb-btn-drawer={drawerOpen && !active}
          data-testid="wb-tool-{tool.id}"
          data-tool-id={tool.id}
          data-tool-layout="topbar"
          data-active={active ? '1' : '0'}
          data-tip={toolTip(tool, active)}
          aria-label={t(tool.labelKey)}
          aria-pressed={tool.toggleable ? active : drawerOpen}
          onclick={() => onToolClick(tool)}
          oncontextmenu={(e) => handleContextMenu(e, tool)}
        >
          <span class="wb-tb-icon" aria-hidden="true">
            <Icon name={iconName} />
          </span>
          <span class="wb-tb-label">{t(tool.labelKey)}</span>
          {#if active}
            <span
              class="wb-tb-dot"
              class:wb-tb-dot-warn={tone === 'warning'}
              class:wb-tb-dot-err={tone === 'error'}
              class:wb-tb-dot-primary={tone === 'primary'}
              aria-hidden="true"
            ></span>
          {/if}
        </button>
      {/each}
    </div>
  {/each}

  <LowFreqToolsMenu placement="topbar" />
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

  @media (max-width: 1360px) {
    .wb-tb-label {
      display: none;
    }

    .wb-tb-btn {
      width: 28px;
      height: 28px;
      padding: 0;
      gap: 0;
    }

    .wb-tb-icon :global(svg) {
      width: 16px;
      height: 16px;
    }

    .wb-tb-dot {
      position: absolute;
      top: -1px;
      right: -1px;
      width: 7px;
      height: 7px;
      box-shadow: 0 0 0 1.5px var(--wb-surface-container);
    }
  }
</style>
