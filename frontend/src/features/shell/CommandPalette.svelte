<script lang="ts">
  // Command Palette (#cmdPalette, Ctrl/Cmd+Shift+P)
  // Lazy-loadable modal built on ModalShell (tier="compact").
  // Fuzzy/substring search + keyboard navigation over all canonical menu actions.
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import {
    executeMenuAction,
    filterMenuActions,
    resolveMenuActions,
    type MenuActionDispatcher,
    type MenuStateSnapshot,
    type ResolvedMenuAction,
  } from './menu-actions';

  interface Props {
    open?: boolean;
    menuState: MenuStateSnapshot;
    dispatcher: MenuActionDispatcher;
    onClose?: () => void;
  }

  let { open = $bindable(false), menuState, dispatcher, onClose }: Props = $props();

  let query = $state('');
  let activeIdx = $state(0);
  let inputEl: HTMLInputElement | null = $state(null);

  const allActions = $derived(resolveMenuActions(menuState));
  const filtered = $derived(filterMenuActions(allActions, query));

  $effect(() => {
    if (open) {
      query = '';
      activeIdx = 0;
      setTimeout(() => inputEl?.focus(), 0);
    }
  });

  $effect(() => {
    if (activeIdx >= filtered.length) {
      activeIdx = Math.max(0, filtered.length - 1);
    }
  });

  function close(): void {
    open = false;
    onClose?.();
  }

  function runItem(item: ResolvedMenuAction): void {
    if (item.disabled) {
      if (item.disabledReason) dispatcher.notify?.(item.disabledReason);
      return;
    }
    close();
    try {
      void executeMenuAction(item.id, item.arg, dispatcher);
    } catch (err) {
      dispatcher.notify?.(
        t('cp.exec_fail', { msg: err instanceof Error ? err.message : String(err) }),
      );
    }
  }

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length > 0) activeIdx = (activeIdx + 1) % filtered.length;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length > 0) activeIdx = (activeIdx - 1 + filtered.length) % filtered.length;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const hit = filtered[activeIdx];
      if (hit) runItem(hit);
    }
  }
</script>

<ModalShell
  bind:open
  id="cmdPalette"
  testId="cmd-palette"
  tier="compact"
  width="560px"
  maxHeight="72vh"
  showClose={false}
  ariaLabel={t('menu.tools.cmd_palette')}
  onClose={() => onClose?.()}
>
  <div class="cp-wrap" onkeydown={onKeydown} role="presentation">
    <div class="cp-search-row">
      <span class="cp-search-ico" aria-hidden="true">
        <Icon name="ui_search" />
      </span>
      <input
        bind:this={inputEl}
        bind:value={query}
        type="text"
        class="cp-input"
        data-testid="cmd-palette-input"
        placeholder={t('cp.placeholder')}
        aria-label={t('cp.placeholder')}
        spellcheck="false"
        autocomplete="off"
      />
    </div>

    <div class="cp-list" role="listbox" data-testid="cmd-palette-list">
      {#if filtered.length === 0}
        <div class="cp-empty" data-testid="cmd-palette-empty">{t('cp.no_match')}</div>
      {:else}
        {#each filtered as item, idx (item.id)}
          <button
            type="button"
            class="cp-item"
            class:active={idx === activeIdx}
            class:disabled={item.disabled}
            role="option"
            aria-selected={idx === activeIdx}
            aria-disabled={item.disabled ? 'true' : undefined}
            data-testid="cmd-item-{item.id}"
            onmouseenter={() => {
              activeIdx = idx;
            }}
            onclick={() => runItem(item)}
          >
            <span class="cp-group">{item.groupLabel}</span>
            <span class="cp-label">{item.label}</span>
            {#if item.checked}
              <span class="cp-check" aria-hidden="true">
                <Icon name="ui_check" />
              </span>
            {/if}
            {#if item.shortcut}
              <kbd class="cp-kbd">{item.shortcut}</kbd>
            {/if}
          </button>
        {/each}
      {/if}
    </div>
  </div>
</ModalShell>

<style>
  .cp-wrap {
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .cp-search-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .cp-search-ico {
    display: inline-flex;
    color: var(--wb-on-surface-variant);
  }

  .cp-search-ico :global(svg) {
    width: 16px;
    height: 16px;
  }

  .cp-input {
    flex: 1 1 auto;
    height: 30px;
    border: 0;
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-md);
    outline: none;
  }

  .cp-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px;
    max-height: 360px;
    overflow-y: auto;
  }

  .cp-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--wb-r-sm);
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-sm);
    text-align: left;
    cursor: pointer;
  }

  .cp-item.active {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .cp-item.disabled {
    opacity: 0.5;
  }

  .cp-group {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    padding: 1px 6px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-high);
    flex-shrink: 0;
  }

  .cp-item.active .cp-group {
    background: color-mix(in srgb, var(--wb-primary) 18%, transparent);
    color: inherit;
  }

  .cp-label {
    flex: 1 1 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .cp-check :global(svg) {
    width: 14px;
    height: 14px;
  }

  .cp-kbd {
    font-family: inherit;
    font-size: var(--wb-fs-xs);
    padding: 1px 5px;
    border-radius: var(--wb-r-xs);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    flex-shrink: 0;
  }

  .cp-item.active .cp-kbd {
    color: inherit;
    border-color: color-mix(in srgb, currentColor 25%, transparent);
    background: transparent;
  }

  .cp-empty {
    padding: 24px 12px;
    text-align: center;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-sm);
  }
</style>
