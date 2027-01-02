<script lang="ts">
  import { t } from '../../lib/i18n.svelte';
  import { hasNativeDialogs, probeNativeDialogs } from '../../lib/native';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast } from '../../lib/ui/toast';
  import {
    getScriptEnv,
    isPickfileUnsupported,
    pickLocalFile,
    saveScriptEnv,
    type ScriptEnvInfo,
  } from './script-api';
  import './script.css';

  interface Props {
    open?: boolean;
    mode?: 'modal' | 'window';
    testId?: string;
    onClose?: () => void;
    onSaved?: (info: ScriptEnvInfo) => void;
  }

  let {
    open = $bindable(false),
    mode = 'modal',
    testId = 'script-env-modal',
    onClose,
    onSaved,
  }: Props = $props();

  let loading = $state(false);
  let saving = $state(false);
  let loadError = $state('');
  let envInfo = $state<ScriptEnvInfo | null>(null);
  let pythonPath = $state('');
  let timeoutStr = $state('8');
  let timeoutError = $state('');
  let canBrowse = $state(false);

  const isDirty = $derived.by(() => {
    if (!envInfo) return false;
    const origPy = envInfo.python || '';
    const origTo = String(envInfo.timeoutSec > 0 ? Math.round(envInfo.timeoutSec) : 8);
    return pythonPath.trim() !== origPy || timeoutStr.trim() !== origTo;
  });

  const pyStatusLabel = $derived.by(() => {
    if (!envInfo) return '';
    if (envInfo.pythonError) return `Python: ${envInfo.pythonError}`;
    const ver = (envInfo.pythonVersion || '').trim();
    return /^python\b/i.test(ver) ? ver : ver ? `Python ${ver}` : 'Python 3';
  });

  async function refreshEnv(): Promise<void> {
    loading = true;
    loadError = '';
    timeoutError = '';
    try {
      const [info, nativeOk] = await Promise.all([
        getScriptEnv(),
        probeNativeDialogs().catch(() => hasNativeDialogs()),
      ]);
      envInfo = info;
      pythonPath = info.python || '';
      timeoutStr = String(info.timeoutSec > 0 ? Math.round(info.timeoutSec) : 8);
      canBrowse = nativeOk;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      loadError = t('sc.env_read_fail', { msg });
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (mode === 'window' || open) {
      void refreshEnv();
    }
  });

  async function handleBrowse(): Promise<void> {
    try {
      const res = await pickLocalFile(t('sc.env_pick_py_title'), []);
      if (res && !res.canceled && res.path) {
        pythonPath = res.path;
      }
    } catch (e) {
      if (isPickfileUnsupported(e)) {
        canBrowse = false;
        toast(t('sc.pickfile_unsupported'));
        return;
      }
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('common.save_failed', { msg }));
    }
  }

  async function handleSave(): Promise<void> {
    if (saving) return;
    const raw = timeoutStr.trim();
    const num = raw === '' ? 8 : Number(raw);
    if (!Number.isFinite(num) || Math.floor(num) !== num || num < 1 || num > 60) {
      timeoutError = t('sc.env_timeout_bad');
      return;
    }
    timeoutError = '';
    saving = true;
    try {
      await saveScriptEnv(pythonPath.trim(), num);
      const refreshed = await getScriptEnv().catch(() => ({
        python: pythonPath.trim(),
        timeoutSec: num,
      }));
      envInfo = refreshed;
      toast(t('sc.env_saved'));
      onSaved?.(refreshed);
      if (mode === 'modal') {
        open = false;
      }
      onClose?.();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('common.save_failed', { msg }));
    } finally {
      saving = false;
    }
  }

  function handleCancel(): void {
    if (mode === 'modal') {
      open = false;
    }
    onClose?.();
  }
</script>

{#snippet envBody()}
  <div class="qs-env-body" data-testid={`${testId}-body`}>
    {#if loadError}
      <div class="qs-env-status err" role="alert" data-testid={`${testId}-error`}>
        <span>{loadError}</span>
      </div>
    {:else if envInfo}
      <div
        class="qs-env-status"
        class:ok={!envInfo.pythonError}
        class:err={Boolean(envInfo.pythonError)}
        role="status"
        data-testid={`${testId}-status`}
      >
        <span>{envInfo.pythonError ? `✗ ${pyStatusLabel}` : `✓ ${pyStatusLabel}`}</span>
        {#if envInfo.pythonPath}
          <span class="qs-env-status-path" data-testid={`${testId}-resolved-path`}>
            {t('sc.env_resolved_path', { path: envInfo.pythonPath })}
          </span>
        {/if}
      </div>
    {:else if loading}
      <div class="qs-env-status" role="status">
        <span>Python 3…</span>
      </div>
    {/if}

    <div class="qs-env-hint">{t('sc.env_note_py')}</div>

    <div class="qs-env-field">
      <label class="qs-env-lbl" for={`${testId}-py-input`}>{t('sc.env_py')}</label>
      <div class="qs-env-row">
        <input
          id={`${testId}-py-input`}
          type="text"
          class="rm-input"
          value={pythonPath}
          placeholder={t('sc.env_ph')}
          data-testid={`${testId}-python-input`}
          oninput={(e) => {
            pythonPath = (e.currentTarget as HTMLInputElement).value;
          }}
        />
        {#if canBrowse}
          <button
            type="button"
            class="rm-btn"
            data-testid={`${testId}-browse-btn`}
            onclick={() => void handleBrowse()}
          >
            {t('sc.env_browse')}
          </button>
        {/if}
      </div>
    </div>

    <div class="qs-env-field">
      <label class="qs-env-lbl" for={`${testId}-timeout-input`}>{t('sc.env_timeout')}</label>
      <div class="qs-env-row">
        <input
          id={`${testId}-timeout-input`}
          type="number"
          min="1"
          max="60"
          step="1"
          class="rm-input qs-env-timeout"
          class:has-error={Boolean(timeoutError)}
          value={timeoutStr}
          data-testid={`${testId}-timeout-input`}
          oninput={(e) => {
            timeoutStr = (e.currentTarget as HTMLInputElement).value;
            if (timeoutError) timeoutError = '';
          }}
        />
        <span class="qs-env-hint">{t('sc.env_timeout_hint')}</span>
      </div>
      {#if timeoutError}
        <span class="qs-env-err" role="alert" data-testid={`${testId}-timeout-error`}>
          {timeoutError}
        </span>
      {/if}
    </div>
  </div>
{/snippet}

{#snippet envFooter()}
  <div class="qs-env-foot">
    <button
      type="button"
      class="rm-btn"
      data-testid={`${testId}-cancel-btn`}
      onclick={handleCancel}
    >
      {t('common.cancel')}
    </button>
    <button
      type="button"
      class="rm-btn rm-btn-primary"
      disabled={saving || loading}
      data-testid={`${testId}-save-btn`}
      onclick={() => void handleSave()}
    >
      {t('da.done')}
    </button>
  </div>
{/snippet}

{#if mode === 'window'}
  <div class="qs-list-shell" data-testid={testId}>
    {@render envBody()}
    <div class="qs-tpl-foot">{@render envFooter()}</div>
  </div>
{:else}
  <ModalShell
    bind:open
    tier="sub-modal"
    title={t('sc.env_title')}
    width="460px"
    dirty={isDirty}
    {testId}
    onClose={() => onClose?.()}
  >
    {@render envBody()}
    {#snippet footer()}
      {@render envFooter()}
    {/snippet}
  </ModalShell>
{/if}
