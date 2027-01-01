<script lang="ts">
  // Listen Port Editor Modal (#portDlg, built on ModalShell compact tier).
  // Supports random port (8000-9999), quick presets, validation (1..65535),
  // and dirty unsaved close confirmation.
  import { postJSON } from '../../lib/api/http';
  import { t } from '../../lib/i18n.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import { fetchSysproxyConfig } from '../workbench/tools-api';

  interface Props {
    open?: boolean;
    currentPort?: number;
    onSaved?: (port: number) => void;
    onClose?: () => void;
  }

  let { open = $bindable(false), currentPort = 9000, onSaved, onClose }: Props = $props();

  const PRESETS = [8080, 8888, 9000, 9090, 10809] as const;

  let initialPort = $state(9000);
  let draft = $state('9000');
  let errMsg = $state('');
  let busy = $state(false);
  let inputEl: HTMLInputElement | null = $state(null);

  const isDirty = $derived(draft.trim() !== String(initialPort));

  $effect(() => {
    if (!open) return;
    errMsg = '';
    initialPort = currentPort;
    draft = String(currentPort);
    void fetchSysproxyConfig()
      .then((cfg) => {
        if (typeof cfg.port === 'number' && cfg.port > 0) {
          initialPort = cfg.port;
          draft = String(cfg.port);
        }
      })
      .catch(() => {});
    setTimeout(() => {
      inputEl?.focus();
      inputEl?.select();
    }, 0);
  });

  function pickRandom(): void {
    const p = 8000 + Math.floor(Math.random() * 2000);
    draft = String(p);
    errMsg = '';
  }

  function pickPreset(p: number): void {
    draft = String(p);
    errMsg = '';
  }

  async function save(): Promise<void> {
    if (busy) return;
    const raw = draft.trim();
    if (!/^\d+$/.test(raw)) {
      errMsg = t('fa.port_must_number');
      return;
    }
    const port = Number(raw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errMsg = t('fa.port_range');
      return;
    }
    if (port === initialPort) {
      open = false;
      onClose?.();
      return;
    }
    busy = true;
    errMsg = '';
    try {
      const res = await postJSON<{ ok?: boolean; error?: string }>('/api/proxy/config', { port });
      if (res && res.ok === false) {
        errMsg = res.error || t('cap.op_failed');
        return;
      }
      initialPort = port;
      draft = String(port);
      toast(t('fa.port_changed', { port }));
      onSaved?.(port);
      open = false;
      onClose?.();
    } catch (err) {
      errMsg = err instanceof Error ? err.message : String(err);
      toastError(errMsg, err);
    } finally {
      busy = false;
    }
  }
</script>

<ModalShell
  bind:open
  id="portDlg"
  testId="port-dlg"
  tier="compact"
  title={t('tb.edit_port')}
  dirty={isDirty}
  dirtyMessage={t('fa.port_unsaved_confirm')}
  width="400px"
  onClose={() => onClose?.()}
>
  <form
    class="pd-form"
    onsubmit={(e) => {
      e.preventDefault();
      void save();
    }}
  >
    <label class="pd-lbl" for="portDlgInput">{t('htmlui.port_lbl')}</label>
    <div class="pd-input-row">
      <input
        bind:this={inputEl}
        bind:value={draft}
        id="portDlgInput"
        data-testid="port-dlg-input"
        class="pd-input"
        type="number"
        min="1"
        max="65535"
        inputmode="numeric"
      />
      <button
        type="button"
        class="pd-btn"
        data-testid="port-dlg-random"
        onclick={pickRandom}
      >
        {t('htmlui.port_random')}
      </button>
    </div>

    <div class="pd-presets" role="group" aria-label={t('htmlui.port_lbl')}>
      {#each PRESETS as p (p)}
        <button
          type="button"
          class="pd-chip"
          class:active={draft.trim() === String(p)}
          data-testid="port-preset-{p}"
          onclick={() => pickPreset(p)}
        >
          {p}
        </button>
      {/each}
    </div>

    <p class="pd-hint">{t('htmlui.port_restart_warn')}</p>
    {#if errMsg}
      <p class="pd-err" role="alert" data-testid="port-dlg-err">{errMsg}</p>
    {/if}
  </form>

  {#snippet footer()}
    <button
      type="button"
      class="pd-btn"
      data-testid="port-dlg-cancel"
      onclick={() => {
        open = false;
        onClose?.();
      }}
    >
      {t('common.cancel')}
    </button>
    <button
      type="button"
      class="pd-btn primary"
      data-testid="port-dlg-save"
      disabled={busy}
      onclick={() => void save()}
    >
      {t('common.save')}
    </button>
  {/snippet}
</ModalShell>

<style>
  .pd-form {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 4px 2px;
  }

  .pd-lbl {
    font-size: var(--wb-fs-sm);
    font-weight: 500;
    color: var(--wb-on-surface);
  }

  .pd-input-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .pd-input {
    flex: 1 1 auto;
    height: 32px;
    padding: 0 10px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-md);
    font-variant-numeric: tabular-nums;
    outline: none;
  }

  .pd-input:focus {
    border-color: var(--wb-primary);
  }

  .pd-presets {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .pd-chip {
    height: 24px;
    padding: 0 9px;
    border-radius: var(--wb-r-full);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }

  .pd-chip:hover,
  .pd-chip.active {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    border-color: color-mix(in srgb, var(--wb-primary) 30%, transparent);
  }

  .pd-hint {
    margin: 0;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
  }

  .pd-err {
    margin: 0;
    font-size: var(--wb-fs-xs);
    color: var(--wb-error);
  }

  .pd-btn {
    height: 30px;
    padding: 0 12px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-sm);
    cursor: pointer;
    white-space: nowrap;
  }

  .pd-btn:hover:not(:disabled) {
    background: var(--wb-surface-container-high);
  }

  .pd-btn.primary {
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    border-color: transparent;
  }

  .pd-btn:disabled {
    opacity: 0.55;
    cursor: default;
  }
</style>
