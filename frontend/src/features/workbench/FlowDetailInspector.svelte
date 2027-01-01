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

  let effectiveFlow = $derived<FlowDetail>(detail && detail.id === flow.id ? detail : flow);
  let reqHeaders = $derived<HeaderPair[]>(effectiveFlow.reqHeaders ?? []);
  let respHeaders = $derived<HeaderPair[]>(effectiveFlow.respHeaders ?? []);
  let reqCookies = $derived(parseRequestCookies(reqHeaders));
  let respCookies = $derived(parseResponseSetCookies(respHeaders));
  let timing = $derived(computeTimingBreakdown(effectiveFlow));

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
</script>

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

  <!-- Summary & Sub-Tab Header -->
  <header class="wb-det-head">
    <div class="wb-det-summary">
      <span class={`wb-det-method wb-method-${mTone} wb-mono`}>{effectiveFlow.method}</span>
      <span class={`wb-det-status wb-status-${sTone} wb-mono`}>
        {effectiveFlow.pending || effectiveFlow.statusCode === 0 ? '…' : effectiveFlow.statusCode}
      </span>
      <span class="wb-det-url wb-mono" data-testid="wb-detail-url">
        {effectiveFlow.url || `${effectiveFlow.host || ''}${effectiveFlow.path || '/'}`}
      </span>
      <span class="wb-det-pill wb-mono">{effectiveFlow.protocol || 'HTTP/1.1'}</span>
      <span class="wb-det-stat wb-tabular">{formatDuration(effectiveFlow.durationMs, effectiveFlow.pending)}</span>
      <span class="wb-det-stat wb-tabular">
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

  <!-- Sub-Tab Body -->
  <div class="wb-det-body">
    {#if detailError}
      <div class="wb-det-error" data-testid="wb-detail-error">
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
        <div class="wb-det-pane wb-det-scroll">
          <div class="wb-det-pane-head">
            <span>{t('col.req')}</span>
            <span class="wb-mono wb-muted">{formatBytes(effectiveFlow.reqBodySize ?? effectiveFlow.reqSize)}</span>
          </div>
          <dl class="wb-det-kv">
            <dt>URL</dt>
            <dd class="wb-mono wb-break">{effectiveFlow.url || `${effectiveFlow.host || ''}${effectiveFlow.path || '/'}`}</dd>
            <dt>{t('diff.ov_method')}</dt>
            <dd class="wb-mono">{effectiveFlow.method}</dd>
            <dt>{t('diff.ov_protocol')}</dt>
            <dd class="wb-mono">{effectiveFlow.protocol || 'HTTP/1.1'}</dd>
            <dt>{t('diff.ov_client_ip')}</dt>
            <dd class="wb-mono">
              {effectiveFlow.clientIP
                ? `${effectiveFlow.clientIP}${effectiveFlow.clientPort ? `:${effectiveFlow.clientPort}` : ''}`
                : effectiveFlow.clientAddr || '-'}
            </dd>
            <dt>{t('diff.ov_req_ct')}</dt>
            <dd class="wb-mono">{reqContentType || '-'}</dd>
            <dt>{t('diff.ov_req_size')}</dt>
            <dd class="wb-tabular">{formatBytes(effectiveFlow.reqSize)}</dd>
          </dl>
        </div>

        <div class="wb-det-pane wb-det-scroll">
          <div class="wb-det-pane-head">
            <span>{t('col.resp')}</span>
            <span class="wb-mono wb-muted">{formatBytes(effectiveFlow.respBodySize ?? effectiveFlow.respSize)}</span>
          </div>
          <dl class="wb-det-kv">
            <dt>{t('fl.find_status')}</dt>
            <dd class={`wb-mono wb-status-text-${sTone}`}>
              {effectiveFlow.statusCode} {effectiveFlow.statusText || ''}
            </dd>
            <dt>{t('diff.ov_server_ip')}</dt>
            <dd class="wb-mono">
              {effectiveFlow.serverIP
                ? `${effectiveFlow.serverIP}${effectiveFlow.serverPort ? `:${effectiveFlow.serverPort}` : ''}`
                : '-'}
            </dd>
            <dt>{t('diff.ov_resp_ct')}</dt>
            <dd class="wb-mono">{respContentType || '-'}</dd>
            <dt>{t('diff.ov_resp_size')}</dt>
            <dd class="wb-tabular">{formatBytes(effectiveFlow.respSize)}</dd>
            <dt>{t('diff.ov_duration')}</dt>
            <dd class="wb-tabular">{formatDuration(effectiveFlow.durationMs, effectiveFlow.pending)}</dd>
            {#if effectiveFlow.error}
              <dt>{t('det.ov_err_reason')}</dt>
              <dd class="wb-error-text">{effectiveFlow.error}</dd>
            {/if}
            {#if effectiveFlow.notes && effectiveFlow.notes.length > 0}
              <dt>{t('detail.tab_console')}</dt>
              <dd>{effectiveFlow.notes.join(' · ')}</dd>
            {/if}
          </dl>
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
        <div class="wb-det-pane wb-det-scroll">
          <div class="wb-det-pane-head">
            <span>{t('ds.tab_cnt_headers', { n: reqHeaders.length })}</span>
          </div>
          {#if reqHeaders.length === 0}
            <div class="wb-det-empty">{t('df.kv_empty')}</div>
          {:else}
            <table class="wb-det-table">
              <tbody>
                {#each reqHeaders as [k, v], i (`req-h-${i}-${k}`)}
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

        <div class="wb-det-pane wb-det-scroll">
          <div class="wb-det-pane-head">
            <span>{t('ds.tab_cnt_resp_headers', { n: respHeaders.length })}</span>
          </div>
          {#if respHeaders.length === 0}
            <div class="wb-det-empty">{t('dbt.no_resp_headers')}</div>
          {:else}
            <table class="wb-det-table">
              <tbody>
                {#each respHeaders as [k, v], i (`resp-h-${i}-${k}`)}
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
            <span>{t('diff.tab_req_body')}</span>
            <span class="wb-mono wb-muted">{formatBytes(effectiveFlow.reqBodySize ?? effectiveFlow.reqSize)}</span>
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
            <span>{t('diff.tab_resp_body')}</span>
            <span class="wb-mono wb-muted">{formatBytes(effectiveFlow.respBodySize ?? effectiveFlow.respSize)}</span>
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
            <span>{t('col.req')} · {t('detail.tab_raw')}</span>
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
            <span>{t('col.resp')} · {t('detail.tab_raw')}</span>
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
        <div class="wb-det-pane wb-det-scroll">
          <div class="wb-det-pane-head">
            <span>{t('col.req')} Cookie ({reqCookies.length})</span>
          </div>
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

        <div class="wb-det-pane wb-det-scroll">
          <div class="wb-det-pane-head">
            <span>{t('col.resp')} Set-Cookie ({respCookies.length})</span>
          </div>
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
    {:else if activeTab === 'timing'}
      <div
        class="wb-det-timing wb-det-scroll"
        role="tabpanel"
        id="wb-det-panel-timing"
        aria-labelledby="wb-det-tab-timing"
        data-testid="wb-detail-panel-timing"
      >
        <div class="wb-det-timing-head">
          <span>{t('det.wf_head', { dur: formatDuration(timing.totalMs, effectiveFlow.pending) })}</span>
          <span class="wb-mono wb-tabular">{timing.totalMs} ms</span>
        </div>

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
    {/if}
  </div>
</section>

<style>
  .wb-det {
    display: flex;
    flex-direction: column;
    min-height: 160px;
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    overflow: hidden;
  }

  .wb-det-splitter {
    height: 7px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: row-resize;
    background: var(--wb-surface-container);
    border-bottom: 1px solid var(--wb-outline-variant);
    touch-action: none;
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-det-splitter:hover,
  .wb-det-splitter-active {
    background: var(--wb-primary-container);
  }

  .wb-det-grip {
    width: 36px;
    height: 3px;
    border-radius: var(--wb-r-full);
    background: var(--wb-outline-variant);
  }

  .wb-det-splitter:hover .wb-det-grip,
  .wb-det-splitter-active .wb-det-grip {
    background: var(--wb-primary);
  }

  .wb-det-head {
    flex-shrink: 0;
    height: 34px;
    padding: 0 var(--wb-space-xs);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--wb-space-xs);
    border-bottom: 1px solid var(--wb-outline-variant);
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
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    padding: 1px 6px;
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
    font-size: var(--wb-fs-xs);
    padding: 1px 6px;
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
  }

  .wb-det-close :global(svg) {
    width: 14px;
    height: 14px;
  }

  .wb-det-close:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-det-tabs {
    flex-shrink: 0;
    height: 32px;
    padding: 0 var(--wb-space-xs);
    display: flex;
    align-items: center;
    gap: 2px;
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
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

  .wb-det-tab:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-det-tab-active {
    color: var(--wb-primary);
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
  }

  .wb-det-body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }

  .wb-det-split {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: grid;
    grid-template-columns: 1fr 1fr;
    overflow: hidden;
  }

  .wb-det-pane {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    overflow: hidden;
  }

  .wb-det-pane:last-child {
    border-right: 0;
  }

  .wb-det-scroll {
    overflow: auto;
  }

  .wb-det-pane-head {
    flex-shrink: 0;
    height: 26px;
    padding: 0 var(--wb-space-xs);
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    color: var(--wb-on-surface-variant);
    background: var(--wb-surface-container);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .wb-det-kv {
    display: grid;
    grid-template-columns: 96px minmax(0, 1fr);
    gap: 6px 10px;
    padding: 10px var(--wb-space-sm);
    margin: 0;
    font-size: var(--wb-fs-sm);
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

  .wb-muted {
    color: var(--wb-on-surface-variant);
  }

  .wb-error-text {
    color: var(--wb-error);
  }

  .wb-det-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--wb-fs-sm);
  }

  .wb-det-table th,
  .wb-det-table td {
    padding: 5px 8px;
    text-align: left;
    vertical-align: top;
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .wb-det-table thead th {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    background: var(--wb-surface-container-low);
    font-weight: 600;
  }

  .wb-det-table tbody th {
    width: 34%;
    color: var(--wb-on-surface-variant);
    font-weight: 500;
  }

  .wb-det-act-cell {
    width: 30px;
    text-align: right;
  }

  .wb-det-mini-btn {
    width: 20px;
    height: 20px;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .wb-det-mini-btn :global(svg) {
    width: 13px;
    height: 13px;
  }

  .wb-det-mini-btn:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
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
    padding: var(--wb-space-sm) var(--wb-space-md);
    background: var(--wb-surface-container-lowest);
  }

  .wb-det-timing-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: var(--wb-fs-sm);
    font-weight: 600;
    margin-bottom: var(--wb-space-sm);
  }

  .wb-wf-rows {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .wb-wf-row {
    display: grid;
    grid-template-columns: 140px minmax(0, 1fr) 72px 46px;
    align-items: center;
    gap: 10px;
    font-size: var(--wb-fs-sm);
  }

  .wb-wf-label {
    color: var(--wb-on-surface-variant);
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
    padding-top: 6px;
    border-top: 1px solid var(--wb-outline-variant);
    font-weight: 600;
  }

  .wb-wf-val,
  .wb-wf-pct {
    text-align: right;
    color: var(--wb-on-surface);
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
