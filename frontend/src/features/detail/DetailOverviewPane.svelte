<script lang="ts">
  // Rich Overview Pane for Request or Response side (M1-Parity #21)
  // Includes: clickable Server IP popover (/api/ipquery), TLS & cert chain +
  // handshake warnings, SSL auto-bypass / cert-rejected chip + quick actions,
  // body integrity chip + popover, waiting/disconnected overlay, staggered Gantt waterfall.
  import type { FlowDetail } from '../../lib/flow-detail';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import Popover from '../../lib/ui/Popover.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import {
    fetchIpQuery,
    promoteSslAutoBypass,
    removeSslAutoBypass,
    type IpQueryResult,
  } from '../workbench/detail-api';
  import { formatBytes, formatDuration, statusTone } from '../workbench/format';
  import { computeGanttWaterfall } from './gantt-timing';

  interface Props {
    flow: FlowDetail;
    side: 'req' | 'resp';
    contentType?: string;
    onJumpTool?: (toolId: string, ctx?: Record<string, unknown>) => void;
    onOpenFullBody?: () => void;
    onSaveRaw?: () => void;
  }

  let {
    flow,
    side,
    contentType = '',
    onJumpTool,
    onOpenFullBody,
    onSaveRaw,
  }: Props = $props();

  let displayUrl = $derived(flow.url || `${flow.host || ''}${flow.path || '/'}`);
  let sTone = $derived(statusTone(flow.statusCode, flow.pending));
  let waterfall = $derived(computeGanttWaterfall(flow));

  // Body integrity status
  let keptBytes = $derived(side === 'req' ? flow.reqBodyKept : flow.respBodyKept);
  let totalBodyBytes = $derived(
    (side === 'req' ? (flow.reqBodySize ?? flow.reqSize) : (flow.respBodySize ?? flow.respSize)) ?? 0,
  );
  let omittedReason = $derived(side === 'req' ? flow.reqBodyOmitted : flow.respBodyOmitted);
  let truncated = $derived(Boolean(side === 'req' ? flow.reqTruncated : flow.respTruncated));
  let bodyFileSize = $derived(side === 'req' ? flow.reqBodyFileSize : flow.respBodyFileSize);
  let hasIntegrityIssue = $derived(Boolean(truncated || omittedReason || (keptBytes !== undefined && totalBodyBytes > 0 && keptBytes < totalBodyBytes && !bodyFileSize)));

  // SSL auto-bypass detection (from notes/gateway/tls)
  let sslBypassState = $derived.by<'auto' | 'cert' | null>(() => {
    if (flow.tls?.handshakeError || flow.tls?.certWarning) return 'cert';
    if (flow.tunnel && flow.scheme === 'https') return 'auto';
    const joined = (flow.notes || []).join(' ').toLowerCase();
    if (joined.includes('auto-bypass') || joined.includes('autobypass') || joined.includes('bypass')) return 'auto';
    return null;
  });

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
  let integrityAnchorEl: HTMLElement | null = $state(null);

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
      ipData?.location || [ipData?.country, ipData?.province || ipData?.region, ipData?.city].filter(Boolean).join(' '),
      ipData?.isp ? `${t('det.ip_isp')}: ${ipData.isp}` : '',
      ipData?.org ? `${t('det.ip_org')}: ${ipData.org}` : '',
    ].filter(Boolean);
    copyText(lines.join('\n'));
  }

  let ipLocation = $derived(
    ipData?.location ||
      [ipData?.country, ipData?.province || ipData?.region, ipData?.city].filter(Boolean).join(' ') ||
      '-',
  );
  let tlsCipher = $derived(flow.tls?.cipherSuite || flow.tls?.cipher || '');
  let serverCert = $derived(flow.tls?.serverCert);
</script>

<div class="dp-ov" data-testid={`detail-overview-${side}`}>
  {#if side === 'resp' && flow.pending}
    <div class="dp-ov-banner dp-ov-wait" data-testid="detail-resp-waiting">
      <Icon name="ic_state_engine_started" />
      <span>{t('fl.loading')}</span>
    </div>
  {:else if side === 'resp' && flow.error}
    <div class="dp-ov-banner dp-ov-err" data-testid="detail-resp-error-banner">
      <Icon name="ic_page_error" />
      <span class="wb-break">{flow.error}</span>
    </div>
  {/if}

  {#if side === 'req'}
    <div class="dp-url-wrap">
      <div class="dp-url-box">
        <span class="dp-url-text wb-mono wb-break">{displayUrl}</span>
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
    </div>

    <div class="dp-chips">
      {#if flow.gatewayAction}
        <span class="dp-chip dp-chip-warn wb-mono">
          {flow.gatewayAction}{flow.gatewayRule ? `: ${flow.gatewayRule}` : ''}
        </span>
      {/if}
      {#if flow.replay}
        <span class="dp-chip wb-mono">Replay</span>
      {/if}
      {#if flow.incognito}
        <span class="dp-chip wb-mono">Incognito</span>
      {/if}
      {#if flow.aiRuleHit || flow.origin}
        <span class="dp-chip dp-chip-info wb-mono">{flow.origin || 'AI'}</span>
      {/if}
      {#if hasIntegrityIssue || bodyFileSize}
        <button
          type="button"
          class="dp-chip"
          class:dp-chip-warn={hasIntegrityIssue}
          bind:this={integrityAnchorEl}
          data-testid="detail-integrity-req"
          onclick={() => (integrityOpen = !integrityOpen)}
        >
          {hasIntegrityIssue ? t('di.truncated_tag') : `Spool ${formatBytes(bodyFileSize)}`}
        </button>
      {/if}
    </div>

    <dl class="dp-kv">
      <div class="dp-kv-row">
        <dt>{t('diff.ov_method')}</dt>
        <dd class="wb-mono">{flow.method}</dd>
      </div>
      <div class="dp-kv-row">
        <dt>{t('diff.ov_protocol')}</dt>
        <dd class="wb-mono">{flow.protocol || 'HTTP/1.1'}{flow.proxyProto ? ` · ${flow.proxyProto.toUpperCase()}` : ''}</dd>
      </div>
      <div class="dp-kv-row">
        <dt>{t('diff.ov_client_ip')}</dt>
        <dd class="wb-mono">
          {flow.clientIP
            ? `${flow.clientIP}${flow.clientPort ? `:${flow.clientPort}` : ''}`
            : flow.clientAddr || '-'}
          {#if flow.deviceName}
            <span class="dp-sub-meta"> · {flow.deviceName}</span>
          {/if}
        </dd>
      </div>
      {#if flow.appName || flow.appPackage}
        <div class="dp-kv-row">
          <dt>App</dt>
          <dd class="wb-mono wb-break">{flow.appName || flow.appPackage}</dd>
        </div>
      {/if}
      {#if flow.clientModel}
        <div class="dp-kv-row">
          <dt>Model</dt>
          <dd class="wb-mono wb-break">{flow.clientModel}</dd>
        </div>
      {/if}
      <div class="dp-kv-row">
        <dt>{t('diff.ov_req_ct')}</dt>
        <dd class="wb-mono wb-break">{contentType || '-'}</dd>
      </div>
      <div class="dp-kv-row">
        <dt>{t('diff.ov_req_size')}</dt>
        <dd class="wb-mono wb-tabular">
          {formatBytes(flow.reqSize)}
          {#if flow.reqHeadersSize !== undefined || flow.reqBodySize !== undefined}
            <span class="dp-sub-meta"> (H {formatBytes(flow.reqHeadersSize)} / B {formatBytes(flow.reqBodySize)})</span>
          {/if}
        </dd>
      </div>
      {#if flow.connId || flow.streamId}
        <div class="dp-kv-row">
          <dt>Conn / Stream</dt>
          <dd class="wb-mono wb-tabular">#{flow.connId ?? '-'} / {flow.streamId ?? '-'}</dd>
        </div>
      {/if}
    </dl>
  {:else}
    <div class="dp-chips">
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
      {#if hasIntegrityIssue || bodyFileSize}
        <button
          type="button"
          class="dp-chip"
          class:dp-chip-warn={hasIntegrityIssue}
          bind:this={integrityAnchorEl}
          data-testid="detail-integrity-resp"
          onclick={() => (integrityOpen = !integrityOpen)}
        >
          {hasIntegrityIssue ? t('di.truncated_tag') : `Spool ${formatBytes(bodyFileSize)}`}
        </button>
      {/if}
      {#if flow.isGrpc && flow.grpcStatus !== undefined}
        <span class="dp-chip dp-chip-info wb-mono">
          gRPC {flow.grpcStatus}{flow.grpcMessage ? ` · ${flow.grpcMessage}` : ''}
        </span>
      {/if}
      {#if flow.directResponse}
        <span class="dp-chip dp-chip-info wb-mono">{t('rw.direct_tag')}</span>
      {/if}
    </div>

    <dl class="dp-kv">
      <div class="dp-kv-row">
        <dt>{t('fl.find_status')}</dt>
        <dd class={`wb-mono wb-tabular dp-status-${sTone}`}>
          {flow.pending || flow.statusCode === 0 ? '…' : `${flow.statusCode} ${flow.statusText || ''}`}
        </dd>
      </div>
      <div class="dp-kv-row">
        <dt>{t('diff.ov_server_ip')}</dt>
        <dd class="wb-mono">
          {#if flow.serverIP}
            <button
              type="button"
              class="dp-link-btn wb-mono"
              bind:this={ipAnchorEl}
              data-testid="detail-server-ip-btn"
              onclick={() => void openIpPopover()}
            >
              {flow.serverIP}{flow.serverPort ? `:${flow.serverPort}` : ''}
            </button>
          {:else}
            -
          {/if}
        </dd>
      </div>
      <div class="dp-kv-row">
        <dt>{t('diff.ov_resp_ct')}</dt>
        <dd class="wb-mono wb-break">{contentType || '-'}</dd>
      </div>
      <div class="dp-kv-row">
        <dt>{t('diff.ov_resp_size')}</dt>
        <dd class="wb-mono wb-tabular">
          {formatBytes(flow.respSize)}
          {#if flow.respHeadersSize !== undefined || flow.respBodySize !== undefined}
            <span class="dp-sub-meta"> (H {formatBytes(flow.respHeadersSize)} / B {formatBytes(flow.respBodySize)})</span>
          {/if}
        </dd>
      </div>
      <div class="dp-kv-row">
        <dt>{t('diff.ov_duration')}</dt>
        <dd class="wb-mono wb-tabular">{formatDuration(flow.durationMs, flow.pending)}</dd>
      </div>
      {#if flow.notes && flow.notes.length > 0}
        <div class="dp-kv-row">
          <dt>{t('detail.tab_console')}</dt>
          <dd class="wb-break">{flow.notes.join(' · ')}</dd>
        </div>
      {/if}
    </dl>

    <!-- Staggered Gantt Waterfall Card -->
    <div class="dp-section" data-testid="detail-gantt-waterfall">
      <div class="dp-section-head">
        <span>{t('det.wf_head', { dur: formatDuration(waterfall.totalMs, waterfall.pending) })}</span>
        <span class="wb-mono wb-tabular">{waterfall.totalMs} ms</span>
      </div>
      <div class="dp-wf">
        {#each waterfall.phases as ph (ph.id)}
          <div class="dp-wf-row">
            <span class="dp-wf-lbl">
              {ph.id === 'send' ? t('det.wf_send') : ph.id === 'ttfb' ? t('det.wf_ttfb') : t('det.wf_download')}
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
          </div>
        {/each}
      </div>
    </div>

    <!-- TLS & Certificate Chain Card -->
    {#if flow.tls}
      <div class="dp-section" data-testid="detail-tls-section">
        <div class="dp-section-head">
          <span>TLS / Cert</span>
          <span class="wb-mono">{flow.tls.version || ''}{flow.tls.alpn ? ` · ${flow.tls.alpn}` : ''}</span>
        </div>
        <dl class="dp-kv dp-kv-compact">
          {#if tlsCipher}
            <div class="dp-kv-row">
              <dt>Cipher</dt>
              <dd class="wb-mono wb-break">{tlsCipher}</dd>
            </div>
          {/if}
          {#if flow.tls.serverName}
            <div class="dp-kv-row">
              <dt>SNI</dt>
              <dd class="wb-mono wb-break">{flow.tls.serverName}</dd>
            </div>
          {/if}
          {#if flow.tls.chainLen}
            <div class="dp-kv-row">
              <dt>Chain</dt>
              <dd class="wb-mono wb-tabular">{flow.tls.chainLen}</dd>
            </div>
          {/if}
          {#if serverCert}
            <div class="dp-kv-row">
              <dt>Subject</dt>
              <dd class="wb-mono wb-break">{serverCert.commonName || serverCert.subject || '-'}</dd>
            </div>
            <div class="dp-kv-row">
              <dt>Issuer</dt>
              <dd class="wb-mono wb-break">{serverCert.issuerCommonName || serverCert.issuer || '-'}</dd>
            </div>
            {#if serverCert.notAfter}
              <div class="dp-kv-row">
                <dt>Valid</dt>
                <dd class="wb-mono wb-tabular">{serverCert.notBefore || '?'} → {serverCert.notAfter}</dd>
              </div>
            {/if}
            {#if serverCert.serialNumber}
              <div class="dp-kv-row">
                <dt>Serial</dt>
                <dd class="wb-mono wb-break">{serverCert.serialNumber}</dd>
              </div>
            {/if}
            {#if serverCert.dnsNames && serverCert.dnsNames.length > 0}
              <div class="dp-kv-row">
                <dt>SAN</dt>
                <dd class="wb-mono wb-break">{serverCert.dnsNames.join(', ')}</dd>
              </div>
            {/if}
            {#if serverCert.fingerprintSha1}
              <div class="dp-kv-row">
                <dt>SHA-1</dt>
                <dd class="wb-mono wb-break">{serverCert.fingerprintSha1}</dd>
              </div>
            {/if}
            {#if serverCert.fingerprintSha256}
              <div class="dp-kv-row">
                <dt>SHA-256</dt>
                <dd class="wb-mono wb-break">{serverCert.fingerprintSha256}</dd>
              </div>
            {/if}
          {/if}
          {#if flow.tls.clientCert}
            <div class="dp-kv-row">
              <dt>Client Cert</dt>
              <dd class="wb-mono wb-break">
                {flow.tls.clientCert.commonName || flow.tls.clientCert.subject || flow.tls.clientCert.serialNumber || '-'}
              </dd>
            </div>
          {/if}
          {#if flow.tls.certWarning}
            <div class="dp-kv-row">
              <dt>Warning</dt>
              <dd class="dp-status-warn wb-break">{flow.tls.certWarning}</dd>
            </div>
          {/if}
          {#if flow.tls.handshakeError}
            <div class="dp-kv-row">
              <dt>Error</dt>
              <dd class="dp-status-error wb-break">{flow.tls.handshakeError}</dd>
            </div>
          {/if}
        </dl>
      </div>
    {/if}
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
        {#if Array.isArray(ipData.ptr) && ipData.ptr.length > 0}<div><dt>PTR</dt><dd class="wb-mono wb-break">{ipData.ptr.join(', ')}</dd></div>{/if}
        {#if flow.serverPort}<div><dt>{t('det.ip_port')}</dt><dd class="wb-mono">{flow.serverPort}</dd></div>{/if}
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
      <div><dt>Total</dt><dd class="wb-mono">{formatBytes(totalBodyBytes)}</dd></div>
      {#if keptBytes !== undefined}
        <div><dt>Kept</dt><dd class="wb-mono">{formatBytes(keptBytes)}</dd></div>
      {/if}
      {#if bodyFileSize}
        <div><dt>Spool</dt><dd class="wb-mono">{formatBytes(bodyFileSize)}</dd></div>
      {/if}
      {#if omittedReason}
        <div><dt>Reason</dt><dd class="wb-mono">{omittedReason}</dd></div>
      {/if}
    </dl>
    <div class="dp-pop-acts">
      {#if onOpenFullBody}
        <button type="button" class="dp-pop-btn" onclick={() => { integrityOpen = false; onOpenFullBody?.(); }}>
          {t('di.ws_act_full')}
        </button>
      {/if}
      {#if onSaveRaw}
        <button type="button" class="dp-pop-btn" onclick={() => { integrityOpen = false; onSaveRaw?.(); }}>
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

  .dp-url-wrap {
    padding-top: 2px;
  }

  .dp-url-box {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 7px 8px 7px 10px;
    background: var(--wb-surface-container-low);
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-sm);
  }

  .dp-url-text {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--wb-fs-sm);
    line-height: 1.45;
    color: var(--wb-on-surface);
    user-select: text;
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

  .dp-kv {
    display: flex;
    flex-direction: column;
    margin: 0;
    font-size: var(--wb-fs-sm);
  }

  .dp-kv-compact {
    padding: 4px 10px 6px;
    font-size: var(--wb-fs-xs);
  }

  .dp-kv-row {
    display: grid;
    grid-template-columns: 96px minmax(0, 1fr);
    gap: 10px;
    padding: 6px 0;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
    align-items: baseline;
  }

  .dp-kv-row:last-child {
    border-bottom: 0;
  }

  .dp-kv dt {
    color: var(--wb-on-surface-variant);
    font-weight: 500;
  }

  .dp-kv dd {
    margin: 0;
    color: var(--wb-on-surface);
    user-select: text;
  }

  .dp-sub-meta {
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
  }

  .dp-link-btn {
    border: 0;
    padding: 0;
    background: transparent;
    color: var(--wb-primary);
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 2px;
    font-size: inherit;
  }

  .dp-status-ok { color: var(--wb-success); }
  .dp-status-warn { color: var(--wb-warning); }
  .dp-status-error { color: var(--wb-error); }

  .dp-section {
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container-low);
    overflow: hidden;
  }

  .dp-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 5px 10px;
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    color: var(--wb-on-surface-variant);
    border-bottom: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
  }

  .dp-wf {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 10px;
  }

  .dp-wf-row {
    display: grid;
    grid-template-columns: 76px minmax(0, 1fr) 58px;
    align-items: center;
    gap: 8px;
    font-size: var(--wb-fs-xs);
  }

  .dp-wf-lbl {
    color: var(--wb-on-surface-variant);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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

  .dp-wf-ms {
    text-align: right;
    color: var(--wb-on-surface);
  }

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
