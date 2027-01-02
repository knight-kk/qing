<script lang="ts">
  import { postJSON } from '../../lib/api/http';
  import type { FlowSummary } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import Qsel, { type QselOption } from '../../lib/ui/Qsel.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import { replayBlockReason } from './flow-context-menu';

  interface Props {
    open?: boolean;
    flows: readonly FlowSummary[];
    onReplayed?: (ids: string[]) => void;
  }

  let { open = $bindable(false), flows, onReplayed }: Props = $props();

  let count = $state(1);
  let delayMs = $state(0);
  let intervalMs = $state(0);
  let proxyMode = $state<'' | 'direct'>('');
  let usePool = $state(true);
  let warnMsg = $state('');
  let busy = $state(false);

  $effect(() => {
    if (open) {
      count = 1;
      delayMs = 0;
      intervalMs = 0;
      proxyMode = '';
      usePool = true;
      warnMsg = '';
      busy = false;
    }
  });

  let title = $derived(
    flows.length > 1 ? t('fa.batch_resend_title', { n: flows.length }) : t('fa.resend'),
  );

  const proxyOptions = $derived<QselOption[]>([
    { value: '', text: t('htmlui.rp_follow_cur') },
    { value: 'direct', text: t('htmlui.rp_force_direct') },
  ]);

  async function handleSubmit(): Promise<void> {
    if (busy) return;
    if (flows.length === 0) {
      warnMsg = t('fa.no_flow_selected');
      return;
    }
    const cnt = Math.trunc(Number(count));
    if (!Number.isFinite(cnt) || cnt < 1) {
      warnMsg = t('fa.count_min_1');
      return;
    }
    if (cnt > 100) {
      warnMsg = t('fa.count_max_100');
      return;
    }
    const playable = flows.filter((f) => replayBlockReason(f) === '');
    if (playable.length === 0) {
      warnMsg = replayBlockReason(flows[0]) || t('fa.selected_gone');
      return;
    }
    if (playable.length * cnt > 100) {
      warnMsg = t('fa.total_max_100', {
        a: playable.length,
        b: cnt,
        total: playable.length * cnt,
      });
      return;
    }

    warnMsg = '';
    busy = true;
    const direct = proxyMode === 'direct';
    const concurrency = usePool ? 4 : 1;
    const delay = Math.max(0, Math.trunc(Number(delayMs) || 0));
    const interval = Math.max(0, Math.trunc(Number(intervalMs) || 0));

    try {
      const ids: string[] = [];
      for (let i = 0; i < cnt; i++) {
        for (const f of playable) ids.push(f.id);
      }
      if (ids.length === 1 && delay === 0 && interval === 0 && !direct) {
        const res = await postJSON<{ ok?: boolean; error?: string; flow?: { id?: string } }>(
          '/api/replay',
          { ids },
        );
        if (res?.ok === false) {
          warnMsg = res.error || t('fa.unknown_error');
          return;
        }
        open = false;
        toast(t('fa.resent_one_id', { idPart: '' }));
        onReplayed?.(res?.flow?.id ? [String(res.flow.id)] : []);
      } else {
        const res = await postJSON<{
          ok?: number;
          failed?: number;
          reason?: string;
          ids?: string[];
        }>('/api/replay-batch', {
          ids,
          delayMs: delay,
          intervalMs: interval,
          direct,
          concurrency,
        });
        open = false;
        const okCount = res?.ok ?? ids.length;
        const failCount = res?.failed ?? 0;
        if (failCount > 0) {
          toast(
            t('fa.batch_resend_partial', {
              ok: okCount,
              failed: failCount,
              reason: res?.reason || t('fa.unknown_error'),
            }),
          );
        } else {
          toast(t('fa.batch_resend_ok', { ok: okCount }));
        }
        onReplayed?.(Array.isArray(res?.ids) ? res.ids : []);
      }
    } catch (err) {
      toastError(
        t('fa.resend_failed_msg', { msg: err instanceof Error ? err.message : String(err) }),
        err,
      );
    } finally {
      busy = false;
    }
  }
</script>

<ModalShell
  bind:open
  id="rpDlg"
  testId="replay-modal"
  tier="compact"
  {title}
  width="min(440px, calc(100vw - 40px))"
  initialFocus="[data-testid='replay-count-input']"
>
  <form
    class="rp-form"
    onsubmit={(e) => {
      e.preventDefault();
      void handleSubmit();
    }}
  >
    <div class="rp-grid">
      <label class="rp-field">
        <span class="rp-lbl">{t('htmlui.rp_count')}</span>
        <input
          type="number"
          min="1"
          max="100"
          class="rp-input wb-mono"
          data-testid="replay-count-input"
          bind:value={count}
        />
      </label>

      <label class="rp-field">
        <span class="rp-lbl">{t('htmlui.rp_delay_ms')}</span>
        <input
          type="number"
          min="0"
          class="rp-input wb-mono"
          data-testid="replay-delay-input"
          bind:value={delayMs}
        />
      </label>

      <label class="rp-field">
        <span class="rp-lbl">{t('htmlui.rp_interval_ms')}</span>
        <input
          type="number"
          min="0"
          class="rp-input wb-mono"
          data-testid="replay-interval-input"
          bind:value={intervalMs}
        />
      </label>
    </div>

    <div class="rp-field">
      <span class="rp-lbl">{t('re2.set_proxy')}</span>
      <Qsel
        options={proxyOptions}
        value={proxyMode}
        selectTestid="replay-proxy-select"
        ariaLabel={t('re2.set_proxy')}
        onchange={(v) => (proxyMode = v === 'direct' ? 'direct' : '')}
      />
    </div>

    <label class="rp-check">
      <input type="checkbox" bind:checked={usePool} data-testid="replay-pool-checkbox" />
      <span>{t('htmlui.rp_perf_mode')}</span>
    </label>

    <p class="rp-note">{t('htmlui.html_rp_note').replace(/<[^>]+>/g, '')}</p>

    {#if warnMsg}
      <div class="rp-warn" role="alert" data-testid="replay-warn">
        <Icon name="ic_warning" size={14} />
        <span>{warnMsg}</span>
      </div>
    {/if}
  </form>

  {#snippet footer()}
    <button
      type="button"
      class="rp-btn"
      data-testid="replay-cancel"
      onclick={() => (open = false)}
    >
      {t('common.cancel')}
    </button>
    <button
      type="button"
      class="rp-btn rp-btn-primary"
      data-testid="replay-submit"
      disabled={busy}
      onclick={() => void handleSubmit()}
    >
      {busy ? t('fa.resending') : t('fa.resend')}
    </button>
  {/snippet}
</ModalShell>

<style>
  .rp-form {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .rp-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
  }

  .rp-field {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .rp-lbl {
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    color: var(--wb-on-surface-variant);
  }

  .rp-input {
    height: 30px;
    padding: 0 8px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    outline: none;
    box-sizing: border-box;
  }

  .rp-input:focus {
    border-color: var(--wb-primary);
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .rp-check {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface);
    cursor: pointer;
  }

  .rp-note {
    margin: 0;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    line-height: 1.5;
  }

  .rp-warn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-warning-container);
    color: var(--wb-warning);
    font-size: var(--wb-fs-xs);
  }

  .rp-btn {
    height: 30px;
    padding: 0 12px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    cursor: pointer;
  }

  .rp-btn:hover:not(:disabled) {
    background: var(--wb-surface-container-high);
  }

  .rp-btn-primary {
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    border-color: var(--wb-primary);
  }

  .rp-btn-primary:hover:not(:disabled) {
    background: var(--wb-accent-hover, var(--wb-primary));
    border-color: var(--wb-accent-hover, var(--wb-primary));
  }
</style>
