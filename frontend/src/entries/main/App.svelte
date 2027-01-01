<script lang="ts">
  // Precision Workbench Shell Skeleton (Spec #1 / Ticket #2).
  // Provides the 5-view left icon rail (+ bottom settings), compact top bar
  // with live proxy listening status pill, central workspace container, and
  // compact bottom status bar. Exposes clean Snippet extension slots for
  // Ticket #3 (12-tool registry / right rail / sysproxy drawer), Ticket #4
  // (7-group sidebar / SSE virtual list), and Ticket #5 (detail viewer).
  import type { Snippet } from 'svelte';
  import { getJSON } from '../../lib/api/http';
  import { t } from '../../lib/i18n.svelte';
  import { openNativeWindow } from '../../lib/shell';
  import {
    DRAWER_DEFAULT_WIDTH,
    bindToolLayoutSync,
    clampDrawerWidth,
    createDefaultToolStates,
    dispatchToolShortcut,
    getToolById,
    readDrawerWidth,
    readToolLayout,
    resolveToolBadges,
    writeDrawerWidth,
    writeToolLayout,
    type ToolDrawerId,
    type ToolEntry,
    type ToolLayoutMode,
    type ToolStates,
  } from '../../lib/tool-registry';
  import Icon from '../../lib/ui/Icon.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import {
    WORKBENCH_PRIMARY_VIEWS,
    WORKBENCH_SETTINGS_ITEM,
    type WorkbenchNavItem,
    type WorkbenchStatus,
    type WorkbenchView,
  } from '../../lib/workbench-types';
  import RightRail from '../../features/workbench/RightRail.svelte';
  import SysproxyDrawer from '../../features/workbench/SysproxyDrawer.svelte';
  import ToolLayoutSwitch from '../../features/workbench/ToolLayoutSwitch.svelte';
  import TopToolbarGrouped from '../../features/workbench/TopToolbarGrouped.svelte';
  import {
    fetchAllToolStates,
    toggleToolMaster,
    type SysproxyConfig,
  } from '../../features/workbench/tools-api';

  interface HealthPayload {
    capturing?: boolean;
    listenAddr?: string;
    version?: string;
  }

  interface ProxyConfigPayload {
    liveRunning?: boolean;
    capturing?: boolean;
    autoDecrypt?: boolean;
    listenIP?: string;
    port?: number;
  }

  interface Props {
    activeView?: WorkbenchView;
    onViewChange?: (view: WorkbenchView) => void;
    topbarSlot?: Snippet;
    workspaceSlot?: Snippet<[WorkbenchView]>;
    rightRailSlot?: Snippet;
    statusSlot?: Snippet<[WorkbenchStatus]>;
  }

  let {
    activeView = $bindable<WorkbenchView>('workbench'),
    onViewChange,
    topbarSlot,
    workspaceSlot,
    rightRailSlot,
    statusSlot,
  }: Props = $props();

  let status = $state<WorkbenchStatus>({
    listening: false,
    capturing: false,
    listenAddr: '',
    sslEnabled: false,
    totalCount: 0,
    visibleCount: 0,
    selectedCount: 0,
    version: '',
  });

  // Ticket #3: single data-driven 12-tool state & dual layout
  let toolLayout = $state<ToolLayoutMode>(readToolLayout());
  let drawerWidth = $state<number>(readDrawerWidth() || DRAWER_DEFAULT_WIDTH);
  let openDrawer = $state<ToolDrawerId | null>(null);
  let toolStates = $state<ToolStates>(createDefaultToolStates());
  let sysproxyConfig = $state<SysproxyConfig | null>(null);

  let toolBadges = $derived(resolveToolBadges(toolStates));

  function handleLayoutChange(next: ToolLayoutMode): void {
    toolLayout = writeToolLayout(next);
  }

  function handleDrawerResize(next: number): void {
    drawerWidth = writeDrawerWidth(clampDrawerWidth(next));
  }

  async function handleToolClick(tool: ToolEntry): Promise<void> {
    if (tool.drawerId) {
      openDrawer = openDrawer === tool.drawerId ? null : tool.drawerId;
      return;
    }
    if (!tool.windowFn) return;
    const label = t(tool.labelKey);
    await openNativeWindow(tool.windowFn, undefined, {
      onUnavailable: () => {
        toast(t('qsc.no_standalone_win', { kind: label }));
      },
    });
  }

  async function handleToolToggle(tool: ToolEntry): Promise<void> {
    if (!tool.toggleable) return;
    const label = t(tool.labelKey);
    try {
      const res = await toggleToolMaster(tool.id, toolStates);
      if (!res.ok) {
        if (res.needWindow && tool.windowFn) {
          await openNativeWindow(tool.windowFn, undefined, {
            onUnavailable: () => toast(t('qsc.no_standalone_win', { kind: label })),
          });
          return;
        }
        toast(res.error || t('cap.op_failed'));
        return;
      }
      toolStates = { ...toolStates, [tool.id]: res.active };
      if (tool.id === 'sysproxy') {
        if (sysproxyConfig) {
          sysproxyConfig = {
            ...sysproxyConfig,
            systemProxy: res.active,
            systemProxyActual: res.active,
          };
        }
        if (res.active) {
          status = { ...status, listening: true, capturing: true };
        }
        toast(t(res.active ? 'cap.sysproxy_on' : 'cap.sysproxy_off'));
      } else if (tool.id === 'ssl') {
        status = { ...status, sslEnabled: res.active };
        toast(t(res.active ? 'rule.state_enabled' : 'rule.state_disabled', { label }));
      } else {
        toast(t(res.active ? 'rule.state_enabled' : 'rule.state_disabled', { label }));
      }
    } catch (err) {
      toastError(t('cap.op_failed'), err);
    }
  }

  function handleSysproxyConfigChange(next: SysproxyConfig): void {
    sysproxyConfig = next;
    const actual =
      typeof next.systemProxyActual === 'boolean' ? next.systemProxyActual : next.systemProxy;
    toolStates = { ...toolStates, sysproxy: actual };
    if (typeof next.autoDecrypt === 'boolean') {
      toolStates = { ...toolStates, ssl: next.autoDecrypt };
      status = { ...status, sslEnabled: next.autoDecrypt };
    }
  }

  function selectView(view: WorkbenchView): void {
    activeView = view;
    onViewChange?.(view);
  }

  function currentNavItem(): WorkbenchNavItem {
    if (activeView === 'settings') return WORKBENCH_SETTINGS_ITEM;
    return WORKBENCH_PRIMARY_VIEWS.find((v) => v.id === activeView) ?? WORKBENCH_PRIMARY_VIEWS[0];
  }

  async function loadInitialStatus(): Promise<void> {
    const [healthRes, proxyRes] = await Promise.allSettled([
      getJSON<HealthPayload>('/api/health', { cache: 'no-store' }),
      getJSON<ProxyConfigPayload>('/api/proxy/config', { cache: 'no-store' }),
    ]);

    let listenAddr = status.listenAddr;
    let capturing = status.capturing;
    let listening = status.listening;
    let sslEnabled = status.sslEnabled;
    let version = status.version;

    if (healthRes.status === 'fulfilled' && healthRes.value) {
      const h = healthRes.value;
      if (typeof h.capturing === 'boolean') capturing = h.capturing;
      if (typeof h.listenAddr === 'string') listenAddr = h.listenAddr;
      if (typeof h.version === 'string') version = h.version;
      listening = Boolean(capturing && listenAddr);
    }

    if (proxyRes.status === 'fulfilled' && proxyRes.value) {
      const p = proxyRes.value;
      if (typeof p.liveRunning === 'boolean') listening = p.liveRunning;
      if (typeof p.capturing === 'boolean') capturing = p.capturing;
      if (typeof p.autoDecrypt === 'boolean') sslEnabled = p.autoDecrypt;
      if (!listenAddr && p.listenIP && p.port) {
        listenAddr = `${p.listenIP}:${p.port}`;
      }
    }

    status = {
      ...status,
      listening,
      capturing,
      listenAddr,
      sslEnabled,
      version,
    };
  }

  async function loadInitialTools(): Promise<void> {
    const sync = await fetchAllToolStates();
    toolStates = { ...toolStates, ...sync.states };
    if (sync.sysproxyConfig) {
      sysproxyConfig = sync.sysproxyConfig;
    }
    if (typeof sync.sslEnabled === 'boolean') {
      status = { ...status, sslEnabled: sync.sslEnabled };
    }
  }

  $effect(() => {
    document.title = 'qing';
  });

  $effect(() => {
    void loadInitialStatus();
    void loadInitialTools();
  });

  $effect(() => {
    const offSync = bindToolLayoutSync({
      onLayout: (mode) => {
        toolLayout = mode;
      },
      onDrawerWidth: (w) => {
        drawerWidth = w;
      },
    });
    const onKeydown = (e: KeyboardEvent) => {
      dispatchToolShortcut(
        {
          key: e.key,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          target: e.target as { tagName?: string; isContentEditable?: boolean } | null,
        },
        {
          onToggle: (tool) => {
            e.preventDefault();
            void handleToolToggle(tool);
          },
          onPrimary: (tool) => {
            e.preventDefault();
            void handleToolClick(tool);
          },
        },
      );
    };
    window.addEventListener('keydown', onKeydown);
    return () => {
      offSync();
      window.removeEventListener('keydown', onKeydown);
    };
  });

  let listenStateText = $derived(
    status.listening
      ? t('cap.listening')
      : status.capturing
        ? t('cap.paused')
        : t('tm.not_listening'),
  );

  let sslStateText = $derived(
    `${t('fx.ssl_proxy')} · ${status.sslEnabled ? t('aic.on') : t('di.tcp_closed')}`,
  );

  let selectionText = $derived(
    status.selectedCount > 0
      ? t('aic.selected_n_flows', { n: status.selectedCount })
      : t('fa.no_flow_selected'),
  );
</script>

<div class="wb-shell" data-testid="wb-root" data-active-view={activeView}>
  <!-- Compact Top Bar -->
  <header class="wb-topbar" data-testid="wb-topbar">
    <div class="wb-topbar-left">
      <div class="wb-brand">
        <span class="wb-brand-mark" aria-hidden="true"></span>
        <span class="wb-brand-name">qing</span>
        {#if status.version}
          <span class="wb-version wb-mono">{status.version}</span>
        {/if}
      </div>

      <div
        class="wb-listen-pill"
        data-testid="wb-listen-pill"
        data-listening={status.listening ? '1' : '0'}
        role="status"
      >
        <span
          class="wb-dot"
          class:wb-dot-live={status.listening}
          class:wb-dot-paused={!status.listening && status.capturing}
          aria-hidden="true"
        ></span>
        <span class="wb-listen-label">{listenStateText}</span>
        {#if status.listenAddr}
          <span class="wb-listen-addr wb-mono">{status.listenAddr}</span>
        {/if}
      </div>
    </div>

    <div class="wb-topbar-slot" data-testid="wb-topbar-slot">
      {#if topbarSlot}
        {@render topbarSlot()}
      {:else}
        {#if toolLayout === 'topbar'}
          <TopToolbarGrouped
            badges={toolBadges}
            {openDrawer}
            onToolClick={(tool) => void handleToolClick(tool)}
            onToolToggle={(tool) => void handleToolToggle(tool)}
          />
        {/if}
        <ToolLayoutSwitch layout={toolLayout} onChange={handleLayoutChange} />
      {/if}
    </div>
  </header>

  <!-- Main Spatial Body -->
  <div class="wb-body">
    <!-- Left 5-View Compact Icon Rail (+ bottom settings) -->
    <aside class="wb-rail" data-testid="wb-nav-rail">
      <nav class="wb-rail-nav" aria-label={t('tool.workbench')}>
        {#each WORKBENCH_PRIMARY_VIEWS as item (item.id)}
          {@const active = activeView === item.id}
          <button
            type="button"
            class="wb-rail-btn"
            class:wb-rail-btn-active={active}
            data-testid={item.testId}
            data-tip={t(item.labelKey)}
            aria-label={t(item.labelKey)}
            aria-current={active ? 'page' : undefined}
            onclick={() => selectView(item.id)}
          >
            <Icon name={item.icon} />
          </button>
        {/each}
      </nav>

      <div class="wb-rail-bottom">
        <button
          type="button"
          class="wb-rail-btn"
          class:wb-rail-btn-active={activeView === 'settings'}
          data-testid={WORKBENCH_SETTINGS_ITEM.testId}
          data-tip={t(WORKBENCH_SETTINGS_ITEM.labelKey)}
          aria-label={t(WORKBENCH_SETTINGS_ITEM.labelKey)}
          aria-current={activeView === 'settings' ? 'page' : undefined}
          onclick={() => selectView('settings')}
        >
          <Icon name={WORKBENCH_SETTINGS_ITEM.icon} />
        </button>
      </div>
    </aside>

    <!-- Central Workspace Container (extension slot for #4 / #5) -->
    <main class="wb-workspace" data-testid="wb-workspace">
      {#if workspaceSlot}
        {@render workspaceSlot(activeView)}
      {:else}
        {@const viewMeta = currentNavItem()}
        <section class="wb-stage" data-testid="wb-stage-placeholder">
          <div class="wb-stage-card">
            <div class="wb-stage-icon" aria-hidden="true">
              <Icon name={viewMeta.icon} />
            </div>
            <h1 class="wb-stage-title">{t(viewMeta.labelKey)}</h1>
            <div class="wb-stage-meta wb-mono">
              <span>{listenStateText}</span>
              {#if status.listenAddr}
                <span class="wb-sep" aria-hidden="true">/</span>
                <span>{status.listenAddr}</span>
              {/if}
            </div>
          </div>
        </section>
      {/if}
    </main>

    <!-- Optional Right Rail / Docked Drawer Slot (Ticket #3) -->
    {#if rightRailSlot}
      <div class="wb-right-slot" data-testid="wb-right-rail-slot">
        {@render rightRailSlot()}
      </div>
    {:else}
      <div class="wb-right-slot" data-testid="wb-right-rail-slot">
        {#if openDrawer === 'sysproxy'}
          <SysproxyDrawer
            width={drawerWidth}
            config={sysproxyConfig}
            sysproxyActive={toolStates.sysproxy}
            sslEnabled={status.sslEnabled}
            listenAddr={status.listenAddr}
            onResize={handleDrawerResize}
            onClose={() => (openDrawer = null)}
            onToggleSysproxy={() => handleToolToggle(getToolById('sysproxy'))}
            onConfigChange={handleSysproxyConfigChange}
          />
        {/if}
        {#if toolLayout === 'rail'}
          <RightRail
            badges={toolBadges}
            {openDrawer}
            onToolClick={(tool) => void handleToolClick(tool)}
            onToolToggle={(tool) => void handleToolToggle(tool)}
          />
        {/if}
      </div>
    {/if}
  </div>

  <!-- Compact Bottom Status Bar -->
  <footer class="wb-statusbar" data-testid="wb-statusbar">
    <div class="wb-status-group">
      <span class="wb-status-item" data-testid="wb-status-listen">
        <span
          class="wb-dot wb-dot-sm"
          class:wb-dot-live={status.listening}
          aria-hidden="true"
        ></span>
        <span>{listenStateText}</span>
        {#if status.listenAddr}
          <span class="wb-mono wb-muted">{status.listenAddr}</span>
        {/if}
      </span>
      <span class="wb-divider" aria-hidden="true"></span>
      <span
        class="wb-status-item wb-status-ssl"
        data-testid="wb-status-ssl"
        data-ssl={status.sslEnabled ? '1' : '0'}
      >
        <Icon name="ic_indicator_security" />
        <span>{sslStateText}</span>
      </span>
    </div>

    <div class="wb-status-group">
      {#if statusSlot}
        {@render statusSlot(status)}
      {/if}
      <span class="wb-status-item wb-tabular" data-testid="wb-status-total">
        {t('al.head_total', { n: status.totalCount })}
      </span>
      <span class="wb-divider" aria-hidden="true"></span>
      <span class="wb-status-item wb-tabular" data-testid="wb-status-visible">
        {t('fv.shown', { n: status.visibleCount })}
      </span>
      <span class="wb-divider" aria-hidden="true"></span>
      <span class="wb-status-item wb-tabular" data-testid="wb-status-selected">
        {selectionText}
      </span>
    </div>
  </footer>
</div>

<style>
  .wb-shell {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100vh;
    min-height: 0;
    background: var(--wb-background);
    color: var(--wb-on-background);
    font-family: var(--wb-font-ui-effective, var(--wb-font-ui));
    font-size: var(--wb-fs-md);
    line-height: var(--wb-lh-md);
    overflow: hidden;
  }

  /* ---- Top Bar ---- */
  .wb-topbar {
    height: var(--wb-toolbar-height);
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--wb-space-sm);
    padding: 0 var(--wb-space-sm);
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .wb-topbar-left {
    display: flex;
    align-items: center;
    gap: var(--wb-space-sm);
    min-width: 0;
  }

  .wb-brand {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .wb-brand-mark {
    width: 10px;
    height: 10px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-primary);
  }

  .wb-brand-name {
    font-size: var(--wb-fs-title);
    font-weight: 600;
    line-height: var(--wb-lh-title);
    color: var(--wb-on-surface);
    letter-spacing: -0.01em;
  }

  .wb-version {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
  }

  .wb-listen-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 var(--wb-space-xs);
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-pill);
    white-space: nowrap;
  }

  .wb-listen-label {
    font-size: var(--wb-fs-sm);
    font-weight: 500;
    color: var(--wb-on-surface);
  }

  .wb-listen-addr {
    font-size: var(--wb-fs-sm);
    color: var(--wb-success);
  }

  .wb-listen-pill[data-listening='0'] .wb-listen-addr {
    color: var(--wb-on-surface-variant);
  }

  .wb-topbar-slot {
    display: flex;
    align-items: center;
    gap: var(--wb-space-xs);
    min-width: 0;
  }

  .wb-dot {
    width: 7px;
    height: 7px;
    border-radius: var(--wb-r-full);
    background: var(--wb-outline);
    flex-shrink: 0;
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-dot-sm {
    width: 6px;
    height: 6px;
  }

  .wb-dot-live {
    background: var(--wb-success);
  }

  .wb-dot-paused {
    background: var(--wb-warning);
  }

  /* ---- Body / Rail / Workspace ---- */
  .wb-body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }

  .wb-rail {
    width: var(--wb-rail-width);
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    padding: var(--wb-space-xs) 6px;
    background: var(--wb-surface-dim);
    border-right: 1px solid var(--wb-outline-variant);
  }

  .wb-rail-nav,
  .wb-rail-bottom {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    width: 100%;
  }

  .wb-rail-btn {
    position: relative;
    width: 36px;
    height: 36px;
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

  .wb-rail-btn :global(svg) {
    width: 18px;
    height: 18px;
  }

  .wb-rail-btn:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-rail-btn:focus-visible {
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-rail-btn-active,
  .wb-rail-btn-active:hover {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .wb-rail-btn-active::before {
    content: '';
    position: absolute;
    left: -6px;
    top: 7px;
    bottom: 7px;
    width: 2px;
    border-radius: var(--wb-r-full);
    background: var(--wb-rail-indicator);
  }

  .wb-workspace {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--wb-background);
    padding: var(--wb-space-xs);
    overflow: hidden;
  }

  .wb-stage {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--wb-r-md);
    background: var(--wb-surface-container-lowest);
    border: 1px solid var(--wb-outline-variant);
  }

  .wb-stage-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--wb-space-xs);
    padding: var(--wb-space-lg);
    text-align: center;
  }

  .wb-stage-icon {
    width: 40px;
    height: 40px;
    border-radius: var(--wb-r-md);
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .wb-stage-icon :global(svg) {
    width: 20px;
    height: 20px;
  }

  .wb-stage-title {
    font-size: var(--wb-fs-headline);
    font-weight: 600;
    line-height: var(--wb-lh-headline);
    color: var(--wb-on-surface);
  }

  .wb-stage-meta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px var(--wb-space-xs);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container);
    border: 1px solid var(--wb-outline-variant);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-sm);
  }

  .wb-sep {
    opacity: 0.45;
  }

  .wb-right-slot {
    flex-shrink: 0;
    display: flex;
    min-height: 0;
  }

  /* ---- Bottom Status Bar ---- */
  .wb-statusbar {
    height: var(--wb-statusbar-height);
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--wb-space-sm);
    padding: 0 var(--wb-space-sm);
    background: var(--wb-surface-dim);
    border-top: 1px solid var(--wb-outline-variant);
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    white-space: nowrap;
  }

  .wb-status-group {
    display: flex;
    align-items: center;
    gap: var(--wb-space-xs);
    min-width: 0;
  }

  .wb-status-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  .wb-status-ssl :global(svg) {
    width: 12px;
    height: 12px;
  }

  .wb-status-ssl[data-ssl='1'] {
    color: var(--wb-success);
  }

  .wb-muted {
    color: var(--wb-on-surface-variant);
    opacity: 0.85;
  }

  .wb-divider {
    width: 1px;
    height: 12px;
    background: var(--wb-outline-variant);
  }
</style>
