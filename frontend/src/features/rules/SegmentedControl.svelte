<script module lang="ts">
  export type { SegmentedOption } from './rule-ui-types';
</script>

<script lang="ts">
  import type { SegmentedOption } from './rule-ui-types';

  interface Props {
    options: readonly SegmentedOption[];
    value: string;
    ariaLabel?: string;
    disabled?: boolean;
    testId?: string;
    onChange?: (next: string) => void;
  }

  let {
    options,
    value = $bindable(''),
    ariaLabel = '',
    disabled = false,
    testId,
    onChange,
  }: Props = $props();

  function select(opt: SegmentedOption): void {
    if (disabled || opt.disabled || opt.value === value) return;
    value = opt.value;
    onChange?.(opt.value);
  }
</script>

<div class="rm-seg" role="group" aria-label={ariaLabel || undefined} data-testid={testId}>
  {#each options as opt (opt.value)}
    <button
      type="button"
      class="rm-seg-btn"
      class:active={value === opt.value}
      disabled={disabled || opt.disabled}
      aria-pressed={value === opt.value}
      data-tip={opt.tip || undefined}
      data-testid={opt.testId}
      onclick={() => select(opt)}
    >
      {opt.label}
    </button>
  {/each}
</div>
