<script lang="ts">
  import { t } from '../../lib/i18n.svelte';
  import { shellOpen } from '../../lib/shell';
  import { confirmDialog, nameDialog } from '../../lib/ui/dialog-service';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import { defineSignal, jsonCodec } from '../../lib/xwin';
  import {
    AiIndepStrip,
    FolderRuleTable,
    RuleManagerToolbar,
    RuleStatusPill,
    addFolder,
    ancestors,
    base,
    bindRuleIoShortcuts,
    deleteFolderSummary,
    deleteSelection,
    downloadRulesJson,
    isSameOrDescendant,
    moveFolder,
    moveRules,
    norm,
    pickJsonFile,
    readJsonFile,
    renameFolder,
    reorderSiblingFolder,
    type FolderDropRef,
    type RuleDropRef,
    type TrailingColumn,
  } from '../rules';
  import '../rules/rules.css';
  import MirrorEditorModal from './MirrorEditorModal.svelte';
  import {
    buildMirrorExportPayload,
    loadMirrorState,
    mirrorMatchRule,
    mirrorRuleFolderOf,
    newMirrorId,
    parseMirrorPrefill,
    planMirrorImport,
    saveMirrorPatch,
    uniqueRuleName,
    type MirrorRule,
  } from './mirror-api';

  interface Props {
    mode?: 'modal' | 'window';
    open?: boolean;
    prefill?: Record<string, unknown> | null;
    onClose?: () => void;
  }

  let { mode = 'modal', open = $bindable(false), prefill = null, onClose }: Props = $props();

  const prefillSignal = defineSignal<Record<string, unknown> | null>(
    'qing.prefill',
    jsonCodec<Record<string, unknown> | null>(null),
  );

  let masterEnabled = $state(false);
  let folders = $state<string[]>([]);
  let rules = $state<MirrorRule[]>([]);
  let openFolders = $state(new Set<string>());
  let selectedRuleIds = $state(new Set<string>());
  let selectedFolders = $state(new Set<string>());
  let touchedRuleIds = $state(new Set<string>());
  let searchQuery = $state('');
  let loaded = $state(false);
  let aiRefreshKey = $state(0);

  let editorOpen = $state(false);
  let editingRule = $state<MirrorRule | null>(null);
  let editorDefaultFolder = $state('');
  let editorInitialFilter = $state('');

  const trailingColumns = $derived<TrailingColumn[]>([
    { id: 'filter', label: t('col.cond'), width: '28%' },
    { id: 'target', label: t('mr.col_target'), width: '28%' },
    { id: 'status', label: t('col.status'), width: '96px', align: 'center' },
  ]);

  function getFolderOf(rule: MirrorRule): string {
    return mirrorRuleFolderOf(rule, folders);
  }

  async function loadAll(initOpenFolders = false): Promise<boolean> {
    try {
      const snap = await loadMirrorState();
      masterEnabled = snap.config.mirrorEnabled;
      folders = snap.config.mirrorFolders;
      rules = snap.rules;
      if (initOpenFolders) {
        openFolders = new Set(folders);
      }
      loaded = true;
      aiRefreshKey += 1;
      return true;
    } catch (err) {
      toastError(t('mr.load_fail', { msg: err instanceof Error ? err.message : String(err) }), err);
      return false;
    }
  }

  async function commitPatch(
    patch: Parameters<typeof saveMirrorPatch>[0],
    okMsg?: string,
  ): Promise<boolean> {
    try {
      const snap = await saveMirrorPatch(patch);
      masterEnabled = snap.config.mirrorEnabled;
      folders = snap.config.mirrorFolders;
      rules = snap.rules;
      aiRefreshKey += 1;
      if (okMsg) toast(okMsg);
      return true;
    } catch (err) {
      toastError(t('common.save_failed', { msg: err instanceof Error ? err.message : String(err) }), err);
      await loadAll(false);
      return false;
    }
  }

  function openCreateEditor(folder = '', initialFilter = ''): void {
    editingRule = null;
    editorDefaultFolder = folder;
    editorInitialFilter = initialFilter;
    editorOpen = true;
  }

  function openEditEditor(rule: MirrorRule): void {
    editingRule = rule;
    editorDefaultFolder = '';
    editorInitialFilter = '';
    editorOpen = true;
  }

  function consumePrefill(raw: unknown): void {
    const val = parseMirrorPrefill(raw);
    if (!val) return;
    prefillSignal.set(null);
    openCreateEditor('', val);
  }

  let lastMirrorPrefillKey = '';

  $effect(() => {
    const active = mode === 'window' || open;
    if (!active) return;
    void loadAll(!loaded).then(() => {
      consumePrefill(prefillSignal.get());
    });
    const unsub = prefillSignal.subscribe((payload) => {
      consumePrefill(payload);
    });
    const offIo = bindRuleIoShortcuts(window, {
      onImport: () => void handleImport(),
      onExport: () => void handleExport(),
    });
    return () => {
      unsub();
      offIo();
    };
  });

  $effect(() => {
    const active = mode === 'window' || open;
    if (!active || !prefill) return;
    const key = `${String(prefill.kind ?? '')}:${String(prefill.ts ?? '')}:${String(prefill.value ?? '')}`;
    if (key === lastMirrorPrefillKey) return;
    lastMirrorPrefillKey = key;
    if (loaded) consumePrefill(prefill);
    else void loadAll(!loaded).then(() => consumePrefill(prefill));
  });

  function handleEditorSaved(saved: MirrorRule): void {
    const idx = rules.findIndex((r) => r.id === saved.id);
    if (idx >= 0) {
      rules = rules.map((r) => (r.id === saved.id ? saved : r));
    } else {
      rules = [...rules, saved];
    }
    if (saved.folder) {
      openFolders = new Set([...openFolders, ...ancestors(saved.folder), saved.folder]);
    }
    aiRefreshKey += 1;
  }

  async function handleToggleMaster(next: boolean): Promise<void> {
    masterEnabled = next;
    await commitPatch(
      { config: { mirrorEnabled: next } },
      `${t('fl.itc_mirror')} ${next ? t('mr.enabled') : t('mr.disabled')}`,
    );
  }

  function handleToggleOpenFolder(path: string): void {
    openFolders = openFolders.has(path)
      ? new Set(Array.from(openFolders).filter((p) => p !== path))
      : new Set([...openFolders, path]);
  }

  async function handleToggleRuleEnabled(rule: MirrorRule, wantEnabled: boolean): Promise<void> {
    const nextRules = rules.map((r) => (r.id === rule.id ? { ...r, enabled: wantEnabled } : r));
    rules = nextRules;
    const label = rule.name || t('rl.unnamed');
    await commitPatch(
      { rules: nextRules },
      wantEnabled ? t('mr.enabled_named', { name: label }) : t('mr.disabled_named', { name: label }),
    );
  }

  async function handleToggleFolderEnabled(path: string, wantEnabled: boolean): Promise<void> {
    const targets = rules.filter((r) => isSameOrDescendant(getFolderOf(r), path));
    if (targets.length === 0) {
      toast(t('rl.folder_no_rules'));
      return;
    }
    const idSet = new Set(targets.map((r) => r.id));
    const nextRules = rules.map((r) => (idSet.has(r.id) ? { ...r, enabled: wantEnabled } : r));
    rules = nextRules;
    await commitPatch(
      { rules: nextRules },
      t(wantEnabled ? 'rl.enabled_folder_n' : 'rl.disabled_folder_n', {
        name: path,
        n: targets.length,
      }),
    );
  }

  async function handleDuplicateRule(rule: MirrorRule): Promise<void> {
    const copy: MirrorRule = {
      ...rule,
      id: newMirrorId(),
      name: `${rule.name || t('fc.unnamed')} ${t('rl.copy_suffix')}`.trim(),
      certCN: 'preserve',
    };
    const idx = rules.findIndex((r) => r.id === rule.id);
    const nextRules = [...rules];
    nextRules.splice(idx >= 0 ? idx + 1 : nextRules.length, 0, copy);
    rules = nextRules;
    await commitPatch({ rules: nextRules }, t('rl.duplicated'));
  }

  async function handleRenameRule(rule: MirrorRule): Promise<void> {
    const nextName = await nameDialog({
      title: t('rl.rename_rule'),
      initialValue: rule.name,
      allowEmpty: true,
    });
    if (nextName === null || nextName === rule.name) return;
    const nextRules = rules.map((r) => (r.id === rule.id ? { ...r, name: nextName } : r));
    rules = nextRules;
    await commitPatch({ rules: nextRules }, t('mr.saved_changes'));
  }

  async function handleMoveRuleDir(rule: MirrorRule, dir: -1 | 1): Promise<void> {
    const i = rules.findIndex((r) => r.id === rule.id);
    if (i < 0) return;
    const f = getFolderOf(rules[i]);
    let j = i + dir;
    while (j >= 0 && j < rules.length && getFolderOf(rules[j]) !== f) j += dir;
    if (j < 0 || j >= rules.length) return;
    const nextRules = [...rules];
    const tmp = nextRules[i];
    nextRules[i] = nextRules[j];
    nextRules[j] = tmp;
    rules = nextRules;
    await commitPatch({ rules: nextRules });
  }

  async function handleNewFolder(parentPath = ''): Promise<void> {
    const par = norm(parentPath);
    const input = await nameDialog({
      title: par ? t('rl.new_subfolder') : t('rl.new_folder'),
      initialValue: '',
      allowEmpty: false,
    });
    if (!input) return;
    const res = addFolder(folders, par, input);
    if (!res.ok) {
      if (res.errKey) toast(t(res.errKey as 'rl.folder_exists'));
      return;
    }
    openFolders = new Set([...openFolders, ...(par ? [par] : []), res.path]);
    folders = res.folders;
    await commitPatch(
      { config: { mirrorFolders: res.folders } },
      t('rl.folder_created', { name: res.path }),
    );
  }

  async function handleRenameFolder(path: string): Promise<void> {
    const input = await nameDialog({
      title: t('rl.rename_folder'),
      initialValue: base(path),
      allowEmpty: false,
    });
    if (!input) return;
    const cloned = rules.map((r) => ({ ...r }));
    const openSet = new Set(openFolders);
    const selSet = new Set(selectedFolders);
    const res = renameFolder(folders, cloned, path, input, { openSet, selSet });
    if (!res.ok) {
      if (res.errKey) toast(t(res.errKey as 'rl.folder_exists'));
      return;
    }
    if (res.newPath === path) return;
    openFolders = openSet;
    selectedFolders = selSet;
    folders = res.folders;
    rules = cloned;
    await commitPatch(
      { config: { mirrorFolders: res.folders }, rules: cloned },
      t('rl.renamed_to', { name: res.newPath }),
    );
  }

  async function handleMoveFolderDir(path: string, dir: -1 | 1): Promise<void> {
    const res = reorderSiblingFolder(folders, path, dir);
    if (!res.ok) {
      if (res.errKey) toast(t(res.errKey as 'rl.already_first_folder'));
      return;
    }
    folders = res.folders;
    await commitPatch({ config: { mirrorFolders: res.folders } });
  }

  async function handleDeleteSelection(ruleIds: string[], folderPaths: string[]): Promise<void> {
    const uniqRules = Array.from(new Set(ruleIds));
    const uniqFolders = Array.from(new Set(folderPaths));
    if (uniqRules.length === 0 && uniqFolders.length === 0) return;

    let text = '';
    if (uniqFolders.length === 1 && uniqRules.length === 0) {
      const f = uniqFolders[0];
      const sum = deleteFolderSummary(folders, rules, f, getFolderOf);
      if (sum.subFolderCount > 0 && sum.ruleCount > 0) {
        text = t('rl.del_folder_tree', {
          name: f,
          folders: sum.subFolderCount,
          rules: sum.ruleCount,
        });
      } else if (sum.subFolderCount > 0) {
        text = t('rl.del_folder_subfolders', { name: f, folders: sum.subFolderCount });
      } else if (sum.ruleCount > 0) {
        text = t('rl.del_folder_rules', { name: f, n: sum.ruleCount });
      } else {
        text = t('rl.del_folder', { name: f });
      }
    } else if (uniqFolders.length === 0 && uniqRules.length === 1) {
      const r = rules.find((x) => x.id === uniqRules[0]);
      text = t('rl.del_one_confirm', { name: r?.name || t('rl.unnamed') });
    } else if (uniqFolders.length === 0) {
      text = t('rl.del_n_confirm', { n: uniqRules.length });
    } else {
      const parts = [
        t('rl.n_folders', { n: uniqFolders.length }),
        t('rl.n_rules', { n: uniqRules.length }),
      ];
      text = t('rl.del_selected_confirm', { items: parts.join(` ${t('rl.and_join')} `) });
    }

    const ok = await confirmDialog({
      text,
      okText: t('common.delete'),
      cancelText: t('common.cancel'),
      okVariant: 'danger',
    });
    if (!ok) return;

    const openSet = new Set(openFolders);
    const selSet = new Set(selectedFolders);
    const res = deleteSelection(folders, rules, uniqFolders, uniqRules, {
      getFolder: getFolderOf,
      openSet,
      selSet,
    });
    openFolders = openSet;
    selectedFolders = selSet;
    selectedRuleIds = new Set(Array.from(selectedRuleIds).filter((id) => !uniqRules.includes(id)));
    folders = res.folders;
    rules = res.rules;
    const msg =
      uniqFolders.length === 1 && uniqRules.length === 0
        ? t('rl.folder_deleted', { name: uniqFolders[0] })
        : t('rl.deleted_n_rules', { n: uniqRules.length });
    await commitPatch({ config: { mirrorFolders: res.folders }, rules: res.rules }, msg);
  }

  async function handleDropRules(ids: string[], destFolder: string, ref: RuleDropRef): Promise<void> {
    const dest = norm(destFolder);
    const rOpts = ref?.refId
      ? ref.pos === 'before'
        ? { insertBeforeId: ref.refId }
        : { insertAfterId: ref.refId }
      : undefined;
    const res = moveRules(rules, ids, dest, rOpts);
    if (dest) {
      openFolders = new Set([...openFolders, ...ancestors(dest), dest]);
    }
    rules = res.rules;
    const msg = dest ? t('rl.moved_to', { dest }) : t('rl.moved_root');
    await commitPatch({ rules: res.rules }, msg);
  }

  async function handleDropFolder(
    srcFolder: string,
    destParent: string,
    ref: FolderDropRef,
  ): Promise<void> {
    const cloned = rules.map((r) => ({ ...r }));
    const openSet = new Set(openFolders);
    const selSet = new Set(selectedFolders);
    const res = moveFolder(folders, cloned, srcFolder, destParent, {
      ...(ref ?? {}),
      openSet,
      selSet,
    });
    if (!res.ok) {
      if (res.errKey) toast(t(res.errKey as 'rl.move_self_descendant'));
      return;
    }
    openFolders = openSet;
    selectedFolders = selSet;
    folders = res.folders;
    rules = cloned;
    const msg =
      res.newPath !== srcFolder
        ? destParent
          ? t('rl.moved_to', { dest: destParent })
          : t('rl.moved_root')
        : undefined;
    await commitPatch({ config: { mirrorFolders: res.folders }, rules: cloned }, msg);
  }

  async function handleImport(): Promise<void> {
    const file = await pickJsonFile('.json,.config,application/json');
    if (!file) return;
    const parsed = await readJsonFile(file);
    if (!parsed.ok) {
      toast(t('rl.invalid_json_file'));
      return;
    }
    const plan = planMirrorImport(parsed.data, folders, rules);
    if (plan.rulesToAdd.length === 0) {
      toast(t('mr.no_import_filter'));
      return;
    }
    openFolders = new Set([
      ...openFolders,
      ...plan.addedFolderNames,
      ...plan.rulesToAdd.map((r) => r.folder).filter(Boolean),
    ]);
    const nextRules = [...rules, ...plan.rulesToAdd];
    folders = plan.folders;
    rules = nextRules;
    await commitPatch(
      { config: { mirrorFolders: plan.folders }, rules: nextRules },
      t('mr.imported_n', { n: plan.rulesToAdd.length }),
    );
  }

  async function handleExport(): Promise<void> {
    if (rules.length === 0 && folders.length === 0) {
      toast(t('mr.no_export_rules'));
      return;
    }
    const payload = buildMirrorExportPayload(folders, rules);
    await downloadRulesJson('qing-mirror-rules.json', payload);
  }

  function handleHelp(): void {
    toast(t('mr.desc_mirror'));
  }

  function handlePopout(): void {
    void shellOpen.mirror({
      onUnavailable: () => toast(t('mr.no_mirror_win')),
    });
  }

  // Re-export helper reference so TS keeps import clean when used in templates
  void uniqueRuleName;
</script>

{#snippet mirrorManagerContent()}
  <div class="rm-shell" data-testid="mirror-list-shell">
    <RuleManagerToolbar
      title={t('fl.itc_mirror')}
      {masterEnabled}
      masterTip={`${t('fl.itc_mirror')} ${masterEnabled ? t('mr.enabled') : t('mr.disabled')}`}
      bind:searchQuery
      testIdPrefix="mirror"
      onToggleMaster={(next) => void handleToggleMaster(next)}
      onNew={() => openCreateEditor('')}
      onNewFolder={() => void handleNewFolder('')}
      onImport={() => void handleImport()}
      onExport={() => void handleExport()}
      onHelp={handleHelp}
    />

    <FolderRuleTable
      {folders}
      {rules}
      {openFolders}
      {selectedRuleIds}
      {selectedFolders}
      {touchedRuleIds}
      {masterEnabled}
      {searchQuery}
      nameHeader={t('col.name')}
      emptyText={t('mr.empty_mirror')}
      {trailingColumns}
      testIdPrefix="mirror"
      getId={(r) => r.id}
      getName={(r) => r.name || t('fc.unnamed')}
      getFolder={(r) => getFolderOf(r)}
      isEnabled={(r) => r.enabled}
      matchRule={mirrorMatchRule}
      onToggleOpenFolder={handleToggleOpenFolder}
      onToggleFolderEnabled={(path, want) => void handleToggleFolderEnabled(path, want)}
      onToggleRuleEnabled={(rule, want) => void handleToggleRuleEnabled(rule, want)}
      onSelectionChange={(rIds, fPaths) => {
        selectedRuleIds = rIds;
        selectedFolders = fPaths;
      }}
      onEditRule={openEditEditor}
      onDuplicateRule={(rule) => void handleDuplicateRule(rule)}
      onRenameRule={(rule) => void handleRenameRule(rule)}
      onMoveRuleDir={(rule, dir) => void handleMoveRuleDir(rule, dir)}
      onNewRule={(folder) => openCreateEditor(folder)}
      onNewFolder={(parentPath) => void handleNewFolder(parentPath)}
      onRenameFolder={(path) => void handleRenameFolder(path)}
      onMoveFolderDir={(path, dir) => void handleMoveFolderDir(path, dir)}
      onDeleteSelection={(rIds, fPaths) => void handleDeleteSelection(rIds, fPaths)}
      onDropRules={(ids, dest, ref) => void handleDropRules(ids, dest, ref)}
      onDropFolder={(src, dest, ref) => void handleDropFolder(src, dest, ref)}
      onImport={() => void handleImport()}
      onExport={() => void handleExport()}
    >
      {#snippet trailingCells(rule: MirrorRule)}
        <td class="mr-mono-cell" data-tip={rule.filter || undefined}>{rule.filter}</td>
        <td class="mr-mono-cell" data-tip={rule.target || undefined}>
          {rule.target || t('mr.no_target')}
        </td>
        <td class="mr-status-cell">
          <RuleStatusPill
            label={rule.enabled ? t('rl.enable') : t('rl.stop')}
            tone={rule.enabled ? 'success' : 'neutral'}
            dot={rule.enabled}
            testId={`mirror-status-${rule.id}`}
          />
        </td>
      {/snippet}
    </FolderRuleTable>

    <AiIndepStrip
      feature="mirror"
      refreshKey={aiRefreshKey}
      testId="mirror-ai-indep-strip"
      onTouchedLoaded={(ids) => {
        touchedRuleIds = new Set(ids);
      }}
    />
  </div>
{/snippet}

{#if mode === 'modal'}
  <ModalShell
    bind:open
    tier="rule-list"
    width="920px"
    height="640px"
    title={t('fl.itc_mirror')}
    testId="mirror-list-modal"
    onPopout={handlePopout}
    onClose={() => onClose?.()}
  >
    {@render mirrorManagerContent()}
  </ModalShell>
{:else}
  {@render mirrorManagerContent()}
{/if}

<MirrorEditorModal
  bind:open={editorOpen}
  rule={editingRule}
  {folders}
  defaultFolder={editorDefaultFolder}
  initialFilter={editorInitialFilter}
  onSaved={handleEditorSaved}
  onDelete={(rule) => void handleDeleteSelection([rule.id], [])}
/>

<style>
  .mr-mono-cell {
    font-family: var(--wb-font-mono);
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .mr-status-cell {
    text-align: center;
  }
</style>
