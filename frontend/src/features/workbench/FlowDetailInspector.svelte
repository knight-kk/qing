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
    sanitizeDownloadFilename,
    type FlowDetail,
    type HeaderPair,
  } from '../../lib/flow-detail';
  import type { FlowSummary } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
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
    getVisibleSideTabs,
    type DetailTabPrefs,
    type SideTabId,
  } from '../detail/detail-tabs';
  import DetailHeadersPane from '../detail/DetailHeadersPane.svelte';
  import DetailInterceptorPane from '../detail/DetailInterceptorPane.svelte';
  import DetailNoticesPane from '../detail/DetailNoticesPane.svelte';
  import DetailOverviewPane from '../detail/DetailOverviewPane.svelte';
  import DetailStructuredPane from '../detail/DetailStructuredPane.svelte';
  import { parseQueryString } from '../detail/form-multipart';
  import { computeGanttWaterfall } from '../detail/gantt-timing';
  import CodeViewer from './CodeViewer.svelte';
  import {
    DEFAULT_BODY_PREVIEW_BYTES,
    fetchDecodedBody,
    fetchDecodedBodyFull,
    fetchFlowDetail,
    streamSaveBody,
  } from './detail-api';
  import { formatBytes, formatDuration, methodTone, statusTone } from './format';

  type QuickTabId = 'overview' | 'headers' | 'body' | 'raw' | 'cookies' | 'timing';
  export type DetailDockMode = 'bottom' | 'right';

  const HEIGHT_STORAGE_KEY = 'qing.wb.detailHeight';
  const WIDTH_STORAGE_KEY = 'qing.wb.detailWidth';
  const SPLIT_STORAGE_KEY = 'qing.wb.detailSplitPct';
  const DOCK_STORAGE_KEY = 'qing.wb.detailDock';
  const TAB_PREFS_STORAGE_KEY = 'qing.wb.detailTabPrefs';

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
  let reqTab = $state<SideTabId>('overview');
  let respTab = $state<SideTabId>('overview');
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
  let waterfall = $derived(computeGanttWaterfall(effectiveFlow));
  let displayUrl = $derived(effectiveFlow.url || `${effectiveFlow.host || ''}${effectiveFlow.path || '/'}`);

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

  let visibleReqTabs = $derived(
    getVisibleSideTabs(effectiveFlow, 'req', {
      reqContentType,
      respContentType,
      reqBodyText,
      respBodyText,
      prefs: tabPrefs,
      forceText: forceReqText,
    }),
  );
  let visibleRespTabs = $derived(
    getVisibleSideTabs(effectiveFlow, 'resp', {
      reqContentType,
      respContentType,
      reqBodyText,
      respBodyText,
      prefs: tabPrefs,
      forceText: forceRespText,
    }),
  );

  // Quick-sync tabs in top chrome (keeps existing wb-detail-tab-* contracts)
  let quickTabs = $derived<Array<{ id: QuickTabId; label: string; count?: number }>>([
    { id: 'overview', label: t('detail.tab_overview') },
    { id: 'headers', label: t('diff.fmt_headers'), count: reqHeaders.length + respHeaders.length },
    { id: 'body', label: t('al.cat_body') },
    { id: 'raw', label: t('detail.tab_raw') },
    { id: 'cookies', label: 'Cookies', count: reqCookies.length + respCookies.length },
    { id: 'timing', label: t('rr.tab_metrics') },
  ]);

  let activeQuickTab = $derived.by<QuickTabId | null>(() => {
    if (respTab === 'timing') return 'timing';
    if (reqTab === respTab && (reqTab === 'overview' || reqTab === 'headers' || reqTab === 'body' || reqTab === 'raw' || reqTab === 'cookies')) {
      return reqTab;
    }
    return null;
  });

  function selectQuickTab(id: QuickTabId): void {
    if (id === 'timing') {
      respTab = 'timing';
      return;
    }
    reqTab = visibleReqTabs.includes(id) ? id : 'overview';
    respTab = visibleRespTabs.includes(id) ? id : 'overview';
  }

  function sideTabLabel(side: 'req' | 'resp', id: SideTabId): string {
    switch (id) {
      case 'overview': return t('detail.tab_overview');
      case 'headers': {
        const n = side === 'req' ? reqHeaders.length : respHeaders.length;
        return side === 'req' ? t('ds.tab_cnt_headers', { n }) : t('ds.tab_cnt_resp_headers', { n });
      }
      case 'query': return t('ds.tab_cnt_query', { n: queryEntries.length });
      case 'cookies': return `Cookie (${side === 'req' ? reqCookies.length : respCookies.length})`;
      case 'form': return 'Form';
      case 'multipart': return 'Multipart';
      case 'body': return side === 'req' ? t('detail.tab_req_body') : t('detail.tab_resp_body');
      case 'json': return 'JSON';
      case 'preview': return 'Preview';
      case 'proto': {
        const m = side === 'req' ? reqProtoMode : respProtoMode;
        if (m === 'graphql') return 'GraphQL';
        if (m === 'msgpack') return 'MsgPack';
        if (m === 'cbor') return 'CBOR';
        if (m === 'dns') return 'DNS';
        return 'Proto/gRPC';
      }
      case 'hex': return 'Hex';
      case 'raw': return t('detail.tab_raw');
      case 'trailers': return t('detail.tab_trailers');
      case 'early-hints': return t('detail.tab_early_hint');
      case 'stream': {
        if (effectiveFlow.isWebSocket) return 'WebSocket';
        if (effectiveFlow.isSSE) return 'SSE';
        return 'TCP';
      }
      case 'timing': return t('rr.tab_metrics');
      case 'notices': return t('detail.tab_console');
      case 'interceptor': return t('detail.tab_intercept');
    }
  }

  // ---- Load flow detail + bodies via DetailCache + 120ms SwitchDebouncer ----
  $effect(() => {
    const flowId = flow.id;
    const expectedRev = Number((flow as { respRev?: number }).respRev ?? 0);
    const ctrl = new AbortController();

    forceReqText = false;
    forceRespText = false;
    diffMode = 'actual';
    diffOverrideText = null;
    reqBodyError = '';
    respBodyError = '';

    const cachedDetail = sharedDetailCache.getDetail(flowId, expectedRev);
    if (cachedDetail) {
      detail = cachedDetail;
      detailLoading = false;
      detailError = '';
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

      debouncer.schedule(() => {
        if (ctrl.signal.aborted) return;
        void fetchFlowDetail(flowId, ctrl.signal)
          .then((loaded) => {
            if (ctrl.signal.aborted) return;
            sharedDetailCache.setDetail(loaded);
            detail = loaded;
            detailLoading = false;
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
    reqBodyTruncated = Boolean(loaded.reqTruncated);
    respBodyTruncated = Boolean(loaded.respTruncated);
    reqBodyTotalBytes = loaded.reqBodySize ?? 0;
    respBodyTotalBytes = loaded.respBodySize ?? 0;

    if (loaded.reqBodyLite) {
      const cachedReq = sharedDetailCache.getBody(loaded.id, 'req', 'preview', rev);
      if (cachedReq) {
        reqBodyText = cachedReq.text;
        reqBodyTruncated = cachedReq.isPreview || reqBodyTruncated;
        if (cachedReq.totalBytes > 0) reqBodyTotalBytes = cachedReq.totalBytes;
      } else {
        reqBodyLoading = true;
        void fetchDecodedBody(loaded.id, 'req', DEFAULT_BODY_PREVIEW_BYTES, signal)
          .then((b) => {
            if (signal.aborted) return;
            sharedDetailCache.setBody(loaded.id, 'req', 'preview', { ...b, respRev: rev });
            reqBodyText = b.text;
            reqBodyTruncated = b.isPreview || reqBodyTruncated;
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
      const cachedResp = sharedDetailCache.getBody(loaded.id, 'resp', 'preview', rev);
      if (cachedResp) {
        respBodyText = cachedResp.text;
        respBodyTruncated = cachedResp.isPreview || respBodyTruncated;
        if (cachedResp.totalBytes > 0) respBodyTotalBytes = cachedResp.totalBytes;
      } else {
        respBodyLoading = true;
        void fetchDecodedBody(loaded.id, 'resp', DEFAULT_BODY_PREVIEW_BYTES, signal)
          .then((b) => {
            if (signal.aborted) return;
            sharedDetailCache.setBody(loaded.id, 'resp', 'preview', { ...b, respRev: rev });
            respBodyText = b.text;
            respBodyTruncated = b.isPreview || respBodyTruncated;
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

  // Ensure active side tabs remain valid when visible tabs change
  $effect(() => {
    if (!visibleReqTabs.includes(reqTab)) reqTab = 'overview';
  });
  $effect(() => {
    if (!visibleRespTabs.includes(respTab)) respTab = 'overview';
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
        reqBodyTruncated = false;
        if (res.totalBytes > 0) reqBodyTotalBytes = res.totalBytes;
      } else {
        respBodyText = res.text;
        respBodyTruncated = false;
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

  const centerSplitter = createSplitterHandlers({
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
  let splitStyle = $derived(`grid-template-columns: minmax(180px, ${splitPct}%) 6px minmax(180px, 1fr);`);
  let respEffectiveBodyText = $derived(diffOverrideText !== null ? diffOverrideText : respBodyText);
  let reqHeaderBadges = $derived(configuredHeaderBadges(reqHeaders));
  let respHeaderBadges = $derived(configuredHeaderBadges(respHeaders));
  let isUnread = $derived(effectiveFlow.read === false);
</script>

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
    <span class="wb-det-badge wb-det-badge-proto wb-mono">{effectiveFlow.protocol || 'HTTP/1.1'}</span>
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
  class:wb-det-right={dockMode === 'right'}
  class:wb-det-max={maximized || standalone}
  style={maximized || standalone ? undefined : dockMode === 'right' ? `width: ${widthPx}px` : `height: ${heightPx}px`}
  bind:this={inspectorEl}
  data-testid="wb-detail-inspector"
  data-flow-id={flow.id}
  data-active-tab={activeQuickTab ?? `${reqTab}|${respTab}`}
  data-dock={dockMode}
  data-maximized={maximized ? '1' : '0'}
  data-height={heightPx}
  data-width={widthPx}
  aria-label={t('win.title.detailwin')}
>
  {#if !maximized && !standalone}
    <!-- Pointer-captured outer splitter (top edge in bottom dock, left edge in right dock) -->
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
    <!-- Rounded Header Chrome Card -->
    <div class="wb-det-chrome">
      <header class="wb-det-head">
        <div class="wb-det-summary">
          {#if isUnread}
            <span class="wb-det-unread" data-testid="wb-detail-unread-dot" aria-label="Unread"></span>
          {/if}
          <span class={`wb-det-method wb-method-${mTone} wb-mono`}>{effectiveFlow.method}</span>
          <span class={`wb-det-status wb-status-${sTone} wb-mono wb-tabular`}>
            {effectiveFlow.pending || effectiveFlow.statusCode === 0 ? '…' : effectiveFlow.statusCode}
          </span>
          <span class="wb-det-url wb-mono" data-testid="wb-detail-url">
            {displayUrl}
          </span>
          <span class="wb-det-pill wb-mono">{effectiveFlow.protocol || 'HTTP/1.1'}</span>
          <span class="wb-det-stat wb-mono wb-tabular">{formatDuration(effectiveFlow.durationMs, effectiveFlow.pending)}</span>
          <span class="wb-det-stat wb-mono wb-tabular">
            {formatBytes(effectiveFlow.totalSize ?? ((effectiveFlow.reqSize || 0) + (effectiveFlow.respSize || 0)))}
          </span>
        </div>

        <div class="wb-det-head-right">
          <button
            type="button"
            class="wb-det-hbtn"
            bind:this={prefsAnchorEl}
            data-testid="wb-detail-tab-prefs"
            data-tip={t('detail.more_tip')}
            aria-label={t('detail.more_tip')}
            onclick={() => (prefsOpen = !prefsOpen)}
          >
            <Icon name="ic_action_tune" />
          </button>

          {#if !standalone}
            <button
              type="button"
              class="wb-det-hbtn"
              data-testid="wb-detail-dock-toggle"
              data-tip={`${t('qsc.e.view_layout_l')} (Shift+Ctrl+])`}
              aria-label={t('qsc.e.view_layout_l')}
              onclick={toggleDock}
            >
              <Icon name="ic_bar_state_layout" />
            </button>
            <button
              type="button"
              class="wb-det-hbtn"
              data-testid="wb-detail-maximize"
              data-tip={maximized ? t('win.restore') : t('win.maximize')}
              aria-label={maximized ? t('win.restore') : t('win.maximize')}
              onclick={toggleMaximize}
            >
              <Icon name={maximized ? 'ic_windows_normal' : 'ic_windows_maximum'} />
            </button>
            <button
              type="button"
              class="wb-det-hbtn"
              data-testid="wb-detail-popout"
              data-tip={t('win.title.detailwin')}
              aria-label={t('win.title.detailwin')}
              onclick={handlePopout}
            >
              <Icon name="ic_action_expand" />
            </button>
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
      </header>

      <!-- Quick-sync tab bar (preserves existing wb-detail-tab-* selectors) -->
      <div class="wb-det-tabs" role="tablist" aria-label={t('win.title.detailwin')}>
        {#each quickTabs as tab (tab.id)}
          {@const selected = activeQuickTab === tab.id}
          <button
            type="button"
            role="tab"
            id={`wb-det-tab-${tab.id}`}
            aria-selected={selected}
            class="wb-det-tab"
            class:wb-det-tab-active={selected}
            data-testid={`wb-detail-tab-${tab.id}`}
            onclick={() => selectQuickTab(tab.id)}
          >
            <span>{tab.label}</span>
            {#if tab.count !== undefined && tab.count > 0}
              <span class="wb-det-tab-count wb-tabular">{tab.count}</span>
            {/if}
          </button>
        {/each}
      </div>
    </div>

    <!-- Body -->
    <div class="wb-det-body">
      {#if detailError}
        <div class="wb-det-error wb-det-card" data-testid="wb-detail-error">
          {t('ds.load_fail', { msg: detailError })}
        </div>
      {:else if respTab === 'timing'}
        <div
          class="wb-det-timing"
          role="tabpanel"
          id="wb-det-panel-timing"
          data-testid="wb-detail-panel-timing"
        >
          <div class="wb-det-pane-head">
            <span class="wb-det-pane-title">
              {t('det.wf_head', { dur: formatDuration(waterfall.totalMs, effectiveFlow.pending) })}
            </span>
            <div class="wb-det-badges">
              <span class="wb-det-badge wb-det-badge-meta wb-mono wb-tabular">{waterfall.totalMs} ms</span>
            </div>
          </div>
          <div class="wb-det-timing-body wb-det-scroll">
            <div class="wb-wf-rows">
              {#each waterfall.phases as ph (ph.id)}
                <div class="wb-wf-row">
                  <span class="wb-wf-label">
                    {ph.id === 'send' ? t('det.wf_send') : ph.id === 'ttfb' ? t('det.wf_ttfb') : t('det.wf_download')}
                  </span>
                  <div class="wb-wf-track">
                    <div
                      class={`wb-wf-bar wb-wf-${ph.id}`}
                      style:left={`${ph.startPct.toFixed(1)}%`}
                      style:width={`${ph.widthPct.toFixed(1)}%`}
                      style:min-width={ph.ms > 0 ? '2px' : '0'}
                    ></div>
                  </div>
                  <span class="wb-wf-val wb-mono wb-tabular">{ph.ms} ms</span>
                  <span class="wb-wf-pct wb-mono wb-tabular">{ph.pctOfTotal.toFixed(0)}%</span>
                </div>
              {/each}
              <div class="wb-wf-row wb-wf-total-row">
                <span class="wb-wf-label">{t('det.wf_total')}</span>
                <div class="wb-wf-track">
                  <div class="wb-wf-bar wb-wf-total" style:width={`${waterfall.totalMs > 0 ? 100 : 0}%`}></div>
                </div>
                <span class="wb-wf-val wb-mono wb-tabular">{waterfall.totalMs} ms</span>
                <span class="wb-wf-pct wb-mono wb-tabular">100%</span>
              </div>
            </div>
          </div>
        </div>
      {:else}
        <div
          class="wb-det-split"
          style={splitStyle}
          data-testid={activeQuickTab ? `wb-detail-panel-${activeQuickTab}` : 'wb-detail-split'}
        >
          <!-- LEFT / REQUEST PANE -->
          <div class="wb-det-pane" data-testid="wb-detail-pane-req">
            <div class="wb-det-pane-head">
              <span class="wb-det-pane-title">{t('col.req')}</span>
              {@render reqBadges()}
            </div>

            <div class="wb-side-tabs" role="tablist" aria-label={t('col.req')}>
              {#each visibleReqTabs as tid (tid)}
                <button
                  type="button"
                  role="tab"
                  aria-selected={reqTab === tid}
                  class="wb-side-tab"
                  class:wb-side-tab-on={reqTab === tid}
                  data-testid={`wb-req-tab-${tid}`}
                  onclick={() => (reqTab = tid)}
                >
                  {sideTabLabel('req', tid)}
                </button>
              {/each}
            </div>

            <div class="wb-det-pane-body" class:wb-det-scroll={reqTab === 'overview' || reqTab === 'cookies'}>
              {#if reqTab === 'overview'}
                <DetailOverviewPane
                  flow={effectiveFlow}
                  side="req"
                  contentType={reqContentType}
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
              {:else if reqTab === 'form'}
                <DetailStructuredPane
                  kind="form"
                  text={reqBodyText}
                  onInspectKv={(k, v, isK) => openKv(k, v, isK)}
                />
              {:else if reqTab === 'multipart'}
                <DetailStructuredPane
                  kind="multipart"
                  text={reqBodyText}
                  rawBase64={effectiveFlow.reqBodyBase64 || ''}
                  contentType={reqContentType}
                  onInspectKv={(k, v, isK) => openKv(k, v, isK)}
                />
              {:else if reqTab === 'cookies'}
                {#if reqCookies.length === 0}
                  <div class="wb-det-empty">{t('df.no_cookies')}</div>
                {:else}
                  <table class="wb-det-table">
                    <thead><tr><th>{t('col.name')}</th><th>{t('bi.val_ph')}</th></tr></thead>
                    <tbody>
                      {#each reqCookies as ck, i (`rq-ck-${i}-${ck.name}`)}
                        <tr ondblclick={() => openKv(ck.name, ck.value)}>
                          <td class="wb-mono wb-ck-name">{ck.name}</td>
                          <td class="wb-mono wb-break">{ck.value}</td>
                        </tr>
                      {/each}
                    </tbody>
                  </table>
                {/if}
              {:else if reqTab === 'body'}
                {#if reqBodyError}
                  <div class="wb-det-error" data-testid="wb-detail-req-body-error">
                    {t('ds.load_fail', { msg: reqBodyError })}
                  </div>
                {:else}
                  {#if reqPreviewKind && !forceReqText}
                    <div class="wb-det-hint-bar">
                      <button type="button" class="wb-det-mini-pill" onclick={() => (forceReqText = true)}>
                        Force Text
                      </button>
                    </div>
                  {/if}
                  <CodeViewer
                    side="req"
                    content={reqBodyText}
                    lang={reqLang}
                    filename={reqFilename}
                    emptyText={t('fa.no_req_body')}
                    loading={detailLoading || reqBodyLoading}
                    truncated={reqBodyTruncated}
                    totalBytes={reqBodyTotalBytes}
                    fullBodyLoading={reqFullLoading}
                    hasRawBinary={Boolean(effectiveFlow.reqBodyBase64 || effectiveFlow.reqBodyFile || (effectiveFlow.reqBodySize ?? 0) > 0)}
                    onLoadFullBody={() => void loadFullBody('req')}
                    onSaveRawBinary={() => void saveRawBinary('req')}
                    onOpenKv={(val) => openKv(t('detail.tab_req_body'), val)}
                    onSwitchHex={() => (reqTab = 'hex')}
                  />
                {/if}
              {:else if reqTab === 'json'}
                {#await loadJsonTree()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then JsonTree}
                  <JsonTree
                    content={reqBodyText}
                    side="req"
                    onInspectKv={(title, val, fmt) => openKv(title, val, false, fmt || 'auto')}
                  />
                {/await}
              {:else if reqTab === 'preview' && reqPreviewKind}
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
                    onSwitchHex={() => (reqTab = 'hex')}
                    onSwitchRaw={() => { forceReqText = true; reqTab = 'body'; }}
                  />
                {/await}
              {:else if reqTab === 'proto' && reqProtoMode}
                {#await loadProtoPane()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then ProtoPane}
                  <ProtoPane
                    flow={effectiveFlow}
                    side="req"
                    mode={reqProtoMode}
                    text={reqBodyText}
                    contentType={reqContentType}
                    {onJumpTool}
                  />
                {/await}
              {:else if reqTab === 'hex'}
                {#await loadHexViewer()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then HexViewer}
                  <HexViewer
                    flowId={effectiveFlow.id}
                    side="req"
                    fallbackText={reqBodyText}
                    totalBytes={reqBodyTotalBytes || effectiveFlow.reqSize}
                    loadRemote={Boolean(effectiveFlow.reqBodyFile)}
                  />
                {/await}
              {:else if reqTab === 'raw'}
                <CodeViewer
                  side="req"
                  content={rawRequest}
                  lang="http-raw"
                  filename={`${reqFilename}-raw`}
                  loading={detailLoading || reqBodyLoading}
                  onOpenKv={(val) => openKv(t('detail.tab_raw'), val)}
                />
              {:else if reqTab === 'trailers'}
                <DetailHeadersPane
                  rows={effectiveFlow.reqTrailers ?? []}
                  side="req"
                  emptyText={t('dr.no_req_trailers')}
                  onInspectKv={(k, v, isK) => openKv(k, v, isK)}
                />
              {/if}
            </div>
          </div>

          <!-- CENTER REQUEST <-> RESPONSE SPLITTER -->
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <div
            class="wb-det-center-split"
            class:wb-det-center-active={draggingCenter}
            data-testid="wb-detail-center-splitter"
            role="separator"
            aria-orientation="vertical"
            aria-label={t('detail.splitter_tip')}
            tabindex="0"
            data-tip={t('detail.splitter_tip')}
            onpointerdown={centerSplitter.onpointerdown}
            onpointermove={centerSplitter.onpointermove}
            onpointerup={centerSplitter.onpointerup}
            onpointercancel={centerSplitter.onpointercancel}
            onkeydown={centerSplitter.onkeydown}
            ondblclick={() => {
              splitPct = 50;
              persistNumber(SPLIT_STORAGE_KEY, 50);
            }}
          ></div>

          <!-- RIGHT / RESPONSE PANE -->
          <div class="wb-det-pane" data-testid="wb-detail-pane-resp">
            <div class="wb-det-pane-head">
              <span class="wb-det-pane-title">{t('col.resp')}</span>
              {@render respBadges()}
            </div>

            <div class="wb-side-tabs" role="tablist" aria-label={t('col.resp')}>
              {#each visibleRespTabs as tid (tid)}
                <button
                  type="button"
                  role="tab"
                  aria-selected={respTab === tid}
                  class="wb-side-tab"
                  class:wb-side-tab-on={respTab === tid}
                  data-testid={`wb-resp-tab-${tid}`}
                  onclick={() => (respTab = tid)}
                >
                  {sideTabLabel('resp', tid)}
                </button>
              {/each}
            </div>

            <div class="wb-det-pane-body" class:wb-det-scroll={respTab === 'overview' || respTab === 'cookies'}>
              {#if respTab === 'overview'}
                <DetailOverviewPane
                  flow={effectiveFlow}
                  side="resp"
                  contentType={respContentType}
                  {onJumpTool}
                  onOpenFullBody={() => void loadFullBody('resp')}
                  onSaveRaw={() => void saveRawBinary('resp')}
                />
              {:else if respTab === 'headers'}
                <DetailHeadersPane
                  rows={respHeaders}
                  side="resp"
                  filterTestId="wb-detail-headers-filter-resp"
                  onInspectKv={(k, v, isK) => openKv(k, v, isK)}
                />
              {:else if respTab === 'cookies'}
                {#if respCookies.length === 0}
                  <div class="wb-det-empty">{t('dbt.no_set_cookie')}</div>
                {:else}
                  <table class="wb-det-table">
                    <thead>
                      <tr><th>{t('col.name')}</th><th>{t('bi.val_ph')}</th><th>{t('rs.ck_attrs')}</th></tr>
                    </thead>
                    <tbody>
                      {#each respCookies as ck, i (`rs-ck-${i}-${ck.name}`)}
                        <tr ondblclick={() => openKv(ck.name, ck.value)}>
                          <td class="wb-mono wb-ck-name">{ck.name}</td>
                          <td class="wb-mono wb-break">{ck.value}</td>
                          <td>
                            <div class="wb-ck-attrs">
                              {#if ck.path}<span class="wb-ck-chip wb-mono">Path={ck.path}</span>{/if}
                              {#if ck.domain}<span class="wb-ck-chip wb-mono">Domain={ck.domain}</span>{/if}
                              {#if ck.maxAge}<span class="wb-ck-chip wb-mono">Max-Age={ck.maxAge}</span>{/if}
                              {#if ck.sameSite}<span class="wb-ck-chip wb-mono">SameSite={ck.sameSite}</span>{/if}
                              {#if ck.expires}<span class="wb-ck-chip wb-mono">Expires={ck.expires}</span>{/if}
                              {#if ck.httpOnly}<span class="wb-ck-chip wb-mono">HttpOnly</span>{/if}
                              {#if ck.secure}<span class="wb-ck-chip wb-mono">Secure</span>{/if}
                            </div>
                          </td>
                        </tr>
                      {/each}
                    </tbody>
                  </table>
                {/if}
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
                {:else}
                  {#if respPreviewKind && !forceRespText}
                    <div class="wb-det-hint-bar">
                      <button type="button" class="wb-det-mini-pill" onclick={() => (forceRespText = true)}>
                        Force Text
                      </button>
                    </div>
                  {/if}
                  <CodeViewer
                    side="resp"
                    content={respEffectiveBodyText}
                    lang={respLang}
                    filename={respFilename}
                    emptyText={t('di.empty_resp_body')}
                    loading={detailLoading || respBodyLoading}
                    truncated={respBodyTruncated && diffOverrideText === null}
                    totalBytes={respBodyTotalBytes}
                    fullBodyLoading={respFullLoading}
                    hasRawBinary={Boolean(effectiveFlow.respBodyBase64 || effectiveFlow.respBodyFile || (effectiveFlow.respBodySize ?? 0) > 0)}
                    onLoadFullBody={() => void loadFullBody('resp')}
                    onSaveRawBinary={() => void saveRawBinary('resp')}
                    onOpenKv={(val) => openKv(t('detail.tab_resp_body'), val)}
                    onSwitchHex={() => (respTab = 'hex')}
                  />
                {/if}
              {:else if respTab === 'json'}
                {#await loadJsonTree()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then JsonTree}
                  <JsonTree
                    content={respEffectiveBodyText}
                    side="resp"
                    onInspectKv={(title, val, fmt) => openKv(title, val, false, fmt || 'auto')}
                  />
                {/await}
              {:else if respTab === 'preview' && respPreviewKind}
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
                    onSwitchHex={() => (respTab = 'hex')}
                    onSwitchRaw={() => { forceRespText = true; respTab = 'body'; }}
                  />
                {/await}
              {:else if respTab === 'proto' && respProtoMode}
                {#await loadProtoPane()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then ProtoPane}
                  <ProtoPane
                    flow={effectiveFlow}
                    side="resp"
                    mode={respProtoMode}
                    text={respBodyText}
                    contentType={respContentType}
                    {onJumpTool}
                  />
                {/await}
              {:else if respTab === 'hex'}
                {#await loadHexViewer()}
                  <div class="wb-det-empty">{t('fl.loading')}</div>
                {:then HexViewer}
                  <HexViewer
                    flowId={effectiveFlow.id}
                    side="resp"
                    fallbackText={respBodyText}
                    totalBytes={respBodyTotalBytes || effectiveFlow.respSize}
                    loadRemote={Boolean(effectiveFlow.respBodyFile)}
                  />
                {/await}
              {:else if respTab === 'raw'}
                <CodeViewer
                  side="resp"
                  content={rawResponse}
                  lang="http-raw"
                  filename={`${respFilename}-raw`}
                  loading={detailLoading || respBodyLoading}
                  onOpenKv={(val) => openKv(t('detail.tab_raw'), val)}
                />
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
    inset: -2px;
  }

  .wb-det-splitter:focus-visible {
    outline: none;
  }

  .wb-det-grip {
    width: 36px;
    height: 3px;
    border-radius: var(--wb-r-full);
    background: var(--wb-outline);
    opacity: 0.4;
    pointer-events: none;
    transition: opacity var(--wb-dur-state) var(--wb-ease-state), background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-splitter:hover .wb-det-grip,
  .wb-det-splitter:focus-visible .wb-det-grip,
  .wb-det-splitter-active .wb-det-grip {
    opacity: 0.95;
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

  .wb-det-tab-active .wb-det-tab-count {
    color: var(--wb-primary);
    background: var(--wb-primary-container);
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

  .wb-det-center-split {
    cursor: col-resize;
    position: relative;
    touch-action: none;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .wb-det-center-split::after {
    content: '';
    width: 2px;
    height: 28px;
    border-radius: 2px;
    background: var(--wb-outline-variant);
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-center-split:hover::after,
  .wb-det-center-active::after {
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

  .wb-det-pane-head {
    flex-shrink: 0;
    height: 30px;
    padding: 0 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    color: var(--wb-on-surface-variant);
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .wb-det-pane-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--wb-on-surface);
  }

  .wb-side-tabs {
    flex-shrink: 0;
    padding: 4px 6px;
    display: flex;
    align-items: center;
    gap: 3px;
    overflow-x: auto;
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .wb-side-tab {
    height: 22px;
    padding: 0 8px;
    border: 1px solid transparent;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: 11px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }

  .wb-side-tab:hover {
    color: var(--wb-on-surface);
    background: var(--wb-surface-container);
  }

  .wb-side-tab-on {
    background: var(--wb-surface-container-lowest);
    color: var(--wb-primary);
    border-color: var(--wb-outline-variant);
    font-weight: 600;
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

  .wb-det-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--wb-fs-sm);
  }

  .wb-det-table th,
  .wb-det-table td {
    padding: 6px 10px;
    text-align: left;
    vertical-align: top;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .wb-det-table thead th {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    background: var(--wb-surface-container-low);
    font-weight: 600;
  }

  .wb-ck-name { color: var(--wb-primary); font-weight: 500; white-space: nowrap; }
  .wb-ck-attrs { display: flex; flex-wrap: wrap; gap: 4px; }
  .wb-ck-chip {
    font-size: var(--wb-fs-xs);
    padding: 0 5px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container);
    border: 1px solid var(--wb-outline-variant);
    color: var(--wb-on-surface-variant);
    white-space: nowrap;
  }

  .wb-det-timing {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-radius: var(--wb-r-lg);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    overflow: hidden;
  }

  .wb-det-timing-body {
    flex: 1 1 auto;
    min-height: 0;
    padding: var(--wb-space-sm) var(--wb-space-md);
  }

  .wb-wf-rows { display: flex; flex-direction: column; gap: 11px; }
  .wb-wf-row {
    display: grid;
    grid-template-columns: 140px minmax(0, 1fr) 72px 46px;
    align-items: center;
    gap: 12px;
    font-size: var(--wb-fs-sm);
  }
  .wb-wf-label { color: var(--wb-on-surface-variant); font-weight: 500; }
  .wb-wf-track { position: relative; height: 10px; border-radius: var(--wb-r-full); background: var(--wb-surface-container); overflow: hidden; }
  .wb-wf-bar { position: absolute; top: 0; bottom: 0; border-radius: var(--wb-r-full); }
  .wb-wf-send { background: var(--wb-tertiary); }
  .wb-wf-ttfb { background: var(--wb-primary); }
  .wb-wf-download { background: var(--wb-success); }
  .wb-wf-total { position: static; background: var(--wb-secondary); }
  .wb-wf-total-row { padding-top: 8px; border-top: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant)); font-weight: 600; }
  .wb-wf-val, .wb-wf-pct { text-align: right; }
  .wb-wf-pct { color: var(--wb-on-surface-variant); }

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
  .wb-break { word-break: break-all; }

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
