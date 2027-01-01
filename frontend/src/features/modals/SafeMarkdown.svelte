<script lang="ts">
  import Self from './SafeMarkdown.svelte';
  import SafeInlineTokens from './SafeInlineTokens.svelte';
  import { parseSafeMarkdown, type MdBlock } from './safe-rich-text';

  let {
    source = '',
    blocks: passedBlocks,
    onLinkClick,
    class: className = '',
  }: {
    source?: string;
    blocks?: MdBlock[];
    onLinkClick?: (href: string) => void;
    class?: string;
  } = $props();

  const blocks = $derived(passedBlocks ?? parseSafeMarkdown(source));
</script>

<div class={`sm-md ${className}`.trim()}>
  {#each blocks as block, bi (bi)}
    {#if block.kind === 'heading'}
      {#if block.level === 1}
        <h1 class="sm-md-h sm-md-h1"><SafeInlineTokens tokens={block.tokens} {onLinkClick} /></h1>
      {:else if block.level === 2}
        <h2 class="sm-md-h sm-md-h2"><SafeInlineTokens tokens={block.tokens} {onLinkClick} /></h2>
      {:else if block.level === 3}
        <h3 class="sm-md-h sm-md-h3"><SafeInlineTokens tokens={block.tokens} {onLinkClick} /></h3>
      {:else if block.level === 4}
        <h4 class="sm-md-h sm-md-h4"><SafeInlineTokens tokens={block.tokens} {onLinkClick} /></h4>
      {:else if block.level === 5}
        <h5 class="sm-md-h sm-md-h5"><SafeInlineTokens tokens={block.tokens} {onLinkClick} /></h5>
      {:else}
        <h6 class="sm-md-h sm-md-h6"><SafeInlineTokens tokens={block.tokens} {onLinkClick} /></h6>
      {/if}
    {:else if block.kind === 'paragraph'}
      <p class="sm-md-p"><SafeInlineTokens tokens={block.tokens} {onLinkClick} /></p>
    {:else if block.kind === 'code'}
      <pre class="sm-md-pre" data-lang={block.lang || undefined}><code>{block.code}</code></pre>
    {:else if block.kind === 'hr'}
      <hr class="sm-md-hr" />
    {:else if block.kind === 'blockquote'}
      <blockquote class="sm-md-q">
        <p>
          {#each block.lines as line, li (li)}
            {#if li > 0}<br />{/if}
            <SafeInlineTokens tokens={line} {onLinkClick} />
          {/each}
        </p>
      </blockquote>
    {:else if block.kind === 'table'}
      <div class="sm-md-tw">
        <table class="sm-md-table">
          <thead>
            <tr>
              {#each block.headers as h, hi (hi)}
                <th><SafeInlineTokens tokens={h} {onLinkClick} /></th>
              {/each}
            </tr>
          </thead>
          <tbody>
            {#each block.rows as row, ri (ri)}
              <tr>
                {#each row as cell, ci (ci)}
                  <td><SafeInlineTokens tokens={cell} {onLinkClick} /></td>
                {/each}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else if block.kind === 'list'}
      {#if block.ordered}
        <ol class="sm-md-ol">
          {#each block.items as item, ii (ii)}
            <li>
              {#if item.checked !== undefined}
                <input class="sm-md-chk" type="checkbox" disabled checked={item.checked} />
              {/if}
              <SafeInlineTokens tokens={item.tokens} {onLinkClick} />
              {#if item.children.length > 0}
                <Self blocks={item.children} {onLinkClick} class="sm-md-nested" />
              {/if}
            </li>
          {/each}
        </ol>
      {:else}
        <ul class="sm-md-ul">
          {#each block.items as item, ii (ii)}
            <li>
              {#if item.checked !== undefined}
                <input class="sm-md-chk" type="checkbox" disabled checked={item.checked} />
              {/if}
              <SafeInlineTokens tokens={item.tokens} {onLinkClick} />
              {#if item.children.length > 0}
                <Self blocks={item.children} {onLinkClick} class="sm-md-nested" />
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  {/each}
</div>
