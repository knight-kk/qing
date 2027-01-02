<script lang="ts">
  import { t } from '../../lib/i18n.svelte';
  import { downloadFile } from '../../lib/save';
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
    enableRulesWithMutex,
    enforceMutexRules,
    filterIncomingToMutex,
    isSameOrDescendant,
    moveFolder,
    moveRules,
    mutexLastStore,
    norm,
    normalizeMutexFolders,
    pickJsonFile,
    renameFolder,
    reorderSiblingFolder,
    resolveMutexFolderActivateTargets,
    type FolderDropRef,
    type RuleDropRef,
    type RulePillTone,
    type TrailingColumn,
  } from '../rules';
  import '../rules/rules.css';
  import GatewayEditorModal from './GatewayEditorModal.svelte';
  import GatewayTargetPickModal, { type TargetPickChoice } from './GatewayTargetPickModal.svelte';
  import {
    GATEWAY_ACTIONS_BY_LAYER,
    GATEWAY_RULE_TYPES_BY_LAYER,
    GW_MUTEX_LAST_KEY,
    appendGatewayValuesToEntry,
    createBlankGatewayEntry,
    exportGatewayBlob,
    gatewayFolderOf,
    gatewayMatchEntry,
    importGatewayRaw,
    loadGatewayConfig,
    parseGatewayPrefill,
    resolveGatewayPrefillAction,
    saveGatewayConfig,
    type GatewayAction,
    type GatewayConfig,
    type GatewayEntry,
    type GatewayPrefillPayload,
    type GatewayRuleType,
  } from './gateway-api';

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

  let cfg = $state<GatewayConfig>({
    enabled: false,
    folders: [],
    mutexFolders: [],
    collapsed: {},
    gateways: [],
  });
  let loaded = $state(false);
  let openFolders = $state(new Set<string>());
  let selectedRuleIds = $state(new Set<string>());
  let selectedFolders = $state(new Set<string>());
  let touchedRuleIds = $state(new Set<string>());
  let searchQuery = $state('');
  let aiRefreshKey = $state(0);

  let editorOpen = $state(false);
  let editingEntry = $state<GatewayEntry | null>(null);
  let editorIsNew = $state(false);
  let editorDefaultFolder = $state('');

  let pickOpen = $state(false);
  let pickCandidates = $state<GatewayEntry[]>([]);
  let pickTargetLabel = $state('');
  let pendingPickPrefill = $state<GatewayPrefillPayload | null>(null);

  const trailingColumns = $derived<TrailingColumn[]>([
    { id: 'layer', label: 'L7/L4', width: '74px', align: 'center' },
    { id: 'cond', label: t('col.cond'), width: '32%' },
    { id: 'action', label: t('col.act'), width: '130px', align: 'center' },
  ]);

  const prioritySummary = $derived(
    `${t('gw.act_allow')} > ${t('gw.act_bypass')} > ${t('gw.act_block_out')} / ${t('gw.act_block_in')} > ${t('gw.act_suspend')} / ${t('gw.act_suspend_in')}`,
  );

  function getFolderOf(entry: GatewayEntry): string {
    return gatewayFolderOf(entry, cfg.folders);
  }

  function actionLabel(entry: GatewayEntry): string {
    switch (entry.action) {
      case 'allow':
        return t('gw.act_allow');
      case 'bypass':
        return t('gw.act_bypass');
      case 'block':
        return entry.layer === 'l4' ? t('gw.act_block') : t('gw.act_block_out');
      case 'blockIn':
        return t('gw.act_block_in');
      case 'suspend':
        return t('gw.act_suspend');
      case 'suspendIn':
        return t('gw.act_suspend_in');
    }
  }

  function actionTone(action: GatewayAction): RulePillTone {
    if (action === 'allow') return 'success';
    if (action === 'bypass') return 'primary';
    if (action === 'block' || action === 'blockIn') return 'error';
    return 'warning';
  }

  function ruleTypeLabel(rt: GatewayRuleType): string {
    if (rt === 'domain') return t('fx.domain');
    if (rt === 'ip') return 'IP/CIDR';
    if (rt === 'app') return t('fc.app');
    if (rt === 'http') return 'HTTP';
    return 'WebSocket';
  }

  function syncOpenFromCollapsed(nextCfg: GatewayConfig): void {
    openFolders = new Set(nextCfg.folders.filter((f) => !nextCfg.collapsed[f]));
  }

  async function loadAll(): Promise<boolean> {
    try {
      const next = await loadGatewayConfig();
      cfg = next;
      loaded = true;
      syncOpenFromCollapsed(next);
      aiRefreshKey += 1;
      return true;
    } catch (err) {
      loaded = false;
      toastError(t('gw.load_fail', { msg: err instanceof Error ? err.message : String(err) }), err);
      return false;
    }
  }

  async function persist(nextCfg: GatewayConfig, okMsg?: string): Promise<boolean> {
    if (!loaded) {
      toast(t('gw.save_not_loaded'));
      return false;
    }
    try {
      await saveGatewayConfig(nextCfg);
      cfg = nextCfg;
      aiRefreshKey += 1;
      if (okMsg) toast(okMsg);
      return true;
    } catch (err) {
      toastError(t('gw.save_msg', { msg: err instanceof Error ? err.message : String(err) }), err);
      await loadAll();
      return false;
    }
  }

  function openCreateEditor(folder = '', prefill?: GatewayPrefillPayload): void {
    const baseEntry = createBlankGatewayEntry({ folder });
    if (prefill) {
      if (
        prefill.ruleType &&
        GATEWAY_RULE_TYPES_BY_LAYER[baseEntry.layer].includes(prefill.ruleType)
      ) {
        baseEntry.ruleType = prefill.ruleType;
      }
      if (prefill.action && GATEWAY_ACTIONS_BY_LAYER[baseEntry.layer].includes(prefill.action)) {
        baseEntry.action = prefill.action;
      }
      if (prefill.name) baseEntry.name = prefill.name;
      if (prefill.values.length > 0) {
        baseEntry.rules = prefill.values.map((v) => ({
          method: '',
          url: v,
          wildcard: true,
          enabled: true,
        }));
      }
    }
    editingEntry = baseEntry;
    editorDefaultFolder = folder;
    editorIsNew = true;
    editorOpen = true;
  }

  function openEditEditor(entry: GatewayEntry): void {
    editingEntry = { ...entry, rules: entry.rules.map((r) => ({ ...r })) };
    editorDefaultFolder = '';
    editorIsNew = false;
    editorOpen = true;
  }

  function applyPrefill(raw: unknown): void {
    const prefill = parseGatewayPrefill(raw);
    if (!prefill) return;
    prefillSignal.set(null);
    const resolution = resolveGatewayPrefillAction(cfg.gateways, prefill);
    if (resolution.mode === 'hit-existing') {
      const target = cfg.gateways.find((g) => g.id === resolution.entryId);
      if (target) {
        openEditEditor(target);
        toast(resolution.active ? t('gw.prefilled_exists') : t('gw.prefilled_exists_disabled'));
      }
      return;
    }
    if (resolution.mode === 'append-single') {
      const target = cfg.gateways.find((g) => g.id === resolution.entryId);
      if (target) {
        const res = appendGatewayValuesToEntry(target, prefill.values);
        openEditEditor(res.entry);
        toast(res.added > 0 ? t('gw.prefilled_appended') : t('gw.prefilled_exists'));
      }
      return;
    }
    if (resolution.mode === 'pick-target') {
      pickCandidates = resolution.candidates;
      pickTargetLabel = resolution.targetLabel;
      pendingPickPrefill = prefill;
      pickOpen = true;
      return;
    }
    if (resolution.mode === 'create-new') {
      openCreateEditor('', prefill);
      toast(t('gw.prefilled'));
    }
  }

  function handleTargetPickResult(choice: TargetPickChoice): void {
    const prefill = pendingPickPrefill;
    pendingPickPrefill = null;
    if (!prefill || choice.mode === 'cancel') return;
    if (choice.mode === 'existing') {
      const target = cfg.gateways.find((g) => g.id === choice.id);
      if (target) {
        const res = appendGatewayValuesToEntry(target, prefill.values);
        openEditEditor(res.entry);
        toast(res.added > 0 ? t('gw.prefilled_appended') : t('gw.prefilled_exists'));
      }
      return;
    }
    openCreateEditor('', prefill);
    toast(t('gw.prefilled'));
  }

  let lastPrefillKey = '';

  $effect(() => {
    const active = mode === 'window' || open;
    if (!active) return;
    void loadAll().then(() => {
      applyPrefill(prefillSignal.get());
    });
    const unsub = prefillSignal.subscribe((payload) => {
      applyPrefill(payload);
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
    if (key === lastPrefillKey) return;
    lastPrefillKey = key;
    if (loaded) applyPrefill(prefill);
    else void loadAll().then(() => applyPrefill(prefill));
  });

  async function handleToggleMaster(next: boolean): Promise<void> {
    const prev = cfg;
    const nextCfg = { ...cfg, enabled: next };
    cfg = nextCfg;
    const ok = await persist(
      nextCfg,
      next ? t('gw.master_on') : t('gw.master_off_toast'),
    );
    if (!ok) cfg = prev;
  }

  async function handleToggleOpenFolder(path: string): Promise<void> {
    const nextCollapsed = { ...cfg.collapsed };
    if (openFolders.has(path)) {
      nextCollapsed[path] = true;
    } else {
      delete nextCollapsed[path];
    }
    const nextCfg = { ...cfg, collapsed: nextCollapsed };
    syncOpenFromCollapsed(nextCfg);
    await persist(nextCfg);
  }

  async function handleToggleRuleEnabled(entry: GatewayEntry, wantEnabled: boolean): Promise<void> {
    const prev = cfg;
    const cloned = cfg.gateways.map((g) => ({ ...g }));
    const target = cloned.find((g) => g.id === entry.id);
    if (!target) return;
    let disabledCount = 0;
    if (wantEnabled) {
      const res = enableRulesWithMutex(cfg.mutexFolders, cloned, [target], {
        getFolder: getFolderOf,
        isEnabled: (e) => e.enabled,
        mutexLastKey: GW_MUTEX_LAST_KEY,
      });
      disabledCount = res.disabledOthers.length;
    } else {
      target.enabled = false;
    }
    const nextCfg = { ...cfg, gateways: cloned };
    cfg = nextCfg;
    const msg =
      wantEnabled && disabledCount > 0
        ? t('rl.mutex_switched', { name: target.name || t('rl.unnamed'), n: disabledCount })
        : wantEnabled
          ? t('gw.enabled_n', { n: 1 })
          : t('gw.disabled_n', { n: 1 });
    const ok = await persist(nextCfg, msg);
    if (!ok) cfg = prev;
  }

  async function handleToggleFolderEnabled(path: string, wantEnabled: boolean): Promise<void> {
    const cloned = cfg.gateways.map((g) => ({ ...g }));
    const isMutex = cfg.mutexFolders.includes(norm(path));
    const directTargets = cloned.filter((e) => isSameOrDescendant(getFolderOf(e), path));
    if (directTargets.length === 0) {
      toast(t('rl.folder_no_rules'));
      return;
    }
    let targets = directTargets;
    if (wantEnabled && isMutex) {
      const lastSlot = mutexLastStore.get(GW_MUTEX_LAST_KEY, path);
      const pick = resolveMutexFolderActivateTargets(path, cfg.folders, cloned, lastSlot, {
        getFolder: getFolderOf,
        isEnabled: (e) => e.enabled,
      });
      targets = pick.rules;
    } else if (!wantEnabled && isMutex) {
      mutexLastStore.rememberActive(GW_MUTEX_LAST_KEY, [path], cloned, {
        getFolder: getFolderOf,
        isEnabled: (e) => e.enabled,
      });
    }
    if (wantEnabled) {
      enableRulesWithMutex(cfg.mutexFolders, cloned, targets, {
        getFolder: getFolderOf,
        isEnabled: (e) => e.enabled,
        mutexLastKey: GW_MUTEX_LAST_KEY,
      });
    } else {
      const idSet = new Set(targets.map((e) => e.id));
      for (const item of cloned) {
        if (idSet.has(item.id)) item.enabled = false;
      }
    }
    await persist(
      { ...cfg, gateways: cloned },
      wantEnabled
        ? t('gw.enabled_n', { n: targets.length })
        : t('gw.disabled_n', { n: targets.length }),
    );
  }

  async function handleToggleMutex(path: string): Promise<void> {
    const fp = norm(path);
    if (!fp) return;
    const prev = cfg;
    const turningOn = !cfg.mutexFolders.includes(fp);
    const nextMutex = turningOn
      ? [...cfg.mutexFolders, fp]
      : cfg.mutexFolders.filter((m) => m !== fp);
    const cloned = cfg.gateways.map((g) => ({ ...g }));
    let disabledCount = 0;
    let keptName = '';
    if (turningOn) {
      const res = enforceMutexRules(nextMutex, cloned, {
        getFolder: getFolderOf,
        isEnabled: (e) => e.enabled,
      });
      disabledCount = res.disabled.length;
      const kept = res.keptByFolder.get(fp);
      if (kept) keptName = kept.rule.name || t('rl.unnamed');
      mutexLastStore.rememberActive(GW_MUTEX_LAST_KEY, [fp], cloned, {
        getFolder: getFolderOf,
        isEnabled: (e) => e.enabled,
      });
    }
    const nextCfg = { ...cfg, mutexFolders: normalizeMutexFolders(nextMutex, cfg.folders), gateways: cloned };
    cfg = nextCfg;
    const msg = turningOn
      ? disabledCount > 0
        ? t('rl.mutex_enabled_kept', { name: keptName || fp, n: disabledCount })
        : t('rl.mutex_enabled', { name: fp })
      : t('rl.mutex_disabled', { name: fp });
    const ok = await persist(nextCfg, msg);
    if (!ok) cfg = prev;
  }

  async function handleEditorSave(saved: GatewayEntry, wasNew: boolean): Promise<boolean> {
    const cloned = cfg.gateways.map((g) => ({ ...g }));
    const idx = cloned.findIndex((g) => g.id === saved.id);
    if (idx >= 0) cloned[idx] = saved;
    else cloned.push(saved);

    let autoMuted = false;
    if (wasNew && saved.enabled && saved.folder && cfg.mutexFolders.length > 0) {
      const liveTarget = cloned.find((g) => g.id === saved.id);
      if (liveTarget) {
        const fRes = filterIncomingToMutex(cfg.mutexFolders, cloned, [liveTarget], saved.folder, {
          getFolder: getFolderOf,
          isEnabled: (e) => e.enabled,
        });
        autoMuted = fRes.autoDisabled.length > 0;
      }
    } else if (!wasNew && saved.enabled && saved.folder && cfg.mutexFolders.length > 0) {
      const liveTarget = cloned.find((g) => g.id === saved.id);
      if (liveTarget) {
        enableRulesWithMutex(cfg.mutexFolders, cloned, [liveTarget], {
          getFolder: getFolderOf,
          isEnabled: (e) => e.enabled,
          mutexLastKey: GW_MUTEX_LAST_KEY,
        });
      }
    }

    const msg = autoMuted
      ? t('rl.mutex_new_disabled', { dest: saved.folder })
      : cfg.enabled
        ? t('fx.saved')
        : t('gw.saved_master_off');
    return persist({ ...cfg, gateways: cloned }, msg);
  }

  async function handleDuplicateRule(entry: GatewayEntry): Promise<void> {
    const copy: GatewayEntry = {
      ...entry,
      id: `gw${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: `${entry.name || t('rl.unnamed')} ${t('rl.copy_suffix')}`.trim(),
      rules: entry.rules.map((r) => ({ ...r })),
    };
    const idx = cfg.gateways.findIndex((g) => g.id === entry.id);
    const nextList = [...cfg.gateways];
    nextList.splice(idx >= 0 ? idx + 1 : nextList.length, 0, copy);
    await persist({ ...cfg, gateways: nextList }, t('rl.duplicated'));
  }

  async function handleRenameRule(entry: GatewayEntry): Promise<void> {
    const nextName = await nameDialog({
      title: t('rl.rename_rule'),
      initialValue: entry.name,
      allowEmpty: true,
    });
    if (nextName === null || nextName === entry.name) return;
    const nextList = cfg.gateways.map((g) => (g.id === entry.id ? { ...g, name: nextName } : g));
    await persist({ ...cfg, gateways: nextList }, t('fx.saved'));
  }

  async function handleMoveRuleDir(entry: GatewayEntry, dir: -1 | 1): Promise<void> {
    const list = [...cfg.gateways];
    const i = list.findIndex((g) => g.id === entry.id);
    if (i < 0) return;
    const f = getFolderOf(list[i]);
    let j = i + dir;
    while (j >= 0 && j < list.length && getFolderOf(list[j]) !== f) j += dir;
    if (j < 0 || j >= list.length) return;
    const tmp = list[i];
    list[i] = list[j];
    list[j] = tmp;
    await persist({ ...cfg, gateways: list });
  }

  async function handleNewFolder(parentPath = ''): Promise<void> {
    const par = norm(parentPath);
    const input = await nameDialog({
      title: par ? t('rl.new_subfolder') : t('rl.new_folder'),
      initialValue: '',
      allowEmpty: false,
    });
    if (!input) return;
    const res = addFolder(cfg.folders, par, input);
    if (!res.ok) {
      if (res.errKey) toast(t(res.errKey as 'rl.folder_exists'));
      return;
    }
    const nextCollapsed = { ...cfg.collapsed };
    if (par) delete nextCollapsed[par];
    delete nextCollapsed[res.path];
    const nextCfg = { ...cfg, folders: res.folders, collapsed: nextCollapsed };
    syncOpenFromCollapsed(nextCfg);
    await persist(nextCfg, t('rl.folder_created', { name: res.path }));
  }

  async function handleRenameFolder(path: string): Promise<void> {
    const input = await nameDialog({
      title: t('rl.rename_folder'),
      initialValue: base(path),
      allowEmpty: false,
    });
    if (!input) return;
    const cloned = cfg.gateways.map((g) => ({ ...g }));
    const openSet = new Set(openFolders);
    const selSet = new Set(selectedFolders);
    const nextCollapsed = { ...cfg.collapsed };
    const res = renameFolder(cfg.folders, cloned, path, input, {
      openSet,
      selSet,
      collapsedMap: nextCollapsed,
    });
    if (!res.ok) {
      if (res.errKey) toast(t(res.errKey as 'rl.folder_exists'));
      return;
    }
    if (res.newPath === path) return;
    openFolders = openSet;
    selectedFolders = selSet;
    const nextMutex = normalizeMutexFolders(
      cfg.mutexFolders.map((m) => (m === path ? res.newPath : m.startsWith(`${path}/`) ? `${res.newPath}${m.slice(path.length)}` : m)),
      res.folders,
    );
    mutexLastStore.renamePrefix(GW_MUTEX_LAST_KEY, path, res.newPath);
    await persist(
      { ...cfg, folders: res.folders, mutexFolders: nextMutex, collapsed: nextCollapsed, gateways: cloned },
      t('rl.renamed_to', { name: res.newPath }),
    );
  }

  async function handleMoveFolderDir(path: string, dir: -1 | 1): Promise<void> {
    const res = reorderSiblingFolder(cfg.folders, path, dir);
    if (!res.ok) {
      if (res.errKey) toast(t(res.errKey as 'rl.already_first_folder'));
      return;
    }
    await persist({ ...cfg, folders: res.folders });
  }

  async function handleDeleteSelection(ruleIds: string[], folderPaths: string[]): Promise<void> {
    const uniqRules = Array.from(new Set(ruleIds));
    const uniqFolders = Array.from(new Set(folderPaths));
    if (uniqRules.length === 0 && uniqFolders.length === 0) return;

    let text = '';
    if (uniqFolders.length === 1 && uniqRules.length === 0) {
      const f = uniqFolders[0];
      const sum = deleteFolderSummary(cfg.folders, cfg.gateways, f, getFolderOf);
      if (sum.subFolderCount > 0 && sum.ruleCount > 0) {
        text = t('rl.del_folder_tree', { name: f, folders: sum.subFolderCount, rules: sum.ruleCount });
      } else if (sum.subFolderCount > 0) {
        text = t('rl.del_folder_subfolders', { name: f, folders: sum.subFolderCount });
      } else if (sum.ruleCount > 0) {
        text = t('rl.del_folder_rules', { name: f, n: sum.ruleCount });
      } else {
        text = t('rl.del_folder', { name: f });
      }
    } else if (uniqFolders.length === 0 && uniqRules.length === 1) {
      const item = cfg.gateways.find((g) => g.id === uniqRules[0]);
      text = t('gw.del_one_confirm', { name: item?.name || t('rl.unnamed') });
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
    const res = deleteSelection(cfg.folders, cfg.gateways, uniqFolders, uniqRules, {
      getFolder: getFolderOf,
      openSet,
      selSet,
    });
    openFolders = openSet;
    selectedFolders = selSet;
    selectedRuleIds = new Set(Array.from(selectedRuleIds).filter((id) => !uniqRules.includes(id)));
    const nextMutex = normalizeMutexFolders(cfg.mutexFolders, res.folders);
    await persist(
      { ...cfg, folders: res.folders, mutexFolders: nextMutex, gateways: res.rules },
      uniqFolders.length === 1 && uniqRules.length === 0
        ? t('rl.folder_deleted', { name: uniqFolders[0] })
        : t('rl.deleted_n_rules', { n: uniqRules.length }),
    );
  }

  async function handleDropRules(ids: string[], destFolder: string, ref: RuleDropRef): Promise<void> {
    const dest = norm(destFolder);
    const rOpts = ref?.refId
      ? ref.pos === 'before'
        ? { insertBeforeId: ref.refId }
        : { insertAfterId: ref.refId }
      : undefined;
    const res = moveRules(cfg.gateways, ids, dest, rOpts);
    const movedTargets = res.rules.filter((r) => ids.includes(r.id));
    let autoDisCount = 0;
    if (dest && cfg.mutexFolders.length > 0 && movedTargets.length > 0) {
      const fRes = filterIncomingToMutex(cfg.mutexFolders, res.rules, movedTargets, dest, {
        getFolder: getFolderOf,
        isEnabled: (e) => e.enabled,
      });
      autoDisCount = fRes.autoDisabled.length;
    }
    const nextCollapsed = { ...cfg.collapsed };
    if (dest) {
      for (const a of ancestors(dest)) delete nextCollapsed[a];
      delete nextCollapsed[dest];
    }
    const nextCfg = { ...cfg, collapsed: nextCollapsed, gateways: res.rules };
    syncOpenFromCollapsed(nextCfg);
    const msg =
      autoDisCount > 0
        ? t('rl.mutex_move_disabled', { n: autoDisCount, dest })
        : dest
          ? t('rl.moved_to', { dest })
          : t('rl.moved_root');
    await persist(nextCfg, msg);
  }

  async function handleDropFolder(
    srcFolder: string,
    destParent: string,
    ref: FolderDropRef,
  ): Promise<void> {
    const cloned = cfg.gateways.map((g) => ({ ...g }));
    const openSet = new Set(openFolders);
    const selSet = new Set(selectedFolders);
    const nextCollapsed = { ...cfg.collapsed };
    const res = moveFolder(cfg.folders, cloned, srcFolder, destParent, {
      ...(ref ?? {}),
      openSet,
      selSet,
      collapsedMap: nextCollapsed,
      mutexFolders: cfg.mutexFolders,
      mutexLastKey: GW_MUTEX_LAST_KEY,
    });
    if (!res.ok) {
      if (res.errKey) toast(t(res.errKey as 'rl.move_self_descendant'));
      return;
    }
    const nextMutex = normalizeMutexFolders(res.mutexFolders ?? cfg.mutexFolders, res.folders);
    if (res.newPath !== srcFolder && destParent) {
      enforceMutexRules(nextMutex, cloned, {
        getFolder: (e) => gatewayFolderOf(e, res.folders),
        isEnabled: (e) => e.enabled,
      });
      delete nextCollapsed[destParent];
    }
    const nextCfg = {
      ...cfg,
      folders: res.folders,
      mutexFolders: nextMutex,
      collapsed: nextCollapsed,
      gateways: cloned,
    };
    selectedFolders = selSet;
    syncOpenFromCollapsed(nextCfg);
    await persist(
      nextCfg,
      res.newPath !== srcFolder
        ? destParent
          ? t('rl.moved_to', { dest: destParent })
          : t('rl.moved_root')
        : undefined,
    );
  }

  async function handleImport(): Promise<void> {
    if (!loaded) {
      toast(t('gw.not_loaded_import'));
      return;
    }
    const file = await pickJsonFile('.json,.config,application/json');
    if (!file) return;
    try {
      const text = await file.text();
      const res = await importGatewayRaw(text);
      await loadAll();
      toast(t('gw.imported_n', { n: res.added }));
    } catch (err) {
      toastError(t('mr.import_fail', { msg: err instanceof Error ? err.message : String(err) }), err);
    }
  }

  async function handleExport(): Promise<void> {
    try {
      const blob = await exportGatewayBlob(true);
      await downloadFile('gateway-native.json', blob);
    } catch (err) {
      toastError(t('common.export_failed'), err);
    }
  }

  function handleHelp(): void {
    toast(t('gw.help_toast'));
  }

  function handlePopout(): void {
    void shellOpen.gateway({
      onUnavailable: () => toast(t('fx.no_gw_win')),
    });
  }
</script>

{#snippet gatewayManagerContent()}
  <div class="rm-shell" data-testid="gateway-list-shell">
    <RuleManagerToolbar
      title={t('fl.itc_gate')}
      masterEnabled={cfg.enabled}
      masterTip={t('htmlui.gw_enable')}
      bind:searchQuery
      testIdPrefix="gateway"
      onToggleMaster={(next) => void handleToggleMaster(next)}
      onNew={() => openCreateEditor('')}
      onNewFolder={() => void handleNewFolder('')}
      onImport={() => void handleImport()}
      onExport={() => void handleExport()}
      onHelp={handleHelp}
    />

    <FolderRuleTable
      folders={cfg.folders}
      rules={cfg.gateways}
      {openFolders}
      mutexFolders={cfg.mutexFolders}
      {selectedRuleIds}
      {selectedFolders}
      {touchedRuleIds}
      masterEnabled={cfg.enabled}
      {searchQuery}
      nameHeader={t('col.name')}
      emptyText={t('htmlui.gw_empty')}
      {trailingColumns}
      testIdPrefix="gateway"
      getId={(e) => e.id}
      getName={(e) => e.name || t('rl.unnamed')}
      getFolder={(e) => getFolderOf(e)}
      isEnabled={(e) => e.enabled}
      matchRule={(e, q) => gatewayMatchEntry(e, q, actionLabel(e))}
      onToggleOpenFolder={(p) => void handleToggleOpenFolder(p)}
      onToggleFolderEnabled={(p, want) => void handleToggleFolderEnabled(p, want)}
      onToggleRuleEnabled={(e, want) => void handleToggleRuleEnabled(e, want)}
      onSelectionChange={(rIds, fPaths) => {
        selectedRuleIds = rIds;
        selectedFolders = fPaths;
      }}
      onEditRule={openEditEditor}
      onDuplicateRule={(e) => void handleDuplicateRule(e)}
      onRenameRule={(e) => void handleRenameRule(e)}
      onMoveRuleDir={(e, dir) => void handleMoveRuleDir(e, dir)}
      onNewRule={(folder) => openCreateEditor(folder)}
      onNewFolder={(parentPath) => void handleNewFolder(parentPath)}
      onRenameFolder={(path) => void handleRenameFolder(path)}
      onToggleMutex={(path) => void handleToggleMutex(path)}
      onMoveFolderDir={(path, dir) => void handleMoveFolderDir(path, dir)}
      onDeleteSelection={(rIds, fPaths) => void handleDeleteSelection(rIds, fPaths)}
      onDropRules={(ids, dest, ref) => void handleDropRules(ids, dest, ref)}
      onDropFolder={(src, dest, ref) => void handleDropFolder(src, dest, ref)}
      onImport={() => void handleImport()}
      onExport={() => void handleExport()}
    >
      {#snippet trailingCells(entry: GatewayEntry)}
        {@const condTxt = entry.rules.map((r) => r.url).filter(Boolean).join('  ') || t('gw.any_paren')}
        <td class="gw-center-cell">
          <RuleStatusPill
            label={entry.layer.toUpperCase()}
            tone={entry.layer === 'l4' ? 'tertiary' : 'neutral'}
            testId={`gateway-layer-${entry.id}`}
          />
        </td>
        <td class="gw-cond-cell" data-tip={condTxt}>
          <span class="gw-type-badge">{ruleTypeLabel(entry.ruleType)}</span>
          <span class="gw-cond-text">
            {t('ms.n_items', { n: entry.rules.length })}
          </span>
          {#if entry.showInList}
            <span class="gw-list-note">{t('htmlui.gw_show_in_list')}</span>
          {/if}
        </td>
        <td class="gw-center-cell">
          <RuleStatusPill
            label={actionLabel(entry)}
            tone={actionTone(entry.action)}
            testId={`gateway-action-${entry.id}`}
          />
        </td>
      {/snippet}
    </FolderRuleTable>

    <div class="gw-priority-foot" data-testid="gateway-priority-footer">
      {prioritySummary}
    </div>

    <AiIndepStrip
      feature="gateway"
      refreshKey={aiRefreshKey}
      testId="gateway-ai-indep-strip"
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
    width="960px"
    height="660px"
    title={t('fl.itc_gate')}
    testId="gateway-list-modal"
    onPopout={handlePopout}
    onClose={() => onClose?.()}
  >
    {@render gatewayManagerContent()}
  </ModalShell>
{:else}
  {@render gatewayManagerContent()}
{/if}

<GatewayEditorModal
  bind:open={editorOpen}
  entry={editingEntry}
  isNew={editorIsNew}
  folders={cfg.folders}
  defaultFolder={editorDefaultFolder}
  onSave={handleEditorSave}
  onDelete={(entry) => void handleDeleteSelection([entry.id], [])}
/>

<GatewayTargetPickModal
  bind:open={pickOpen}
  candidates={pickCandidates}
  folders={cfg.folders}
  targetLabel={pickTargetLabel}
  onSelect={handleTargetPickResult}
/>

<style>
  .gw-center-cell {
    text-align: center;
  }

  .gw-cond-cell {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .gw-type-badge {
    display: inline-block;
    margin-right: 6px;
    padding: 1px 6px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface-variant);
    font-size: 11px;
    font-weight: 600;
    line-height: 16px;
  }

  .gw-cond-text {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    font-variant-numeric: tabular-nums;
  }

  .gw-list-note {
    margin-left: 6px;
    padding: 1px 5px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    font-size: 10px;
    font-weight: 600;
  }

  .gw-priority-foot {
    flex-shrink: 0;
    height: 26px;
    padding: 0 var(--wb-space-sm);
    display: flex;
    align-items: center;
    border-top: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
