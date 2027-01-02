<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity';
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.svelte';
  import { shellOpen } from '../../lib/shell';
  import { confirmDialog, nameDialog } from '../../lib/ui/dialog-service';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast } from '../../lib/ui/toast';
  import {
    AiIndepStrip,
    FolderRuleTable,
    RuleManagerToolbar,
    RuleStatusPill,
    type TrailingColumn,
  } from '../rules';
  import type { RulePillTone } from '../rules/rule-ui-types';
  import {
    addFolder,
    ancestors,
    base,
    collectExport,
    deleteFolder,
    deleteFolderSummary,
    deleteSelection,
    ensureAncestors,
    isSameOrDescendant,
    moveFolder,
    moveRules,
    norm,
    planImportFolders,
    renameFolder,
    reorderSiblingFolder,
    type FolderDropRef,
    type RuleDropRef,
  } from '../rules/rule-folder-tree';
  import {
    bindRuleIoShortcuts,
    downloadRulesJson,
    extractImportedPayload,
    pickJsonFile,
    readJsonFile,
  } from '../rules/rule-io';
  import {
    bumpScriptSync,
    SCRIPT_ADD_KEY,
    SCRIPT_BUMP_KEY,
    cleanupDeletedManagedFiles,
    copyScriptFile,
    defaultPythonScriptCode,
    generateScriptId,
    getInterceptors,
    getScriptEnv,
    getScriptFile,
    isExternalScript,
    managedScriptName,
    normalizePhase,
    putInterceptors,
    saveScriptFile,
    writeEditTarget,
    type ExtRule,
    type InterceptorsConfig,
    type ScriptEnvInfo,
  } from './script-api';
  import ScriptEnvModal from './ScriptEnvModal.svelte';
  import ScriptTemplatesModal from './ScriptTemplatesModal.svelte';
  import './script.css';

  interface Props {
    open?: boolean;
    mode?: 'modal' | 'window';
    refreshKey?: number;
    prefill?: Record<string, unknown> | null;
    testId?: string;
    onClose?: () => void;
    onPopout?: () => void;
    onEditScript?: (ruleId: string) => void;
    onOpenTemplates?: () => void;
    onOpenEnv?: () => void;
  }

  let {
    open = $bindable(false),
    mode = 'modal',
    refreshKey = 0,
    prefill = null,
    testId = 'script-list-modal',
    onClose,
    onPopout,
    onEditScript,
    onOpenTemplates,
    onOpenEnv,
  }: Props = $props();

  let cfg = $state<InterceptorsConfig>({ scriptEnabled: false, scriptFolders: [] });
  let rules = $state<ExtRule[]>([]);
  let loaded = $state(false);
  let loadError = $state('');
  let searchQuery = $state('');
  let openFolders = $state(new Set<string>());
  let selectedRuleIds = $state(new Set<string>());
  let selectedFolders = $state(new Set<string>());
  let touchedIds = $state(new Set<string>());
  let envInfo = $state<ScriptEnvInfo | null>(null);
  let aiRefreshKey = $state(0);

  let envModalOpen = $state(false);
  let tplModalOpen = $state(false);
  let loadSeq = 0;

  const scriptRules = $derived(rules.filter((r) => r.kind === 'script'));
  const folders = $derived(ensureAncestors(cfg.scriptFolders));

  const trailingColumns = $derived<TrailingColumn[]>([
    { id: 'match', label: t('sc.match_cond'), width: '38%' },
    { id: 'path', label: 'Python', width: '24%' },
  ]);

  const pyReady = $derived(Boolean(envInfo && !envInfo.pythonError));
  const pyFooterLabel = $derived.by(() => {
    if (!envInfo) return 'Python 3';
    if (envInfo.pythonError) return `Python: ${envInfo.pythonError}`;
    const ver = (envInfo.pythonVersion || '').trim();
    return /^python\b/i.test(ver) ? ver : ver ? `Python ${ver}` : 'Python 3';
  });

  function folderOf(rule: ExtRule): string {
    const fp = rule.folder ? norm(rule.folder) : '';
    return fp && folders.includes(fp) ? fp : '';
  }

  function phaseMeta(raw: string | undefined): { label: string; tone: RulePillTone } {
    const p = normalizePhase(raw);
    if (p === 'request') return { label: t('sc.phase_req_short'), tone: 'primary' };
    if (p === 'response') return { label: t('sc.phase_resp_short'), tone: 'success' };
    return { label: t('sc.phase_both_short'), tone: 'tertiary' };
  }

  async function reloadList(): Promise<void> {
    const seq = ++loadSeq;
    loadError = '';
    try {
      const res = await getInterceptors();
      if (seq !== loadSeq) return;
      cfg = {
        ...res?.config,
        scriptFolders: Array.isArray(res?.config?.scriptFolders) ? res.config.scriptFolders : [],
      };
      rules = Array.isArray(res?.rules) ? res.rules : [];
      loaded = true;
    } catch (e) {
      if (seq !== loadSeq) return;
      const msg = e instanceof Error ? e.message : String(e);
      loadError = t('mr.load_fail', { msg });
    }
  }

  async function refreshEnv(): Promise<void> {
    try {
      envInfo = await getScriptEnv();
    } catch {
      envInfo = null;
    }
  }

  let lastScriptPrefillKey = '';

  $effect(() => {
    const active = mode === 'window' || open;
    void refreshKey;
    if (!active) return;
    untrack(() => {
      void reloadList();
      void refreshEnv();
    });
    const offIo = bindRuleIoShortcuts(window, {
      onImport: () => void handleImport(),
      onExport: () => void handleExport(),
    });
    const onStorage = (ev: StorageEvent): void => {
      if (ev.key === SCRIPT_BUMP_KEY || ev.key === SCRIPT_ADD_KEY) {
        void reloadList();
        void refreshEnv();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      offIo();
      window.removeEventListener('storage', onStorage);
    };
  });

  $effect(() => {
    const active = mode === 'window' || open;
    if (!active || !prefill) return;
    const hostVal = typeof prefill.value === 'string' ? prefill.value.trim() : '';
    const key = `${String(prefill.kind ?? '')}:${String(prefill.ts ?? '')}:${hostVal}`;
    if (key === lastScriptPrefillKey || !hostVal) return;
    lastScriptPrefillKey = key;
    searchQuery = hostVal;
  });

  async function persistScripts(
    nextScripts: ExtRule[],
    extraCfg?: Partial<InterceptorsConfig>,
    toastMsg?: string,
  ): Promise<boolean> {
    ++loadSeq;
    try {
      const res = await putInterceptors({
        rulesKind: 'script',
        rules: nextScripts,
        ...(extraCfg ? { config: extraCfg } : {}),
      });
      if (res?.config) cfg = res.config;
      if (res?.rules) rules = res.rules;
      bumpScriptSync();
      aiRefreshKey++;
      if (toastMsg) toast(toastMsg);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('common.save_failed', { msg }));
      await reloadList();
      return false;
    }
  }

  async function handleToggleMaster(next: boolean): Promise<void> {
    cfg = { ...cfg, scriptEnabled: next };
    try {
      const res = await putInterceptors({ config: { scriptEnabled: next } });
      if (res?.config) cfg = res.config;
      bumpScriptSync();
      toast(next ? t('sc.script_on') : t('sc.script_off'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('common.save_failed', { msg }));
      await reloadList();
    }
  }

  function openEditorFor(id: string): void {
    writeEditTarget(id);
    if (onEditScript) {
      onEditScript(id);
      return;
    }
    void shellOpen.scriptEdit({
      onUnavailable: () => toast(t('sc.desktop_only_ed')),
    });
  }

  function openTemplates(): void {
    if (onOpenTemplates) {
      onOpenTemplates();
      return;
    }
    tplModalOpen = true;
  }

  function openEnv(): void {
    if (onOpenEnv) {
      onOpenEnv();
      return;
    }
    envModalOpen = true;
  }

  async function handleNewRule(folder = ''): Promise<void> {
    if (!loaded) {
      await reloadList();
      if (!loaded) return;
    }
    const id = generateScriptId();
    const fileName = `${id}.py`;
    const draft: ExtRule = {
      id,
      kind: 'script',
      enabled: false,
      name: t('rl.unnamed'),
      method: 'ANY',
      url: '',
      filter: '',
      script: `scripts/${fileName}`,
      runtime: 'python',
      phase: 'both',
      folder,
    };
    try {
      await saveScriptFile(fileName, defaultPythonScriptCode());
      const latest = await getInterceptors();
      const freshScripts = (latest?.rules ?? []).filter((r) => r.kind === 'script' && r.id !== id);
      const ok = await persistScripts([draft, ...freshScripts]);
      if (!ok) return;
      selectedRuleIds = new Set([id]);
      selectedFolders = new Set();
      if (folder) {
        openFolders = new Set([...openFolders, ...ancestors(folder), folder]);
      }
      openEditorFor(id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('sc.new_fail', { msg }));
      await reloadList();
    }
  }

  async function handleToggleRuleEnabled(rule: ExtRule, wantEnabled: boolean): Promise<void> {
    if (wantEnabled && !String(rule.url || rule.filter || '').trim()) {
      toast(t('sc.fill_url_one'));
      return;
    }
    const nextScripts = scriptRules.map((r) =>
      r.id === rule.id ? { ...r, enabled: wantEnabled } : r,
    );
    await persistScripts(
      nextScripts,
      undefined,
      wantEnabled
        ? t('sc.enabled_skip', { n: 1, skip: '' })
        : t('sc.disabled_n', { n: 1 }),
    );
  }

  async function handleToggleFolderEnabled(path: string, wantEnabled: boolean): Promise<void> {
    const kids = scriptRules.filter((r) => isSameOrDescendant(folderOf(r), path));
    if (kids.length === 0) {
      toast(t('rl.folder_no_rules'));
      return;
    }
    if (wantEnabled) {
      const readyIds = new Set(
        kids.filter((r) => Boolean(String(r.url || r.filter || '').trim())).map((r) => r.id),
      );
      const skipped = kids.length - readyIds.size;
      if (readyIds.size === 0) {
        toast(t('sc.fill_url_multi'));
        return;
      }
      const nextScripts = scriptRules.map((r) =>
        readyIds.has(r.id) ? { ...r, enabled: true } : r,
      );
      await persistScripts(
        nextScripts,
        undefined,
        t('sc.enabled_skip', {
          n: readyIds.size,
          skip: skipped > 0 ? t('sc.skip_no_url', { n: skipped }) : '',
        }),
      );
      return;
    }
    const kidIds = new Set(kids.map((r) => r.id));
    const nextScripts = scriptRules.map((r) =>
      kidIds.has(r.id) ? { ...r, enabled: false } : r,
    );
    await persistScripts(nextScripts, undefined, t('sc.disabled_n', { n: kids.length }));
  }

  async function handleDuplicateRule(rule: ExtRule): Promise<void> {
    const copyId = generateScriptId();
    const copy: ExtRule = {
      ...rule,
      id: copyId,
      runtime: 'python',
      phase: normalizePhase(rule.phase),
      name: `${rule.name || t('rl.unnamed')}${t('rl.copy_suffix')}`,
    };
    try {
      const srcManaged = managedScriptName(rule.script);
      if (srcManaged) {
        const dstName = `${copyId}.py`;
        copy.script = `scripts/${dstName}`;
        await copyScriptFile(srcManaged, dstName);
      }
      const idx = scriptRules.findIndex((r) => r.id === rule.id);
      const nextScripts = [...scriptRules];
      nextScripts.splice(idx >= 0 ? idx + 1 : 0, 0, copy);
      await persistScripts(nextScripts, undefined, t('rl.duplicated'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('sc.create_fail', { msg }));
    }
  }

  async function handleRenameRule(rule: ExtRule): Promise<void> {
    const nextName = await nameDialog({
      title: t('sc.name_req'),
      initialValue: rule.name || '',
      placeholder: t('rl.unnamed'),
    });
    if (nextName === null) return;
    const trimmed = nextName.trim() || t('rl.unnamed');
    if (trimmed === rule.name) return;
    const nextScripts = scriptRules.map((r) =>
      r.id === rule.id ? { ...r, name: trimmed } : r,
    );
    await persistScripts(nextScripts, undefined, t('sc.renamed'));
  }

  async function handleMoveRuleDir(rule: ExtRule, dir: -1 | 1): Promise<void> {
    const list = [...scriptRules];
    const i = list.findIndex((r) => r.id === rule.id);
    if (i < 0) return;
    const f = folderOf(list[i]);
    let j = i + dir;
    while (j >= 0 && j < list.length && folderOf(list[j]) !== f) j += dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    await persistScripts(list);
  }

  function trErr(errKey: string): string {
    return t(errKey as 'rl.folder_exists');
  }

  async function handleNewFolder(parentPath = ''): Promise<void> {
    const par = norm(parentPath);
    const name = await nameDialog({
      title: par ? t('rl.new_subfolder') : t('rl.new_folder'),
      label: t('sc.name_req'),
    });
    if (!name) return;
    const res = addFolder(folders, par, name);
    if (!res.ok) {
      toast(trErr(res.errKey));
      return;
    }
    const nextOpen = new SvelteSet(openFolders);
    if (par) nextOpen.add(par);
    nextOpen.add(res.path);
    openFolders = nextOpen;
    try {
      const saved = await putInterceptors({ config: { scriptFolders: res.folders } });
      if (saved?.config) cfg = saved.config;
      bumpScriptSync();
      toast(t('rl.folder_created', { name: res.path }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('sc.create_fail', { msg }));
    }
  }

  async function handleRenameFolder(oldPath: string): Promise<void> {
    const name = await nameDialog({
      title: t('rl.rename_folder'),
      label: t('sc.name_req'),
      initialValue: base(oldPath),
    });
    if (!name) return;
    const nextOpen = new SvelteSet(openFolders);
    const nextSel = new Set(selectedFolders);
    const clonedRules = scriptRules.map((r) => ({ ...r }));
    const res = renameFolder(folders, clonedRules, oldPath, name, {
      getFolder: folderOf,
      setFolder: (r, fp) => {
        r.folder = fp;
      },
      openSet: nextOpen,
      selSet: nextSel,
    });
    if (!res.ok) {
      toast(trErr(res.errKey));
      return;
    }
    if (res.newPath === oldPath) return;
    openFolders = nextOpen;
    selectedFolders = nextSel;
    await persistScripts(
      clonedRules,
      { scriptFolders: res.folders },
      t('rl.renamed_to', { name: res.newPath }),
    );
  }

  async function handleMoveFolderDir(path: string, dir: -1 | 1): Promise<void> {
    const res = reorderSiblingFolder(folders, path, dir);
    if (!res.ok) {
      toast(trErr(res.errKey));
      return;
    }
    try {
      const saved = await putInterceptors({ config: { scriptFolders: res.folders } });
      if (saved?.config) cfg = saved.config;
      bumpScriptSync();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('common.save_failed', { msg }));
    }
  }

  async function handleDeleteSelection(ruleIds: string[], folderPaths: string[]): Promise<void> {
    if (ruleIds.length === 0 && folderPaths.length === 0) return;
    const prevScripts = [...scriptRules];

    if (folderPaths.length === 1 && ruleIds.length === 0) {
      const f0 = folderPaths[0];
      const sum = deleteFolderSummary(folders, scriptRules, f0, folderOf);
      let msg = t('rl.del_folder', { name: f0 });
      if (sum.subFolderCount > 0 && sum.ruleCount > 0) {
        msg = t('rl.del_folder_tree', {
          name: f0,
          folders: sum.subFolderCount,
          rules: sum.ruleCount,
        });
      } else if (sum.subFolderCount > 0) {
        msg = t('rl.del_folder_subfolders', { name: f0, folders: sum.subFolderCount });
      } else if (sum.ruleCount > 0) {
        msg = t('sc.del_folder_scripts', { name: f0, n: sum.ruleCount });
      }
      const ok = await confirmDialog({ text: msg, okVariant: 'danger' });
      if (!ok) return;
      const nextOpen = new SvelteSet(openFolders);
      const nextSelF = new Set(selectedFolders);
      const res = deleteFolder(folders, scriptRules, f0, {
        getFolder: folderOf,
        openSet: nextOpen,
        selSet: nextSelF,
      });
      openFolders = nextOpen;
      selectedFolders = nextSelF;
      const keptIds = new Set(res.rules.map((r) => r.id));
      const deleted = prevScripts.filter((r) => !keptIds.has(r.id));
      if (await persistScripts(res.rules, { scriptFolders: res.folders }, t('rl.folder_deleted', { name: f0 }))) {
        void cleanupDeletedManagedFiles(deleted, rules);
      }
      return;
    }

    if (folderPaths.length > 0) {
      const parts = [t('rl.n_folders', { n: folderPaths.length })];
      if (ruleIds.length > 0) parts.push(t('sc.n_scripts', { n: ruleIds.length }));
      const joined = parts.join(t('rl.and_join'));
      const ok = await confirmDialog({
        text: t('rl.del_selected_confirm', { items: joined }),
        okVariant: 'danger',
      });
      if (!ok) return;
      const nextOpen = new SvelteSet(openFolders);
      const nextSelF = new Set(selectedFolders);
      const res = deleteSelection(folders, scriptRules, folderPaths, ruleIds, {
        getFolder: folderOf,
        openSet: nextOpen,
        selSet: nextSelF,
      });
      openFolders = nextOpen;
      selectedFolders = new Set();
      selectedRuleIds = new Set();
      const keptIds = new Set(res.rules.map((r) => r.id));
      const deleted = prevScripts.filter((r) => !keptIds.has(r.id));
      if (await persistScripts(res.rules, { scriptFolders: res.folders }, t('rl.deleted_items', { items: joined }))) {
        void cleanupDeletedManagedFiles(deleted, rules);
      }
      return;
    }

    const first = scriptRules.find((r) => r.id === ruleIds[0]);
    const msg =
      ruleIds.length === 1
        ? t('sc.del_one_script', { name: first?.name || t('rl.unnamed') })
        : t('sc.del_n_scripts', { n: ruleIds.length });
    const ok = await confirmDialog({ text: msg, okVariant: 'danger' });
    if (!ok) return;
    const idSet = new Set(ruleIds);
    const deleted = prevScripts.filter((r) => idSet.has(r.id));
    const kept = prevScripts.filter((r) => !idSet.has(r.id));
    selectedRuleIds = new Set();
    if (await persistScripts(kept, undefined, t('rl.deleted_n_rules', { n: ruleIds.length }))) {
      void cleanupDeletedManagedFiles(deleted, rules);
    }
  }

  async function handleDropRules(ids: string[], destFolder: string, ref: RuleDropRef): Promise<void> {
    if (ids.length === 0) return;
    const dest = norm(destFolder);
    const rOpts =
      ref && ref.refId
        ? ref.pos === 'before'
          ? { insertBeforeId: ref.refId }
          : { insertAfterId: ref.refId }
        : {};
    const moved = moveRules(
      scriptRules.map((r) => ({ ...r })),
      ids,
      dest,
      {
        ...rOpts,
        getFolder: folderOf,
        setFolder: (r, fp) => {
          r.folder = fp;
        },
      },
    );
    if (dest) {
      openFolders = new Set([...openFolders, ...ancestors(dest), dest]);
    }
    const destName = dest || t('rl.root_dir');
    const toastMsg =
      ids.length === 1
        ? dest
          ? t('rl.moved_to', { dest: destName })
          : t('rl.moved_root')
        : t('rl.moved_n', { n: ids.length, dest: destName, skip: '' });
    await persistScripts(moved.rules, undefined, toastMsg);
  }

  async function handleDropFolder(srcFolder: string, destParent: string, ref: FolderDropRef): Promise<void> {
    const nextOpen = new SvelteSet(openFolders);
    const nextSelF = new Set(selectedFolders);
    const clonedRules = scriptRules.map((r) => ({ ...r }));
    const res = moveFolder(folders, clonedRules, srcFolder, destParent, {
      ...(ref ?? {}),
      getFolder: folderOf,
      setFolder: (r, fp) => {
        r.folder = fp;
      },
      openSet: nextOpen,
      selSet: nextSelF,
    });
    if (!res.ok) {
      if (res.errKey) toast(trErr(res.errKey));
      return;
    }
    openFolders = nextOpen;
    selectedFolders = nextSelF;
    const destName = destParent || t('rl.root_dir');
    await persistScripts(
      clonedRules,
      { scriptFolders: res.folders },
      destParent ? t('rl.moved_to', { dest: destName }) : t('rl.moved_root'),
    );
  }

  async function handleExport(): Promise<void> {
    const scoped = selectedRuleIds.size > 0 || selectedFolders.size > 0;
    const exported = collectExport(
      folders,
      scriptRules,
      Array.from(selectedFolders),
      Array.from(selectedRuleIds),
      { scoped, getFolder: folderOf },
    );
    if (exported.rules.length === 0 && selectedFolders.size === 0) {
      toast(t('sc.no_export_scripts'));
      return;
    }
    try {
      const filesMap: Record<string, string> = {};
      const managedNames = Array.from(
        new Set(exported.rules.map((r) => managedScriptName(r.script)).filter(Boolean)),
      );
      await Promise.all(
        managedNames.map(async (mn) => {
          try {
            const f = await getScriptFile(mn);
            if (f?.exists) filesMap[`scripts/${mn}`] = f.content || '';
          } catch {
            /* skip unreadable */
          }
        }),
      );
      const data = {
        version: 3,
        folders: exported.folders,
        scripts: exported.rules,
        files: filesMap,
      };
      const fileName =
        selectedFolders.size === 1
          ? `${Array.from(selectedFolders)[0].replace(/[\\/:*?"<>|]/g, '_')}.config.json`
          : 'qing-scripts.config.json';
      await downloadRulesJson(fileName, data);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('sc.export_fail', { msg }));
    }
  }

  async function handleImport(): Promise<void> {
    const file = await pickJsonFile('.config,.json,application/json');
    if (!file) return;
    const parsed = await readJsonFile<Record<string, unknown>>(file);
    if (!parsed.ok || !parsed.data) {
      toast(t('rl.invalid_json_file'));
      return;
    }
    const payload = extractImportedPayload<ExtRule>(parsed.data, 'scripts');
    const fallbackPayload = payload.ok ? payload : extractImportedPayload<ExtRule>(parsed.data, 'rules');
    if (!fallbackPayload.ok) {
      toast(t('sc.no_arr_in_file'));
      return;
    }
    try {
      const rawData = parsed.data;
      const filesMap =
        rawData && typeof rawData === 'object' && rawData.files && typeof rawData.files === 'object'
          ? (rawData.files as Record<string, unknown>)
          : null;
      const plan = planImportFolders(folders, fallbackPayload.folders);
      const nextFolders = ensureAncestors([...folders, ...plan.addedFolders]);
      const nextOpen = new SvelteSet([...openFolders, ...plan.addedFolders]);

      const usedIds = new SvelteSet(rules.map((r) => r.id));
      const usedManaged = new SvelteSet(
        scriptRules.map((r) => managedScriptName(r.script)).filter(Boolean),
      );

      const uploads: Promise<unknown>[] = [];
      const added: ExtRule[] = [];

      for (const orig of fallbackPayload.rules) {
        const origScript = String(orig.script || '');
        const origManaged = managedScriptName(origScript);
        const collided = !orig.id || usedIds.has(orig.id);
        const nextId = collided ? generateScriptId() : orig.id;
        usedIds.add(nextId);

        let content: string | null = null;
        if (filesMap) {
          if (Object.prototype.hasOwnProperty.call(filesMap, origScript)) {
            content = String(filesMap[origScript] ?? '');
          } else if (origManaged && Object.prototype.hasOwnProperty.call(filesMap, `scripts/${origManaged}`)) {
            content = String(filesMap[`scripts/${origManaged}`] ?? '');
          } else if (origManaged && Object.prototype.hasOwnProperty.call(filesMap, origManaged)) {
            content = String(filesMap[origManaged] ?? '');
          }
        }

        let nextScript = origScript;
        if (!nextScript) {
          nextScript = `scripts/${nextId}.py`;
        } else if (origManaged && (collided || usedManaged.has(origManaged))) {
          nextScript = `scripts/${nextId}.py`;
        }
        const dstManaged = managedScriptName(nextScript);
        if (dstManaged) usedManaged.add(dstManaged);
        if (content !== null && dstManaged) {
          uploads.push(saveScriptFile(dstManaged, content));
        }

        const mappedFolder = plan.mapFolder(String(orig.folder || ''));
        if (mappedFolder) nextOpen.add(mappedFolder);

        added.push({
          ...orig,
          id: nextId,
          kind: 'script',
          runtime: 'python',
          phase: normalizePhase(orig.phase),
          script: nextScript,
          folder: mappedFolder,
        });
      }

      await Promise.all(uploads);
      openFolders = nextOpen;
      await persistScripts(
        [...scriptRules, ...added],
        { scriptFolders: nextFolders },
        t('mr.imported_n', { n: added.length }),
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('mr.import_fail', { msg }));
    }
  }
</script>

{#snippet listContent()}
  <div class="qs-list-shell" data-testid={`${testId}-shell`}>
    <RuleManagerToolbar
      title={t('sc.win_list')}
      masterEnabled={Boolean(cfg.scriptEnabled)}
      masterTip={t('sc.enable_script')}
      bind:searchQuery
      newLabel={t('sc.new_btn')}
      testIdPrefix="qs"
      onToggleMaster={(next) => void handleToggleMaster(next)}
      onNew={() => void handleNewRule('')}
      onNewFolder={() => void handleNewFolder('')}
      onImport={() => void handleImport()}
      onExport={() => void handleExport()}
    >
      {#snippet utilitySlot()}
        <button
          type="button"
          class="rm-btn qs-btn-sm"
          data-tip={t('sc.tpl_btn_tip')}
          data-testid="qs-templates-btn"
          onclick={openTemplates}
        >
          <Icon name="ic_action_folder_bookmark" />
          <span>{t('sc.tpl_btn_tip')}</span>
        </button>
        <button
          type="button"
          class="rm-btn qs-btn-sm"
          data-tip={t('sc.script_env')}
          data-testid="qs-env-btn"
          onclick={openEnv}
        >
          <span
            class="qs-env-dot"
            class:ready={pyReady}
            class:err={Boolean(envInfo?.pythonError)}
            aria-hidden="true"
          ></span>
          <span>{t('sc.script_env')}</span>
        </button>
      {/snippet}
    </RuleManagerToolbar>

    {#if loadError}
      <div class="qs-msg-empty" data-testid="qs-load-error">{loadError}</div>
    {:else}
      <FolderRuleTable
        {folders}
        rules={scriptRules}
        {openFolders}
        {selectedRuleIds}
        {selectedFolders}
        touchedRuleIds={touchedIds}
        masterEnabled={Boolean(cfg.scriptEnabled)}
        {searchQuery}
        nameHeader={t('sc.name_req')}
        emptyText={searchQuery.trim() ? t('sc.no_match_found') : t('sc.empty_scripts')}
        {trailingColumns}
        testIdPrefix="qs"
        getId={(r) => r.id}
        getName={(r) => r.name || t('rl.unnamed')}
        getFolder={folderOf}
        isEnabled={(r) => r.enabled !== false}
        matchRule={(r, q) =>
          (r.name || '').toLowerCase().includes(q) ||
          (r.url || '').toLowerCase().includes(q) ||
          (r.filter || '').toLowerCase().includes(q) ||
          (r.script || '').toLowerCase().includes(q)}
        onToggleOpenFolder={(path) => {
          const next = new Set(openFolders);
          if (next.has(path)) next.delete(path);
          else next.add(path);
          openFolders = next;
        }}
        onToggleFolderEnabled={(path, want) => void handleToggleFolderEnabled(path, want)}
        onToggleRuleEnabled={(rule, want) => void handleToggleRuleEnabled(rule, want)}
        onSelectionChange={(rIds, fPaths) => {
          selectedRuleIds = rIds;
          selectedFolders = fPaths;
        }}
        onEditRule={(rule) => openEditorFor(rule.id)}
        onDuplicateRule={(rule) => void handleDuplicateRule(rule)}
        onRenameRule={(rule) => void handleRenameRule(rule)}
        onMoveRuleDir={(rule, dir) => void handleMoveRuleDir(rule, dir)}
        onNewRule={(folder) => void handleNewRule(folder)}
        onNewFolder={(par) => void handleNewFolder(par)}
        onRenameFolder={(path) => void handleRenameFolder(path)}
        onMoveFolderDir={(path, dir) => void handleMoveFolderDir(path, dir)}
        onDeleteSelection={(rIds, fPaths) => void handleDeleteSelection(rIds, fPaths)}
        onDropRules={(ids, dest, ref) => void handleDropRules(ids, dest, ref)}
        onDropFolder={(src, dest, ref) => void handleDropFolder(src, dest, ref)}
        onImport={() => void handleImport()}
        onExport={() => void handleExport()}
      >
        {#snippet trailingCells(rule)}
          {@const pm = phaseMeta(rule.phase)}
          {@const urlVal = String(rule.url || '').trim()}
          {@const fltVal = String(rule.filter || '').trim()}
          {@const ext = isExternalScript(rule)}
          <td>
            <div class="qs-cond-cell">
              <RuleStatusPill label={pm.label} tone={pm.tone} />
              {#if urlVal}
                <span class="qs-cond-text" data-tip={urlVal}>{urlVal}</span>
              {:else if fltVal}
                <RuleStatusPill label={t('sc.filter_badge')} tone="warning" />
                <span class="qs-cond-text" data-tip={fltVal}>{fltVal}</span>
              {:else}
                <span class="qs-cond-empty">{t('sc.no_match_cfg')}</span>
              {/if}
              {#if ext}
                <RuleStatusPill label={t('sc.external_badge')} tone="neutral" />
              {/if}
            </div>
          </td>
          <td>
            <div class="qs-path-cell" data-tip={rule.script || ''}>
              {rule.script || ''}
            </div>
          </td>
        {/snippet}
      </FolderRuleTable>
    {/if}

    <AiIndepStrip
      feature="script"
      refreshKey={aiRefreshKey}
      testId="qs-ai-strip"
      onTouchedLoaded={(ids) => {
        touchedIds = new Set(ids);
      }}
    />

    <!-- Python-ONLY runtime status footer -->
    <footer class="qs-list-foot" data-testid="qs-list-footer">
      <div class="qs-list-foot-left">
        <button
          type="button"
          class="qs-list-foot-btn"
          class:has-err={Boolean(envInfo?.pythonError)}
          data-tip={t('sc.script_env')}
          data-testid="qs-footer-env-btn"
          onclick={openEnv}
        >
          <span
            class="qs-env-dot"
            class:ready={pyReady}
            class:err={Boolean(envInfo?.pythonError)}
            aria-hidden="true"
          ></span>
          <span>{pyFooterLabel}</span>
        </button>
      </div>
      <span data-testid="qs-footer-count">{t('sc.n_scripts', { n: scriptRules.length })}</span>
    </footer>
  </div>

  {#if !onOpenEnv}
    <ScriptEnvModal
      bind:open={envModalOpen}
      mode="modal"
      onSaved={(info) => {
        envInfo = info;
      }}
    />
  {/if}
  {#if !onOpenTemplates}
    <ScriptTemplatesModal
      bind:open={tplModalOpen}
      mode="modal"
      onRuleCreated={(id) => {
        tplModalOpen = false;
        void reloadList();
        openEditorFor(id);
      }}
    />
  {/if}
{/snippet}

{#if mode === 'window'}
  {@render listContent()}
{:else}
  <ModalShell
    bind:open
    tier="rule-list"
    title={t('sc.win_list')}
    width="880px"
    height="620px"
    maxWidth="96vw"
    maxHeight="92vh"
    {testId}
    {onPopout}
    onClose={() => onClose?.()}
  >
    {@render listContent()}
  </ModalShell>
{/if}
