<script module lang="ts">
  export type { RulePillTone } from './rule-ui-types';
</script>

<script lang="ts">
  import type { RulePillTone } from './rule-ui-types';

  interface Props {
    label: string;
    tone?: RulePillTone;
    dot?: boolean;
    tip?: string;
    testId?: string;
  }

  let { label, tone = 'neutral', dot = false, tip, testId }: Props = $props();
</script>

<span
  class={`rm-pill tone-${tone}`}
  data-tip={tip || undefined}
  data-testid={testId}
>
  {#if dot}
    <span class="rm-pill-dot" aria-hidden="true"></span>
  {/if}
  <span>{label}</span>
</span>
