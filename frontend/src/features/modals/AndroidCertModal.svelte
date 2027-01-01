<script lang="ts">
  // ============================================================
  // Android ADB & Magisk/KSU/APatch Cert Modal (#androidCertDlg)
  // ModalShell tier="sub-modal": USB/Wi-Fi ADB device list/refresh/select,
  // direct system cert install, Magisk/KSU/APatch module flash/list/remove,
  // and reboot prompt.
  // ============================================================
  import { SvelteSet } from 'svelte/reactivity';
  import './modals.css';
  import { t } from '../../lib/i18n.svelte';
  import { confirmDialog } from '../../lib/ui/dialog-service';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast } from '../../lib/ui/toast';
  import {
    fetchAndroidDevices,
    inspectAndroidDevice,
    runAndroidCertAction,
    type AndroidCertStatus,
    type AndroidDeviceItem,
  } from './cert-api';
  import SafeRichText from './SafeRichText.svelte';

  let {
    open = $bindable(false),
    onClose,
  }: {
    open?: boolean;
    onClose?: () => void;
  } = $props();

  let devices = $state<AndroidDeviceItem[]>([]);
  let selectedSerial = $state('');
  let candidate = $state<AndroidCertStatus | null>(null);
  let mode = $state<'module' | 'direct'>('module');
  let modAction = $state<'add' | 'overwrite'>('add');
  let view = $state<'main' | 'manager'>('main');
  let delSet = $state<Set<string>>(new Set());
  let busy = $state(false);
  let needsReboot = $state(false);
  let statusText = $state('');
  let actionNotice = $state('');
  let reqSeq = 0;
  let wasOpen = false;

  const moduleCerts = $derived(candidate?.moduleCerts ?? []);
  const otherCertsCount = $derived(moduleCerts.filter((c) => !c.isCurrentCA).length);
  const allSelected = $derived(moduleCerts.length > 0 && delSet.size === moduleCerts.length);
  const someSelected = $derived(delSet.size > 0 && delSet.size < moduleCerts.length);

  function setIndeterminate(node: HTMLInputElement, value: boolean) {
    node.indeterminate = value;
    return {
      update(next: boolean) {
        node.indeterminate = next;
      },
    };
  }

  const displayStatus = $derived.by(() => {
    if (actionNotice) return actionNotice;
    if (!candidate) return statusText;
    if (mode === 'module') {
      if (!candidate.moduleCanInstall) {
        return candidate.moduleReason || candidate.status || t('acert.module_unsupported');
      }
      if (!candidate.moduleInstalled) return t('acert.module_not_installed_tip');
      if (candidate.currentCAInstalledInModule) {
        return candidate.moduleNeedsUpgrade
          ? t('acert.module_has_ca_upgrade')
          : t('acert.module_ready_has_ca');
      }
      return t('acert.module_missing_ca');
    }
    if (candidate.directAlreadyInstalled) return t('acert.direct_already_tip');
    if (candidate.directCanInstall) {
      return candidate.directNeedsRemount ? t('acert.direct_ro_tip') : t('acert.direct_rw_tip');
    }
    return candidate.directReason || candidate.status || t('acert.direct_unsupported');
  });

  const primaryBtn = $derived.by(() => {
    if (!candidate) {
      return {
        label: t(mode === 'module' ? 'acert.btn_install_module' : 'acert.btn_install'),
        disabled: true,
        tip: t('acert.need_auth_device'),
      };
    }
    if (busy) {
      return {
        label: t(mode === 'module' ? 'acert.btn_install_module' : 'acert.btn_install'),
        disabled: true,
        tip: t('acert.busy_wait'),
      };
    }
    if (mode === 'module') {
      if (!candidate.moduleCanInstall) {
        return {
          label: t('acert.btn_install_module'),
          disabled: true,
          tip: candidate.moduleReason || t('acert.module_cond_fail'),
        };
      }
      if (!candidate.moduleInstalled) {
        return { label: t('acert.btn_flash_module'), disabled: false, tip: '' };
      }
      if (modAction === 'overwrite') {
        return {
          label: t(candidate.moduleNeedsUpgrade ? 'acert.btn_overwrite_upgrade' : 'acert.btn_overwrite_cert'),
          disabled: false,
          tip: '',
        };
      }
      return {
        label: t('acert.btn_add_cert'),
        disabled: Boolean(candidate.currentCAInstalledInModule),
        tip: candidate.currentCAInstalledInModule ? t('acert.already_in_module_why') : '',
      };
    }
    if (candidate.directAlreadyInstalled) {
      return {
        label: t('acert.btn_installed'),
        disabled: true,
        tip: candidate.directReason || t('acert.direct_already_tip'),
      };
    }
    return {
      label: t('acert.btn_direct_install'),
      disabled: !candidate.directCanInstall,
      tip: candidate.directCanInstall ? '' : candidate.directReason || t('acert.direct_unsupported'),
    };
  });

  function pruneDelSet(next: AndroidCertStatus | null): void {
    const valid = new Set((next?.moduleCerts ?? []).map((c) => c.fileName));
    const pruned = new SvelteSet<string>();
    for (const name of delSet) {
      if (valid.has(name)) pruned.add(name);
    }
    delSet = pruned;
    if (!next?.moduleInstalled && view === 'manager') view = 'main';
  }

  async function loadDevices(): Promise<void> {
    const prev = selectedSerial;
    const mySeq = ++reqSeq;
    candidate = null;
    busy = false;
    needsReboot = false;
    actionNotice = '';
    delSet = new Set();
    statusText = t('acert.finding_devices');
    try {
      const res = await fetchAndroidDevices();
      if (mySeq !== reqSeq) return;
      if (!res.ok) throw new Error(res.error || 'ADB error');
      const list = res.devices ?? [];
      devices = list;
      if (list.length === 0) {
        selectedSerial = '';
        statusText = t('acert.no_adb_device');
        return;
      }
      const keep = prev && list.some((d) => d.serial === prev);
      selectedSerial = keep ? prev : list[0].serial;
      await checkDevice(selectedSerial);
    } catch (e) {
      if (mySeq !== reqSeq) return;
      devices = [];
      selectedSerial = '';
      const msg = e instanceof Error ? e.message : String(e);
      statusText = t('acert.query_fail', { msg });
    }
  }

  async function checkDevice(serial: string): Promise<void> {
    const mySeq = ++reqSeq;
    candidate = null;
    actionNotice = '';
    if (!serial) {
      statusText = t('acert.pick_device_check');
      return;
    }
    statusText = t('acert.checking_status');
    try {
      const res = await inspectAndroidDevice(serial);
      if (mySeq !== reqSeq || selectedSerial !== serial) return;
      if (!res.ok) throw new Error(res.error || 'Inspect failed');
      candidate = res;
      pruneDelSet(res);
    } catch (e) {
      if (mySeq !== reqSeq) return;
      const msg = e instanceof Error ? e.message : String(e);
      statusText = t('acert.check_fail', { msg });
    }
  }

  async function handleRefresh(): Promise<void> {
    if (selectedSerial) await checkDevice(selectedSerial);
    else await loadDevices();
  }

  async function handleSubmit(): Promise<void> {
    if (!candidate || selectedSerial !== candidate.serial) {
      toast(t('acert.pick_passed_device'));
      return;
    }
    let action: 'install' | 'add' | 'overwrite' | undefined;
    if (mode === 'module') {
      if (!candidate.moduleInstalled) action = 'install';
      else if (modAction === 'overwrite') action = 'overwrite';
      else {
        if (candidate.currentCAInstalledInModule) {
          toast(t('acert.already_in_module_toast'), { ms: 2600 });
          return;
        }
        action = 'add';
      }
    }
    busy = true;
    const mySeq = ++reqSeq;
    actionNotice = t('acert.busy_wait_ellipsis');
    try {
      const res = await runAndroidCertAction({
        serial: candidate.serial,
        transport: candidate.transport,
        fingerprint: candidate.fingerprint,
        deviceFingerprint: candidate.deviceFingerprint,
        user: candidate.user || '0',
        mode,
        action,
      });
      if (mySeq !== reqSeq) return;
      busy = false;
      if (!res.ok) {
        const msg = res.error || 'Operation failed';
        actionNotice = t('acert.op_incomplete', { msg });
        toast(msg, { ms: 3200 });
        return;
      }
      if (res.needsReboot) needsReboot = true;
      if (res.inspect) {
        candidate = res.inspect;
        delSet = new Set();
        pruneDelSet(res.inspect);
      }
      actionNotice = res.status || '';
      if (res.status) toast(res.status, { ms: 3200 });
    } catch (e) {
      if (mySeq !== reqSeq) return;
      busy = false;
      const msg = e instanceof Error ? e.message : String(e);
      actionNotice = t('acert.op_failed', { msg });
      toast(actionNotice, { ms: 3200 });
    }
  }

  async function handleDeleteSelected(): Promise<void> {
    if (!candidate || delSet.size === 0) {
      toast(t('acert.check_to_delete'));
      return;
    }
    const ok = await confirmDialog({
      text: t('acert.del_confirm', { n: delSet.size }),
      okText: t('common.delete'),
      okVariant: 'danger',
    });
    if (!ok) return;

    busy = true;
    const mySeq = ++reqSeq;
    actionNotice = t('acert.deleting');
    try {
      const res = await runAndroidCertAction({
        serial: candidate.serial,
        transport: candidate.transport,
        fingerprint: candidate.fingerprint,
        deviceFingerprint: candidate.deviceFingerprint,
        mode: 'module',
        action: 'delete_certs',
        deleteNames: Array.from(delSet),
      });
      if (mySeq !== reqSeq) return;
      busy = false;
      if (!res.ok) {
        toast(res.error || 'Delete failed', { ms: 3200 });
        return;
      }
      delSet = new Set();
      if (res.inspect) {
        candidate = res.inspect;
        pruneDelSet(res.inspect);
      }
      actionNotice = res.status || '';
      if (res.status) toast(res.status, { ms: 2600 });
    } catch (e) {
      if (mySeq !== reqSeq) return;
      busy = false;
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('acert.del_fail', { msg }), { ms: 3000 });
    }
  }

  async function handleReboot(): Promise<void> {
    if (!candidate) return;
    const ok = await confirmDialog({
      text: t('acert.reboot_confirm', { dev: candidate.model || candidate.serial }),
      okText: t('acert.reboot_now'),
      okVariant: 'danger',
    });
    if (!ok) return;
    try {
      const res = await runAndroidCertAction({
        serial: candidate.serial,
        transport: candidate.transport,
        mode: 'module',
        action: 'reboot',
      });
      if (!res.ok) throw new Error(res.error || 'Reboot failed');
      needsReboot = false;
      actionNotice = res.status || t('acert.reboot_sent');
      toast(actionNotice, { ms: 3000 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('acert.reboot_fail', { msg }), { ms: 3000 });
    }
  }

  function toggleCert(name: string, checked: boolean): void {
    const next = new SvelteSet(delSet);
    if (checked) next.add(name);
    else next.delete(name);
    delSet = next;
  }

  function toggleAll(checked: boolean): void {
    delSet = checked ? new Set(moduleCerts.map((c) => c.fileName)) : new Set();
  }

  function pickOthers(): void {
    delSet = new Set(moduleCerts.filter((c) => !c.isCurrentCA).map((c) => c.fileName));
  }

  $effect(() => {
    if (open && !wasOpen) {
      wasOpen = true;
      mode = 'module';
      modAction = 'add';
      view = 'main';
      delSet = new Set();
      needsReboot = false;
      actionNotice = '';
      void loadDevices();
    } else if (!open && wasOpen) {
      wasOpen = false;
      reqSeq += 1;
    }
  });
</script>

<ModalShell
  bind:open
  id="androidCertDlg"
  testId="android-cert-dlg"
  tier="sub-modal"
  title={t(view === 'manager' ? 'acert.title_mgr' : 'acert.title_install')}
  onClose={() => onClose?.()}
>
  {#snippet headerExtra()}
    {#if view === 'manager'}
      <button
        type="button"
        class="sm-btn sm"
        data-testid="android-cert-back-btn"
        onclick={() => (view = 'main')}
      >
        {t('acert.back')}
      </button>
    {/if}
  {/snippet}

  {#if view === 'main'}
    <div class="sm-stack" data-testid="android-cert-main-view">
      <div class="sm-ac-row">
        <label for="androidCertDeviceSelect">{t('acert.adb_device')}</label>
        <select
          id="androidCertDeviceSelect"
          class="sm-select"
          data-testid="android-cert-device-select"
          bind:value={selectedSerial}
          onchange={() => void checkDevice(selectedSerial)}
        >
          {#if devices.length === 0}
            <option value="">{t('acert.no_auth_device_opt')}</option>
          {:else}
            {#each devices as dev (dev.serial)}
              <option value={dev.serial}>
                {dev.model || t('acert.unknown_model')} ({dev.serial}){dev.conn === 'wifi' ? t('acert.tag_wifi') : ''}
              </option>
            {/each}
          {/if}
        </select>
      </div>

      <div class="sm-seg" role="tablist" aria-label={t('acert.mode_aria')}>
        <button
          type="button"
          role="tab"
          class="sm-seg-btn"
          class:is-active={mode === 'module'}
          aria-selected={mode === 'module'}
          data-testid="android-cert-mode-module"
          onclick={() => {
            if (mode !== 'module') actionNotice = '';
            mode = 'module';
          }}
        >
          {t('acert.mode_module_long')}
        </button>
        <button
          type="button"
          role="tab"
          class="sm-seg-btn"
          class:is-active={mode === 'direct'}
          aria-selected={mode === 'direct'}
          data-testid="android-cert-mode-direct"
          onclick={() => {
            if (mode !== 'direct') actionNotice = '';
            mode = 'direct';
          }}
        >
          {t('acert.mode_direct_long')}
        </button>
      </div>

      <div class="sm-card" data-testid="android-cert-status-card">
        <div class="sm-card-title">{displayStatus}</div>
        {#if candidate}
          <div class={`sm-hint ${candidate.hasRoot ? 'ok' : 'warn'}`}>
            {t('acert.device_line', {
              model: candidate.model || t('acert.unknown'),
              rel: candidate.release || t('acert.unknown'),
              sdk: candidate.sdk || t('acert.unknown'),
              root: candidate.root || t('acert.root_unknown'),
            })}
          </div>
          <div class="sm-hint">
            {t('acert.fp_line', {
              fn: candidate.currentCertFileName || '-',
              fp: candidate.fingerprint || t('acert.unknown'),
              dfp: candidate.deviceFingerprint || t('acert.unknown'),
            })}
          </div>
        {/if}
      </div>

      {#if candidate}
        {#if mode === 'module'}
          {#if !candidate.moduleCanInstall}
            <div class="sm-banner warn">{candidate.moduleReason || t('acert.module_unsupported')}</div>
          {:else if !candidate.moduleInstalled}
            <div class="sm-banner">
              <SafeRichText
                text={t('acert.flash_banner_html', {
                  fn: candidate.currentCertFileName || '',
                  ver: candidate.moduleTargetVersion || 'v1.0.0',
                  root: candidate.rootType || 'Root',
                })}
              />
            </div>
          {:else}
            <div class="sm-banner ok">
              <SafeRichText
                text={t('acert.detected_banner_html', {
                  ver:
                    (candidate.moduleVersion || t('acert.unknown_ver')) +
                    (candidate.moduleNeedsUpgrade
                      ? t('acert.upgrade_suffix', { ver: candidate.moduleTargetVersion || 'v1.0.0' })
                      : ''),
                  cnt: moduleCerts.length,
                  has: t(candidate.currentCAInstalledInModule ? 'acert.has_current_ca' : 'acert.missing_current_ca'),
                })}
              />
            </div>

            <div class="sm-ac-radios">
              <label
                class="sm-ac-radio"
                class:is-on={modAction === 'add'}
                class:is-dis={candidate.currentCAInstalledInModule}
              >
                <input
                  type="radio"
                  name="acModAct"
                  value="add"
                  checked={modAction === 'add'}
                  onchange={() => (modAction = 'add')}
                />
                <span class="sm-ac-radio-body">
                  <span>
                    <SafeRichText text={t('acert.radio_add_html')} />
                    {#if candidate.currentCAInstalledInModule}
                      <span class="sm-badge ok">{t('acert.tag_exists')}</span>
                    {/if}
                  </span>
                  <span class="sm-ac-radio-sub">
                    {t(candidate.currentCAInstalledInModule ? 'acert.add_exists_desc' : 'acert.add_new_desc')}
                  </span>
                </span>
              </label>

              <label class="sm-ac-radio" class:is-on={modAction === 'overwrite'}>
                <input
                  type="radio"
                  name="acModAct"
                  value="overwrite"
                  checked={modAction === 'overwrite'}
                  onchange={() => (modAction = 'overwrite')}
                />
                <span class="sm-ac-radio-body">
                  <SafeRichText text={t('acert.radio_overwrite_html')} />
                  <span class="sm-ac-radio-sub">
                    {candidate.moduleNeedsUpgrade
                      ? t('acert.overwrite_upg_desc', { ver: candidate.moduleTargetVersion || 'v1.0.0' })
                      : t('acert.overwrite_desc')}
                  </span>
                </span>
              </label>
            </div>

            <div
              class="sm-ac-mgr-entry"
              role="button"
              tabindex="0"
              data-testid="android-cert-open-mgr"
              onclick={() => (view = 'manager')}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  view = 'manager';
                }
              }}
            >
              <div>
                <div class="sm-card-title">
                  {t('acert.title_mgr')}
                  <span class="sm-badge">{t('acert.count_unit', { n: moduleCerts.length })}</span>
                </div>
                <div class="sm-card-sub">{t('acert.mgr_entry_sub')}</div>
              </div>
              <button
                type="button"
                class="sm-btn sm"
                onclick={(e) => {
                  e.stopPropagation();
                  view = 'manager';
                }}
              >
                {t('acert.btn_manage_certs')}
              </button>
            </div>
          {/if}
        {:else if candidate.directAlreadyInstalled}
          <div class="sm-banner ok">
            {t('acert.direct_already_long', { fn: candidate.currentCertFileName || '' })}
          </div>
        {:else if candidate.directCanInstall}
          <div class={`sm-banner ${candidate.directNeedsRemount ? 'warn' : 'ok'}`}>
            {t(candidate.directNeedsRemount ? 'acert.direct_ro_long' : 'acert.direct_rw_long', {
              fn: candidate.currentCertFileName || '',
            })}
          </div>
        {:else}
          <div class="sm-banner warn">
            <span>{candidate.directReason || t('acert.direct_unsupported')}</span>
            {#if candidate.moduleCanInstall}
              <button type="button" class="sm-btn sm" onclick={() => (mode = 'module')}>
                {t('acert.btn_switch_module')}
              </button>
            {/if}
          </div>
        {/if}
      {/if}
    </div>
  {:else}
    <div class="sm-stack" data-testid="android-cert-mgr-view">
      {#if !candidate?.moduleInstalled}
        <div class="sm-banner warn">{t('acert.no_module_period')}</div>
      {:else}
        <div class="sm-banner ok">
          <SafeRichText
            text={t('acert.mgr_banner_html', {
              ver: candidate.moduleVersion || t('acert.unknown_ver'),
              cnt: moduleCerts.length,
              has: t(candidate.currentCAInstalledInModule ? 'acert.has_current_ca' : 'acert.missing_current_ca'),
            })}
          />
        </div>

        <div class="sm-ac-bar">
          <label class="sm-dt-check-row">
            <input
              type="checkbox"
              checked={allSelected}
              disabled={busy || moduleCerts.length === 0}
              use:setIndeterminate={someSelected}
              onchange={(e) => toggleAll((e.currentTarget as HTMLInputElement).checked)}
            />
            <span>{t('acert.select_all')}</span>
          </label>
          <span class="sm-dt-muted">{t('acert.sel_meta', { n: delSet.size, total: moduleCerts.length })}</span>
          <span class="sm-spacer"></span>
          <button
            type="button"
            class="sm-btn sm"
            disabled={busy || otherCertsCount === 0}
            onclick={pickOthers}
          >
            {t('acert.pick_others')}
          </button>
          <button
            type="button"
            class="sm-btn sm"
            disabled={busy || delSet.size === 0}
            onclick={() => (delSet = new Set())}
          >
            {t('acert.clear_sel')}
          </button>
          <button
            type="button"
            class="sm-btn sm danger"
            disabled={busy || delSet.size === 0}
            data-testid="android-cert-del-btn"
            onclick={() => void handleDeleteSelected()}
          >
            {t('acert.del_selected')}
          </button>
        </div>

        <div class="sm-ac-cert-list">
          {#if moduleCerts.length === 0}
            <div class="sm-hint">{t('acert.module_empty')}</div>
          {:else}
            {#each moduleCerts as cert (cert.fileName)}
              <label class="sm-ac-cert-row" class:is-checked={delSet.has(cert.fileName)}>
                <input
                  type="checkbox"
                  checked={delSet.has(cert.fileName)}
                  onchange={(e) => toggleCert(cert.fileName, (e.currentTarget as HTMLInputElement).checked)}
                />
                <div class="sm-ac-cert-info">
                  <div class="sm-ac-cert-top">
                    <span>{cert.subjectCN || t('acert.unknown_cert')}</span>
                    <code class="sm-code-inline">{cert.fileName}</code>
                    {#if cert.isCurrentCA}
                      <span class="sm-badge ok">{t('acert.tag_current_ca')}</span>
                    {:else if cert.expired}
                      <span class="sm-badge err">{t('cert.tag_expired')}</span>
                    {:else if cert.stale}
                      <span class="sm-badge warn">{t('acert.tag_old_invalid')}</span>
                    {/if}
                  </div>
                  <div class="sm-ac-cert-sub">
                    {[
                      cert.notAfter ? t('acert.valid_until', { date: cert.notAfter }) : '',
                      cert.sha256 ? `SHA-256: ${cert.sha256.slice(0, 16)}…` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
              </label>
            {/each}
          {/if}
        </div>
      {/if}
    </div>
  {/if}

  {#snippet footer()}
    <div class="sm-foot-row">
      <button
        type="button"
        class="sm-btn"
        disabled={busy}
        data-testid="android-cert-refresh-btn"
        onclick={() => void handleRefresh()}
      >
        {t('acert.refresh')}
      </button>
      {#if view === 'main' && needsReboot}
        <button
          type="button"
          class="sm-btn danger"
          data-testid="android-cert-reboot-btn"
          onclick={() => void handleReboot()}
        >
          {t('acert.reboot_btn')}
        </button>
      {/if}
      <span class="sm-spacer"></span>
      <button type="button" class="sm-btn" onclick={() => (open = false)}>
        {t('common.close')}
      </button>
      {#if view === 'main'}
        <button
          type="button"
          class="sm-btn primary"
          disabled={primaryBtn.disabled}
          data-tip={primaryBtn.tip || undefined}
          aria-label={primaryBtn.tip ? `${primaryBtn.label}: ${primaryBtn.tip}` : primaryBtn.label}
          data-testid="android-cert-install-btn"
          onclick={() => void handleSubmit()}
        >
          {primaryBtn.label}
        </button>
      {/if}
    </div>
  {/snippet}
</ModalShell>
