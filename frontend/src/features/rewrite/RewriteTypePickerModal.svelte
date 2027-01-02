<script lang="ts">
  // ============================================================
  // Rewrite Type Picker Modal (Wave 2A / Issue #6)
  // 2 groups: Whole Replace & Forward (1-3) and Partial Modify (4-5).
  // Supports keyboard shortcuts 1-5 and Esc.
  // ============================================================
  import { t, type I18nKey } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import type { IconName } from '../../lib/ui/icon-names';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import type { RewriteType } from './rewrite-types';
  import './rewrite.css';

  interface TypeOption {
    id: RewriteType;
    key: string;
    icon: IconName;
    nameKey: I18nKey;
    descKey: I18nKey;
  }

  interface Props {
    open?: boolean;
    mode?: 'modal' | 'window';
    onPick: (type: RewriteType) => void;
    onClose?: () => void;
  }

  let {
    open = $bindable(false),
    mode = 'modal',
    onPick,
    onClose,
  }: Props = $props();

  const replaceGroup: readonly TypeOption[] = [
    {
      id: 'replace-req',
      key: '1',
      icon: 'ic_action_replace_request',
      nameKey: 're.type_replace_req_n',
      descKey: 're.type_replace_req_d',
    },
    {
      id: 'replace-resp',
      key: '2',
      icon: 'ic_action_replace_response',
      nameKey: 're.type_replace_resp_n',
      descKey: 're.type_replace_resp_d',
    },
    {
      id: 'redirect',
      key: '3',
      icon: 'ic_action_redirect',
      nameKey: 'rw.type_redirect',
      descKey: 're.type_redirect_d',
    },
  ];

  const modifyGroup: readonly TypeOption[] = [
    {
      id: 'modify-req',
      key: '4',
      icon: 'ic_action_modify_request',
      nameKey: 're.type_mod_req_n',
      descKey: 're.type_mod_req_d',
    },
    {
      id: 'modify-resp',
      key: '5',
      icon: 'ic_action_modify_response',
      nameKey: 're.type_mod_resp_n',
      descKey: 're.type_mod_resp_d',
    },
  ];

  const shortcutMap: Record<string, RewriteType> = {
    '1': 'replace-req',
    '2': 'replace-resp',
    '3': 'redirect',
    '4': 'modify-req',
    '5': 'modify-resp',
  };

  function pick(type: RewriteType): void {
    onPick(type);
  }

  function handleClose(): void {
    open = false;
    onClose?.();
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (mode === 'modal' && !open) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
      return;
    }
    if (e.key === 'Escape' && mode === 'window') {
      e.preventDefault();
      handleClose();
      return;
    }
    const mapped = shortcutMap[e.key];
    if (mapped) {
      e.preventDefault();
      e.stopPropagation();
      pick(mapped);
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#snippet pickerBody()}
  <div class="rw-picker-wrap" data-testid="rw-type-picker">
    <p class="rw-picker-sub">{t('re.pick_type_sub')}</p>

    <div class="rw-picker-group">
      <div class="rw-picker-group-label">{t('re.grp_replace')}</div>
      <div class="rw-picker-grid cols-3">
        {#each replaceGroup as opt (opt.id)}
          <button
            type="button"
            class="rw-type-card"
            data-testid={`rw-type-card-${opt.id}`}
            onclick={() => pick(opt.id)}
          >
            <span class="rw-type-ico" aria-hidden="true">
              <Icon name={opt.icon} size={18} />
            </span>
            <span class="rw-type-body">
              <span class="rw-type-name">{t(opt.nameKey)}</span>
              <span class="rw-type-desc">{t(opt.descKey)}</span>
            </span>
            <kbd class="rw-kbd rw-type-key">{opt.key}</kbd>
          </button>
        {/each}
      </div>
    </div>

    <div class="rw-picker-group">
      <div class="rw-picker-group-label">{t('re.grp_modify')}</div>
      <div class="rw-picker-grid cols-2">
        {#each modifyGroup as opt (opt.id)}
          <button
            type="button"
            class="rw-type-card"
            data-testid={`rw-type-card-${opt.id}`}
            onclick={() => pick(opt.id)}
          >
            <span class="rw-type-ico" aria-hidden="true">
              <Icon name={opt.icon} size={18} />
            </span>
            <span class="rw-type-body">
              <span class="rw-type-name">{t(opt.nameKey)}</span>
              <span class="rw-type-desc">{t(opt.descKey)}</span>
            </span>
            <kbd class="rw-kbd rw-type-key">{opt.key}</kbd>
          </button>
        {/each}
      </div>
    </div>
  </div>
{/snippet}

{#if mode === 'window'}
  <div class="rw-list-pane" data-testid="rw-type-picker-window">
    <div class="rw-win-head">
      <h1 class="rw-win-title">{t('re.pick_type_title')}</h1>
      {#if onClose}
        <button
          type="button"
          class="rm-btn rm-btn-icon rm-btn-ghost"
          aria-label={t('common.close')}
          data-tip={t('common.close_esc')}
          onclick={handleClose}
        >
          <Icon name="ic_close" size={14} />
        </button>
      {/if}
    </div>
    {@render pickerBody()}
  </div>
{:else}
  <ModalShell
    bind:open
    tier="compact"
    width="680px"
    title={t('re.pick_type_title')}
    testId="rw-type-picker-modal"
    onClose={() => onClose?.()}
  >
    {@render pickerBody()}
  </ModalShell>
{/if}
