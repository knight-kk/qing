<script lang="ts">
  // ============================================================
  // Right-Rail Rewrite Drawer (Wave 2A / Issue #6)
  // Docked quick drawer with master switch, search input, folder/rule
  // quick toggle list, + New, Manage All, and Popout via shellOpen.rewrite().
  // ============================================================
  import { untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { t } from '../../lib/i18n.svelte';
  import { shellOpen } from '../../lib/shell';
  import { clampDrawerWidth } from '../../lib/tool-registry';
  import Icon from '../../lib/ui/Icon.svelte';
  import { createSplitterHandlers } from '../../lib/ui/splitter';
  import { toast, toastError } from '../../lib/ui/toast';
  import {
    enableRulesWithMutex,
    ensureAncestors,
    flattenTree,
    mutexLastStore,
    norm,
    normalizeMutexFolders,
  } from '../rules/rule-folder-tree';
  import { fetchRewriteConfig, fetchRules, saveRewriteConfig, saveRules } from './rewrite-api';
  import {
    RW_MUTEX_LAST_KEY,
    normalizeLoadedRule,
    resolveRuleFolder,
    ruleMatchesSearch,
    ruleTypeLabelKey,
  } from './rewrite-ops';
  import type { RewriteConfig, RewriteRule } from './rewrite-types';
  import '../rules/rules.css';
  import './rewrite.css';

  interface Props {
    width?: number;
    refreshKey?: number;
    onResize?: (width: number) => void;
    onClose?: () => void;
    onNew?: () => void;
    onManageAll?: () => void;
    onEditRule?: (ruleId: string) => void;
    onPopout?: () => void;
  }

  let {
    width = 300,
    refreshKey = 0,
    onResize,
    onClose,
    onNew,
    onManageAll,
    onEditRule,
    onPopout,
  }: Props = $props();

  let dragging = $state(false);
  let loading = $state(false);
  let saving = $state(false);
  let searchQuery = $state('');
  let config = $state<RewriteConfig>({ enabled: true, folders: [], mutexFolders: [] });
  let rules = $state<RewriteRule[]>([]);
  let openFolders = $state(new Set<string>());

  const splitterHandlers = createSplitterHandlers({
    axis: 'x',
    direction: -1,
    getSize: () => width,
    setSize: (next) => onResize?.(next),
    clamp: clampDrawerWidth,
    onActiveChange: (active) => {
      dragging = active;
    },
  });

  const mutexSet = $derived(new Set(config.mutexFolders.map(norm).filter(Boolean)));
  const flatRows = $derived(
    flattenTree({
      folders: config.folders,
      rules,
      openSet: openFolders,
      mutexSet,
      query: searchQuery,
      getFolder: (r) => resolveRuleFolder(r, config.folders),
      getId: (r) => r.id,
      isEnabled: (r) => r.enabled !== false,
      matchRule: (r, q) => ruleMatchesSearch(r, q),
    }),
  );

  async function loadAll(): Promise<void> {
    loading = true;
    try {
      const [cfg, list] = await Promise.all([fetchRewriteConfig(), fetchRules()]);
      const folders = ensureAncestors(cfg.folders);
      config = {
        enabled: cfg.enabled !== false,
        folders,
        mutexFolders: normalizeMutexFolders(cfg.mutexFolders, folders),
      };
      rules = list.map(normalizeLoadedRule);
      const currentOpen = untrack(() => openFolders);
      if (currentOpen.size === 0 && folders.length > 0) {
        openFolders = new Set(folders.slice(0, 6));
      }
    } catch (err) {
      toastError(t('common.save_failed', { msg: '' }), err);
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    void refreshKey;
    void loadAll();
  });

  async function toggleMaster(): Promise<void> {
    const prev = config.enabled;
    const next = !prev;
    config = { ...config, enabled: next };
    saving = true;
    try {
      await saveRewriteConfig({ enabled: next });
      toast(next ? t('rw.master_on_toast') : t('rw.master_off_toast'));
    } catch {
      config = { ...config, enabled: prev };
      toast(t('rw.toggle_unsaved'));
    } finally {
      saving = false;
    }
  }

  function toggleOpenFolder(path: string): void {
    const next = new SvelteSet(openFolders);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    openFolders = next;
  }

  async function toggleRule(rule: RewriteRule): Promise<void> {
    const prevSnap = rules.map((r) => ({ ...r }));
    const want = rule.enabled === false;
    const nextRules = rules.map((r) => ({ ...r }));
    const target = nextRules.find((r) => r.id === rule.id);
    if (!target) return;

    if (want) {
      enableRulesWithMutex(config.mutexFolders, nextRules, [target], {
        getFolder: (r) => resolveRuleFolder(r, config.folders),
        getId: (r) => r.id,
        isEnabled: (r) => r.enabled !== false,
        setEnabled: (r, on) => {
          r.enabled = on;
        },
        mutexLastKey: RW_MUTEX_LAST_KEY,
      });
    } else {
      const folder = resolveRuleFolder(target, config.folders);
      if (folder && mutexSet.has(folder)) {
        mutexLastStore.rememberActive(RW_MUTEX_LAST_KEY, [folder], nextRules, {
          getFolder: (r) => resolveRuleFolder(r, config.folders),
          getId: (r) => r.id,
          isEnabled: (r) => r.enabled !== false,
          setEnabled: (r, on) => {
            r.enabled = on;
          },
        });
      }
      target.enabled = false;
    }

    rules = nextRules;
    saving = true;
    try {
      await saveRules(nextRules);
    } catch {
      rules = prevSnap;
      toast(t('rl.rule_toggle_unsaved'));
    } finally {
      saving = false;
    }
  }

  function handlePopout(): void {
    if (onPopout) {
      onPopout();
      return;
    }
    void shellOpen.rewrite({
      onUnavailable: () => onManageAll?.(),
    });
  }

  function handleSearchKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && searchQuery) {
      e.preventDefault();
      e.stopPropagation();
      searchQuery = '';
    }
  }

  function handleRuleEdit(rule: RewriteRule): void {
    if (onEditRule) {
      onEditRule(rule.id);
      return;
    }
    void shellOpen.rewriteEdit(rule.id, {
      onUnavailable: () => onManageAll?.(),
    });
  }

  const enabledCount = $derived(rules.filter((r) => r.enabled !== false).length);
</script>

<aside
  class="rw-drawer"
  style={width > 0 ? `width:${width}px` : undefined}
  aria-label={t('rewrite.list_title')}
  data-testid="rw-drawer"
>
  {#if onResize}
    <div
      class="rw-drawer-splitter"
      class:dragging
      role="separator"
      aria-orientation="vertical"
      tabindex="-1"
      onpointerdown={splitterHandlers.onpointerdown}
      onpointermove={splitterHandlers.onpointermove}
      onpointerup={splitterHandlers.onpointerup}
      onpointercancel={splitterHandlers.onpointercancel}
    ></div>
  {/if}

  <header class="rw-drawer-head">
    <div class="rw-drawer-title-row">
      <span class="rm-status-dot" class:on={config.enabled} aria-hidden="true"></span>
      <span class="rw-drawer-title">{t('rewrite.list_title')}</span>
      <span class="rw-tab-cnt">{enabledCount}/{rules.length}</span>
    </div>
    <div class="rw-drawer-head-actions">
      <button
        type="button"
        class="rm-btn rm-btn-icon rm-btn-ghost"
        aria-label={t('fa.open_new_win')}
        data-tip={t('fa.open_new_win')}
        data-testid="rw-drawer-popout"
        onclick={handlePopout}
      >
        <Icon name="ic_action_expand" size={14} />
      </button>
      {#if onClose}
        <button
          type="button"
          class="rm-btn rm-btn-icon rm-btn-ghost"
          aria-label={t('common.close')}
          data-tip={t('common.close')}
          data-testid="rw-drawer-close"
          onclick={onClose}
        >
          <Icon name="ic_close" size={14} />
        </button>
      {/if}
    </div>
  </header>

  <div class="rw-drawer-sub">
    <div class="rw-drawer-master">
      <span>{t('rewrite.enable_label')}</span>
      <button
        type="button"
        class="rm-switch"
        class:on={config.enabled}
        role="switch"
        aria-checked={config.enabled}
        aria-label={t('rewrite.enable_label')}
        disabled={saving}
        data-testid="rw-drawer-master-toggle"
        onclick={() => void toggleMaster()}
      ></button>
    </div>

    <label class="rm-search">
      <Icon name="ui_search" />
      <input
        type="text"
        class="rm-search-input"
        bind:value={searchQuery}
        placeholder={t('rules.toolbar.search_ph')}
        aria-label={t('common.search')}
        data-testid="rw-drawer-search"
        onkeydown={handleSearchKeydown}
      />
      {#if searchQuery}
        <button
          type="button"
          class="rm-search-clear"
          aria-label={t('common.clear_search')}
          data-tip={t('common.clear_search')}
          onclick={() => { searchQuery = ''; }}
        >
          <Icon name="ic_close" />
        </button>
      {/if}
    </label>
  </div>

  <div class="rw-drawer-body" class:is-master-off={!config.enabled} data-testid="rw-drawer-list">
    {#if loading && rules.length === 0}
      <div class="rw-drawer-empty">{t('fl.searching')}</div>
    {:else if flatRows.length === 0}
      <div class="rw-drawer-empty">{t('rewrite.empty_list')}</div>
    {:else}
      {#each flatRows as row (row.kind === 'folder' ? `f:${row.path}` : `r:${row.rule.id}`)}
        {#if row.kind === 'folder'}
          <div
            class="rw-drawer-folder"
            style={`padding-left:${6 + row.depth * 14}px`}
            data-testid={`rw-drawer-folder-${row.path}`}
          >
            <button
              type="button"
              class="rw-drawer-folder-btn"
              onclick={() => toggleOpenFolder(row.path)}
            >
              <Icon name={row.open ? 'ic_action_folder_expand' : 'ic_action_folder_collapse'} size={14} />
              <span class="rw-drawer-folder-name">{row.name}</span>
              {#if row.isMutex}
                <span class="rm-mutex-badge" data-tip={t('rl.mutex_badge_tip')}>{t('rules.mutex.badge')}</span>
              {/if}
              <span class="rw-tab-cnt">{row.enabledRuleCount}/{row.subtreeRuleCount}</span>
            </button>
          </div>
        {:else}
          {@const on = row.rule.enabled !== false}
          <div
            class="rw-drawer-rule"
            class:is-off={!on}
            style={`padding-left:${10 + row.depth * 14}px`}
            data-testid={`rw-drawer-rule-${row.rule.id}`}
          >
            <input
              type="checkbox"
              class="rm-chk-input"
              checked={on}
              disabled={saving}
              aria-label={row.rule.name || t('rewrite.unnamed')}
              data-testid={`rw-drawer-toggle-${row.rule.id}`}
              onchange={() => void toggleRule(row.rule)}
            />
            <span class="rw-drawer-dot" class:on aria-hidden="true"></span>
            <button
              type="button"
              class="rw-drawer-rule-main"
              data-tip={row.rule.urlPattern || row.rule.filter || t(ruleTypeLabelKey(row.rule.type))}
              onclick={() => handleRuleEdit(row.rule)}
            >
              <span class="rw-drawer-rule-name">{row.rule.name || t('rewrite.unnamed')}</span>
              <span class="rw-drawer-rule-pat">
                {row.rule.filter || row.rule.urlPattern || t(ruleTypeLabelKey(row.rule.type))}
              </span>
            </button>
          </div>
        {/if}
      {/each}
    {/if}
  </div>

  <footer class="rw-drawer-foot">
    <button
      type="button"
      class="rm-btn rm-btn-primary"
      data-testid="rw-drawer-new"
      onclick={() => onNew?.()}
    >
      <Icon name="ic_action_add" size={14} />
      <span>{t('rules.toolbar.new')}</span>
    </button>
    <button
      type="button"
      class="rm-btn"
      data-testid="rw-drawer-manage-all"
      onclick={() => (onManageAll ? onManageAll() : handlePopout())}
    >
      <span>{t('rl.manage_rules')}</span>
    </button>
  </footer>
</aside>
