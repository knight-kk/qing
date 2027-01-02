<script lang="ts">
  // M1-Parity #21 Split Request/Response Detail Inspector:
  // - Independent Request & Response segmented tab bars with dynamic auto-show/hide
  // - Custom tab visibility & HTTP header badge config (Popover)
  // - Draggable outer splitter (height when bottom, width when right) + center splitter (Req <-> Resp)
  // - Bottom / Right dual dock layout (Shift+Ctrl+]), Maximize/Restore, Pop-out /detail
  // - Detail LRU Cache (20 flows / 16MB bodies), 120ms switch debounce, neighbor prefetch
  // - Lazy-loaded heavy viewers (JsonTree, HexViewer, PreviewPane, ProtoPane, StreamPane, DiffBar)
  // - >256KB full body load, 256KB Range Hex, force view as text, streaming raw binary save
  // - KvOverlay deep inspection modal
  import { onDestroy, untrack } from 'svelte';
  import {
    buildRawRequest,
    buildRawResponse,
    detectCodeLanguage,
    getHeaderValue,
    parseRequestCookies,
    parseResponseSetCookies,
    resolveFlowBodyTruncated,
    sanitizeDownloadFilename,
    type FlowDetail,
    type HeaderPair,
  } from '../../lib/flow-detail';
  import type { FlowSummary } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import { showContextMenu, type ContextMenuItem } from '../../lib/ui/context-menu-types';
  import Icon from '../../lib/ui/Icon.svelte';
  import KvOverlay, { type KvFormat } from '../../lib/ui/KvOverlay.svelte';
  import Popover from '../../lib/ui/Popover.svelte';
  import { createSplitterHandlers } from '../../lib/ui/splitter';
  import { toast, toastError } from '../../lib/ui/toast';
  import {
    DetailPrefetcher,
    SwitchDebouncer,
    sharedDetailCache,
  } from '../detail/detail-cache';
  import {
    DEFAULT_DETAIL_TAB_PREFS,
    detectPreviewKind,
    detectProtoMode,
    getSubViewCategory,
    getSubViewsForTab,
    getVisibleSideTabs,
    type DetailSubViewId,
    type DetailTabPrefs,
    type SideTabId,
  } from '../detail/detail-tabs';
  import DetailCookiesPane from '../detail/DetailCookiesPane.svelte';
  import DetailHeadersPane from '../detail/DetailHeadersPane.svelte';
  import DetailInterceptorPane from '../detail/DetailInterceptorPane.svelte';
  import DetailNoticesPane from '../detail/DetailNoticesPane.svelte';
  import DetailOverviewPane from '../detail/DetailOverviewPane.svelte';
  import DetailStructuredPane from '../detail/DetailStructuredPane.svelte';
  import { parseQueryString } from '../detail/form-multipart';
  import CodeViewer from './CodeViewer.svelte';
  import {
    DEFAULT_BODY_PREVIEW_BYTES,
    fetchDecodedBody,
    fetchDecodedBodyFull,
    fetchFlowDetail,
    streamSaveBody,
  } from './detail-api';
  import { formatBytes, formatDuration, methodTone, statusTone } from './format';

  export type DetailDockMode = 'bottom' | 'right';

  const HEIGHT_STORAGE_KEY = 'qing.wb.detailHeight';
  const WIDTH_STORAGE_KEY = 'qing.wb.detailWidth';
  const SPLIT_STORAGE_KEY = 'qing.wb.detailSplitPct';
  const DOCK_STORAGE_KEY = 'qing.wb.detailDock';
  const TAB_PREFS_STORAGE_KEY = 'qing.wb.detailTabPrefs';
  const REQ_TAB_PREF_KEY = 'qing.wb.reqTabPref';
  const RESP_TAB_PREF_KEY = 'qing.wb.respTabPref';
  const REQ_SUBVIEW_PREFS_KEY = 'qing.wb.reqSubViewPrefs';
  const RESP_SUBVIEW_PREFS_KEY = 'qing.wb.respSubViewPrefs';

  const DEFAULT_HEIGHT = 320;
  const MIN_HEIGHT = 160;
  const DEFAULT_WIDTH = 560;
  const MIN_WIDTH = 340;

  interface Props {
    flow: FlowSummary;
    onClose?: () => void;
    dockMode?: DetailDockMode;
    maximized?: boolean;
    standalone?: boolean;
    neighborFlowIds?: readonly string[];
    currentFlowIndex?: number;
    appMeta?: Record<string, string>;
    appMetaRev?: number;
    onDockChange?: (dock: DetailDockMode) => void;
    onMaximizeChange?: (max: boolean) => void;
    onPopout?: (flowId: string, flow: FlowDetail) => void;
    onJumpTool?: (toolId: string, ctx?: Record<string, unknown>) => void;
  }

  let {
    flow,
    onClose,
    dockMode = $bindable<DetailDockMode>(loadInitialDock()),
    maximized = $bindable(false),
    standalone = false,
    neighborFlowIds = [],
    currentFlowIndex = -1,
    appMeta = {},
    appMetaRev = 0,
    onDockChange,
    onMaximizeChange,
    onPopout,
    onJumpTool,
  }: Props = $props();

  // ---- Lazy Heavy Viewer Loaders (memoized so {#await} never remounts viewers; clear on failure) ----
  let jsonTreePromise: Promise<typeof import('../detail/DetailJsonTree.svelte').default> | null = null;
  let hexViewerPromise: Promise<typeof import('../detail/DetailHexViewer.svelte').default> | null = null;
  let previewPanePromise: Promise<typeof import('../detail/DetailPreviewPane.svelte').default> | null = null;
  let protoPanePromise: Promise<typeof import('../detail/DetailProtoPane.svelte').default> | null = null;
  let streamPanePromise: Promise<typeof import('../detail/DetailStreamPane.svelte').default> | null = null;
  let diffBarPromise: Promise<typeof import('../detail/DetailDiffBar.svelte').default> | null = null;
  const loadJsonTree = () =>
    (jsonTreePromise ??= import('../detail/DetailJsonTree.svelte')
      .then((m) => m.default)
      .catch((err) => { jsonTreePromise = null; throw err; }));
  const loadHexViewer = () =>
    (hexViewerPromise ??= import('../detail/DetailHexViewer.svelte')
      .then((m) => m.default)
      .catch((err) => { hexViewerPromise = null; throw err; }));
  const loadPreviewPane = () =>
    (previewPanePromise ??= import('../detail/DetailPreviewPane.svelte')
      .then((m) => m.default)
      .catch((err) => { previewPanePromise = null; throw err; }));
  const loadProtoPane = () =>
    (protoPanePromise ??= import('../detail/DetailProtoPane.svelte')
      .then((m) => m.default)
      .catch((err) => { protoPanePromise = null; throw err; }));
  const loadStreamPane = () =>
    (streamPanePromise ??= import('../detail/DetailStreamPane.svelte')
      .then((m) => m.default)
      .catch((err) => { streamPanePromise = null; throw err; }));
  const loadDiffBar = () =>
    (diffBarPromise ??= import('../detail/DetailDiffBar.svelte')
      .then((m) => m.default)
      .catch((err) => { diffBarPromise = null; throw err; }));

  // ---- Storage helpers ----
  function loadInitialHeight(): number {
    try {
      const saved = Number(localStorage.getItem(HEIGHT_STORAGE_KEY));
      if (Number.isFinite(saved) && saved >= MIN_HEIGHT) return Math.round(saved);
    } catch { /* ignore */ }
    return DEFAULT_HEIGHT;
  }

  function loadInitialWidth(): number {
    try {
      const saved = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
      if (Number.isFinite(saved) && saved >= MIN_WIDTH) return Math.round(saved);
    } catch { /* ignore */ }
    return DEFAULT_WIDTH;
  }

  function loadInitialSplit(): number {
    try {
      const saved = Number(localStorage.getItem(SPLIT_STORAGE_KEY));
      if (Number.isFinite(saved) && saved >= 20 && saved <= 80) return saved;
    } catch { /* ignore */ }
    return 50;
  }

  function loadInitialDock(): DetailDockMode {
    try {
      const saved = localStorage.getItem(DOCK_STORAGE_KEY);
      if (saved === 'right' || saved === 'bottom') return saved;
    } catch { /* ignore */ }
    return 'bottom';
  }

  function loadTabPrefs(): DetailTabPrefs {
    try {
      const raw = localStorage.getItem(TAB_PREFS_STORAGE_KEY);
      if (!raw) return { ...DEFAULT_DETAIL_TAB_PREFS };
      const parsed = JSON.parse(raw) as Partial<DetailTabPrefs>;
      return {
        hiddenTabs: Array.isArray(parsed.hiddenTabs) ? parsed.hiddenTabs : [],
        alwaysShowHex: parsed.alwaysShowHex !== false,
        headerBadgeNames: Array.isArray(parsed.headerBadgeNames)
          ? parsed.headerBadgeNames
          : [...DEFAULT_DETAIL_TAB_PREFS.headerBadgeNames],
      };
    } catch {
      return { ...DEFAULT_DETAIL_TAB_PREFS };
    }
  }

  function loadTabPref(key: string, fallback: SideTabId): SideTabId {
    try {
      const raw = localStorage.getItem(key);
      if (raw && raw !== 'timing') return raw as SideTabId;
    } catch { /* ignore */ }
    return fallback;
  }

  function loadSubViewPrefs(key: string): Record<string, DetailSubViewId> {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, DetailSubViewId>;
      }
    } catch { /* ignore */ }
    return {};
  }

  function persistString(key: string, val: string): void {
    try {
      localStorage.setItem(key, val);
    } catch { /* ignore */ }
  }

  function persistNumber(key: string, val: number): void {
    try {
      localStorage.setItem(key, String(Math.round(val)));
    } catch { /* ignore */ }
  }

  // ---- Layout & Splitter State ----
  let inspectorEl = $state<HTMLElement | null>(null);
  let heightPx = $state<number>(loadInitialHeight());
  let widthPx = $state<number>(loadInitialWidth());
  let maxHeightPx = $state<number>(560);
  let maxWidthPx = $state<number>(900);
  let splitPct = $state<number>(loadInitialSplit());
  let draggingOuter = $state(false);
  let draggingCenter = $state(false);

  // ---- Tab & Prefs State ----
  let reqTabPref = $state<SideTabId>(loadTabPref(REQ_TAB_PREF_KEY, 'overview'));
  let respTabPref = $state<SideTabId>(loadTabPref(RESP_TAB_PREF_KEY, 'body'));
  let reqSubViewPrefs = $state<Record<string, DetailSubViewId>>(loadSubViewPrefs(REQ_SUBVIEW_PREFS_KEY));
  let respSubViewPrefs = $state<Record<string, DetailSubViewId>>(loadSubViewPrefs(RESP_SUBVIEW_PREFS_KEY));
  let reqTab = $state<SideTabId>('overview');
  let respTab = $state<SideTabId>('body');
  let reqSubView = $state<DetailSubViewId>('text');
  let respSubView = $state<DetailSubViewId>('text');
  let lastReqSubKey = '';
  let lastRespSubKey = '';
  let skipReqRestoreOnce = false;
  let skipRespRestoreOnce = false;
  let reqMoreBtnEl: HTMLElement | null = $state(null);
  let respMoreBtnEl: HTMLElement | null = $state(null);
  let tabPrefs = $state<DetailTabPrefs>(loadTabPrefs());
  let prefsOpen = $state(false);
  let prefsAnchorEl: HTMLElement | null = $state(null);
  let badgeInput = $state('');

  let forceReqText = $state(false);
  let forceRespText = $state(false);
  let diffMode = $state<'actual' | 'orig' | 'draft' | 'diff'>('actual');
  let diffOverrideText = $state<string | null>(null);

  // ---- KvOverlay State ----
  let kvOpen = $state(false);
  let kvTitle = $state('');
  let kvValue = $state('');
  let kvIsKey = $state(false);
  let kvFormat = $state<KvFormat>('auto');

  // ---- Flow Data & Bodies ----
  let detail = $state<FlowDetail | null>(null);
  let detailLoading = $state(false);
  let detailError = $state('');

  let reqBodyText = $state('');
  let respBodyText = $state('');
  let reqBodyLoading = $state(false);
  let respBodyLoading = $state(false);
  let reqFullLoading = $state(false);
  let respFullLoading = $state(false);
  let reqBodyError = $state('');
  let respBodyError = $state('');
  let reqBodyTruncated = $state(false);
  let respBodyTruncated = $state(false);
  let reqBodyTotalBytes = $state(0);
  let respBodyTotalBytes = $state(0);

  const debouncer = new SwitchDebouncer(120);
  const prefetcher = new DetailPrefetcher(sharedDetailCache, (id, sig) => fetchFlowDetail(id, sig));
  onDestroy(() => {
    debouncer.cancel();
    prefetcher.cancelAll();
  });

  let effectiveFlow = $derived<FlowDetail>(detail && detail.id === flow.id ? detail : flow);
  let reqHeaders = $derived<HeaderPair[]>(effectiveFlow.reqHeaders ?? []);
  let respHeaders = $derived<HeaderPair[]>(effectiveFlow.respHeaders ?? []);
  let reqCookies = $derived(parseRequestCookies(reqHeaders));
  let respCookies = $derived(parseResponseSetCookies(respHeaders));
  let queryEntries = $derived(parseQueryString(effectiveFlow.url || effectiveFlow.path || ''));
  let noticesCount = $derived(
    (effectiveFlow.error ? 1 : 0) +
      (effectiveFlow.tls?.handshakeError ? 1 : 0) +
      (effectiveFlow.tls?.certWarning ? 1 : 0) +
      (effectiveFlow.notes?.length ?? 0) +
      (effectiveFlow.scriptLogs?.length ?? 0),
  );
  let interceptorCount = $derived(
    (effectiveFlow.interceptorHits?.length ?? 0) > 0
      ? effectiveFlow.interceptorHits!.reduce((sum, h) => sum + (h.count ?? 1), 0)
      : (effectiveFlow.interceptors?.length ?? 0) + (effectiveFlow.gatewayAction ? 1 : 0),
  );

  let reqContentType = $derived(
    getHeaderValue(reqHeaders, 'content-type') || effectiveFlow.reqContentType || '',
  );
  let respContentType = $derived(
    getHeaderValue(respHeaders, 'content-type') || effectiveFlow.respContentType || '',
  );

  let reqLang = $derived(
    forceReqText ? 'text' : detectCodeLanguage(reqContentType, effectiveFlow.path || effectiveFlow.url, reqBodyText),
  );
  let respLang = $derived(
    forceRespText ? 'text' : detectCodeLanguage(respContentType, effectiveFlow.path || effectiveFlow.url, respBodyText),
  );

  let reqPreviewKind = $derived(
    detectPreviewKind(reqContentType, effectiveFlow.path || effectiveFlow.url || '', reqBodyText, reqHeaders, effectiveFlow.statusCode),
  );
  let respPreviewKind = $derived(
    detectPreviewKind(respContentType, effectiveFlow.path || effectiveFlow.url || '', respBodyText, respHeaders, effectiveFlow.statusCode),
  );

  let reqProtoMode = $derived(detectProtoMode(effectiveFlow, 'req', reqContentType, reqBodyText));
  let respProtoMode = $derived(detectProtoMode(effectiveFlow, 'resp', respContentType, respBodyText));

  let rawRequest = $derived(buildRawRequest(effectiveFlow, reqBodyText));
  let rawResponse = $derived(buildRawResponse(effectiveFlow, respBodyText));

  let reqFilename = $derived(`${effectiveFlow.host || 'request'}-${effectiveFlow.id}-req`);
  let respFilename = $derived(`${effectiveFlow.host || 'response'}-${effectiveFlow.id}-resp`);

  let mTone = $derived(methodTone(effectiveFlow.method));
  let sTone = $derived(statusTone(effectiveFlow.statusCode, effectiveFlow.pending));

  let tabOpts = $derived({
    reqContentType,
    respContentType,
    reqBodyText,
    respBodyText,
    prefs: tabPrefs,
    forceText: false,
  });

  let visibleReqTabs = $derived(
    getVisibleSideTabs(effectiveFlow, 'req', { ...tabOpts, forceText: forceReqText }),
  );
  let visibleRespTabs = $derived(
    getVisibleSideTabs(effectiveFlow, 'resp', { ...tabOpts, forceText: forceRespText }),
  );

  let reqSubViews = $derived(
    getSubViewsForTab(effectiveFlow, 'req', reqTab, { ...tabOpts, forceText: forceReqText }),
  );
  let respSubViews = $derived(
    getSubViewsForTab(effectiveFlow, 'resp', respTab, { ...tabOpts, forceText: forceRespText }),
  );

  let reqSubViewCategory = $derived(
    reqTab === 'raw' ? 'raw' : getSubViewCategory(reqSubViews, reqPreviewKind),
  );
  let respSubViewCategory = $derived(
    respTab === 'raw' ? 'raw' : getSubViewCategory(respSubViews, respPreviewKind),
  );

  function subViewLabel(side: 'req' | 'resp', id: DetailSubViewId): string {
    const subViews = side === 'req' ? reqSubViews : respSubViews;
    const primaryTab = side === 'req' ? reqTab : respTab;
    switch (id) {
      case 'json': return 'JSON';
      case 'tree': return t('rr.v_tree');
      case 'text':
        if (primaryTab === 'body' && side === 'resp' && subViews.includes('json')) {
          return t('rr.tab_raw');
        }
        return t('rr.v_text');
      case 'hex': return 'Hex';
      case 'form': return t('rr.v_form');
      case 'multipart': return t('rr.v_multipart');
      case 'preview': {
        const kind = side === 'req' ? reqPreviewKind : respPreviewKind;
        if (kind === 'image' || kind === 'svg') return t('rr.v_image');
        if (kind === 'download') return t('rr.v_download');
        return t('rr.v_preview');
      }
      case 'proto': {
        const m = side === 'req' ? reqProtoMode : respProtoMode;
        if (m === 'proto') return t('rr.v_decoded');
        if (m === 'graphql') return 'GraphQL';
        if (m === 'msgpack') return 'MsgPack';
        if (m === 'cbor') return 'CBOR';
        return 'DNS';
      }
    }
  }

  function sideTabLabel(side: 'req' | 'resp', id: SideTabId): string {
    switch (id) {
      case 'overview': return t('detail.tab_overview');
      case 'headers': {
        const n = side === 'req' ? reqHeaders.length : respHeaders.length;
        return side === 'req' ? t('ds.tab_cnt_headers', { n }) : t('ds.tab_cnt_resp_headers', { n });
      }
      case 'query': return t('ds.tab_cnt_query', { n: queryEntries.length });
      case 'cookies': return side === 'req' ? `Cookie(${reqCookies.length})` : `Set-Cookie(${respCookies.length})`;
      case 'form': return t('rr.v_form');
      case 'multipart': return t('rr.v_multipart');
      case 'body': return side === 'req' ? t('detail.tab_req_body') : t('detail.tab_resp_body');
      case 'json': return 'JSON';
      case 'preview': return t('rr.v_preview');
      case 'proto': {
        const m = side === 'req' ? reqProtoMode : respProtoMode;
        if (m === 'graphql') return 'GraphQL';
        if (m === 'msgpack') return 'MsgPack';
        if (m === 'cbor') return 'CBOR';
        if (m === 'dns') return 'DNS';
        return t('rr.v_decoded');
      }
      case 'hex': return 'Hex';
      case 'raw': return t('detail.tab_raw');
      case 'trailers': {
        const n = (side === 'req' ? effectiveFlow.reqTrailers : effectiveFlow.respTrailers)?.length ?? 0;
        return t('ds.tab_cnt_trailers', { n });
      }
      case 'early-hints':
        return t('ds.tab_cnt_early_hint', { n: effectiveFlow.earlyHints?.length ?? 0 });
      case 'stream': {
        if (effectiveFlow.isWebSocket) return 'WebSocket';
        if (effectiveFlow.isSSE) return 'SSE';
        return 'TCP';
      }
      case 'notices': return t('ds.tab_cnt_alerts', { n: noticesCount });
      case 'interceptor': return t('ds.tab_cnt_itc', { n: interceptorCount });
    }
  }

  function selectReqTab(tid: SideTabId): void {
    reqTab = tid;
    reqTabPref = tid;
    persistString(REQ_TAB_PREF_KEY, tid);
  }

  function selectRespTab(tid: SideTabId): void {
    respTab = tid;
    respTabPref = tid;
    persistString(RESP_TAB_PREF_KEY, tid);
  }

  function selectReqSubView(sv: DetailSubViewId): void {
    reqSubView = sv;
    const cat = reqSubViewCategory;
    reqSubViewPrefs = { ...reqSubViewPrefs, [cat]: sv };
    persistString(REQ_SUBVIEW_PREFS_KEY, JSON.stringify(reqSubViewPrefs));
  }

  function selectRespSubView(sv: DetailSubViewId): void {
    respSubView = sv;
    const cat = respSubViewCategory;
    respSubViewPrefs = { ...respSubViewPrefs, [cat]: sv };
    persistString(RESP_SUBVIEW_PREFS_KEY, JSON.stringify(respSubViewPrefs));
  }

  function resolveTabsForFlow(targetFlow: FlowDetail): void {
    const reqHdrs = targetFlow.reqHeaders ?? [];
    const respHdrs = targetFlow.respHeaders ?? [];
    const opts = {
      reqContentType: getHeaderValue(reqHdrs, 'content-type') || targetFlow.reqContentType || '',
      respContentType: getHeaderValue(respHdrs, 'content-type') || targetFlow.respContentType || '',
      reqBodyText: targetFlow.reqBody ?? '',
      respBodyText: targetFlow.respBody ?? '',
      prefs: tabPrefs,
      forceText: false,
    };
    const nextReqTabs = getVisibleSideTabs(targetFlow, 'req', opts);
    const nextRespTabs = getVisibleSideTabs(targetFlow, 'resp', opts);
    const hasRespBody = (targetFlow.respBodySize ?? targetFlow.respSize ?? 0) > 0;
    reqTab = nextReqTabs.includes(reqTabPref) ? reqTabPref : 'overview';
    respTab = nextRespTabs.includes(respTabPref) ? respTabPref : hasRespBody ? 'body' : 'raw';
  }

  function openDetailMoreMenu(x: number, y: number, anchorEl: HTMLElement | null): void {
    const items: ContextMenuItem[] = [];
    if (!standalone) {
      items.push(
        {
          id: 'det-dock-toggle',
          testId: 'wb-detail-dock-toggle',
          label: dockMode === 'bottom' ? t('menu.view.layout_h') : t('menu.view.layout_v'),
          shortcut: 'Shift+Ctrl+]',
          action: () => toggleDock(),
        },
        {
          id: 'det-maximize',
          testId: 'wb-detail-maximize',
          label: maximized ? t('win.restore') : t('win.maximize'),
          action: () => toggleMaximize(),
        },
        {
          id: 'det-popout',
          testId: 'wb-detail-popout',
          label: t('detail.popout'),
          action: () => handlePopout(),
        },
        { kind: 'separator' },
      );
    }
    items.push({
      id: 'det-tab-prefs',
      testId: 'wb-detail-tab-prefs',
      label: t('detail.tab_prefs'),
      action: () => {
        prefsAnchorEl = anchorEl ?? respMoreBtnEl ?? reqMoreBtnEl;
        prefsOpen = true;
      },
    });
    showContextMenu(x, y, items, { minWidth: 196, ariaLabel: t('detail.more_tip') });
  }

  function handleMoreBtnClick(side: 'req' | 'resp', e: MouseEvent): void {
    e.stopPropagation();
    const el = (e.currentTarget as HTMLElement) || (side === 'req' ? reqMoreBtnEl : respMoreBtnEl);
    const rect = el.getBoundingClientRect();
    openDetailMoreMenu(Math.max(8, rect.right - 196), rect.bottom + 4, el);
  }

  function handleCardHeaderCtxMenu(side: 'req' | 'resp', e: MouseEvent): void {
    e.preventDefault();
    const anchor = side === 'req' ? reqMoreBtnEl : respMoreBtnEl;
    openDetailMoreMenu(e.clientX, e.clientY, anchor);
  }

  // ---- Load flow detail + bodies via DetailCache + 120ms SwitchDebouncer ----
  $effect(() => {
    const flowId = flow.id;
    const expectedRev = Number((flow as { respRev?: number }).respRev ?? 0);
    const ctrl = new AbortController();

    forceReqText = false;
    forceRespText = false;
    lastReqSubKey = '';
    lastRespSubKey = '';
    diffMode = 'actual';
    diffOverrideText = null;
    reqBodyError = '';
    respBodyError = '';

    const cachedDetail = sharedDetailCache.getDetail(flowId, expectedRev);
    if (cachedDetail) {
      detail = cachedDetail;
      detailLoading = false;
      detailError = '';
      untrack(() => resolveTabsForFlow(cachedDetail));
      hydrateFromDetail(cachedDetail, expectedRev, ctrl.signal);
    } else {
      detail = null;
      detailLoading = true;
      detailError = '';
      reqBodyText = '';
      respBodyText = '';
      reqBodyLoading = false;
      respBodyLoading = false;
      reqBodyTruncated = false;
      respBodyTruncated = false;
      reqBodyTotalBytes = 0;
      respBodyTotalBytes = 0;
      untrack(() => resolveTabsForFlow(flow));

      debouncer.schedule(() => {
        if (ctrl.signal.aborted) return;
        void fetchFlowDetail(flowId, ctrl.signal)
          .then((loaded) => {
            if (ctrl.signal.aborted) return;
            sharedDetailCache.setDetail(loaded);
            detail = loaded;
            detailLoading = false;
            untrack(() => resolveTabsForFlow(loaded));
            hydrateFromDetail(loaded, expectedRev, ctrl.signal);
          })
          .catch((err) => {
            if (ctrl.signal.aborted) return;
            detailError = err instanceof Error ? err.message : String(err);
            detailLoading = false;
          });
      });
    }

    if (neighborFlowIds.length > 0 && currentFlowIndex >= 0) {
      untrack(() => prefetcher.prefetchNeighbors(neighborFlowIds, currentFlowIndex, 1));
    }

    return () => {
      ctrl.abort();
      debouncer.cancel();
    };
  });

  function hydrateFromDetail(loaded: FlowDetail, rev: number, signal: AbortSignal): void {
    reqBodyText = loaded.reqBody ?? '';
    respBodyText = loaded.respBody ?? '';
    reqBodyTruncated = resolveFlowBodyTruncated({
      flowTruncated: loaded.reqTruncated,
      hasBodyFile: Boolean(loaded.reqBodyFile),
      bodyFileCapped: loaded.reqBodyFileCapped,
    });
    respBodyTruncated = resolveFlowBodyTruncated({
      flowTruncated: loaded.respTruncated,
      hasBodyFile: Boolean(loaded.respBodyFile),
      bodyFileCapped: loaded.respBodyFileCapped,
    });
    reqBodyTotalBytes = loaded.reqBodySize ?? 0;
    respBodyTotalBytes = loaded.respBodySize ?? 0;

    if (loaded.reqBodyLite) {
      const cachedReq =
        sharedDetailCache.getBody(loaded.id, 'req', 'full', rev) ??
        sharedDetailCache.getBody(loaded.id, 'req', 'preview', rev);
      if (cachedReq) {
        reqBodyText = cachedReq.text;
        reqBodyTruncated = resolveFlowBodyTruncated({
          flowTruncated: loaded.reqTruncated,
          hasBodyFile: Boolean(loaded.reqBodyFile),
          bodyFileCapped: loaded.reqBodyFileCapped,
          previewMeta: cachedReq,
        });
        if (cachedReq.totalBytes > 0) reqBodyTotalBytes = cachedReq.totalBytes;
      } else {
        reqBodyLoading = true;
        void fetchDecodedBody(loaded.id, 'req', DEFAULT_BODY_PREVIEW_BYTES, signal)
          .then((b) => {
            if (signal.aborted) return;
            sharedDetailCache.setBody(loaded.id, 'req', 'preview', { ...b, respRev: rev });
            reqBodyText = b.text;
            reqBodyTruncated = resolveFlowBodyTruncated({
              flowTruncated: loaded.reqTruncated,
              hasBodyFile: Boolean(loaded.reqBodyFile),
              bodyFileCapped: loaded.reqBodyFileCapped,
              previewMeta: b,
            });
            if (b.totalBytes > 0) reqBodyTotalBytes = b.totalBytes;
            reqBodyLoading = false;
          })
          .catch((err) => {
            if (signal.aborted) return;
            reqBodyError = err instanceof Error ? err.message : String(err);
            reqBodyLoading = false;
          });
      }
    }

    if (loaded.respBodyLite) {
      const cachedResp =
        sharedDetailCache.getBody(loaded.id, 'resp', 'full', rev) ??
        sharedDetailCache.getBody(loaded.id, 'resp', 'preview', rev);
      if (cachedResp) {
        respBodyText = cachedResp.text;
        respBodyTruncated = resolveFlowBodyTruncated({
          flowTruncated: loaded.respTruncated,
          hasBodyFile: Boolean(loaded.respBodyFile),
          bodyFileCapped: loaded.respBodyFileCapped,
          previewMeta: cachedResp,
        });
        if (cachedResp.totalBytes > 0) respBodyTotalBytes = cachedResp.totalBytes;
      } else {
        respBodyLoading = true;
        void fetchDecodedBody(loaded.id, 'resp', DEFAULT_BODY_PREVIEW_BYTES, signal)
          .then((b) => {
            if (signal.aborted) return;
            sharedDetailCache.setBody(loaded.id, 'resp', 'preview', { ...b, respRev: rev });
            respBodyText = b.text;
            respBodyTruncated = resolveFlowBodyTruncated({
              flowTruncated: loaded.respTruncated,
              hasBodyFile: Boolean(loaded.respBodyFile),
              bodyFileCapped: loaded.respBodyFileCapped,
              previewMeta: b,
            });
            if (b.totalBytes > 0) respBodyTotalBytes = b.totalBytes;
            respBodyLoading = false;
          })
          .catch((err) => {
            if (signal.aborted) return;
            respBodyError = err instanceof Error ? err.message : String(err);
            respBodyLoading = false;
          });
      }
    }
  }

  // Ensure active side tabs & sub-views remain valid when visible sets change
  $effect(() => {
    if (!visibleReqTabs.includes(reqTab)) reqTab = visibleReqTabs[0] ?? 'overview';
  });
  $effect(() => {
    if (!visibleRespTabs.includes(respTab)) respTab = visibleRespTabs[0] ?? 'raw';
  });
  $effect(() => {
    const subs = reqSubViews;
    const cat = reqSubViewCategory;
    const key = `${flow.id}|${reqTab}|${cat}|${subs.join(',')}`;
    if (subs.length === 0) {
      lastReqSubKey = '';
      return;
    }
    const current = untrack(() => reqSubView);
    if (key !== lastReqSubKey || !subs.includes(current)) {
      lastReqSubKey = key;
      if (skipReqRestoreOnce && subs.includes(current)) {
        skipReqRestoreOnce = false;
        return;
      }
      skipReqRestoreOnce = false;
      const saved = untrack(() => reqSubViewPrefs[cat]);
      reqSubView = saved && subs.includes(saved) ? saved : subs[0];
    }
  });
  $effect(() => {
    const subs = respSubViews;
    const cat = respSubViewCategory;
    const key = `${flow.id}|${respTab}|${cat}|${subs.join(',')}`;
    if (subs.length === 0) {
      lastRespSubKey = '';
      return;
    }
    const current = untrack(() => respSubView);
    if (key !== lastRespSubKey || !subs.includes(current)) {
      lastRespSubKey = key;
      if (skipRespRestoreOnce && subs.includes(current)) {
        skipRespRestoreOnce = false;
        return;
      }
      skipRespRestoreOnce = false;
      const saved = untrack(() => respSubViewPrefs[cat]);
      respSubView = saved && subs.includes(saved) ? saved : subs[0];
    }
  });

  // ---- >256KB Full Body Load & Streaming Save ----
  async function loadFullBody(side: 'req' | 'resp'): Promise<void> {
    if (side === 'req') reqFullLoading = true;
    else respFullLoading = true;
    try {
      const res = await fetchDecodedBodyFull(effectiveFlow.id, side);
      const rev = Number(effectiveFlow.respRev ?? 0);
      sharedDetailCache.setBody(effectiveFlow.id, side, 'full', { ...res, respRev: rev });
      if (side === 'req') {
        reqBodyText = res.text;
        reqBodyTruncated = resolveFlowBodyTruncated({
          flowTruncated: effectiveFlow.reqTruncated,
          hasBodyFile: Boolean(effectiveFlow.reqBodyFile),
          bodyFileCapped: effectiveFlow.reqBodyFileCapped,
          previewMeta: res,
        });
        if (res.totalBytes > 0) reqBodyTotalBytes = res.totalBytes;
      } else {
        respBodyText = res.text;
        respBodyTruncated = resolveFlowBodyTruncated({
          flowTruncated: effectiveFlow.respTruncated,
          hasBodyFile: Boolean(effectiveFlow.respBodyFile),
          bodyFileCapped: effectiveFlow.respBodyFileCapped,
          previewMeta: res,
        });
        if (res.totalBytes > 0) respBodyTotalBytes = res.totalBytes;
      }
    } catch (err) {
      toastError(err);
    } finally {
      if (side === 'req') reqFullLoading = false;
      else respFullLoading = false;
    }
  }

  async function saveRawBinary(side: 'req' | 'resp'): Promise<void> {
    try {
      const stem = side === 'req' ? reqFilename : respFilename;
      const name = sanitizeDownloadFilename(stem, 'bin', false);
      await streamSaveBody(effectiveFlow.id, side, name, { decoded: false });
    } catch (err) {
      toastError(err);
    }
  }

  // ---- Splitters & Bounds ----
  function maxHeightForContainer(): number {
    const parent = inspectorEl?.parentElement?.parentElement;
    if (parent && parent.clientHeight > 0) {
      return Math.max(MIN_HEIGHT, Math.round(parent.clientHeight * 0.72));
    }
    return 560;
  }

  function maxWidthForContainer(): number {
    const parent = inspectorEl?.parentElement?.parentElement ?? inspectorEl?.parentElement;
    if (parent && parent.clientWidth > 0) {
      return Math.max(MIN_WIDTH, Math.round(parent.clientWidth * 0.72));
    }
    return 900;
  }

  function clampHeight(px: number): number {
    return Math.min(maxHeightForContainer(), Math.max(MIN_HEIGHT, Math.round(px)));
  }

  function clampWidth(px: number): number {
    return Math.min(maxWidthForContainer(), Math.max(MIN_WIDTH, Math.round(px)));
  }

  $effect(() => {
    const parent = inspectorEl?.parentElement?.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') return;
    const syncMax = (): void => {
      const mh = maxHeightForContainer();
      const mw = maxWidthForContainer();
      maxHeightPx = mh;
      maxWidthPx = mw;
      untrack(() => {
        if (heightPx > mh) heightPx = mh;
        if (widthPx > mw) widthPx = mw;
      });
    };
    syncMax();
    const ro = new ResizeObserver(syncMax);
    ro.observe(parent);
    return () => ro.disconnect();
  });

  const bottomSplitter = createSplitterHandlers({
    axis: 'y',
    direction: -1,
    getSize: () => heightPx,
    setSize: (next) => (heightPx = next),
    clamp: clampHeight,
    onActiveChange: (active) => (draggingOuter = active),
    onCommit: (px) => persistNumber(HEIGHT_STORAGE_KEY, px),
  });

  const rightSplitter = createSplitterHandlers({
    axis: 'x',
    direction: -1,
    getSize: () => widthPx,
    setSize: (next) => (widthPx = next),
    clamp: clampWidth,
    onActiveChange: (active) => (draggingOuter = active),
    onCommit: (px) => persistNumber(WIDTH_STORAGE_KEY, px),
  });

  const centerSplitterX = createSplitterHandlers({
    axis: 'x',
    direction: 1,
    getSize: () => {
      const w = inspectorEl?.clientWidth || 800;
      return (splitPct / 100) * w;
    },
    setSize: (px) => {
      const w = inspectorEl?.clientWidth || 800;
      const pct = Math.min(80, Math.max(20, (px / w) * 100));
      splitPct = Math.round(pct * 10) / 10;
    },
    clamp: (px) => {
      const w = inspectorEl?.clientWidth || 800;
      return Math.min(w * 0.8, Math.max(w * 0.2, px));
    },
    onActiveChange: (active) => (draggingCenter = active),
    onCommit: () => persistNumber(SPLIT_STORAGE_KEY, splitPct),
  });

  const centerSplitterY = createSplitterHandlers({
    axis: 'y',
    direction: 1,
    getSize: () => {
      const h = inspectorEl?.clientHeight || 600;
      return (splitPct / 100) * h;
    },
    setSize: (px) => {
      const h = inspectorEl?.clientHeight || 600;
      const pct = Math.min(80, Math.max(20, (px / h) * 100));
      splitPct = Math.round(pct * 10) / 10;
    },
    clamp: (px) => {
      const h = inspectorEl?.clientHeight || 600;
      return Math.min(h * 0.8, Math.max(h * 0.2, px));
    },
    onActiveChange: (active) => (draggingCenter = active),
    onCommit: () => persistNumber(SPLIT_STORAGE_KEY, splitPct),
  });

  function onOuterSplitterDoubleClick(): void {
    if (dockMode === 'right') {
      widthPx = clampWidth(DEFAULT_WIDTH);
      persistNumber(WIDTH_STORAGE_KEY, widthPx);
    } else {
      heightPx = clampHeight(DEFAULT_HEIGHT);
      persistNumber(HEIGHT_STORAGE_KEY, heightPx);
    }
  }

  // ---- Dock / Maximize / Popout / Shortcut Shift+Ctrl+] ----
  function toggleDock(): void {
    const next: DetailDockMode = dockMode === 'bottom' ? 'right' : 'bottom';
    dockMode = next;
    try { localStorage.setItem(DOCK_STORAGE_KEY, next); } catch { /* ignore */ }
    onDockChange?.(next);
  }

  function toggleMaximize(): void {
    maximized = !maximized;
    onMaximizeChange?.(maximized);
  }

  function handlePopout(): void {
    try {
      localStorage.setItem(
        'qing.detail.flowRef',
        JSON.stringify({ id: effectiveFlow.id, flow: effectiveFlow }),
      );
    } catch { /* ignore */ }
    if (onPopout) {
      onPopout(effectiveFlow.id, effectiveFlow);
      return;
    }
    const win = window as unknown as {
      openTool?: (id: string, opts?: Record<string, unknown>) => void;
    };
    if (typeof win.openTool === 'function') {
      win.openTool('detail', { flowId: effectiveFlow.id });
      return;
    }
    const opened = window.open(`/detail?id=${encodeURIComponent(effectiveFlow.id)}`, '_blank', 'noopener');
    if (!opened) {
      toast(t('detail.window_unsupported'));
    }
  }

  $effect(() => {
    if (standalone) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === ']' || e.code === 'BracketRight')) {
        e.preventDefault();
        toggleDock();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---- Tab Prefs Persistence ----
  function savePrefs(next: DetailTabPrefs): void {
    tabPrefs = next;
    try {
      localStorage.setItem(TAB_PREFS_STORAGE_KEY, JSON.stringify(next));
    } catch { /* ignore */ }
  }

  function toggleHiddenTab(id: string): void {
    const next = tabPrefs.hiddenTabs.includes(id)
      ? tabPrefs.hiddenTabs.filter((x) => x !== id)
      : [...tabPrefs.hiddenTabs, id];
    savePrefs({ ...tabPrefs, hiddenTabs: next });
  }

  function addHeaderBadge(): void {
    const name = badgeInput.trim().toLowerCase();
    if (!name) return;
    if (!tabPrefs.headerBadgeNames.includes(name)) {
      savePrefs({ ...tabPrefs, headerBadgeNames: [...tabPrefs.headerBadgeNames, name] });
    }
    badgeInput = '';
  }

  function openKv(title: string, value: string, isKey = false, format: KvFormat = 'auto'): void {
    kvTitle = title;
    kvValue = value;
    kvIsKey = isKey;
    kvFormat = format;
    kvOpen = true;
  }

  function configuredHeaderBadges(headers: readonly HeaderPair[]): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    for (const name of tabPrefs.headerBadgeNames) {
      const val = getHeaderValue(headers, name);
      if (val) out.push([name, val]);
    }
    return out;
  }

  let activeOuterHandlers = $derived(dockMode === 'right' ? rightSplitter : bottomSplitter);
  let activeCenterHandlers = $derived(
    dockMode === 'right' && !maximized && !standalone ? centerSplitterY : centerSplitterX,
  );
  let isVerticalStack = $derived(dockMode === 'right' && !maximized && !standalone);
  let splitStyle = $derived(
    isVerticalStack
      ? `grid-template-rows: minmax(120px, ${splitPct}%) 8px minmax(120px, 1fr);`
      : `grid-template-columns: minmax(180px, ${splitPct}%) 8px minmax(180px, 1fr);`,
  );
  let respEffectiveBodyText = $derived(diffOverrideText !== null ? diffOverrideText : respBodyText);
  let reqHeaderBadges = $derived(configuredHeaderBadges(reqHeaders));
  let respHeaderBadges = $derived(configuredHeaderBadges(respHeaders));
</script>

{#snippet reqSubViewSeg()}
  {#if reqSubViews.length > 1}
    <div class="wb-sub-seg" role="tablist" aria-label={t('col.req')}>
      {#each reqSubViews as sv (sv)}
        <button
          type="button"
          role="tab"
          aria-selected={reqSubView === sv}
          class="wb-sub-pill"
          class:wb-sub-pill-on={reqSubView === sv}
          data-testid={`wb-req-subtab-${sv}`}
          onclick={() => selectReqSubView(sv)}
        >
          {subViewLabel('req', sv)}
        </button>
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet respSubViewSeg()}
  {#if respSubViews.length > 1}
    <div class="wb-sub-seg" role="tablist" aria-label={t('col.resp')}>
      {#each respSubViews as sv (sv)}
        <button
          type="button"
          role="tab"
          aria-selected={respSubView === sv}
          class="wb-sub-pill"
          class:wb-sub-pill-on={respSubView === sv}
          data-testid={`wb-resp-subtab-${sv}`}
          onclick={() => selectRespSubView(sv)}
        >
          {subViewLabel('resp', sv)}
        </button>
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet reqBadges()}
  <div class="wb-det-badges">
    <span class={`wb-det-badge wb-method-${mTone} wb-mono`}>{effectiveFlow.method}</span>
    <span class="wb-det-badge wb-det-badge-meta wb-mono wb-tabular">
      {formatBytes(effectiveFlow.reqBodySize ?? effectiveFlow.reqSize)}
    </span>
    {#each reqHeaderBadges as [hk, hv] (hk)}
      <span class="wb-det-badge wb-det-badge-hdr wb-mono" data-tip={`${hk}: ${hv}`}>
        {hk}:{hv.slice(0, 18)}
      </span>
    {/each}
  </div>
{/snippet}

{#snippet respBadges()}
  <div class="wb-det-badges">
    <span class="wb-det-badge wb-det-badge-proto wb-mono">{(effectiveFlow.protocol || 'HTTP/1.1').toLowerCase()}</span>
    <span class={`wb-det-badge wb-status-${sTone} wb-mono wb-tabular`}>
      {effectiveFlow.pending || effectiveFlow.statusCode === 0 ? '…' : effectiveFlow.statusCode}
    </span>
    {#if effectiveFlow.isGrpc && effectiveFlow.grpcStatus !== undefined}
      <span class="wb-det-badge wb-det-badge-grpc wb-mono" data-testid="wb-detail-grpc-badge">
        gRPC {effectiveFlow.grpcStatus}
      </span>
    {/if}
    <span class="wb-det-badge wb-det-badge-meta wb-mono wb-tabular">
      {formatDuration(effectiveFlow.durationMs, effectiveFlow.pending)}
    </span>
    <span class="wb-det-badge wb-det-badge-meta wb-mono wb-tabular">
      {formatBytes(effectiveFlow.respBodySize ?? effectiveFlow.respSize)}
    </span>
    {#each respHeaderBadges as [hk, hv] (hk)}
      <span class="wb-det-badge wb-det-badge-hdr wb-mono" data-tip={`${hk}: ${hv}`}>
        {hk}:{hv.slice(0, 18)}
      </span>
    {/each}
  </div>
{/snippet}

<section
  class="wb-det"
  class:wb-det-right={dockMode === 'right' && !maximized && !standalone}
  class:wb-det-max={maximized || standalone}
  style={maximized || standalone ? undefined : dockMode === 'right' ? `width: ${widthPx}px` : `height: ${heightPx}px`}
  bind:this={inspectorEl}
  data-testid="wb-detail-inspector"
  data-flow-id={flow.id}
  data-active-tab={`${reqTab}|${respTab}`}
  data-dock={dockMode}
  data-maximized={maximized ? '1' : '0'}
  data-height={heightPx}
  data-width={widthPx}
  aria-label={t('win.title.detailwin')}
>
  {#if !maximized && !standalone}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="wb-det-splitter"
      class:wb-det-splitter-v={dockMode === 'right'}
      class:wb-det-splitter-active={draggingOuter}
      data-testid="wb-detail-splitter"
      role="separator"
      aria-orientation={dockMode === 'right' ? 'vertical' : 'horizontal'}
      aria-label={dockMode === 'right' ? t('df.kv_resize_w_tip') : t('df.kv_resize_h_tip')}
      aria-valuemin={dockMode === 'right' ? MIN_WIDTH : MIN_HEIGHT}
      aria-valuemax={dockMode === 'right' ? maxWidthPx : maxHeightPx}
      aria-valuenow={dockMode === 'right' ? widthPx : heightPx}
      tabindex="0"
      data-tip={dockMode === 'right' ? t('df.kv_resize_w_tip') : t('df.kv_resize_h_tip')}
      data-tip-always="1"
      onpointerdown={activeOuterHandlers.onpointerdown}
      onpointermove={activeOuterHandlers.onpointermove}
      onpointerup={activeOuterHandlers.onpointerup}
      onpointercancel={activeOuterHandlers.onpointercancel}
      onkeydown={activeOuterHandlers.onkeydown}
      ondblclick={onOuterSplitterDoubleClick}
    >
      <span class="wb-det-grip" aria-hidden="true"></span>
    </div>
  {/if}

  <div class="wb-det-inner">
    {#if detailError}
      <div class="wb-det-error wb-det-card" data-testid="wb-detail-error">
        {t('ds.load_fail', { msg: detailError })}
      </div>
    {:else}
      <div
        class="wb-det-split"
        class:wb-det-split-v={isVerticalStack}
        style={splitStyle}
        data-testid="wb-detail-split"
      >
        <!-- LEFT / TOP: REQUEST FLOATING CARD -->
        <div class="wb-det-pane" data-testid="wb-detail-pane-req">
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="wb-card-head"
            oncontextmenu={(e) => handleCardHeaderCtxMenu('req', e)}
          >
            <div class="wb-card-tabs" role="tablist" aria-label={t('col.req')}>
              {#each visibleReqTabs as tid (tid)}
                <button
                  type="button"
                  role="tab"
                  aria-selected={reqTab === tid}
                  class="wb-card-tab"
                  class:wb-card-tab-on={reqTab === tid}
                  data-testid={`wb-req-tab-${tid}`}
                  onclick={() => selectReqTab(tid)}
                >
                  {sideTabLabel('req', tid)}
                </button>
              {/each}
            </div>
            <div class="wb-card-right">
              {@render reqBadges()}
              <button
                type="button"
                class="wb-det-hbtn"
                bind:this={reqMoreBtnEl}
                data-testid="wb-detail-req-more"
                data-tip={t('detail.more_tip')}
                aria-label={t('detail.more_tip')}
                onclick={(e) => handleMoreBtnClick('req', e)}
              >
                <Icon name="ic_action_more" />
              </button>
            </div>
          </div>

          <div
            class="wb-det-pane-body"
            class:wb-det-scroll={reqTab === 'overview'}
          >
            {#if reqTab === 'overview'}
              <DetailOverviewPane
                flow={effectiveFlow}
                side="req"
                {reqContentType}
                {respContentType}
                {appMeta}
                {appMetaRev}
                onInspectKv={(k, v, isK) => openKv(k, v, isK)}
                {onJumpTool}
                onOpenFullBody={() => void loadFullBody('req')}
                onSaveRaw={() => void saveRawBinary('req')}
              />
            {:else if reqTab === 'headers'}
              <DetailHeadersPane
                rows={reqHeaders}
                side="req"
                filterTestId="wb-detail-headers-filter-req"
                onInspectKv={(k, v, isK) => openKv(k, v, isK)}
              />
            {:else if reqTab === 'query'}
              <DetailStructuredPane
                kind="query"
                url={effectiveFlow.url || effectiveFlow.path || ''}
                onInspectKv={(k, v, isK) => openKv(k, v, isK)}
              />
            {:else if reqTab === 'cookies'}
              <DetailCookiesPane
                side="req"
                cookies={reqCookies}
                testId="detail-cookies-req"
                onInspectKv={(k, v, isK) => openKv(k, v, isK)}
              />
            {:else if reqTab === 'body'}
              {#if reqBodyError}
                <div class="wb-det-error" data-testid="wb-detail-req-body-error">
                  {t('ds.load_fail', { msg: reqBodyError })}
                </div>
              {:else if reqSubView === 'json'}
                <CodeViewer
                  side="req"
                  content={reqBodyText}
                  lang="json"
                  autoFormatJson={true}
                  hideJsonFormatControls={true}
                  filename={reqFilename}
                  emptyText={t('fa.no_req_body')}
                  loading={detailLoading || reqBodyLoading}
                  truncated={reqBodyTruncated}
                  totalBytes={reqBodyTotalBytes}
                  fullBodyLoading={reqFullLoading}
                  hasRawBinary={Boolean(effectiveFlow.reqBodyBase64 || effectiveFlow.reqBodyFile || (effectiveFlow.reqBodySize ?? 0) > 0)}
                  leftSlot={reqSubViews.length > 1 ? reqSubViewSeg : undefined}
                  onLoadFullBody={() => void loadFullBody('req')}
                  onSaveRawBinary={() => void saveRawBinary('req')}
                  onOpenKv={(val) => openKv(t('detail.tab_req_body'), val)}
                  onSwitchHex={() => selectReqSubView('hex')}
                />
              {:else if reqSubView === 'tree'}
                {#await loadJsonTree()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then JsonTree}
                  <JsonTree
                    content={reqBodyText}
                    side="req"
                    leftSlot={reqSubViews.length > 1 ? reqSubViewSeg : undefined}
                    onInspectKv={(title, val, fmt) => openKv(title, val, false, fmt || 'auto')}
                  />
                {/await}
              {:else if reqSubView === 'text'}
                <CodeViewer
                  side="req"
                  content={reqBodyText}
                  lang={reqSubViews.includes('json') ? 'json' : reqLang}
                  autoFormatJson={false}
                  hideJsonFormatControls={true}
                  filename={reqFilename}
                  emptyText={t('fa.no_req_body')}
                  loading={detailLoading || reqBodyLoading}
                  truncated={reqBodyTruncated}
                  totalBytes={reqBodyTotalBytes}
                  fullBodyLoading={reqFullLoading}
                  hasRawBinary={Boolean(effectiveFlow.reqBodyBase64 || effectiveFlow.reqBodyFile || (effectiveFlow.reqBodySize ?? 0) > 0)}
                  leftSlot={reqSubViews.length > 1 ? reqSubViewSeg : undefined}
                  onLoadFullBody={() => void loadFullBody('req')}
                  onSaveRawBinary={() => void saveRawBinary('req')}
                  onOpenKv={(val) => openKv(t('detail.tab_req_body'), val)}
                  onSwitchHex={() => selectReqSubView('hex')}
                />
              {:else if reqSubView === 'form'}
                <DetailStructuredPane
                  kind="form"
                  text={reqBodyText}
                  leftSlot={reqSubViews.length > 1 ? reqSubViewSeg : undefined}
                  onInspectKv={(k, v, isK) => openKv(k, v, isK)}
                />
              {:else if reqSubView === 'multipart'}
                <DetailStructuredPane
                  kind="multipart"
                  text={reqBodyText}
                  rawBase64={effectiveFlow.reqBodyBase64 || ''}
                  contentType={reqContentType}
                  leftSlot={reqSubViews.length > 1 ? reqSubViewSeg : undefined}
                  onInspectKv={(k, v, isK) => openKv(k, v, isK)}
                />
              {:else if reqSubView === 'preview' && reqPreviewKind}
                {#await loadPreviewPane()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then PreviewPane}
                  <PreviewPane
                    flow={effectiveFlow}
                    side="req"
                    kind={reqPreviewKind}
                    text={reqBodyText}
                    contentType={reqContentType}
                    headers={reqHeaders}
                    totalBytes={reqBodyTotalBytes || effectiveFlow.reqSize}
                    leftSlot={reqSubViews.length > 1 ? reqSubViewSeg : undefined}
                    onSwitchHex={() => selectReqSubView('hex')}
                    onSwitchRaw={() => { skipReqRestoreOnce = true; forceReqText = true; reqSubView = 'text'; }}
                  />
                {/await}
              {:else if reqSubView === 'proto' && reqProtoMode}
                {#await loadProtoPane()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then ProtoPane}
                  <ProtoPane
                    flow={effectiveFlow}
                    side="req"
                    mode={reqProtoMode}
                    text={reqBodyText}
                    contentType={reqContentType}
                    leftSlot={reqSubViews.length > 1 ? reqSubViewSeg : undefined}
                    {onJumpTool}
                  />
                {/await}
              {:else if reqSubView === 'hex'}
                {#await loadHexViewer()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then HexViewer}
                  <HexViewer
                    flowId={effectiveFlow.id}
                    side="req"
                    fallbackText={reqBodyText}
                    totalBytes={reqBodyTotalBytes || effectiveFlow.reqSize}
                    truncated={reqBodyTruncated}
                    loadRemote={Boolean(effectiveFlow.reqBodyFile)}
                    leftSlot={reqSubViews.length > 1 ? reqSubViewSeg : undefined}
                  />
                {/await}
              {/if}
            {:else if reqTab === 'raw'}
              {#if reqSubView === 'hex'}
                {#await loadHexViewer()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then HexViewer}
                  <HexViewer
                    flowId={effectiveFlow.id}
                    side="req"
                    fallbackText={rawRequest}
                    totalBytes={0}
                    loadRemote={false}
                    leftSlot={reqSubViews.length > 1 ? reqSubViewSeg : undefined}
                  />
                {/await}
              {:else}
                <CodeViewer
                  side="req"
                  content={rawRequest}
                  lang="http-raw"
                  filename={`${reqFilename}-raw`}
                  loading={detailLoading || reqBodyLoading}
                  leftSlot={reqSubViews.length > 1 ? reqSubViewSeg : undefined}
                  onOpenKv={(val) => openKv(t('detail.tab_raw'), val)}
                />
              {/if}
            {:else if reqTab === 'trailers'}
              <DetailHeadersPane
                rows={effectiveFlow.reqTrailers ?? []}
                side="req"
                emptyText={t('dr.no_req_trailers')}
                onInspectKv={(k, v, isK) => openKv(k, v, isK)}
              />
            {:else if reqTab === 'notices'}
              <DetailNoticesPane
                flow={effectiveFlow}
                {onJumpTool}
                onInspectKv={(k, v, isK) => openKv(k, v, isK)}
              />
            {:else if reqTab === 'interceptor'}
              <DetailInterceptorPane flow={effectiveFlow} {onJumpTool} />
            {/if}
          </div>
        </div>

        <!-- CENTER REQUEST <-> RESPONSE SPLITTER -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <div
          class="wb-det-center-split"
          class:wb-det-center-split-v={isVerticalStack}
          class:wb-det-center-active={draggingCenter}
          data-testid="wb-detail-center-splitter"
          role="separator"
          aria-orientation={isVerticalStack ? 'horizontal' : 'vertical'}
          aria-label={t('detail.splitter_tip')}
          tabindex="0"
          data-tip={t('detail.splitter_tip')}
          data-tip-always="1"
          onpointerdown={activeCenterHandlers.onpointerdown}
          onpointermove={activeCenterHandlers.onpointermove}
          onpointerup={activeCenterHandlers.onpointerup}
          onpointercancel={activeCenterHandlers.onpointercancel}
          onkeydown={activeCenterHandlers.onkeydown}
          ondblclick={() => {
            splitPct = 50;
            persistNumber(SPLIT_STORAGE_KEY, 50);
          }}
        ></div>

        <!-- RIGHT / BOTTOM: RESPONSE FLOATING CARD -->
        <div class="wb-det-pane" data-testid="wb-detail-pane-resp">
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="wb-card-head"
            oncontextmenu={(e) => handleCardHeaderCtxMenu('resp', e)}
          >
            <div class="wb-card-tabs" role="tablist" aria-label={t('col.resp')}>
              {#each visibleRespTabs as tid (tid)}
                <button
                  type="button"
                  role="tab"
                  aria-selected={respTab === tid}
                  class="wb-card-tab"
                  class:wb-card-tab-on={respTab === tid}
                  data-testid={`wb-resp-tab-${tid}`}
                  onclick={() => selectRespTab(tid)}
                >
                  {sideTabLabel('resp', tid)}
                </button>
              {/each}
            </div>
            <div class="wb-card-right">
              {@render respBadges()}
              <button
                type="button"
                class="wb-det-hbtn"
                bind:this={respMoreBtnEl}
                data-testid="wb-detail-resp-more"
                data-tip={t('detail.more_tip')}
                aria-label={t('detail.more_tip')}
                onclick={(e) => handleMoreBtnClick('resp', e)}
              >
                <Icon name="ic_action_more" />
              </button>
              {#if !standalone}
                <button
                  type="button"
                  class="wb-det-close"
                  data-testid="wb-detail-close"
                  data-tip={t('detail.close_tip')}
                  aria-label={t('detail.close_tip')}
                  onclick={() => onClose?.()}
                >
                  <Icon name="ic_close" />
                </button>
              {/if}
            </div>
          </div>

          <div class="wb-det-pane-body">
            {#if respTab === 'headers'}
              <DetailHeadersPane
                rows={respHeaders}
                side="resp"
                filterTestId="wb-detail-headers-filter-resp"
                onInspectKv={(k, v, isK) => openKv(k, v, isK)}
              />
            {:else if respTab === 'cookies'}
              <DetailCookiesPane
                side="resp"
                setCookies={respCookies}
                testId="detail-cookies-resp"
                onInspectKv={(k, v, isK) => openKv(k, v, isK)}
              />
            {:else if respTab === 'body'}
              {#if effectiveFlow.hasRespOrig || effectiveFlow.respOrig || effectiveFlow.hasRespDraft || effectiveFlow.respDraft || effectiveFlow.breakpointDraftDirty}
                {#await loadDiffBar() then DiffBar}
                  <DiffBar
                    flow={effectiveFlow}
                    actualText={respBodyText}
                    bind:activeMode={diffMode}
                    onModeChange={(m, txt) => {
                      diffOverrideText = m === 'orig' || m === 'draft' ? (txt ?? '') : null;
                    }}
                  />
                {/await}
              {/if}
              {#if respBodyError}
                <div class="wb-det-error" data-testid="wb-detail-resp-body-error">
                  {t('ds.load_fail', { msg: respBodyError })}
                </div>
              {:else if respSubView === 'json'}
                <CodeViewer
                  side="resp"
                  content={respEffectiveBodyText}
                  lang="json"
                  autoFormatJson={true}
                  hideJsonFormatControls={true}
                  filename={respFilename}
                  emptyText={t('di.empty_resp_body')}
                  loading={detailLoading || respBodyLoading}
                  truncated={respBodyTruncated && diffOverrideText === null}
                  totalBytes={respBodyTotalBytes}
                  fullBodyLoading={respFullLoading}
                  hasRawBinary={Boolean(effectiveFlow.respBodyBase64 || effectiveFlow.respBodyFile || (effectiveFlow.respBodySize ?? 0) > 0)}
                  leftSlot={respSubViews.length > 1 ? respSubViewSeg : undefined}
                  onLoadFullBody={() => void loadFullBody('resp')}
                  onSaveRawBinary={() => void saveRawBinary('resp')}
                  onOpenKv={(val) => openKv(t('detail.tab_resp_body'), val)}
                  onSwitchHex={() => selectRespSubView('hex')}
                />
              {:else if respSubView === 'tree'}
                {#await loadJsonTree()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then JsonTree}
                  <JsonTree
                    content={respEffectiveBodyText}
                    side="resp"
                    leftSlot={respSubViews.length > 1 ? respSubViewSeg : undefined}
                    onInspectKv={(title, val, fmt) => openKv(title, val, false, fmt || 'auto')}
                  />
                {/await}
              {:else if respSubView === 'text'}
                <CodeViewer
                  side="resp"
                  content={respEffectiveBodyText}
                  lang={respSubViews.includes('json') ? 'json' : respLang}
                  autoFormatJson={false}
                  hideJsonFormatControls={true}
                  filename={respFilename}
                  emptyText={t('di.empty_resp_body')}
                  loading={detailLoading || respBodyLoading}
                  truncated={respBodyTruncated && diffOverrideText === null}
                  totalBytes={respBodyTotalBytes}
                  fullBodyLoading={respFullLoading}
                  hasRawBinary={Boolean(effectiveFlow.respBodyBase64 || effectiveFlow.respBodyFile || (effectiveFlow.respBodySize ?? 0) > 0)}
                  leftSlot={respSubViews.length > 1 ? respSubViewSeg : undefined}
                  onLoadFullBody={() => void loadFullBody('resp')}
                  onSaveRawBinary={() => void saveRawBinary('resp')}
                  onOpenKv={(val) => openKv(t('detail.tab_resp_body'), val)}
                  onSwitchHex={() => selectRespSubView('hex')}
                />
              {:else if respSubView === 'form'}
                <DetailStructuredPane
                  kind="form"
                  text={respEffectiveBodyText}
                  leftSlot={respSubViews.length > 1 ? respSubViewSeg : undefined}
                  onInspectKv={(k, v, isK) => openKv(k, v, isK)}
                />
              {:else if respSubView === 'multipart'}
                <DetailStructuredPane
                  kind="multipart"
                  text={respEffectiveBodyText}
                  rawBase64={effectiveFlow.respBodyBase64 || ''}
                  contentType={respContentType}
                  leftSlot={respSubViews.length > 1 ? respSubViewSeg : undefined}
                  onInspectKv={(k, v, isK) => openKv(k, v, isK)}
                />
              {:else if respSubView === 'preview' && respPreviewKind}
                {#await loadPreviewPane()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then PreviewPane}
                  <PreviewPane
                    flow={effectiveFlow}
                    side="resp"
                    kind={respPreviewKind}
                    text={respBodyText}
                    contentType={respContentType}
                    headers={respHeaders}
                    totalBytes={respBodyTotalBytes || effectiveFlow.respSize}
                    leftSlot={respSubViews.length > 1 ? respSubViewSeg : undefined}
                    onSwitchHex={() => selectRespSubView('hex')}
                    onSwitchRaw={() => { skipRespRestoreOnce = true; forceRespText = true; respSubView = 'text'; }}
                  />
                {/await}
              {:else if respSubView === 'proto' && respProtoMode}
                {#await loadProtoPane()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then ProtoPane}
                  <ProtoPane
                    flow={effectiveFlow}
                    side="resp"
                    mode={respProtoMode}
                    text={respBodyText}
                    contentType={respContentType}
                    leftSlot={respSubViews.length > 1 ? respSubViewSeg : undefined}
                    {onJumpTool}
                  />
                {/await}
              {:else if respSubView === 'hex'}
                {#await loadHexViewer()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then HexViewer}
                  <HexViewer
                    flowId={effectiveFlow.id}
                    side="resp"
                    fallbackText={respBodyText}
                    totalBytes={respBodyTotalBytes || effectiveFlow.respSize}
                    truncated={respBodyTruncated}
                    loadRemote={Boolean(effectiveFlow.respBodyFile)}
                    leftSlot={respSubViews.length > 1 ? respSubViewSeg : undefined}
                  />
                {/await}
              {/if}
            {:else if respTab === 'raw'}
              {#if respSubView === 'hex'}
                {#await loadHexViewer()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then HexViewer}
                  <HexViewer
                    flowId={effectiveFlow.id}
                    side="resp"
                    fallbackText={rawResponse}
                    totalBytes={0}
                    loadRemote={false}
                    leftSlot={respSubViews.length > 1 ? respSubViewSeg : undefined}
                  />
                {/await}
              {:else}
                <CodeViewer
                  side="resp"
                  content={rawResponse}
                  lang="http-raw"
                  filename={`${respFilename}-raw`}
                  loading={detailLoading || respBodyLoading}
                  leftSlot={respSubViews.length > 1 ? respSubViewSeg : undefined}
                  onOpenKv={(val) => openKv(t('detail.tab_raw'), val)}
                />
              {/if}
            {:else if respTab === 'trailers'}
              <DetailHeadersPane
                rows={effectiveFlow.respTrailers ?? []}
                side="resp"
                emptyText={t('dr.no_resp_trailers')}
                onInspectKv={(k, v, isK) => openKv(k, v, isK)}
              />
            {:else if respTab === 'early-hints'}
              <DetailHeadersPane
                rows={[]}
                earlyHints={effectiveFlow.earlyHints ?? []}
                side="resp"
                emptyText={t('dbt.no_early_hints')}
              />
            {:else if respTab === 'stream'}
              {#await loadStreamPane()}
                <div class="wb-det-empty">{t('fl.loading')}</div>
              {:then StreamPane}
                <StreamPane
                  flow={effectiveFlow}
                  kind={effectiveFlow.isWebSocket ? 'ws' : effectiveFlow.isSSE ? 'sse' : 'tcp'}
                />
              {/await}
            {:else if respTab === 'notices'}
              <DetailNoticesPane
                flow={effectiveFlow}
                {onJumpTool}
                onInspectKv={(k, v, isK) => openKv(k, v, isK)}
              />
            {:else if respTab === 'interceptor'}
              <DetailInterceptorPane flow={effectiveFlow} {onJumpTool} />
            {/if}
          </div>
        </div>
      </div>
    {/if}
  </div>
</section>

<!-- Custom Tab Visibility & Header Badge Config Popover -->
<Popover
  bind:open={prefsOpen}
  anchor={prefsAnchorEl}
  placement="bottom-end"
  width="280px"
  testId="wb-detail-prefs-popover"
  ariaLabel={t('detail.more_tip')}
>
  <div class="wb-prefs">
    <div class="wb-prefs-title">Tabs</div>
    <div class="wb-prefs-grid">
      {#each (['json', 'preview', 'proto', 'hex', 'raw', 'trailers', 'early-hints', 'notices', 'interceptor'] as const) as tid (tid)}
        <label class="wb-prefs-chk">
          <input
            type="checkbox"
            checked={!tabPrefs.hiddenTabs.includes(tid)}
            onchange={() => toggleHiddenTab(tid)}
          />
          <span>{tid}</span>
        </label>
      {/each}
    </div>
    <label class="wb-prefs-chk">
      <input
        type="checkbox"
        checked={tabPrefs.alwaysShowHex}
        onchange={() => savePrefs({ ...tabPrefs, alwaysShowHex: !tabPrefs.alwaysShowHex })}
      />
      <span>Hex</span>
    </label>

    <div class="wb-prefs-title">Header Badges</div>
    <div class="wb-prefs-badges">
      {#each tabPrefs.headerBadgeNames as hb (hb)}
        <span class="wb-prefs-badge wb-mono">
          {hb}
          <button
            type="button"
            aria-label={t('common.delete')}
            onclick={() =>
              savePrefs({
                ...tabPrefs,
                headerBadgeNames: tabPrefs.headerBadgeNames.filter((x) => x !== hb),
              })}
          >×</button>
        </span>
      {/each}
    </div>
    <div class="wb-prefs-add">
      <input
        type="text"
        placeholder="x-request-id"
        bind:value={badgeInput}
        onkeydown={(e) => {
          if (e.key === 'Enter') addHeaderBadge();
        }}
      />
      <button type="button" onclick={addHeaderBadge}>+</button>
    </div>
  </div>
</Popover>

<!-- Deep KV / Value Inspection Overlay -->
<KvOverlay
  bind:open={kvOpen}
  title={kvTitle}
  value={kvValue}
  isKey={kvIsKey}
  format={kvFormat}
/>

<style>
  .wb-det {
    display: flex;
    flex-direction: column;
    min-height: 160px;
    gap: 0;
    background: transparent;
    color: var(--wb-on-surface);
    overflow: visible;
  }

  .wb-det-right {
    flex-direction: row;
    min-height: 0;
    min-width: 340px;
    height: 100%;
  }

  .wb-det-max {
    flex: 1 1 auto;
    width: 100%;
    height: 100%;
    min-height: 0;
  }

  .wb-det-inner {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .wb-det-splitter {
    position: relative;
    height: 8px;
    flex: 0 0 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: row-resize;
    background: transparent;
    touch-action: none;
    z-index: 2;
  }

  .wb-det-splitter-v {
    width: 8px;
    height: auto;
    flex: 0 0 8px;
    cursor: col-resize;
  }

  .wb-det-splitter-v .wb-det-grip {
    width: 3px;
    height: 36px;
  }

  .wb-det-splitter::after {
    content: '';
    position: absolute;
    inset: -2px 0;
  }

  .wb-det-splitter-v::after {
    inset: 0 -2px;
  }

  .wb-det-splitter:focus-visible {
    outline: none;
  }

  .wb-det-grip {
    width: 36px;
    height: 3px;
    border-radius: var(--wb-r-full);
    background: var(--wb-outline);
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--wb-dur-state) var(--wb-ease-state), background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-splitter:hover .wb-det-grip,
  .wb-det-splitter:focus-visible .wb-det-grip {
    opacity: 0.65;
  }

  .wb-det-splitter-active .wb-det-grip {
    opacity: 1;
    background: var(--wb-primary);
  }

  .wb-det-chrome {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    border-radius: var(--wb-r-lg);
    background: var(--wb-surface-container-lowest);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-card, 0 1px 2px rgba(0, 0, 0, 0.18));
    margin-bottom: var(--wb-space-xs);
    overflow: hidden;
  }

  .wb-det-head {
    flex-shrink: 0;
    height: 34px;
    padding: 0 8px 0 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--wb-space-xs);
    background: var(--wb-surface-container-lowest);
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .wb-det-summary {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1 1 auto;
  }

  .wb-det-unread {
    width: 7px;
    height: 7px;
    border-radius: 9999px;
    background: var(--wb-primary);
    flex-shrink: 0;
  }

  .wb-det-method,
  .wb-det-status {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    height: 20px;
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    line-height: 1;
    padding: 0 7px;
    border-radius: var(--wb-r-xs);
  }

  .wb-method-get { background: var(--wb-method-get-bg); color: var(--wb-method-get-fg); }
  .wb-method-post { background: var(--wb-method-post-bg); color: var(--wb-method-post-fg); }
  .wb-method-put { background: var(--wb-method-put-bg); color: var(--wb-method-put-fg); }
  .wb-method-patch { background: var(--wb-method-patch-bg); color: var(--wb-method-patch-fg); }
  .wb-method-delete { background: var(--wb-method-delete-bg); color: var(--wb-method-delete-fg); }
  .wb-method-head { background: var(--wb-method-head-bg); color: var(--wb-method-head-fg); }
  .wb-method-options { background: var(--wb-method-options-bg); color: var(--wb-method-options-fg); }

  .wb-status-ok { background: var(--wb-success-container); color: var(--wb-on-success-container); }
  .wb-status-redirect { background: var(--wb-tertiary-container); color: var(--wb-on-tertiary-container); }
  .wb-status-warn { background: var(--wb-warning-container); color: var(--wb-on-warning-container); }
  .wb-status-error { background: var(--wb-error-container); color: var(--wb-on-error-container); }
  .wb-status-pending,
  .wb-status-neutral { background: var(--wb-surface-container-high); color: var(--wb-on-surface-variant); }

  .wb-det-url {
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
    flex: 1 1 auto;
  }

  .wb-det-pill {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    height: 20px;
    font-size: var(--wb-fs-xs);
    line-height: 1;
    padding: 0 6px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container);
    border: 1px solid var(--wb-outline-variant);
    color: var(--wb-on-surface-variant);
  }

  .wb-det-stat {
    flex-shrink: 0;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
  }

  .wb-det-head-right {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .wb-det-hbtn,
  .wb-det-close {
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .wb-det-hbtn :global(svg),
  .wb-det-close :global(svg) {
    width: 14px;
    height: 14px;
  }

  .wb-det-hbtn:hover {
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
  }

  .wb-det-close:hover {
    background: var(--wb-error-container);
    color: var(--wb-on-error-container);
  }

  .wb-det-tabs {
    flex-shrink: 0;
    height: 30px;
    padding: 0 6px;
    display: flex;
    align-items: center;
    gap: 2px;
    background: var(--wb-surface-container-low);
    overflow-x: auto;
  }

  .wb-det-tab {
    position: relative;
    height: 100%;
    padding: 0 10px;
    border: 0;
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-sm);
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
    white-space: nowrap;
  }

  .wb-det-tab:hover {
    color: var(--wb-on-surface);
  }

  .wb-det-tab-active {
    color: var(--wb-on-surface);
    font-weight: 600;
  }

  .wb-det-tab-active::after {
    content: '';
    position: absolute;
    left: 8px;
    right: 8px;
    bottom: 0;
    height: 2px;
    border-radius: 2px 2px 0 0;
    background: var(--wb-primary);
  }

  .wb-det-tab-count {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    background: var(--wb-surface-container-high);
    border-radius: var(--wb-r-full);
    padding: 0 5px;
    line-height: 16px;
    font-weight: 500;
  }

  .wb-det-body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    background: transparent;
    overflow: visible;
  }

  .wb-det-split {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: grid;
    gap: 0;
    background: transparent;
    overflow: visible;
  }

  .wb-det-split-v {
    grid-template-columns: minmax(0, 1fr);
  }

  .wb-det-center-split {
    cursor: col-resize;
    position: relative;
    touch-action: none;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .wb-det-center-split-v {
    cursor: row-resize;
  }

  .wb-det-center-split::after {
    content: '';
    width: 2px;
    height: 28px;
    border-radius: 2px;
    background: var(--wb-outline-variant);
    opacity: 0;
    transition: opacity var(--wb-dur-state) var(--wb-ease-state), background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-center-split-v::after {
    width: 28px;
    height: 2px;
  }

  .wb-det-center-split:hover::after {
    opacity: 0.7;
  }

  .wb-det-center-active::after {
    opacity: 1;
    background: var(--wb-primary);
  }

  .wb-det-card,
  .wb-det-pane {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-radius: var(--wb-r-lg);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    box-shadow: var(--wb-shadow-card, 0 1px 2px rgba(0, 0, 0, 0.18));
    overflow: hidden;
  }

  .wb-card-head {
    flex-shrink: 0;
    height: 34px;
    padding: 0 6px 0 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
    container-type: inline-size;
    container-name: dettabs;
  }

  @container dettabs (max-width: 520px) {
    .wb-det-badge-meta {
      display: none;
    }
  }

  @container dettabs (max-width: 440px) {
    .wb-det-badge-proto {
      display: none;
    }
  }

  .wb-card-tabs {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: center;
    gap: 2px;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .wb-card-tabs::-webkit-scrollbar {
    display: none;
  }

  .wb-card-tab {
    position: relative;
    height: 100%;
    padding: 0 8px;
    border: 0;
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-sm);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    flex-shrink: 0;
    transition: color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-card-tab:hover {
    color: var(--wb-on-surface);
  }

  .wb-card-tab-on {
    color: var(--wb-on-surface);
    font-weight: 600;
  }

  .wb-card-tab-on::after {
    content: '';
    position: absolute;
    left: 6px;
    right: 6px;
    bottom: 0;
    height: 2px;
    border-radius: 2px 2px 0 0;
    background: var(--wb-primary);
  }

  .wb-card-right {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .wb-sub-seg {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container);
  }

  .wb-sub-pill {
    height: 20px;
    padding: 0 8px;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }

  .wb-sub-pill:hover {
    color: var(--wb-on-surface);
  }

  .wb-sub-pill-on,
  .wb-sub-pill-on:hover {
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    font-weight: 600;
    box-shadow: var(--wb-shadow-pill);
  }

  .wb-det-pane-body {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .wb-det-scroll {
    overflow: auto;
  }

  .wb-det-badges {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    overflow: hidden;
  }

  .wb-det-badge {
    display: inline-flex;
    align-items: center;
    height: 19px;
    padding: 0 5px;
    border-radius: var(--wb-r-xs);
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
  }

  .wb-det-badge-proto {
    background: var(--wb-tertiary-container);
    color: var(--wb-on-tertiary-container);
  }

  .wb-det-badge-grpc {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .wb-det-badge-meta,
  .wb-det-badge-hdr {
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    font-weight: 500;
  }

  .wb-det-hint-bar {
    flex-shrink: 0;
    padding: 3px 8px;
    display: flex;
    justify-content: flex-end;
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .wb-det-mini-pill {
    height: 20px;
    padding: 0 7px;
    border-radius: var(--wb-r-xs);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface-variant);
    font-size: 11px;
    cursor: pointer;
  }

  .wb-det-empty,
  .wb-det-error {
    flex: 1 1 auto;
    padding: var(--wb-space-md);
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface-variant);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .wb-det-error { color: var(--wb-error); }

  .wb-prefs {
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: var(--wb-fs-xs);
  }
  .wb-prefs-title { font-weight: 600; color: var(--wb-on-surface); }
  .wb-prefs-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; }
  .wb-prefs-chk { display: flex; align-items: center; gap: 5px; cursor: pointer; }
  .wb-prefs-badges { display: flex; flex-wrap: wrap; gap: 4px; }
  .wb-prefs-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 6px;
    height: 20px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container);
    border: 1px solid var(--wb-outline-variant);
  }
  .wb-prefs-badge button { border: 0; background: transparent; cursor: pointer; color: inherit; padding: 0; }
  .wb-prefs-add { display: flex; gap: 4px; }
  .wb-prefs-add input {
    flex: 1 1 auto;
    height: 24px;
    padding: 0 6px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
  }
  .wb-prefs-add button {
    width: 24px;
    height: 24px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
    cursor: pointer;
  }
</style>
