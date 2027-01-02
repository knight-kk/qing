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
    class="wb-cap-btn wb-cap-btn-icon"
    data-testid="wb-cap-clear"
    data-tip={t('tb.clear_flows')}
    aria-label={t('tb.clear_flows')}
    disabled={busy}
    onclick={onClearFlows}
  >
    <Icon name="ic_action_clean" />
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
    padding: 0 10px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    box-shadow:
      inset 0 1px 0 color-mix(in srgb, #ffffff 10%, transparent),
      var(--wb-shadow-pill);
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

  .wb-cap-btn-icon {
    width: 28px;
    height: 28px;
    padding: 0;
    justify-content: center;
  }

  .wb-cap-btn :global(svg) {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
  }

  .wb-cap-btn:hover:not(:disabled) {
    background: var(--wb-surface-container-high);
    border-color: var(--wb-outline);
    color: var(--wb-on-surface);
    box-shadow:
      inset 0 1px 0 color-mix(in srgb, #ffffff 16%, transparent),
      var(--wb-shadow-pill);
  }

  .wb-cap-btn:active:not(:disabled) {
    background: var(--wb-surface-container-highest);
    box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.16);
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
    border-color: color-mix(in srgb, var(--wb-primary) 82%, #000000);
    color: var(--wb-on-primary);
    font-weight: 600;
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.22),
      var(--wb-shadow-pill);
  }

  .wb-cap-btn-primary:hover:not(:disabled) {
    background: var(--wb-accent-hover);
    border-color: var(--wb-accent-hover);
    color: var(--wb-on-primary);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.28),
      0 2px 6px color-mix(in srgb, var(--wb-primary) 28%, transparent);
  }

  .wb-cap-btn-primary:active:not(:disabled) {
    box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.24);
  }

  .wb-cap-btn-paused {
    background: var(--wb-success-container);
    border-color: color-mix(in srgb, var(--wb-success) 55%, transparent);
    color: var(--wb-on-success-container);
    box-shadow:
      inset 0 1px 0 color-mix(in srgb, #ffffff 14%, transparent),
      var(--wb-shadow-pill);
  }

  .wb-cap-btn-paused:hover:not(:disabled) {
    background: color-mix(in srgb, var(--wb-success) 16%, var(--wb-success-container));
    border-color: var(--wb-success);
    color: var(--wb-on-success-container);
    box-shadow:
      inset 0 1px 0 color-mix(in srgb, #ffffff 18%, transparent),
      var(--wb-shadow-pill);
  }
</style>
