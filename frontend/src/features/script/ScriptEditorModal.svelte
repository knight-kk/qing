<script lang="ts">
  import type { Extension } from '@codemirror/state';
  import { SvelteSet } from 'svelte/reactivity';
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.svelte';
  import { hasNativeDialogs, probeNativeDialogs } from '../../lib/native';
  import { downloadFile, registerSaveHandler } from '../../lib/save';
  import { shellOpen } from '../../lib/shell';
  import { copyText } from '../../lib/ui/clipboard';
  import { nameDialog } from '../../lib/ui/dialog-service';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import Qsel from '../../lib/ui/Qsel.svelte';
  import { toast } from '../../lib/ui/toast';
  import { MatchConditionField, RuleStatusPill, SegmentedControl } from '../rules';
  import type { RulePillTone } from '../rules/rule-ui-types';
  import RuleCodeEditor from '../rules/RuleCodeEditor.svelte';
  import type { CursorPosition } from '../rules/code-editor-loader';
  import {
    createPythonIntellisense,
    type DiagStats,
    type PythonIntellisenseHandle,
  } from './python-intellisense';
  import {
    buildScriptLogsStreamUrl,
    bumpScriptSync,
    clearScriptLogs,
    consumeTemplateInsert,
    defaultPythonScriptCode,
    diffHeaderPairs,
    formatLogTime,
    generateTemplateId,
    getInterceptors,
    getRecentFlows,
    getScriptFile,
    getScriptFileByRule,
    getScriptLogs,
    getScriptTemplates,
    isPickfileUnsupported,
    managedScriptName,
    normalizePhase,
    nowTimestamp,
    pickLocalFile,
    putInterceptors,
    readEditTarget,
    runScriptDryRun,
    saveScriptFile,
    saveScriptTemplates,
    SCRIPT_CONSOLE_WIDTH_KEY,
    SCRIPT_TPL_INSERT_KEY,
    truncBody,
    upsertInterceptor,
    type ExtRule,
    type ScriptDryRunResult,
    type ScriptDryRunSnapshot,
    type ScriptLogEntry,
    type ScriptLogFilter,
    type ScriptPhase,
    type ScriptRecentFlowItem,
  } from './script-api';
  import './script.css';

  interface Props {
    open?: boolean;
    mode?: 'modal' | 'window';
    ruleId?: string;
    initialCode?: string;
    testId?: string;
    onClose?: () => void;
    onPopout?: () => void;
    onSaved?: (rule: ExtRule) => void;
    onOpenTemplates?: () => void;
  }

  let {
    open = $bindable(false),
    mode = 'modal',
    ruleId = '',
    initialCode = '',
    testId = 'script-editor-modal',
    onClose,
    onPopout,
    onSaved,
    onOpenTemplates,
  }: Props = $props();

  export function insertCode(code: string): boolean {
    if (!code) return false;
    if (external) {
      toast(t('sc.external_ro', { path: extPath || rule?.script || '' }));
      return false;
    }
    codeDraft = code;
    codeDirty = true;
    toast(t('sc.tpl_inserted'));
    return true;
  }

  let rule = $state<ExtRule | null>(null);
  let managedFile = $state('');
  let external = $state(false);
  let extPath = $state('');
  let banner = $state('');
  let bannerIsErr = $state(false);
  let loadError = $state('');
  let loading = $state(false);
  let saving = $state(false);

  let nameDraft = $state('');
  let enabledDraft = $state(false);
  let phaseDraft = $state<ScriptPhase>('both');
  let matchMode = $state<'url' | 'filter'>('url');
  let methodDraft = $state('ANY');
  let urlDraft = $state('');
  let filterDraft = $state('');
  let filterValid = $state(true);
  let filterErr = $state('');
  let codeDraft = $state('');

  let codeDirty = $state(false);
  let ruleDirty = $state(false);
  const dirty = $derived(codeDirty || ruleDirty);

  let canBindLocal = $state(false);
  let cursorPos = $state<CursorPosition>({ line: 1, col: 1 });
  let diagStats = $state<DiagStats | null>(null);
  let intelExtensions = $state<Extension[]>([]);
  let intelHandle: PythonIntellisenseHandle | null = null;

  // Console & SSE state
  let consoleOpen = $state(true);
  let consoleWidth = $state(readSavedConsoleWidth());
  let resizing = $state(false);
  let logs = $state<ScriptLogEntry[]>([]);
  let logFilter = $state<ScriptLogFilter>('all');
  let sseState = $state<'idle' | 'on' | 'off'>('idle');
  let sseSource: EventSource | null = null;
  const logIds = new SvelteSet<string>();

  // Dry-Run state
  let dryRunOpen = $state(false);
  let dryRunSrc = $state<'sample' | 'recent'>('sample');
  let dryRunPhase = $state<ScriptPhase>('both');
  let dryRunRunning = $state(false);
  let dryRunResult = $state<ScriptDryRunResult | null>(null);
  let recentFlows = $state<ScriptRecentFlowItem[]>([]);
  let recentFlowId = $state('');
  let sampleMethod = $state('GET');
  let sampleUrl = $state('https://httpbin.org/get');
  let sampleStatus = $state('200');
  let sampleReqBody = $state('');
  let sampleRespBody = $state('{"ok": true}');

  let loadSeq = 0;

  function readSavedConsoleWidth(): number {
    try {
      const w = parseInt(localStorage.getItem(SCRIPT_CONSOLE_WIDTH_KEY) || '', 10);
      if (w >= 220 && w <= 900) return w;
    } catch {
      /* ignore */
    }
    return 360;
  }

  function persistConsoleWidth(w: number): void {
    try {
      localStorage.setItem(SCRIPT_CONSOLE_WIDTH_KEY, String(Math.round(w)));
    } catch {
      /* ignore */
    }
  }

  const activeMatchText = $derived(
    matchMode === 'filter' ? filterDraft.trim() : urlDraft.trim(),
  );

  const canSave = $derived.by(() => {
    if (!rule || saving) return false;
    if (!enabledDraft) return true;
    if (!activeMatchText) return false;
    if (matchMode === 'filter' && !filterValid) return false;
    return true;
  });

  const diagText = $derived.by(() => {
    if (!diagStats) return '';
    if (diagStats.errors > 0 && diagStats.warnings > 0) {
      return t('sc.intel_badge_both', { errors: diagStats.errors, warnings: diagStats.warnings });
    }
    if (diagStats.errors > 0) return t('sc.intel_badge_errors', { n: diagStats.errors });
    if (diagStats.warnings > 0) return t('sc.intel_badge_warnings', { n: diagStats.warnings });
    return t('sc.intel_badge_ok');
  });

  const diagTone = $derived.by(() => {
    if (!diagStats) return 'ok';
    if (diagStats.errors > 0) return 'err';
    if (diagStats.warnings > 0) return 'warn';
    return 'ok';
  });

  const phaseOptions = $derived([
    { value: 'both', text: t('sc.phase_both') },
    { value: 'request', text: t('sc.phase_req') },
    { value: 'response', text: t('sc.phase_resp') },
  ]);

  const methodOptions = [
    'ANY', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS',
  ].map((m) => ({ value: m, text: m }));

  const sampleMethodOptions = [
    'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS',
  ].map((m) => ({ value: m, text: m }));

  const matchModeOptions = $derived([
    { value: 'url', label: t('sc.match_mode_url'), testId: `${testId}-match-mode-url` },
    { value: 'filter', label: t('sc.match_mode_filter'), testId: `${testId}-match-mode-filter` },
  ]);

  const dryRunSrcOptions = $derived([
    { value: 'sample', label: t('sc.dr_src_sample'), testId: `${testId}-dr-src-sample` },
    { value: 'recent', label: t('sc.dr_src_recent'), testId: `${testId}-dr-src-recent` },
  ]);

  const recentFlowOptions = $derived.by(() => {
    if (recentFlows.length === 0) {
      return [{ value: '', text: t('sc.dr_recent_empty') }];
    }
    return [
      { value: '', text: t('sc.dr_recent_pick') },
      ...recentFlows.map((it) => {
        const raw = [it.statusCode || '', it.method || '', it.url || ''].filter(Boolean).join(' ');
        return { value: it.id, text: raw.length > 72 ? `${raw.slice(0, 72)}...` : raw };
      }),
    ];
  });

  const filteredLogs = $derived.by(() => {
    if (logFilter === 'errors') {
      return logs.filter((it) => it.action === 'error' || Boolean(it.error));
    }
    if (logFilter === 'dryrun') {
      return logs.filter((it) => Boolean(it.dryRun) || it.phase === 'dryrun');
    }
    return logs;
  });

  const resolvedTargetId = $derived.by(() => {
    if (ruleId) return ruleId;
    if (typeof window !== 'undefined') {
      try {
        const q = new URLSearchParams(window.location.search).get('id');
        if (q) return q;
      } catch {
        /* ignore */
      }
      return readEditTarget();
    }
    return '';
  });

  function actionBadge(action: string): { label: string; tone: RulePillTone } {
    const a = String(action || 'noop').toLowerCase();
    if (a === 'modified') return { label: t('sc.act_modified'), tone: 'primary' };
    if (a === 'mock') return { label: t('sc.act_mock'), tone: 'tertiary' };
    if (a === 'killed') return { label: t('sc.act_killed'), tone: 'warning' };
    if (a === 'error') return { label: t('sc.act_error'), tone: 'error' };
    return { label: t('sc.act_noop'), tone: 'neutral' };
  }

  function phaseBadge(phase: string): { label: string; tone: RulePillTone } {
    const p = String(phase || 'both').toLowerCase();
    if (p === 'request') return { label: t('sc.phase_req_short'), tone: 'primary' };
    if (p === 'response') return { label: t('sc.phase_resp_short'), tone: 'success' };
    if (p === 'dryrun') return { label: t('sc.phase_dryrun'), tone: 'warning' };
    return { label: t('sc.phase_both_short'), tone: 'tertiary' };
  }

  function closeLogStream(): void {
    if (sseSource) {
      try {
        sseSource.close();
      } catch {
        /* ignore */
      }
      sseSource = null;
    }
    sseState = 'off';
  }

  function appendLogs(entries: ScriptLogEntry[], prepend: boolean): void {
    let changed = false;
    const next = [...logs];
    for (const it of entries) {
      if (!it) continue;
      const key =
        it.id != null
          ? String(it.id)
          : `${it.timeMs}|${it.flowId || ''}|${it.phase}|${it.action}`;
      if (logIds.has(key)) continue;
      logIds.add(key);
      if (prepend) next.unshift(it);
      else next.push(it);
      changed = true;
    }
    if (changed) {
      logs = next.length > 300 ? next.slice(0, 300) : next;
    }
  }

  function loadAndStreamLogs(id: string): void {
    closeLogStream();
    logs = [];
    logIds.clear();
    if (!id) return;
    const seq = loadSeq;
    void getScriptLogs(id, 200)
      .then((res) => {
        if (seq !== loadSeq) return;
        const items = Array.isArray(res?.items) ? [...res.items] : [];
        items.sort((a, b) => (Number(b.timeMs) || 0) - (Number(a.timeMs) || 0));
        appendLogs(items, false);
      })
      .catch(() => {
        /* ignore initial log load failure */
      });

    if (typeof EventSource === 'function') {
      try {
        const es = new EventSource(buildScriptLogsStreamUrl(id));
        sseSource = es;
        es.onopen = () => {
          sseState = 'on';
        };
        es.onerror = () => {
          sseState = 'off';
        };
        es.onmessage = (ev) => {
          if (!ev?.data) return;
          try {
            const entry = JSON.parse(ev.data) as ScriptLogEntry;
            appendLogs([entry], true);
          } catch {
            /* ignore malformed SSE event */
          }
        };
      } catch {
        sseState = 'off';
      }
    }
  }

  async function loadEditor(targetId: string): Promise<void> {
    const seq = ++loadSeq;
    loading = true;
    loadError = '';
    banner = '';
    bannerIsErr = false;
    dryRunResult = null;
    try {
      const [inter, nativeOk] = await Promise.all([
        getInterceptors(),
        probeNativeDialogs().catch(() => hasNativeDialogs()),
      ]);
      if (seq !== loadSeq) return;
      canBindLocal = nativeOk;

      const found = (inter?.rules ?? []).find(
        (r) => r.id === targetId && r.kind === 'script',
      );
      const initTarget = !found && !targetId && initialCode ? true : false;
      if (initTarget) {
        const newId = `scr_${Date.now().toString(36)}`;
        const mName = `${newId}.py`;
        const blank: ExtRule = {
          id: newId,
          kind: 'script',
          name: t('rl.unnamed'),
          enabled: true,
          runtime: 'python',
          phase: 'both',
          method: 'ANY',
          url: '',
          filter: '',
          script: mName,
        };
        rule = blank;
        managedFile = mName;
        external = false;
        extPath = '';
        nameDraft = blank.name || '';
        enabledDraft = true;
        phaseDraft = 'both';
        methodDraft = 'ANY';
        urlDraft = '';
        filterDraft = '';
        matchMode = 'url';
        dryRunPhase = 'both';
        filterValid = true;
        filterErr = '';
        codeDraft = initialCode;
        codeDirty = true;
        ruleDirty = true;
        return;
      }
      if (!found) {
        rule = null;
        codeDirty = false;
        ruleDirty = false;
        closeLogStream();
        loadError = t('sc.no_edit_target');
        return;
      }

      const normalized: ExtRule = {
        ...found,
        runtime: 'python',
        phase: normalizePhase(found.phase),
      };
      rule = normalized;
      nameDraft = normalized.name || '';
      enabledDraft = normalized.enabled !== false;
      phaseDraft = normalizePhase(normalized.phase);
      methodDraft = (normalized.method || 'ANY').toUpperCase();
      urlDraft = String(normalized.url || '');
      filterDraft = String(normalized.filter || '');
      matchMode = !urlDraft.trim() && filterDraft.trim() ? 'filter' : 'url';
      dryRunPhase = phaseDraft;
      filterValid = true;
      filterErr = '';
      codeDirty = false;
      ruleDirty = false;

      const mName = managedScriptName(normalized.script);
      managedFile = mName;
      external = !mName;
      extPath = external ? String(normalized.script || '') : '';

      if (external) {
        try {
          const f = await getScriptFileByRule(normalized.id);
          if (seq !== loadSeq) return;
          codeDraft = f?.content || '';
          extPath = f?.path || normalized.script || '';
          const missing = f?.exists === false;
          banner = missing
            ? t('sc.ext_missing', { path: extPath })
            : t('sc.external_ro', { path: extPath });
          bannerIsErr = missing;
        } catch (e) {
          if (seq !== loadSeq) return;
          codeDraft = '';
          const msg = e instanceof Error ? e.message : String(e);
          banner = t('sc.read_file_fail', { msg });
          bannerIsErr = true;
        }
      } else {
        try {
          const f = await getScriptFile(mName);
          if (seq !== loadSeq) return;
          if (!f?.exists && !f?.content) {
            const initCode = defaultPythonScriptCode();
            codeDraft = initCode;
            void saveScriptFile(mName, initCode).catch(() => undefined);
          } else {
            codeDraft = f.content || '';
          }
        } catch (e) {
          if (seq !== loadSeq) return;
          codeDraft = '';
          const msg = e instanceof Error ? e.message : String(e);
          banner = t('sc.read_file_fail', { msg });
          bannerIsErr = true;
        }
      }

      loadAndStreamLogs(normalized.id);
    } catch (e) {
      if (seq !== loadSeq) return;
      closeLogStream();
      const msg = e instanceof Error ? e.message : String(e);
      loadError = t('sc.read_cfg_fail', { msg });
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  $effect(() => {
    const active = mode === 'window' || open;
    const id = resolvedTargetId;
    if (!active) {
      closeLogStream();
      return;
    }
    untrack(() => {
      void loadEditor(id);
    });
    return () => {
      closeLogStream();
    };
  });

  $effect(() => {
    const active = mode === 'window' || open;
    if (!active) return;
    let cancelled = false;
    void createPythonIntellisense({
      readOnly: untrack(() => external),
      getPhase: () => phaseDraft,
      onDiagnostics: (stats) => {
        diagStats = stats;
      },
    })
      .then((handle) => {
        if (cancelled) {
          handle.destroy();
          return;
        }
        intelHandle = handle;
        intelExtensions = handle.extensions;
      })
      .catch(() => {
        /* editor still functions without intellisense */
      });
    return () => {
      cancelled = true;
      intelHandle?.destroy();
      intelHandle = null;
      intelExtensions = [];
    };
  });

  $effect(() => {
    intelHandle?.setReadOnly(external);
  });

  $effect(() => {
    const active = mode === 'window' || open;
    if (!active) return;
    const unreg = registerSaveHandler({
      id: 'qs-editor-modal',
      priority: 20,
      canHandle: () => Boolean(rule),
      save: () => saveAll(),
    });
    return unreg;
  });

  $effect(() => {
    if (typeof window === 'undefined') return;
    const active = mode === 'window' || open;
    if (!active) return;
    const applyInsert = () => {
      const ins = consumeTemplateInsert();
      if (!ins) return;
      insertCode(ins);
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === SCRIPT_TPL_INSERT_KEY) applyInsert();
    };
    window.addEventListener('focus', applyInsert);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('focus', applyInsert);
      window.removeEventListener('storage', onStorage);
    };
  });

  function buildCurrentRuleItem(): ExtRule {
    return {
      ...(rule as ExtRule),
      id: (rule as ExtRule).id,
      kind: 'script',
      name: nameDraft.trim() || t('rl.unnamed'),
      enabled: enabledDraft,
      phase: phaseDraft,
      runtime: 'python',
      method: methodDraft,
      url: matchMode === 'url' ? urlDraft : '',
      filter: matchMode === 'filter' ? filterDraft : '',
      script: (rule as ExtRule).script,
      folder: (rule as ExtRule).folder,
    };
  }

  async function saveAll(): Promise<boolean> {
    if (!rule || saving) return false;
    if (enabledDraft && !activeMatchText) {
      toast(t('sc.fill_match_save'));
      return false;
    }
    if (matchMode === 'filter' && enabledDraft && !filterValid) {
      toast(filterErr || t('sc.filter_invalid'));
      return false;
    }
    saving = true;
    const seq = loadSeq;
    try {
      const item = buildCurrentRuleItem();
      const withScript = !external && Boolean(managedFile);
      const res = await upsertInterceptor({
        item,
        prevId: rule.id,
        ...(withScript ? { scriptFile: managedFile, scriptContent: codeDraft } : {}),
      });
      if (seq !== loadSeq) return false;
      const savedRule = res?.item ? { ...rule, ...res.item } : item;
      rule = savedRule;
      ruleDirty = false;
      if (withScript) codeDirty = false;
      bumpScriptSync();
      toast(t('fx.saved'));
      onSaved?.(savedRule);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('common.save_failed', { msg }));
      return false;
    } finally {
      saving = false;
    }
  }

  async function persistRulePatch(patch: Partial<ExtRule>): Promise<void> {
    if (!rule) return;
    const targetId = rule.id;
    const cur = await getInterceptors();
    const scripts = (cur?.rules ?? [])
      .filter((r) => r.kind === 'script')
      .map((r) => (r.id === targetId ? { ...r, ...patch } : r));
    await putInterceptors({ rulesKind: 'script', rules: scripts });
    bumpScriptSync();
  }

  function handleEnabledChange(checked: boolean): void {
    if (checked && !activeMatchText) {
      toast(t('sc.fill_match_enable'));
      return;
    }
    enabledDraft = checked;
    ruleDirty = true;
  }

  function handlePhaseChange(next: string): void {
    phaseDraft = normalizePhase(next);
    dryRunPhase = phaseDraft;
    ruleDirty = true;
    intelHandle?.triggerLint();
  }

  function handleMatchModeChange(next: string): void {
    if (next !== 'url' && next !== 'filter') return;
    matchMode = next;
    ruleDirty = true;
    if (next === 'url') {
      filterValid = true;
      filterErr = '';
    }
  }

  async function handleBindLocal(): Promise<void> {
    if (!rule) return;
    try {
      const res = await pickLocalFile(t('sc.bind_dialog_title'), ['py']);
      if (!res || res.canceled || !res.path) return;
      await persistRulePatch({ script: res.path, runtime: 'python' });
      toast(t('sc.bound_local', { path: res.path }));
      await loadEditor(rule.id);
    } catch (e) {
      if (isPickfileUnsupported(e)) {
        canBindLocal = false;
        toast(t('sc.pickfile_unsupported'));
        return;
      }
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('common.save_failed', { msg }));
    }
  }

  async function handleReloadExternal(): Promise<void> {
    if (!rule) return;
    await loadEditor(rule.id);
    toast(t('sc.ext_reloaded'));
  }

  async function handleConvertManaged(): Promise<void> {
    if (!rule) return;
    const dstName = `${rule.id}.py`;
    const dstPath = `scripts/${dstName}`;
    try {
      await saveScriptFile(dstName, codeDraft || defaultPythonScriptCode());
      await persistRulePatch({ script: dstPath, runtime: 'python' });
      toast(t('sc.converted_managed'));
      await loadEditor(rule.id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('sc.convert_fail', { msg }));
    }
  }

  async function handleSaveAsTemplate(): Promise<void> {
    const defaultName = nameDraft.trim() || t('rl.unnamed');
    const tplName = await nameDialog({
      title: t('sc.save_as_tpl'),
      label: t('sc.name_req'),
      initialValue: defaultName,
    });
    if (!tplName) return;
    try {
      const cur = await getScriptTemplates();
      const items = Array.isArray(cur?.items) ? [...cur.items] : [];
      items.unshift({
        id: generateTemplateId(),
        name: tplName,
        code: codeDraft,
        updated: nowTimestamp(),
      });
      await saveScriptTemplates(items);
      toast(t('sc.saved_as_tpl', { name: tplName }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('common.save_failed', { msg }));
    }
  }

  function handleCopyCode(): void {
    copyText(codeDraft, t('sc.copied_code'));
  }

  async function handleSaveAsFile(): Promise<void> {
    const fileName = managedFile || `${nameDraft.trim() || 'script'}.py`;
    await downloadFile(fileName, new Blob([codeDraft], { type: 'text/plain;charset=utf-8' }));
  }

  function handleOpenTemplates(): void {
    if (onOpenTemplates) {
      onOpenTemplates();
      return;
    }
    void shellOpen.scriptTpl({
      onUnavailable: () => toast(t('sc.desktop_only_tpl')),
    });
  }

  async function handleClearLogs(): Promise<void> {
    if (!rule) return;
    try {
      await clearScriptLogs(rule.id);
      logs = [];
      logIds.clear();
      toast(t('sc.con_cleared'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('sc.del_fail', { msg }));
    }
  }

  async function loadRecentFlowList(): Promise<void> {
    try {
      const res = await getRecentFlows();
      recentFlows = Array.isArray(res?.items) ? res.items.slice(0, 50) : [];
      if (!recentFlowId && recentFlows[0]) {
        recentFlowId = recentFlows[0].id;
      }
    } catch {
      recentFlows = [];
    }
  }

  function toggleDryRun(): void {
    dryRunOpen = !dryRunOpen;
    if (dryRunOpen && !consoleOpen) consoleOpen = true;
    if (dryRunOpen && dryRunSrc === 'recent') void loadRecentFlowList();
  }

  async function executeDryRun(): Promise<void> {
    if (!rule || dryRunRunning) return;
    if (dryRunSrc === 'recent' && !recentFlowId) {
      toast(t('sc.dr_pick_flow'));
      return;
    }
    dryRunRunning = true;
    try {
      const res = await runScriptDryRun({
        ruleId: rule.id,
        ruleName: nameDraft.trim() || rule.name,
        phase: dryRunPhase,
        ...(external ? { scriptPath: extPath || rule.script || '' } : { code: codeDraft }),
        ...(dryRunSrc === 'recent'
          ? { flowId: recentFlowId }
          : {
              sample: {
                method: sampleMethod,
                url: sampleUrl.trim() || 'https://httpbin.org/get',
                headers: [['Content-Type', 'application/json']],
                body: sampleReqBody,
                statusCode: Number(sampleStatus) || 200,
                respHeaders: [['Content-Type', 'application/json']],
                respBody: sampleRespBody,
              },
            }),
      });
      dryRunResult = res;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('sc.dr_fail', { msg }));
    } finally {
      dryRunRunning = false;
    }
  }

  interface SnapshotDiffModel {
    lines: Array<{ kind: 'add' | 'rem' | 'mod'; text: string }>;
    headerDiff: Array<{ kind: 'add' | 'rem' | 'mod'; text: string }>;
    bodyChanged: boolean;
    beforeBody: { text: string; truncated: boolean; total: number };
    afterBody: { text: string; truncated: boolean; total: number };
  }

  function buildSnapshotDiff(
    before: ScriptDryRunSnapshot | undefined,
    after: ScriptDryRunSnapshot | undefined,
  ): SnapshotDiffModel | null {
    if (!before && !after) return null;
    const b = before ?? { bodySize: 0 };
    const a = after ?? { bodySize: 0 };
    const lines: Array<{ kind: 'add' | 'rem' | 'mod'; text: string }> = [];
    if ((b.method || '') !== (a.method || '') || (b.url || '') !== (a.url || '')) {
      if (b.method || b.url) lines.push({ kind: 'rem', text: `- ${[b.method || '', b.url || ''].join(' ').trim()}` });
      if (a.method || a.url) lines.push({ kind: 'add', text: `+ ${[a.method || '', a.url || ''].join(' ').trim()}` });
    }
    if (b.statusCode !== a.statusCode || (b.reason || '') !== (a.reason || '')) {
      if (b.statusCode != null || b.reason) {
        lines.push({ kind: 'rem', text: `- ${[b.statusCode ?? '', b.reason || ''].join(' ').trim()}` });
      }
      if (a.statusCode != null || a.reason) {
        lines.push({ kind: 'add', text: `+ ${[a.statusCode ?? '', a.reason || ''].join(' ').trim()}` });
      }
    }
    const headerDiff = diffHeaderPairs(b.headers, a.headers);
    const bodyChanged = String(b.body || '') !== String(a.body || '');
    if (lines.length === 0 && headerDiff.length === 0 && !bodyChanged) return null;
    return {
      lines,
      headerDiff,
      bodyChanged,
      beforeBody: truncBody(b.body),
      afterBody: truncBody(a.body),
    };
  }

  const reqDiff = $derived(
    dryRunResult ? buildSnapshotDiff(dryRunResult.reqBefore, dryRunResult.reqAfter) : null,
  );
  const respDiff = $derived(
    dryRunResult ? buildSnapshotDiff(dryRunResult.respBefore, dryRunResult.respAfter) : null,
  );

  let cleanupConsoleDrag: (() => void) | null = null;

  function startResize(ev: PointerEvent): void {
    ev.preventDefault();
    cleanupConsoleDrag?.();
    const startX = ev.clientX;
    const startW = consoleWidth;
    resizing = true;
    const onMove = (e: PointerEvent) => {
      const maxW = Math.round(window.innerWidth * 0.62);
      consoleWidth = Math.max(220, Math.min(maxW, startW + (startX - e.clientX)));
    };
    const onUp = () => {
      resizing = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      persistConsoleWidth(consoleWidth);
      cleanupConsoleDrag = null;
    };
    cleanupConsoleDrag = () => {
      resizing = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  $effect(() => {
    return () => {
      cleanupConsoleDrag?.();
      cleanupConsoleDrag = null;
    };
  });

  function handleKeydown(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void saveAll();
    }
  }
</script>

{#snippet editorContent()}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="qs-ed-shell" data-testid={`${testId}-shell`} onkeydown={handleKeydown}>
    {#if loadError}
      <div class="qs-msg-empty" data-testid={`${testId}-error`}>{loadError}</div>
    {:else if loading && !rule}
      <div class="qs-msg-empty">Python 3…</div>
    {:else if rule}
      <!-- 2-row metadata header -->
      <div class="qs-ed-meta" data-testid={`${testId}-meta`}>
        <div class="qs-ed-row">
          <input
            type="text"
            class="rm-input qs-ed-grow qs-ed-name"
            value={nameDraft}
            placeholder={t('rl.unnamed')}
            aria-label={t('sc.name_req')}
            data-testid={`${testId}-name-input`}
            oninput={(e) => {
              nameDraft = (e.currentTarget as HTMLInputElement).value;
              ruleDirty = true;
            }}
          />
          <label class="qs-ed-enable-lbl">
            <input
              type="checkbox"
              class="rm-chk-input"
              checked={enabledDraft}
              data-testid={`${testId}-enabled-chk`}
              onchange={(e) => handleEnabledChange((e.currentTarget as HTMLInputElement).checked)}
            />
            <span>{t('sc.enable_rule')}</span>
          </label>
          <div class="qs-ed-phase-sel" data-tip={t('sc.phase_label')}>
            <Qsel
              options={phaseOptions}
              value={phaseDraft}
              selectTestid={`${testId}-phase-select`}
              ariaLabel={t('sc.phase_label')}
              onchange={handlePhaseChange}
            />
          </div>
          <!-- RED LINE #1: Static Python 3 badge ONLY (no runtime selector) -->
          <span class="qs-py-badge" data-testid={`${testId}-python-badge`}>Python 3</span>
        </div>

        <div class="qs-ed-row">
          <SegmentedControl
            options={matchModeOptions}
            value={matchMode}
            ariaLabel={t('sc.match_cond')}
            testId={`${testId}-match-seg`}
            onChange={handleMatchModeChange}
          />
          {#if matchMode === 'url'}
            <div class="qs-ed-url-wrap">
              <div class="qs-ed-method-sel">
                <Qsel
                  options={methodOptions}
                  value={methodDraft}
                  selectTestid={`${testId}-method-select`}
                  onchange={(v) => {
                    methodDraft = v;
                    ruleDirty = true;
                  }}
                />
              </div>
              <div class="qs-ed-match-field">
                <MatchConditionField
                  variant="url-wildcard"
                  bind:value={urlDraft}
                  placeholder="https://example.com/*"
                  hint={!urlDraft.trim() && enabledDraft ? t('sc.url_required_hint') : t('sc.wildcard_on')}
                  testId={`${testId}-url-field`}
                  onValueChange={() => {
                    ruleDirty = true;
                  }}
                />
              </div>
            </div>
          {:else}
            <div class="qs-ed-match-field">
              <MatchConditionField
                variant="filter-expr"
                bind:value={filterDraft}
                placeholder={t('sc.filter_ph')}
                hint={!filterDraft.trim() && enabledDraft ? t('sc.filter_required_hint') : ''}
                testId={`${testId}-filter-field`}
                onValueChange={() => {
                  ruleDirty = true;
                }}
                onValidationChange={(valid, err) => {
                  filterValid = valid;
                  filterErr = err;
                }}
              />
            </div>
          {/if}
        </div>
      </div>

      <!-- Toolbar (RED LINE #2: NO Python Format button) -->
      <div class="qs-ed-toolbar" data-testid={`${testId}-toolbar`}>
        <span class="qs-saved-ind" data-testid={`${testId}-saved-status`}>
          <span class="qs-saved-dot" class:dirty></span>
          <span>{dirty ? t('fa.unsaved_label') : t('fx.saved')}</span>
        </span>
        <span
          class="qs-src-path"
          data-tip={extPath || rule.script || ''}
          data-testid={`${testId}-script-path`}
        >
          {extPath || rule.script || ''}
        </span>
        {#if external}
          <RuleStatusPill label={t('sc.external_badge')} tone="warning" testId={`${testId}-ext-badge`} />
          <button
            type="button"
            class="rm-btn qs-btn-sm"
            data-testid={`${testId}-reload-ext-btn`}
            onclick={() => void handleReloadExternal()}
          >
            {t('sc.reload_ext')}
          </button>
          <button
            type="button"
            class="rm-btn qs-btn-sm"
            data-testid={`${testId}-convert-managed-btn`}
            onclick={() => void handleConvertManaged()}
          >
            {t('sc.convert_managed')}
          </button>
        {/if}
        {#if canBindLocal}
          <button
            type="button"
            class="rm-btn qs-btn-sm"
            data-testid={`${testId}-bind-local-btn`}
            onclick={() => void handleBindLocal()}
          >
            {t('sc.bind_local')}
          </button>
        {/if}

        <div class="qs-tools">
          <button
            type="button"
            class="rm-btn qs-btn-sm"
            class:qs-tool-active={dryRunOpen}
            data-tip={t('sc.dryrun_btn')}
            data-testid={`${testId}-dryrun-btn`}
            onclick={toggleDryRun}
          >
            <Icon name="ui_play" />
            <span>{t('sc.dryrun_btn')}</span>
          </button>
          <button
            type="button"
            class="rm-btn qs-btn-sm"
            data-tip={t('sc.save_as_tpl')}
            data-testid={`${testId}-save-tpl-btn`}
            onclick={() => void handleSaveAsTemplate()}
          >
            <Icon name="ic_action_template" />
            <span>{t('sc.save_as_tpl')}</span>
          </button>
          <button
            type="button"
            class="rm-btn rm-btn-icon qs-btn-sm"
            aria-label={t('sc.copy_code')}
            data-tip={t('sc.copy_code')}
            data-testid={`${testId}-copy-btn`}
            onclick={handleCopyCode}
          >
            <Icon name="ic_action_copy" />
          </button>
          <button
            type="button"
            class="rm-btn rm-btn-icon qs-btn-sm"
            aria-label={t('sc.save_as_script')}
            data-tip={t('sc.save_as_script')}
            data-testid={`${testId}-save-file-btn`}
            onclick={() => void handleSaveAsFile()}
          >
            <Icon name="ic_action_download" />
          </button>
          <button
            type="button"
            class="rm-btn rm-btn-icon qs-btn-sm"
            aria-label={t('sc.tpl_btn_tip')}
            data-tip={t('sc.tpl_btn_tip')}
            data-testid={`${testId}-templates-btn`}
            onclick={handleOpenTemplates}
          >
            <Icon name="ic_action_folder_bookmark" />
          </button>
          <button
            type="button"
            class="rm-btn qs-btn-sm rm-btn-primary"
            disabled={!canSave}
            data-tip={t('sc.save_ctrl_s')}
            data-testid={`${testId}-save-btn`}
            onclick={() => void saveAll()}
          >
            <Icon name="ic_action_save" />
            <span>{t('sc.tpl_save')}</span>
          </button>
        </div>
      </div>

      {#if banner}
        <div
          class="qs-banner"
          class:is-err={bannerIsErr}
          role="status"
          data-testid={`${testId}-banner`}
        >
          {banner}
        </div>
      {/if}

      <!-- Split editor + resizable 360px console -->
      <div class="qs-ed-body">
        <div class="qs-ed-left">
          <div class="qs-ed-code-wrap">
            <RuleCodeEditor
              value={codeDraft}
              lang="python"
              readOnly={external}
              wordWrap={false}
              highlightVars={false}
              showToolbar={false}
              showFooter={false}
              extraExtensions={intelExtensions}
              testId={`${testId}-code-editor`}
              onChange={(next) => {
                if (external) return;
                codeDraft = next;
                codeDirty = true;
              }}
              onCursorChange={(pos) => {
                cursorPos = pos;
              }}
            />
          </div>

          <div class="qs-ed-foot" data-testid={`${testId}-footer`}>
            <span class="qs-sp"></span>
            {#if diagStats}
              <button
                id="qsDiagBadge"
                type="button"
                class={`qs-diag-badge ${diagTone}`}
                data-tip={t('sc.intel_badge_tip')}
                data-testid={`${testId}-diag-badge`}
                onclick={() => intelHandle?.nextDiagnostic()}
              >
                {diagText}
              </button>
            {/if}
            <span class="qs-cursor-pos" data-testid={`${testId}-cursor-pos`}>
              {t('ex.cursor_pos', { line: cursorPos.line, col: cursorPos.col })}
            </span>
            <button
              type="button"
              class="rm-btn rm-btn-icon rm-btn-ghost qs-btn-sm"
              aria-label={consoleOpen ? t('sc.hide_console') : t('sc.show_console')}
              aria-pressed={consoleOpen}
              data-tip={consoleOpen ? t('sc.hide_console') : t('sc.show_console')}
              data-testid={`${testId}-toggle-console-btn`}
              onclick={() => {
                consoleOpen = !consoleOpen;
              }}
            >
              <Icon name="ic_bar_console" />
            </button>
          </div>
        </div>

        {#if consoleOpen}
          <div
            class="qs-resizer"
            class:dragging={resizing}
            role="separator"
            aria-orientation="vertical"
            data-testid={`${testId}-resizer`}
            onpointerdown={startResize}
          ></div>

          <aside
            class="qs-console"
            style:width={`${consoleWidth}px`}
            data-testid={`${testId}-console`}
          >
            <div class="qs-con-hd">
              <span
                class="qs-sse-dot"
                class:on={sseState === 'on'}
                class:off={sseState === 'off'}
                data-tip={sseState === 'on' ? t('sc.con_connected') : t('sc.con_disconnected')}
                data-testid={`${testId}-sse-dot`}
              ></span>
              <h4 class="qs-con-title">{t('sc.console_title')}</h4>
              <div class="qs-con-pills" role="group">
                <button
                  type="button"
                  class="qs-con-pill"
                  class:active={logFilter === 'all'}
                  data-testid={`${testId}-log-filter-all`}
                  onclick={() => (logFilter = 'all')}
                >
                  {t('sc.con_all')}
                </button>
                <button
                  type="button"
                  class="qs-con-pill"
                  class:active={logFilter === 'errors'}
                  data-testid={`${testId}-log-filter-errors`}
                  onclick={() => (logFilter = 'errors')}
                >
                  {t('sc.con_errors')}
                </button>
                <button
                  type="button"
                  class="qs-con-pill"
                  class:active={logFilter === 'dryrun'}
                  data-testid={`${testId}-log-filter-dryrun`}
                  onclick={() => (logFilter = 'dryrun')}
                >
                  {t('sc.con_dryrun')}
                </button>
              </div>
              <button
                type="button"
                class="rm-btn rm-btn-icon rm-btn-ghost qs-btn-sm"
                aria-label={t('sc.con_clear')}
                data-tip={t('sc.con_clear')}
                data-testid={`${testId}-log-clear-btn`}
                onclick={() => void handleClearLogs()}
              >
                <Icon name="ic_action_clean" />
              </button>
            </div>

            {#if dryRunOpen}
              <div class="qs-dryrun" data-testid={`${testId}-dryrun-panel`}>
                <div class="qs-dr-row">
                  <SegmentedControl
                    options={dryRunSrcOptions}
                    value={dryRunSrc}
                    ariaLabel={t('sc.dr_title')}
                    testId={`${testId}-dr-src-seg`}
                    onChange={(v) => {
                      if (v === 'sample' || v === 'recent') {
                        dryRunSrc = v;
                        if (v === 'recent') void loadRecentFlowList();
                      }
                    }}
                  />
                  <div class="qs-ed-grow">
                    <Qsel
                      options={phaseOptions}
                      value={dryRunPhase}
                      selectTestid={`${testId}-dr-phase-select`}
                      onchange={(v) => (dryRunPhase = normalizePhase(v))}
                    />
                  </div>
                  <button
                    type="button"
                    class="rm-btn qs-btn-sm rm-btn-primary"
                    disabled={dryRunRunning}
                    data-testid={`${testId}-dr-run-btn`}
                    onclick={() => void executeDryRun()}
                  >
                    <Icon name="ui_play" />
                    <span>{dryRunRunning ? t('sc.dr_running') : t('sc.dr_run')}</span>
                  </button>
                </div>

                {#if dryRunSrc === 'sample'}
                  <div class="qs-dr-row">
                    <div class="qs-ed-method-sel">
                      <Qsel
                        options={sampleMethodOptions}
                        value={sampleMethod}
                        selectTestid={`${testId}-dr-method-select`}
                        onchange={(v) => (sampleMethod = v)}
                      />
                    </div>
                    <input
                      type="text"
                      class="rm-input qs-ed-grow"
                      value={sampleUrl}
                      placeholder="https://example.com/api"
                      data-testid={`${testId}-dr-url-input`}
                      oninput={(e) => (sampleUrl = (e.currentTarget as HTMLInputElement).value)}
                    />
                    <input
                      type="number"
                      min="100"
                      max="599"
                      class="rm-input qs-dr-status"
                      value={sampleStatus}
                      data-tip={t('sc.dr_status')}
                      data-testid={`${testId}-dr-status-input`}
                      oninput={(e) => (sampleStatus = (e.currentTarget as HTMLInputElement).value)}
                    />
                  </div>
                  <div class="qs-dr-field">
                    <label class="qs-dr-lbl" for={`${testId}-dr-req-body`}>{t('sc.dr_req_body')}</label>
                    <textarea
                      id={`${testId}-dr-req-body`}
                      class="qs-dr-ta"
                      spellcheck="false"
                      value={sampleReqBody}
                      data-testid={`${testId}-dr-req-body`}
                      oninput={(e) => (sampleReqBody = (e.currentTarget as HTMLTextAreaElement).value)}
                    ></textarea>
                  </div>
                  {#if dryRunPhase !== 'request'}
                    <div class="qs-dr-field">
                      <label class="qs-dr-lbl" for={`${testId}-dr-resp-body`}>{t('sc.dr_resp_body')}</label>
                      <textarea
                        id={`${testId}-dr-resp-body`}
                        class="qs-dr-ta"
                        spellcheck="false"
                        value={sampleRespBody}
                        data-testid={`${testId}-dr-resp-body`}
                        oninput={(e) => (sampleRespBody = (e.currentTarget as HTMLTextAreaElement).value)}
                      ></textarea>
                    </div>
                  {/if}
                {:else}
                  <div class="qs-dr-row">
                    <div class="qs-ed-grow">
                      <Qsel
                        options={recentFlowOptions}
                        value={recentFlowId}
                        selectTestid={`${testId}-dr-recent-select`}
                        onchange={(v) => (recentFlowId = v)}
                      />
                    </div>
                    <button
                      type="button"
                      class="rm-btn rm-btn-icon qs-btn-sm"
                      aria-label={t('dp.refresh')}
                      data-tip={t('dp.refresh')}
                      data-testid={`${testId}-dr-recent-refresh`}
                      onclick={() => void loadRecentFlowList()}
                    >
                      <Icon name="ui_refresh" />
                    </button>
                  </div>
                {/if}

                {#if dryRunResult}
                  {@const act = actionBadge(dryRunResult.action)}
                  <div class="qs-dr-res" data-testid={`${testId}-dr-result`}>
                    <div class="qs-dr-hd">
                      <RuleStatusPill label={act.label} tone={act.tone} />
                      <span class="qs-env-hint">{dryRunResult.durationMs}ms</span>
                      <span class="qs-sp"></span>
                      <button
                        type="button"
                        class="rm-btn rm-btn-icon rm-btn-ghost qs-btn-sm"
                        aria-label={t('common.close')}
                        data-tip={t('common.close')}
                        onclick={() => (dryRunResult = null)}
                      >
                        <Icon name="ic_close" />
                      </button>
                    </div>

                    {#if dryRunResult.logs && dryRunResult.logs.length > 0}
                      <div>
                        <div class="qs-dr-sec">{t('sc.dr_logs')}</div>
                        <pre class="qs-dr-pre">{dryRunResult.logs.join('\n')}</pre>
                      </div>
                    {/if}

                    {#if dryRunResult.error}
                      <div>
                        <div class="qs-dr-sec">{t('sc.dr_error')}</div>
                        <pre class="qs-dr-err">{dryRunResult.error}</pre>
                      </div>
                    {/if}

                    {#if reqDiff}
                      <div>
                        <div class="qs-dr-sec">{t('sc.dr_diff_req')}</div>
                        {#each reqDiff.lines as ln, i (i)}
                          <div class={`qs-dr-diff-line ${ln.kind}`}>{ln.text}</div>
                        {/each}
                        {#if reqDiff.headerDiff.length > 0}
                          <div class="qs-dr-sec">{t('sc.dr_headers_label')}</div>
                          {#each reqDiff.headerDiff as ln, i (i)}
                            <div class={`qs-dr-diff-line ${ln.kind}`}>{ln.text}</div>
                          {/each}
                        {/if}
                        {#if reqDiff.bodyChanged}
                          <div class="qs-dr-sec">{t('sc.dr_body_label')}</div>
                          {#if reqDiff.beforeBody.text}
                            <div class="qs-dr-diff-line rem">
                              - {t('sc.dr_before')}: {reqDiff.beforeBody.text}{reqDiff.beforeBody.truncated ? `\n${t('sc.dr_truncated', { n: reqDiff.beforeBody.total })}` : ''}
                            </div>
                          {/if}
                          {#if reqDiff.afterBody.text}
                            <div class="qs-dr-diff-line add">
                              + {t('sc.dr_after')}: {reqDiff.afterBody.text}{reqDiff.afterBody.truncated ? `\n${t('sc.dr_truncated', { n: reqDiff.afterBody.total })}` : ''}
                            </div>
                          {/if}
                        {/if}
                      </div>
                    {/if}

                    {#if respDiff}
                      <div>
                        <div class="qs-dr-sec">{t('sc.dr_diff_resp')}</div>
                        {#each respDiff.lines as ln, i (i)}
                          <div class={`qs-dr-diff-line ${ln.kind}`}>{ln.text}</div>
                        {/each}
                        {#if respDiff.headerDiff.length > 0}
                          <div class="qs-dr-sec">{t('sc.dr_headers_label')}</div>
                          {#each respDiff.headerDiff as ln, i (i)}
                            <div class={`qs-dr-diff-line ${ln.kind}`}>{ln.text}</div>
                          {/each}
                        {/if}
                        {#if respDiff.bodyChanged}
                          <div class="qs-dr-sec">{t('sc.dr_body_label')}</div>
                          {#if respDiff.beforeBody.text}
                            <div class="qs-dr-diff-line rem">
                              - {t('sc.dr_before')}: {respDiff.beforeBody.text}{respDiff.beforeBody.truncated ? `\n${t('sc.dr_truncated', { n: respDiff.beforeBody.total })}` : ''}
                            </div>
                          {/if}
                          {#if respDiff.afterBody.text}
                            <div class="qs-dr-diff-line add">
                              + {t('sc.dr_after')}: {respDiff.afterBody.text}{respDiff.afterBody.truncated ? `\n${t('sc.dr_truncated', { n: respDiff.afterBody.total })}` : ''}
                            </div>
                          {/if}
                        {/if}
                      </div>
                    {/if}

                    {#if dryRunResult.metadata && Object.keys(dryRunResult.metadata).length > 0}
                      <div>
                        <div class="qs-dr-sec">{t('sc.dr_diff_meta')}</div>
                        <pre class="qs-dr-pre">{JSON.stringify(dryRunResult.metadata, null, 2)}</pre>
                      </div>
                    {/if}

                    {#if !reqDiff && !respDiff && !dryRunResult.error}
                      <div class="qs-env-hint">{t('sc.dr_no_changes')}</div>
                    {/if}
                  </div>
                {/if}
              </div>
            {/if}

            <div class="qs-log-list" role="log" data-testid={`${testId}-log-list`}>
              {#if filteredLogs.length === 0}
                <div class="qs-log-empty">
                  {logs.length > 0 ? t('sc.con_no_match') : t('sc.console_empty')}
                </div>
              {:else}
                {#each filteredLogs as entry (`${entry.id}-${entry.timeMs}`)}
                  {@const act = actionBadge(entry.action)}
                  {@const ph = phaseBadge(entry.dryRun ? 'dryrun' : entry.phase)}
                  <div class="qs-log-entry" data-testid={`${testId}-log-entry`}>
                    <div class="qs-log-meta">
                      <span>{formatLogTime(entry.timeMs)}</span>
                      <RuleStatusPill label={act.label} tone={act.tone} />
                      <RuleStatusPill label={ph.label} tone={ph.tone} />
                      {#if Number.isFinite(entry.durationMs)}
                        <span>{entry.durationMs}ms</span>
                      {/if}
                    </div>
                    {#if entry.method || entry.url}
                      <div class="qs-log-url">{[entry.method || '', entry.url || ''].filter(Boolean).join(' ')}</div>
                    {/if}
                    {#if entry.logs && entry.logs.length > 0}
                      <pre class="qs-dr-pre">{entry.logs.join('\n')}</pre>
                    {/if}
                    {#if entry.error}
                      <pre class="qs-dr-err">{entry.error}</pre>
                    {/if}
                  </div>
                {/each}
              {/if}
            </div>
          </aside>
        {/if}
      </div>
    {/if}
  </div>
{/snippet}

{#if mode === 'window'}
  {@render editorContent()}
{:else}
  <ModalShell
    bind:open
    tier="rich"
    title={t('sc.win_editor')}
    width="1180px"
    height="790px"
    maxWidth="96vw"
    maxHeight="94vh"
    {dirty}
    {testId}
    {onPopout}
    onClose={() => onClose?.()}
  >
    {@render editorContent()}
  </ModalShell>
{/if}
