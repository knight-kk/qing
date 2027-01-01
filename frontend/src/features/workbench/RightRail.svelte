<script lang="ts">
  // 48px vertical right icon rail rendered when tool layout mode is "rail"
  // (default Precision Workbench layout, Spec #1 / Ticket #3).
  // Mirrors Stitch RightRailCollapsed.html & RightRailSysproxyDrawer.html.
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

  const assistantGroup = TOOL_GROUPS[0].items;
  const interceptGroup = TOOL_GROUPS[1].items;
  const proxyGroup = TOOL_GROUPS[2].items;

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

<aside class="wb-right-rail" data-testid="wb-right-rail" aria-label={t('menu.tools')}>
  <div class="wb-rr-section">
    {#each assistantGroup as tool (tool.id)}
      {@const badge = badges[tool.id]}
      {@const active = badge?.active ?? false}
      {@const drawerOpen = tool.drawerId !== undefined && openDrawer === tool.drawerId}
      {@const iconName = !active && tool.inactiveIcon ? tool.inactiveIcon : tool.icon}
      <button
        type="button"
        class="wb-rr-btn"
        class:wb-rr-btn-drawer={drawerOpen}
        data-testid="wb-tool-{tool.id}"
        data-tool-id={tool.id}
        data-tool-layout="rail"
        data-active={active ? '1' : '0'}
        data-tip={toolTip(tool, active)}
        aria-label={t(tool.labelKey)}
        aria-pressed={tool.toggleable ? active : drawerOpen}
        onclick={() => onToolClick(tool)}
        oncontextmenu={(e) => handleContextMenu(e, tool)}
      >
        <Icon name={iconName} />
        {#if active}
          <span
            class="wb-rr-dot"
            class:wb-rr-dot-warn={badge?.tone === 'warning'}
            class:wb-rr-dot-primary={badge?.tone === 'primary'}
            aria-hidden="true"
          ></span>
        {/if}
      </button>
    {/each}

    <span class="wb-rr-sep" aria-hidden="true"></span>

    {#each interceptGroup as tool (tool.id)}
      {@const badge = badges[tool.id]}
      {@const active = badge?.active ?? false}
      {@const iconName = !active && tool.inactiveIcon ? tool.inactiveIcon : tool.icon}
      <button
        type="button"
        class="wb-rr-btn"
        data-testid="wb-tool-{tool.id}"
        data-tool-id={tool.id}
        data-tool-layout="rail"
        data-active={active ? '1' : '0'}
        data-tip={toolTip(tool, active)}
        aria-label={t(tool.labelKey)}
        aria-pressed={active}
        onclick={() => onToolClick(tool)}
        oncontextmenu={(e) => handleContextMenu(e, tool)}
      >
        <Icon name={iconName} />
        {#if active}
          <span
            class="wb-rr-dot"
            class:wb-rr-dot-warn={badge?.tone === 'warning'}
            class:wb-rr-dot-primary={badge?.tone === 'primary'}
            aria-hidden="true"
          ></span>
        {/if}
      </button>
    {/each}
  </div>

  <div class="wb-rr-section">
    {#each proxyGroup as tool (tool.id)}
      {@const badge = badges[tool.id]}
      {@const active = badge?.active ?? false}
      {@const drawerOpen = tool.drawerId !== undefined && openDrawer === tool.drawerId}
      {@const iconName = !active && tool.inactiveIcon ? tool.inactiveIcon : tool.icon}
      <button
        type="button"
        class="wb-rr-btn"
        class:wb-rr-btn-drawer={drawerOpen}
        data-testid="wb-tool-{tool.id}"
        data-tool-id={tool.id}
        data-tool-layout="rail"
        data-active={active ? '1' : '0'}
        data-tip={toolTip(tool, active)}
        aria-label={t(tool.labelKey)}
        aria-pressed={tool.toggleable ? active : drawerOpen}
        onclick={() => onToolClick(tool)}
        oncontextmenu={(e) => handleContextMenu(e, tool)}
      >
        <Icon name={iconName} />
        {#if active}
          <span
            class="wb-rr-dot"
            class:wb-rr-dot-warn={badge?.tone === 'warning'}
            class:wb-rr-dot-primary={badge?.tone === 'primary'}
            aria-hidden="true"
          ></span>
        {/if}
      </button>
    {/each}

    <span class="wb-rr-sep" aria-hidden="true"></span>

    <LowFreqToolsMenu placement="rail" />
  </div>
</aside>

<style>
  .wb-right-rail {
    width: 48px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    padding: var(--wb-space-xs) 6px;
    background: var(--wb-surface-dim);
    border-left: 1px solid var(--wb-outline-variant);
  }

  .wb-rr-section {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    width: 100%;
  }

  .wb-rr-sep {
    width: 24px;
    height: 1px;
    background: var(--wb-outline-variant);
    margin: 2px 0;
  }

  .wb-rr-btn {
    position: relative;
    width: 34px;
    height: 34px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--wb-r-sm);
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
    outline: none;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      box-shadow var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-rr-btn :global(svg) {
    width: 18px;
    height: 18px;
  }

  .wb-rr-btn:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-rr-btn:focus-visible {
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-rr-btn-drawer,
  .wb-rr-btn-drawer:hover {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .wb-rr-btn-drawer::after {
    content: '';
    position: absolute;
    right: -6px;
    top: 7px;
    bottom: 7px;
    width: 2px;
    border-radius: var(--wb-r-full);
    background: var(--wb-rail-indicator);
  }

  .wb-rr-dot {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 6px;
    height: 6px;
    border-radius: var(--wb-r-full);
    background: var(--wb-success);
    box-shadow: 0 0 0 1px var(--wb-surface-dim);
  }

  .wb-rr-dot-warn {
    background: var(--wb-warning);
  }

  .wb-rr-dot-primary {
    background: var(--wb-primary);
  }
</style>
