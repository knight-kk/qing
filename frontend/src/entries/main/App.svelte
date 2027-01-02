<script lang="ts">
  // Precision Workbench Shell Skeleton (Spec #1 / Ticket #2).
  // Provides the 5-view left icon rail (+ bottom settings), compact top bar
  // with live proxy listening status pill, central workspace container, and
  // compact bottom status bar. Exposes clean Snippet extension slots for
  // Ticket #3 (12-tool registry / right rail / sysproxy drawer), Ticket #4
  // (7-group sidebar / SSE virtual list), and Ticket #5 (detail viewer).
  import { untrack, type Component, type Snippet } from 'svelte';
  import { DetailPrefetcher, sharedDetailCache } from '../../features/detail/detail-cache';
  import {
    openAndroidCertModal,
    openCertModal,
    openDataTransferModal,
    openUpdateModal,
    subscribeModalBus,
    triggerStartupUpdateCheck,
    type UpdateBannerState,
  } from '../../features/modals/modal-bus';
  import {
    handleRulePrefill,
    openBreakpointExec,
    openBreakpointList,
    openGatewayList,
    openMirrorList,
    openRewriteEditor,
    openRewriteList,
    openRewritePicker,
    openScriptEditor,
    openScriptEnv,
    openScriptList,
  } from '../../features/rules/rules-modal-bus';
  import RulesModalsHost from '../../features/rules/RulesModalsHost.svelte';
  import SystemModalsHost from '../../features/modals/SystemModalsHost.svelte';
  import DesktopMenuBar from '../../features/shell/DesktopMenuBar.svelte';
  import {
    createConfigStreamHub,
    createHealthMonitor,
    emitCrossWindowSync,
    handleNeedCertGate,
    installContextMenuGuard,
    installExitFlushHook,
    installVisibilityHook,
    promptPortConflictSwitch,
    xwinSignals,
  } from '../../features/shell/desktop-lifecycle';
  import ListenIpPopover from '../../features/shell/ListenIpPopover.svelte';
  import { installMacMenuBridge } from '../../features/shell/mac-menu-bridge';
  import {
    resolveCodecToolPage,
    type DynamicMenuSources,
    type MenuActionDispatcher,
    type MenuRuleKind,
    type MenuStateSnapshot,
    type RecentFileEntry,
  } from '../../features/shell/menu-actions';
  import { getShortcutRegistry } from '../../features/shell/shortcuts';
  import {
    buildToolQuickMenuItems,
    createLiveBadgeController,
  } from '../../features/shell/tool-quick-menu';
  import CaptureControls from '../../features/workbench/CaptureControls.svelte';
  import CaptureWorkspace, {
    type CaptureCounts,
  } from '../../features/workbench/CaptureWorkspace.svelte';
  import { fetchFlowDetail } from '../../features/workbench/detail-api';
  import FlowDetailInspector, {
    type DetailDockMode,
  } from '../../features/workbench/FlowDetailInspector.svelte';
  import MainTitleBar from '../../features/workbench/MainTitleBar.svelte';
  import RightRail from '../../features/workbench/RightRail.svelte';
  import SysproxyDrawer from '../../features/workbench/SysproxyDrawer.svelte';
  import TopToolbarGrouped from '../../features/workbench/TopToolbarGrouped.svelte';
  import {
    clearDnsCache,
    fetchAllToolStates,
    saveSysproxyConfig,
    toggleToolMaster,
    type SysproxyConfig,
  } from '../../features/workbench/tools-api';
  import { getJSON, postJSON } from '../../lib/api/http';
  import { createFlowCaptureController } from '../../lib/flow-capture';
  import type { FlowDetail } from '../../lib/flow-detail';
  import type { FlowSummary } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import { bindGlobalSaveShortcut } from '../../lib/save';
  import { openNativeWindow, shellOpen, shellWindow, type OpenWindowName } from '../../lib/shell';
  import {
    DRAWER_DEFAULT_WIDTH,
    bindToolLayoutSync,
    clampDrawerWidth,
    createDefaultToolStates,
    dispatchToolShortcut,
    getToolById,
    readDrawerWidth,
    readQuickBarConfig,
    readToolLayout,
    resolveToolBadges,
    writeDrawerWidth,
    writeToolLayout,
    type QuickBarConfig,
    type ToolDrawerId,
    type ToolEntry,
    type ToolId,
    type ToolLayoutMode,
    type ToolRichBadgeMeta,
    type ToolStates,
  } from '../../lib/tool-registry';
  import { showContextMenu } from '../../lib/ui/context-menu-types';
  import DialogHost from '../../lib/ui/DialogHost.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import {
    WORKBENCH_PRIMARY_VIEWS,
    WORKBENCH_SETTINGS_ITEM,
    type WorkbenchNavItem,
    type WorkbenchStatus,
    type WorkbenchView,
  } from '../../lib/workbench-types';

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
    newUiBeta?: boolean;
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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type AnyModalComp = Component<any>;

  let CommandPaletteComp = $state<AnyModalComp | null>(null);
  let PortModalComp = $state<AnyModalComp | null>(null);
  let QuickBarModalComp = $state<AnyModalComp | null>(null);
  let RewriteDrawerComp = $state<AnyModalComp | null>(null);
  let rewriteDrawerRefreshKey = $state(0);
  let newUiBeta = $state(false);
  let betaSaving = $state(false);
  let betaDirtyReload = $state(false);

  let captureFlows = $state<FlowSummary[]>([]);
  let captureBusy = $state(false);
  let captureOlderLoaded = $state(0);
  let captureOlderDone = $state(false);
  let captureOlderBusy = $state(false);
  let externalOpenPaths = $state<string[]>([]);
  let selectedFlow = $state<FlowSummary | null>(null);
  let detailOpen = $state(false);
  let detailDock = $state<DetailDockMode>(loadInitialDetailDock());
  let detailMaximized = $state(false);
  let appMeta = $state<Record<string, string>>({});
  let appMetaRev = $state(0);
  let captureWsRef = $state<ReturnType<typeof CaptureWorkspace> | null>(null);

  function loadInitialDetailDock(): DetailDockMode {
    try {
      const saved = localStorage.getItem('qing.wb.detailDock');
      if (saved === 'right' || saved === 'bottom') return saved;
    } catch {
      /* ignore */
    }
    return 'bottom';
  }

  const readSeen = new Set<string>();
  const detailPrefetcher = new DetailPrefetcher(sharedDetailCache, fetchFlowDetail);
  const configHub = createConfigStreamHub();
  const shortcutReg = getShortcutRegistry();

  const captureCtrl = createFlowCaptureController({
    backlogLimit: 0,
    readSeen,
    onConfigChanged: (payload) => {
      if (payload && typeof payload === 'object') {
        configHub.emitConfigChange(payload as { domain: string; rev?: number }, true);
      }
      void loadInitialStatus();
      void loadInitialTools();
    },
    onAppMeta: () => {
      emitCrossWindowSync('appmeta');
      captureWsRef?.refreshMetaFromServer();
    },
    onOpenFile: (paths) => {
      externalOpenPaths = [...paths];
    },
    onFlowsDelta: (changed) => {
      const completedIds = changed.filter((c) => c.completed).map((c) => c.id);
      if (completedIds.length > 0) {
        captureWsRef?.rescanSearchDelta(completedIds);
      }
    },
  });

  // Track single-click vs double-click open/close & single-click switch when detail is open
  let lastObservedSelectedId = '';
  let clickSeqStartedAt = 0;
  let clickSeqPrevOpen = false;
  let clickSeqPrevId = '';

  function handleCaptureSelectFlow(flow: FlowSummary | null): void {
    const now = Date.now();
    if (now - clickSeqStartedAt > 550) {
      clickSeqStartedAt = now;
      clickSeqPrevOpen = detailOpen;
      clickSeqPrevId = lastObservedSelectedId;
    }
    lastObservedSelectedId = flow ? String(flow.id) : '';
    if (!flow) {
      detailOpen = false;
    }
  }

  function handleOpenDetail(flow: FlowSummary): void {
    const now = Date.now();
    const fromRecentClick = now - clickSeqStartedAt <= 550;
    const fid = String(flow.id);
    const shouldClose = fromRecentClick
      ? clickSeqPrevOpen && clickSeqPrevId === fid
      : detailOpen && lastObservedSelectedId === fid;

    clickSeqStartedAt = 0;
    selectedFlow = flow;
    lastObservedSelectedId = fid;
    detailOpen = !shouldClose;
  }

  async function ensureCommandPaletteLoaded(): Promise<void> {
    if (!CommandPaletteComp) {
      const mod = await import('../../features/shell/CommandPalette.svelte');
      CommandPaletteComp = mod.default;
    }
  }

  async function ensurePortModalLoaded(): Promise<void> {
    if (!PortModalComp) {
      const mod = await import('../../features/shell/PortModal.svelte');
      PortModalComp = mod.default;
    }
  }

  async function ensureQuickBarLoaded(): Promise<void> {
    if (!QuickBarModalComp) {
      const mod = await import('../../features/shell/QuickBarCustomizeModal.svelte');
      QuickBarModalComp = mod.default;
    }
  }

  async function ensureRewriteDrawerLoaded(): Promise<void> {
    if (!RewriteDrawerComp) {
      void import('../../features/rules/rules.css');
      const mod = await import('../../features/rewrite/RewriteDrawer.svelte');
      RewriteDrawerComp = mod.default;
    }
  }

  function openMigratedRuleModal(kind: string): boolean {
    switch (kind) {
      case 'rewrite':
        openRewriteList();
        return true;
      case 'mirror':
        openMirrorList();
        return true;
      case 'gateway':
        openGatewayList();
        return true;
      case 'breakpoint':
        openBreakpointList();
        return true;
      case 'script':
        openScriptList();
        return true;
      default:
        return false;
    }
  }

  async function handleToggleNewUiBeta(next: boolean): Promise<void> {
    if (betaSaving) return;
    const prev = newUiBeta;
    betaSaving = true;
    newUiBeta = next;
    try {
      await postJSON('/api/proxy/config', { newUiBeta: next });
      emitCrossWindowSync('config');
      betaDirtyReload = true;
      toast(t(next ? 'settings.appearance.new_ui_beta.on_toast' : 'settings.appearance.new_ui_beta.off_toast'));
    } catch (err) {
      newUiBeta = prev;
      toastError(t('cap.op_failed'), err);
    } finally {
      betaSaving = false;
    }
  }

  let neighborFlowIds = $derived(captureFlows.map((f) => String(f.id)));
  let currentFlowIndex = $derived(
    selectedFlow ? neighborFlowIds.indexOf(String(selectedFlow.id)) : -1,
  );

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

  // Ticket #3 & #19: single data-driven 12-tool state, QuickBar order, & live 6-badge meta
  let toolLayout = $state<ToolLayoutMode>(readToolLayout());
  let drawerWidth = $state<number>(readDrawerWidth() || DRAWER_DEFAULT_WIDTH);
  let openDrawer = $state<ToolDrawerId | null>(null);
  let toolStates = $state<ToolStates>(createDefaultToolStates());
  let toolBadgeMeta = $state<Partial<Record<ToolId, ToolRichBadgeMeta>>>({});
  let sysproxyConfig = $state<SysproxyConfig | null>(null);
  let quickBarCfg = $state<QuickBarConfig>(readQuickBarConfig());
  let quickBarHiddenSet = $derived(new Set<ToolId>(quickBarCfg.hidden));
  let toolBadges = $derived(resolveToolBadges(toolStates));

  // #18 / #19 shell UI state
  let cmdPaletteOpen = $state(false);
  let portModalOpen = $state(false);
  let quickBarOpen = $state(false);
  let ipPopoverOpen = $state(false);
  let listenPillEl: HTMLDivElement | null = $state(null);
  let uncapturedCount = $state(0);
  let searchStatusText = $state('');
  let zenMode = $state(false);
  let turboMode = $state(false);
  let incognitoMode = $state(false);
  let zoomPct = $state(100);
  let updateBanner = $state<UpdateBannerState>({
    hasUpdate: false,
    latestVersion: '',
    currentVersion: '',
    releaseName: '',
    htmlUrl: '',
    checking: false,
    lastCheckedAt: 0,
  });

  let listenIP = $derived(sysproxyConfig?.listenIP || (status.listenAddr.split(':')[0] || '127.0.0.1'));
  let listenPort = $derived(
    sysproxyConfig?.port || (Number(status.listenAddr.split(':')[1]) || 9000),
  );

  const RECENT_FILES_KEY = 'qing.recent.files';

  function loadRecentFiles(): RecentFileEntry[] {
    try {
      const raw = JSON.parse(localStorage.getItem(RECENT_FILES_KEY) || '[]') as unknown;
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((it): it is { path: string; name?: string; abs?: boolean } =>
          Boolean(it && typeof it === 'object' && typeof (it as { path?: unknown }).path === 'string'),
        )
        .map((it) => ({
          path: it.path,
          name: it.name || it.path.split(/[\\/]/).pop() || it.path,
          abs: it.abs ?? /^([a-zA-Z]:[\\/]|\/)/.test(it.path),
        }));
    } catch {
      return [];
    }
  }

  let recentFiles = $state<RecentFileEntry[]>(loadRecentFiles());

  let menuState = $derived<MenuStateSnapshot>({
    sidebarOpen: true,
    layout: 'horizontal',
    toolLayout,
    zen: zenMode,
    turbo: turboMode,
    incognito: incognitoMode,
    capturing: status.capturing,
    sysProxyOn: status.systemProxy,
    autoDebug: Boolean(sysproxyConfig?.autoDebug),
    proxyType: sysproxyConfig?.proxyType === 'socks5' ? 'socks5' : 'http',
    sysProxyRule: sysproxyConfig?.sysProxyRule ?? 1,
    sysProxyLoopback: Boolean(sysproxyConfig?.sysProxyLoopback),
    dnsCacheEnabled: sysproxyConfig?.dnsCacheEnabled !== false,
    sslEnabled: status.sslEnabled,
    recentFiles,
    ruleEnabled: {
      mirror: toolStates.mirror,
      gateway: toolStates.gateway,
      rewrite: toolStates.rewrite,
      breakpoint: toolStates.breakpoint,
      script: toolStates.script,
      throttle: toolStates.throttle,
    },
  });

  function applyZoom(nextPct: number): void {
    const clamped = Math.max(70, Math.min(180, nextPct));
    zoomPct = clamped;
    if (typeof document !== 'undefined') {
      document.documentElement.style.zoom = clamped === 100 ? '' : `${clamped}%`;
    }
  }

  function handleQuickBarChange(next: QuickBarConfig): void {
    quickBarCfg = next;
  }

  function openWindowSafe(fn: OpenWindowName, label?: string): void {
    void openNativeWindow(fn, undefined, {
      onUnavailable: () => toast(t('qsc.no_standalone_win', { kind: label || fn })),
    });
  }

  const TOOL_WIN_MAP: Record<string, OpenWindowName> = {
    terminal: 'openTerminalWindow',
    codec: 'openCodecWindow',
    devtools: 'openDevToolsWindow',
    ipquery: 'openIPQueryWindow',
    curlopt: 'openCurlOptWindow',
    reverseproxy: 'openReverseProxyWindow',
    upstream: 'openUpstreamWindow',
    shortcuts: 'openShortcutsWindow',
    grpc: 'openGrpcWindow',
    protobuf: 'openProtobufWindow',
    diff: 'openDiffWindow',
  };

  const RULE_WIN_MAP: Record<MenuRuleKind, OpenWindowName> = {
    mirror: 'openMirrorWindow',
    gateway: 'openGatewayWindow',
    rewrite: 'openRewriteWindow',
    breakpoint: 'openBreakpointWindow',
    script: 'openScriptWindow',
    reverseproxy: 'openReverseProxyWindow',
    throttle: 'openThrottleWindow',
    hosts: 'openHostsWindow',
  };

  const menuDispatcher: MenuActionDispatcher = {
    openCommandPalette: () => {
      cmdPaletteOpen = true;
    },
    newRequest: () => {
      if (activeView !== 'workbench') selectView('workbench');
      captureWsRef?.openNewRequest();
    },
    openFile: () => {
      if (activeView !== 'workbench') selectView('workbench');
      captureWsRef?.triggerImportFile();
    },
    openRecent: (path) => {
      const target = String(path || '').trim();
      if (!target || target.startsWith('__')) return;
      if (activeView !== 'workbench') selectView('workbench');
      externalOpenPaths = [target];
      recentFiles = loadRecentFiles();
    },
    openClipboard: async () => {
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
        toast(t('clip.unsupported'));
        return;
      }
      let raw = '';
      try {
        raw = (await navigator.clipboard.readText()).trim();
      } catch {
        toast(t('clip.read_fail'));
        return;
      }
      if (!raw) {
        toast(t('clip.empty'));
        return;
      }
      if (activeView !== 'workbench') selectView('workbench');
      if (raw.startsWith('{') || raw.startsWith('[')) {
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          let ext = '';
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            if ((parsed as { log?: { entries?: unknown } }).log && Array.isArray((parsed as { log: { entries: unknown[] } }).log.entries)) {
              ext = 'har';
            } else if (Array.isArray(parsed.sessions)) {
              ext = 'chlsj';
            } else if (parsed.format === 'qing.flow/1' || (parsed.id && parsed.method && parsed.url)) {
              ext = 'flow';
            }
          } else if (Array.isArray(parsed)) {
            ext = 'chlsj';
          }
          if (ext) {
            const file = new File([raw], `${t('clip.import_name')}.${ext}`, {
              type: 'application/json',
            });
            captureWsRef?.importFiles([file]);
            return;
          }
        } catch {
          /* fall through to HTTP text detection */
        }
      }
      if (/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|CONNECT|TRACE)\s+\S+/i.test(raw)) {
        captureWsRef?.openNewRequest();
        return;
      }
      toast(t('clip.unrecognized'));
    },
    openExportData: () => openDataTransferModal('export'),
    openImportData: () => openDataTransferModal('import'),
    closeTab: () => captureWsRef?.closeCurrentTab(),
    closeAllTabs: () => captureWsRef?.closeAllDynamicTabs(),
    quit: () => void shellWindow.close(),
    openToolWindow: (kind) => {
      const fn = TOOL_WIN_MAP[kind];
      if (fn) openWindowSafe(fn, kind);
    },
    openToolPage: (id, params) => {
      const qs = new URLSearchParams({ id, ...(params ?? {}) }).toString();
      void openNativeWindow('openToolPageWindow', id, {
        onUnavailable: () => {
          window.open(`/tool?${qs}`, '_blank', 'noopener');
        },
      });
    },
    openCodec: (op, algo) => {
      const target = resolveCodecToolPage(op, algo);
      void openNativeWindow('openCodecWindow', `${op}:${algo}`, {
        onUnavailable: () => {
          const qs = new URLSearchParams({ id: target.id, ...(target.params ?? {}) }).toString();
          window.open(`/tool?${qs}`, '_blank', 'noopener');
        },
      });
    },
    openScriptEnv: () => {
      openScriptEnv();
    },
    openMcp: () => openWindowSafe('openMcpWindow', 'mcp'),
    openAccessTokens: () => {
      xwinSignals.settingsGoto.set('mcp-token');
      openWindowSafe('openSettingsWindow', 'mcp-token');
    },
    openQR: () => openWindowSafe('openQRWindow', 'qr'),
    switchToolRail: (pane) => {
      if (pane === 'collections') selectView('collections');
      else if (pane === 'envs') selectView('environments');
      else if (pane === 'history') selectView('history');
      else selectView('workbench');
    },
    toggleSidebar: () => captureWsRef?.toggleSidebar(),
    toggleLayout: () => {
      if (detailOpen) {
        detailDock = detailDock === 'bottom' ? 'right' : 'bottom';
        try {
          localStorage.setItem('qing.wb.detailDock', detailDock);
        } catch {
          /* ignore */
        }
      } else {
        handleLayoutChange(toolLayout === 'rail' ? 'topbar' : 'rail');
      }
    },
    toggleToolLayout: (mode) => {
      handleLayoutChange(mode ?? (toolLayout === 'rail' ? 'topbar' : 'rail'));
    },
    toggleZen: () => {
      zenMode = !zenMode;
    },
    openQuickBar: () => {
      quickBarOpen = true;
    },
    openShortcuts: () => openWindowSafe('openShortcutsWindow', 'shortcuts'),
    zoomStep: (delta) => applyZoom(zoomPct + delta * 10),
    zoomReset: () => applyZoom(100),
    toggleCapture: () => void handleToggleCapture(),
    openSSL: () => openWindowSafe('openSSLWindow', 'ssl'),
    openSSLAutoBypass: () => openWindowSafe('openSSLAutoBypassWindow', 'ssl-autobypass'),
    ruleAction: (kind, subId) => {
      if (subId === '__toggle' && kind in toolStates) {
        void handleToolToggle(getToolById(kind as ToolId));
        return;
      }
      if (openMigratedRuleModal(kind)) return;
      const fn = RULE_WIN_MAP[kind];
      if (fn) openWindowSafe(fn, kind);
    },
    accessControlAction: () => {
      xwinSignals.settingsGoto.set('access-control');
      openWindowSafe('openSettingsWindow', 'access-control');
    },
    deviceAction: () => openWindowSafe('openQRWindow', 'qr'),
    dnsCacheAction: (arg) => {
      if (arg === '__clear') {
        void clearDnsCache()
          .then(() => toast(t('up.dns_cache_cleared')))
          .catch((err) => toastError(t('cap.op_failed'), err));
        return;
      }
      const next = !(sysproxyConfig?.dnsCacheEnabled !== false);
      void postJSON('/api/proxy/config', { dnsCacheEnabled: next })
        .then(() => {
          if (sysproxyConfig) sysproxyConfig = { ...sysproxyConfig, dnsCacheEnabled: next };
          toast(t(next ? 'up.dns_cache_on' : 'up.dns_cache_off'));
        })
        .catch((err) => toastError(t('cap.op_failed'), err));
    },
    toggleTurbo: () => {
      turboMode = !turboMode;
      captureCtrl.setPerfLevel(turboMode ? 'low' : 'high');
    },
    toggleIncognito: () => {
      incognitoMode = !incognitoMode;
      void postJSON('/api/proxy/config', { incognito: incognitoMode }).catch(() => {});
    },
    toggleSysProxy: () => void handleToolToggle(getToolById('sysproxy')),
    toggleAutoDebug: () => {
      const next = !sysproxyConfig?.autoDebug;
      void postJSON('/api/proxy/config', { autoDebug: next })
        .then(() => {
          if (sysproxyConfig) sysproxyConfig = { ...sysproxyConfig, autoDebug: next };
        })
        .catch((err) => toastError(t('cap.op_failed'), err));
    },
    openPortEditor: () => {
      portModalOpen = true;
    },
    setProxyType: (proxyType) => {
      void saveSysproxyConfig({ proxyType })
        .then(() => {
          if (sysproxyConfig) sysproxyConfig = { ...sysproxyConfig, proxyType };
        })
        .catch((err) => toastError(t('cap.op_failed'), err));
    },
    setProxyRule: (ruleId) => {
      const n = Number(ruleId) as 1 | 2 | 3;
      if (n !== 1 && n !== 2 && n !== 3) return;
      void saveSysproxyConfig({ sysProxyRule: n })
        .then(() => {
          if (sysproxyConfig) sysproxyConfig = { ...sysproxyConfig, sysProxyRule: n };
        })
        .catch((err) => toastError(t('cap.op_failed'), err));
    },
    toggleLoopback: () => {
      const next = !sysproxyConfig?.sysProxyLoopback;
      void saveSysproxyConfig({ sysProxyLoopback: next })
        .then(() => {
          if (sysproxyConfig) sysproxyConfig = { ...sysproxyConfig, sysProxyLoopback: next };
        })
        .catch((err) => toastError(t('cap.op_failed'), err));
    },
    upstreamAction: () => openWindowSafe('openUpstreamWindow', 'upstream'),
    openCertManage: () => openCertModal({ tab: 'local', reason: 'manual' }),
    installCert: (target) => {
      if (target === 'android') openAndroidCertModal();
      else if (target === 'ios') openCertModal({ tab: 'mobile', focus: 'ios' });
      else if (target === 'firefox') openCertModal({ tab: 'local', focus: 'firefox' });
      else if (target === 'java') openCertModal({ tab: 'mobile', focus: 'java' });
      else openCertModal({ tab: 'local', reason: 'manual' });
    },
    exportCert: () => openCertModal({ tab: 'detail', reason: 'manual' }),
    openDocs: async () => {
      try {
        const res = await postJSON<{ ok?: boolean; available?: boolean; reason?: string; error?: string }>(
          '/api/apppath?what=docs',
          {},
        );
        if (!res?.ok || !res.available) {
          toast(res?.reason || res?.error || t('help.docs_open_fail'));
        }
      } catch (err) {
        toastError(t('help.docs_open_fail'), err);
      }
    },
    openFeedback: () => {
      xwinSignals.settingsGoto.set('about');
      openWindowSafe('openSettingsWindow', 'feedback');
    },
    openAbout: () => {
      xwinSignals.settingsGoto.set('about');
      openWindowSafe('openSettingsWindow', 'about');
    },
    openUpdateCheck: () => openUpdateModal(),
    openSettings: (goto) => {
      if (goto) xwinSignals.settingsGoto.set(goto);
      openWindowSafe('openSettingsWindow', 'settings');
    },
    notify: (msg) => toast(msg),
  };

  const menuDynamicSources: DynamicMenuSources = {
    ruleSubmenu: (kind) => {
      if (kind in toolStates) {
        return buildToolQuickMenuItems(getToolById(kind as ToolId), {
          states: toolStates,
          sysproxyConfig,
          sslAutoBypassCount: lastSslAbCount,
          upstreamStatus: lastUpstreamStatus,
          onToggleMaster: (tItem) => handleToolToggle(tItem),
          onOpenWindow: (tItem) => handleToolClick(tItem),
          onOpenSSLAutoBypass: () => openWindowSafe('openSSLAutoBypassWindow', 'ssl-autobypass'),
          onOpenSettings: (goto) => menuDispatcher.openSettings?.(goto),
          onRefreshStates: () => {
            void loadInitialTools();
            void loadInitialStatus();
          },
          onNotify: (msg) => toast(msg),
        });
      }
      return [
        {
          id: `dyn.${kind}.manage`,
          label: t(`rule.label.${kind}` as Parameters<typeof t>[0]),
          action: () => menuDispatcher.ruleAction?.(kind, '__manage'),
        },
      ];
    },
    upstreamSubmenu: () =>
      buildToolQuickMenuItems(getToolById('upstream'), {
        states: toolStates,
        sysproxyConfig,
        sslAutoBypassCount: lastSslAbCount,
        upstreamStatus: lastUpstreamStatus,
        onToggleMaster: (tItem) => handleToolToggle(tItem),
        onOpenWindow: (tItem) => handleToolClick(tItem),
        onOpenSSLAutoBypass: () => openWindowSafe('openSSLAutoBypassWindow', 'ssl-autobypass'),
        onOpenSettings: (goto) => menuDispatcher.openSettings?.(goto),
        onRefreshStates: () => {
          void loadInitialTools();
          void loadInitialStatus();
        },
        onNotify: (msg) => toast(msg),
      }),
  };

  function handleDetailPopout(flowId: string, detail: FlowDetail): void {
    xwinSignals.detailFlowRef.set({ id: flowId, flow: detail as unknown as Record<string, unknown> });
    void openNativeWindow('openDetailWindow', flowId, {
      onUnavailable: () => {
        const opened = window.open(`/detail?id=${encodeURIComponent(flowId)}`, '_blank', 'noopener');
        if (!opened) {
          toast(t('detail.window_unsupported'));
        }
      },
    });
  }

  function handleDetailJumpTool(toolId: string, ctx?: Record<string, unknown>): void {
    const k = toolId.toLowerCase();
    if (k === 'ssl' || k === 'sslproxying') {
      openWindowSafe('openSSLWindow', 'ssl');
      return;
    }
    if (k === 'ssl-autobypass' || k === 'ssl_autobypass' || k === 'autobypass') {
      openWindowSafe('openSSLAutoBypassWindow', 'ssl-autobypass');
      return;
    }
    if (k === 'script') {
      const scriptId = typeof ctx?.scriptId === 'string'
        ? ctx.scriptId
        : typeof ctx?.ruleId === 'string'
          ? ctx.ruleId
          : typeof ctx?.id === 'string'
            ? ctx.id
            : '';
      if (scriptId) openScriptEditor(scriptId);
      else openScriptList();
      return;
    }
    if (k === 'rewrite' || k === 'mirror' || k === 'gateway' || k === 'breakpoint') {
      openMigratedRuleModal(k);
      return;
    }
    if (ctx && (k === 'grpc' || k === 'protobuf' || k === 'diff')) {
      if (k === 'grpc') xwinSignals.toolIntentGrpc.set(ctx);
      else if (k === 'protobuf') xwinSignals.toolIntentProtobuf.set(ctx);
      else if (k === 'diff') xwinSignals.toolIntentDiff.set(ctx);
    }
    const winFn =
      TOOL_WIN_MAP[k] ?? (k in RULE_WIN_MAP ? RULE_WIN_MAP[k as MenuRuleKind] : undefined);
    if (winFn) {
      openWindowSafe(winFn, k);
    }
  }

  let lastSslAbCount = $state(0);
  let lastUpstreamStatus = $state<'disabled' | 'ok' | 'degraded' | 'failed'>('disabled');
  let bpPendingCount = $state(0);
  let bpPendingReqCount = $state(0);
  let bpPendingRespCount = $state(0);

  function openPendingBreakpointExecutor(): void {
    const phase = bpPendingReqCount > 0 ? 'request' : bpPendingRespCount > 0 ? 'response' : 'request';
    openBreakpointExec(phase);
  }

  async function handleToolContextMenu(e: MouseEvent, tool: ToolEntry): Promise<void> {
    const items = await buildToolQuickMenuItems(tool, {
      states: toolStates,
      sysproxyConfig,
      sslAutoBypassCount: lastSslAbCount,
      upstreamStatus: lastUpstreamStatus,
      onToggleMaster: (tItem) => handleToolToggle(tItem),
      onOpenWindow: (tItem) => handleToolClick(tItem),
      onOpenSSLAutoBypass: () => openWindowSafe('openSSLAutoBypassWindow', 'ssl-autobypass'),
      onOpenSettings: (goto) => menuDispatcher.openSettings?.(goto),
      onRefreshStates: () => {
        void loadInitialTools();
        void loadInitialStatus();
      },
      onNotify: (msg) => toast(msg),
    });
    showContextMenu(e.clientX, e.clientY, items, { ariaLabel: t(tool.labelKey) });
  }

  function handleLayoutChange(next: ToolLayoutMode): void {
    toolLayout = writeToolLayout(next);
  }

  function handleDrawerResize(next: number): void {
    drawerWidth = writeDrawerWidth(clampDrawerWidth(next));
  }

  async function handleToolClick(tool: ToolEntry): Promise<void> {
    if (tool.id === 'rewrite') {
      if (toolLayout === 'rail') {
        if (openDrawer === 'rewrite') {
          openDrawer = null;
        } else {
          await ensureRewriteDrawerLoaded();
          rewriteDrawerRefreshKey += 1;
          openDrawer = 'rewrite';
        }
      } else {
        openRewriteList();
      }
      return;
    }
    if (tool.drawerId) {
      openDrawer = openDrawer === tool.drawerId ? null : tool.drawerId;
      return;
    }
    if (openMigratedRuleModal(tool.id)) return;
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
        if (tool.id === 'ssl' && res.needCert) {
          handleNeedCertGate(
            { ok: false, needCert: true },
            (opts) => openCertModal(opts),
            (msg) => toast(msg),
          );
          return;
        }
        if (res.portConflict) {
          await promptPortConflictSwitch(
            {
              conflictPort: res.conflictPort,
              suggestedPort: res.suggestedPort,
              error: res.error,
            },
            {
              enableSysProxyAfter: tool.id === 'sysproxy',
              startCapture: async () => captureCtrl.setCapturing(true),
              enableSysProxy: async () => {
                await handleToolToggle(getToolById('sysproxy'));
              },
              onPortSwitched: () => void loadInitialStatus(),
              onNotify: (msg) => toast(msg),
            },
          );
          return;
        }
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
    if (view === 'workbench' && activeView === 'workbench') {
      captureWsRef?.toggleSidebar();
      return;
    }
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
      if (typeof p.newUiBeta === 'boolean') {
        newUiBeta = p.newUiBeta;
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
    if (cmdPaletteOpen && !CommandPaletteComp) {
      void ensureCommandPaletteLoaded();
    }
  });

  $effect(() => {
    if (portModalOpen && !PortModalComp) {
      void ensurePortModalLoaded();
    }
  });

  $effect(() => {
    if (quickBarOpen && !QuickBarModalComp) {
      void ensureQuickBarLoaded();
    }
  });

  $effect(() => {
    void loadInitialStatus();
    void loadInitialTools();
    void import('../../features/capture/flow-columns')
      .then((m) => m.loadListUiFromServer())
      .then((doc) => {
        if (doc?.shortcuts) {
          shortcutReg.applyFromServer(
            doc.shortcuts as Parameters<typeof shortcutReg.applyFromServer>[0],
          );
        } else {
          shortcutReg.markServerReady();
        }
      })
      .catch(() => {});
  });

  let macBridgeRef: ReturnType<typeof installMacMenuBridge> | null = null;

  $effect(() => {
    void menuState;
    macBridgeRef?.scheduleSync();
  });

  $effect(() => {
    const offVis = installVisibilityHook();
    const offCtx = installContextMenuGuard();
    const offFlush = installExitFlushHook({
      flushWorkspace: () => {
        emitCrossWindowSync('flush');
      },
      flushCapture: async () => {
        captureCtrl.stop();
      },
    });
    const offSave = bindGlobalSaveShortcut();
    const offModal = subscribeModalBus((snap) => {
      updateBanner = snap.updateBanner;
    });
    const offScSync = shortcutReg.bindCrossWindowSync();
    const offConfigHub = configHub.subscribe('*', () => {
      void loadInitialStatus();
      void loadInitialTools();
    });
    const offXwinSync = xwinSignals.sync.subscribe(() => {
      void loadInitialStatus();
      void loadInitialTools();
    });
    const offXwinPrefill = xwinSignals.prefill.subscribe((payload) => {
      if (payload) {
        selectView('workbench');
        handleRulePrefill(payload);
      }
    });

    const macBridge = installMacMenuBridge({
      getState: () => menuState,
      dispatcher: menuDispatcher,
    });
    macBridgeRef = macBridge;
    macBridge.installObserver();
    macBridge.scheduleSync();

    const badgeCtrl = createLiveBadgeController({
      onUpdate: (upd) => {
        toolBadgeMeta = { ...upd.meta };
        lastSslAbCount = upd.sslAbCount;
        lastUpstreamStatus = upd.upstreamStatus;
        bpPendingCount = upd.bpPendingCount;
        bpPendingReqCount = upd.bpPendingReqCount;
        bpPendingRespCount = upd.bpPendingRespCount;
      },
      onSysproxyConfig: (cfg) => {
        handleSysproxyConfigChange(cfg);
      },
      onAutoBypassAdded: (hosts) => {
        if (hosts.length === 1) {
          toast(t('ssl.ab_added_one', { host: hosts[0], dev: '' }));
        } else if (hosts.length > 1) {
          toast(t('ssl.ab_added_n', { n: hosts.length, first: hosts[0] }));
        }
      },
    });
    badgeCtrl.start();

    const healthMon = createHealthMonitor({
      getUiCapturing: () => status.capturing,
      onHealth: (snap) => {
        const patch: Partial<WorkbenchStatus> = {};
        if (typeof snap.version === 'string' && snap.version && snap.version !== status.version) {
          patch.version = snap.version;
        }
        if (
          typeof snap.listenAddr === 'string' &&
          snap.listenAddr &&
          snap.listenAddr !== status.listenAddr
        ) {
          patch.listenAddr = snap.listenAddr;
          patch.listening = Boolean(snap.capturing ?? status.capturing);
        }
        if (Object.keys(patch).length > 0) {
          status = { ...status, ...patch };
        }
      },
      onUncapturedChange: (n) => {
        uncapturedCount = n;
      },
      onCapturingDrift: (liveCapturing, addr) => {
        status = {
          ...status,
          capturing: liveCapturing,
          listening: liveCapturing && Boolean(addr),
          listenAddr: addr || status.listenAddr,
        };
      },
      onReconnect: () => {
        void loadInitialStatus();
        void loadInitialTools();
        void captureCtrl.reload();
      },
    });
    healthMon.start();

    const offSync = bindToolLayoutSync({
      onLayout: (mode) => {
        toolLayout = mode;
      },
      onDrawerWidth: (w) => {
        drawerWidth = w;
      },
    });
    const onKeydown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'P' || e.key === 'p')) {
        e.preventDefault();
        cmdPaletteOpen = !cmdPaletteOpen;
        return;
      }
      const ke = {
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        target: e.target as { tagName?: string; isContentEditable?: boolean } | null,
      };
      if (shortcutReg.matchesId('tools.palette', ke)) {
        e.preventDefault();
        cmdPaletteOpen = !cmdPaletteOpen;
        return;
      }
      if (shortcutReg.matchesId('view.zen', ke)) {
        e.preventDefault();
        menuDispatcher.toggleZen?.();
        return;
      }
      if (shortcutReg.matchesId('debug.turbo', ke)) {
        e.preventDefault();
        menuDispatcher.toggleTurbo?.();
        return;
      }
      if (shortcutReg.matchesId('debug.incognito', ke)) {
        e.preventDefault();
        menuDispatcher.toggleIncognito?.();
        return;
      }
      if (shortcutReg.matchesId('debug.capture', ke)) {
        e.preventDefault();
        void handleToggleCapture();
        return;
      }
      if (shortcutReg.matchesId('flows.clear', ke)) {
        e.preventDefault();
        void handleClearFlows();
        return;
      }
      if (shortcutReg.matchesId('proxy.sysproxy', ke)) {
        e.preventDefault();
        void handleToolToggle(getToolById('sysproxy'));
        return;
      }
      if (shortcutReg.matchesId('view.sidebar', ke)) {
        e.preventDefault();
        captureWsRef?.toggleSidebar();
        return;
      }
      if (shortcutReg.matchesId('view.layout', ke)) {
        e.preventDefault();
        void menuDispatcher.toggleLayout?.();
        return;
      }
      if (shortcutReg.matchesId('view.workbench', ke)) {
        e.preventDefault();
        selectView('workbench');
        return;
      }
      if (shortcutReg.matchesId('view.collections', ke)) {
        e.preventDefault();
        selectView('collections');
        return;
      }
      if (shortcutReg.matchesId('view.envs', ke)) {
        e.preventDefault();
        selectView('environments');
        return;
      }
      if (shortcutReg.matchesId('view.history', ke)) {
        e.preventDefault();
        selectView('history');
        return;
      }
      if (shortcutReg.matchesId('view.zoomIn', ke)) {
        e.preventDefault();
        applyZoom(zoomPct + 10);
        return;
      }
      if (shortcutReg.matchesId('view.zoomOut', ke)) {
        e.preventDefault();
        applyZoom(zoomPct - 10);
        return;
      }
      if (shortcutReg.matchesId('view.zoomReset', ke)) {
        e.preventDefault();
        applyZoom(100);
        return;
      }
      if (shortcutReg.matchesId('debug.sslWin', ke)) {
        e.preventDefault();
        openWindowSafe('openSSLWindow', 'ssl');
        return;
      }
      if (shortcutReg.matchesId('debug.sslAutoBypassWin', ke)) {
        e.preventDefault();
        openWindowSafe('openSSLAutoBypassWindow', 'ssl-autobypass');
        return;
      }
      dispatchToolShortcut(
        ke,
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
    const onStorageRecent = (ev: StorageEvent) => {
      if (ev.key === RECENT_FILES_KEY) recentFiles = loadRecentFiles();
    };
    window.addEventListener('storage', onStorageRecent);
    window.addEventListener('keydown', onKeydown);
    triggerStartupUpdateCheck();

    return () => {
      offVis();
      offCtx();
      offFlush();
      offSave();
      offModal();
      offScSync();
      offConfigHub();
      offXwinSync();
      offXwinPrefill();
      offSync();
      macBridgeRef = null;
      macBridge.dispose();
      badgeCtrl.stop();
      healthMon.stop();
      detailPrefetcher.cancelAll();
      configHub.dispose();
      window.removeEventListener('storage', onStorageRecent);
      window.removeEventListener('keydown', onKeydown);
    };
  });

  $effect(() => {
    let lastSnapCapturing: boolean | undefined;
    let lastConnected: boolean | undefined;
    const unsub = captureCtrl.subscribe((snap) => {
      untrack(() => {
        captureFlows = snap.flows;
        captureOlderLoaded = snap.olderLoaded;
        captureOlderDone = snap.olderDone;
        captureOlderBusy = snap.olderBusy;
        if (lastConnected !== snap.connected) {
          lastConnected = snap.connected;
          configHub.setFlowStreamActive(snap.connected);
        }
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
    const enabling = !status.capturing;
    try {
      const ok = await captureCtrl.setCapturing(enabling);
      if (!ok && enabling) {
        const conflict = captureCtrl.getSnapshot().portConflict;
        if (conflict) {
          await promptPortConflictSwitch(conflict, {
            enableSysProxyAfter: false,
            startCapture: async () => captureCtrl.setCapturing(true),
            onPortSwitched: () => void loadInitialStatus(),
            onNotify: (msg) => toast(msg),
          });
        }
      }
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
    status.sslEnabled ? t('status.ssl_on') : t('status.ssl_off'),
  );

  // Split template `fa.total_selected_html` safely into text/bold segments (no {@html})
  let selectionParts = $derived.by(() => {
    const raw = t('fa.total_selected_html', {
      total: status.visibleCount,
      sel: status.selectedCount,
    });
    const out: Array<{ text: string; bold: boolean }> = [];
    const re = /<b>(.*?)<\/b>/gi;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) {
      if (m.index > last) out.push({ text: raw.slice(last, m.index), bold: false });
      out.push({ text: m[1], bold: true });
      last = m.index + m[0].length;
    }
    if (last < raw.length) out.push({ text: raw.slice(last), bold: false });
    return out;
  });
</script>

<div class="wb-shell" class:wb-zen={zenMode} data-testid="wb-root" data-active-view={activeView}>
  <!-- Dedicated 36px Window Title Bar (matches legacy .menubar; macOS hides menuBar slot) -->
  <MainTitleBar title="qing">
    {#snippet menuBar()}
      <DesktopMenuBar {menuState} dispatcher={menuDispatcher} dynamicSources={menuDynamicSources} />
    {/snippet}
  </MainTitleBar>

  <!-- Full-Width Action Toolbar (spans above Left Rail + Workspace + Right Rail) -->
  <header class="wb-topbar" data-testid="wb-topbar">
    <div class="wb-topbar-left">
      <div
        class="wb-listen-pill"
        data-testid="wb-listen-pill"
        data-listening={status.listening ? '1' : '0'}
        bind:this={listenPillEl}
      >
        <button
          type="button"
          class="wb-listen-main"
          data-testid="wb-listen-switch"
          onclick={() => (ipPopoverOpen = !ipPopoverOpen)}
        >
          <span
            class="wb-dot"
            class:wb-dot-live={status.listening}
            class:wb-dot-paused={!status.listening && status.capturing}
            aria-hidden="true"
          ></span>
          <span class="wb-listen-label">{listenStateText}</span>
          {#if status.listenAddr}
            <span class="wb-listen-addr wb-mono wb-tabular">{status.listenAddr}</span>
          {/if}
        </button>
        <button
          type="button"
          class="wb-listen-icon"
          data-testid="wb-listen-refresh"
          data-tip={t('tb.refresh_port')}
          aria-label={t('tb.refresh_port')}
          onclick={() => {
            void loadInitialStatus();
            void loadInitialTools();
          }}
        >
          <Icon name="ui_refresh" size={13} />
        </button>
        <button
          type="button"
          class="wb-listen-icon"
          data-testid="wb-listen-edit"
          data-tip={t('tb.edit_listen_cfg')}
          aria-label={t('tb.edit_listen_cfg')}
          onclick={() => {
            portModalOpen = true;
          }}
        >
          <Icon name="ui_edit" size={13} />
        </button>
      </div>
      <ListenIpPopover
        bind:open={ipPopoverOpen}
        anchor={listenPillEl}
        currentIP={listenIP}
        currentPort={listenPort}
        onSelectIP={() => {
          void loadInitialStatus();
          void loadInitialTools();
        }}
        onOpenPortEditor={() => {
          portModalOpen = true;
        }}
      />
    </div>

    <div class="wb-topbar-center">
      {#if !topbarSlot && toolLayout === 'topbar'}
        <TopToolbarGrouped
          badges={toolBadges}
          badgeMeta={toolBadgeMeta}
          order={quickBarCfg.order}
          hiddenIds={quickBarHiddenSet}
          displayMode={quickBarCfg.displayMode}
          grouped={quickBarCfg.grouped}
          {openDrawer}
          onToolClick={(tool) => void handleToolClick(tool)}
          onToolToggle={(tool) => void handleToolToggle(tool)}
          onToolContextMenu={(e, tool) => void handleToolContextMenu(e, tool)}
          onCustomize={() => {
            quickBarOpen = true;
          }}
          onOpenToolPage={(id) => menuDispatcher.openToolPage?.(id)}
          onOpenScriptEnv={() => menuDispatcher.openScriptEnv?.()}
          onOpenAccessTokens={() => menuDispatcher.openAccessTokens?.()}
          onBpPauseClick={openPendingBreakpointExecutor}
        />
      {/if}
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
      {/if}
    </div>
  </header>

  <!-- Main Spatial Body: Left Rail + Content + Right Rail -->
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

    <!-- Right Main Column: Workspace / Right Rail -->
    <div class="wb-main-col">
      <div class="wb-content-row">
        <!-- Central Workspace Container (extension slot for #4 / #5) -->
        <main class="wb-workspace" data-testid="wb-workspace">
          {#if workspaceSlot}
            {@render workspaceSlot(activeView)}
          {:else if activeView === 'workbench'}
            {#snippet defaultDetailSlot(flow: FlowSummary)}
              <FlowDetailInspector
                {flow}
                {appMeta}
                {appMetaRev}
                bind:dockMode={detailDock}
                bind:maximized={detailMaximized}
                {neighborFlowIds}
                {currentFlowIndex}
                onDockChange={(nextDock) => {
                  detailDock = nextDock;
                }}
                onMaximizeChange={(nextMax) => {
                  detailMaximized = nextMax;
                }}
                onPopout={handleDetailPopout}
                onJumpTool={handleDetailJumpTool}
                onClose={() => (detailOpen = false)}
              />
            {/snippet}
            <CaptureWorkspace
              bind:this={captureWsRef}
              flows={captureFlows}
              capturing={status.capturing}
              bind:selectedFlow
              batchId=""
              olderLoaded={captureOlderLoaded}
              olderDone={captureOlderDone}
              olderBusy={captureOlderBusy}
              {externalOpenPaths}
              onSelectFlow={handleCaptureSelectFlow}
              onCountsChange={handleCaptureCounts}
              onLoadOlder={() => void captureCtrl.loadOlderFlows()}
              onClearLive={() => void handleClearFlows()}
              onOpenDetail={handleOpenDetail}
              onHoverPrefetchFlow={(f) => detailPrefetcher.scheduleHoverPrefetch(f.id, 80, f.respRev)}
              onSearchProgress={(p) => {
                searchStatusText = p.visible ? p.text : '';
              }}
              onSelectedCountChange={(n) => {
                if (status.selectedCount !== n) {
                  status = { ...status, selectedCount: n };
                }
              }}
              onConfigChanged={(ev) => {
                if (ev && typeof ev === 'object') {
                  configHub.emitConfigChange(ev as { domain: string; rev?: number }, false);
                }
              }}
              onLocalMetaPatch={(ids, patch) => captureCtrl.applyLocalMetaPatch(ids, patch)}
              onRemoveFlowsLocal={(ids) => captureCtrl.removeFlowsLocal(ids)}
              onMarkLocalRead={(ids, read) => captureCtrl.markLocalRead(ids, read)}
              onAppMetaChange={(apps, rev) => {
                appMeta = apps;
                appMetaRev = rev;
              }}
              detailSlot={detailOpen ? (detailSlot ?? defaultDetailSlot) : undefined}
            />
          {:else if activeView === 'settings'}
            {@const viewMeta = currentNavItem()}
            <section class="wb-stage wb-settings-stage" data-testid="wb-stage-settings">
              <div class="wb-settings-panel">
                <div class="wb-settings-head">
                  <div class="wb-stage-icon" aria-hidden="true">
                    <Icon name={viewMeta.icon} />
                  </div>
                  <div class="wb-settings-head-text">
                    <h1 class="wb-stage-title">{t(viewMeta.labelKey)}</h1>
                    <div class="wb-stage-meta wb-mono">
                      <span>{listenStateText}</span>
                      {#if status.listenAddr}
                        <span class="wb-sep" aria-hidden="true">/</span>
                        <span>{status.listenAddr}</span>
                      {/if}
                    </div>
                  </div>
                  <button
                    type="button"
                    class="wb-settings-open-btn"
                    data-testid="wb-settings-open-full"
                    onclick={() => void shellOpen.settings()}
                  >
                    {t('win.title.setwin')}
                  </button>
                </div>

                <div class="wb-beta-card" data-testid="wb-beta-switch-card">
                  <div class="wb-beta-card-info">
                    <div class="wb-beta-card-title-row">
                      <span class="wb-beta-card-title">{t('settings.appearance.new_ui_beta.title')}</span>
                      <span class="wb-beta-badge">{t('rules.beta.badge')}</span>
                    </div>
                    <p class="wb-beta-card-desc">{t('settings.appearance.new_ui_beta.desc')}</p>
                  </div>
                  <div class="wb-beta-card-actions">
                    <label class="wb-beta-switch">
                      <input
                        type="checkbox"
                        checked={newUiBeta}
                        disabled={betaSaving}
                        data-testid="wb-new-ui-beta-toggle"
                        onchange={(e) => void handleToggleNewUiBeta((e.currentTarget as HTMLInputElement).checked)}
                      />
                      <span class="wb-beta-switch-track" aria-hidden="true"></span>
                    </label>
                    {#if !newUiBeta}
                      <button
                        type="button"
                        class="wb-beta-link-btn"
                        data-testid="wb-beta-back-legacy"
                        onclick={() => location.reload()}
                      >
                        {t('rules.beta.back_legacy')}
                      </button>
                    {/if}
                    {#if betaDirtyReload}
                      <button
                        type="button"
                        class="wb-beta-reload-btn"
                        data-testid="wb-beta-reload-btn"
                        onclick={() => location.reload()}
                      >
                        {t('settings.appearance.new_ui_beta.reload')}
                      </button>
                    {/if}
                  </div>
                </div>
              </div>
            </section>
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
            {:else if openDrawer === 'rewrite' && RewriteDrawerComp}
              <RewriteDrawerComp
                width={drawerWidth}
                refreshKey={rewriteDrawerRefreshKey}
                onResize={handleDrawerResize}
                onClose={() => (openDrawer = null)}
                onNew={() => openRewritePicker()}
                onManageAll={() => openRewriteList()}
                onEditRule={(ruleId: string) => openRewriteEditor({ ruleId })}
                onPopout={() =>
                  void shellOpen.rewrite({
                    onUnavailable: () => toast(t('qsc.no_standalone_win', { kind: t('rule.label.rewrite') })),
                  })
                }
              />
            {/if}
            {#if toolLayout === 'rail'}
              <RightRail
                badges={toolBadges}
                badgeMeta={toolBadgeMeta}
                order={quickBarCfg.order}
                hiddenIds={quickBarHiddenSet}
                {openDrawer}
                onToolClick={(tool) => void handleToolClick(tool)}
                onToolToggle={(tool) => void handleToolToggle(tool)}
                onToolContextMenu={(e, tool) => void handleToolContextMenu(e, tool)}
                onCustomize={() => {
                  quickBarOpen = true;
                }}
                onOpenToolPage={(id) => menuDispatcher.openToolPage?.(id)}
                onOpenScriptEnv={() => menuDispatcher.openScriptEnv?.()}
                onOpenAccessTokens={() => menuDispatcher.openAccessTokens?.()}
                onBpPauseClick={openPendingBreakpointExecutor}
              />
            {/if}
          </div>
        {/if}
      </div>
    </div>
  </div>

  <!-- Classic 3-Zone Bottom Status Bar (matches feat/ui-design-alignment & Stitch) -->
  <footer class="wb-statusbar" data-testid="wb-statusbar">
    <div class="wb-status-group wb-status-left">
      <span class="wb-status-item wb-tabular" data-testid="wb-status-total">
        {t('fv.total', { n: status.totalCount })}
      </span>
      <span class="wb-status-item wb-tabular" data-testid="wb-status-visible">
        {t('fv.shown', { n: status.visibleCount })}
      </span>
      {#if searchStatusText}
        <span class="wb-divider" aria-hidden="true"></span>
        <span id="stFind" class="wb-status-item wb-tabular" data-testid="wb-status-find">
          {searchStatusText}
        </span>
      {/if}
      {#if bpPendingCount > 0}
        <span class="wb-divider" aria-hidden="true"></span>
        <button
          type="button"
          class="wb-status-item wb-status-warn wb-status-btn wb-tabular"
          data-testid="wb-status-bp-pending"
          onclick={openPendingBreakpointExecutor}
        >
          {t('htmlui.bp_pending')}: {bpPendingCount}
        </button>
      {/if}
      {#if uncapturedCount > 0}
        <span class="wb-divider" aria-hidden="true"></span>
        <span
          id="uncapBadge"
          class="wb-status-item wb-status-warn wb-tabular"
          data-testid="wb-status-uncaptured"
          data-tip={t('fr.dropped_tip', { n: uncapturedCount })}
        >
          {uncapturedCount > 999 ? '999+' : String(uncapturedCount)}
        </span>
      {/if}
      {#if updateBanner.hasUpdate}
        <span class="wb-divider" aria-hidden="true"></span>
        <button
          type="button"
          class="wb-status-item wb-status-update wb-status-btn"
          data-testid="wb-status-update"
          onclick={() => openUpdateModal()}
        >
          {t('upd.found_new', { ver: updateBanner.latestVersion })}
        </button>
      {/if}
      {#if statusSlot}
        {@render statusSlot(status)}
      {/if}
    </div>

    <div class="wb-status-center wb-tabular" data-testid="wb-status-selected">
      {#each selectionParts as part, idx (idx)}{#if part.bold}<b>{part.text}</b>{:else}{part.text}{/if}{/each}
    </div>

    <div class="wb-status-group wb-status-right">
      <button
        type="button"
        class="wb-status-item wb-status-ssl wb-status-btn"
        data-testid="wb-status-ssl"
        data-ssl={status.sslEnabled ? '1' : '0'}
        onclick={() => openWindowSafe('openSSLWindow', 'ssl')}
      >
        <span
          class="wb-dot wb-dot-sm"
          class:wb-dot-live={status.sslEnabled}
          aria-hidden="true"
        ></span>
        <span>{sslStateText}</span>
      </button>
      <span class="wb-divider" aria-hidden="true"></span>
      <span class="wb-status-item wb-status-proto wb-mono">HTTP/2 · WebSocket · gRPC</span>
    </div>
  </footer>

  <!-- Global Modals, Lazy Command Palette, Port Editor, QuickBar Customize, System & Rule Modals (#18 / #19 / M2) -->
  <DialogHost />
  <SystemModalsHost />
  <RulesModalsHost />
  {#if CommandPaletteComp}
    <CommandPaletteComp bind:open={cmdPaletteOpen} {menuState} dispatcher={menuDispatcher} />
  {/if}
  {#if PortModalComp}
    <PortModalComp
      bind:open={portModalOpen}
      currentPort={listenPort}
      onSaved={() => {
        void loadInitialStatus();
        void loadInitialTools();
      }}
    />
  {/if}
  {#if QuickBarModalComp}
    <QuickBarModalComp
      bind:open={quickBarOpen}
      config={quickBarCfg}
      layout={toolLayout}
      onChange={handleQuickBarChange}
      onLayoutChange={handleLayoutChange}
    />
  {/if}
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

  /* ---- Full-Width Action Toolbar (spans above rails & workspace) ---- */
  .wb-topbar {
    height: 44px;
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
    flex-shrink: 0;
  }

  .wb-topbar-center {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: visible;
  }

  .wb-listen-pill {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 30px;
    padding: 0 4px 0 10px;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container-lowest);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-pill);
    white-space: nowrap;
  }

  .wb-listen-main {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 6px 0 0;
    border: 0;
    background: transparent;
    cursor: pointer;
    white-space: nowrap;
  }

  .wb-listen-icon {
    width: 22px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--wb-r-full);
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
    flex-shrink: 0;
  }

  .wb-listen-icon:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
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

  .wb-settings-stage {
    align-items: flex-start;
    justify-content: center;
    padding: var(--wb-space-lg);
    overflow: auto;
  }

  .wb-settings-panel {
    width: 100%;
    max-width: 720px;
    display: flex;
    flex-direction: column;
    gap: var(--wb-space-md);
  }

  .wb-settings-head {
    display: flex;
    align-items: center;
    gap: var(--wb-space-sm);
  }

  .wb-settings-head-text {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .wb-settings-open-btn,
  .wb-beta-reload-btn,
  .wb-beta-link-btn {
    height: 30px;
    padding: 0 12px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-sm);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
  }

  .wb-beta-reload-btn {
    background: var(--wb-primary);
    border-color: var(--wb-primary);
    color: var(--wb-on-primary);
  }

  .wb-settings-open-btn:hover,
  .wb-beta-link-btn:hover {
    background: var(--wb-surface-container-high);
  }

  .wb-beta-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--wb-space-md);
    padding: var(--wb-space-md);
    border-radius: var(--wb-r-md);
    background: var(--wb-surface-container-low);
    border: 1px solid var(--wb-outline-variant);
  }

  .wb-beta-card-info {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .wb-beta-card-title-row {
    display: flex;
    align-items: center;
    gap: var(--wb-space-xs);
  }

  .wb-beta-card-title {
    font-size: var(--wb-fs-md);
    font-weight: 600;
    color: var(--wb-on-surface);
  }

  .wb-beta-badge {
    padding: 1px 6px;
    border-radius: var(--wb-r-full);
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    font-size: var(--wb-fs-xs);
    font-weight: 600;
  }

  .wb-beta-card-desc {
    margin: 0;
    font-size: var(--wb-fs-sm);
    line-height: 1.5;
    color: var(--wb-on-surface-variant);
  }

  .wb-beta-card-actions {
    display: flex;
    align-items: center;
    gap: var(--wb-space-xs);
    flex-shrink: 0;
  }

  .wb-beta-switch {
    position: relative;
    display: inline-flex;
    align-items: center;
    width: 40px;
    height: 22px;
    cursor: pointer;
  }

  .wb-beta-switch input {
    position: absolute;
    opacity: 0;
    width: 1px;
    height: 1px;
  }

  .wb-beta-switch-track {
    position: relative;
    width: 40px;
    height: 22px;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container-highest);
    border: 1px solid var(--wb-outline-variant);
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-beta-switch-track::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: var(--wb-r-full);
    background: var(--wb-on-surface-variant);
    transition:
      transform var(--wb-dur-state) var(--wb-ease-state),
      background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-beta-switch input:checked + .wb-beta-switch-track {
    background: var(--wb-primary);
    border-color: var(--wb-primary);
  }

  .wb-beta-switch input:checked + .wb-beta-switch-track::after {
    transform: translateX(18px);
    background: var(--wb-on-primary);
  }

  .wb-beta-switch input:focus-visible + .wb-beta-switch-track {
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-right-slot {
    flex-shrink: 0;
    display: flex;
    gap: var(--wb-space-xs);
    min-height: 0;
  }

  /* ---- Bottom Status Bar (3-zone classic layout) ---- */
  .wb-statusbar {
    position: relative;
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
    gap: var(--wb-space-sm);
    min-width: 0;
  }

  .wb-status-center {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    pointer-events: none;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    white-space: nowrap;
  }

  .wb-status-center b {
    font-weight: 600;
    color: var(--wb-on-surface);
  }

  .wb-status-proto {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
  }

  .wb-status-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    line-height: 1;
  }

  .wb-status-btn {
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    padding: 2px 4px;
    border-radius: var(--wb-r-xs);
    cursor: pointer;
  }

  .wb-status-btn:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-status-warn {
    color: var(--wb-warning);
    font-weight: 500;
  }

  .wb-status-update {
    color: var(--wb-primary);
    font-weight: 500;
  }

  .wb-zen .wb-rail,
  .wb-zen .wb-topbar,
  .wb-zen .wb-right-slot,
  .wb-zen .wb-statusbar {
    display: none;
  }

  .wb-status-ssl[data-ssl='0'] {
    opacity: 0.78;
  }

  .wb-status-ssl[data-ssl='1'] {
    color: var(--wb-success);
    font-weight: 500;
  }

  .wb-divider {
    width: 1px;
    height: 11px;
    background: var(--wb-outline-variant);
  }
</style>
