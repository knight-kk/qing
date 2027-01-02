<script lang="ts">
  // ============================================================
  // System Modals Lazy Host (M1-Parity #18 Part 2)
  // Dynamically imports each modal chunk ONLY on first open so
  // zero modal code enters the first-screen main bundle.
  // ============================================================
  import type { Component } from 'svelte';
  import { t } from '../../lib/i18n.svelte';
  import { hasOpenModal } from '../../lib/ui/overlay-stack';
  import { toast } from '../../lib/ui/toast';
  import { openExternalUrl } from './data-transfer-api';
  import {
    closeAndroidCertModal,
    closeCertModal,
    closeDataTransferModal,
    closeUpdateModal,
    closeUpdateRemindModal,
    getModalBusSnapshot,
    openUpdateModal,
    openUpdateRemindModal,
    registerStartupUpdateHandler,
    setUpdateBannerState,
    subscribeModalBus,
    type CertModalOptions,
    type DataTransferTab,
    type OpenUpdateModalOptions,
    type UpdateCheckResult,
  } from './modal-bus';
  import {
    createUpdateController,
    formatVersionTag,
    QING_GITHUB_RELEASES_URL,
    UPDATE_SYNC_CHANNEL,
    type UpdateController,
  } from './update-controller';

  // Use loose component prop typing so each modal keeps its own strict props.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type AnyComp = Component<any>;

  let bus = $state(getModalBusSnapshot());

  let CertModalComp = $state<AnyComp | null>(null);
  let AndroidCertModalComp = $state<AnyComp | null>(null);
  let DataTransferModalComp = $state<AnyComp | null>(null);
  let UpdateModalComp = $state<AnyComp | null>(null);

  let certOpen = $state(false);
  let certOpts = $state<CertModalOptions>({});
  let androidOpen = $state(false);
  let dtOpen = $state(false);
  let dtTab = $state<DataTransferTab>('export');
  let updOpen = $state(false);
  let updOpts = $state<OpenUpdateModalOptions>({});
  let updRemindOpen = $state(false);
  let updRemindData = $state<UpdateCheckResult | null>(null);

  let updateCtrl: UpdateController | null = null;
  let syncChannel: BroadcastChannel | null = null;

  function isUserTyping(): boolean {
    if (typeof document === 'undefined') return false;
    const ae = document.activeElement as HTMLElement | null;
    if (!ae) return false;
    if (ae.isContentEditable) return true;
    const tag = (ae.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      const type = ((ae as HTMLInputElement).type || 'text').toLowerCase();
      return !['button', 'submit', 'reset', 'checkbox', 'radio', 'hidden', 'file', 'image', 'range', 'color'].includes(
        type,
      );
    }
    return false;
  }

  function ensureUpdateController(): UpdateController {
    if (updateCtrl) return updateCtrl;
    updateCtrl = createUpdateController({
      loadConfig: async () => {
        const api = await import('./update-api');
        return api.fetchUpdateConfig().catch(() => null);
      },
      patchConfig: async (patch) => {
        const api = await import('./update-api');
        const res = await api.patchUpdateConfig(patch).catch(() => null);
        if (res?.ok) broadcastUpdateSync();
        return res;
      },
      checkUpdate: async () => {
        const api = await import('./update-api');
        return api.checkForUpdate().catch(() => null);
      },
      isHidden: () => typeof document !== 'undefined' && document.hidden,
      isSuppressed: () => hasOpenModal() || isUserTyping(),
      onBannerUpdate: (data) => {
        setUpdateBannerState({
          hasUpdate: Boolean(data.ok && data.hasUpdate),
          latestVersion: data.latestVersion || '',
          currentVersion: data.currentVersion || '',
          releaseName: data.releaseName || '',
          htmlUrl: data.htmlUrl || data.releasesUrl || '',
          checking: false,
          lastCheckedAt: Date.now(),
        });
      },
      onRemind: (data) => {
        openUpdateRemindModal(data);
      },
    });
    return updateCtrl;
  }

  function broadcastUpdateSync(): void {
    const payload = { type: 'upd-cfg-changed', ts: Date.now() };
    try {
      syncChannel?.postMessage(payload);
    } catch {
      /* ignore */
    }
    try {
      localStorage.setItem(UPDATE_SYNC_CHANNEL, String(payload.ts));
    } catch {
      /* ignore */
    }
  }

  async function ensureCertLoaded(): Promise<void> {
    if (!CertModalComp) {
      const mod = await import('./CertModal.svelte');
      CertModalComp = mod.default;
    }
  }

  async function ensureAndroidLoaded(): Promise<void> {
    if (!AndroidCertModalComp) {
      const mod = await import('./AndroidCertModal.svelte');
      AndroidCertModalComp = mod.default;
    }
  }

  async function ensureDataTransferLoaded(): Promise<void> {
    if (!DataTransferModalComp) {
      const mod = await import('./DataTransferModal.svelte');
      DataTransferModalComp = mod.default;
    }
  }

  async function ensureUpdateLoaded(): Promise<void> {
    if (!UpdateModalComp) {
      const mod = await import('./UpdateModal.svelte');
      UpdateModalComp = mod.default;
    }
  }

  function handleRemindAction(
    action: 'later' | 'skip' | 'releases' | 'download',
    data: UpdateCheckResult,
  ): void {
    const ctrl = ensureUpdateController();
    const ver = String(data.latestVersion || '').trim();
    if (action === 'later') {
      if (ver) void ctrl.snoozeVersion(ver);
      return;
    }
    if (action === 'skip') {
      if (ver) {
        void ctrl.skipVersion(ver).then((res) => {
          if (res?.ok) toast(t('upd.skipped_toast', { ver: formatVersionTag(ver) }));
        });
      }
      return;
    }
    if (action === 'releases') {
      if (ver) void ctrl.snoozeVersion(ver);
      const rawUrl = data.htmlUrl || data.releasesUrl || QING_GITHUB_RELEASES_URL;
      const clean = String(rawUrl || '').trim();
      if (!/^https?:\/\/\S+/i.test(clean)) return;
      void openExternalUrl(clean).catch(() => window.open(clean, '_blank', 'noopener,noreferrer'));
      return;
    }
    if (ver) ctrl.markSessionSeen(ver);
    openUpdateModal({ preloadData: data, autoDownloadRecommended: true });
  }

  $effect(() => {
    const unsubBus = subscribeModalBus((snap) => {
      bus = snap;

      if (snap.cert.open) {
        certOpts = snap.cert.options;
        void ensureCertLoaded().then(() => {
          if (bus.cert.open) certOpen = true;
        });
      } else {
        certOpen = false;
      }

      if (snap.androidCert.open) {
        void ensureAndroidLoaded().then(() => {
          if (bus.androidCert.open) androidOpen = true;
        });
      } else {
        androidOpen = false;
      }

      if (snap.dataTransfer.open) {
        dtTab = snap.dataTransfer.tab;
        void ensureDataTransferLoaded().then(() => {
          if (bus.dataTransfer.open) dtOpen = true;
        });
      } else {
        dtOpen = false;
      }

      if (snap.update.open) {
        updOpts = snap.update.options;
        void ensureUpdateLoaded().then(() => {
          if (bus.update.open) updOpen = true;
        });
      } else {
        updOpen = false;
      }

      if (snap.updateRemind.open && snap.updateRemind.data) {
        updRemindData = snap.updateRemind.data;
        void ensureUpdateLoaded().then(() => {
          if (bus.updateRemind.open) updRemindOpen = true;
        });
      } else {
        updRemindOpen = false;
      }
    });

    const unsubStartup = registerStartupUpdateHandler(() => {
      ensureUpdateController().start();
    });

    const onVis = () => {
      if (document.hidden) return;
      updateCtrl?.flushPending();
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === UPDATE_SYNC_CHANNEL && updateCtrl?.getState().autoCheck) {
        void updateCtrl.runAutoCheck();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('storage', onStorage);

    try {
      if (typeof BroadcastChannel === 'function') {
        syncChannel = new BroadcastChannel(UPDATE_SYNC_CHANNEL);
        syncChannel.addEventListener('message', (ev) => {
          if (ev.data?.type === 'upd-cfg-changed' && updateCtrl?.getState().autoCheck) {
            void updateCtrl.runAutoCheck();
          }
        });
      }
    } catch {
      syncChannel = null;
    }

    return () => {
      unsubBus();
      unsubStartup();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('storage', onStorage);
      syncChannel?.close();
      syncChannel = null;
      updateCtrl?.stop();
    };
  });
</script>

{#if CertModalComp}
  <CertModalComp
    bind:open={certOpen}
    options={certOpts}
    onClose={() => closeCertModal()}
  />
{/if}

{#if AndroidCertModalComp}
  <AndroidCertModalComp
    bind:open={androidOpen}
    onClose={() => closeAndroidCertModal()}
  />
{/if}

{#if DataTransferModalComp}
  <DataTransferModalComp
    bind:open={dtOpen}
    initialTab={dtTab}
    onClose={() => closeDataTransferModal()}
  />
{/if}

{#if UpdateModalComp}
  <UpdateModalComp
    bind:open={updOpen}
    options={updOpts}
    bind:remindOpen={updRemindOpen}
    remindData={updRemindData}
    onClose={() => closeUpdateModal()}
    onRemindClose={() => closeUpdateRemindModal()}
    onRemindAction={handleRemindAction}
    onVersionSeen={(v: string) => ensureUpdateController().markSessionSeen(v)}
  />
{/if}
