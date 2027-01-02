<script lang="ts">
  import { untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { t } from '../../lib/i18n.svelte';
  import { shellOpen } from '../../lib/shell';
  import { confirmDialog, nameDialog } from '../../lib/ui/dialog-service';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import {
    addFolder,
    AiIndepStrip,
    bindRuleIoShortcuts,
    collectExport,
    deleteFolder,
    deleteFolderSummary,
    deleteSelection,
    downloadRulesJson,
    ensureAncestors,
    FolderRuleTable,
    moveFolder,
    moveRules,
    norm,
    pickJsonFile,
    readJsonFile,
    renameFolder,
    reorderSiblingFolder,
    RuleManagerToolbar,
    toggleFolderRules,
    type FolderDropRef,
    type RuleDropRef,
    type TrailingColumn,
  } from '../rules';
  import { loadBreakpoints, saveBreakpoints } from './breakpoint-api';
  import {
    buildBreakpointExportPayload,
    folderOfBreakpoint,
    formatMatchCondition,
    matchBreakpointQuery,
    moveItemWithinFolder,
    newBreakpointId,
    parseBreakpointImport,
    parseBreakpointPrefill,
    togglePhaseKeepingOne,
    type BreakpointItem,
    type BreakpointPhase,
    type BreakpointStore,
  } from './breakpoint-utils';
  import BreakpointEditorModal from './BreakpointEditorModal.svelte';
  import '../rules/rules.css';
  import './breakpoint.css';

  const BP_NEW_KEY = 'qing.bp.new';
  const PREFILL_KEY = 'qing.prefill';
  const SYNC_KEY = 'qing.sync';

  interface Props {
    open?: boolean;
    mode?: 'modal' | 'window';
    prefill?: Record<string, unknown> | null;
    onClose?: () => void;
    onPopout?: () => void;
    onOpenEditor?: (id: string, item?: BreakpointItem | null) => void;
  }

  let {
    open = $bindable(false),
    mode = 'modal',
    prefill = null,
    onClose,
    onPopout,
    onOpenEditor,
  }: Props = $props();

  let store = $state<BreakpointStore>({ enabled: false, folders: [], items: [] });
  let loaded = $state(false);
  let searchQuery = $state('');
  let openFolders = $state(new Set<string>());
  let selectedRuleIds = $state(new Set<string>());
  let selectedFolders = $state(new Set<string>());
  let touchedRuleIds = $state(new Set<string>());
  let aiRefreshKey = $state(0);

  let editorOpen = $state(false);
  let editorRuleId = $state('');
  let editorInitialItem = $state<BreakpointItem | null>(null);
  let editorPresetFolder = $state('');

  const trailingColumns = $derived<TrailingColumn[]>([
    { id: 'cond', label: t('col.cond'), align: 'left' },
    { id: 'req', label: t('col.req'), width: '68px', align: 'center' },
    { id: 'resp', label: t('col.resp'), width: '68px', align: 'center' },
  ]);

  function getFolder(item: BreakpointItem): string {
    return folderOfBreakpoint(item, store.folders);
  }

  function cloneStore(s: BreakpointStore): BreakpointStore {
    return {
      enabled: s.enabled,
      folders: s.folders.slice(),
      items: s.items.map((it) => ({ ...it })),
    };
  }

  async function refreshFromCore(): Promise<boolean> {
    try {
      const next = await loadBreakpoints();
      store = next;
      loaded = true;
      aiRefreshKey++;
      return true;
    } catch (err) {
      toastError(t('bp.save_fail_msg', { msg: err instanceof Error ? err.message : String(err) }), err);
      return false;
    }
  }

  async function persistStore(prevSnapshot?: BreakpointStore): Promise<boolean> {
    if (!loaded) {
      toast(t('bp.save_not_loaded'));
      return false;
    }
    try {
      await saveBreakpoints({
        enabled: store.enabled,
        folders: ensureAncestors(store.folders),
        items: store.items,
      });
      try {
        localStorage.setItem(SYNC_KEY, JSON.stringify({ domain: 'breakpoint', ts: Date.now() }));
      } catch {
        /* ignore storage errors */
      }
      aiRefreshKey++;
      return true;
    } catch (err) {
      if (prevSnapshot) {
        store = prevSnapshot;
        toast(t('bp.unsaved_reverted'));
      } else {
        toastError(
          t('bp.save_fail_msg', { msg: err instanceof Error ? err.message : String(err) }),
          err,
        );
      }
      return false;
    }
  }

  function consumeNewAndPrefillSignals(): void {
    try {
      const nv = localStorage.getItem(BP_NEW_KEY);
      if (nv && Date.now() - Number(nv) < 5000) {
        localStorage.removeItem(BP_NEW_KEY);
        openEditorFor('');
        return;
      }
      const pre = parseBreakpointPrefill(localStorage.getItem(PREFILL_KEY));
      if (pre) {
        openEditorFor('');
      }
    } catch {
      /* ignore storage errors */
    }
  }

  let lastBpPrefillKey = '';

  $effect(() => {
    const active = mode === 'window' || open;
    if (!active) return;
    untrack(() => {
      void refreshFromCore().then((ok) => {
        if (ok) {
          consumeNewAndPrefillSignals();
        }
      });
    });
  });

  $effect(() => {
    const active = mode === 'window' || open;
    if (!active || !prefill) return;
    const key = `${String(prefill.kind ?? '')}:${String(prefill.ts ?? '')}:${String(prefill.value ?? '')}`;
    if (key === lastBpPrefillKey) return;
    lastBpPrefillKey = key;
    const pre = parseBreakpointPrefill(JSON.stringify(prefill));
    if (pre) {
      openEditorFor('');
    }
  });

  $effect(() => {
    const active = mode === 'window' || open;
    if (!active) return;
    const unbindIo = bindRuleIoShortcuts(window, {
      onImport: () => void handleImport(),
      onExport: () => void handleExport(),
    });
    const onStorage = (e: StorageEvent): void => {
      if (e.key === SYNC_KEY) {
        void refreshFromCore();
      } else if (e.key === PREFILL_KEY || e.key === BP_NEW_KEY) {
        consumeNewAndPrefillSignals();
      }
    };
    const onFocus = (): void => {
      if (mode === 'window') {
        void refreshFromCore();
        consumeNewAndPrefillSignals();
      }
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', onFocus);
    return () => {
      unbindIo();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', onFocus);
    };
  });

  function openEditorFor(id: string, folderHint = ''): void {
    const item = id ? store.items.find((it) => it.id === id) ?? null : null;
    if (onOpenEditor) {
      onOpenEditor(id, item);
      return;
    }
    if (mode === 'window') {
      void shellOpen.breakpointEdit(id || undefined).then((res) => {
        if (!res.opened) {
          editorRuleId = id;
          editorInitialItem = item;
          editorPresetFolder = folderHint;
          editorOpen = true;
        }
      });
      return;
    }
    editorRuleId = id;
    editorInitialItem = item;
    editorPresetFolder = folderHint;
    editorOpen = true;
  }

  function handleEditorSaved(saved: BreakpointItem): void {
    const nextItems = store.items.slice();
    const idx = nextItems.findIndex((it) => it.id === saved.id);
    if (idx >= 0) nextItems[idx] = saved;
    else nextItems.push(saved);
    store = { ...store, items: nextItems };
    aiRefreshKey++;
  }

  async function handleToggleMaster(next: boolean): Promise<void> {
    if (!loaded) {
      toast(t('bp.not_loaded_toggle'));
      return;
    }
    const prev = cloneStore(store);
    store = { ...store, enabled: next };
    const ok = await persistStore(prev);
    if (ok) {
      toast(next ? t('bp.master_on') : t('bp.master_off_toast'));
    }
  }

  async function handleToggleRuleEnabled(rule: BreakpointItem, want: boolean): Promise<void> {
    const prev = cloneStore(store);
    store = {
      ...store,
      items: store.items.map((it) => (it.id === rule.id ? { ...it, enabled: want } : it)),
    };
    const ok = await persistStore(prev);
    if (ok) {
      toast(
        t(want ? 'rl.rule_enabled_name' : 'rl.rule_disabled_name', {
          name: rule.name || t('rl.unnamed'),
        }),
      );
    }
  }

  async function handleTogglePhase(
    rule: BreakpointItem,
    side: BreakpointPhase,
    el: HTMLInputElement,
  ): Promise<void> {
    const res = togglePhaseKeepingOne(
      { onRequest: rule.onRequest, onResponse: rule.onResponse },
      side,
      el.checked,
    );
    if (!res.ok) {
      el.checked = side === 'request' ? rule.onRequest : rule.onResponse;
      toast(t('bi.keep_one_side'));
      return;
    }
    const prev = cloneStore(store);
    store = {
      ...store,
      items: store.items.map((it) =>
        it.id === rule.id
          ? { ...it, onRequest: res.onRequest, onResponse: res.onResponse }
          : it,
      ),
    };
    await persistStore(prev);
  }

  function handleToggleOpenFolder(path: string): void {
    const next = new SvelteSet(openFolders);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    openFolders = next;
  }

  async function handleToggleFolderEnabled(path: string, wantEnabled: boolean): Promise<void> {
    const prev = cloneStore(store);
    const nextItems = store.items.map((it) => ({ ...it }));
    const res = toggleFolderRules(nextItems, path, wantEnabled, { getFolder });
    if (res.count === 0) {
      toast(t('rl.folder_no_rules'));
      return;
    }
    store = { ...store, items: nextItems };
    const ok = await persistStore(prev);
    if (ok) {
      toast(
        t(wantEnabled ? 'rl.enabled_folder_n' : 'rl.disabled_folder_n', {
          name: path,
          n: res.count,
        }),
      );
    }
  }

  async function handleDuplicateRule(rule: BreakpointItem): Promise<void> {
    const prev = cloneStore(store);
    const copy: BreakpointItem = {
      ...rule,
      id: newBreakpointId(),
      name: `${rule.name || t('rl.unnamed')}${t('rl.copy_suffix')}`,
    };
    const idx = store.items.findIndex((it) => it.id === rule.id);
    const nextItems = store.items.slice();
    nextItems.splice(idx >= 0 ? idx + 1 : nextItems.length, 0, copy);
    store = { ...store, items: nextItems };
    await persistStore(prev);
  }

  async function handleRenameRule(rule: BreakpointItem): Promise<void> {
    const nextName = await nameDialog({
      title: t('wp.rename'),
      initialValue: rule.name || '',
      okText: t('common.save'),
      cancelText: t('common.cancel'),
    });
    if (!nextName) return;
    const prev = cloneStore(store);
    store = {
      ...store,
      items: store.items.map((it) => (it.id === rule.id ? { ...it, name: nextName } : it)),
    };
    await persistStore(prev);
  }

  async function handleMoveRuleDir(rule: BreakpointItem, dir: -1 | 1): Promise<void> {
    const prev = cloneStore(store);
    store = {
      ...store,
      items: moveItemWithinFolder(store.items, rule.id, dir, store.folders),
    };
    await persistStore(prev);
  }

  async function handleNewFolder(parentPath: string): Promise<void> {
    const cleanParent = norm(parentPath);
    const label = await nameDialog({
      title: cleanParent ? t('rl.new_subfolder') : t('rl.new_folder'),
      okText: t('fx.add'),
      cancelText: t('common.cancel'),
    });
    if (!label) return;
    const res = addFolder(store.folders, cleanParent, label);
    if (!res.ok) {
      toast(t(res.errKey as 'rl.folder_exists'));
      return;
    }
    const prev = cloneStore(store);
    store = { ...store, folders: res.folders };
    const nextOpen = new SvelteSet(openFolders);
    if (cleanParent) nextOpen.add(cleanParent);
    nextOpen.add(res.path);
    openFolders = nextOpen;
    const ok = await persistStore(prev);
    if (ok) {
      toast(t('rl.folder_created', { name: res.path }));
    }
  }

  async function handleRenameFolder(path: string): Promise<void> {
    const seg = path.includes('/') ? path.slice(path.lastIndexOf('/') + 1) : path;
    const label = await nameDialog({
      title: t('rl.rename_folder'),
      initialValue: seg,
      okText: t('common.save'),
      cancelText: t('common.cancel'),
    });
    if (!label) return;
    const nextItems = store.items.map((it) => ({ ...it }));
    const nextOpen = new Set(openFolders);
    const nextSelF = new Set(selectedFolders);
    const res = renameFolder(store.folders, nextItems, path, label, {
      openSet: nextOpen,
      selSet: nextSelF,
    });
    if (!res.ok) {
      toast(t(res.errKey as 'rl.folder_exists'));
      return;
    }
    if (res.newPath === path) return;
    const prev = cloneStore(store);
    store = { ...store, folders: res.folders, items: nextItems };
    openFolders = nextOpen;
    selectedFolders = nextSelF;
    const ok = await persistStore(prev);
    if (ok) {
      toast(t('rl.renamed_to', { name: res.newPath }));
    }
  }

  async function handleMoveFolderDir(path: string, dir: -1 | 1): Promise<void> {
    const res = reorderSiblingFolder(store.folders, path, dir);
    if (!res.ok) {
      toast(t(res.errKey as 'rl.folder_exists'));
      return;
    }
    const prev = cloneStore(store);
    store = { ...store, folders: res.folders };
    await persistStore(prev);
  }

  async function handleDeleteSelection(ruleIds: string[], folders: string[]): Promise<void> {
    if (ruleIds.length === 0 && folders.length === 0) return;

    if (folders.length === 1 && ruleIds.length === 0) {
      const f = folders[0];
      const sum = deleteFolderSummary(store.folders, store.items, f, getFolder);
      let msg = t('rl.del_folder', { name: f });
      if (sum.subFolderCount > 0 && sum.ruleCount > 0) {
        msg = t('rl.del_folder_tree', {
          name: f,
          folders: sum.subFolderCount,
          rules: sum.ruleCount,
        });
      } else if (sum.subFolderCount > 0) {
        msg = t('rl.del_folder_subfolders', { name: f, folders: sum.subFolderCount });
      } else if (sum.ruleCount > 0) {
        msg = t('rl.del_folder_rules', { name: f, n: sum.ruleCount });
      }
      const ok = await confirmDialog({
        text: msg,
        okText: t('common.delete'),
        cancelText: t('common.cancel'),
        okVariant: 'danger',
      });
      if (!ok) return;
      const prev = cloneStore(store);
      const nextOpen = new Set(openFolders);
      const nextSelF = new Set(selectedFolders);
      const res = deleteFolder(store.folders, store.items, f, {
        getFolder,
        openSet: nextOpen,
        selSet: nextSelF,
      });
      store = { ...store, folders: res.folders, items: res.rules };
      openFolders = nextOpen;
      selectedFolders = nextSelF;
      if (await persistStore(prev)) {
        toast(t('rl.folder_deleted', { name: f }));
      }
      return;
    }

    if (folders.length === 0) {
      const names = ruleIds.map(
        (id) => store.items.find((it) => it.id === id)?.name || t('rl.unnamed'),
      );
      const msg =
        ruleIds.length === 1
          ? t('bp.del_one', { name: names[0] })
          : t('bp.del_n', { n: ruleIds.length });
      const ok = await confirmDialog({
        text: msg,
        okText: t('common.delete'),
        cancelText: t('common.cancel'),
        okVariant: 'danger',
      });
      if (!ok) return;
      const prev = cloneStore(store);
      const idSet = new Set(ruleIds);
      store = { ...store, items: store.items.filter((it) => !idSet.has(it.id)) };
      const nextSel = new SvelteSet(selectedRuleIds);
      ruleIds.forEach((id) => nextSel.delete(id));
      selectedRuleIds = nextSel;
      if (await persistStore(prev)) {
        toast(
          ruleIds.length === 1
            ? t('bp.deleted_one')
            : t('bp.deleted_n', { n: ruleIds.length }),
        );
      }
      return;
    }

    const parts: string[] = [];
    if (folders.length > 0) parts.push(t('rl.n_folders', { n: folders.length }));
    if (ruleIds.length > 0) parts.push(t('rl.n_rules', { n: ruleIds.length }));
    const itemsLabel = parts.join(t('rl.and_join'));
    const ok = await confirmDialog({
      text: t('rl.del_selected_confirm', { items: itemsLabel }),
      okText: t('common.delete'),
      cancelText: t('common.cancel'),
      okVariant: 'danger',
    });
    if (!ok) return;
    const prev = cloneStore(store);
    const nextOpen = new Set(openFolders);
    const nextSelF = new Set(selectedFolders);
    const res = deleteSelection(store.folders, store.items, folders, ruleIds, {
      getFolder,
      openSet: nextOpen,
      selSet: nextSelF,
    });
    store = { ...store, folders: res.folders, items: res.rules };
    openFolders = nextOpen;
    selectedFolders = nextSelF;
    const nextSel = new SvelteSet(selectedRuleIds);
    ruleIds.forEach((id) => nextSel.delete(id));
    selectedRuleIds = nextSel;
    if (await persistStore(prev)) {
      toast(t('rl.deleted_items', { items: itemsLabel }));
    }
  }

  async function handleDropRules(
    ids: string[],
    destFolder: string,
    ref: RuleDropRef,
  ): Promise<void> {
    const dest = norm(destFolder);
    const opts =
      ref && ref.refId
        ? ref.pos === 'before'
          ? { insertBeforeId: ref.refId, getFolder }
          : { insertAfterId: ref.refId, getFolder }
        : { getFolder };
    const res = moveRules(store.items, ids, dest, opts);
    const prev = cloneStore(store);
    store = { ...store, items: res.rules };
    if (dest) {
      const nextOpen = new SvelteSet(openFolders);
      nextOpen.add(dest);
      openFolders = nextOpen;
    }
    await persistStore(prev);
  }

  async function handleDropFolder(
    srcFolder: string,
    destParent: string,
    ref: FolderDropRef,
  ): Promise<void> {
    const nextItems = store.items.map((it) => ({ ...it }));
    const nextOpen = new Set(openFolders);
    const nextSelF = new Set(selectedFolders);
    const res = moveFolder(store.folders, nextItems, srcFolder, destParent, {
      ...(ref || {}),
      getFolder,
      openSet: nextOpen,
      selSet: nextSelF,
    });
    if (!res.ok) {
      if (res.errKey) toast(t(res.errKey as 'rl.folder_exists'));
      return;
    }
    const prev = cloneStore(store);
    store = { ...store, folders: res.folders, items: nextItems };
    openFolders = nextOpen;
    selectedFolders = nextSelF;
    await persistStore(prev);
  }

  async function handleImport(): Promise<void> {
    const file = await pickJsonFile('.json,.config,application/json');
    if (!file) return;
    const parsed = await readJsonFile(file);
    if (!parsed.ok) {
      toast(t('rl.invalid_json_file'));
      return;
    }
    const res = parseBreakpointImport(parsed.data, store.folders, store.items, t('rl.unnamed'));
    if (!res.ok) {
      toast(t('bi.no_bp_data'));
      return;
    }
    if (res.addedCount === 0) {
      toast(t('bi.nothing_import'));
      return;
    }
    const prev = cloneStore(store);
    const nextOpen = new SvelteSet(openFolders);
    for (const f of res.folders) {
      if (!store.folders.includes(f)) nextOpen.add(f);
    }
    openFolders = nextOpen;
    store = {
      ...store,
      folders: res.folders,
      items: [...store.items, ...res.addedItems],
    };
    const ok = await persistStore(prev);
    if (ok) {
      toast(t('bi.imported_n', { n: res.addedCount }));
    }
  }

  async function handleExport(): Promise<void> {
    const selF = Array.from(selectedFolders);
    const selR = Array.from(selectedRuleIds);
    const scoped = selF.length > 0 || selR.length > 0;
    const picked = collectExport(store.folders, store.items, selF, selR, {
      scoped,
      getFolder,
    });
    const payload = buildBreakpointExportPayload(picked.folders, picked.rules);
    const baseName =
      scoped && selF.length === 1 && selR.length === 0 ? selF[0] : 'qing-breakpoints';
    await downloadRulesJson(baseName, payload);
  }

  function handlePopout(): void {
    if (onPopout) {
      onPopout();
      return;
    }
    void shellOpen.breakpoint({
      onUnavailable: () => toast(t('bi.no_bp_win')),
    });
  }
</script>

{#snippet listContent()}
  <div class="bp-list-shell" data-testid="bp-list-root">
    <RuleManagerToolbar
      title={t('win.title.bpwin')}
      masterEnabled={store.enabled}
      masterTip={t('htmlui.bp_enable')}
      bind:searchQuery
      newLabel={t('bp.new_bp')}
      testIdPrefix="bp"
      onToggleMaster={(next) => void handleToggleMaster(next)}
      onNew={() => openEditorFor('')}
      onNewFolder={() => void handleNewFolder('')}
      onImport={() => void handleImport()}
      onExport={() => void handleExport()}
      onHelp={() => toast(t('bi.help_toast'))}
    />

    <FolderRuleTable
      folders={store.folders}
      rules={store.items}
      {openFolders}
      {selectedRuleIds}
      {selectedFolders}
      {touchedRuleIds}
      masterEnabled={store.enabled}
      {searchQuery}
      nameHeader={t('col.name')}
      emptyText={t('htmlui.bp_empty')}
      {trailingColumns}
      testIdPrefix="bp"
      getId={(r) => r.id}
      getName={(r) => r.name || t('rl.unnamed')}
      getFolder={getFolder}
      isEnabled={(r) => r.enabled !== false}
      matchRule={matchBreakpointQuery}
      onToggleOpenFolder={handleToggleOpenFolder}
      onToggleFolderEnabled={(p, want) => void handleToggleFolderEnabled(p, want)}
      onToggleRuleEnabled={(r, want) => void handleToggleRuleEnabled(r, want)}
      onSelectionChange={(rIds, fIds) => {
        selectedRuleIds = rIds;
        selectedFolders = fIds;
      }}
      onEditRule={(r) => openEditorFor(r.id)}
      onDuplicateRule={(r) => void handleDuplicateRule(r)}
      onRenameRule={(r) => void handleRenameRule(r)}
      onMoveRuleDir={(r, dir) => void handleMoveRuleDir(r, dir)}
      onNewRule={(folderPath) => openEditorFor('', folderPath)}
      onNewFolder={(parentPath) => void handleNewFolder(parentPath)}
      onRenameFolder={(p) => void handleRenameFolder(p)}
      onMoveFolderDir={(p, dir) => void handleMoveFolderDir(p, dir)}
      onDeleteSelection={(rIds, fIds) => void handleDeleteSelection(rIds, fIds)}
      onDropRules={(ids, dest, ref) => void handleDropRules(ids, dest, ref)}
      onDropFolder={(src, dest, ref) => void handleDropFolder(src, dest, ref)}
      onImport={() => void handleImport()}
      onExport={() => void handleExport()}
    >
      {#snippet trailingCells(rule: BreakpointItem)}
        {@const cond = formatMatchCondition(rule, t('bp.any'), t('rw.any_url'))}
        <td>
          <div class="bp-cond-cell" data-tip={cond.text}>
            <span class="bp-cond-method" class:is-filter={cond.isFilter}>
              {cond.isFilter ? 'FLT' : cond.method}
            </span>
            <span class="bp-cond-text">{cond.text}</span>
          </div>
        </td>
        <td class="bp-phase-cell" onclick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            class="rm-chk-input"
            checked={rule.onRequest}
            aria-label={t('col.req')}
            data-testid={`bp-rule-${rule.id}-req`}
            onchange={(e) =>
              void handleTogglePhase(
                rule,
                'request',
                e.currentTarget as HTMLInputElement,
              )}
          />
        </td>
        <td class="bp-phase-cell" onclick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            class="rm-chk-input"
            checked={rule.onResponse}
            aria-label={t('col.resp')}
            data-testid={`bp-rule-${rule.id}-resp`}
            onchange={(e) =>
              void handleTogglePhase(
                rule,
                'response',
                e.currentTarget as HTMLInputElement,
              )}
          />
        </td>
      {/snippet}
    </FolderRuleTable>

    <AiIndepStrip
      feature="breakpoint"
      refreshKey={aiRefreshKey}
      testId="bp-ai-indep-strip"
      onTouchedLoaded={(ids) => {
        touchedRuleIds = new Set(ids);
      }}
    />
  </div>
{/snippet}

{#if mode === 'window'}
  {@render listContent()}
{:else}
  <ModalShell
    bind:open
    tier="rule-list"
    title={t('win.title.bpwin')}
    testId="bp-list-modal"
    onPopout={handlePopout}
    onClose={() => onClose?.()}
  >
    {@render listContent()}
  </ModalShell>
{/if}

{#if editorOpen}
  <BreakpointEditorModal
    bind:open={editorOpen}
    mode="modal"
    ruleId={editorRuleId}
    initialItem={editorInitialItem}
    presetFolder={editorPresetFolder}
    onSaved={handleEditorSaved}
    onClose={() => {
      editorOpen = false;
      editorRuleId = '';
      editorInitialItem = null;
      editorPresetFolder = '';
    }}
  />
{/if}
