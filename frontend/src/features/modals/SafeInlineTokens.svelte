<script lang="ts">
  import Self from './SafeInlineTokens.svelte';
  import type { InlineToken } from './safe-rich-text';

  let {
    tokens,
    onLinkClick,
  }: {
    tokens: InlineToken[];
    onLinkClick?: (href: string) => void;
  } = $props();
</script>

{#each tokens as tok, i (i)}
  {#if tok.kind === 'text'}
    {tok.text}
  {:else if tok.kind === 'br'}
    <br />
  {:else if tok.kind === 'bold'}
    <strong><Self tokens={tok.children} {onLinkClick} /></strong>
  {:else if tok.kind === 'italic'}
    <em><Self tokens={tok.children} {onLinkClick} /></em>
  {:else if tok.kind === 'strike'}
    <del><Self tokens={tok.children} {onLinkClick} /></del>
  {:else if tok.kind === 'code'}
    <code class="sm-md-code">{tok.text}</code>
  {:else if tok.kind === 'link'}
    <a
      class="sm-md-a"
      href={tok.href}
      rel="noopener noreferrer"
      onclick={(e) => {
        if (onLinkClick) {
          e.preventDefault();
          onLinkClick(tok.href);
        }
      }}
    >
      <Self tokens={tok.children} {onLinkClick} />
    </a>
  {/if}
{/each}
