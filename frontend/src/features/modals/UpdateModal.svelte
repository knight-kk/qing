<script lang="ts">
  // ============================================================
  // Auto-Update Modals (#updDlg + #updRemindDlg, M1-Parity #18 Part 2)
  // - Safe Markdown changelog renderer (ZERO {@html} / innerHTML)
  // - Mirror modes: auto / cn / github / custom
  // - Built-in download + SHA-256 verification progress & cancel
  // - Remind-later / Skip-version / Open Releases / Download flow
  // ============================================================
  import './modals.css';
  import { onDestroy } from 'svelte';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast } from '../../lib/ui/toast';
  import { openExternalUrl, revealLocalPath } from './data-transfer-api';
  import {
    setUpdateBannerState,
    type OpenUpdateModalOptions,
    type UpdateAssetInfo,
    type UpdateCheckResult,
  } from './modal-bus';
  import SafeMarkdown from './SafeMarkdown.svelte';
  import {
    cancelUpdateDownload,
    checkForUpdate,
    fetchUpdateConfig,
    fetchUpdateDownloadStatus,
    patchUpdateConfig,
    startUpdateDownload,
  } from './update-api';
  import {
    classifyUpdateAsset,
    formatUpdateSize,
    formatUpdateSpeed,
    formatVersionTag,
    normalizeSourceMode,
    normalizeVersion,
    QING_GITHUB_RELEASES_URL,
    sourceDisplayKey,
    type UpdateDownloadStatus,
    type UpdateSourceMode,
  } from './update-controller';

  let {
    open = $bindable(false),
    options = {},
    remindOpen = $bindable(false),
    remindData = null,
    onClose,
    onRemindClose,
    onRemindAction,
    onVersionSeen,
  }: {
    open?: boolean;
    options?: OpenUpdateModalOptions;
    remindOpen?: boolean;
    remindData?: UpdateCheckResult | null;
    onClose?: () => void;
    onRemindClose?: () => void;
    onRemindAction?: (action: 'later' | 'skip' | 'releases' | 'download', data: UpdateCheckResult) => void;
    onVersionSeen?: (version: string) => void;
  } = $props();

  let sourceMode = $state<UpdateSourceMode>('auto');
  let customMirror = $state('');
  let skippedVersion = $state('');
  let nativeReveal = $state(false);
  let checking = $state(false);
  let result = $state<UpdateCheckResult | null>(null);
  let dlState = $state<UpdateDownloadStatus | null>(null);
  let reqSeq = 0;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let wasOpen = false;

  const isUpToDate = $derived(
    Boolean(result?.ok && !result.hasUpdate && !result.currentIsDev),
  );

  const releasesUrl = $derived(
    result?.htmlUrl || result?.releasesUrl || QING_GITHUB_RELEASES_URL,
  );

  const cnReleasesUrl = $derived((result?.cnReleasesUrl || '').trim());

  const packages = $derived(
    (result?.assets ?? []).filter((a) => classifyUpdateAsset(a) === 'package'),
  );
  const recPackages = $derived(packages.filter((a) => Boolean(a.recommended)));
  const otherPackages = $derived(packages.filter((a) => !a.recommended));
  const checksums = $derived(
    (result?.assets ?? []).filter((a) => classifyUpdateAsset(a) === 'checksum'),
  );

  const proxyLabel = $derived.by(() => {
    if (result?.proxyMode === 'upstream' || result?.usedUpstreamProxy) return t('upd.via_upstream');
    if (result?.proxyMode === 'system') return t('upd.via_sysproxy');
    return t('upd.via_direct');
  });

  const isSkippedCurrent = $derived(
    Boolean(
      result?.hasUpdate &&
        skippedVersion &&
        normalizeVersion(result.latestVersion) === normalizeVersion(skippedVersion),
    ),
  );

  const dlActive = $derived(
    Boolean(dlState && (dlState.state === 'starting' || dlState.state === 'downloading' || dlState.state === 'verifying')),
  );

  const dlPercent = $derived.by(() => {
    if (!dlState) return 0;
    if (dlState.state === 'done') return 100;
    const total = dlState.bytesTotal ?? 0;
    const done = dlState.bytesDone ?? 0;
    if (total > 0 && done > 0) return Math.min(99, Math.max(1, Math.round((done * 100) / total)));
    return 0;
  });

  const dlMessage = $derived.by(() => {
    if (!dlState) return '';
    switch (dlState.state) {
      case 'starting':
        return t('upd.dl_starting');
      case 'downloading':
        if ((dlState.bytesTotal ?? 0) > 0) {
          return t('upd.dl_downloading', {
            pct: String(dlPercent),
            done: formatUpdateSize(dlState.bytesDone) || '0 B',
            total: formatUpdateSize(dlState.bytesTotal),
            speed: formatUpdateSpeed(dlState.speedBps),
          });
        }
        return t('upd.dl_downloading_nosize', {
          done: formatUpdateSize(dlState.bytesDone) || '0 B',
          speed: formatUpdateSpeed(dlState.speedBps),
        });
      case 'verifying':
        return t('upd.dl_verifying');
      case 'done':
        return dlState.reused ? t('upd.dl_reused') : t('upd.dl_done');
      case 'cancelled':
        return t('upd.dl_cancelled');
      case 'error':
        return t('upd.dl_fail', { msg: dlState.error || t('upd.net_err') });
      default:
        return '';
    }
  });

  function formatSrcName(id?: string): string {
    const key = sourceDisplayKey(id);
    return key ? t(key as Parameters<typeof t>[0]) : String(id || '');
  }

  function handleOpenUrl(url: string): void {
    const clean = url.trim();
    if (!/^https?:\/\//i.test(clean)) return;
    void openExternalUrl(clean).catch(() => {
      window.open(clean, '_blank', 'noopener,noreferrer');
    });
  }

  function stopPoll(): void {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  onDestroy(stopPoll);

  function startPoll(): void {
    stopPoll();
    pollTimer = setInterval(async () => {
      if (!open) {
        stopPoll();
        return;
      }
      try {
        const st = await fetchUpdateDownloadStatus();
        dlState = st;
        if (st.state !== 'starting' && st.state !== 'downloading' && st.state !== 'verifying') {
          stopPoll();
        }
      } catch {
        stopPoll();
      }
    }, 250);
  }

  async function runCheck(): Promise<void> {
    const mySeq = ++reqSeq;
    checking = true;
    setUpdateBannerState({ checking: true });
    try {
      const res = await checkForUpdate();
      if (mySeq !== reqSeq) return;
      result = res;
      if (res.sourceMode && sourceMode !== 'custom') sourceMode = normalizeSourceMode(res.sourceMode);
      if (typeof res.customMirror === 'string' && sourceMode !== 'custom') customMirror = res.customMirror;
      if (typeof res.nativeReveal === 'boolean') nativeReveal = res.nativeReveal;
      if (res.ok && res.hasUpdate && res.latestVersion) {
        onVersionSeen?.(res.latestVersion);
      }
      setUpdateBannerState({
        checking: false,
        hasUpdate: Boolean(res.ok && res.hasUpdate),
        latestVersion: res.latestVersion || '',
        currentVersion: res.currentVersion || '',
        releaseName: res.releaseName || '',
        htmlUrl: res.htmlUrl || res.releasesUrl || '',
        lastCheckedAt: Date.now(),
      });
    } catch (e) {
      if (mySeq !== reqSeq) return;
      const msg = e instanceof Error ? e.message : t('upd.net_err');
      result = {
        ok: false,
        currentVersion: 'dev',
        releasesUrl: QING_GITHUB_RELEASES_URL,
        sourceMode,
        customMirror,
        error: t('upd.check_fail_msg', { msg }),
      };
      setUpdateBannerState({ checking: false });
    } finally {
      if (mySeq === reqSeq) checking = false;
    }
  }

  async function saveSourceAndRecheck(mode: UpdateSourceMode, mirror = ''): Promise<void> {
    try {
      const cfg = await patchUpdateConfig({ source: mode, customMirror: mirror });
      sourceMode = normalizeSourceMode(cfg.source);
      customMirror = cfg.customMirror || '';
      await runCheck();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('upd.save_src_fail', { msg }));
    }
  }

  async function handleStartDownload(assetName: string): Promise<void> {
    if (!assetName) return;
    try {
      const st = await startUpdateDownload({ name: assetName, source: sourceMode, customMirror });
      dlState = st;
      if (st.state === 'starting' || st.state === 'downloading' || st.state === 'verifying') {
        startPoll();
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('upd.dl_fail', { msg }));
    }
  }

  async function handleCancelDownload(): Promise<void> {
    try {
      dlState = await cancelUpdateDownload();
    } finally {
      stopPoll();
    }
  }

  async function handleReveal(filePath: string): Promise<void> {
    if (!filePath) return;
    try {
      const res = await revealLocalPath(filePath);
      if (!res.ok) toast(res.error || filePath);
    } catch {
      toast(filePath);
    }
  }

  async function handleUnskip(): Promise<void> {
    try {
      const cfg = await patchUpdateConfig({ skippedVersion: '' });
      skippedVersion = cfg.skippedVersion || '';
      toast(t('upd.restored_remind'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('upd.save_src_fail', { msg }));
    }
  }

  function browserUrlOf(asset: UpdateAssetInfo): string {
    return asset.browserUrl || asset.downloadUrl || asset.githubUrl || '';
  }

  function closeModal(): void {
    open = false;
    onClose?.();
  }

  function handleRemindButton(action: 'later' | 'skip' | 'releases' | 'download'): void {
    if (remindData) onRemindAction?.(action, remindData);
    remindOpen = false;
    onRemindClose?.();
  }

  $effect(() => {
    if (open && !wasOpen) {
      wasOpen = true;
      result = options.preloadData ?? null;
      if (options.preloadData?.latestVersion && options.preloadData.hasUpdate) {
        onVersionSeen?.(options.preloadData.latestVersion);
      }
      void (async () => {
        const [cfg, dl] = await Promise.all([
          fetchUpdateConfig().catch(() => null),
          fetchUpdateDownloadStatus().catch(() => null),
        ]);
        if (cfg?.ok) {
          sourceMode = normalizeSourceMode(cfg.source);
          customMirror = cfg.customMirror || '';
          skippedVersion = cfg.skippedVersion || '';
        }
        if (dl?.ok) {
          dlState = dl;
          if (dl.state === 'starting' || dl.state === 'downloading' || dl.state === 'verifying') {
            startPoll();
          }
        }
        if (options.preloadData) {
          if (
            options.autoDownloadRecommended &&
            !(dl && (dl.state === 'starting' || dl.state === 'downloading' || dl.state === 'verifying')) &&
            recPackages.length === 1
          ) {
            await handleStartDownload(recPackages[0].name);
          }
        } else {
          await runCheck();
        }
      })();
    } else if (!open && wasOpen) {
      wasOpen = false;
      stopPoll();
      reqSeq += 1;
    }
  });

  $effect(() => {
    return () => {
      stopPoll();
    };
  });
</script>

<ModalShell
  bind:open
  id="updDlg"
  testId="upd-dlg"
  tier="rich"
  title={t('htmlui.check_updates')}
  onClose={() => onClose?.()}
>
  <div class="sm-stack">
    <div class="sm-upd-bar">
      <span class="sm-hint">{t('upd.source_label')}</span>
      <div class="sm-seg" role="tablist" aria-label={t('upd.source_label')}>
        {#each ['auto', 'cn', 'github', 'custom'] as src (src)}
          <button
            type="button"
            role="tab"
            class="sm-seg-btn"
            class:is-active={sourceMode === src}
            aria-selected={sourceMode === src}
            data-testid={`upd-src-${src}`}
            onclick={() => {
              const next = src as UpdateSourceMode;
              sourceMode = next;
              if (next !== 'custom') void saveSourceAndRecheck(next, customMirror);
            }}
          >
            {t(
              src === 'auto'
                ? 'upd.src_auto'
                : src === 'cn'
                  ? 'upd.src_cn'
                  : src === 'github'
                    ? 'upd.src_github'
                    : 'upd.src_custom',
            )}
          </button>
        {/each}
      </div>
      <span class="sm-spacer"></span>
      <button
        type="button"
        class="sm-btn sm"
        disabled={checking}
        data-testid="upd-recheck-btn"
        onclick={() => void runCheck()}
      >
        {t('upd.recheck')}
      </button>

      {#if sourceMode === 'custom'}
        <div class="sm-upd-custom">
          <input
            type="url"
            class="sm-input"
            placeholder={t('upd.custom_ph')}
            bind:value={customMirror}
            onkeydown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void saveSourceAndRecheck('custom', customMirror.trim());
              }
            }}
          />
          <button
            type="button"
            class="sm-btn sm primary"
            onclick={() => void saveSourceAndRecheck('custom', customMirror.trim())}
          >
            {t('upd.apply_recheck')}
          </button>
        </div>
      {/if}
    </div>

    {#if checking}
      <div class="sm-banner" data-testid="upd-checking">{t('upd.checking')}</div>
    {:else if result}
      {#if !result.ok}
        <div class="sm-banner err" data-testid="upd-status-err">
          {result.error || t('upd.check_fail')}
        </div>
      {:else}
        <div
          class={`sm-banner ${result.hasUpdate || result.currentIsDev ? '' : 'ok'}`}
          data-testid="upd-status-banner"
        >
          <span>
            {#if result.hasUpdate}
              {t('upd.found_new', { ver: result.latestVersion || '-' })}
            {:else if result.currentIsDev}
              {t('upd.dev_build', { ver: result.latestVersion || '-' })}
            {:else}
              {t('upd.up_to_date')}
            {/if}
          </span>
          {#if isSkippedCurrent}
            <button type="button" class="sm-btn sm" onclick={() => void handleUnskip()}>
              {t('upd.restore_remind')}
            </button>
          {/if}
        </div>

        <div class="sm-upd-ver-row">
          <span>{t('upd.cur_ver_label')} <code class="sm-code-inline">{result.currentVersion}</code></span>
          {#if result.latestVersion}
            <span>{t('upd.latest_ver_label')} <code class="sm-code-inline">{result.latestVersion}</code></span>
          {/if}
          {#if result.deviceLabel}
            <span>{t('upd.cur_dev_label')} <code class="sm-code-inline">{result.deviceLabel}</code></span>
          {/if}
          {#if result.hitSource}
            <span>{t('upd.hit_source', { src: formatSrcName(result.hitSource) })}</span>
          {/if}
          <span>{proxyLabel}</span>
        </div>

        {#if isUpToDate}
          {#if result.notes}
            <details class="sm-fold">
              <summary>{t('upd.view_cur_notes')}</summary>
              <div class="sm-fold-body">
                <SafeMarkdown source={result.notes} onLinkClick={handleOpenUrl} />
              </div>
            </details>
          {/if}
          {#if packages.length > 0}
            <details class="sm-fold">
              <summary>{t('upd.view_cur_pkgs', { n: packages.length })}</summary>
              <div class="sm-fold-body sm-stack">
                {#each packages as a (a.name)}
                  <div class="sm-upd-asset">
                    <span class="sm-upd-asset-name">{a.name}</span>
                    {#if formatUpdateSize(a.size)}
                      <span class="sm-dt-muted">{formatUpdateSize(a.size)}</span>
                    {/if}
                    <button type="button" class="sm-btn sm" onclick={() => void handleStartDownload(a.name)}>
                      {t('upd.download')}
                    </button>
                    <button type="button" class="sm-btn sm" onclick={() => handleOpenUrl(browserUrlOf(a))}>
                      {t('upd.browser_dl')}
                    </button>
                  </div>
                {/each}
              </div>
            </details>
          {/if}
        {:else}
          {#if result.notes}
            <div class="sm-hint">{t('upd.notes_label')}</div>
            <div class="sm-upd-notes" data-testid="upd-notes">
              <SafeMarkdown source={result.notes} onLinkClick={handleOpenUrl} />
            </div>
          {/if}

          {#if recPackages.length > 0}
            <div class="sm-hint">{t('upd.rec_dl_label')}</div>
            <div class="sm-stack">
              {#each recPackages as a (a.name)}
                <div class="sm-upd-asset is-rec">
                  <span class="sm-upd-asset-name">{a.name}</span>
                  <span class="sm-badge ok">{t('upd.rec')}</span>
                  {#if formatUpdateSize(a.size)}
                    <span class="sm-dt-muted">{formatUpdateSize(a.size)}</span>
                  {/if}
                  <button
                    type="button"
                    class="sm-btn sm primary"
                    onclick={() => void handleStartDownload(a.name)}
                  >
                    {t('upd.download')}
                  </button>
                  <button
                    type="button"
                    class="sm-btn sm"
                    onclick={() => handleOpenUrl(browserUrlOf(a))}
                  >
                    {t('upd.browser_dl')}
                  </button>
                  <button
                    type="button"
                    class="sm-btn sm"
                    onclick={() => copyText(browserUrlOf(a), t('upd.copied_link'))}
                  >
                    {t('upd.copy_link')}
                  </button>
                </div>
              {/each}
            </div>
          {/if}

          {#if otherPackages.length > 0 || (recPackages.length === 0 && packages.length > 0)}
            {@const list = recPackages.length > 0 ? otherPackages : packages}
            <details class="sm-fold" open={recPackages.length === 0}>
              <summary>
                {recPackages.length > 0 ? t('upd.other_pkgs', { n: list.length }) : t('upd.all_pkgs_label')}
              </summary>
              <div class="sm-fold-body sm-stack">
                {#each list as a (a.name)}
                  <div class="sm-upd-asset">
                    <span class="sm-upd-asset-name">{a.name}</span>
                    {#if formatUpdateSize(a.size)}
                      <span class="sm-dt-muted">{formatUpdateSize(a.size)}</span>
                    {/if}
                    <button type="button" class="sm-btn sm" onclick={() => void handleStartDownload(a.name)}>
                      {t('upd.download')}
                    </button>
                    <button type="button" class="sm-btn sm" onclick={() => handleOpenUrl(browserUrlOf(a))}>
                      {t('upd.browser_dl')}
                    </button>
                    <button
                      type="button"
                      class="sm-btn sm"
                      onclick={() => copyText(browserUrlOf(a), t('upd.copied_link'))}
                    >
                      {t('upd.copy_link')}
                    </button>
                  </div>
                {/each}
              </div>
            </details>
          {/if}

          {#if checksums.length > 0}
            <div class="sm-actions">
              <span class="sm-hint">{t('upd.checksum_label')}</span>
              {#each checksums as cs (cs.name)}
                <button
                  type="button"
                  class="sm-btn sm ghost"
                  onclick={() => handleOpenUrl(browserUrlOf(cs))}
                >
                  {cs.name}
                </button>
              {/each}
            </div>
          {/if}
        {/if}
      {/if}
    {/if}

    {#if dlState && dlState.state !== 'idle'}
      <div
        class={`sm-card ${dlState.state === 'done' ? '' : ''}`}
        data-testid="upd-dl-panel"
      >
        <div class="sm-card-top">
          <span class="sm-card-title">{dlState.assetName || ''}</span>
          {#if dlState.verified}
            <span class="sm-badge ok" data-testid="upd-sha-verified">{t('upd.sha_verified')}</span>
          {:else if dlActive && dlState.totalAttempts && dlState.currentSource}
            <span class="sm-badge">
              {t('upd.attempt_info', {
                cur: String(dlState.attempt || 1),
                total: String(dlState.totalAttempts),
                src: formatSrcName(dlState.currentSource),
              })}
            </span>
          {/if}
        </div>
        {#if dlActive || dlState.state === 'done'}
          <progress class="sm-dt-prog" max="100" value={dlPercent}></progress>
        {/if}
        <div class={`sm-hint ${dlState.state === 'error' ? 'err' : dlState.state === 'done' ? 'ok' : ''}`}>
          {dlMessage}
        </div>
        {#if dlState.state === 'done' && dlState.filePath}
          <div class="sm-path-row"><code>{dlState.filePath}</code></div>
        {/if}
        <div class="sm-actions">
          {#if dlActive}
            <button type="button" class="sm-btn sm" onclick={() => void handleCancelDownload()}>
              {t('upd.dl_cancel')}
            </button>
          {/if}
          {#if dlState.state === 'done' && dlState.filePath && nativeReveal}
            <button
              type="button"
              class="sm-btn sm primary"
              onclick={() => void handleReveal(dlState?.filePath || '')}
            >
              {t('upd.open_folder')}
            </button>
          {/if}
          {#if dlState.state === 'error' && dlState.officialUrl}
            <button
              type="button"
              class="sm-btn sm primary"
              onclick={() => handleOpenUrl(dlState?.officialUrl || '')}
            >
              {t('upd.open_official')}
            </button>
          {/if}
        </div>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <div class="sm-foot-row">
      <span class="sm-spacer"></span>
      {#if cnReleasesUrl}
        <button type="button" class="sm-btn" onclick={() => handleOpenUrl(cnReleasesUrl)}>
          {t('upd.open_cn_releases')}
        </button>
      {/if}
      <button type="button" class="sm-btn" data-testid="upd-close-btn" onclick={closeModal}>
        {t('common.close')}
      </button>
      <button
        type="button"
        class={`sm-btn ${isUpToDate ? '' : 'primary'}`}
        onclick={() => handleOpenUrl(releasesUrl)}
      >
        {t(result?.ok && result.hasUpdate ? 'upd.open_release' : 'upd.open_releases')}
      </button>
    </div>
  {/snippet}
</ModalShell>

<!-- Auto-Update Reminder Modal (#updRemindDlg) -->
<ModalShell
  bind:open={remindOpen}
  id="updRemindDlg"
  testId="upd-remind-dlg"
  tier="compact"
  overlayKind="sub-modal"
  showClose={false}
  onClose={() => onRemindClose?.()}
>
  {#if remindData}
    <div class="sm-stack">
      <div class="sm-remind-head">
        <img class="sm-remind-logo" src="/favicon.ico" alt="qing" draggable="false" />
        <div>
          <div class="sm-remind-title">
            {t('upd.found_new', { ver: formatVersionTag(remindData.latestVersion) })}
          </div>
          <div class="sm-remind-sub">
            {t('upd.remind_cur_ver', { ver: formatVersionTag(remindData.currentVersion) })}
          </div>
        </div>
      </div>
      {#if remindData.notes}
        <div class="sm-upd-notes">
          <SafeMarkdown source={remindData.notes} onLinkClick={handleOpenUrl} />
        </div>
      {/if}
    </div>
  {/if}

  {#snippet footer()}
    <div class="sm-foot-row">
      <button
        type="button"
        class="sm-btn"
        data-testid="upd-remind-later"
        onclick={() => handleRemindButton('later')}
      >
        {t('upd.remind_later')}
      </button>
      <button
        type="button"
        class="sm-btn"
        data-testid="upd-remind-skip"
        onclick={() => handleRemindButton('skip')}
      >
        {t('upd.remind_skip')}
      </button>
      <span class="sm-spacer"></span>
      <button
        type="button"
        class="sm-btn"
        data-testid="upd-remind-releases"
        onclick={() => handleRemindButton('releases')}
      >
        {t('upd.remind_releases')}
      </button>
      <button
        type="button"
        class="sm-btn primary"
        data-testid="upd-remind-download"
        onclick={() => handleRemindButton('download')}
      >
        {t('upd.remind_download')}
      </button>
    </div>
  {/snippet}
</ModalShell>
