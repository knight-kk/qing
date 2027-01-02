<script lang="ts">
  import { t } from '../../lib/i18n.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { RuleStatusPill } from '../rules';
  import '../rules/rules.css';
  import { gatewayFolderOf, type GatewayEntry } from './gateway-api';

  export type TargetPickChoice =
    | { mode: 'existing'; id: string }
    | { mode: 'new' }
    | { mode: 'cancel' };

  interface Props {
    open?: boolean;
    candidates: readonly GatewayEntry[];
    folders: readonly string[];
    targetLabel: string;
    onSelect: (choice: TargetPickChoice) => void;
  }

  let {
    open = $bindable(false),
    candidates = [],
    folders = [],
    targetLabel = '',
    onSelect,
  }: Props = $props();

  let selectedId = $state('');
  let settled = false;

  $effect(() => {
    if (open) {
      settled = false;
      const firstEnabled = candidates.find((c) => c.enabled);
      selectedId = (firstEnabled ?? candidates[0])?.id ?? '';
    }
  });

  function finish(choice: TargetPickChoice): void {
    if (settled) return;
    settled = true;
    open = false;
    onSelect(choice);
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (!open || candidates.length === 0) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = candidates.findIndex((c) => c.id === selectedId);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const nextIdx = idx < 0 ? 0 : (idx + step + candidates.length) % candidates.length;
      selectedId = candidates[nextIdx].id;
      return;
    }
    if (e.key === 'Enter' && selectedId) {
      e.preventDefault();
      finish({ mode: 'existing', id: selectedId });
    }
  }
</script>

<ModalShell
  bind:open
  tier="sub-modal"
  width="480px"
  id="gwTargetPickDlg"
  testId="gw-target-pick-modal"
  title={t('gw.pick_target_title')}
  onClose={() => finish({ mode: 'cancel' })}
>
  <div class="gwp-body" role="presentation" onkeydown={handleKeydown}>
    <p class="gwp-sub" id="gwTargetPickSub">
      {t('gw.pick_target_sub', { target: targetLabel })}
    </p>

    <div
      class="gwp-list"
      id="gwTargetPickList"
      role="listbox"
      aria-label={t('gw.pick_target_title')}
      data-testid="gw-target-pick-list"
    >
      {#each candidates as item (item.id)}
        {@const sel = item.id === selectedId}
        {@const folderName = gatewayFolderOf(item, folders) || t('rl.root_dir')}
        {@const count = item.rules.filter((r) => r.url.trim().length > 0).length}
        <button
          type="button"
          class="gwp-item"
          class:sel
          class:is-off={!item.enabled}
          role="option"
          aria-selected={sel}
          data-gwp-id={item.id}
          data-testid={`gw-target-pick-item-${item.id}`}
          onclick={() => {
            selectedId = item.id;
          }}
          ondblclick={() => finish({ mode: 'existing', id: item.id })}
        >
          <div class="gwp-top">
            <span class="gwp-name">{item.name || t('rl.unnamed')}</span>
            <RuleStatusPill
              label={item.enabled ? t('gw.rule_on_suffix') : t('gw.rule_off_suffix')}
              tone={item.enabled ? 'success' : 'neutral'}
              dot={item.enabled}
            />
          </div>
          <div class="gwp-meta">
            <span class="gwp-layer">{item.layer.toUpperCase()}</span>
            <span class="gwp-folder">{folderName}</span>
            <span class="gwp-cnt">{t('ms.n_items', { n: count })}</span>
          </div>
        </button>
      {/each}
    </div>
  </div>

  {#snippet footer()}
    <div class="gwp-foot">
      <button
        type="button"
        id="gwTargetPickNew"
        class="rm-btn"
        data-testid="gw-target-pick-new"
        onclick={() => finish({ mode: 'new' })}
      >
        {t('rl.new_rule')}
      </button>
      <div class="gwp-foot-right">
        <button
          type="button"
          id="gwTargetPickCancel"
          class="rm-btn"
          data-testid="gw-target-pick-cancel"
          onclick={() => finish({ mode: 'cancel' })}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          id="gwTargetPickOk"
          class="rm-btn rm-btn-primary"
          disabled={!selectedId}
          data-testid="gw-target-pick-confirm"
          onclick={() => {
            if (selectedId) finish({ mode: 'existing', id: selectedId });
          }}
        >
          {t('gw.pick_target_confirm')}
        </button>
      </div>
    </div>
  {/snippet}
</ModalShell>

<style>
  .gwp-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .gwp-sub {
    margin: 0;
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface-variant);
    line-height: 1.45;
  }

  .gwp-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 280px;
    overflow-y: auto;
    padding: 2px;
  }

  .gwp-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
    width: 100%;
    padding: 8px 10px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    text-align: left;
    cursor: pointer;
    font-family: var(--wb-font-ui);
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      border-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .gwp-item:hover {
    background: var(--wb-surface-container-low);
  }

  .gwp-item.sel {
    border-color: var(--wb-primary);
    background: var(--wb-primary-container);
  }

  .gwp-item.is-off .gwp-name {
    opacity: 0.65;
  }

  .gwp-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .gwp-name {
    font-size: var(--wb-fs-md);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .gwp-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
  }

  .gwp-layer {
    padding: 1px 5px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-high);
    font-family: var(--wb-font-mono);
    font-weight: 600;
  }

  .gwp-folder {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .gwp-cnt {
    margin-left: auto;
    font-variant-numeric: tabular-nums;
  }

  .gwp-foot {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .gwp-foot-right {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
</style>
