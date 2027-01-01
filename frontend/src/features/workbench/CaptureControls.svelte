<script lang="ts">
  // Compact capture controls (pause/resume + clear) mounted in App.svelte's topbarSlot.
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';

  interface Props {
    capturing: boolean;
    busy?: boolean;
    onToggleCapture: () => void;
    onClearFlows: () => void;
  }

  let { capturing, busy = false, onToggleCapture, onClearFlows }: Props = $props();
</script>

<div class="wb-cap-controls" data-testid="wb-cap-controls">
  <button
    type="button"
    class="wb-cap-btn wb-cap-btn-primary"
    class:wb-cap-btn-paused={!capturing}
    data-testid="wb-cap-toggle"
    data-capturing={capturing ? '1' : '0'}
    aria-pressed={capturing}
    aria-label={capturing ? t('cap.tip_pause') : t('cap.tip_start')}
    disabled={busy}
    onclick={onToggleCapture}
  >
    <Icon name={capturing ? 'ui_pause' : 'ui_play'} />
    <span>{capturing ? t('cap.btn_pause') : t('tp.ts_resume')}</span>
  </button>

  <button
    type="button"
    class="wb-cap-btn"
    data-testid="wb-cap-clear"
    aria-label={t('tb.clear_flows')}
    disabled={busy}
    onclick={onClearFlows}
  >
    <Icon name="ic_action_clean" />
    <span>{t('datatransfer.sel_none')}</span>
  </button>
</div>

<style>
  .wb-cap-controls {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .wb-cap-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 var(--wb-space-xs);
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    font-family: var(--wb-font-ui-effective, var(--wb-font-ui));
    font-size: var(--wb-fs-sm);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      border-color var(--wb-dur-state) var(--wb-ease-state),
      box-shadow var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-cap-btn :global(svg) {
    width: 14px;
    height: 14px;
  }

  .wb-cap-btn:hover:not(:disabled) {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-cap-btn:focus-visible {
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-cap-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .wb-cap-btn-primary {
    background: var(--wb-primary);
    border-color: var(--wb-primary);
    color: var(--wb-on-primary);
  }

  .wb-cap-btn-primary:hover:not(:disabled) {
    background: var(--wb-accent-hover);
    border-color: var(--wb-accent-hover);
    color: var(--wb-on-primary);
  }

  .wb-cap-btn-paused {
    background: var(--wb-success-container);
    border-color: var(--wb-success);
    color: var(--wb-on-success-container);
  }

  .wb-cap-btn-paused:hover:not(:disabled) {
    background: var(--wb-success-container);
    color: var(--wb-on-success-container);
  }
</style>
