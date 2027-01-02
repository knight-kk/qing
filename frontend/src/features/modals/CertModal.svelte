<script lang="ts">
  // ============================================================
  // Root CA Certificate Modal (#certDlg, M1-Parity #18 Part 2)
  // ModalShell tier="rich": local trust check, install/reinstall,
  // expired/stale CA cleanup banner, iOS/Android/Firefox guides,
  // PEM/SHA-1/SHA-256 details, regenerate CA, 5-format export,
  // Java VM cert install, and button to open #androidCertDlg.
  // ============================================================
  import './modals.css';
  import { downloadFile } from '../../lib/save';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import { confirmDialog } from '../../lib/ui/dialog-service';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import {
    cleanupStaleCerts,
    exportCertBlob,
    fetchAutoDecryptState,
    fetchCertStatus,
    fetchJavaCertInfo,
    fetchProxyConfigHint,
    installJavaCert,
    installLocalCert,
    regenerateCA,
    setAutoDecryptState,
    type CertExportFormat,
    type CertStatusResponse,
  } from './cert-api';
  import {
    openAndroidCertModal,
    type CertModalFocus,
    type CertModalOptions,
    type CertModalTab,
  } from './modal-bus';
  import SafeRichText from './SafeRichText.svelte';

  let {
    open = $bindable(false),
    options = {},
    onClose,
  }: {
    open?: boolean;
    options?: CertModalOptions;
    onClose?: () => void;
  } = $props();

  let activeTab = $state<CertModalTab>('local');
  let focusTarget = $state<CertModalFocus | null>(null);
  let fromGate = $state(false);
  let loading = $state(false);
  let installBusy = $state(false);
  let cleanupBusy = $state(false);
  let regenBusy = $state(false);
  let javaBusy = $state(false);
  let exportBusy = $state<CertExportFormat | null>(null);

  let certData = $state<CertStatusResponse | null>(null);
  let sslEnabled = $state(false);
  let proxyAddr = $state('127.0.0.1:9000');
  let installHint = $state<{ text: string; tone: '' | 'ok' | 'warn' | 'err' }>({ text: '', tone: '' });
  let dlHint = $state<{ text: string; tone: '' | 'ok' | 'err' }>({ text: '', tone: '' });

  let focusTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSeqOpen = false;

  const isMac = $derived(
    (certData?.os || '').toLowerCase() === 'darwin' ||
      (typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent)),
  );

  const badgeInfo = $derived.by(() => {
    if (!certData) return { cls: '', text: t('htmlui.checking_dots') };
    if (certData.verified && certData.installed) return { cls: 'ok', text: t('cert.badge_ok') };
    if (certData.verified && !certData.installed) return { cls: 'warn', text: t('cert.badge_warn') };
    return { cls: '', text: t('cert.badge_unk') };
  });

  const trustTitle = $derived.by(() => {
    if (!certData) return t('htmlui.cert_checking_local');
    if (certData.verified && certData.installed) return t('cert.title_ok');
    if (certData.verified && !certData.installed) return t('cert.title_warn');
    return t('cert.title_unk');
  });

  const storeLabel = $derived.by(() => {
    const store = certData?.store || '';
    if (store === 'machine') return t('cert.store_machine');
    if (store === 'user') return t('cert.store_user');
    if (store === 'keychain' || store === 'login') return t('cert.store_keychain');
    return t('cert.store_system');
  });

  const trustSub = $derived.by(() => {
    if (!certData) return t('htmlui.cert_root_name');
    if (certData.verified && certData.installed) return t('cert.sub_ok', { store: storeLabel });
    if (certData.verified && !certData.installed) return t('cert.sub_warn');
    return t('cert.sub_unk');
  });

  const staleCerts = $derived(certData?.staleCerts ?? []);

  const metaTrustText = $derived.by(() => {
    if (!certData) return '-';
    if (certData.verified && certData.installed) return t('cert.meta_trusted', { store: storeLabel });
    if (certData.verified && !certData.installed) return t('cert.meta_not_installed');
    return t('cert.meta_unknown');
  });

  const metaValidText = $derived.by(() => {
    if (!certData) return '-';
    const range = `${certData.notBefore || '-'} ~ ${certData.notAfter || '-'}`;
    return certData.expired ? `${range}${t('cert.meta_expired_suffix')}` : range;
  });

  function clearFocusTimer(): void {
    if (focusTimer) {
      clearTimeout(focusTimer);
      focusTimer = null;
    }
  }

  async function refreshStatus(force = true): Promise<void> {
    loading = true;
    try {
      const [status, proxyCfg, adState] = await Promise.all([
        fetchCertStatus(force),
        fetchProxyConfigHint().catch(() => null),
        fetchAutoDecryptState().catch(() => null),
      ]);
      certData = status;
      if (proxyCfg) {
        const ip = proxyCfg.listenIP && proxyCfg.listenIP !== '0.0.0.0' ? proxyCfg.listenIP : '127.0.0.1';
        const port = proxyCfg.port || 9000;
        proxyAddr = `${ip}:${port}`;
      }
      if (typeof adState?.enabled === 'boolean') {
        sslEnabled = adState.enabled;
      }
    } catch (e) {
      toastError(t('cert.core_unresponsive'), e);
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (open && !lastSeqOpen) {
      lastSeqOpen = true;
      fromGate = options.reason === 'enable-ssl';
      activeTab = options.tab ?? 'local';
      installHint = { text: '', tone: '' };
      dlHint = { text: '', tone: '' };
      if (options.focus) {
        focusTarget = options.focus;
        clearFocusTimer();
        focusTimer = setTimeout(() => {
          focusTarget = null;
          focusTimer = null;
        }, 2800);
      } else {
        focusTarget = null;
      }
      void refreshStatus(true);
    } else if (!open && lastSeqOpen) {
      lastSeqOpen = false;
      clearFocusTimer();
      focusTarget = null;
    }
  });

  $effect(() => {
    return () => {
      clearFocusTimer();
    };
  });

  async function handleRecheck(): Promise<void> {
    installHint = { text: t('cert.rechecking'), tone: '' };
    await refreshStatus(true);
    if (certData?.verified && certData.installed) {
      installHint = { text: t('cert.recheck_ok'), tone: 'ok' };
    } else if (certData?.verified && !certData.installed) {
      installHint = { text: t('cert.recheck_missing'), tone: 'warn' };
    } else {
      installHint = { text: t('cert.recheck_unsupported'), tone: '' };
    }
  }

  async function handleInstall(): Promise<void> {
    if (installBusy) return;
    let force = false;
    if (certData?.verified && certData.installed) {
      const ok = await confirmDialog({
        text: t('cert.reinstall_confirm', { store: storeLabel }),
        okText: t('cert.btn_reinstall'),
        okVariant: 'primary',
      });
      if (!ok) return;
      force = true;
    } else if (!certData?.verified) {
      force = true;
    }

    installBusy = true;
    installHint = { text: t('cert.installing'), tone: '' };
    try {
      const res = await installLocalCert(force);
      if (res.ok) {
        await refreshStatus(true);
        if (certData?.installed && !sslEnabled) {
          const sslRes = await setAutoDecryptState(true).catch(() => null);
          if (sslRes && typeof sslRes.enabled === 'boolean') sslEnabled = sslRes.enabled;
        }
        installHint = {
          text: sslEnabled
            ? t('cert.install_ok_ssl')
            : t('cert.install_ok_msg', { msg: res.message || t('cert.install_success') }),
          tone: 'ok',
        };
        toast(t(sslEnabled ? 'cert.install_toast_ssl' : 'cert.install_toast'));
      } else {
        installHint = { text: res.error || t('cert.install_fail'), tone: 'err' };
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      installHint = { text: msg || t('cert.install_fail'), tone: 'err' };
      toastError(t('cert.install_fail_msg', { msg }), e);
    } finally {
      installBusy = false;
    }
  }

  async function handleEnableSsl(): Promise<void> {
    try {
      const res = await setAutoDecryptState(true);
      sslEnabled = Boolean(res.enabled ?? true);
      toast(t('cert.install_toast_ssl'));
    } catch (e) {
      toastError(e);
    }
  }

  async function handleCleanupStale(): Promise<void> {
    if (cleanupBusy || staleCerts.length === 0) return;
    const ok = await confirmDialog({
      text: t('cert.stale_clean_confirm', { n: staleCerts.length }),
      okText: t('common.delete'),
      okVariant: 'danger',
    });
    if (!ok) return;

    cleanupBusy = true;
    try {
      const res = await cleanupStaleCerts(staleCerts.map((c) => c.thumbprint));
      if (res.ok) {
        toast(res.message || t('cert.stale_cleaned'));
        await refreshStatus(true);
      } else {
        toast(res.error || t('cert.stale_clean_failed'));
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toastError(t('cert.stale_clean_failed_msg', { msg }), e);
    } finally {
      cleanupBusy = false;
    }
  }

  async function handleRegenerateCA(): Promise<void> {
    if (regenBusy) return;
    const ok = await confirmDialog({
      title: `${t('tp.uuid_gen')} CA`,
      text: 'Regenerate the root CA certificate? The existing CA will no longer be trusted and must be reinstalled on all devices.',
      okText: t('tp.uuid_gen'),
      okVariant: 'danger',
    });
    if (!ok) return;

    regenBusy = true;
    try {
      const res = await regenerateCA();
      if (res.ok) {
        toast(res.message || `${t('tp.uuid_gen')} CA`);
        await refreshStatus(true);
      } else {
        toast(res.error || t('cert.install_fail'));
      }
    } catch (e) {
      toastError(e);
    } finally {
      regenBusy = false;
    }
  }

  async function handleExport(kind: CertExportFormat): Promise<void> {
    if (exportBusy) return;
    exportBusy = kind;
    dlHint = { text: '', tone: '' };
    try {
      const { filename, blob } = await exportCertBlob(kind);
      const st = await downloadFile(filename, blob);
      if (st === 'ok') {
        dlHint = { text: t('cert.exported', { name: filename }), tone: 'ok' };
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      dlHint = { text: t('cert.export_fail_msg', { msg }), tone: 'err' };
      toastError(t('cert.export_fail_msg', { msg }), e);
    } finally {
      exportBusy = null;
    }
  }

  async function handleInstallJava(): Promise<void> {
    if (javaBusy) {
      toast(t('cert.java_busy'));
      return;
    }
    javaBusy = true;
    try {
      const info = await fetchJavaCertInfo();
      if (!info.ok || !info.cacerts) {
        throw new Error(info.error || 'Java cacerts unavailable');
      }
      if (info.status === 'installed' || info.installed) {
        toast(t('cert.java_already_installed', { path: info.cacerts }), { ms: 3600 });
        return;
      }
      const replace = info.status === 'alias_conflict' || Boolean(info.conflict);
      const ok = await confirmDialog({
        text: replace
          ? t('cert.java_conflict_confirm', { path: info.cacerts })
          : t('cert.java_confirm', { path: info.cacerts }),
        okText: replace ? t('cert.java_btn_replace') : t('cert.java_btn_import'),
        okVariant: 'primary',
      });
      if (!ok) return;
      toast(t('cert.java_importing'), { ms: 2400 });
      const res = await installJavaCert(info.cacerts, replace);
      if (!res.ok) {
        throw new Error(res.error || res.stderr || 'Import failed');
      }
      toast(res.message || t('cert.java_done'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toastError(t('cert.java_fail', { msg }), e);
    } finally {
      javaBusy = false;
    }
  }

  function openQrWindow(): void {
    window.open('/qr', '_blank', 'noopener,noreferrer');
  }

  function closeModal(): void {
    open = false;
    onClose?.();
  }
</script>

<ModalShell
  bind:open
  id="certDlg"
  testId="cert-dlg"
  tier="rich"
  title={t('htmlui.cert_dlg_title')}
  onClose={() => onClose?.()}
>
  {#snippet headerExtra()}
    <span class={`sm-badge ${badgeInfo.cls}`} data-testid="cert-state-badge">{badgeInfo.text}</span>
  {/snippet}

  <div class="sm-stack">
    {#if fromGate}
      <div class="sm-banner warn" data-testid="cert-gate-banner">
        <Icon name="ic_warning" size={16} />
        <SafeRichText text={t('htmlui.html_cert_gate_tip')} />
      </div>
    {/if}

    <div class="sm-seg" role="tablist" aria-label={t('htmlui.cert_dlg_title')}>
      <button
        type="button"
        role="tab"
        class="sm-seg-btn"
        class:is-active={activeTab === 'local'}
        aria-selected={activeTab === 'local'}
        data-testid="cert-tab-local"
        onclick={() => (activeTab = 'local')}
      >
        {t('htmlui.cert_tab_local')}
      </button>
      <button
        type="button"
        role="tab"
        class="sm-seg-btn"
        class:is-active={activeTab === 'mobile'}
        aria-selected={activeTab === 'mobile'}
        data-testid="cert-tab-mobile"
        onclick={() => (activeTab = 'mobile')}
      >
        {t('htmlui.cert_tab_mobile')}
      </button>
      <button
        type="button"
        role="tab"
        class="sm-seg-btn"
        class:is-active={activeTab === 'detail'}
        aria-selected={activeTab === 'detail'}
        data-testid="cert-tab-detail"
        onclick={() => (activeTab = 'detail')}
      >
        {t('htmlui.cert_tab_details')}
      </button>
    </div>

    {#if activeTab === 'local'}
      <div class="sm-card" data-testid="cert-pane-local">
        <div class="sm-card-top">
          <div>
            <div class="sm-card-title">{trustTitle}</div>
            <div class="sm-card-sub">{trustSub}</div>
          </div>
          <button
            type="button"
            class="sm-btn sm"
            disabled={loading}
            data-testid="cert-recheck-btn"
            onclick={() => void handleRecheck()}
          >
            {t('htmlui.recheck')}
          </button>
        </div>

        <div class="sm-actions">
          <button
            type="button"
            class="sm-btn primary"
            disabled={installBusy}
            data-testid="cert-install-btn"
            onclick={() => void handleInstall()}
          >
            <Icon name="ic_indicator_security" size={14} />
            {certData?.verified && certData.installed ? t('cert.btn_reinstall') : t('cert.btn_install')}
          </button>
          {#if certData?.verified && certData.installed && !sslEnabled}
            <button
              type="button"
              class="sm-btn primary"
              data-testid="cert-enable-ssl-btn"
              onclick={() => void handleEnableSsl()}
            >
              {t('htmlui.cert_enable_decrypt')}
            </button>
          {/if}
        </div>

        {#if installHint.text}
          <div class={`sm-hint ${installHint.tone}`} data-testid="cert-install-hint">{installHint.text}</div>
        {/if}

        {#if staleCerts.length > 0}
          <div class="sm-banner warn" data-testid="cert-stale-banner">
            <div style="flex:1 1 auto;min-width:0">
              <strong>{t('cert.stale_detected', { n: staleCerts.length })}</strong>
              <div class="sm-stale-list">
                {#each staleCerts as sc (sc.thumbprint)}
                  <div class="sm-stale-row">
                    <span>
                      {sc.subject || 'qing Root CA'}{t('cert.until_prefix')}{sc.notAfter || '-'} ({t(sc.expired ? 'cert.tag_expired' : 'cert.tag_legacy')})
                    </span>
                    <span class="sm-dt-muted">{(sc.thumbprint || '').slice(0, 12)}…</span>
                  </div>
                {/each}
              </div>
            </div>
            <button
              type="button"
              class="sm-btn sm danger"
              disabled={cleanupBusy}
              data-testid="cert-cleanup-btn"
              onclick={() => void handleCleanupStale()}
            >
              {cleanupBusy ? t('cert.cleaning') : t('cert.btn_cleanup_stale')}
            </button>
          </div>
        {/if}

        <div class="sm-path-row">
          <code data-testid="cert-path">{certData?.path || '…'}</code>
          <button
            type="button"
            class="sm-btn sm"
            onclick={() => copyText(certData?.path || '', t('cert.path_copied'))}
          >
            {t('ma.copy_path')}
          </button>
        </div>
      </div>

      <details class="sm-fold">
        <summary>{t('htmlui.cert_manual_steps')}</summary>
        <div class="sm-fold-body">
          <SafeRichText text={t(isMac ? 'cert.guide_mac_html' : 'cert.guide_win_html')} />
        </div>
      </details>

      <details class="sm-fold">
        <summary>{t('htmlui.cert_troubleshoot_q')}</summary>
        <div class="sm-fold-body">
          <SafeRichText text={t(isMac ? 'cert.ts_mac_html' : 'cert.ts_win_html')} />
        </div>
      </details>
    {:else if activeTab === 'mobile'}
      <div class="sm-card" data-testid="cert-pane-mobile">
        <div class="sm-card-top">
          <div>
            <div class="sm-card-title">{t('htmlui.cert_lan_proxy_addr')}</div>
            <div class="sm-card-sub">{t('htmlui.cert_lan_wifi_hint')}</div>
          </div>
          <code class="sm-code-inline">{proxyAddr}</code>
        </div>
        <div class="sm-actions">
          <button type="button" class="sm-btn primary" onclick={openQrWindow}>
            {t('htmlui.cert_qr_install')}
          </button>
          <button
            type="button"
            class="sm-btn"
            data-testid="cert-open-android-btn"
            onclick={() => openAndroidCertModal()}
          >
            {t('htmlui.cert_usb_android')}
          </button>
          <button
            type="button"
            class="sm-btn"
            class:is-highlight={focusTarget === 'java'}
            disabled={javaBusy}
            data-testid="cert-install-java-btn"
            onclick={() => void handleInstallJava()}
          >
            {t('htmlui.cert_install_jvm')}
          </button>
        </div>
      </div>

      <div class="sm-card">
        <div class="sm-card-title">{t('htmlui.cert_export_ca')}</div>
        <div class="sm-actions">
          <button
            type="button"
            class="sm-btn"
            class:is-highlight={focusTarget === 'ios'}
            disabled={exportBusy !== null}
            data-testid="cert-export-mobileconfig"
            onclick={() => void handleExport('mobileconfig')}
          >
            {t('htmlui.cert_exp_mobileconfig')}
          </button>
          <button
            type="button"
            class="sm-btn"
            class:is-highlight={focusTarget === 'firefox'}
            disabled={exportBusy !== null}
            data-testid="cert-export-crt"
            onclick={() => void handleExport('crt')}
          >
            {t('htmlui.cert_exp_crt')}
          </button>
          <button
            type="button"
            class="sm-btn"
            disabled={exportBusy !== null}
            data-testid="cert-export-pem"
            onclick={() => void handleExport('pem')}
          >
            {t('htmlui.cert_exp_pem')}
          </button>
          <button
            type="button"
            class="sm-btn"
            disabled={exportBusy !== null}
            data-testid="cert-export-zero"
            onclick={() => void handleExport('zero')}
          >
            {t('htmlui.cert_exp_dot0')}
          </button>
          <button
            type="button"
            class="sm-btn"
            disabled={exportBusy !== null}
            data-testid="cert-export-p12"
            onclick={() => void handleExport('p12')}
          >
            {t('htmlui.cert_exp_p12')}
          </button>
        </div>
        {#if dlHint.text}
          <div class={`sm-hint ${dlHint.tone}`} data-testid="cert-dl-hint">{dlHint.text}</div>
        {/if}

        <div class="sm-guide-grid">
          <div class="sm-guide-card" class:is-highlight={focusTarget === 'ios'}>
            <SafeRichText text={t('htmlui.html_cert_ios_steps')} />
          </div>
          <div class="sm-guide-card">
            <SafeRichText text={t('htmlui.html_cert_android_steps')} />
          </div>
          <div class="sm-guide-card is-wide" class:is-highlight={focusTarget === 'firefox'}>
            <SafeRichText text={t('htmlui.html_cert_firefox_steps')} />
          </div>
        </div>
      </div>
    {:else}
      <div class="sm-card" data-testid="cert-pane-detail">
        <div class="sm-kv">
          <span class="sm-kv-k">{t('htmlui.cert_subject')}</span>
          <span class="sm-kv-v">{certData?.subject || '-'}</span>
          <span class="sm-kv-k">{t('htmlui.cert_trust_status')}</span>
          <span class="sm-kv-v">{metaTrustText}</span>
          <span class="sm-kv-k">{t('htmlui.cert_valid_period')}</span>
          <span class="sm-kv-v">{metaValidText}</span>
          <span class="sm-kv-k">{t('htmlui.cert_sha1')}</span>
          <span class="sm-kv-v" data-testid="cert-sha1">{certData?.sha1 || '-'}</span>
          <span class="sm-kv-k">{t('htmlui.cert_sha256')}</span>
          <span class="sm-kv-v" data-testid="cert-sha256">{certData?.sha256 || '-'}</span>
          <span class="sm-kv-k">{t('up.local_proxy')}</span>
          <span class="sm-kv-v">{proxyAddr}</span>
        </div>
        <div class="sm-actions">
          <button
            type="button"
            class="sm-btn danger sm"
            disabled={regenBusy}
            data-testid="cert-regenerate-btn"
            onclick={() => void handleRegenerateCA()}
          >
            {t('tp.uuid_gen')} CA
          </button>
        </div>
      </div>

      <div class="sm-card">
        <div class="sm-card-top">
          <span class="sm-card-title">{t('htmlui.cert_pem_raw')}</span>
          <button
            type="button"
            class="sm-btn sm"
            data-testid="cert-copy-pem-btn"
            onclick={() => copyText(certData?.pem || '', t('cert.pem_copied'))}
          >
            {t('htmlui.cert_copy_pem')}
          </button>
        </div>
        <pre class="sm-code-block" data-testid="cert-pem">{certData?.pem || '…'}</pre>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <div class="sm-foot-row">
      {#if fromGate}
        <button type="button" class="sm-btn sm" onclick={() => void handleEnableSsl()}>
          {t('htmlui.cert_mobile_only_force')}
        </button>
      {/if}
      <span class="sm-spacer"></span>
      <button type="button" class="sm-btn" data-testid="cert-close-btn" onclick={closeModal}>
        {t('common.close')}
      </button>
    </div>
  {/snippet}
</ModalShell>
