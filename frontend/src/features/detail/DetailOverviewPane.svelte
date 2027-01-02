<script lang="ts">
  // Unified Request + Response Overview Pane
  // Combines syntax-highlighted URL bar, status/SSL/integrity chips, unified KV table
  // with transparent hover copy actions and single-click KvOverlay inspection,
  // plus collapsible Timing Waterfall, Connection Info, and TLS/Cert sections.
  import { getHeaderValue, type FlowDetail } from '../../lib/flow-detail';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import Popover from '../../lib/ui/Popover.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import { getAppIconUrl } from '../../lib/workbench-tree';
  import {
    fetchIpQuery,
    promoteSslAutoBypass,
    removeSslAutoBypass,
    type IpQueryResult,
  } from '../workbench/detail-api';
  import { formatBytes, formatDuration, statusTone } from '../workbench/format';
  import { computeGanttWaterfall } from './gantt-timing';
  import { tokenizeUrl, URL_TOKEN_COLORS } from './url-highlight';

  interface Props {
    flow: FlowDetail;
    side?: 'req' | 'resp';
    contentType?: string;
    reqContentType?: string;
    respContentType?: string;
    appMeta?: Record<string, string>;
    appMetaRev?: number;
    onInspectKv?: (title: string, value: string, isKey?: boolean) => void;
    onJumpTool?: (toolId: string, ctx?: Record<string, unknown>) => void;
    onOpenFullBody?: (side?: 'req' | 'resp') => void;
    onSaveRaw?: (side?: 'req' | 'resp') => void;
  }

  let {
    flow,
    side = 'req',
    contentType = '',
    reqContentType = '',
    respContentType = '',
    appMeta = {},
    appMetaRev = 0,
    onInspectKv,
    onJumpTool,
    onOpenFullBody,
    onSaveRaw,
  }: Props = $props();

  let displayUrl = $derived(flow.url || `${flow.host || ''}${flow.path || '/'}`);
  let urlTokens = $derived(tokenizeUrl(displayUrl));
  let sTone = $derived(statusTone(flow.statusCode, flow.pending));
  let waterfall = $derived(computeGanttWaterfall(flow));

  let statusText = $derived(
    flow.pending || flow.statusCode === 0
      ? '…'
      : `${flow.statusCode}${flow.statusText ? ` ${flow.statusText}` : ''}`,
  );
  let protocolText = $derived(
    `${flow.protocol || 'HTTP/1.1'}${flow.proxyProto ? ` · ${flow.proxyProto.toUpperCase()}` : ''}`,
  );
  let effectiveRespCt = $derived(respContentType || contentType || '');
  let keepAliveValue = $derived(
    getHeaderValue(flow.respHeaders, 'keep-alive') ||
      getHeaderValue(flow.respHeaders, 'connection') ||
      getHeaderValue(flow.reqHeaders, 'connection') ||
      '',
  );

  // Source app display + icon fallback
  let appPkg = $derived(flow.appPackage || '');
  let appFriendlyName = $derived((appPkg && appMeta[appPkg]) || flow.appName || appPkg);
  let appDisplayText = $derived(
    appPkg && appFriendlyName && appFriendlyName !== appPkg
      ? `${appFriendlyName} (${appPkg})`
      : appFriendlyName,
  );
  let appIconSrc = $derived(
    appPkg
      ? getAppIconUrl(appPkg, true, appMetaRev)
      : flow.appName
        ? getAppIconUrl(flow.appName, false, appMetaRev)
        : '',
  );
  let failedIconSrc = $state('');
  let showAppIcon = $derived(Boolean(appIconSrc) && failedIconSrc !== appIconSrc);

  // Device / Client display
  let clientAddrText = $derived(
    flow.clientIP
      ? `${flow.clientIP}${flow.clientPort ? `:${flow.clientPort}` : ''}`
      : flow.clientAddr || '',
  );
  let sourceDeviceText = $derived(
    [flow.deviceName, clientAddrText].filter(Boolean).join(' · '),
  );
  let startTimeText = $derived(
    flow.time ||
      (flow.reqStartMs && Number.isFinite(flow.reqStartMs)
        ? new Date(flow.reqStartMs).toLocaleString()
        : '-'),
  );

  // Body integrity status (both req and resp)
  let reqKeptBytes = $derived(flow.reqBodyKept);
  let reqTotalBodyBytes = $derived((flow.reqBodySize ?? flow.reqSize) ?? 0);
  let reqOmittedReason = $derived(flow.reqBodyOmitted);
  let reqTruncated = $derived(Boolean(flow.reqTruncated));
  let reqBodyFileSize = $derived(flow.reqBodyFileSize);
  let reqHasIntegrityIssue = $derived(
    Boolean(
      reqTruncated ||
        reqOmittedReason ||
        (reqKeptBytes !== undefined &&
          reqTotalBodyBytes > 0 &&
          reqKeptBytes < reqTotalBodyBytes &&
          !reqBodyFileSize),
    ),
  );

  let respKeptBytes = $derived(flow.respBodyKept);
  let respTotalBodyBytes = $derived((flow.respBodySize ?? flow.respSize) ?? 0);
  let respOmittedReason = $derived(flow.respBodyOmitted);
  let respTruncated = $derived(Boolean(flow.respTruncated));
  let respBodyFileSize = $derived(flow.respBodyFileSize);
  let respHasIntegrityIssue = $derived(
    Boolean(
      respTruncated ||
        respOmittedReason ||
        (respKeptBytes !== undefined &&
          respTotalBodyBytes > 0 &&
          respKeptBytes < respTotalBodyBytes &&
          !respBodyFileSize),
    ),
  );

  // SSL auto-bypass detection
  let sslBypassState = $derived.by<'auto' | 'cert' | null>(() => {
    if (flow.tls?.handshakeError || flow.tls?.certWarning) return 'cert';
    if (flow.tunnel && flow.scheme === 'https') return 'auto';
    const joined = (flow.notes || []).join(' ').toLowerCase();
    if (joined.includes('auto-bypass') || joined.includes('autobypass') || joined.includes('bypass')) {
      return 'auto';
    }
    return null;
  });

  // Size breakdown strings
  function formatSizeSummary(
    total: number | undefined,
    headersSize: number | undefined,
    bodySize: number | undefined,
  ): string {
    const base = formatBytes(total);
    if (headersSize !== undefined || bodySize !== undefined) {
      return `${base} (H ${formatBytes(headersSize)} / B ${formatBytes(bodySize)})`;
    }
    return base;
  }

  let reqSizeText = $derived(
    formatSizeSummary(flow.reqSize, flow.reqHeadersSize, flow.reqBodySize),
  );
  let respSizeText = $derived(
    formatSizeSummary(flow.respSize, flow.respHeadersSize, flow.respBodySize),
  );

  // Collapsible sections
  let timingOpen = $state(true);
  let connOpen = $state(false);
  let tlsHasAlert = $derived(Boolean(flow.tls?.certWarning || flow.tls?.handshakeError));
  let tlsToggledFlowId = $state('');
  let tlsManualOpen = $state(false);
  let tlsOpen = $derived(
    tlsToggledFlowId === String(flow.id) ? tlsManualOpen : tlsHasAlert,
  );

  function toggleTls(): void {
    const id = String(flow.id);
    if (tlsToggledFlowId !== id) {
      tlsToggledFlowId = id;
      tlsManualOpen = !tlsHasAlert;
    } else {
      tlsManualOpen = !tlsManualOpen;
    }
  }

  // Popovers
  let ipPopoverOpen = $state(false);
  let ipAnchorEl: HTMLElement | null = $state(null);
  let ipLoading = $state(false);
  let ipError = $state('');
  let ipData = $state<IpQueryResult | null>(null);

  let sslPopoverOpen = $state(false);
  let sslAnchorEl: HTMLElement | null = $state(null);
  let sslBusy = $state(false);

  let integrityOpen = $state(false);
  let integritySide = $state<'req' | 'resp'>('req');
  let integrityAnchorEl: HTMLElement | null = $state(null);
  let integrityReqBtnEl: HTMLElement | null = $state(null);
  let integrityRespBtnEl: HTMLElement | null = $state(null);

  function openIntegrity(targetSide: 'req' | 'resp'): void {
    const nextAnchor = targetSide === 'req' ? integrityReqBtnEl : integrityRespBtnEl;
    if (integrityOpen && integritySide === targetSide) {
      integrityOpen = false;
      return;
    }
    integritySide = targetSide;
    integrityAnchorEl = nextAnchor;
    integrityOpen = true;
  }

  let activeIntegrityTotal = $derived(
    integritySide === 'req' ? reqTotalBodyBytes : respTotalBodyBytes,
  );
  let activeIntegrityKept = $derived(integritySide === 'req' ? reqKeptBytes : respKeptBytes);
  let activeIntegritySpool = $derived(
    integritySide === 'req' ? reqBodyFileSize : respBodyFileSize,
  );
  let activeIntegrityReason = $derived(
    integritySide === 'req' ? reqOmittedReason : respOmittedReason,
  );

  async function openIpPopover(): Promise<void> {
    if (!flow.serverIP) return;
    ipPopoverOpen = true;
    if (ipData?.ip === flow.serverIP || ipLoading) return;
    ipLoading = true;
    ipError = '';
    try {
      ipData = await fetchIpQuery(flow.serverIP);
    } catch (err) {
      ipError = err instanceof Error ? err.message : String(err);
    } finally {
      ipLoading = false;
    }
  }

  async function handlePromoteBypass(): Promise<void> {
    if (!flow.host || sslBusy) return;
    sslBusy = true;
    try {
      await promoteSslAutoBypass(flow.host);
      toast(t('det.ab_promoted', { host: flow.host }));
      sslPopoverOpen = false;
    } catch (err) {
      toastError(err);
    } finally {
      sslBusy = false;
    }
  }

  async function handleRemoveBypass(): Promise<void> {
    if (!flow.host || sslBusy) return;
    sslBusy = true;
    try {
      await removeSslAutoBypass(flow.host);
      toast(t('det.ab_removed'));
      sslPopoverOpen = false;
    } catch (err) {
      toastError(err);
    } finally {
      sslBusy = false;
    }
  }

  function copyIpAll(): void {
    const lines = [
      `IP: ${flow.serverIP || ''}${flow.serverPort ? `:${flow.serverPort}` : ''}`,
      ipData?.location ||
        [ipData?.country, ipData?.province || ipData?.region, ipData?.city]
          .filter(Boolean)
          .join(' '),
      ipData?.isp ? `${t('det.ip_isp')}: ${ipData.isp}` : '',
      ipData?.org ? `${t('det.ip_org')}: ${ipData.org}` : '',
    ].filter(Boolean);
    copyText(lines.join('\n'));
  }

  function shouldIgnoreInspect(e: Event): boolean {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea')) return true;
    const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
    return Boolean(sel && sel.length > 0);
  }

  function handleInspect(e: MouseEvent, label: string, rawValue: string): void {
    if (!onInspectKv || !rawValue || shouldIgnoreInspect(e)) return;
    onInspectKv(label, rawValue, false);
  }

  function handleInspectKey(e: KeyboardEvent, label: string, rawValue: string): void {
    if (!onInspectKv || !rawValue) return;
    if (e.key === 'Enter' || e.key === ' ') {
      if ((e.target as HTMLElement | null)?.closest('button, a, input, select, textarea')) return;
      e.preventDefault();
      onInspectKv(label, rawValue, false);
    }
  }

  let ipLocation = $derived(
    ipData?.location ||
      [ipData?.country, ipData?.province || ipData?.region, ipData?.city]
        .filter(Boolean)
        .join(' ') ||
      '-',
  );
  let tlsCipher = $derived(flow.tls?.cipherSuite || flow.tls?.cipher || '');
  let serverCert = $derived(flow.tls?.serverCert);
</script>

{#snippet rowActs(label: string, rawValue: string)}
  <span class="dp-row-acts">
    <button
      type="button"
      class="dp-mini-btn"
      data-tip={t('bc.copy_value')}
      aria-label={t('bc.copy_value')}
      onclick={(e) => {
        e.stopPropagation();
        copyText(rawValue);
      }}
    >
      <Icon name="ic_action_copy" />
    </button>
    <button
      type="button"
      class="dp-mini-btn"
      data-tip={t('df.copy_line')}
      aria-label={t('df.copy_line')}
      onclick={(e) => {
        e.stopPropagation();
        copyText(`${label}: ${rawValue}`);
      }}
    >
      <Icon name="ic_action_clipboard" />
    </button>
  </span>
{/snippet}

<div class="dp-ov" data-testid={`detail-overview-${side}`}>
  <!-- Waiting / Error banners -->
  {#if flow.pending}
    <div class="dp-ov-banner dp-ov-wait" data-testid="detail-resp-waiting">
      <Icon name="ic_state_engine_started" />
      <span>{t('fl.loading')}</span>
    </div>
  {:else if flow.error}
    <div class="dp-ov-banner dp-ov-err" data-testid="detail-resp-error-banner">
      <Icon name="ic_page_error" />
      <span class="wb-break">{flow.error}</span>
    </div>
  {/if}

  <!-- Syntax-highlighted single-line URL box -->
  <div class="dp-url-box">
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <span
      class="dp-url-text wb-mono"
      class:dp-clickable={Boolean(onInspectKv && displayUrl)}
      role={onInspectKv ? 'button' : undefined}
      tabindex={onInspectKv ? 0 : undefined}
      onclick={(e) => handleInspect(e, 'URL', displayUrl)}
      onkeydown={(e) => handleInspectKey(e, 'URL', displayUrl)}
    >
      {#each urlTokens as tok, idx (`u-${idx}`)}
        <span style:color={URL_TOKEN_COLORS[tok.kind]}>{tok.text}</span>
      {/each}
    </span>
    <button
      type="button"
      class="dp-icon-btn"
      data-testid="wb-detail-copy-url"
      data-tip={t('diff.copy_url')}
      aria-label={t('diff.copy_url')}
      onclick={() => copyText(displayUrl)}
    >
      <Icon name="ic_action_copy" />
    </button>
  </div>

  <!-- Status / SSL / Integrity chips -->
  <div class="dp-chips">
    {#if flow.gatewayAction}
      <span class="dp-chip dp-chip-warn wb-mono">
        {flow.gatewayAction}{flow.gatewayRule ? `: ${flow.gatewayRule}` : ''}
      </span>
    {/if}
    {#if flow.replay}
      <span class="dp-chip wb-mono">{t('det.ov_replay_val')}</span>
    {/if}
    {#if flow.incognito}
      <span class="dp-chip wb-mono">Incognito</span>
    {/if}
    {#if flow.aiRuleHit || flow.origin}
      <span class="dp-chip dp-chip-info wb-mono">{flow.origin || 'AI'}</span>
    {/if}
    {#if flow.isGrpc && flow.grpcStatus !== undefined}
      <span class="dp-chip dp-chip-info wb-mono">
        gRPC {flow.grpcStatus}{flow.grpcMessage ? ` · ${flow.grpcMessage}` : ''}
      </span>
    {/if}
    {#if flow.directResponse}
      <span class="dp-chip dp-chip-info wb-mono">{t('rw.direct_tag')}</span>
    {/if}
    {#if sslBypassState}
      <button
        type="button"
        class="dp-chip dp-chip-warn"
        bind:this={sslAnchorEl}
        data-testid="detail-ssl-bypass-chip"
        onclick={() => (sslPopoverOpen = !sslPopoverOpen)}
      >
        <Icon name="ic_warning" />
        <span>{sslBypassState === 'cert' ? t('det.ab_badge_cert') : t('det.ab_badge_auto')}</span>
      </button>
    {/if}
    {#if reqHasIntegrityIssue || reqBodyFileSize}
      <button
        type="button"
        class="dp-chip"
        class:dp-chip-warn={reqHasIntegrityIssue}
        bind:this={integrityReqBtnEl}
        data-testid="detail-integrity-req"
        onclick={() => openIntegrity('req')}
      >
        {reqHasIntegrityIssue ? t('di.truncated_tag') : `Spool ${formatBytes(reqBodyFileSize)}`}
      </button>
    {/if}
    {#if respHasIntegrityIssue || respBodyFileSize}
      <button
        type="button"
        class="dp-chip"
        class:dp-chip-warn={respHasIntegrityIssue}
        bind:this={integrityRespBtnEl}
        data-testid="detail-integrity-resp"
        onclick={() => openIntegrity('resp')}
      >
        {respHasIntegrityIssue ? t('di.truncated_tag') : `Spool ${formatBytes(respBodyFileSize)}`}
      </button>
    {/if}
  </div>

  <!-- Unified Request + Response KV Table -->
  <table class="dp-kv-table">
    <tbody>
      <tr>
        <th scope="row">{t('diff.ov_status')}</th>
        <td
          class="dp-val"
          class:dp-clickable={Boolean(onInspectKv)}
          onclick={(e) => handleInspect(e, t('diff.ov_status'), statusText)}
        >
          <span class={`dp-val-txt wb-mono wb-tabular dp-status-${sTone}`}>{statusText}</span>
          {@render rowActs(t('diff.ov_status'), statusText)}
        </td>
      </tr>
      <tr>
        <th scope="row">{t('diff.ov_method')}</th>
        <td
          class="dp-val"
          class:dp-clickable={Boolean(onInspectKv && flow.method)}
          onclick={(e) => handleInspect(e, t('diff.ov_method'), flow.method || '')}
        >
          <span class="dp-val-txt wb-mono">{flow.method || '-'}</span>
          {@render rowActs(t('diff.ov_method'), flow.method || '')}
        </td>
      </tr>
      <tr>
        <th scope="row">{t('diff.ov_protocol')}</th>
        <td
          class="dp-val"
          class:dp-clickable={Boolean(onInspectKv)}
          onclick={(e) => handleInspect(e, t('diff.ov_protocol'), protocolText)}
        >
          <span class="dp-val-txt wb-mono">{protocolText}</span>
          {@render rowActs(t('diff.ov_protocol'), protocolText)}
        </td>
      </tr>
      <tr>
        <th scope="row">{t('fx.domain')}</th>
        <td
          class="dp-val"
          class:dp-clickable={Boolean(onInspectKv && flow.host)}
          onclick={(e) => handleInspect(e, t('fx.domain'), flow.host || '')}
        >
          <span class="dp-val-txt wb-mono">{flow.host || '-'}</span>
          {#if flow.host}
            {@render rowActs(t('fx.domain'), flow.host)}
          {/if}
        </td>
      </tr>
      <tr>
        <th scope="row">{t('det.ov_server_ip')}</th>
        <td class="dp-val">
          {#if flow.serverIP}
            {@const ipDisplay = `${flow.serverIP}${flow.serverPort ? `:${flow.serverPort}` : ''}`}
            <span class="dp-val-txt wb-mono">
              <button
                type="button"
                class="dp-ip-btn wb-mono"
                bind:this={ipAnchorEl}
                data-testid="detail-server-ip-btn"
                data-tip={t('det.ip_query_tip')}
                onclick={(e) => {
                  e.stopPropagation();
                  void openIpPopover();
                }}
              >
                {flow.serverIP}
              </button>{#if flow.serverPort}<span class="dp-sub-meta">:{flow.serverPort}</span>{/if}
            </span>
            {@render rowActs(t('det.ov_server_ip'), ipDisplay)}
          {:else}
            <span class="dp-val-txt wb-mono">-</span>
          {/if}
        </td>
      </tr>
      {#if flow.appPackage || flow.appName}
        <tr>
          <th scope="row">{t('det.ov_src_app')}</th>
          <td
            class="dp-val"
            class:dp-clickable={Boolean(onInspectKv && appDisplayText)}
            onclick={(e) => handleInspect(e, t('det.ov_src_app'), appDisplayText)}
          >
            <span class="dp-val-line">
              {#if showAppIcon}
                <img
                  class="dp-app-icon"
                  src={appIconSrc}
                  alt=""
                  width="16"
                  height="16"
                  onerror={() => (failedIconSrc = appIconSrc)}
                />
              {:else}
                <span class="dp-app-fallback" aria-hidden="true">
                  <Icon name="ic_device_desktop" />
                </span>
              {/if}
              <span class="dp-val-txt wb-mono">
                {appFriendlyName}{#if appPkg && appFriendlyName !== appPkg}<span class="dp-sub-meta"> ({appPkg})</span>{/if}
              </span>
            </span>
            {@render rowActs(t('det.ov_src_app'), appDisplayText)}
          </td>
        </tr>
      {/if}
      {#if sourceDeviceText}
        <tr>
          <th scope="row">{t('det.ov_src_dev')}</th>
          <td
            class="dp-val"
            class:dp-clickable={Boolean(onInspectKv)}
            onclick={(e) => handleInspect(e, t('det.ov_src_dev'), sourceDeviceText)}
          >
            <span class="dp-val-txt wb-mono">{sourceDeviceText}</span>
            {@render rowActs(t('det.ov_src_dev'), sourceDeviceText)}
          </td>
        </tr>
      {/if}
      {#if flow.clientModel}
        <tr>
          <th scope="row">{t('fc.device_model')}</th>
          <td
            class="dp-val"
            class:dp-clickable={Boolean(onInspectKv)}
            onclick={(e) => handleInspect(e, t('fc.device_model'), flow.clientModel || '')}
          >
            <span class="dp-val-txt wb-mono">{flow.clientModel}</span>
            {@render rowActs(t('fc.device_model'), flow.clientModel)}
          </td>
        </tr>
      {/if}
      <tr>
        <th scope="row">{t('diff.ov_duration')}</th>
        <td class="dp-val">
          <span class="dp-val-txt wb-mono wb-tabular">
            {formatDuration(flow.durationMs, flow.pending)}
          </span>
        </td>
      </tr>
      <tr>
        <th scope="row">{t('diff.ov_resp_ct')}</th>
        <td
          class="dp-val"
          class:dp-clickable={Boolean(onInspectKv && effectiveRespCt)}
          onclick={(e) => handleInspect(e, t('diff.ov_resp_ct'), effectiveRespCt)}
        >
          <span class="dp-val-txt wb-mono">{effectiveRespCt || '-'}</span>
          {#if effectiveRespCt}
            {@render rowActs(t('diff.ov_resp_ct'), effectiveRespCt)}
          {/if}
        </td>
      </tr>
      {#if reqContentType}
        <tr>
          <th scope="row">{t('diff.ov_req_ct')}</th>
          <td
            class="dp-val"
            class:dp-clickable={Boolean(onInspectKv)}
            onclick={(e) => handleInspect(e, t('diff.ov_req_ct'), reqContentType)}
          >
            <span class="dp-val-txt wb-mono">{reqContentType}</span>
            {@render rowActs(t('diff.ov_req_ct'), reqContentType)}
          </td>
        </tr>
      {/if}
      <tr>
        <th scope="row">{t('diff.ov_req_size')}</th>
        <td
          class="dp-val"
          class:dp-clickable={Boolean(onInspectKv)}
          onclick={(e) => handleInspect(e, t('diff.ov_req_size'), reqSizeText)}
        >
          <span class="dp-val-txt wb-mono wb-tabular">
            {formatBytes(flow.reqSize)}{#if flow.reqHeadersSize !== undefined || flow.reqBodySize !== undefined}<span class="dp-sub-meta"> (H {formatBytes(flow.reqHeadersSize)} / B {formatBytes(flow.reqBodySize)})</span>{/if}
          </span>
          {@render rowActs(t('diff.ov_req_size'), reqSizeText)}
        </td>
      </tr>
      <tr>
        <th scope="row">{t('diff.ov_resp_size')}</th>
        <td
          class="dp-val"
          class:dp-clickable={Boolean(onInspectKv)}
          onclick={(e) => handleInspect(e, t('diff.ov_resp_size'), respSizeText)}
        >
          <span class="dp-val-txt wb-mono wb-tabular">
            {formatBytes(flow.respSize)}{#if flow.respHeadersSize !== undefined || flow.respBodySize !== undefined}<span class="dp-sub-meta"> (H {formatBytes(flow.respHeadersSize)} / B {formatBytes(flow.respBodySize)})</span>{/if}
          </span>
          {@render rowActs(t('diff.ov_resp_size'), respSizeText)}
        </td>
      </tr>
      {#if keepAliveValue}
        <tr>
          <th scope="row">Keep-Alive</th>
          <td
            class="dp-val"
            class:dp-clickable={Boolean(onInspectKv)}
            onclick={(e) => handleInspect(e, 'Keep-Alive', keepAliveValue)}
          >
            <span class="dp-val-txt wb-mono">{keepAliveValue}</span>
            {@render rowActs('Keep-Alive', keepAliveValue)}
          </td>
        </tr>
      {/if}
      {#if flow.remark}
        <tr>
          <th scope="row">{t('fl.find_note')}</th>
          <td
            class="dp-val"
            class:dp-clickable={Boolean(onInspectKv)}
            onclick={(e) => handleInspect(e, t('fl.find_note'), flow.remark || '')}
          >
            <span class="dp-val-txt">{flow.remark}</span>
            {@render rowActs(t('fl.find_note'), flow.remark)}
          </td>
        </tr>
      {/if}
      {#if flow.notes && flow.notes.length > 0}
        {@const notesText = flow.notes.join(' · ')}
        <tr>
          <th scope="row">{t('detail.tab_console')}</th>
          <td
            class="dp-val"
            class:dp-clickable={Boolean(onInspectKv)}
            onclick={(e) => handleInspect(e, t('detail.tab_console'), notesText)}
          >
            <span class="dp-val-txt">{notesText}</span>
            {@render rowActs(t('detail.tab_console'), notesText)}
          </td>
        </tr>
      {/if}
    </tbody>
  </table>

  <!-- Collapsible Timing Waterfall (default expanded) -->
  <section class="dp-section" data-testid="detail-gantt-waterfall">
    <button
      type="button"
      class="dp-section-head"
      aria-expanded={timingOpen}
      onclick={() => (timingOpen = !timingOpen)}
    >
      <span class="dp-section-title">
        <span class="dp-chev" class:dp-chev-open={timingOpen} aria-hidden="true">
          <Icon name="ui_chevron_down" />
        </span>
        <span>{t('det.wf_head', { dur: formatDuration(waterfall.totalMs, waterfall.pending) })}</span>
      </span>
      <span class="wb-mono wb-tabular dp-section-meta">{waterfall.totalMs} ms</span>
    </button>
    {#if timingOpen}
      <div class="dp-wf">
        {#each waterfall.phases as ph (ph.id)}
          <div class="dp-wf-row">
            <span class="dp-wf-lbl">
              {ph.id === 'send'
                ? t('det.wf_send')
                : ph.id === 'ttfb'
                  ? t('det.wf_ttfb')
                  : t('det.wf_download')}
            </span>
            <div class="dp-wf-track">
              <div
                class={`dp-wf-bar dp-wf-${ph.id}`}
                style:left={`${ph.startPct.toFixed(2)}%`}
                style:width={`${ph.widthPct.toFixed(2)}%`}
                style:min-width={ph.ms > 0 ? '3px' : '0'}
              ></div>
            </div>
            <span class="dp-wf-ms wb-mono wb-tabular">{ph.ms} ms</span>
            <span class="dp-wf-pct wb-mono wb-tabular">{ph.pctOfTotal.toFixed(0)}%</span>
          </div>
        {/each}
        <div class="dp-wf-row dp-wf-total-row">
          <span class="dp-wf-lbl">{t('det.wf_total')}</span>
          <div class="dp-wf-track">
            <div
              class="dp-wf-bar dp-wf-total"
              style:left="0%"
              style:width={waterfall.totalMs > 0 ? '100%' : '0%'}
            ></div>
          </div>
          <span class="dp-wf-ms wb-mono wb-tabular">{waterfall.totalMs} ms</span>
          <span class="dp-wf-pct wb-mono wb-tabular">{waterfall.totalMs > 0 ? '100%' : '0%'}</span>
        </div>
      </div>
    {/if}
  </section>

  <!-- Collapsible Connection Info (default collapsed) -->
  <section class="dp-section" data-testid="detail-conn-section">
    <button
      type="button"
      class="dp-section-head"
      aria-expanded={connOpen}
      onclick={() => (connOpen = !connOpen)}
    >
      <span class="dp-section-title">
        <span class="dp-chev" class:dp-chev-open={connOpen} aria-hidden="true">
          <Icon name="ui_chevron_down" />
        </span>
        <span>{t('ds.ov_conn')}</span>
      </span>
      <span class="wb-mono wb-tabular dp-section-meta">
        #{flow.connId ?? '-'} / {flow.streamId ?? '-'}
      </span>
    </button>
    {#if connOpen}
      <table class="dp-kv-table dp-kv-compact">
        <tbody>
          <tr>
            <th scope="row">Flow ID</th>
            <td
              class="dp-val"
              class:dp-clickable={Boolean(onInspectKv && flow.id)}
              onclick={(e) => handleInspect(e, 'Flow ID', String(flow.id || ''))}
            >
              <span class="dp-val-txt wb-mono">{flow.id || '-'}</span>
              {#if flow.id}
                {@render rowActs('Flow ID', String(flow.id))}
              {/if}
            </td>
          </tr>
          <tr>
            <th scope="row">{t('di.col_time')}</th>
            <td class="dp-val">
              <span class="dp-val-txt wb-mono wb-tabular">{startTimeText}</span>
            </td>
          </tr>
          <tr>
            <th scope="row">{t('det.ov_conn_id')} / {t('ds.ov_stream')}</th>
            <td class="dp-val">
              <span class="dp-val-txt wb-mono wb-tabular">#{flow.connId ?? '-'} / {flow.streamId ?? '-'}</span>
            </td>
          </tr>
          <tr>
            <th scope="row">{t('ds.ov_client')}</th>
            <td
              class="dp-val"
              class:dp-clickable={Boolean(onInspectKv && clientAddrText)}
              onclick={(e) => handleInspect(e, t('ds.ov_client'), clientAddrText)}
            >
              <span class="dp-val-txt wb-mono">{clientAddrText || '-'}</span>
              {#if clientAddrText}
                {@render rowActs(t('ds.ov_client'), clientAddrText)}
              {/if}
            </td>
          </tr>
        </tbody>
      </table>
    {/if}
  </section>

  <!-- Collapsible TLS & Certificate Chain (shown only when flow.tls exists; default collapsed unless alert) -->
  {#if flow.tls}
    <section class="dp-section" data-testid="detail-tls-section">
      <button
        type="button"
        class="dp-section-head"
        aria-expanded={tlsOpen}
        onclick={toggleTls}
      >
        <span class="dp-section-title">
          <span class="dp-chev" class:dp-chev-open={tlsOpen} aria-hidden="true">
            <Icon name="ui_chevron_down" />
          </span>
          <span>TLS / Cert</span>
          {#if tlsHasAlert}
            <span class="dp-tls-alert-dot" data-tip={t('det.tls_cert_warn')}></span>
          {/if}
        </span>
        <span class="wb-mono dp-section-meta">
          {flow.tls.version || ''}{flow.tls.alpn ? ` · ${flow.tls.alpn}` : ''}
        </span>
      </button>
      {#if tlsOpen}
        <table class="dp-kv-table dp-kv-compact">
          <tbody>
            {#if tlsCipher}
              <tr>
                <th scope="row">Cipher</th>
                <td
                  class="dp-val"
                  class:dp-clickable={Boolean(onInspectKv)}
                  onclick={(e) => handleInspect(e, 'Cipher', tlsCipher)}
                >
                  <span class="dp-val-txt wb-mono">{tlsCipher}</span>
                  {@render rowActs('Cipher', tlsCipher)}
                </td>
              </tr>
            {/if}
            {#if flow.tls.serverName}
              <tr>
                <th scope="row">SNI</th>
                <td
                  class="dp-val"
                  class:dp-clickable={Boolean(onInspectKv)}
                  onclick={(e) => handleInspect(e, 'SNI', flow.tls?.serverName || '')}
                >
                  <span class="dp-val-txt wb-mono">{flow.tls.serverName}</span>
                  {@render rowActs('SNI', flow.tls.serverName)}
                </td>
              </tr>
            {/if}
            {#if flow.tls.chainLen}
              <tr>
                <th scope="row">Chain</th>
                <td class="dp-val">
                  <span class="dp-val-txt wb-mono wb-tabular">{flow.tls.chainLen}</span>
                </td>
              </tr>
            {/if}
            {#if serverCert}
              {@const subjectVal = serverCert.commonName || serverCert.subject || '-'}
              {@const issuerVal = serverCert.issuerCommonName || serverCert.issuer || '-'}
              <tr>
                <th scope="row">Subject</th>
                <td
                  class="dp-val"
                  class:dp-clickable={Boolean(onInspectKv)}
                  onclick={(e) => handleInspect(e, 'Subject', subjectVal)}
                >
                  <span class="dp-val-txt wb-mono">{subjectVal}</span>
                  {@render rowActs('Subject', subjectVal)}
                </td>
              </tr>
              <tr>
                <th scope="row">Issuer</th>
                <td
                  class="dp-val"
                  class:dp-clickable={Boolean(onInspectKv)}
                  onclick={(e) => handleInspect(e, 'Issuer', issuerVal)}
                >
                  <span class="dp-val-txt wb-mono">{issuerVal}</span>
                  {@render rowActs('Issuer', issuerVal)}
                </td>
              </tr>
              {#if serverCert.notAfter}
                {@const validVal = `${serverCert.notBefore || '?'} → ${serverCert.notAfter}`}
                <tr>
                  <th scope="row">Valid</th>
                  <td
                    class="dp-val"
                    class:dp-clickable={Boolean(onInspectKv)}
                    onclick={(e) => handleInspect(e, 'Valid', validVal)}
                  >
                    <span class="dp-val-txt wb-mono wb-tabular">{validVal}</span>
                    {@render rowActs('Valid', validVal)}
                  </td>
                </tr>
              {/if}
              {#if serverCert.serialNumber}
                <tr>
                  <th scope="row">Serial</th>
                  <td
                    class="dp-val"
                    class:dp-clickable={Boolean(onInspectKv)}
                    onclick={(e) => handleInspect(e, 'Serial', serverCert.serialNumber || '')}
                  >
                    <span class="dp-val-txt wb-mono">{serverCert.serialNumber}</span>
                    {@render rowActs('Serial', serverCert.serialNumber)}
                  </td>
                </tr>
              {/if}
              {#if serverCert.dnsNames && serverCert.dnsNames.length > 0}
                {@const sanVal = serverCert.dnsNames.join(', ')}
                <tr>
                  <th scope="row">SAN</th>
                  <td
                    class="dp-val"
                    class:dp-clickable={Boolean(onInspectKv)}
                    onclick={(e) => handleInspect(e, 'SAN', sanVal)}
                  >
                    <span class="dp-val-txt wb-mono">{sanVal}</span>
                    {@render rowActs('SAN', sanVal)}
                  </td>
                </tr>
              {/if}
              {#if serverCert.fingerprintSha1}
                <tr>
                  <th scope="row">SHA-1</th>
                  <td
                    class="dp-val"
                    class:dp-clickable={Boolean(onInspectKv)}
                    onclick={(e) => handleInspect(e, 'SHA-1', serverCert.fingerprintSha1 || '')}
                  >
                    <span class="dp-val-txt wb-mono">{serverCert.fingerprintSha1}</span>
                    {@render rowActs('SHA-1', serverCert.fingerprintSha1)}
                  </td>
                </tr>
              {/if}
              {#if serverCert.fingerprintSha256}
                <tr>
                  <th scope="row">SHA-256</th>
                  <td
                    class="dp-val"
                    class:dp-clickable={Boolean(onInspectKv)}
                    onclick={(e) => handleInspect(e, 'SHA-256', serverCert.fingerprintSha256 || '')}
                  >
                    <span class="dp-val-txt wb-mono">{serverCert.fingerprintSha256}</span>
                    {@render rowActs('SHA-256', serverCert.fingerprintSha256)}
                  </td>
                </tr>
              {/if}
            {/if}
            {#if flow.tls.clientCert}
              {@const clientCertVal =
                flow.tls.clientCert.commonName ||
                flow.tls.clientCert.subject ||
                flow.tls.clientCert.serialNumber ||
                '-'}
              <tr>
                <th scope="row">Client Cert</th>
                <td
                  class="dp-val"
                  class:dp-clickable={Boolean(onInspectKv)}
                  onclick={(e) => handleInspect(e, 'Client Cert', clientCertVal)}
                >
                  <span class="dp-val-txt wb-mono">{clientCertVal}</span>
                  {@render rowActs('Client Cert', clientCertVal)}
                </td>
              </tr>
            {/if}
            {#if flow.tls.certWarning}
              <tr>
                <th scope="row">{t('det.tls_cert_warn')}</th>
                <td
                  class="dp-val"
                  class:dp-clickable={Boolean(onInspectKv)}
                  onclick={(e) =>
                    handleInspect(e, t('det.tls_cert_warn'), flow.tls?.certWarning || '')}
                >
                  <span class="dp-val-txt dp-status-warn">{flow.tls.certWarning}</span>
                  {@render rowActs(t('det.tls_cert_warn'), flow.tls.certWarning)}
                </td>
              </tr>
            {/if}
            {#if flow.tls.handshakeError}
              <tr>
                <th scope="row">{t('det.ov_err_reason')}</th>
                <td
                  class="dp-val"
                  class:dp-clickable={Boolean(onInspectKv)}
                  onclick={(e) =>
                    handleInspect(e, t('det.ov_err_reason'), flow.tls?.handshakeError || '')}
                >
                  <span class="dp-val-txt dp-status-error">{flow.tls.handshakeError}</span>
                  {@render rowActs(t('det.ov_err_reason'), flow.tls.handshakeError)}
                </td>
              </tr>
            {/if}
          </tbody>
        </table>
      {/if}
    </section>
  {/if}
</div>

<!-- Server IP Query Popover -->
<Popover
  bind:open={ipPopoverOpen}
  anchor={ipAnchorEl}
  placement="bottom-start"
  width="280px"
  testId="detail-ip-popover"
  ariaLabel={t('det.ip_aria')}
>
  <div class="dp-pop">
    <div class="dp-pop-head">
      <span class="wb-mono">{flow.serverIP}</span>
      <div class="dp-pop-acts">
        <button type="button" class="dp-pop-btn" onclick={() => copyText(flow.serverIP || '')}>
          {t('det.ip_copy')}
        </button>
        <button type="button" class="dp-pop-btn" onclick={copyIpAll}>
          {t('det.ip_copy_all')}
        </button>
      </div>
    </div>
    {#if ipLoading}
      <div class="dp-pop-msg">{t('det.ip_loading')}</div>
    {:else if ipError}
      <div class="dp-pop-msg dp-status-error">{t('det.ip_fail_msg', { msg: ipError })}</div>
    {:else if ipData}
      <dl class="dp-pop-kv">
        <div><dt>{t('det.ip_loc')}</dt><dd>{ipLocation}</dd></div>
        {#if ipData.isp}<div><dt>{t('det.ip_isp')}</dt><dd>{ipData.isp}</dd></div>{/if}
        {#if ipData.org}<div><dt>{t('det.ip_org')}</dt><dd>{ipData.org}</dd></div>{/if}
        {#if ipData.asn}<div><dt>ASN</dt><dd class="wb-mono wb-break">{ipData.asn}</dd></div>{/if}
        {#if Array.isArray(ipData.ptr) && ipData.ptr.length > 0}
          <div><dt>PTR</dt><dd class="wb-mono wb-break">{ipData.ptr.join(', ')}</dd></div>
        {/if}
        {#if flow.serverPort}
          <div><dt>{t('det.ip_port')}</dt><dd class="wb-mono">{flow.serverPort}</dd></div>
        {/if}
      </dl>
    {/if}
  </div>
</Popover>

<!-- SSL Auto-Bypass Quick Action Popover -->
<Popover
  bind:open={sslPopoverOpen}
  anchor={sslAnchorEl}
  placement="bottom-start"
  width="260px"
  testId="detail-ssl-popover"
  ariaLabel="SSL"
>
  <div class="dp-pop">
    <div class="dp-pop-head">
      <span class="wb-mono">{flow.host}</span>
    </div>
    <p class="dp-pop-desc">
      {sslBypassState === 'cert'
        ? t('det.ab_summary_failed', { host: flow.host || '' })
        : t('det.ab_summary_bypassed', { host: flow.host || '' })}
    </p>
    <div class="dp-pop-col">
      <button type="button" class="dp-pop-act" disabled={sslBusy} onclick={() => void handlePromoteBypass()}>
        {t('det.ab_btn_promote')}
      </button>
      <button type="button" class="dp-pop-act" disabled={sslBusy} onclick={() => void handleRemoveBypass()}>
        {t('det.ab_btn_remove')}
      </button>
      {#if onJumpTool}
        <button
          type="button"
          class="dp-pop-act"
          onclick={() => {
            sslPopoverOpen = false;
            onJumpTool?.('sslproxying', { host: flow.host });
          }}
        >
          {t('det.ab_btn_settings')}
        </button>
      {/if}
    </div>
  </div>
</Popover>

<!-- Body Integrity Popover -->
<Popover
  bind:open={integrityOpen}
  anchor={integrityAnchorEl}
  placement="bottom-start"
  width="260px"
  testId="detail-integrity-popover"
  ariaLabel="Body"
>
  <div class="dp-pop">
    <dl class="dp-pop-kv">
      <div><dt>Total</dt><dd class="wb-mono">{formatBytes(activeIntegrityTotal)}</dd></div>
      {#if activeIntegrityKept !== undefined}
        <div><dt>Kept</dt><dd class="wb-mono">{formatBytes(activeIntegrityKept)}</dd></div>
      {/if}
      {#if activeIntegritySpool}
        <div><dt>Spool</dt><dd class="wb-mono">{formatBytes(activeIntegritySpool)}</dd></div>
      {/if}
      {#if activeIntegrityReason}
        <div><dt>Reason</dt><dd class="wb-mono">{activeIntegrityReason}</dd></div>
      {/if}
    </dl>
    <div class="dp-pop-acts">
      {#if onOpenFullBody}
        <button
          type="button"
          class="dp-pop-btn"
          onclick={() => {
            const targetSide = integritySide;
            integrityOpen = false;
            onOpenFullBody?.(targetSide);
          }}
        >
          {t('di.ws_act_full')}
        </button>
      {/if}
      {#if onSaveRaw}
        <button
          type="button"
          class="dp-pop-btn"
          onclick={() => {
            const targetSide = integritySide;
            integrityOpen = false;
            onSaveRaw?.(targetSide);
          }}
        >
          {t('be.download')}
        </button>
      {/if}
    </div>
  </div>
</Popover>

<style>
  .dp-ov {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 12px 12px;
  }

  .dp-ov-banner {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: var(--wb-r-sm);
    font-size: var(--wb-fs-xs);
  }

  .dp-ov-banner :global(svg) {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
  }

  .dp-ov-wait {
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    border: 1px solid var(--wb-outline-variant);
  }

  .dp-ov-err {
    background: var(--wb-error-container);
    color: var(--wb-on-error-container);
  }

  .dp-url-box {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 5px 6px 5px 10px;
    background: var(--wb-surface-container-low);
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-sm);
  }

  .dp-url-text {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--wb-fs-sm);
    line-height: 1.45;
    color: var(--wb-on-surface);
    user-select: text;
  }

  .dp-clickable {
    cursor: pointer;
  }

  .dp-icon-btn {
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
  }

  .dp-icon-btn :global(svg) {
    width: 14px;
    height: 14px;
  }

  .dp-icon-btn:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .dp-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .dp-chips:empty {
    display: none;
  }

  .dp-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    padding: 0 8px;
    border-radius: var(--wb-r-full);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
  }

  button.dp-chip {
    cursor: pointer;
  }

  button.dp-chip:hover {
    border-color: var(--wb-outline);
    color: var(--wb-on-surface);
  }

  .dp-chip :global(svg) {
    width: 12px;
    height: 12px;
  }

  .dp-chip-warn {
    background: var(--wb-warning-container);
    color: var(--wb-on-warning-container);
    border-color: color-mix(in srgb, var(--wb-warning) 35%, transparent);
  }

  .dp-chip-info {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    border-color: color-mix(in srgb, var(--wb-primary) 30%, transparent);
  }

  /* Unified KV Table */
  .dp-kv-table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
    font-size: var(--wb-fs-sm);
  }

  .dp-kv-compact {
    font-size: var(--wb-fs-xs);
  }

  .dp-kv-table tbody tr {
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .dp-kv-table tbody tr:last-child {
    border-bottom: 0;
  }

  .dp-kv-table tbody tr:hover {
    background: color-mix(in srgb, var(--wb-surface-container-high) 45%, transparent);
  }

  .dp-kv-table th {
    width: 34%;
    padding: 5px 8px 5px 4px;
    text-align: left;
    font-weight: 500;
    color: var(--wb-on-surface-variant);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    vertical-align: middle;
  }

  .dp-kv-compact th {
    padding: 4px 8px 4px 10px;
  }

  .dp-val {
    position: relative;
    padding: 5px 48px 5px 0;
    color: var(--wb-on-surface);
    user-select: text;
    vertical-align: middle;
  }

  .dp-kv-compact .dp-val {
    padding: 4px 48px 4px 0;
  }

  .dp-val-line {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .dp-val-txt {
    display: block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dp-app-icon {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    border-radius: 3px;
    object-fit: contain;
  }

  .dp-app-fallback {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--wb-on-surface-variant);
  }

  .dp-app-fallback :global(svg) {
    width: 13px;
    height: 13px;
  }

  /* Transparent hover action slot (never focus-within so buttons don't stick after click) */
  .dp-row-acts {
    position: absolute;
    top: 50%;
    right: 4px;
    transform: translateY(-50%);
    display: inline-flex;
    align-items: center;
    gap: 2px;
    opacity: 0;
    pointer-events: none;
    background: transparent;
  }

  .dp-kv-table tbody tr:hover .dp-row-acts,
  .dp-row-acts:has(.dp-mini-btn:focus-visible) {
    opacity: 1;
    pointer-events: auto;
  }

  .dp-mini-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
  }

  .dp-mini-btn :global(svg) {
    width: 12px;
    height: 12px;
  }

  .dp-mini-btn:hover {
    background: var(--wb-surface-container-highest, var(--wb-surface-container-high));
    color: var(--wb-on-surface);
  }

  .dp-sub-meta {
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
  }

  .dp-ip-btn {
    border: 0;
    padding: 0;
    background: transparent;
    color: var(--wb-primary);
    cursor: pointer;
    text-decoration: underline;
    text-decoration-style: dashed;
    text-underline-offset: 2px;
    font-size: inherit;
  }

  .dp-ip-btn:hover {
    text-decoration-style: solid;
  }

  .dp-status-ok { color: var(--wb-success); }
  .dp-status-warn { color: var(--wb-warning); }
  .dp-status-error { color: var(--wb-error); }

  /* Collapsible Sections */
  .dp-section {
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container-low);
    overflow: hidden;
  }

  .dp-section-head {
    width: 100%;
    border: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 5px 10px;
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    color: var(--wb-on-surface-variant);
    background: var(--wb-surface-container);
    cursor: pointer;
    text-align: left;
  }

  .dp-section-head[aria-expanded='true'] {
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .dp-section-head:hover {
    color: var(--wb-on-surface);
  }

  .dp-section-title {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }

  .dp-section-meta {
    font-weight: 500;
    flex-shrink: 0;
  }

  .dp-chev {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    transform: rotate(-90deg);
    transition: transform 120ms ease;
  }

  .dp-chev-open {
    transform: rotate(0deg);
  }

  .dp-chev :global(svg) {
    width: 12px;
    height: 12px;
  }

  .dp-tls-alert-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: var(--wb-warning);
    flex-shrink: 0;
  }

  .dp-wf {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 10px;
  }

  .dp-wf-row {
    display: grid;
    grid-template-columns: 88px minmax(0, 1fr) 54px 36px;
    align-items: center;
    gap: 8px;
    font-size: var(--wb-fs-xs);
  }

  .dp-wf-total-row {
    padding-top: 4px;
    border-top: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
    font-weight: 600;
  }

  .dp-wf-lbl {
    color: var(--wb-on-surface-variant);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dp-wf-total-row .dp-wf-lbl {
    color: var(--wb-on-surface);
  }

  .dp-wf-track {
    position: relative;
    height: 8px;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container-high);
    overflow: hidden;
  }

  .dp-wf-bar {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: var(--wb-r-full);
  }

  .dp-wf-send { background: var(--wb-tertiary); }
  .dp-wf-ttfb { background: var(--wb-primary); }
  .dp-wf-download { background: var(--wb-success); }
  .dp-wf-total { background: var(--wb-outline); }

  .dp-wf-ms,
  .dp-wf-pct {
    text-align: right;
    color: var(--wb-on-surface);
  }

  .dp-wf-pct {
    color: var(--wb-on-surface-variant);
  }

  /* Popovers */
  .dp-pop {
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: var(--wb-fs-xs);
  }

  .dp-pop-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-weight: 600;
    color: var(--wb-on-surface);
  }

  .dp-pop-acts {
    display: flex;
    gap: 6px;
  }

  .dp-pop-col {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .dp-pop-btn,
  .dp-pop-act {
    height: 24px;
    padding: 0 8px;
    border-radius: var(--wb-r-xs);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
    text-align: left;
  }

  .dp-pop-btn:hover,
  .dp-pop-act:hover:not(:disabled) {
    background: var(--wb-surface-container-high);
  }

  .dp-pop-desc,
  .dp-pop-msg {
    margin: 0;
    color: var(--wb-on-surface-variant);
    line-height: 1.4;
  }

  .dp-pop-kv {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
  }

  .dp-pop-kv > div {
    display: grid;
    grid-template-columns: 56px minmax(0, 1fr);
    gap: 6px;
  }

  .dp-pop-kv dt {
    color: var(--wb-on-surface-variant);
  }

  .dp-pop-kv dd {
    margin: 0;
    color: var(--wb-on-surface);
    word-break: break-all;
  }

  .wb-break {
    word-break: break-all;
  }
</style>
