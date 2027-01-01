<script lang="ts">
  // Full-Parity Split Request/Response Detail Inspector (Spec #1 / Ticket #5 / M1-Parity #21).
  // Features:
  // - Independent Request & Response segmented Tab bars with auto-shown dynamic tabs
  //   (Query / Trailers / Cookies / Early Hints / WS / SSE / TCP / Notices / Interceptor)
  // - Draggable Req<->Resp middle splitter + Bottom/Right dual layout toggle (Shift+Ctrl+])
  // - Maximize/restore + popout standalone /detail window
  // - LRU detail cache (20 entries / 16MB body LRU)
  // - Full body viewer matrix: Code (CM6), JSON Tree (BigInt lossless), Hex (16-byte interactive),
  //   Form/Multipart (charset-aware), Safe Media Preview (HTML/Image/SVG/Audio/Video/PDF/MD/Download)
  // - >256KB large body bar: Load Full, 256KB Range Hex, Force Text, Native Stream Save Raw Binary
  // - Rewrite/Breakpoint Actual/Original/Draft/Diff bar on Response
  // - #bodyMenu context menu + KvOverlay deep cell inspection
  import type { Component } from 'svelte';
  import { xwinSignals } from '../shell/desktop-lifecycle';
  import {
    buildRawRequest,
    buildRawResponse,
    detectCodeLanguage,
    getHeaderValue,
    parseRequestCookies,
    parseResponseSetCookies,
    type FlowDetail,
    type HeaderPair,
  } from '../../lib/flow-detail';
  import type { FlowSummary } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import { openNativeWindow } from '../../lib/shell';
  import Icon from '../../lib/ui/Icon.svelte';
  import KvOverlay, { type KvFormat } from '../../lib/ui/KvOverlay.svelte';
  import { createSplitterHandlers } from '../../lib/ui/splitter';
  import { toast, toastError } from '../../lib/ui/toast';
  import { sharedDetailCache } from '../detail/detail-cache';
  import { openBodyContextMenu } from '../detail/detail-ctx-menu';
  import DetailHeadersPane from '../detail/DetailHeadersPane.svelte';
  import DetailInterceptorPane from '../detail/DetailInterceptorPane.svelte';
  import DetailNoticesPane from '../detail/DetailNoticesPane.svelte';
  import DetailOverviewPane from '../detail/DetailOverviewPane.svelte';
  import CodeViewer from './CodeViewer.svelte';
  import {
    DEFAULT_BODY_PREVIEW_BYTES,
    fetchDecodedBody,
    fetchDecodedBodyFull,
    fetchFlowDetail,
    streamSaveBody,
  } from './detail-api';
  import { formatBytes, methodTone, statusTone } from './format';

  type SideTabId =
    | 'overview'
    | 'headers'
    | 'query'
    | 'trailers'
    | 'cookies'
    | 'early'
    | 'body'
    | 'raw'
    | 'ws'
    | 'sse'
    | 'tcp'
    | 'notices'
    | 'interceptor';

  type BodyMode = 'code' | 'json' | 'hex' | 'structured' | 'preview';
  type DockLayout = 'bottom' | 'right';

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type AnyComp = Component<any>;

  const HEIGHT_STORAGE_KEY = 'qing.wb.detailHeight';
  const SPLIT_STORAGE_KEY = 'qing.wb.detailSplitPct';
  const LAYOUT_STORAGE_KEY = 'qing.wb.detailLayout';
  const DEFAULT_HEIGHT = 340;
  const MIN_HEIGHT = 180;

  interface Props {
    flow: FlowSummary;
    onClose?: () => void;
    onJumpTool?: (toolId: string, ctx?: Record<string, unknown>) => void;
  }

  let { flow, onClose, onJumpTool }: Props = $props();

  function loadNum(key: string, fallback: number, min: number, max: number): number {
    try {
      const n = Number(localStorage.getItem(key));
      if (Number.isFinite(n)) return Math.min(max, Math.max(min, n));
    } catch {
      /* ignore */
    }
    return fallback;
  }

  function saveStr(key: string, val: string): void {
    try {
      localStorage.setItem(key, val);
    } catch {
      /* ignore */
    }
  }

  function loadLayout(): DockLayout {
    try {
      return localStorage.getItem(LAYOUT_STORAGE_KEY) === 'right' ? 'right' : 'bottom';
    } catch {
      return 'bottom';
    }
  }

  let inspectorEl = $state<HTMLElement | null>(null);
  let dockLayout = $state<DockLayout>(loadLayout());
  let maximized = $state(false);
  let heightPx = $state(loadNum(HEIGHT_STORAGE_KEY, DEFAULT_HEIGHT, MIN_HEIGHT, 900));
  let splitPct = $state(loadNum(SPLIT_STORAGE_KEY, 50, 22, 78));
  let draggingOuter = $state(false);
  let draggingMid = $state(false);

  let reqTab = $state<SideTabId>('headers');
  let respTab = $state<SideTabId>('body');
  let reqBodyMode = $state<BodyMode>('code');
  let respBodyMode = $state<BodyMode>('code');
  let reqForceText = $state(false);
  let respForceText = $state(false);
  let diffMode = $state<'actual' | 'orig' | 'draft' | 'diff'>('actual');
  let diffText = $state<string | null>(null);

  let detail = $state<FlowDetail | null>(null);
  let detailLoading = $state(false);
  let detailError = $state('');

  let reqBodyText = $state('');
  let respBodyText = $state('');
  let reqBodyLoading = $state(false);
  let respBodyLoading = $state(false);
  let reqBodyTruncated = $state(false);
  let respBodyTruncated = $state(false);
  let reqBodyTotalBytes = $state(0);
  let respBodyTotalBytes = $state(0);

  // Lazy heavy viewers
  let JsonTreeComp = $state<AnyComp | null>(null);
  let HexViewerComp = $state<AnyComp | null>(null);
  let StructuredComp = $state<AnyComp | null>(null);
  let MediaPreviewComp = $state<AnyComp | null>(null);
  let LivePaneComp = $state<AnyComp | null>(null);
  let DiffBarComp = $state<AnyComp | null>(null);

  // KvOverlay
  let kvOpen = $state(false);
  let kvTitle = $state('');
  let kvValue = $state('');
  let kvIsKey = $state(false);
  let kvFormat = $state<KvFormat>('auto');

  function inspectKv(title: string, value: string, isKeyOrFmt?: boolean | KvFormat): void {
    kvTitle = title;
    kvValue = value;
    kvIsKey = isKeyOrFmt === true;
    kvFormat = typeof isKeyOrFmt === 'string' ? isKeyOrFmt : 'auto';
    kvOpen = true;
  }

  let effectiveFlow = $derived<FlowDetail>(detail && detail.id === flow.id ? detail : flow);
  let reqHeaders = $derived<HeaderPair[]>(effectiveFlow.reqHeaders ?? []);
  let respHeaders = $derived<HeaderPair[]>(effectiveFlow.respHeaders ?? []);
  let reqTrailers = $derived<HeaderPair[]>(effectiveFlow.reqTrailers ?? []);
  let respTrailers = $derived<HeaderPair[]>(effectiveFlow.respTrailers ?? []);
  let earlyHints = $derived(effectiveFlow.earlyHints ?? []);
  let reqCookies = $derived(parseRequestCookies(reqHeaders));
  let respCookies = $derived(parseResponseSetCookies(respHeaders));
  let hasQuery = $derived((effectiveFlow.url || effectiveFlow.path || '').includes('?'));
  let displayUrl = $derived(effectiveFlow.url || `${effectiveFlow.host || ''}${effectiveFlow.path || '/'}`);

  let reqContentType = $derived(
    getHeaderValue(reqHeaders, 'content-type') || effectiveFlow.reqContentType || '',
  );
  let respContentType = $derived(
    getHeaderValue(respHeaders, 'content-type') || effectiveFlow.respContentType || '',
  );

  let isWs = $derived(Boolean(effectiveFlow.isWebSocket || getHeaderValue(reqHeaders, 'upgrade').toLowerCase().includes('websocket')));
  let isSse = $derived(respContentType.toLowerCase().includes('text/event-stream'));
  let isTcp = $derived(Boolean(effectiveFlow.tunnel || (effectiveFlow.protocol || '').toLowerCase() === 'tcp'));
  let hasNotices = $derived(Boolean((effectiveFlow.notes?.length ?? 0) > 0 || (effectiveFlow.scriptLogs?.length ?? 0) > 0));
  let hasInterceptors = $derived(Boolean((effectiveFlow.interceptorHits?.length ?? 0) > 0 || (effectiveFlow.interceptors?.length ?? 0) > 0 || effectiveFlow.gatewayAction));
  let hasDiff = $derived(Boolean(effectiveFlow.hasRespOrig || effectiveFlow.respOrig || effectiveFlow.respDraft));

  let reqLang = $derived(detectCodeLanguage(reqContentType, effectiveFlow.path || effectiveFlow.url, reqBodyText));
  let respLang = $derived(detectCodeLanguage(respContentType, effectiveFlow.path || effectiveFlow.url, diffText ?? respBodyText));
  let isReqJson = $derived(reqLang === 'json');
  let isRespJson = $derived(respLang === 'json');
  let isReqStructured = $derived(/x-www-form-urlencoded|multipart\/form-data/i.test(reqContentType));
  let isRespStructured = $derived(/x-www-form-urlencoded|multipart\/form-data/i.test(respContentType));
  let isRespPreviewable = $derived(/text\/html|image\/|audio\/|video\/|application\/pdf|text\/markdown/i.test(respContentType));

  let rawRequest = $derived(buildRawRequest(effectiveFlow, reqBodyText));
  let rawResponse = $derived(buildRawResponse(effectiveFlow, respBodyText));
  let reqFilename = $derived(`${effectiveFlow.host || 'request'}-${effectiveFlow.id}-req`);
  let respFilename = $derived(`${effectiveFlow.host || 'response'}-${effectiveFlow.id}-resp`);

  let mTone = $derived(methodTone(effectiveFlow.method));
  let sTone = $derived(statusTone(effectiveFlow.statusCode, effectiveFlow.pending));

  let reqTabs = $derived.by<Array<{ id: SideTabId; label: string; count?: number }>>(() => {
    const out: Array<{ id: SideTabId; label: string; count?: number }> = [
      { id: 'overview', label: t('detail.tab_overview') },
      { id: 'headers', label: t('diff.fmt_headers'), count: reqHeaders.length },
    ];
    if (hasQuery) out.push({ id: 'query', label: 'Query' });
    if (reqCookies.length > 0) out.push({ id: 'cookies', label: 'Cookies', count: reqCookies.length });
    if (reqTrailers.length > 0) out.push({ id: 'trailers', label: 'Trailers', count: reqTrailers.length });
    out.push({ id: 'body', label: t('al.cat_body') });
    out.push({ id: 'raw', label: t('detail.tab_raw') });
    if (isWs) out.push({ id: 'ws', label: 'WS' });
    if (isTcp) out.push({ id: 'tcp', label: 'TCP' });
    return out;
  });

  let respTabs = $derived.by<Array<{ id: SideTabId; label: string; count?: number }>>(() => {
    const out: Array<{ id: SideTabId; label: string; count?: number }> = [
      { id: 'overview', label: t('detail.tab_overview') },
      { id: 'headers', label: t('diff.fmt_headers'), count: respHeaders.length },
    ];
    if (earlyHints.length > 0) out.push({ id: 'early', label: '1xx', count: earlyHints.length });
    if (respCookies.length > 0) out.push({ id: 'cookies', label: 'Set-Cookie', count: respCookies.length });
    if (respTrailers.length > 0) out.push({ id: 'trailers', label: 'Trailers', count: respTrailers.length });
    out.push({ id: 'body', label: t('al.cat_body') });
    out.push({ id: 'raw', label: t('detail.tab_raw') });
    if (isWs) out.push({ id: 'ws', label: 'WS' });
    if (isSse) out.push({ id: 'sse', label: 'SSE' });
    if (isTcp) out.push({ id: 'tcp', label: 'TCP' });
    if (hasNotices) out.push({ id: 'notices', label: 'Notices' });
    if (hasInterceptors) out.push({ id: 'interceptor', label: 'Interceptor' });
    return out;
  });

  // Lazy loaders
  async function ensureJsonTree(): Promise<void> {
    if (!JsonTreeComp) JsonTreeComp = (await import('../detail/DetailJsonTree.svelte')).default;
  }
  async function ensureHexViewer(): Promise<void> {
    if (!HexViewerComp) HexViewerComp = (await import('../detail/DetailHexViewer.svelte')).default;
  }
  async function ensureStructured(): Promise<void> {
    if (!StructuredComp) StructuredComp = (await import('../detail/DetailStructuredPane.svelte')).default;
  }
  async function ensureMediaPreview(): Promise<void> {
    if (!MediaPreviewComp) MediaPreviewComp = (await import('../detail/DetailMediaPreview.svelte')).default;
  }
  async function ensureLivePane(): Promise<void> {
    if (!LivePaneComp) LivePaneComp = (await import('../detail/DetailLivePane.svelte')).default;
  }
  async function ensureDiffBar(): Promise<void> {
    if (!DiffBarComp) DiffBarComp = (await import('../detail/DetailDiffBar.svelte')).default;
  }

  $effect(() => {
    if (reqBodyMode === 'json' || respBodyMode === 'json') void ensureJsonTree();
    if (reqBodyMode === 'hex' || respBodyMode === 'hex') void ensureHexViewer();
    if (reqBodyMode === 'structured' || respBodyMode === 'structured' || reqTab === 'query') void ensureStructured();
    if (reqBodyMode === 'preview' || respBodyMode === 'preview') void ensureMediaPreview();
    if (reqTab === 'ws' || reqTab === 'tcp' || respTab === 'ws' || respTab === 'sse' || respTab === 'tcp') void ensureLivePane();
    if (hasDiff && respTab === 'body') void ensureDiffBar();
  });

  // Fetch flow detail (with LRU cache)
  $effect(() => {
    const flowId = flow.id;
    const ctrl = new AbortController();
    detailError = '';
    reqBodyText = '';
    respBodyText = '';
    reqBodyTruncated = false;
    respBodyTruncated = false;
    reqBodyTotalBytes = 0;
    respBodyTotalBytes = 0;
    reqForceText = false;
    respForceText = false;
    diffMode = 'actual';
    diffText = null;

    const cached = sharedDetailCache.getDetail(flowId);
    if (cached) {
      detail = cached;
      detailLoading = false;
    } else {
      detail = null;
      detailLoading = true;
      void fetchFlowDetail(flowId, ctrl.signal)
        .then((d) => {
          if (ctrl.signal.aborted) return;
          sharedDetailCache.setDetail(d);
          detail = d;
        })
        .catch((err) => {
          if (ctrl.signal.aborted) return;
          detailError = err instanceof Error ? err.message : String(err);
        })
        .finally(() => {
          if (!ctrl.signal.aborted) detailLoading = false;
        });
    }

    const cachedReq = sharedDetailCache.getBody(flowId, 'req', 'preview');
    if (cachedReq) {
      reqBodyText = cachedReq.text;
      reqBodyTruncated = cachedReq.isPreview;
      reqBodyTotalBytes = cachedReq.totalBytes;
    } else {
      reqBodyLoading = true;
      void fetchDecodedBody(flowId, 'req', DEFAULT_BODY_PREVIEW_BYTES, ctrl.signal)
        .then((res) => {
          if (ctrl.signal.aborted) return;
          reqBodyText = res.text;
          reqBodyTruncated = res.isPreview;
          reqBodyTotalBytes = res.totalBytes;
          sharedDetailCache.setBody(flowId, 'req', 'preview', {
            text: res.text,
            isPreview: res.isPreview,
            totalBytes: res.totalBytes,
            contentType: res.contentType,
          });
        })
        .catch(() => {})
        .finally(() => {
          if (!ctrl.signal.aborted) reqBodyLoading = false;
        });
    }

    const cachedResp = sharedDetailCache.getBody(flowId, 'resp', 'preview');
    if (cachedResp) {
      respBodyText = cachedResp.text;
      respBodyTruncated = cachedResp.isPreview;
      respBodyTotalBytes = cachedResp.totalBytes;
    } else {
      respBodyLoading = true;
      void fetchDecodedBody(flowId, 'resp', DEFAULT_BODY_PREVIEW_BYTES, ctrl.signal)
        .then((res) => {
          if (ctrl.signal.aborted) return;
          respBodyText = res.text;
          respBodyTruncated = res.isPreview;
          respBodyTotalBytes = res.totalBytes;
          sharedDetailCache.setBody(flowId, 'resp', 'preview', {
            text: res.text,
            isPreview: res.isPreview,
            totalBytes: res.totalBytes,
            contentType: res.contentType,
          });
        })
        .catch(() => {})
        .finally(() => {
          if (!ctrl.signal.aborted) respBodyLoading = false;
        });
    }

    return () => ctrl.abort();
  });

  // Shift+Ctrl+] toggles bottom <-> right layout
  $effect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === ']') {
        e.preventDefault();
        toggleLayout();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function toggleLayout(): void {
    dockLayout = dockLayout === 'bottom' ? 'right' : 'bottom';
    saveStr(LAYOUT_STORAGE_KEY, dockLayout);
  }

  function popoutDetail(): void {
    xwinSignals.detailFlowRef.set({ id: flow.id, ts: Date.now() });
    void openNativeWindow('openDetailWindow', undefined, {
      onUnavailable: () => toast(t('detail.window_unsupported')),
    });
  }

  async function loadFullBody(side: 'req' | 'resp'): Promise<void> {
    if (side === 'req') reqBodyLoading = true;
    else respBodyLoading = true;
    try {
      const res = await fetchDecodedBodyFull(flow.id, side);
      if (side === 'req') {
        reqBodyText = res.text;
        reqBodyTruncated = res.isPreview;
        reqBodyTotalBytes = res.totalBytes;
      } else {
        respBodyText = res.text;
        respBodyTruncated = res.isPreview;
        respBodyTotalBytes = res.totalBytes;
      }
    } catch (err) {
      toastError(t('cap.op_failed'), err);
    } finally {
      if (side === 'req') reqBodyLoading = false;
      else respBodyLoading = false;
    }
  }

  async function saveRaw(side: 'req' | 'resp'): Promise<void> {
    const fname = side === 'req' ? reqFilename : respFilename;
    try {
      await streamSaveBody(flow.id, side, fname, { decoded: false });
    } catch (err) {
      toastError(t('cap.op_failed'), err);
    }
  }

  function handleBodyCtx(e: MouseEvent, side: 'req' | 'resp'): void {
    e.preventDefault();
    const text = side === 'req' ? reqBodyText : (diffText ?? respBodyText);
    const sel = window.getSelection()?.toString() ?? '';
    openBodyContextMenu({
      x: e.clientX,
      y: e.clientY,
      text,
      selection: sel,
      side,
      isJson: side === 'req' ? isReqJson : isRespJson,
      hasRawBinary: true,
      onSaveRawBinary: () => void saveRaw(side),
      onOpenKv: (v) => inspectKv(side === 'req' ? 'Request Body' : 'Response Body', v, 'auto'),
      onSwitchTab: (id) => {
        if (side === 'req') reqTab = id as SideTabId;
        else respTab = id as SideTabId;
      },
    });
  }

  const outerSplitter = createSplitterHandlers({
    axis: 'y',
    direction: -1,
    getSize: () => heightPx,
    setSize: (next) => (heightPx = next),
    clamp: (raw) => Math.min(760, Math.max(MIN_HEIGHT, raw)),
    onActiveChange: (active) => (draggingOuter = active),
    onCommit: (finalSize) => saveStr(HEIGHT_STORAGE_KEY, String(Math.round(finalSize))),
  });

  const midSplitter = createSplitterHandlers({
    axis: 'x',
    direction: 1,
    getSize: () => ((inspectorEl?.clientWidth || 800) * splitPct) / 100,
    setSize: (px) => {
      const w = inspectorEl?.clientWidth || 800;
      splitPct = Math.min(78, Math.max(22, (px / w) * 100));
    },
    clamp: (px) => {
      const w = inspectorEl?.clientWidth || 800;
      return Math.min(w * 0.78, Math.max(w * 0.22, px));
    },
    onActiveChange: (active) => (draggingMid = active),
    onCommit: () => saveStr(SPLIT_STORAGE_KEY, String(Math.round(splitPct))),
  });
</script>

<section
  class="fdi"
  class:fdi-right={dockLayout === 'right'}
  class:fdi-max={maximized}
  data-testid="wb-detail-inspector"
  bind:this={inspectorEl}
  style={maximized || dockLayout === 'right' ? undefined : `height: ${heightPx}px;`}
>
  {#if !maximized && dockLayout === 'bottom'}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="fdi-drag-top"
      class:fdi-dragging={draggingOuter}
      role="separator"
      aria-orientation="horizontal"
      tabindex="0"
      onpointerdown={outerSplitter.onpointerdown}
      onpointermove={outerSplitter.onpointermove}
      onpointerup={outerSplitter.onpointerup}
      onpointercancel={outerSplitter.onpointercancel}
      onkeydown={outerSplitter.onkeydown}
    >
      <span class="fdi-grip"></span>
    </div>
  {/if}

  <header class="fdi-head">
    <span class={`fdi-method wb-method-${mTone}`}>{effectiveFlow.method}</span>
    <span class={`fdi-status wb-status-${sTone} wb-mono`}>
      {effectiveFlow.pending ? '...' : effectiveFlow.statusCode || '-'}
    </span>
    <span class="fdi-url wb-mono" data-tip={displayUrl}>{displayUrl}</span>
    {#if detailLoading}<span class="fdi-meta">...</span>{/if}
    {#if detailError}<span class="fdi-err">{detailError}</span>{/if}
    <span class="fdi-spacer"></span>
    <button type="button" class="fdi-icon-btn" data-tip="Bottom / Right (Ctrl+Shift+])" onclick={toggleLayout}>
      <Icon name={dockLayout === 'bottom' ? 'ic_action_raw' : 'ic_action_table'} />
    </button>
    <button type="button" class="fdi-icon-btn" data-tip={maximized ? t('window.restore') : t('window.maximize')} onclick={() => (maximized = !maximized)}>
      <Icon name="ic_action_expand" />
    </button>
    <button type="button" class="fdi-icon-btn" data-tip={t('win.title.detailwin')} onclick={popoutDetail}>
      <Icon name="ic_windows_maximum" />
    </button>
    {#if onClose}
      <button type="button" class="fdi-icon-btn" data-testid="wb-detail-close" aria-label={t('common.close')} onclick={onClose}>
        <Icon name="ic_action_cancel" />
      </button>
    {/if}
  </header>

  <div class="fdi-panes" style={`--fdi-split: ${splitPct}%;`}>
    <!-- Request Pane -->
    <div class="fdi-pane" data-testid="wb-detail-req-pane">
      <div class="fdi-tabs" role="tablist">
        {#each reqTabs as tab (tab.id)}
          <button
            type="button"
            class="fdi-tab"
            class:fdi-tab-on={reqTab === tab.id}
            role="tab"
            aria-selected={reqTab === tab.id}
            onclick={() => (reqTab = tab.id)}
          >
            <span>{tab.label}</span>
            {#if tab.count !== undefined && tab.count > 0}
              <span class="fdi-badge wb-mono">{tab.count}</span>
            {/if}
          </button>
        {/each}
      </div>

      <div class="fdi-pane-body">
        {#if reqTab === 'overview'}
          <DetailOverviewPane
            flow={effectiveFlow}
            side="req"
            contentType={reqContentType}
            {onJumpTool}
            onOpenFullBody={() => void loadFullBody('req')}
            onSaveRaw={() => void saveRaw('req')}
          />
        {:else if reqTab === 'headers'}
          <DetailHeadersPane rows={reqHeaders} side="req" onInspectKv={inspectKv} />
        {:else if reqTab === 'query'}
          {#if StructuredComp}
            <StructuredComp kind="query" url={displayUrl} onInspectKv={inspectKv} />
          {/if}
        {:else if reqTab === 'cookies'}
          <DetailHeadersPane rows={reqCookies.map((c) => [c.name, c.value] as HeaderPair)} side="req" testId="detail-cookies-req" onInspectKv={inspectKv} />
        {:else if reqTab === 'trailers'}
          <DetailHeadersPane rows={reqTrailers} side="req" testId="detail-trailers-req" onInspectKv={inspectKv} />
        {:else if reqTab === 'ws' && LivePaneComp}
          <LivePaneComp flowId={flow.id} kind="ws" />
        {:else if reqTab === 'tcp' && LivePaneComp}
          <LivePaneComp flowId={flow.id} kind="tcp" />
        {:else if reqTab === 'raw'}
          <CodeViewer side="req" content={rawRequest} lang="text" filename={`${reqFilename}.http`} />
        {:else}
          <div class="fdi-body-toolbar">
            {#each (['code', 'json', 'hex', 'structured', 'preview'] as BodyMode[]) as m (m)}
              {#if m === 'code' || m === 'hex' || (m === 'json' && isReqJson) || (m === 'structured' && isReqStructured) || (m === 'preview' && reqContentType.startsWith('image/'))}
                <button
                  type="button"
                  class="fdi-mode"
                  class:fdi-mode-on={reqBodyMode === m}
                  onclick={() => (reqBodyMode = m)}
                >
                  {m === 'code' ? 'Code' : m === 'json' ? 'JSON' : m === 'hex' ? 'Hex' : m === 'structured' ? 'Form' : 'Preview'}
                </button>
              {/if}
            {/each}
            <span class="fdi-spacer"></span>
            {#if reqBodyTruncated}
              <button type="button" class="fdi-mode" onclick={() => void loadFullBody('req')}>
                {t('di.ws_act_full')} ({formatBytes(reqBodyTotalBytes)})
              </button>
              <button type="button" class="fdi-mode" onclick={() => { reqForceText = true; reqBodyMode = 'code'; }}>
                Text
              </button>
            {/if}
            <button type="button" class="fdi-mode" onclick={() => void saveRaw('req')}>
              <Icon name="ic_action_download" />
            </button>
          </div>
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="fdi-body-stage" oncontextmenu={(e) => handleBodyCtx(e, 'req')}>
            {#if reqBodyMode === 'json' && JsonTreeComp}
              <JsonTreeComp content={reqBodyText} side="req" onInspectKv={inspectKv} />
            {:else if reqBodyMode === 'hex' && HexViewerComp}
              <HexViewerComp flowId={flow.id} side="req" fallbackText={reqBodyText} totalBytes={reqBodyTotalBytes} loadRemote={reqBodyTruncated} />
            {:else if reqBodyMode === 'structured' && StructuredComp}
              <StructuredComp
                kind={/multipart/i.test(reqContentType) ? 'multipart' : 'form'}
                text={reqBodyText}
                contentType={reqContentType}
                onInspectKv={inspectKv}
              />
            {:else if reqBodyMode === 'preview' && MediaPreviewComp}
              <MediaPreviewComp flowId={flow.id} side="req" contentType={reqContentType} bodyText={reqBodyText} totalBytes={reqBodyTotalBytes} url={displayUrl} filename={reqFilename} />
            {:else if reqBodyLoading && !reqBodyText}
              <div class="fdi-empty">...</div>
            {:else}
              <CodeViewer side="req" content={reqBodyText} lang={reqForceText ? 'text' : reqLang} filename={reqFilename} truncated={reqBodyTruncated} totalBytes={reqBodyTotalBytes} />
            {/if}
          </div>
        {/if}
      </div>
    </div>

    <!-- Draggable Middle Splitter -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="fdi-mid-split"
      class:fdi-dragging={draggingMid}
      role="separator"
      aria-orientation="vertical"
      tabindex="0"
      onpointerdown={midSplitter.onpointerdown}
      onpointermove={midSplitter.onpointermove}
      onpointerup={midSplitter.onpointerup}
      onpointercancel={midSplitter.onpointercancel}
      onkeydown={midSplitter.onkeydown}
    ></div>

    <!-- Response Pane -->
    <div class="fdi-pane" data-testid="wb-detail-resp-pane">
      <div class="fdi-tabs" role="tablist">
        {#each respTabs as tab (tab.id)}
          <button
            type="button"
            class="fdi-tab"
            class:fdi-tab-on={respTab === tab.id}
            role="tab"
            aria-selected={respTab === tab.id}
            onclick={() => (respTab = tab.id)}
          >
            <span>{tab.label}</span>
            {#if tab.count !== undefined && tab.count > 0}
              <span class="fdi-badge wb-mono">{tab.count}</span>
            {/if}
          </button>
        {/each}
      </div>

      <div class="fdi-pane-body">
        {#if respTab === 'overview'}
          <DetailOverviewPane
            flow={effectiveFlow}
            side="resp"
            contentType={respContentType}
            {onJumpTool}
            onOpenFullBody={() => void loadFullBody('resp')}
            onSaveRaw={() => void saveRaw('resp')}
          />
        {:else if respTab === 'headers'}
          <DetailHeadersPane rows={respHeaders} side="resp" onInspectKv={inspectKv} />
        {:else if respTab === 'early'}
          <DetailHeadersPane rows={[]} earlyHints={earlyHints} side="resp" testId="detail-early-resp" onInspectKv={inspectKv} />
        {:else if respTab === 'cookies'}
          <DetailHeadersPane rows={respCookies.map((c) => [c.name, c.value] as HeaderPair)} side="resp" testId="detail-cookies-resp" onInspectKv={inspectKv} />
        {:else if respTab === 'trailers'}
          <DetailHeadersPane rows={respTrailers} side="resp" testId="detail-trailers-resp" onInspectKv={inspectKv} />
        {:else if respTab === 'notices'}
          <DetailNoticesPane flow={effectiveFlow} {onJumpTool} onInspectKv={inspectKv} />
        {:else if respTab === 'interceptor'}
          <DetailInterceptorPane flow={effectiveFlow} {onJumpTool} />
        {:else if respTab === 'ws' && LivePaneComp}
          <LivePaneComp flowId={flow.id} kind="ws" />
        {:else if respTab === 'sse' && LivePaneComp}
          <LivePaneComp flowId={flow.id} kind="sse" />
        {:else if respTab === 'tcp' && LivePaneComp}
          <LivePaneComp flowId={flow.id} kind="tcp" />
        {:else if respTab === 'raw'}
          <CodeViewer side="resp" content={rawResponse} lang="text" filename={`${respFilename}.http`} />
        {:else}
          {#if hasDiff && DiffBarComp}
            <DiffBarComp
              flow={effectiveFlow}
              actualText={respBodyText}
              bind:activeMode={diffMode}
              onModeChange={(_m: string, txt?: string) => {
                diffText = txt ?? null;
              }}
            />
          {/if}
          <div class="fdi-body-toolbar">
            {#each (['code', 'json', 'hex', 'structured', 'preview'] as BodyMode[]) as m (m)}
              {#if m === 'code' || m === 'hex' || (m === 'json' && isRespJson) || (m === 'structured' && isRespStructured) || (m === 'preview' && isRespPreviewable)}
                <button
                  type="button"
                  class="fdi-mode"
                  class:fdi-mode-on={respBodyMode === m}
                  onclick={() => (respBodyMode = m)}
                >
                  {m === 'code' ? 'Code' : m === 'json' ? 'JSON' : m === 'hex' ? 'Hex' : m === 'structured' ? 'Form' : 'Preview'}
                </button>
              {/if}
            {/each}
            <span class="fdi-spacer"></span>
            {#if respBodyTruncated}
              <button type="button" class="fdi-mode" onclick={() => void loadFullBody('resp')}>
                {t('di.ws_act_full')} ({formatBytes(respBodyTotalBytes)})
              </button>
              <button type="button" class="fdi-mode" onclick={() => { respForceText = true; respBodyMode = 'code'; }}>
                Text
              </button>
            {/if}
            <button type="button" class="fdi-mode" onclick={() => void saveRaw('resp')}>
              <Icon name="ic_action_download" />
            </button>
          </div>
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="fdi-body-stage" oncontextmenu={(e) => handleBodyCtx(e, 'resp')}>
            {#if respBodyMode === 'json' && JsonTreeComp}
              <JsonTreeComp content={diffText ?? respBodyText} side="resp" onInspectKv={inspectKv} />
            {:else if respBodyMode === 'hex' && HexViewerComp}
              <HexViewerComp flowId={flow.id} side="resp" fallbackText={diffText ?? respBodyText} totalBytes={respBodyTotalBytes} loadRemote={respBodyTruncated} />
            {:else if respBodyMode === 'structured' && StructuredComp}
              <StructuredComp
                kind={/multipart/i.test(respContentType) ? 'multipart' : 'form'}
                text={diffText ?? respBodyText}
                contentType={respContentType}
                onInspectKv={inspectKv}
              />
            {:else if respBodyMode === 'preview' && MediaPreviewComp}
              <MediaPreviewComp flowId={flow.id} side="resp" contentType={respContentType} bodyText={diffText ?? respBodyText} totalBytes={respBodyTotalBytes} statusCode={effectiveFlow.statusCode} url={displayUrl} filename={respFilename} />
            {:else if respBodyLoading && !respBodyText}
              <div class="fdi-empty">...</div>
            {:else}
              <CodeViewer side="resp" content={diffText ?? respBodyText} lang={respForceText ? 'text' : respLang} filename={respFilename} truncated={respBodyTruncated} totalBytes={respBodyTotalBytes} />
            {/if}
          </div>
        {/if}
      </div>
    </div>
  </div>
</section>

<KvOverlay bind:open={kvOpen} title={kvTitle} value={kvValue} isKey={kvIsKey} format={kvFormat} />

<style>
  .fdi {
    position: relative;
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    min-height: 180px;
    border-radius: var(--wb-r-lg);
    background: var(--wb-surface-container-low);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-card);
    overflow: hidden;
  }
  .fdi-max { flex: 1 1 auto !important; height: 100% !important; }
  .fdi-right { width: 52%; min-width: 380px; height: 100%; }
  .fdi-drag-top {
    height: 8px; flex-shrink: 0; cursor: row-resize; display: flex; align-items: center; justify-content: center;
    background: transparent;
  }
  .fdi-grip { width: 34px; height: 3px; border-radius: 99px; background: var(--wb-outline-variant); }
  .fdi-drag-top:hover .fdi-grip, .fdi-dragging .fdi-grip { background: var(--wb-primary); }
  .fdi-head {
    display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 10px;
    border-bottom: 1px solid var(--wb-outline-variant); flex-shrink: 0; font-size: var(--wb-fs-sm);
  }
  .fdi-method { font-weight: 700; font-size: var(--wb-fs-xs); }
  .fdi-status { font-weight: 600; font-size: var(--wb-fs-xs); }
  .fdi-url { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--wb-on-surface); min-width: 0; }
  .fdi-meta { font-size: var(--wb-fs-xs); color: var(--wb-on-surface-variant); }
  .fdi-err { font-size: var(--wb-fs-xs); color: var(--wb-error); }
  .fdi-spacer { flex: 1 1 auto; }
  .fdi-icon-btn {
    width: 24px; height: 24px; border: 0; background: transparent; border-radius: var(--wb-r-xs);
    color: var(--wb-on-surface-variant); display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
  }
  .fdi-icon-btn:hover { background: var(--wb-surface-container-high); color: var(--wb-on-surface); }
  .fdi-icon-btn :global(svg) { width: 14px; height: 14px; }
  .fdi-panes { flex: 1 1 auto; min-height: 0; display: flex; }
  .fdi-pane { flex: 0 0 calc(var(--fdi-split) - 3px); min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  .fdi-pane:last-child { flex: 1 1 0; }
  .fdi-mid-split {
    flex: 0 0 6px; cursor: col-resize; position: relative;
    background: transparent;
  }
  .fdi-mid-split::after {
    content: ''; position: absolute; top: 0; bottom: 0; left: 2.5px; width: 1px; background: var(--wb-outline-variant);
  }
  .fdi-mid-split:hover::after, .fdi-mid-split.fdi-dragging::after { background: var(--wb-primary); width: 2px; }
  .fdi-tabs {
    display: flex; align-items: center; gap: 2px; padding: 4px 6px; flex-shrink: 0;
    border-bottom: 1px solid var(--wb-outline-variant); overflow-x: auto; background: var(--wb-surface-container);
  }
  .fdi-tab {
    display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px;
    border: 0; border-radius: var(--wb-r-xs); background: transparent; color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs); font-weight: 500; cursor: pointer; white-space: nowrap;
  }
  .fdi-tab:hover { background: var(--wb-surface-container-high); color: var(--wb-on-surface); }
  .fdi-tab-on { background: var(--wb-surface-container-lowest); color: var(--wb-primary); box-shadow: var(--wb-shadow-pill); }
  .fdi-badge { font-size: 10px; opacity: 0.78; }
  .fdi-pane-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  .fdi-body-toolbar {
    display: flex; align-items: center; gap: 4px; padding: 3px 6px; flex-shrink: 0;
    border-bottom: 1px solid var(--wb-outline-variant); background: var(--wb-surface-container-low);
  }
  .fdi-mode {
    display: inline-flex; align-items: center; gap: 3px; height: 20px; padding: 0 6px;
    border: 1px solid transparent; border-radius: var(--wb-r-xs); background: transparent;
    color: var(--wb-on-surface-variant); font-size: 11px; cursor: pointer;
  }
  .fdi-mode:hover { background: var(--wb-surface-container-high); }
  .fdi-mode-on { background: var(--wb-primary-container); color: var(--wb-on-primary-container); border-color: color-mix(in srgb, var(--wb-primary) 35%, transparent); }
  .fdi-mode :global(svg) { width: 12px; height: 12px; }
  .fdi-body-stage { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  .fdi-empty { padding: 20px; text-align: center; color: var(--wb-on-surface-variant); font-size: var(--wb-fs-xs); }
</style>
