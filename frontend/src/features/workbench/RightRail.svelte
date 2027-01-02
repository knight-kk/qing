<script lang="ts">
  // 48px vertical right icon rail rendered when tool layout mode is "rail"
  // (default Precision Workbench layout, Spec #1 / Ticket #3).
  // Mirrors Stitch RightRailCollapsed.html & RightRailSysproxyDrawer.html.
  import { t } from '../../lib/i18n.svelte';
  import {
    TOOL_GROUPS,
    applyQuickBarToTools,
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
    /** Optional QuickBar order & hidden set (M1-Parity #19) */
    order?: readonly ToolId[];
    hiddenIds?: ReadonlySet<ToolId>;
    /** Optional live rich badge metadata for the 6 real-time indicators */
    badgeMeta?: Partial<Record<ToolId, ToolRichBadgeMeta>>;
    /** Optional cascading context menu handler; defaults to onToolToggle for backward compat */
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
    badgeMeta,
    onToolContextMenu,
    onCustomize,
    onOpenToolPage,
    onOpenScriptEnv,
    onOpenAccessTokens,
    onBpPauseClick,
  }: Props = $props();

  const assistantGroup = $derived(applyQuickBarToTools(TOOL_GROUPS[0].items, order, hiddenIds));
  const interceptGroup = $derived(applyQuickBarToTools(TOOL_GROUPS[1].items, order, hiddenIds));
  const proxyGroup = $derived(applyQuickBarToTools(TOOL_GROUPS[2].items, order, hiddenIds));

  type RailTone = 'success' | 'warning' | 'error' | 'primary';

  function resolveTone(tool: ToolEntry, badge?: ToolBadgeState, meta?: ToolRichBadgeMeta): RailTone {
    if (meta?.alert === 'error' || meta?.upstreamState === 'failed') return 'error';
    if (meta?.alert === 'warning' || meta?.upstreamState === 'degraded') return 'warning';
    const rawTone: string | undefined = badge?.tone;
    if (tool.id === 'breakpoint' || rawTone === 'error') return 'error';
    if (tool.id === 'throttle' || rawTone === 'warning') return 'warning';
    if (tool.id === 'sysproxy' || tool.id === 'ssl' || tool.id === 'upstream') return 'success';
    return 'primary';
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

<aside class="wb-right-rail" data-testid="wb-right-rail" aria-label={t('menu.tools')}>
  <div class="wb-rr-section">
    {#each assistantGroup as tool (tool.id)}
      {@const badge = badges[tool.id]}
      {@const meta = badgeMeta?.[tool.id]}
      {@const active = badge?.active ?? false}
      {@const tone = resolveTone(tool, badge, meta)}
      {@const drawerOpen = tool.drawerId !== undefined && openDrawer === tool.drawerId}
      {@const iconName = !active && tool.inactiveIcon ? tool.inactiveIcon : tool.icon}
      <button
        type="button"
        class="wb-rr-btn"
        class:wb-rr-btn-drawer={drawerOpen}
        class:wb-rr-btn-on-success={active && tone === 'success'}
        class:wb-rr-btn-on-warn={(active && tone === 'warning') || meta?.alert === 'warning'}
        class:wb-rr-btn-on-err={(active && tone === 'error') || meta?.alert === 'error'}
        class:wb-rr-btn-on-primary={active && tone === 'primary'}
        data-testid="wb-tool-{tool.id}"
        data-tool-id={tool.id}
        data-tool-layout="rail"
        data-active={active ? '1' : '0'}
        data-alert={meta?.alert ?? ''}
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
        <Icon name={iconName} />
        {#if tool.id === 'ssl' && meta?.count && meta.count > 0}
          <span
            id="sslMainAbWatch"
            class="wb-rr-count"
            class:wb-rr-count-warn={tone === 'warning'}
            class:wb-rr-count-err={tone === 'error'}
            data-testid="wb-ssl-ab-watch"
          >
            {meta.count > 99 ? '99+' : meta.count}
          </span>
        {:else if meta?.count && meta.count > 0}
          <span class="wb-rr-count" data-testid="wb-badge-count-{tool.id}">
            {meta.count > 99 ? '99+' : meta.count}
          </span>
        {:else if active || meta?.alert}
          <span
            class="wb-rr-dot"
            class:wb-rr-dot-success={tone === 'success'}
            class:wb-rr-dot-warn={tone === 'warning'}
            class:wb-rr-dot-err={tone === 'error'}
            class:wb-rr-dot-primary={tone === 'primary'}
            aria-hidden="true"
          ></span>
        {/if}
      </button>
    {/each}

    <span class="wb-rr-sep" aria-hidden="true"></span>

    {#each interceptGroup as tool (tool.id)}
      {@const badge = badges[tool.id]}
      {@const meta = badgeMeta?.[tool.id]}
      {@const active = badge?.active ?? false}
      {@const tone = resolveTone(tool, badge, meta)}
      {@const iconName = !active && tool.inactiveIcon ? tool.inactiveIcon : tool.icon}
      <button
        type="button"
        class="wb-rr-btn"
        class:wb-rr-btn-on-success={active && tone === 'success'}
        class:wb-rr-btn-on-warn={(active && tone === 'warning') || meta?.alert === 'warning'}
        class:wb-rr-btn-on-err={(active && tone === 'error') || meta?.alert === 'error'}
        class:wb-rr-btn-on-primary={active && tone === 'primary'}
        data-testid="wb-tool-{tool.id}"
        data-tool-id={tool.id}
        data-tool-layout="rail"
        data-active={active ? '1' : '0'}
        data-alert={meta?.alert ?? ''}
        data-tip={toolTip(tool, active, meta)}
        aria-label={t(tool.labelKey)}
        aria-pressed={active}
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
        <Icon name={iconName} />
        {#if tool.id === 'breakpoint' && meta?.count && meta.count > 0}
          <span id="bpPause" class="wb-rr-count wb-rr-count-err show" data-testid="wb-bp-pause">
            <span class="n">{meta.count > 99 ? '99+' : meta.count}</span>
          </span>
        {:else if meta?.count && meta.count > 0}
          <span class="wb-rr-count" data-testid="wb-badge-count-{tool.id}">
            {meta.count > 99 ? '99+' : meta.count}
          </span>
        {:else if active || meta?.alert}
          <span
            class="wb-rr-dot"
            class:wb-rr-dot-success={tone === 'success'}
            class:wb-rr-dot-warn={tone === 'warning'}
            class:wb-rr-dot-err={tone === 'error'}
            class:wb-rr-dot-primary={tone === 'primary'}
            aria-hidden="true"
          ></span>
        {/if}
      </button>
    {/each}
  </div>

  <div class="wb-rr-section">
    {#each proxyGroup as tool (tool.id)}
      {@const badge = badges[tool.id]}
      {@const meta = badgeMeta?.[tool.id]}
      {@const active = badge?.active ?? false}
      {@const tone = resolveTone(tool, badge, meta)}
      {@const drawerOpen = tool.drawerId !== undefined && openDrawer === tool.drawerId}
      {@const iconName = !active && tool.inactiveIcon ? tool.inactiveIcon : tool.icon}
      <button
        type="button"
        class="wb-rr-btn"
        class:wb-rr-btn-drawer={drawerOpen}
        class:wb-rr-btn-on-success={active && tone === 'success'}
        class:wb-rr-btn-on-warn={(active && tone === 'warning') || meta?.alert === 'warning'}
        class:wb-rr-btn-on-err={(active && tone === 'error') || meta?.alert === 'error'}
        class:wb-rr-btn-on-primary={active && tone === 'primary'}
        data-testid="wb-tool-{tool.id}"
        data-tool-id={tool.id}
        data-tool-layout="rail"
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
        <Icon name={iconName} />
        {#if tool.id === 'ssl' && meta?.count && meta.count > 0}
          <span
            id="sslMainAbWatch"
            class="wb-rr-count"
            class:wb-rr-count-warn={tone === 'warning'}
            class:wb-rr-count-err={tone === 'error'}
            data-testid="wb-ssl-ab-watch"
          >
            {meta.count > 99 ? '99+' : meta.count}
          </span>
        {:else if meta?.count && meta.count > 0}
          <span
            class="wb-rr-count"
            class:wb-rr-count-warn={tone === 'warning'}
            class:wb-rr-count-err={tone === 'error'}
            data-testid="wb-badge-count-{tool.id}"
          >
            {meta.count > 99 ? '99+' : meta.count}
          </span>
        {:else if active || meta?.alert}
          <span
            class="wb-rr-dot"
            class:wb-rr-dot-success={tone === 'success'}
            class:wb-rr-dot-warn={tone === 'warning'}
            class:wb-rr-dot-err={tone === 'error'}
            class:wb-rr-dot-primary={tone === 'primary'}
            aria-hidden="true"
          ></span>
        {/if}
      </button>
    {/each}

    <span class="wb-rr-sep" aria-hidden="true"></span>

    <LowFreqToolsMenu
      placement="rail"
      {onOpenToolPage}
      {onOpenScriptEnv}
      {onOpenAccessTokens}
    />
    {#if onCustomize}
      <button
        type="button"
        class="wb-rr-btn"
        data-testid="wb-rail-customize"
        data-tip={t('qb.title')}
        aria-label={t('qb.title')}
        onclick={onCustomize}
      >
        <Icon name="ic_action_tune" />
      </button>
    {/if}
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
    padding: 10px 6px;
    border-radius: var(--wb-r-lg);
    background: var(--wb-rail-bg, var(--wb-surface-container-low));
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-card, 0 1px 2px rgba(0, 0, 0, 0.18));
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
    background: var(--wb-divider-subtle, var(--wb-outline-variant));
    margin: 2px 0;
  }

  .wb-rr-btn {
    position: relative;
    width: 34px;
    height: 34px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid transparent;
    border-radius: var(--wb-r-sm);
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
    outline: none;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      border-color var(--wb-dur-state) var(--wb-ease-state),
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
    border-color: color-mix(in srgb, var(--wb-primary) 24%, transparent);
  }

  .wb-rr-btn-on-success,
  .wb-rr-btn-on-success:hover {
    background: color-mix(in srgb, var(--wb-success-container) 82%, transparent);
    color: var(--wb-on-success-container);
    border-color: color-mix(in srgb, var(--wb-success) 24%, transparent);
  }

  .wb-rr-btn-on-warn,
  .wb-rr-btn-on-warn:hover {
    background: color-mix(in srgb, var(--wb-warning-container) 82%, transparent);
    color: var(--wb-on-warning-container);
    border-color: color-mix(in srgb, var(--wb-warning) 24%, transparent);
  }

  .wb-rr-btn-on-err,
  .wb-rr-btn-on-err:hover {
    background: color-mix(in srgb, var(--wb-error-container) 82%, transparent);
    color: var(--wb-on-error-container);
    border-color: color-mix(in srgb, var(--wb-error) 24%, transparent);
  }

  .wb-rr-btn-on-primary,
  .wb-rr-btn-on-primary:hover {
    background: color-mix(in srgb, var(--wb-primary-container) 82%, transparent);
    color: var(--wb-on-primary-container);
    border-color: color-mix(in srgb, var(--wb-primary) 24%, transparent);
  }

  .wb-rr-btn-drawer::after {
    content: '';
    position: absolute;
    right: -7px;
    top: 7px;
    bottom: 7px;
    width: 2px;
    border-radius: var(--wb-r-full);
    background: var(--wb-rail-indicator);
  }

  .wb-rr-dot {
    position: absolute;
    top: 3px;
    right: 3px;
    width: 6px;
    height: 6px;
    border-radius: var(--wb-r-full);
    background: var(--wb-primary);
    box-shadow: 0 0 0 1.5px var(--wb-rail-bg, var(--wb-surface-container-low));
    pointer-events: none;
  }

  .wb-rr-dot-success {
    background: var(--wb-success);
  }

  .wb-rr-dot-warn {
    background: var(--wb-warning);
  }

  .wb-rr-dot-err {
    background: var(--wb-error);
  }

  .wb-rr-dot-primary {
    background: var(--wb-primary);
  }

  .wb-rr-count {
    position: absolute;
    top: -2px;
    right: -2px;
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
    box-shadow: 0 0 0 1.5px var(--wb-rail-bg, var(--wb-surface-container-low));
    pointer-events: none;
  }

  .wb-rr-count-warn {
    background: var(--wb-warning);
    color: var(--wb-on-warning);
  }

  .wb-rr-count-err {
    background: var(--wb-error);
    color: var(--wb-on-error);
  }
</style>
