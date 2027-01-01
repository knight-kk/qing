<script lang="ts">
  // Split Request/Response Detail Inspector (Spec #1 / Ticket #5).
  // Features a pointer-captured draggable horizontal splitter (persisted in
  // localStorage['qing.wb.detailHeight']), 6 semantic sub-tabs (overview, headers,
  // body, raw, cookies, timing), side-by-side Request | Response columns, and
  // lazy-loaded CodeMirror 6 viewing via CodeViewer.svelte.
  import {
    buildRawRequest,
    buildRawResponse,
    computeTimingBreakdown,
    detectCodeLanguage,
    getHeaderValue,
    parseRequestCookies,
    parseResponseSetCookies,
    type FlowDetail,
    type HeaderPair,
  } from '../../lib/flow-detail';
  import type { FlowSummary } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import { createSplitterHandlers } from '../../lib/ui/splitter';
  import CodeViewer from './CodeViewer.svelte';
  import {
    DEFAULT_BODY_PREVIEW_BYTES,
    fetchDecodedBody,
    fetchFlowDetail,
  } from './detail-api';
  import { formatBytes, formatDuration, methodTone, statusTone } from './format';

  type DetailTabId = 'overview' | 'headers' | 'body' | 'raw' | 'cookies' | 'timing';

  const HEIGHT_STORAGE_KEY = 'qing.wb.detailHeight';
  const DEFAULT_HEIGHT = 320;
  const MIN_HEIGHT = 160;

  interface Props {
    flow: FlowSummary;
    onClose?: () => void;
  }

  let { flow, onClose }: Props = $props();

  function maxHeightForContainer(): number {
    const parent = inspectorEl?.parentElement?.parentElement;
    if (parent && parent.clientHeight > 0) {
      return Math.max(MIN_HEIGHT, Math.round(parent.clientHeight * 0.65));
    }
    return 560;
  }

  function clampHeight(px: number): number {
    const maxH = maxHeightForContainer();
    return Math.min(maxH, Math.max(MIN_HEIGHT, Math.round(px)));
  }

  function loadInitialHeight(): number {
    try {
      const saved = Number(localStorage.getItem(HEIGHT_STORAGE_KEY));
      if (Number.isFinite(saved) && saved >= MIN_HEIGHT) return Math.round(saved);
    } catch {
      /* ignore */
    }
    return DEFAULT_HEIGHT;
  }

  function persistHeight(px: number): void {
    try {
      localStorage.setItem(HEIGHT_STORAGE_KEY, String(Math.round(px)));
    } catch {
      /* ignore */
    }
  }

  let inspectorEl = $state<HTMLElement | null>(null);
  let heightPx = $state<number>(loadInitialHeight());
  let maxHeightPx = $state<number>(560);
  let dragging = $state(false);

  let activeTab = $state<DetailTabId>('overview');
  let detail = $state<FlowDetail | null>(null);
  let detailLoading = $state(false);
  let detailError = $state('');

  let reqBodyText = $state('');
  let respBodyText = $state('');
  let reqBodyLoading = $state(false);
  let respBodyLoading = $state(false);
  let reqBodyError = $state('');
  let respBodyError = $state('');
  let reqBodyTruncated = $state(false);
  let respBodyTruncated = $state(false);
  let reqBodyTotalBytes = $state(0);
  let respBodyTotalBytes = $state(0);

  let reqHeaderFilter = $state('');
  let respHeaderFilter = $state('');

  let effectiveFlow = $derived<FlowDetail>(detail && detail.id === flow.id ? detail : flow);
  let reqHeaders = $derived<HeaderPair[]>(effectiveFlow.reqHeaders ?? []);
  let respHeaders = $derived<HeaderPair[]>(effectiveFlow.respHeaders ?? []);
  let filteredReqHeaders = $derived.by(() => {
    const q = reqHeaderFilter.trim().toLowerCase();
    if (!q) return reqHeaders;
    return reqHeaders.filter(([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q));
  });
  let filteredRespHeaders = $derived.by(() => {
    const q = respHeaderFilter.trim().toLowerCase();
    if (!q) return respHeaders;
    return respHeaders.filter(([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q));
  });
  let reqCookies = $derived(parseRequestCookies(reqHeaders));
  let respCookies = $derived(parseResponseSetCookies(respHeaders));
  let timing = $derived(computeTimingBreakdown(effectiveFlow));
  let displayUrl = $derived(effectiveFlow.url || `${effectiveFlow.host || ''}${effectiveFlow.path || '/'}`);

  let reqContentType = $derived(
    getHeaderValue(reqHeaders, 'content-type') || effectiveFlow.reqContentType || '',
  );
  let respContentType = $derived(
    getHeaderValue(respHeaders, 'content-type') || effectiveFlow.respContentType || '',
  );

  let reqLang = $derived(detectCodeLanguage(reqContentType, effectiveFlow.path || effectiveFlow.url, reqBodyText));
  let respLang = $derived(detectCodeLanguage(respContentType, effectiveFlow.path || effectiveFlow.url, respBodyText));

  let rawRequest = $derived(buildRawRequest(effectiveFlow, reqBodyText));
  let rawResponse = $derived(buildRawResponse(effectiveFlow, respBodyText));

  // Pass raw filename stem (no premature sanitization/extension) so CodeViewer appends the true lang ext.
  let reqFilename = $derived(`${effectiveFlow.host || 'request'}-${effectiveFlow.id}-req`);
  let respFilename = $derived(`${effectiveFlow.host || 'response'}-${effectiveFlow.id}-resp`);

  let mTone = $derived(methodTone(effectiveFlow.method));
  let sTone = $derived(statusTone(effectiveFlow.statusCode, effectiveFlow.pending));

  let tabs = $derived<Array<{ id: DetailTabId; label: string; count?: number }>>([
    { id: 'overview', label: t('detail.tab_overview') },
    { id: 'headers', label: t('diff.fmt_headers'), count: reqHeaders.length + respHeaders.length },
    { id: 'body', label: t('al.cat_body') },
    { id: 'raw', label: t('detail.tab_raw') },
    { id: 'cookies', label: 'Cookies', count: reqCookies.length + respCookies.length },
    { id: 'timing', label: t('rr.tab_metrics') },
  ]);

  $effect(() => {
    const flowId = flow.id;
    const ctrl = new AbortController();
    detail = null;
    detailLoading = true;
    detailError = '';
    reqBodyText = '';
    respBodyText = '';
    reqBodyLoading = false;
    respBodyLoading = false;
    reqBodyError = '';
    respBodyError = '';
    reqBodyTruncated = false;
    respBodyTruncated = false;
    reqBodyTotalBytes = 0;
    respBodyTotalBytes = 0;

    void fetchFlowDetail(flowId, ctrl.signal)
      .then((loaded) => {
        if (ctrl.signal.aborted) return;
        detail = loaded;
        detailLoading = false;
        reqBodyText = loaded.reqBody ?? '';
        respBodyText = loaded.respBody ?? '';
        reqBodyTruncated = Boolean(loaded.reqTruncated);
        respBodyTruncated = Boolean(loaded.respTruncated);
        reqBodyTotalBytes = loaded.reqBodySize ?? 0;
        respBodyTotalBytes = loaded.respBodySize ?? 0;

        // If ?lite=1 stripped a side's body, fetch decoded preview on demand.
        if (loaded.reqBodyLite) {
          reqBodyLoading = true;
          void fetchDecodedBody(flowId, 'req', DEFAULT_BODY_PREVIEW_BYTES, ctrl.signal)
            .then((b) => {
              if (ctrl.signal.aborted) return;
              reqBodyText = b.text;
              reqBodyTruncated = b.isPreview || reqBodyTruncated;
              if (b.totalBytes > 0) reqBodyTotalBytes = b.totalBytes;
              reqBodyLoading = false;
            })
            .catch((err) => {
              if (ctrl.signal.aborted) return;
              reqBodyError = err instanceof Error ? err.message : String(err);
              reqBodyLoading = false;
            });
        }
        if (loaded.respBodyLite) {
          respBodyLoading = true;
          void fetchDecodedBody(flowId, 'resp', DEFAULT_BODY_PREVIEW_BYTES, ctrl.signal)
            .then((b) => {
              if (ctrl.signal.aborted) return;
              respBodyText = b.text;
              respBodyTruncated = b.isPreview || respBodyTruncated;
              if (b.totalBytes > 0) respBodyTotalBytes = b.totalBytes;
              respBodyLoading = false;
            })
            .catch((err) => {
              if (ctrl.signal.aborted) return;
              respBodyError = err instanceof Error ? err.message : String(err);
              respBodyLoading = false;
            });
        }
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        detailError = err instanceof Error ? err.message : String(err);
        detailLoading = false;
      });

    return () => {
      ctrl.abort();
    };
  });

  $effect(() => {
    const parent = inspectorEl?.parentElement?.parentElement;
    if (!parent) return;
    const syncMax = (): void => {
      const nextMax = maxHeightForContainer();
      maxHeightPx = nextMax;
      if (heightPx > nextMax) heightPx = nextMax;
      if (heightPx < MIN_HEIGHT) heightPx = MIN_HEIGHT;
    };
    syncMax();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncMax);
    ro.observe(parent);
    return () => ro.disconnect();
  });

  const splitterHandlers = createSplitterHandlers({
    axis: 'y',
    direction: -1,
    getSize: () => heightPx,
    setSize: (next) => {
      heightPx = next;
    },
    clamp: clampHeight,
    onActiveChange: (active) => {
      dragging = active;
    },
    onCommit: persistHeight,
  });

  function onSplitterDoubleClick(): void {
    heightPx = clampHeight(DEFAULT_HEIGHT);
    persistHeight(heightPx);
  }

  function copyHeaderRow(name: string, value: string): void {
    copyText(`${name}: ${value}`);
  }

  function copyOverviewUrl(): void {
    copyText(displayUrl);
  }
</script>

{#snippet reqBadges()}
  <div class="wb-det-badges">
    <span class={`wb-det-badge wb-method-${mTone} wb-mono`}>{effectiveFlow.method}</span>
    <span class="wb-det-badge wb-det-badge-meta wb-mono wb-tabular">
      {formatBytes(effectiveFlow.reqBodySize ?? effectiveFlow.reqSize)}
    </span>
  </div>
{/snippet}

{#snippet respBadges()}
  <div class="wb-det-badges">
    <span class="wb-det-badge wb-det-badge-proto wb-mono">{effectiveFlow.protocol || 'HTTP/1.1'}</span>
    <span class={`wb-det-badge wb-status-${sTone} wb-mono wb-tabular`}>
      {effectiveFlow.pending || effectiveFlow.statusCode === 0 ? '…' : effectiveFlow.statusCode}
    </span>
    <span class="wb-det-badge wb-det-badge-meta wb-mono wb-tabular">
      {formatDuration(effectiveFlow.durationMs, effectiveFlow.pending)}
    </span>
    <span class="wb-det-badge wb-det-badge-meta wb-mono wb-tabular">
      {formatBytes(effectiveFlow.respBodySize ?? effectiveFlow.respSize)}
    </span>
  </div>
{/snippet}

<section
  class="wb-det"
  style={`height: ${heightPx}px`}
  bind:this={inspectorEl}
  data-testid="wb-detail-inspector"
  data-flow-id={flow.id}
  data-active-tab={activeTab}
  data-height={heightPx}
  aria-label={t('win.title.detailwin')}
>
  <!-- Pointer-captured horizontal splitter (no document listeners, no fixed overlay) -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="wb-det-splitter"
    class:wb-det-splitter-active={dragging}
    data-testid="wb-detail-splitter"
    role="separator"
    aria-orientation="horizontal"
    aria-label={t('df.kv_resize_h_tip')}
    aria-valuemin={MIN_HEIGHT}
    aria-valuemax={maxHeightPx}
    aria-valuenow={heightPx}
    tabindex="0"
    data-tip={t('df.kv_resize_h_tip')}
    onpointerdown={splitterHandlers.onpointerdown}
    onpointermove={splitterHandlers.onpointermove}
    onpointerup={splitterHandlers.onpointerup}
    onpointercancel={splitterHandlers.onpointercancel}
    onkeydown={splitterHandlers.onkeydown}
    ondblclick={onSplitterDoubleClick}
  >
    <span class="wb-det-grip" aria-hidden="true"></span>
  </div>

  <!-- Rounded Header Chrome Card (Summary + 6 Sub-Tabs) -->
  <div class="wb-det-chrome">
    <header class="wb-det-head">
      <div class="wb-det-summary">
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
          class="wb-det-close"
          data-testid="wb-detail-close"
          data-tip={t('detail.close_tip')}
          aria-label={t('detail.close_tip')}
          onclick={() => onClose?.()}
        >
          <Icon name="ic_close" />
        </button>
      </div>
    </header>

    <div class="wb-det-tabs" role="tablist" aria-label={t('win.title.detailwin')}>
      {#each tabs as tab (tab.id)}
        {@const selected = activeTab === tab.id}
        <button
          type="button"
          role="tab"
          id={`wb-det-tab-${tab.id}`}
          aria-selected={selected}
          aria-controls={`wb-det-panel-${tab.id}`}
          class="wb-det-tab"
          class:wb-det-tab-active={selected}
          data-testid={`wb-detail-tab-${tab.id}`}
          onclick={() => (activeTab = tab.id)}
        >
          <span>{tab.label}</span>
          {#if tab.count !== undefined && tab.count > 0}
            <span class="wb-det-tab-count wb-tabular">{tab.count}</span>
          {/if}
        </button>
      {/each}
    </div>
  </div>

  <!-- Sub-Tab Body -->
  <div class="wb-det-body">
    {#if detailError}
      <div class="wb-det-error wb-det-card" data-testid="wb-detail-error">
        {t('ds.load_fail', { msg: detailError })}
      </div>
    {:else if activeTab === 'overview'}
      <div
        class="wb-det-split"
        role="tabpanel"
        id="wb-det-panel-overview"
        aria-labelledby="wb-det-tab-overview"
        data-testid="wb-detail-panel-overview"
      >
        <div class="wb-det-pane">
          <div class="wb-det-pane-head">
            <span class="wb-det-pane-title">{t('col.req')}</span>
            {@render reqBadges()}
          </div>
          <div class="wb-det-pane-body wb-det-scroll">
            <div class="wb-det-url-wrap">
              <div class="wb-det-url-box">
                <span class="wb-det-url-text wb-mono wb-break">{displayUrl}</span>
                <button
                  type="button"
                  class="wb-det-url-copy"
                  data-testid="wb-detail-copy-url"
                  data-tip={t('diff.copy_url')}
                  aria-label={t('diff.copy_url')}
                  onclick={copyOverviewUrl}
                >
                  <Icon name="ic_action_copy" />
                </button>
              </div>
            </div>
            <dl class="wb-det-kv">
              <div class="wb-det-kv-row">
                <dt>{t('diff.ov_method')}</dt>
                <dd class="wb-mono">{effectiveFlow.method}</dd>
              </div>
              <div class="wb-det-kv-row">
                <dt>{t('diff.ov_protocol')}</dt>
                <dd class="wb-mono">{effectiveFlow.protocol || 'HTTP/1.1'}</dd>
              </div>
              <div class="wb-det-kv-row">
                <dt>{t('diff.ov_client_ip')}</dt>
                <dd class="wb-mono">
                  {effectiveFlow.clientIP
                    ? `${effectiveFlow.clientIP}${effectiveFlow.clientPort ? `:${effectiveFlow.clientPort}` : ''}`
                    : effectiveFlow.clientAddr || '-'}
                </dd>
              </div>
              <div class="wb-det-kv-row">
                <dt>{t('diff.ov_req_ct')}</dt>
                <dd class="wb-mono wb-break">{reqContentType || '-'}</dd>
              </div>
              <div class="wb-det-kv-row">
                <dt>{t('diff.ov_req_size')}</dt>
                <dd class="wb-mono wb-tabular">{formatBytes(effectiveFlow.reqSize)}</dd>
              </div>
            </dl>
          </div>
        </div>

        <div class="wb-det-pane">
          <div class="wb-det-pane-head">
            <span class="wb-det-pane-title">{t('col.resp')}</span>
            {@render respBadges()}
          </div>
          <div class="wb-det-pane-body wb-det-scroll">
            <dl class="wb-det-kv">
              <div class="wb-det-kv-row">
                <dt>{t('fl.find_status')}</dt>
                <dd class={`wb-mono wb-tabular wb-status-text-${sTone}`}>
                  {effectiveFlow.statusCode} {effectiveFlow.statusText || ''}
                </dd>
              </div>
              <div class="wb-det-kv-row">
                <dt>{t('diff.ov_server_ip')}</dt>
                <dd class="wb-mono">
                  {effectiveFlow.serverIP
                    ? `${effectiveFlow.serverIP}${effectiveFlow.serverPort ? `:${effectiveFlow.serverPort}` : ''}`
                    : '-'}
                </dd>
              </div>
              <div class="wb-det-kv-row">
                <dt>{t('diff.ov_resp_ct')}</dt>
                <dd class="wb-mono wb-break">{respContentType || '-'}</dd>
              </div>
              <div class="wb-det-kv-row">
                <dt>{t('diff.ov_resp_size')}</dt>
                <dd class="wb-mono wb-tabular">{formatBytes(effectiveFlow.respSize)}</dd>
              </div>
              <div class="wb-det-kv-row">
                <dt>{t('diff.ov_duration')}</dt>
                <dd class="wb-mono wb-tabular">{formatDuration(effectiveFlow.durationMs, effectiveFlow.pending)}</dd>
              </div>
              {#if effectiveFlow.error}
                <div class="wb-det-kv-row">
                  <dt>{t('det.ov_err_reason')}</dt>
                  <dd class="wb-error-text wb-break">{effectiveFlow.error}</dd>
                </div>
              {/if}
              {#if effectiveFlow.notes && effectiveFlow.notes.length > 0}
                <div class="wb-det-kv-row">
                  <dt>{t('detail.tab_console')}</dt>
                  <dd class="wb-break">{effectiveFlow.notes.join(' · ')}</dd>
                </div>
              {/if}
            </dl>
          </div>
        </div>
      </div>
    {:else if activeTab === 'headers'}
      <div
        class="wb-det-split"
        role="tabpanel"
        id="wb-det-panel-headers"
        aria-labelledby="wb-det-tab-headers"
        data-testid="wb-detail-panel-headers"
      >
        <div class="wb-det-pane">
          <div class="wb-det-pane-head">
            <span class="wb-det-pane-title">{t('ds.tab_cnt_headers', { n: reqHeaders.length })}</span>
            {@render reqBadges()}
          </div>
          {#if reqHeaders.length > 0}
            <div class="wb-det-filter-bar">
              <label class="wb-det-filter-box">
                <Icon name="ui_search" />
                <input
                  type="text"
                  class="wb-det-filter-input"
                  data-testid="wb-detail-headers-filter-req"
                  placeholder={t('df.filter_kv_ph')}
                  aria-label={t('df.filter_kv_ph')}
                  bind:value={reqHeaderFilter}
                />
                {#if reqHeaderFilter}
                  <button
                    type="button"
                    class="wb-det-filter-clear"
                    data-tip={t('common.clear_search')}
                    aria-label={t('common.clear_search')}
                    onclick={() => (reqHeaderFilter = '')}
                  >
                    <Icon name="ic_close" />
                  </button>
                {/if}
              </label>
            </div>
          {/if}
          <div class="wb-det-pane-body wb-det-scroll">
            {#if reqHeaders.length === 0}
              <div class="wb-det-empty">{t('df.kv_empty')}</div>
            {:else if filteredReqHeaders.length === 0}
              <div class="wb-det-empty">{t('df.kv_empty')}</div>
            {:else}
              <table class="wb-det-table wb-det-hdr-table">
                <tbody>
                  {#each filteredReqHeaders as [k, v], i (`req-h-${i}-${k}`)}
                    <tr>
                      <th class="wb-mono">{k}</th>
                      <td class="wb-mono wb-break">{v}</td>
                      <td class="wb-det-act-cell">
                        <button
                          type="button"
                          class="wb-det-mini-btn"
                          aria-label={t('common.copy')}
                          data-tip={t('common.copy')}
                          onclick={() => copyHeaderRow(k, v)}
                        >
                          <Icon name="ic_action_copy" />
                        </button>
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            {/if}
          </div>
        </div>

        <div class="wb-det-pane">
          <div class="wb-det-pane-head">
            <span class="wb-det-pane-title">{t('ds.tab_cnt_resp_headers', { n: respHeaders.length })}</span>
            {@render respBadges()}
          </div>
          {#if respHeaders.length > 0}
            <div class="wb-det-filter-bar">
              <label class="wb-det-filter-box">
                <Icon name="ui_search" />
                <input
                  type="text"
                  class="wb-det-filter-input"
                  data-testid="wb-detail-headers-filter-resp"
                  placeholder={t('df.filter_kv_ph')}
                  aria-label={t('df.filter_kv_ph')}
                  bind:value={respHeaderFilter}
                />
                {#if respHeaderFilter}
                  <button
                    type="button"
                    class="wb-det-filter-clear"
                    data-tip={t('common.clear_search')}
                    aria-label={t('common.clear_search')}
                    onclick={() => (respHeaderFilter = '')}
                  >
                    <Icon name="ic_close" />
                  </button>
                {/if}
              </label>
            </div>
          {/if}
          <div class="wb-det-pane-body wb-det-scroll">
            {#if respHeaders.length === 0}
              <div class="wb-det-empty">{t('dbt.no_resp_headers')}</div>
            {:else if filteredRespHeaders.length === 0}
              <div class="wb-det-empty">{t('df.kv_empty')}</div>
            {:else}
              <table class="wb-det-table wb-det-hdr-table">
                <tbody>
                  {#each filteredRespHeaders as [k, v], i (`resp-h-${i}-${k}`)}
                    <tr>
                      <th class="wb-mono">{k}</th>
                      <td class="wb-mono wb-break">{v}</td>
                      <td class="wb-det-act-cell">
                        <button
                          type="button"
                          class="wb-det-mini-btn"
                          aria-label={t('common.copy')}
                          data-tip={t('common.copy')}
                          onclick={() => copyHeaderRow(k, v)}
                        >
                          <Icon name="ic_action_copy" />
                        </button>
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            {/if}
          </div>
        </div>
      </div>
    {:else if activeTab === 'body'}
      <div
        class="wb-det-split"
        role="tabpanel"
        id="wb-det-panel-body"
        aria-labelledby="wb-det-tab-body"
        data-testid="wb-detail-panel-body"
      >
        <div class="wb-det-pane">
          <div class="wb-det-pane-head">
            <span class="wb-det-pane-title">{t('diff.tab_req_body')}</span>
            {@render reqBadges()}
          </div>
          {#if reqBodyError}
            <div class="wb-det-error" data-testid="wb-detail-req-body-error">
              {t('ds.load_fail', { msg: reqBodyError })}
            </div>
          {:else}
            <CodeViewer
              side="req"
              content={reqBodyText}
              lang={reqLang}
              filename={reqFilename}
              emptyText={t('fa.no_req_body')}
              loading={detailLoading || reqBodyLoading}
              truncated={reqBodyTruncated}
              totalBytes={reqBodyTotalBytes}
            />
          {/if}
        </div>

        <div class="wb-det-pane">
          <div class="wb-det-pane-head">
            <span class="wb-det-pane-title">{t('diff.tab_resp_body')}</span>
            {@render respBadges()}
          </div>
          {#if respBodyError}
            <div class="wb-det-error" data-testid="wb-detail-resp-body-error">
              {t('ds.load_fail', { msg: respBodyError })}
            </div>
          {:else}
            <CodeViewer
              side="resp"
              content={respBodyText}
              lang={respLang}
              filename={respFilename}
              emptyText={t('di.empty_resp_body')}
              loading={detailLoading || respBodyLoading}
              truncated={respBodyTruncated}
              totalBytes={respBodyTotalBytes}
            />
          {/if}
        </div>
      </div>
    {:else if activeTab === 'raw'}
      <div
        class="wb-det-split"
        role="tabpanel"
        id="wb-det-panel-raw"
        aria-labelledby="wb-det-tab-raw"
        data-testid="wb-detail-panel-raw"
      >
        <div class="wb-det-pane">
          <div class="wb-det-pane-head">
            <span class="wb-det-pane-title">{t('col.req')} · {t('detail.tab_raw')}</span>
            {@render reqBadges()}
          </div>
          <CodeViewer
            side="req"
            content={rawRequest}
            lang="text"
            filename={`${reqFilename}-raw`}
            loading={detailLoading || reqBodyLoading}
          />
        </div>

        <div class="wb-det-pane">
          <div class="wb-det-pane-head">
            <span class="wb-det-pane-title">{t('col.resp')} · {t('detail.tab_raw')}</span>
            {@render respBadges()}
          </div>
          <CodeViewer
            side="resp"
            content={rawResponse}
            lang="text"
            filename={`${respFilename}-raw`}
            loading={detailLoading || respBodyLoading}
          />
        </div>
      </div>
    {:else if activeTab === 'cookies'}
      <div
        class="wb-det-split"
        role="tabpanel"
        id="wb-det-panel-cookies"
        aria-labelledby="wb-det-tab-cookies"
        data-testid="wb-detail-panel-cookies"
      >
        <div class="wb-det-pane">
          <div class="wb-det-pane-head">
            <span class="wb-det-pane-title">{t('col.req')} Cookie ({reqCookies.length})</span>
            {@render reqBadges()}
          </div>
          <div class="wb-det-pane-body wb-det-scroll">
            {#if reqCookies.length === 0}
              <div class="wb-det-empty">{t('df.no_cookies')}</div>
            {:else}
              <table class="wb-det-table">
                <thead>
                  <tr>
                    <th>{t('col.name')}</th>
                    <th>{t('bi.val_ph')}</th>
                  </tr>
                </thead>
                <tbody>
                  {#each reqCookies as ck, i (`rq-ck-${i}-${ck.name}`)}
                    <tr>
                      <td class="wb-mono wb-ck-name">{ck.name}</td>
                      <td class="wb-mono wb-break">{ck.value}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            {/if}
          </div>
        </div>

        <div class="wb-det-pane">
          <div class="wb-det-pane-head">
            <span class="wb-det-pane-title">{t('col.resp')} Set-Cookie ({respCookies.length})</span>
            {@render respBadges()}
          </div>
          <div class="wb-det-pane-body wb-det-scroll">
            {#if respCookies.length === 0}
              <div class="wb-det-empty">{t('dbt.no_set_cookie')}</div>
            {:else}
              <table class="wb-det-table">
                <thead>
                  <tr>
                    <th>{t('col.name')}</th>
                    <th>{t('bi.val_ph')}</th>
                    <th>{t('rs.ck_attrs')}</th>
                  </tr>
                </thead>
                <tbody>
                  {#each respCookies as ck, i (`rs-ck-${i}-${ck.name}`)}
                    <tr>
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
          </div>
        </div>
      </div>
    {:else if activeTab === 'timing'}
      <div
        class="wb-det-timing"
        role="tabpanel"
        id="wb-det-panel-timing"
        aria-labelledby="wb-det-tab-timing"
        data-testid="wb-detail-panel-timing"
      >
        <div class="wb-det-pane-head">
          <span class="wb-det-pane-title">{t('det.wf_head', { dur: formatDuration(timing.totalMs, effectiveFlow.pending) })}</span>
          <div class="wb-det-badges">
            <span class="wb-det-badge wb-det-badge-meta wb-mono wb-tabular">{timing.totalMs} ms</span>
          </div>
        </div>

        <div class="wb-det-timing-body wb-det-scroll">
          <div class="wb-wf-rows">
            <div class="wb-wf-row">
              <span class="wb-wf-label">{t('det.wf_send')}</span>
              <div class="wb-wf-track">
                <div
                  class="wb-wf-bar wb-wf-send"
                  style:width={`${timing.sendPct.toFixed(1)}%`}
                  style:min-width={timing.sendMs > 0 ? '2px' : '0'}
                ></div>
              </div>
              <span class="wb-wf-val wb-mono wb-tabular">{timing.sendMs} ms</span>
              <span class="wb-wf-pct wb-mono wb-tabular">{timing.sendPct.toFixed(0)}%</span>
            </div>

            <div class="wb-wf-row">
              <span class="wb-wf-label">{t('det.wf_ttfb')}</span>
              <div class="wb-wf-track">
                <div
                  class="wb-wf-bar wb-wf-ttfb"
                  style:width={`${timing.ttfbPct.toFixed(1)}%`}
                  style:min-width={timing.ttfbMs > 0 ? '2px' : '0'}
                ></div>
              </div>
              <span class="wb-wf-val wb-mono wb-tabular">{timing.ttfbMs} ms</span>
              <span class="wb-wf-pct wb-mono wb-tabular">{timing.ttfbPct.toFixed(0)}%</span>
            </div>

            <div class="wb-wf-row">
              <span class="wb-wf-label">{t('det.wf_download')}</span>
              <div class="wb-wf-track">
                <div
                  class="wb-wf-bar wb-wf-dl"
                  style:width={`${timing.downloadPct.toFixed(1)}%`}
                  style:min-width={timing.downloadMs > 0 ? '2px' : '0'}
                ></div>
              </div>
              <span class="wb-wf-val wb-mono wb-tabular">{timing.downloadMs} ms</span>
              <span class="wb-wf-pct wb-mono wb-tabular">{timing.downloadPct.toFixed(0)}%</span>
            </div>

            <div class="wb-wf-row wb-wf-total-row">
              <span class="wb-wf-label">{t('det.wf_total')}</span>
              <div class="wb-wf-track">
                <div
                  class="wb-wf-bar wb-wf-total"
                  style:width={`${timing.totalMs > 0 ? 100 : 0}%`}
                  style:min-width={timing.totalMs > 0 ? '2px' : '0'}
                ></div>
              </div>
              <span class="wb-wf-val wb-mono wb-tabular">{timing.totalMs} ms</span>
              <span class="wb-wf-pct wb-mono wb-tabular">100%</span>
            </div>
          </div>
        </div>
      </div>
    {/if}
  </div>
</section>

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

  .wb-det-splitter::after {
    content: '';
    position: absolute;
    inset: -2px 0;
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
    transition:
      opacity var(--wb-dur-state) var(--wb-ease-state),
      background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-splitter:hover .wb-det-grip,
  .wb-det-splitter:focus-visible .wb-det-grip {
    opacity: 0.9;
    background: var(--wb-primary);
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
    padding: 0 10px 0 12px;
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

  .wb-status-text-ok { color: var(--wb-success); }
  .wb-status-text-warn { color: var(--wb-warning); }
  .wb-status-text-error { color: var(--wb-error); }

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
    flex-shrink: 0;
  }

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
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-close :global(svg) {
    width: 14px;
    height: 14px;
  }

  .wb-det-close:hover {
    background: var(--wb-error-container);
    color: var(--wb-on-error-container);
  }

  .wb-det-close:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-det-tabs {
    flex-shrink: 0;
    height: 30px;
    padding: 0 6px;
    display: flex;
    align-items: center;
    gap: 2px;
    background: var(--wb-surface-container-low);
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
    transition: color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-tab:hover {
    color: var(--wb-on-surface);
  }

  .wb-det-tab:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 2px var(--wb-focus-ring);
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
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--wb-space-xs);
    background: transparent;
    overflow: visible;
  }

  .wb-det-card {
    border-radius: var(--wb-r-lg);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    box-shadow: var(--wb-shadow-card, 0 1px 2px rgba(0, 0, 0, 0.18));
    overflow: hidden;
  }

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

  .wb-det-pane-head {
    flex-shrink: 0;
    height: 32px;
    padding: 0 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    color: var(--wb-on-surface-variant);
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .wb-det-pane-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--wb-on-surface);
    font-weight: 600;
  }

  .wb-det-badges {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
  }

  .wb-det-badge {
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 6px;
    border-radius: var(--wb-r-xs);
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
  }

  .wb-det-badge-proto {
    background: var(--wb-tertiary-container);
    color: var(--wb-on-tertiary-container);
  }

  .wb-det-badge-meta {
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    font-weight: 500;
  }

  /* Overview boxed URL bar + hairline metadata grid */
  .wb-det-url-wrap {
    padding: 10px 12px 2px;
  }

  .wb-det-url-box {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 7px 8px 7px 10px;
    background: var(--wb-surface-container-low);
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-sm);
    transition: border-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-url-box:hover {
    border-color: var(--wb-outline);
  }

  .wb-det-url-text {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--wb-fs-sm);
    line-height: 1.45;
    color: var(--wb-on-surface);
    user-select: text;
  }

  .wb-det-url-copy {
    flex-shrink: 0;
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
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-url-copy :global(svg) {
    width: 14px;
    height: 14px;
  }

  .wb-det-url-copy:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-det-url-copy:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-det-kv {
    display: flex;
    flex-direction: column;
    padding: 6px 12px 10px;
    margin: 0;
    font-size: var(--wb-fs-sm);
  }

  .wb-det-kv-row {
    display: grid;
    grid-template-columns: 100px minmax(0, 1fr);
    gap: 10px;
    padding: 7px 0;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
    align-items: baseline;
  }

  .wb-det-kv-row:last-child {
    border-bottom: 0;
  }

  .wb-det-kv dt {
    color: var(--wb-on-surface-variant);
    font-weight: 500;
  }

  .wb-det-kv dd {
    margin: 0;
    color: var(--wb-on-surface);
  }

  .wb-break {
    word-break: break-all;
  }

  .wb-error-text {
    color: var(--wb-error);
  }

  /* Inline headers filter bar */
  .wb-det-filter-bar {
    flex-shrink: 0;
    padding: 6px 10px;
    background: var(--wb-surface-container-lowest);
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .wb-det-filter-box {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 6px 0 8px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container-low);
    border: 1px solid var(--wb-outline-variant);
    transition:
      border-color var(--wb-dur-state) var(--wb-ease-state),
      box-shadow var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-filter-box:focus-within {
    border-color: var(--wb-primary);
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
    background: var(--wb-surface-container-lowest);
  }

  .wb-det-filter-box :global(svg) {
    width: 13px;
    height: 13px;
    flex-shrink: 0;
    color: var(--wb-on-surface-variant);
  }

  .wb-det-filter-input {
    flex: 1 1 auto;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    outline: none;
  }

  .wb-det-filter-input::placeholder {
    color: var(--wb-on-surface-variant);
  }

  .wb-det-filter-clear {
    flex-shrink: 0;
    width: 18px;
    height: 18px;
    padding: 0;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .wb-det-filter-clear :global(svg) {
    width: 12px;
    height: 12px;
  }

  .wb-det-filter-clear:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-det-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--wb-fs-sm);
  }

  .wb-det-table th,
  .wb-det-table td {
    padding: 6px 12px;
    text-align: left;
    vertical-align: top;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .wb-det-table tbody tr:last-child th,
  .wb-det-table tbody tr:last-child td {
    border-bottom: 0;
  }

  .wb-det-table tbody tr {
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-table tbody tr:hover {
    background: var(--wb-surface-container-low);
  }

  .wb-det-table thead th {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    background: var(--wb-surface-container-low);
    font-weight: 600;
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .wb-det-table tbody th {
    width: 34%;
    color: var(--wb-on-surface-variant);
    font-weight: 500;
  }

  .wb-det-act-cell {
    width: 36px;
    padding-left: 4px;
    padding-right: 8px;
    text-align: right;
    vertical-align: middle;
  }

  .wb-det-mini-btn {
    width: 22px;
    height: 22px;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    opacity: 0.35;
    transition:
      opacity var(--wb-dur-state) var(--wb-ease-state),
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-hdr-table tbody tr:hover .wb-det-mini-btn,
  .wb-det-hdr-table tbody tr:focus-within .wb-det-mini-btn,
  .wb-det-mini-btn:focus-visible {
    opacity: 1;
  }

  .wb-det-mini-btn :global(svg) {
    width: 13px;
    height: 13px;
  }

  .wb-det-mini-btn:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-det-mini-btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-ck-name {
    color: var(--wb-primary);
    font-weight: 500;
    white-space: nowrap;
  }

  .wb-ck-attrs {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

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
    box-shadow: var(--wb-shadow-card, 0 1px 2px rgba(0, 0, 0, 0.18));
    overflow: hidden;
  }

  .wb-det-timing-body {
    flex: 1 1 auto;
    min-height: 0;
    padding: var(--wb-space-sm) var(--wb-space-md);
  }

  .wb-wf-rows {
    display: flex;
    flex-direction: column;
    gap: 11px;
  }

  .wb-wf-row {
    display: grid;
    grid-template-columns: 140px minmax(0, 1fr) 72px 46px;
    align-items: center;
    gap: 12px;
    font-size: var(--wb-fs-sm);
  }

  .wb-wf-label {
    color: var(--wb-on-surface-variant);
    font-weight: 500;
  }

  .wb-wf-track {
    height: 10px;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container);
    overflow: hidden;
  }

  .wb-wf-bar {
    height: 100%;
    border-radius: var(--wb-r-full);
    transition: width var(--wb-dur-pane) var(--wb-ease-pane);
  }

  .wb-wf-send { background: var(--wb-tertiary); }
  .wb-wf-ttfb { background: var(--wb-primary); }
  .wb-wf-dl { background: var(--wb-success); }
  .wb-wf-total { background: var(--wb-secondary); }

  .wb-wf-total-row {
    padding-top: 8px;
    border-top: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
    font-weight: 600;
  }

  .wb-wf-total-row .wb-wf-label {
    color: var(--wb-on-surface);
  }

  .wb-wf-val,
  .wb-wf-pct {
    text-align: right;
    color: var(--wb-on-surface);
  }

  .wb-wf-pct {
    color: var(--wb-on-surface-variant);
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

  .wb-det-error {
    color: var(--wb-error);
  }
</style>
