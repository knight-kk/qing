<script lang="ts">
  import SafeInlineTokens from './SafeInlineTokens.svelte';
  import { parseSafeRichText } from './safe-rich-text';

  let {
    text,
    class: className = '',
  }: {
    text: string;
    class?: string;
  } = $props();

  const blocks = $derived(parseSafeRichText(text));
</script>

<div class={`sm-rich ${className}`.trim()}>
  {#each blocks as block, bi (bi)}
    {#if block.kind === 'list'}
      <ol class="sm-rich-ol">
        {#each block.items as item, ii (ii)}
          <li><SafeInlineTokens tokens={item} /></li>
        {/each}
      </ol>
    {:else}
      <p class="sm-rich-p"><SafeInlineTokens tokens={block.tokens} /></p>
    {/if}
  {/each}
</div>
