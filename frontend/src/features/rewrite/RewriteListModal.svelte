<script lang="ts">
  // ============================================================
  // Rewrite List Modal / Standalone Window (Wave 2A / Issue #6)
  // Uses RuleManagerToolbar, FolderRuleTable (mutex folders, drag-reorder,
  // cross-folder move, Ctrl+I/Ctrl+Shift+E import/export, 4-mode context menu),
  // AiIndepStrip (feature="rewrite"), and status footer with shortcut hints.
  // ============================================================
  import { untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { t, type I18nKey } from '../../lib/i18n.svelte';
  import { shellOpen } from '../../lib/shell';
  import { confirmDialog, nameDialog } from '../../lib/ui/dialog-service';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import AiIndepStrip from '../rules/AiIndepStrip.svelte';
  import FolderRuleTable, { type TrailingColumn } from '../rules/FolderRuleTable.svelte';
  import RuleManagerToolbar from '../rules/RuleManagerToolbar.svelte';
  import RuleStatusPill from '../rules/RuleStatusPill.svelte';
  import {
    addFolder,
    ancestors,
    base,
    deleteFolderSummary,
    deleteSelection,
    enableRulesWithMutex,
    enforceMutexRules,
    ensureAncestors,
    filterIncomingToMutex,
    isSameOrDescendant,
    moveFolder,
    moveRules,
    mutexLastStore,
    norm,
    normalizeMutexFolders,
    renameFolder,
    reorderSiblingFolder,
    resolveMutexFolderActivateTargets,
    type FolderDropRef,
    type RuleDropRef,
  } from '../rules/rule-folder-tree';
  import {
    bindRuleIoShortcuts,
    downloadRulesJson,
    pickJsonFile,
    readJsonFile,
  } from '../rules/rule-io';
  import { fetchRewriteConfig, fetchRules, saveRewriteConfig, saveRules } from './rewrite-api';
  import {
    RW_MUTEX_LAST_KEY,
    buildRewriteExportPayload,
    cloneRule,
    createRuleId,
    fromApiRewriteType,
    moveRuleStep,
    normalizeLoadedRule,
    planRewriteImport,
    resolveRuleFolder,
    ruleMatchesSearch,
    ruleTypeLabelKey,
  } from './rewrite-ops';
  import type { RewriteConfig, RewritePrefill, RewriteRule } from './rewrite-types';
  import '../rules/rules.css';
  import './rewrite.css';

  interface Props {
    open?: boolean;
    mode?: 'modal' | 'window';
    prefill?: RewritePrefill | null;
    refreshKey?: number;
    onClose?: () => void;
    onNew?: (folder?: string, prefill?: RewritePrefill | null) => void;
    onEdit?: (rule: RewriteRule) => void;
    onPopout?: () => void;
    onHelp?: () => void;
  }

  let {
    open = $bindable(false),
    mode = 'modal',
    prefill = null,
    refreshKey = 0,
    onClose,
    onNew,
    onEdit,
    onPopout,
    onHelp,
  }: Props = $props();

  let config = $state<RewriteConfig>({ enabled: true, folders: [], mutexFolders: [] });
  let rules = $state<RewriteRule[]>([]);
  let configLoaded = $state(false);
  let searchQuery = $state('');
  let openFolders = $state(new Set<string>());
  let selectedRuleIds = $state(new Set<string>());
  let selectedFolders = $state(new Set<string>());
  let touchedRuleIds = $state(new Set<string>());

  const trailingColumns = $derived<TrailingColumn[]>([
    { id: 'pattern', label: t('col.addr'), width: '42%' },
    { id: 'type', label: t('re.col_action'), width: '160px' },
  ]);

  const accessors = {
    getFolder: (r: RewriteRule) => resolveRuleFolder(r, config.folders),
    getId: (r: RewriteRule) => r.id,
    isEnabled: (r: RewriteRule) => r.enabled !== false,
    setEnabled: (r: RewriteRule, on: boolean) => {
      r.enabled = on;
    },
  };

  async function loadAll(): Promise<void> {
    try {
      const [cfg, list] = await Promise.all([fetchRewriteConfig(), fetchRules()]);
      const folders = ensureAncestors(cfg.folders);
      config = {
        enabled: cfg.enabled !== false,
        folders,
        mutexFolders: normalizeMutexFolders(cfg.mutexFolders, folders),
      };
      rules = list.map(normalizeLoadedRule);
      configLoaded = true;
      const currentOpen = untrack(() => openFolders);
      if (currentOpen.size === 0 && folders.length > 0) {
        openFolders = new Set(folders);
      }
    } catch (err) {
      toastError(t('common.save_failed', { msg: '' }), err);
    }
  }

  $effect(() => {
    const active = mode === 'window' || open;
    void refreshKey;
    if (active) {
      void loadAll();
    }
  });

  let lastHandledPrefillKey = '';

  $effect(() => {
    const active = mode === 'window' || open;
    if (!active) return;
    return bindRuleIoShortcuts(window, {
      onImport: () => void handleImport(),
      onExport: () => void handleExport(),
    });
  });

  // Handle incoming qing.prefill payload cleanly once per primitive identity key
  $effect(() => {
    const pf = prefill;
    if (!pf) return;
    if (mode === 'modal' && !open) return;
    const key = `${String(pf.ts ?? '')}:${String(pf.action ?? '')}:${String(pf.ruleId ?? pf.id ?? '')}:${String(pf.type ?? '')}:${String(pf.urlPattern ?? '')}`;
    if (key === lastHandledPrefillKey) return;
    lastHandledPrefillKey = key;
    const targetId = pf.ruleId || pf.id;
    if (pf.action === 'edit' && targetId) {
      const found = rules.find((r) => r.id === targetId);
      if (found) {
        onEdit?.(found);
        return;
      }
    }
    onNew?.(pf.folder ?? '', pf);
  });

  async function persistConfig(): Promise<boolean> {
    if (!configLoaded) return false;
    try {
      await saveRewriteConfig({
        enabled: config.enabled,
        folders: config.folders,
        mutexFolders: config.mutexFolders,
      });
      return true;
    } catch (err) {
      toastError(t('common.save_failed', { msg: '' }), err);
      return false;
    }
  }

  async function persistRules(nextRules: RewriteRule[]): Promise<boolean> {
    try {
      await saveRules(nextRules);
      return true;
    } catch (err) {
      toastError(t('common.save_failed', { msg: '' }), err);
      return false;
    }
  }

  async function handleToggleMaster(next: boolean): Promise<void> {
    const prev = config.enabled;
    config = { ...config, enabled: next };
    toast(next ? t('rw.master_on_toast') : t('rw.master_off_toast'));
    const ok = await persistConfig();
    if (!ok) {
      config = { ...config, enabled: prev };
      toast(t('rw.toggle_unsaved'));
    }
  }

  function handleToggleOpenFolder(path: string): void {
    const next = new SvelteSet(openFolders);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    openFolders = next;
  }

  async function handleToggleRuleEnabled(rule: RewriteRule, wantEnabled: boolean): Promise<void> {
    const prev = rules.map(cloneRule);
    const nextRules = rules.map(cloneRule);
    const target = nextRules.find((r) => r.id === rule.id);
    if (!target) return;

    if (wantEnabled) {
      enableRulesWithMutex(config.mutexFolders, nextRules, [target], {
        ...accessors,
        mutexLastKey: RW_MUTEX_LAST_KEY,
      });
    } else {
      const fp = resolveRuleFolder(target, config.folders);
      if (fp && config.mutexFolders.includes(fp)) {
        mutexLastStore.rememberActive(RW_MUTEX_LAST_KEY, [fp], nextRules, accessors);
      }
      target.enabled = false;
    }
    rules = nextRules;
    const ok = await persistRules(nextRules);
    if (!ok) {
      rules = prev;
      toast(t('rl.rule_toggle_unsaved'));
    }
  }

  async function handleToggleFolderEnabled(folderPath: string, wantEnabled: boolean): Promise<void> {
    const targets = rules.filter((r) => isSameOrDescendant(resolveRuleFolder(r, config.folders), folderPath));
    if (targets.length === 0) {
      toast(t('rl.folder_no_rules'));
      return;
    }
    const prev = rules.map(cloneRule);
    const nextRules = rules.map(cloneRule);
    const nextTargets = nextRules.filter((r) => isSameOrDescendant(resolveRuleFolder(r, config.folders), folderPath));
    const isMutex = config.mutexFolders.includes(norm(folderPath));

    if (wantEnabled && isMutex) {
      const lastSlot = mutexLastStore.get(RW_MUTEX_LAST_KEY, folderPath);
      const pick = resolveMutexFolderActivateTargets(folderPath, config.folders, nextRules, lastSlot, accessors);
      enableRulesWithMutex(config.mutexFolders, nextRules, pick.rules.length ? pick.rules : [nextTargets[0]], {
        ...accessors,
        mutexLastKey: RW_MUTEX_LAST_KEY,
      });
    } else if (wantEnabled) {
      enableRulesWithMutex(config.mutexFolders, nextRules, nextTargets, {
        ...accessors,
        mutexLastKey: RW_MUTEX_LAST_KEY,
      });
    } else {
      if (isMutex) {
        mutexLastStore.rememberActive(RW_MUTEX_LAST_KEY, [folderPath], nextRules, accessors);
      }
      nextTargets.forEach((r) => {
        r.enabled = false;
      });
    }
    rules = nextRules;
    const ok = await persistRules(nextRules);
    if (!ok) {
      rules = prev;
      return;
    }
    const count = wantEnabled && isMutex ? nextTargets.filter((r) => r.enabled !== false).length : nextTargets.length;
    toast(t(wantEnabled ? 'rl.enabled_folder_n' : 'rl.disabled_folder_n', { name: folderPath, n: count }));
  }

  async function handleNewFolder(parentPath = ''): Promise<void> {
    const name = await nameDialog({
      title: parentPath ? t('rl.new_subfolder') : t('rl.new_folder'),
      placeholder: t('rl.new_folder'),
    });
    if (!name) return;
    const res = addFolder(config.folders, parentPath, name);
    if (!res.ok) {
      toast(t((res.errKey ?? 'rl.folder_exists') as I18nKey));
      return;
    }
    config = { ...config, folders: res.folders };
    const nextOpen = new SvelteSet(openFolders);
    if (parentPath) nextOpen.add(parentPath);
    if (res.path) nextOpen.add(res.path);
    openFolders = nextOpen;
    await persistConfig();
    toast(t('rl.folder_created', { name: res.path ?? name }));
  }

  async function handleRenameFolder(path: string): Promise<void> {
    const nextName = await nameDialog({
      title: t('rl.rename_folder'),
      initialValue: base(path),
    });
    if (!nextName) return;
    const nextRules = rules.map(cloneRule);
    const nextOpen = new Set(openFolders);
    const nextSelF = new Set(selectedFolders);
    const res = renameFolder(config.folders, nextRules, path, nextName, {
      openSet: nextOpen,
      selSet: nextSelF,
      mutexFolders: config.mutexFolders,
      mutexLastKey: RW_MUTEX_LAST_KEY,
    });
    if (!res.ok) {
      toast(t((res.errKey ?? 'rl.folder_exists') as I18nKey));
      return;
    }
    if (res.newPath === path) return;
    config = {
      ...config,
      folders: res.folders,
      mutexFolders: res.mutexFolders ?? config.mutexFolders,
    };
    rules = nextRules;
    openFolders = nextOpen;
    selectedFolders = nextSelF;
    await persistConfig();
    await persistRules(nextRules);
    toast(t('rl.renamed_to', { name: res.newPath ?? nextName }));
  }

  async function handleToggleMutex(path: string): Promise<void> {
    const fp = norm(path);
    if (!fp) return;
    const prevMutex = [...config.mutexFolders];
    const prevRules = rules.map(cloneRule);
    const nextRules = rules.map(cloneRule);
    const turningOn = !prevMutex.includes(fp);
    const nextMutex = turningOn ? [...prevMutex, fp] : prevMutex.filter((f) => f !== fp);
    let disabledCount = 0;
    let keptName = '';

    if (turningOn) {
      const res = enforceMutexRules(nextMutex, nextRules, accessors);
      disabledCount = res.disabled.length;
      const kept = res.keptByFolder.get(fp);
      if (kept?.rule) keptName = kept.rule.name || t('rl.unnamed');
      mutexLastStore.rememberActive(RW_MUTEX_LAST_KEY, [fp], nextRules, accessors);
    }

    config = { ...config, mutexFolders: nextMutex };
    rules = nextRules;
    const okCfg = await persistConfig();
    const okRules = disabledCount > 0 ? await persistRules(nextRules) : true;
    if (!okCfg || !okRules) {
      config = { ...config, mutexFolders: prevMutex };
      rules = prevRules;
      return;
    }
    if (turningOn) {
      toast(
        disabledCount > 0
          ? t('rl.mutex_enabled_kept', { name: keptName || fp, n: disabledCount })
          : t('rl.mutex_enabled', { name: fp }),
      );
    } else {
      toast(t('rl.mutex_disabled', { name: fp }));
    }
  }

  async function handleMoveFolderDir(path: string, dir: -1 | 1): Promise<void> {
    const res = reorderSiblingFolder(config.folders, path, dir);
    if (!res.ok) {
      if (res.errKey) toast(t(res.errKey as I18nKey));
      return;
    }
    config = { ...config, folders: res.folders };
    await persistConfig();
  }

  async function handleRenameRule(rule: RewriteRule): Promise<void> {
    const nextName = await nameDialog({
      title: t('rl.rename_rule'),
      initialValue: rule.name ?? '',
    });
    if (!nextName) return;
    const nextRules = rules.map((r) => (r.id === rule.id ? { ...r, name: nextName } : r));
    rules = nextRules;
    await persistRules(nextRules);
  }

  async function handleDuplicateRule(rule: RewriteRule): Promise<void> {
    const cp = cloneRule(rule);
    cp.id = createRuleId();
    cp.name = `${rule.name || t('rl.rule_word')}${t('rl.copy_suffix')}`;
    const nextRules = [...rules, cp];
    rules = nextRules;
    await persistRules(nextRules);
    toast(t('rl.duplicated'));
  }

  async function handleMoveRuleDir(rule: RewriteRule, dir: -1 | 1): Promise<void> {
    const nextRules = moveRuleStep(rules, config.folders, rule.id, dir);
    rules = nextRules;
    await persistRules(nextRules);
  }

  async function handleDeleteSelection(ruleIds: string[], folders: string[]): Promise<void> {
    if (ruleIds.length === 0 && folders.length === 0) return;
    let text = '';
    if (folders.length === 1 && ruleIds.length === 0) {
      const f = folders[0];
      const sum = deleteFolderSummary(config.folders, rules, f, accessors.getFolder);
      if (sum.subFolderCount > 0 && sum.ruleCount > 0) {
        text = t('rl.del_folder_tree', { name: f, folders: sum.subFolderCount, rules: sum.ruleCount });
      } else if (sum.subFolderCount > 0) {
        text = t('rl.del_folder_subfolders', { name: f, folders: sum.subFolderCount });
      } else if (sum.ruleCount > 0) {
        text = t('rl.del_folder_rules', { name: f, n: sum.ruleCount });
      } else {
        text = t('rl.del_folder', { name: f });
      }
    } else if (folders.length === 0 && ruleIds.length === 1) {
      const one = rules.find((r) => r.id === ruleIds[0]);
      text = t('rl.del_one_confirm', { name: one?.name || t('rl.unnamed') });
    } else if (folders.length === 0) {
      text = t('rl.del_n_confirm', { n: ruleIds.length });
    } else {
      const parts: string[] = [];
      if (folders.length) parts.push(t('rl.n_folders', { n: folders.length }));
      if (ruleIds.length) parts.push(t('rl.n_rules', { n: ruleIds.length }));
      text = t('rl.del_selected_confirm', { items: parts.join(t('rl.and_join')) });
    }
    const ok = await confirmDialog({
      text,
      okText: t('common.delete'),
      cancelText: t('common.cancel'),
      okVariant: 'danger',
    });
    if (!ok) return;

    const nextOpen = new Set(openFolders);
    const nextSelF = new Set(selectedFolders);
    const res = deleteSelection(config.folders, rules, folders, ruleIds, {
      ...accessors,
      openSet: nextOpen,
      selSet: nextSelF,
      mutexFolders: config.mutexFolders,
      mutexLastKey: RW_MUTEX_LAST_KEY,
    });
    config = {
      ...config,
      folders: res.folders,
      mutexFolders: res.mutexFolders ?? config.mutexFolders,
    };
    rules = res.rules;
    openFolders = nextOpen;
    selectedFolders = new Set();
    selectedRuleIds = new Set();
    if (folders.length > 0) await persistConfig();
    await persistRules(res.rules);
    toast(t('rl.deleted_n_rules', { n: ruleIds.length || folders.length }));
  }

  async function handleDropRules(ids: string[], destFolder: string, ref: RuleDropRef): Promise<void> {
    const dest = norm(destFolder);
    const dropOpts = ref
      ? ref.pos === 'before'
        ? { ...accessors, insertBeforeId: ref.refId }
        : { ...accessors, insertAfterId: ref.refId }
      : accessors;
    const mRes = moveRules(rules, ids, dest, dropOpts);
    const nextRules = mRes.rules.map(cloneRule);
    const movedTargets = nextRules.filter((r) => ids.includes(r.id));
    let autoDisCount = 0;
    if (dest && movedTargets.length > 0) {
      const fRes = filterIncomingToMutex(config.mutexFolders, nextRules, movedTargets, dest, accessors);
      autoDisCount = fRes.autoDisabled.length;
    }
    if (dest) {
      const nextOpen = new SvelteSet(openFolders);
      ancestors(dest).forEach((a) => nextOpen.add(a));
      nextOpen.add(dest);
      openFolders = nextOpen;
    }
    rules = nextRules;
    await persistRules(nextRules);
    if (autoDisCount > 0) {
      toast(t('rl.mutex_move_disabled', { n: autoDisCount, dest: dest || t('rl.root_dir') }));
    }
  }

  async function handleDropFolder(srcFolder: string, destParent: string, ref: FolderDropRef): Promise<void> {
    const nextRules = rules.map(cloneRule);
    const nextOpen = new Set(openFolders);
    const nextSelF = new Set(selectedFolders);
    const res = moveFolder(config.folders, nextRules, srcFolder, destParent, {
      ...(ref ?? {}),
      openSet: nextOpen,
      selSet: nextSelF,
      mutexFolders: config.mutexFolders,
      mutexLastKey: RW_MUTEX_LAST_KEY,
    });
    if (!res.ok) {
      if (res.errKey) toast(t(res.errKey as I18nKey));
      return;
    }
    config = {
      ...config,
      folders: res.folders,
      mutexFolders: res.mutexFolders ?? config.mutexFolders,
    };
    if (res.newPath !== srcFolder && destParent) {
      enforceMutexRules(config.mutexFolders, nextRules, accessors);
    }
    rules = nextRules;
    openFolders = nextOpen;
    selectedFolders = nextSelF;
    await persistConfig();
    await persistRules(nextRules);
  }

  async function handleExport(): Promise<void> {
    const selF = Array.from(selectedFolders);
    const selR = Array.from(selectedRuleIds);
    const payload = buildRewriteExportPayload({
      enabled: config.enabled,
      folders: config.folders,
      mutexFolders: config.mutexFolders,
      rules,
      selectedFolders: selF,
      selectedRuleIds: selR,
    });
    const name = selF.length === 1 && selR.length === 0 ? base(selF[0]) : 'qing-rewrite';
    await downloadRulesJson(`${name}.config`, payload);
  }

  async function handleImport(): Promise<void> {
    const file = await pickJsonFile('.config,.json,application/json');
    if (!file) return;
    const parsed = await readJsonFile(file);
    if (!parsed.ok) {
      toast(t('rl.invalid_json_file'));
      return;
    }
    const plan = planRewriteImport({
      raw: parsed.data,
      existingFolders: config.folders,
      existingMutexFolders: config.mutexFolders,
      existingRules: rules,
    });
    if (!plan.ok) {
      toast(t('rw.no_rules_in_file'));
      return;
    }
    config = {
      ...config,
      folders: plan.folders,
      mutexFolders: plan.mutexFolders,
    };
    rules = plan.rules;
    if (plan.addedFolders.length > 0) {
      const nextOpen = new SvelteSet(openFolders);
      plan.addedFolders.forEach((f) => nextOpen.add(f));
      openFolders = nextOpen;
    }
    await persistConfig();
    await persistRules(plan.rules);
    toast(t('rl.imported_n_rules', { n: plan.addedCount }));
  }

  function handleEditRule(rule: RewriteRule): void {
    if (onEdit) {
      onEdit(rule);
      return;
    }
    void shellOpen.rewriteEdit(rule.id);
  }

  function handleNewRule(folder = ''): void {
    if (onNew) {
      onNew(folder, null);
      return;
    }
    void shellOpen.rewriteEdit('');
  }

  function handlePopout(): void {
    if (onPopout) {
      onPopout();
      return;
    }
    void shellOpen.rewrite();
  }

  const enabledTotal = $derived(rules.filter((r) => r.enabled !== false).length);
</script>

{#snippet listContent()}
  <div class="rw-list-pane" data-testid="rw-list-pane">
    <RuleManagerToolbar
      title={t('rewrite.list_title')}
      masterEnabled={config.enabled}
      masterTip={t('rewrite.enable_label')}
      bind:searchQuery
      searchPlaceholder={t('rules.toolbar.search_ph')}
      newLabel={t('rules.toolbar.new')}
      testIdPrefix="rw"
      onToggleMaster={(next) => void handleToggleMaster(next)}
      onNew={() => handleNewRule('')}
      onNewFolder={() => void handleNewFolder('')}
      onImport={() => void handleImport()}
      onExport={() => void handleExport()}
      onHelp={onHelp}
    />

    <div class="rw-list-table-wrap">
      <FolderRuleTable
        folders={config.folders}
        rules={rules}
        {openFolders}
        mutexFolders={config.mutexFolders}
        {selectedRuleIds}
        {selectedFolders}
        {touchedRuleIds}
        masterEnabled={config.enabled}
        {searchQuery}
        nameHeader={t('col.name')}
        emptyText={t('rewrite.empty_list')}
        {trailingColumns}
        testIdPrefix="rw"
        getId={(r) => r.id}
        getName={(r) => r.name || t('rewrite.unnamed')}
        getFolder={(r) => resolveRuleFolder(r, config.folders)}
        isEnabled={(r) => r.enabled !== false}
        matchRule={(r, q) => ruleMatchesSearch(r, q)}
        onToggleOpenFolder={handleToggleOpenFolder}
        onToggleFolderEnabled={(fp, on) => void handleToggleFolderEnabled(fp, on)}
        onToggleRuleEnabled={(r, on) => void handleToggleRuleEnabled(r, on)}
        onSelectionChange={(nextR, nextF) => {
          selectedRuleIds = nextR;
          selectedFolders = nextF;
        }}
        onEditRule={handleEditRule}
        onDuplicateRule={(r) => void handleDuplicateRule(r)}
        onRenameRule={(r) => void handleRenameRule(r)}
        onMoveRuleDir={(r, dir) => void handleMoveRuleDir(r, dir)}
        onNewRule={handleNewRule}
        onNewFolder={(par) => void handleNewFolder(par)}
        onRenameFolder={(fp) => void handleRenameFolder(fp)}
        onToggleMutex={(fp) => void handleToggleMutex(fp)}
        onMoveFolderDir={(fp, dir) => void handleMoveFolderDir(fp, dir)}
        onDeleteSelection={(rIds, fPaths) => void handleDeleteSelection(rIds, fPaths)}
        onDropRules={(ids, dest, ref) => void handleDropRules(ids, dest, ref)}
        onDropFolder={(src, destParent, ref) => void handleDropFolder(src, destParent, ref)}
        onImport={() => void handleImport()}
        onExport={() => void handleExport()}
      >
        {#snippet trailingCells(rule: RewriteRule)}
          {@const uiType = fromApiRewriteType(rule.type)}
          <td>
            <span class="rw-list-pat" data-tip={rule.filter || rule.urlPattern || rule.redirectTo || ''}>
              {#if rule.filter}
                <span>{rule.filter}</span>
              {:else}
                {#if rule.method && rule.method !== 'ANY'}
                  <span class="rw-list-method">{rule.method}</span>
                {/if}
                <span>{rule.urlPattern || t('rw.any_url')}</span>
              {/if}
            </span>
          </td>
          <td>
            <span class="rw-list-bhv">
              <RuleStatusPill
                label={t(ruleTypeLabelKey(uiType))}
                tone={uiType === 'redirect' ? 'tertiary' : uiType.includes('req') ? 'primary' : 'neutral'}
              />
              {#if uiType === 'replace-resp' && rule.directResponse}
                <RuleStatusPill
                  label={t('rw.direct_tag')}
                  tone="warning"
                  tip={t(rule.directSendUpstream === false ? 'rw.direct_local_tip' : 'rw.direct_up_tip')}
                />
              {/if}
            </span>
          </td>
        {/snippet}
      </FolderRuleTable>
    </div>

    <AiIndepStrip
      feature="rewrite"
      {refreshKey}
      testId="rw-ai-indep-strip"
      onTouchedLoaded={(ids) => { touchedRuleIds = new Set(ids); }}
    />

    <footer class="rw-list-footer" data-testid="rw-list-footer">
      <div class="rw-list-footer-group">
        <span>{enabledTotal} / {rules.length}</span>
        {#if !config.enabled}
          <RuleStatusPill label={t('rw.master_off')} tone="warning" />
        {/if}
      </div>
      <div class="rw-list-footer-group">
        <span><kbd class="rw-kbd">Space</kbd> {t('rl.enable')}</span>
        <span><kbd class="rw-kbd">Ctrl+I</kbd> {t('rules.toolbar.import')}</span>
        <span><kbd class="rw-kbd">Ctrl+Shift+E</kbd> {t('rules.toolbar.export')}</span>
        {#if mode === 'modal'}
          <button
            type="button"
            class="rm-btn rm-btn-icon rm-btn-ghost"
            aria-label={t('fa.open_new_win')}
            data-tip={t('fa.open_new_win')}
            data-testid="rw-list-popout"
            onclick={handlePopout}
          >
            <Icon name="ic_action_expand" size={13} />
          </button>
        {/if}
      </div>
    </footer>
  </div>
{/snippet}

{#if mode === 'window'}
  {@render listContent()}
{:else}
  <ModalShell
    bind:open
    tier="rule-list"
    title={t('rewrite.list_title')}
    testId="rw-list-modal"
    onPopout={handlePopout}
    onClose={() => onClose?.()}
  >
    {@render listContent()}
  </ModalShell>
{/if}
