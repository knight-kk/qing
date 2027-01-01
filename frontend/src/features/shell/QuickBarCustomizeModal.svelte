<script lang="ts">
  // QuickBar Customize Modal (#quickBarDlg, built on ModalShell rule-list tier).
  // Reorders & toggles visibility of all 12 workbench tools.
  // Persisted to localStorage ('qing.quickbar') AND PUT /api/listui { quickbar }.
  import { putJSON } from '../../lib/api/http';
  import { t } from '../../lib/i18n.svelte';
  import {
    TOOL_REGISTRY,
    createDefaultQuickBarConfig,
    getToolById,
    normalizeQuickBarConfig,
    readQuickBarConfig,
    toLegacyQuickBarDoc,
    writeQuickBarConfig,
    type QuickBarConfig,
    type ToolId,
  } from '../../lib/tool-registry';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast } from '../../lib/ui/toast';
  import { getShortcutRegistry } from './shortcuts';

  interface Props {
    open?: boolean;
    config?: QuickBarConfig;
    onChange?: (next: QuickBarConfig) => void;
    onClose?: () => void;
  }

  let { open = $bindable(false), config, onChange, onClose }: Props = $props();

  const sc = getShortcutRegistry();

  let stateCfg = $state<QuickBarConfig>(createDefaultQuickBarConfig());

  const DESC_KEY_MAP: Record<ToolId, Parameters<typeof t>[0]> = {
    ai: 'qb.ai_desc',
    throttle: 'qb.throttle_desc',
    qr: 'qb.qr_desc',
    gateway: 'qb.gateway_desc',
    rewrite: 'qb.rewrite_desc',
    breakpoint: 'qb.bp_desc',
    mirror: 'qb.mirror_desc',
    script: 'qb.script_desc',
    mcp: 'qb.mcp_desc',
    upstream: 'qb.upstream_desc',
    sysproxy: 'qb.sysproxy_desc',
    ssl: 'qb.ssl_desc',
  };

  $effect(() => {
    if (!open) return;
    stateCfg = config ? normalizeQuickBarConfig(config) : readQuickBarConfig();
  });

  const visibleCount = $derived(
    stateCfg.order.filter((id) => !stateCfg.hidden.includes(id)).length,
  );

  function commit(next: QuickBarConfig): void {
    const norm = writeQuickBarConfig(next);
    stateCfg = norm;
    onChange?.(norm);
    void putJSON('/api/listui', { quickbar: toLegacyQuickBarDoc(norm) }).catch(() => {});
  }

  function move(id: ToolId, delta: -1 | 1): void {
    const i = stateCfg.order.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= stateCfg.order.length) return;
    const order = [...stateCfg.order];
    order.splice(i, 1);
    order.splice(j, 0, id);
    commit({ order, hidden: [...stateCfg.hidden] });
  }

  function toggleVisible(id: ToolId, checked: boolean): void {
    const hidden = checked
      ? stateCfg.hidden.filter((x) => x !== id)
      : stateCfg.hidden.includes(id)
        ? [...stateCfg.hidden]
        : [...stateCfg.hidden, id];
    commit({ order: [...stateCfg.order], hidden });
  }

  function resetDefaults(): void {
    commit(createDefaultQuickBarConfig());
    toast(t('qb.reset_ok'));
  }
</script>

<ModalShell
  bind:open
  id="quickBarDlg"
  testId="quickbar-dlg"
  tier="rule-list"
  title={t('menu.view.quickbar')}
  width="540px"
  maxHeight="76vh"
  onClose={() => onClose?.()}
>
  {#snippet headerExtra()}
    <span class="qb-count" data-testid="quickbar-count">
      {t('qb.shown_count', { vis: visibleCount, total: TOOL_REGISTRY.length })}
    </span>
  {/snippet}

  <div class="qb-list" data-testid="quickbar-list">
    {#each stateCfg.order as id, idx (id)}
      {@const tool = getToolById(id)}
      {@const shown = !stateCfg.hidden.includes(id)}
      {@const label = t(tool.labelKey)}
      {@const hint = sc.quickBarHint(id)}
      <div class="qb-row" class:is-hidden={!shown} data-testid="quickbar-row-{id}">
        <span class="qb-ico" aria-hidden="true">
          <Icon name={tool.icon} />
        </span>
        <div class="qb-info">
          <div class="qb-name">
            <span>{label}</span>
            {#if hint}
              <span class="qb-sc">{hint}</span>
            {/if}
          </div>
          <div class="qb-desc">{t(DESC_KEY_MAP[id])}</div>
        </div>
        <div class="qb-moves">
          <button
            type="button"
            class="qb-mv-btn"
            disabled={idx === 0}
            data-testid="quickbar-up-{id}"
            data-tip={t('rl.move_up')}
            aria-label={t('rl.move_up')}
            onclick={() => move(id, -1)}
          >
            <Icon name="ui_arrow_up" />
          </button>
          <button
            type="button"
            class="qb-mv-btn"
            disabled={idx === stateCfg.order.length - 1}
            data-testid="quickbar-down-{id}"
            data-tip={t('rl.move_down')}
            aria-label={t('rl.move_down')}
            onclick={() => move(id, 1)}
          >
            <Icon name="ui_arrow_down" />
          </button>
        </div>
        <input
          type="checkbox"
          class="qb-toggle"
          checked={shown}
          data-testid="quickbar-toggle-{id}"
          data-tip={t(shown ? 'qb.hide_icon' : 'qb.show_icon')}
          aria-label={t('qb.show_aria', { name: label })}
          onchange={(e) => toggleVisible(id, (e.currentTarget as HTMLInputElement).checked)}
        />
      </div>
    {/each}
  </div>

  {#snippet footer()}
    <button
      type="button"
      class="qb-btn"
      data-testid="quickbar-reset"
      onclick={resetDefaults}
    >
      {t('fx.reset')}
    </button>
    <button
      type="button"
      class="qb-btn primary"
      data-testid="quickbar-done"
      onclick={() => {
        open = false;
        onClose?.();
      }}
    >
      {t('common.done')}
    </button>
  {/snippet}
</ModalShell>

<style>
  .qb-count {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    margin-right: 8px;
    white-space: nowrap;
  }

  .qb-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .qb-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 10px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
  }

  .qb-row.is-hidden {
    opacity: 0.56;
  }

  .qb-ico {
    width: 24px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
    flex-shrink: 0;
  }

  .qb-ico :global(svg) {
    width: 15px;
    height: 15px;
  }

  .qb-info {
    flex: 1 1 auto;
    min-width: 0;
  }

  .qb-name {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--wb-fs-sm);
    font-weight: 500;
    color: var(--wb-on-surface);
  }

  .qb-sc {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    padding: 0 5px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-high);
  }

  .qb-desc {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .qb-moves {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .qb-mv-btn {
    width: 24px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    cursor: pointer;
  }

  .qb-mv-btn:hover:not(:disabled) {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .qb-mv-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .qb-mv-btn :global(svg) {
    width: 13px;
    height: 13px;
  }

  .qb-toggle {
    width: 16px;
    height: 16px;
    accent-color: var(--wb-primary);
    cursor: pointer;
    flex-shrink: 0;
  }

  .qb-btn {
    height: 30px;
    padding: 0 12px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-sm);
    cursor: pointer;
  }

  .qb-btn:hover {
    background: var(--wb-surface-container-high);
  }

  .qb-btn.primary {
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    border-color: transparent;
  }
</style>
