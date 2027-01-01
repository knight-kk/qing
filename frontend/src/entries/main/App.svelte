<script lang="ts">
  // Precision Workbench Shell Skeleton (Spec #1 / Ticket #2).
  // Provides the 5-view left icon rail (+ bottom settings), compact top bar
  // with live proxy listening status pill, central workspace container, and
  // compact bottom status bar. Exposes clean Snippet extension slots for
  // Ticket #3 (12-tool registry / right rail / sysproxy drawer), Ticket #4
  // (7-group sidebar / SSE virtual list), and Ticket #5 (detail viewer).
  import { untrack, type Snippet } from 'svelte';
  import CaptureControls from '../../features/workbench/CaptureControls.svelte';
  import CaptureWorkspace, {
    type CaptureCounts,
  } from '../../features/workbench/CaptureWorkspace.svelte';
  import MainTitleBar from '../../features/workbench/MainTitleBar.svelte';
  import { getJSON } from '../../lib/api/http';
  import { createFlowCaptureController } from '../../lib/flow-capture';
  import type { FlowSummary } from '../../lib/flow-filter';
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
  import FlowDetailInspector from '../../features/workbench/FlowDetailInspector.svelte';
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
    systemProxy?: boolean;
    systemProxyActual?: boolean;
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
    /** Extension point for Ticket #5 split Request/Response detail inspector. */
    detailSlot?: Snippet<[FlowSummary]>;
  }

  let {
    activeView = $bindable<WorkbenchView>('workbench'),
    onViewChange,
    topbarSlot,
    workspaceSlot,
    rightRailSlot,
    statusSlot,
    detailSlot,
  }: Props = $props();

  let captureFlows = $state<FlowSummary[]>([]);
  let captureBusy = $state(false);
  let selectedFlow = $state<FlowSummary | null>(null);
  const captureCtrl = createFlowCaptureController();

  let status = $state<WorkbenchStatus>({
    listening: false,
    capturing: false,
    listenAddr: '',
    systemProxy: false,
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
        status = {
          ...status,
          systemProxy: res.active,
        };
        if (res.active) {
          void loadInitialStatus();
          void captureCtrl.reload();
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
    const statusPatch: Partial<WorkbenchStatus> = { systemProxy: actual };
    if (typeof next.autoDecrypt === 'boolean') {
      toolStates = { ...toolStates, ssl: next.autoDecrypt };
      statusPatch.sslEnabled = next.autoDecrypt;
    }
    if (typeof next.liveRunning === 'boolean') {
      statusPatch.listening = next.liveRunning;
    }
    if (typeof next.capturing === 'boolean') {
      statusPatch.capturing = next.capturing;
    }
    if (next.listenIP && next.port) {
      statusPatch.listenAddr = `${next.listenIP}:${next.port}`;
    }
    status = { ...status, ...statusPatch };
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
    let systemProxy = status.systemProxy;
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
      if (typeof p.systemProxyActual === 'boolean') systemProxy = p.systemProxyActual;
      else if (typeof p.systemProxy === 'boolean') systemProxy = p.systemProxy;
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
      systemProxy,
      sslEnabled,
      version,
    };
  }

  async function loadInitialTools(): Promise<void> {
    const sync = await fetchAllToolStates();
    toolStates = { ...toolStates, ...sync.states };
    const statusPatch: Partial<WorkbenchStatus> = {};
    if (sync.sysproxyConfig) {
      sysproxyConfig = sync.sysproxyConfig;
      statusPatch.systemProxy =
        typeof sync.sysproxyConfig.systemProxyActual === 'boolean'
          ? sync.sysproxyConfig.systemProxyActual
          : sync.sysproxyConfig.systemProxy;
    }
    if (typeof sync.sslEnabled === 'boolean') {
      statusPatch.sslEnabled = sync.sslEnabled;
    }
    if (Object.keys(statusPatch).length > 0) {
      status = { ...status, ...statusPatch };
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

  $effect(() => {
    let lastSnapCapturing: boolean | undefined;
    const unsub = captureCtrl.subscribe((snap) => {
      untrack(() => {
        captureFlows = snap.flows;
        const nextPatch: Partial<WorkbenchStatus> = {
          totalCount: snap.flows.length,
        };
        if (lastSnapCapturing !== snap.capturing) {
          lastSnapCapturing = snap.capturing;
          nextPatch.capturing = snap.capturing;
          if (!snap.capturing) {
            nextPatch.listening = false;
          } else if (status.listenAddr) {
            nextPatch.listening = true;
          } else {
            void loadInitialStatus();
          }
        }
        status = {
          ...status,
          ...nextPatch,
        };
      });
    });
    captureCtrl.start();
    return () => {
      unsub();
      captureCtrl.stop();
    };
  });

  async function handleToggleCapture(): Promise<void> {
    captureBusy = true;
    try {
      await captureCtrl.setCapturing(!status.capturing);
      await loadInitialStatus();
    } finally {
      captureBusy = false;
    }
  }

  async function handleClearFlows(): Promise<void> {
    captureBusy = true;
    try {
      await captureCtrl.clearFlows();
    } finally {
      captureBusy = false;
    }
  }

  function handleCaptureCounts(counts: CaptureCounts): void {
    if (
      status.totalCount === counts.total &&
      status.visibleCount === counts.visible &&
      status.selectedCount === counts.selected
    ) {
      return;
    }
    status = {
      ...status,
      totalCount: counts.total,
      visibleCount: counts.visible,
      selectedCount: counts.selected,
    };
  }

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

  let sysproxyStateText = $derived(
    `${t('menu.proxy.system')} · ${status.systemProxy ? t('aic.on') : t('di.tcp_closed')}`,
  );

  let selectionText = $derived(
    status.selectedCount > 0
      ? t('aic.selected_n_flows', { n: status.selectedCount })
      : t('fa.no_flow_selected'),
  );
</script>

<div class="wb-shell" data-testid="wb-root" data-active-view={activeView}>
  <!-- Dedicated 36px Window Title Bar (matches legacy .menubar) -->
  <MainTitleBar title="qing" />

  <!-- Main Spatial Body: Left Rail + (Toolbar + Content) -->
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

    <!-- Right Main Column: Action Toolbar + Workspace / Right Rail -->
    <div class="wb-main-col">
      <!-- Compact Action Toolbar (sits below titlebar, right of left rail) -->
      <header class="wb-topbar" data-testid="wb-topbar">
        <div class="wb-topbar-left">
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
            <CaptureControls
              capturing={status.capturing}
              busy={captureBusy}
              onToggleCapture={handleToggleCapture}
              onClearFlows={handleClearFlows}
            />
            <span class="wb-divider" aria-hidden="true"></span>
            {#if toolLayout === 'topbar'}
              <TopToolbarGrouped
                badges={toolBadges}
                {openDrawer}
                onToolClick={(tool) => void handleToolClick(tool)}
                onToolToggle={(tool) => void handleToolToggle(tool)}
              />
              <span class="wb-divider" aria-hidden="true"></span>
            {/if}
            <ToolLayoutSwitch layout={toolLayout} onChange={handleLayoutChange} />
          {/if}
        </div>
      </header>

      <div class="wb-content-row">
        <!-- Central Workspace Container (extension slot for #4 / #5) -->
        <main class="wb-workspace" data-testid="wb-workspace">
          {#if workspaceSlot}
            {@render workspaceSlot(activeView)}
          {:else if activeView === 'workbench'}
            {#snippet defaultDetailSlot(flow: FlowSummary)}
              <FlowDetailInspector {flow} onClose={() => (selectedFlow = null)} />
            {/snippet}
            <CaptureWorkspace
              flows={captureFlows}
              capturing={status.capturing}
              bind:selectedFlow
              onCountsChange={handleCaptureCounts}
              detailSlot={detailSlot ?? defaultDetailSlot}
            />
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
    </div>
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
      <span class="wb-divider" aria-hidden="true"></span>
      <span
        class="wb-status-item wb-status-sysproxy"
        data-testid="wb-status-sysproxy"
        data-sysproxy={status.systemProxy ? '1' : '0'}
      >
        <Icon name={status.systemProxy ? 'ic_state_network_on' : 'ic_state_network_off'} />
        <span>{sysproxyStateText}</span>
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

  /* ---- Action Toolbar (inside main column, right of left rail) ---- */
  .wb-topbar {
    height: 42px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--wb-space-sm);
    padding: 0 var(--wb-space-sm);
    border-radius: var(--wb-r-lg);
    background: var(--wb-surface-container-low);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-card);
  }

  .wb-topbar-left {
    display: flex;
    align-items: center;
    gap: var(--wb-space-sm);
    min-width: 0;
  }

  .wb-listen-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 10px;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container-lowest);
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
    font-weight: 500;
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

  @keyframes wb-live-halo {
    0%,
    100% {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--wb-success) 42%, transparent);
    }
    50% {
      box-shadow: 0 0 0 4px color-mix(in srgb, var(--wb-success) 0%, transparent);
    }
  }

  .wb-listen-pill[data-listening='1'] .wb-dot-live {
    animation: wb-live-halo 2.4s ease-in-out infinite;
  }

  :global(body.motion-reduced) .wb-listen-pill[data-listening='1'] .wb-dot-live,
  :global(body.motion-eco) .wb-listen-pill[data-listening='1'] .wb-dot-live {
    animation: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .wb-listen-pill[data-listening='1'] .wb-dot-live {
      animation: none;
    }
  }

  .wb-dot-paused {
    background: var(--wb-warning);
  }

  /* ---- Body / Rail / Main Column / Workspace ---- */
  .wb-body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    background: var(--wb-background);
    padding: var(--wb-space-xs);
    gap: var(--wb-space-xs);
    overflow: hidden;
  }

  .wb-main-col {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: var(--wb-space-xs);
    overflow: hidden;
  }

  .wb-content-row {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    gap: var(--wb-space-xs);
    overflow: hidden;
  }

  .wb-rail {
    width: var(--wb-rail-width);
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    padding: 10px 6px;
    border-radius: var(--wb-r-lg);
    background: var(--wb-rail-bg);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-card);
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
    width: 20px;
    height: 20px;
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
    left: -7px;
    top: 8px;
    bottom: 8px;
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
    background: transparent;
    padding: 0;
    overflow: hidden;
  }

  .wb-stage {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--wb-r-lg);
    background: var(--wb-surface-container-lowest);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-card);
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
    gap: var(--wb-space-xs);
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
    background: var(--wb-rail-bg);
    border-top: 1px solid var(--wb-outline-variant);
    font-size: var(--wb-fs-xs);
    letter-spacing: 0.01em;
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
    line-height: 1;
  }

  .wb-status-ssl :global(svg),
  .wb-status-sysproxy :global(svg) {
    width: 12px;
    height: 12px;
    flex-shrink: 0;
  }

  .wb-status-ssl[data-ssl='0'],
  .wb-status-sysproxy[data-sysproxy='0'] {
    opacity: 0.78;
  }

  .wb-status-ssl[data-ssl='1'],
  .wb-status-sysproxy[data-sysproxy='1'] {
    color: var(--wb-success);
    font-weight: 500;
  }

  .wb-muted {
    color: var(--wb-on-surface-variant);
    opacity: 0.85;
  }

  .wb-divider {
    width: 1px;
    height: 11px;
    background: var(--wb-outline-variant);
  }
</style>
