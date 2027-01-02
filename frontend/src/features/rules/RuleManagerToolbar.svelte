<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../../lib/i18n.svelte';
  import { showContextMenu, type ContextMenuItem } from '../../lib/ui/ContextMenu.svelte';
  import Icon from '../../lib/ui/Icon.svelte';

  interface Props {
    title: string;
    masterEnabled: boolean;
    masterDisabled?: boolean;
    masterTip?: string;
    searchQuery?: string;
    searchPlaceholder?: string;
    newLabel?: string;
    newDisabled?: boolean;
    testIdPrefix?: string;
    utilitySlot?: Snippet;
    onToggleMaster?: (next: boolean) => void;
    onNew?: () => void;
    onNewFolder?: () => void;
    onImport?: () => void;
    onExport?: () => void;
    onHelp?: () => void;
    onSearchChange?: (query: string) => void;
    extraOverflowItems?: ContextMenuItem[];
  }

  let {
    title,
    masterEnabled = false,
    masterDisabled = false,
    masterTip,
    searchQuery = $bindable(''),
    searchPlaceholder,
    newLabel,
    newDisabled = false,
    testIdPrefix = 'rm',
    utilitySlot,
    onToggleMaster,
    onNew,
    onNewFolder,
    onImport,
    onExport,
    onHelp,
    onSearchChange,
    extraOverflowItems = [],
  }: Props = $props();

  let overflowBtn = $state<HTMLButtonElement | null>(null);

  const displayTitle = $derived(title.replace(/\s*[—-]\s*qing\s*$/i, '').trim() || title);

  function handleSearchInput(val: string): void {
    searchQuery = val;
    onSearchChange?.(val);
  }

  function handleSearchKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && searchQuery) {
      e.preventDefault();
      e.stopPropagation();
      handleSearchInput('');
    }
  }

  function openOverflow(): void {
    if (!overflowBtn) return;
    const rect = overflowBtn.getBoundingClientRect();
    const items: ContextMenuItem[] = [];
    if (onNewFolder) {
      items.push({
        id: 'new-folder',
        label: t('rl.new_folder'),
        icon: 'ic_action_folder_bookmark',
        testId: `${testIdPrefix}-menu-new-folder`,
        action: onNewFolder,
      });
    }
    if (onImport || onExport) {
      if (items.length > 0) items.push({ kind: 'separator' });
      if (onImport) {
        items.push({
          id: 'import',
          label: t('rl.import'),
          icon: 'ic_action_import',
          shortcut: 'Ctrl+I',
          testId: `${testIdPrefix}-menu-import`,
          action: onImport,
        });
      }
      if (onExport) {
        items.push({
          id: 'export',
          label: t('fx.export'),
          icon: 'ic_action_export',
          shortcut: 'Ctrl+Shift+E',
          testId: `${testIdPrefix}-menu-export`,
          action: onExport,
        });
      }
    }
    if (extraOverflowItems.length > 0) {
      if (items.length > 0) items.push({ kind: 'separator' });
      items.push(...extraOverflowItems);
    }
    if (onHelp) {
      if (items.length > 0) items.push({ kind: 'separator' });
      items.push({
        id: 'help',
        label: t('menu.help'),
        icon: 'ic_state_info',
        testId: `${testIdPrefix}-menu-help`,
        action: onHelp,
      });
    }
    if (items.length === 0) return;
    showContextMenu(rect.left, rect.bottom + 4, items, {
      testId: `${testIdPrefix}-overflow-menu`,
      ariaLabel: t('detail.more_tip'),
      restoreFocusTo: overflowBtn,
    });
  }
</script>

<header class="rm-toolbar" data-testid={`${testIdPrefix}-toolbar`}>
  <div class="rm-tb-left">
    <div class="rm-tb-title-group">
      <span
        class="rm-status-dot"
        class:on={masterEnabled}
        aria-hidden="true"
        data-testid={`${testIdPrefix}-status-dot`}
      ></span>
      <h1 class="rm-tb-title">{displayTitle}</h1>
    </div>

    <span class="rm-tb-sep" aria-hidden="true"></span>

    <div class="rm-master-pill">
      {#if masterTip}
        <span class="rm-master-label">{masterTip}</span>
      {/if}
      <button
        type="button"
        class="rm-switch"
        class:on={masterEnabled}
        role="switch"
        aria-checked={masterEnabled}
        aria-label={masterTip || displayTitle}
        disabled={masterDisabled}
        data-tip={masterTip || undefined}
        data-testid={`${testIdPrefix}-master-toggle`}
        onclick={() => onToggleMaster?.(!masterEnabled)}
      ></button>
    </div>

    {#if utilitySlot}
      <div class="rm-tb-utility">
        {@render utilitySlot()}
      </div>
    {/if}
  </div>

  <div class="rm-tb-right">
    <label class="rm-search" data-testid={`${testIdPrefix}-search`}>
      <Icon name="ui_search" size={14} />
      <input
        type="text"
        class="rm-search-input"
        value={searchQuery}
        placeholder={searchPlaceholder ?? t('common.search')}
        aria-label={t('common.search')}
        data-testid={`${testIdPrefix}-search-input`}
        oninput={(e) => handleSearchInput((e.currentTarget as HTMLInputElement).value)}
        onkeydown={handleSearchKeydown}
      />
      {#if searchQuery}
        <button
          type="button"
          class="rm-search-clear"
          aria-label={t('common.clear_search')}
          data-tip={t('common.clear_search')}
          data-testid={`${testIdPrefix}-search-clear`}
          onclick={() => handleSearchInput('')}
        >
          <Icon name="ic_close" size={11} />
        </button>
      {/if}
    </label>

    {#if onNew}
      <button
        type="button"
        class="rm-btn rm-btn-primary"
        disabled={newDisabled}
        data-testid={`${testIdPrefix}-new-btn`}
        onclick={onNew}
      >
        <Icon name="ic_action_add" size={14} />
        <span>{newLabel ?? t('rl.new_rule')}</span>
      </button>
    {/if}

    {#if onNewFolder || onImport || onExport || onHelp || extraOverflowItems.length > 0}
      <button
        type="button"
        class="rm-btn rm-btn-icon"
        aria-label={t('detail.more_tip')}
        data-tip={t('detail.more_tip')}
        data-testid={`${testIdPrefix}-overflow-btn`}
        bind:this={overflowBtn}
        onclick={openOverflow}
      >
        <Icon name="ic_action_more" size={15} />
      </button>
    {/if}
  </div>
</header>
