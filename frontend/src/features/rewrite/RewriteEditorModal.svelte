<script lang="ts">
  // ============================================================
  // Rewrite Editor Modal / Standalone Window (Wave 2A / Issue #6)
  // Supports all 5 rewrite types, local file upload + native picker,
  // dynamic {{...}} highlight via lazy CM6 RuleCodeEditor, partial
  // modify op cards (drag-reorder, filter, remark, autoCreate, flags),
  // redirect preserveHost + exclusions, Ctrl+S save, dirty tracking.
  // ============================================================
  import { untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { t, type I18nKey } from '../../lib/i18n.svelte';
  import { hasNativeDialogs, probeNativeDialogs, subscribeNativeDialogs } from '../../lib/native';
  import { shellOpen } from '../../lib/shell';
  import { confirmDialog } from '../../lib/ui/dialog-service';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import MatchConditionField from '../rules/MatchConditionField.svelte';
  import RuleCodeEditor from '../rules/RuleCodeEditor.svelte';
  import RuleStatusPill from '../rules/RuleStatusPill.svelte';
  import SegmentedControl from '../rules/SegmentedControl.svelte';
  import {
    fetchRewriteConfig,
    fetchRules,
    pickNativeRewriteFile,
    uploadRewriteBlob,
    upsertRule,
  } from './rewrite-api';
  import {
    getSharedAssistChannel,
    type AssistModifyOpPayload,
    type AssistMsg,
  } from './assist-channel';
  import { formatSmartInsertExpr } from './dynamic-assist-api';
  import {
    HTTP_METHODS,
    REQ_LINE_METHODS,
    REWRITE_STATUS_CODES,
    addModOp,
    allowedModScopes,
    applyPrefillToRule,
    batchToggleScopedMods,
    bodyTypeToEditorLang,
    cloneRule,
    collectScopedMods,
    createBlankModOp,
    createBlankRule,
    createHeaderRow,
    defaultModTab,
    duplicateModOp,
    filterHasRespPredicate,
    formatJsonValueText,
    fromApiRewriteType,
    isModifyType,
    isSaveShortcut,
    moveModOp,
    normalizeBodyType,
    normalizeLoadedRule,
    parseClipboardHeaders,
    parseHeadersToRows,
    removeModOp,
    reorderScopedMods,
    ruleSnapshotKey,
    ruleTypeLabelKey,
    serializeHeaderRows,
    toggleModOp,
    validateAndBuildRule,
    validateJsonValueText,
  } from './rewrite-ops';
  import type {
    DynamicAssistContext,
    HeaderRow,
    ModifyAction,
    ModifyAssistContext,
    ModifyOp,
    ModifyScope,
    ModifyValueType,
    RewriteBodyType,
    RewritePrefill,
    RewriteRule,
    RewriteType,
  } from './rewrite-types';
  import '../rules/rules.css';
  import './rewrite.css';

  type EditorTab = 'url' | 'query' | 'header' | 'body';

  interface Props {
    open?: boolean;
    mode?: 'modal' | 'window';
    ruleId?: string | null;
    initialType?: RewriteType;
    initialRule?: RewriteRule | null;
    prefill?: RewritePrefill | null;
    folders?: string[];
    onSaved?: (rule: RewriteRule) => void;
    onClose?: () => void;
    onRepickType?: (folder: string) => void;
    onPopout?: () => void;
    onOpenModifyAssist?: (ctx: ModifyAssistContext) => void;
    onOpenDynamicAssist?: (ctx: DynamicAssistContext) => void;
  }

  let {
    open = $bindable(false),
    mode = 'modal',
    ruleId = null,
    initialType = 'replace-resp',
    initialRule = null,
    prefill = null,
    folders = [],
    onSaved,
    onClose,
    onRepickType,
    onPopout,
    onOpenModifyAssist,
    onOpenDynamicAssist,
  }: Props = $props();

  let draft = $state<RewriteRule>(createBlankRule('replace-resp'));
  let baseline = $state('');
  let loadedFolders = $state<string[]>([]);
  let activeTab = $state<EditorTab>('body');
  let matchMode = $state<'wildcard' | 'filter'>('wildcard');
  let headerRows = $state<HeaderRow[]>([]);
  let modFilter = $state<Record<ModifyScope, string>>({ query: '', header: '', body: '' });
  let expandedRemarks = $state(new Set<number>());
  let invalidModIdx = $state<number | null>(null);
  let invalidModMsg = $state('');
  let hintError = $state('');
  let saving = $state(false);
  let uploading = $state(false);
  let filterValid = $state(true);
  let nativeDialogs = $state(false);
  let dragFromIdx = $state<number | null>(null);
  let dragOverIdx = $state<number | null>(null);
  let fileInputEl = $state<HTMLInputElement | null>(null);
  let bodyEditorRef = $state<RuleCodeEditor | null>(null);
  let customStatus = $state('');
  let initToken = 0;

  const uiType = $derived<RewriteType>(fromApiRewriteType(draft.type));
  const isMod = $derived(isModifyType(uiType));
  const isResp = $derived(uiType === 'replace-resp');
  const isReq = $derived(uiType === 'replace-req');
  const isRedirect = $derived(uiType === 'redirect');
  const sideLabel = $derived(isReq || uiType === 'modify-req' ? t('col.req') : t('col.resp'));
  const availableFolders = $derived(folders.length > 0 ? folders : loadedFolders);
  const currentBodyType = $derived<RewriteBodyType>(normalizeBodyType(draft.bodyType));
  const isDirty = $derived(baseline !== '' && ruleSnapshotKey(draft) !== baseline);
  const showDirectFilterWarn = $derived(
    isResp && Boolean(draft.directResponse) && filterHasRespPredicate(draft.filter),
  );
  const activeModScope = $derived<ModifyScope>(
    activeTab === 'query' || activeTab === 'header' || activeTab === 'body'
      ? activeTab
      : allowedModScopes(uiType)[0],
  );
  const scopedMods = $derived(
    collectScopedMods(draft.mods ?? [], activeModScope, modFilter[activeModScope] ?? ''),
  );
  const tabDefs = $derived.by(() => {
    if (isRedirect) return [] as Array<{ id: EditorTab; label: string; on: boolean; count?: number }>;
    if (isMod) {
      const mods = draft.mods ?? [];
      const cnt = (sc: ModifyScope) => mods.filter((m) => m.scope === sc && m.enabled !== false).length;
      if (uiType === 'modify-req') {
        return [
          { id: 'query' as EditorTab, label: t('fa.tab_query'), on: Boolean(draft.queryOn), count: cnt('query') },
          { id: 'header' as EditorTab, label: t('fl.find_req_header'), on: Boolean(draft.headersOn), count: cnt('header') },
          { id: 'body' as EditorTab, label: t('fl.find_req_body'), on: Boolean(draft.bodyOn), count: cnt('body') },
        ];
      }
      return [
        { id: 'header' as EditorTab, label: t('fl.find_resp_header'), on: Boolean(draft.headersOn), count: cnt('header') },
        { id: 'body' as EditorTab, label: t('fl.find_resp_body'), on: Boolean(draft.bodyOn), count: cnt('body') },
      ];
    }
    return [
      { id: 'url' as EditorTab, label: t('re.part_line', { side: sideLabel }), on: Boolean(draft.statusOn) },
      { id: 'header' as EditorTab, label: t('re.part_hdr', { side: sideLabel }), on: Boolean(draft.headersOn) },
      { id: 'body' as EditorTab, label: t('re.part_body', { side: sideLabel }), on: Boolean(draft.bodyOn) },
    ];
  });
  const isCurrentTabOn = $derived.by(() => {
    if (activeTab === 'query') return Boolean(draft.queryOn);
    if (activeTab === 'header') return Boolean(draft.headersOn);
    if (activeTab === 'body') return Boolean(draft.bodyOn);
    return Boolean(draft.statusOn);
  });
  const isStandardStatus = $derived(
    REWRITE_STATUS_CODES.some((s) => String(s.code) === String(draft.statusValue ?? '')),
  );
  const titleText = $derived.by(() => {
    const typeName = t(ruleTypeLabelKey(uiType));
    if (ruleId || initialRule?.id) {
      return t('rewrite.edit_title_prefix', { name: draft.name || typeName });
    }
    return t('re.new_typed_title', { name: typeName });
  });

  // Public imperative methods so parent or Wave 2B can push ops/vars without tight coupling
  export function pushModifyOp(op: ModifyOp): void {
    const nextOp: ModifyOp = {
      ...op,
      enabled: op.enabled !== false,
      createMissing: op.createMissing !== false,
    };
    const nextMods = addModOp(draft.mods ?? [], nextOp);
    const next: RewriteRule = { ...draft, mods: nextMods };
    if (nextOp.scope === 'query') next.queryOn = true;
    if (nextOp.scope === 'header') next.headersOn = true;
    if (nextOp.scope === 'body') next.bodyOn = true;
    draft = next;
    activeTab = nextOp.scope;
    invalidModIdx = null;
    invalidModMsg = '';
  }

  export function insertDynamicVar(expr: string): void {
    if (!expr) return;
    if (draft.bodyType !== 'dynamic') {
      draft = { ...draft, bodyType: 'dynamic', bodyOn: true };
    } else if (!draft.bodyOn) {
      draft = { ...draft, bodyOn: true };
    }
    activeTab = 'body';
    if (bodyEditorRef) {
      bodyEditorRef.insertAtCursor(expr);
    } else {
      draft = { ...draft, bodyValue: `${draft.bodyValue ?? ''}${expr}` };
    }
  }

  export function replaceBodyText(nextBody: string): void {
    draft = { ...draft, bodyOn: true, bodyValue: nextBody };
    activeTab = 'body';
  }

  export function getAssistSnapshot(): {
    ruleName: string;
    ruleUrl: string;
    ruleMethod: string;
    wildcard: boolean;
    mods: ModifyOp[];
    body: string;
  } {
    return {
      ruleName: draft.name ?? '',
      ruleUrl: draft.urlPattern ?? '',
      ruleMethod: draft.method ?? 'ANY',
      wildcard: draft.wildcardEnabled !== false,
      mods: cloneRule(draft).mods ?? [],
      body: draft.bodyValue ?? '',
    };
  }

  function setTabEnabled(tab: EditorTab, on: boolean): void {
    if (tab === 'query') draft = { ...draft, queryOn: on };
    else if (tab === 'header') {
      draft = { ...draft, headersOn: on };
      if (on && headerRows.length === 0 && !isMod) {
        headerRows = [createHeaderRow()];
      }
    } else if (tab === 'body') draft = { ...draft, bodyOn: on };
    else draft = { ...draft, statusOn: on };
  }

  function hydrateDraft(rule: RewriteRule, pf?: RewritePrefill | null): void {
    let next = normalizeLoadedRule(cloneRule(rule));
    if (pf) next = applyPrefillToRule(next, pf);
    draft = next;
    baseline = ruleSnapshotKey(next);
    matchMode = (next.filter ?? '').trim() ? 'filter' : 'wildcard';
    headerRows = parseHeadersToRows(next.headersValue);
    customStatus =
      next.statusValue && !REWRITE_STATUS_CODES.some((s) => String(s.code) === next.statusValue)
        ? next.statusValue
        : '';
    modFilter = { query: '', header: '', body: '' };
    const rmkSet = new SvelteSet<number>();
    (next.mods ?? []).forEach((m, i) => {
      if ((m.remark ?? '').trim()) rmkSet.add(i);
    });
    expandedRemarks = rmkSet;
    invalidModIdx = null;
    invalidModMsg = '';
    hintError = '';
    const ui = fromApiRewriteType(next.type);
    if (pf?.openTab) {
      activeTab = pf.openTab;
    } else if (isModifyType(ui)) {
      activeTab = defaultModTab(next);
    } else if (ui === 'replace-resp') {
      activeTab = next.bodyOn || (!next.statusOn && !next.headersOn) ? 'body' : next.statusOn ? 'url' : 'header';
    } else {
      activeTab = next.bodyOn ? 'body' : next.headersOn ? 'header' : 'url';
    }
  }

  $effect(() => {
    nativeDialogs = hasNativeDialogs();
    void probeNativeDialogs().then((ok) => {
      nativeDialogs = ok;
    });
    return subscribeNativeDialogs((ok) => {
      nativeDialogs = ok;
    });
  });

  let wasEditorActive = false;
  let lastInitRuleId: string | null | undefined = undefined;
  let lastInitTypeVal: RewriteType | undefined = undefined;

  $effect(() => {
    const active = mode === 'window' || open;
    const rid = ruleId;
    const initT = initialType;
    if (!active) {
      wasEditorActive = false;
      lastInitRuleId = undefined;
      lastInitTypeVal = undefined;
      return;
    }

    const sameTarget =
      wasEditorActive &&
      rid === lastInitRuleId &&
      initT === lastInitTypeVal;
    if (sameTarget) return;

    wasEditorActive = true;
    lastInitRuleId = rid;
    lastInitTypeVal = initT;

    const token = ++initToken;
    untrack(() => {
      const initR = initialRule;
      const pf = prefill;
      if (folders.length === 0) {
        void fetchRewriteConfig()
          .then((cfg) => {
            if (token === initToken) loadedFolders = cfg.folders;
          })
          .catch(() => {});
      }
      if (initR) {
        hydrateDraft(initR, pf);
      } else if (rid) {
        void fetchRules()
          .then((list) => {
            if (token !== initToken) return;
            const found = list.find((r) => r.id === rid);
            if (found) {
              hydrateDraft(found, pf);
            } else {
              hintError = t('rewrite.rule_not_found_short');
              hydrateDraft(createBlankRule(initT), pf);
            }
          })
          .catch((err) => {
            if (token === initToken) toastError(t('rewrite.rule_not_found_short'), err);
          });
      } else {
        hydrateDraft(createBlankRule(pf?.type ? fromApiRewriteType(pf.type) : initT, pf?.folder ?? ''), pf);
      }
    });
  });

  // In standalone window mode, listen to BroadcastChannel('qing-mod-assist') directly
  // so popped-out /modassist & /dynassist sync live with /rewriteedit.
  $effect(() => {
    if (mode !== 'window') return;
    const ch = getSharedAssistChannel();
    const unsub = ch.subscribe((msg: AssistMsg) => {
      if (msg.type !== 'cmd') return;
      if (msg.kind === 'modify') {
        if (msg.action === 'ping') {
          ch.postAck({ kind: 'modify', sid: msg.sid, reqId: msg.reqId, ok: true });
          return;
        }
        if (msg.action === 'addOp' && msg.op) {
          const op: ModifyOp = {
            scope: msg.op.scope,
            action: msg.op.action,
            field: msg.op.field,
            key: msg.op.key,
            value: msg.op.value,
            valueType: msg.op.valueType,
            createMissing: msg.op.createMissing,
            pattern: msg.op.pattern,
            replace: msg.op.replace,
            regex: msg.op.regex,
            caseSensitive: msg.op.caseSensitive,
            enabled: msg.op.enabled !== false,
            remark: msg.op.remark,
          };
          pushModifyOp(op);
          const mods = (cloneRule(draft).mods ?? []).map((m) => ({
            scope: m.scope,
            action: m.action,
            field: m.field,
            key: m.key,
            value: m.value,
            valueType: m.valueType || undefined,
            createMissing: m.createMissing,
            pattern: m.pattern,
            replace: m.replace,
            regex: m.regex,
            caseSensitive: m.caseSensitive,
            enabled: m.enabled !== false,
            remark: m.remark,
          })) as AssistModifyOpPayload[];
          ch.postAck({ kind: 'modify', sid: msg.sid, reqId: msg.reqId, ok: true, mods });
        }
        return;
      }
      if (msg.kind === 'dynamic') {
        if (msg.action === 'ping') {
          ch.postAck({ kind: 'dynamic', sid: msg.sid, reqId: msg.reqId, ok: true });
          return;
        }
        if (msg.action === 'insert' && msg.expr) {
          const curBody = draft.bodyValue ?? '';
          const { inserted } = formatSmartInsertExpr(
            curBody,
            curBody.length,
            msg.expr,
            msg.valueType ?? 'string',
            Boolean(msg.useList),
          );
          insertDynamicVar(inserted);
          ch.postAck({
            kind: 'dynamic',
            sid: msg.sid,
            reqId: msg.reqId,
            ok: true,
            body: draft.bodyValue ?? '',
            count: 1,
          });
          return;
        }
        if (msg.action === 'replace' && typeof msg.nextText === 'string') {
          replaceBodyText(msg.nextText);
          ch.postAck({
            kind: 'dynamic',
            sid: msg.sid,
            reqId: msg.reqId,
            ok: true,
            body: draft.bodyValue ?? '',
            count: msg.count ?? 1,
          });
        }
      }
    });
    return unsub;
  });

  function syncHeadersFromRows(rows: HeaderRow[]): void {
    headerRows = rows;
    draft = { ...draft, headersValue: serializeHeaderRows(rows) };
  }

  function addHeaderRow(): void {
    syncHeadersFromRows([...headerRows, createHeaderRow()]);
  }

  function updateHeaderRow(id: string, field: 'name' | 'value', val: string): void {
    syncHeadersFromRows(headerRows.map((r) => (r.id === id ? { ...r, [field]: val } : r)));
  }

  function removeHeaderRow(id: string): void {
    syncHeadersFromRows(headerRows.filter((r) => r.id !== id));
  }

  async function pasteHeaders(): Promise<void> {
    if (!navigator.clipboard?.readText) {
      toast(t('re.clip_unavail'));
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      const parsed = parseClipboardHeaders(text);
      if (parsed.length === 0) {
        toast(t('re.no_valid_hdr_clip'));
        return;
      }
      const baseRows =
        headerRows.length === 1 && !headerRows[0].name.trim() && !headerRows[0].value.trim()
          ? []
          : headerRows;
      syncHeadersFromRows([...baseRows, ...parsed]);
      toast(t('re.pasted_n_hdr', { n: parsed.length, side: sideLabel }));
    } catch {
      toast(t('re.clip_perm_err'));
    }
  }

  async function copyHeaders(): Promise<void> {
    const serialized = serializeHeaderRows(headerRows);
    if (!serialized) {
      toast(t('re.no_hdr_copy', { side: sideLabel }));
      return;
    }
    try {
      await navigator.clipboard.writeText(serialized);
      const count = headerRows.filter((r) => r.name.trim()).length;
      toast(t('re.copied_n_hdr', { n: count, side: sideLabel }));
    } catch {
      toast(t('common.copy_failed'));
    }
  }

  // ---------- Local file replacement ----------
  async function handleFileChange(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    uploading = true;
    try {
      const res = await uploadRewriteBlob(file);
      if (!res.ok || !res.path) {
        toast(res.error || t('common.save_failed', { msg: '' }));
        return;
      }
      draft = { ...draft, bodyType: 'file', bodyOn: true, bodyValue: res.path };
      toast(res.name || file.name);
    } catch (err) {
      toastError(t('common.save_failed', { msg: '' }), err);
    } finally {
      uploading = false;
    }
  }

  async function handleNativePick(): Promise<void> {
    try {
      const picked = await pickNativeRewriteFile(t('re2.pick_file'));
      if (picked) {
        draft = { ...draft, bodyType: 'file', bodyOn: true, bodyValue: picked };
      }
    } catch (err) {
      toastError(t('common.save_failed', { msg: '' }), err);
    }
  }

  // ---------- Modify Op Card Actions ----------
  function addMod(action?: ModifyAction): void {
    const nextOp = createBlankModOp(activeModScope, action);
    draft = { ...draft, mods: addModOp(draft.mods ?? [], nextOp) };
    if (modFilter[activeModScope]) {
      modFilter = { ...modFilter, [activeModScope]: '' };
      toast(t('re.cleared_added'));
    }
  }

  function patchMod(globalIdx: number, patch: Partial<ModifyOp>): void {
    invalidModIdx = null;
    invalidModMsg = '';
    const next = (draft.mods ?? []).map((m, i) => (i === globalIdx ? { ...m, ...patch } : m));
    draft = { ...draft, mods: next };
  }

  function toggleRemark(globalIdx: number): void {
    const next = new SvelteSet(expandedRemarks);
    if (next.has(globalIdx)) next.delete(globalIdx);
    else next.add(globalIdx);
    expandedRemarks = next;
  }

  function handleFormatJsonMod(globalIdx: number, raw: string, compact: boolean): void {
    const res = formatJsonValueText(raw, compact);
    if (!res.ok) {
      toast(res.error === 'empty' ? t('re.enter_json_first') : t('re.json_err_fmt', { act: compact ? t('re.act_minify') : t('re.act_format') }));
      return;
    }
    patchMod(globalIdx, { value: res.text });
  }

  function handleBatchToggleMods(enable: boolean): void {
    const res = batchToggleScopedMods(draft.mods ?? [], activeModScope, enable, modFilter[activeModScope] ?? '');
    if (res.changed === 0) return;
    draft = { ...draft, mods: res.mods };
    toast(
      t('re.toggled_n', {
        act: enable ? t('rl.enable') : t('rl.stop'),
        n: res.changed,
        kind: scopedMods.isFiltered ? t('re.matched_mods') : t('re.mods_word'),
      }),
    );
  }

  function handleCardDrop(targetGlobalIdx: number): void {
    if (scopedMods.isFiltered || dragFromIdx === null || dragFromIdx === targetGlobalIdx) {
      dragFromIdx = null;
      dragOverIdx = null;
      return;
    }
    draft = {
      ...draft,
      mods: reorderScopedMods(draft.mods ?? [], activeModScope, dragFromIdx, targetGlobalIdx),
    };
    dragFromIdx = null;
    dragOverIdx = null;
  }

  // ---------- Save & Close ----------
  async function handleSave(): Promise<void> {
    if (saving) return;
    if (matchMode === 'filter' && !filterValid) {
      hintError = t('filter.expr_invalid');
      return;
    }
    const candidate: RewriteRule = {
      ...draft,
      urlPattern: matchMode === 'wildcard' ? draft.urlPattern : '',
      filter: matchMode === 'filter' ? draft.filter : '',
    };
    const res = validateAndBuildRule(candidate);
    if (!res.ok || !res.rule) {
      const msg = res.errorKey ? t(res.errorKey, res.errorParams) : t('common.save_failed', { msg: '' });
      hintError = msg;
      if (res.errorIndex !== undefined) {
        invalidModIdx = res.errorIndex;
        invalidModMsg = msg;
        if (res.errorScope) {
          activeTab = res.errorScope;
          if (modFilter[res.errorScope]) {
            modFilter = { ...modFilter, [res.errorScope]: '' };
          }
        }
      }
      toast(msg);
      return;
    }
    hintError = '';
    saving = true;
    try {
      const prevId = ruleId ?? initialRule?.id ?? undefined;
      const savedRes = await upsertRule(res.rule, prevId);
      const savedRule = savedRes?.rule ?? res.rule;
      baseline = ruleSnapshotKey(normalizeLoadedRule(savedRule));
      draft = normalizeLoadedRule(savedRule);
      toast(t('fx.saved'));
      onSaved?.(savedRule);
    } catch (err) {
      toastError(t('common.save_failed', { msg: '' }), err);
    } finally {
      saving = false;
    }
  }

  async function handleRepickType(): Promise<void> {
    if (isDirty) {
      const ok = await confirmDialog({
        text: t('re.discard_repick_confirm'),
        okText: t('re.discard_repick_ok'),
        cancelText: t('common.cancel'),
        okVariant: 'danger',
      });
      if (!ok) return;
    }
    onRepickType?.(draft.folder ?? '');
  }

  function handlePopout(): void {
    if (onPopout) {
      onPopout();
      return;
    }
    void shellOpen.rewriteEdit(ruleId ?? initialRule?.id ?? '');
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (mode === 'modal' && !open) return;
    if (isSaveShortcut(e)) {
      e.preventDefault();
      e.stopPropagation();
      void handleSave();
    }
  }

  function openModifyAssist(): void {
    onOpenModifyAssist?.({
      ruleId: ruleId ?? initialRule?.id ?? null,
      target: uiType === 'modify-req' ? 'req' : 'resp',
      scope: activeModScope,
      ops: cloneRule(draft).mods ?? [],
      ruleName: draft.name ?? '',
      ruleUrl: draft.urlPattern ?? '',
      ruleMethod: draft.method ?? 'ANY',
      wildcard: draft.wildcardEnabled !== false,
    });
  }

  function openDynamicAssist(): void {
    onOpenDynamicAssist?.({
      ruleId: ruleId ?? initialRule?.id ?? null,
      target: isReq ? 'req' : 'resp',
      bodyText: draft.bodyValue ?? '',
      ruleName: draft.name ?? '',
      ruleUrl: draft.urlPattern ?? '',
      ruleMethod: draft.method ?? 'ANY',
      wildcard: draft.wildcardEnabled !== false,
    });
  }

  const kvActions: Array<{ value: ModifyAction; labelKey: I18nKey }> = [
    { value: 'set', labelKey: 're.act_set' },
    { value: 'replace', labelKey: 're.act_replace' },
    { value: 'remove', labelKey: 'common.delete' },
  ];

  const bodyActions: Array<{ value: ModifyAction; labelKey: I18nKey }> = [
    { value: 'jsonSet', labelKey: 're.act_json_set' },
    { value: 'jsonRemove', labelKey: 're.act_json_del' },
    { value: 'formSet', labelKey: 're.act_form_set' },
    { value: 'formReplace', labelKey: 're.act_form_rep' },
    { value: 'formRemove', labelKey: 're.act_form_del' },
    { value: 'formJsonSet', labelKey: 're.act_form_jset' },
    { value: 'formJsonRemove', labelKey: 're.act_form_jdel' },
    { value: 'textReplace', labelKey: 're.act_text_rep' },
  ];

  const valueTypes: Array<{ value: ModifyValueType; label: string }> = [
    { value: 'string', label: t('re.vt_string') },
    { value: 'number', label: t('re.vt_number') },
    { value: 'boolean', label: t('re.vt_boolean') },
    { value: 'null', label: 'null' },
    { value: 'json', label: 'JSON' },
  ];
</script>

<svelte:window onkeydown={handleKeydown} />

{#snippet editorBody()}
  <div class="rw-editor-shell" data-testid="rw-editor" data-rule-type={uiType}>
    <section class="rw-editor-meta">
      <div class="rw-editor-grid">
        <label class="rw-field">
          <span class="rw-field-label">{t('col.name')}</span>
          <input
            type="text"
            class="rm-input"
            placeholder={t('rewrite.name_ph')}
            bind:value={draft.name}
            data-testid="rw-ed-name"
          />
        </label>

        <label class="rw-field">
          <span class="rw-field-label">{t('rl.root_dir')}</span>
          <select
            class="rw-select"
            value={draft.folder ?? ''}
            data-testid="rw-ed-folder"
            onchange={(e) => { draft = { ...draft, folder: (e.currentTarget as HTMLSelectElement).value }; }}
          >
            <option value="">/</option>
            {#each availableFolders as fp (fp)}
              <option value={fp}>{fp}</option>
            {/each}
          </select>
        </label>

        <label class="rw-field">
          <span class="rw-field-label">{t('fx.add_remark')}</span>
          <input
            type="text"
            class="rm-input"
            placeholder={t('re.mod_remark_ph')}
            bind:value={draft.remark}
            data-testid="rw-ed-remark"
          />
        </label>
      </div>

      <div class="rw-match-row">
        <SegmentedControl
          options={[
            { value: 'wildcard', label: 'URL', testId: 'rw-ed-match-wildcard' },
            { value: 'filter', label: 'Filter', testId: 'rw-ed-match-filter' },
          ]}
          value={matchMode}
          onChange={(v) => { matchMode = v === 'filter' ? 'filter' : 'wildcard'; }}
        />

        {#if matchMode === 'wildcard'}
          <select
            class="rw-select rw-method-select"
            value={draft.method ?? 'ANY'}
            aria-label={t('fl.find_method')}
            data-tip={t('rewrite.method_tip')}
            data-testid="rw-ed-method"
            onchange={(e) => { draft = { ...draft, method: (e.currentTarget as HTMLSelectElement).value }; }}
          >
            {#each HTTP_METHODS as m (m)}
              <option value={m}>{m}</option>
            {/each}
          </select>
          <div class="rw-match-grow">
            <MatchConditionField
              variant="url-wildcard"
              value={draft.urlPattern ?? ''}
              placeholder="https://api.example.com/*"
              testId="rw-ed-url-pattern"
              onValueChange={(v) => { draft = { ...draft, urlPattern: v }; }}
            />
          </div>
        {:else}
          <div class="rw-match-grow">
            <MatchConditionField
              variant="filter-expr"
              value={draft.filter ?? ''}
              testId="rw-ed-filter-expr"
              onValueChange={(v) => { draft = { ...draft, filter: v }; }}
              onValidationChange={(valid) => { filterValid = valid; }}
            />
          </div>
        {/if}
      </div>

      {#if isResp}
        <div class="rw-resp-opts" data-testid="rw-ed-resp-opts">
          <label class="rw-check-inline" data-tip={t('re.direct_lbl')}>
            <input
              type="checkbox"
              class="rm-chk-input"
              checked={Boolean(draft.directResponse)}
              data-testid="rw-ed-direct-response"
              onchange={(e) => {
                draft = { ...draft, directResponse: (e.currentTarget as HTMLInputElement).checked };
              }}
            />
            <span>{t('re.direct_switch')}</span>
          </label>

          {#if draft.directResponse}
            <label class="rw-check-inline">
              <input
                type="checkbox"
                class="rm-chk-input"
                checked={draft.directSendUpstream !== false}
                data-testid="rw-ed-direct-upstream"
                onchange={(e) => {
                  draft = { ...draft, directSendUpstream: (e.currentTarget as HTMLInputElement).checked };
                }}
              />
              <span>{t('re.direct_send_up')}</span>
            </label>
          {/if}

          {#if showDirectFilterWarn}
            <span class="rw-warn-hint">{t('re.direct_filter_hint')}</span>
          {/if}
        </div>
      {/if}
    </section>

    {#if !isRedirect}
      <div class="rw-editor-tabs" role="tablist">
        {#each tabDefs as tab (tab.id)}
          <button
            type="button"
            class="rw-tab-btn"
            class:active={activeTab === tab.id}
            role="tab"
            aria-selected={activeTab === tab.id}
            data-testid={`rw-ed-tab-${tab.id}`}
            onclick={() => { activeTab = tab.id; }}
          >
            <span>{tab.label}</span>
            <span class="rw-tab-dot" class:on={tab.on} aria-hidden="true"></span>
            {#if isMod && tab.on && (tab.count ?? 0) > 0}
              <span class="rw-tab-cnt">{tab.count}</span>
            {/if}
          </button>
        {/each}
        <span class="rw-tabs-spacer"></span>
        <label
          class="rw-part-toggle"
          data-tip={t(isMod ? 're.disable_mod_tip' : 're.disable_part_tip')}
        >
          <span>{t('re.part_toggle_lbl')}</span>
          <button
            type="button"
            class="rm-switch"
            class:on={isCurrentTabOn}
            role="switch"
            aria-checked={isCurrentTabOn}
            aria-label={t('re.part_toggle_lbl')}
            data-testid="rw-ed-part-toggle"
            onclick={() => setTabEnabled(activeTab, !isCurrentTabOn)}
          ></button>
        </label>
      </div>
    {/if}

    <section class="rw-editor-pane">
      {#if isRedirect}
        <div class="rw-redir-form" data-testid="rw-ed-redirect-pane">
          <div class="rw-pane-note">{t('re.redirect_note')}</div>
          <label class="rw-field">
            <span class="rw-field-label">
              {t('re.redirect_to')}
              <span class="rw-req-mark">*</span>
            </span>
            <input
              type="text"
              class="rm-input rw-mono"
              placeholder="https://localhost:3000/*"
              bind:value={draft.redirectTo}
              data-testid="rw-ed-redirect-to"
            />
            <span class="rw-pane-note">/*</span>
          </label>

          <label class="rw-field">
            <span class="rw-field-label">{t('re.exclude_url')} ({t('re.optional')})</span>
            <input
              type="text"
              class="rm-input rw-mono"
              placeholder="https://example.com/api/*"
              bind:value={draft.redirectExclude}
              data-testid="rw-ed-redirect-exclude"
            />
          </label>

          <label class="rw-check-inline">
            <input
              type="checkbox"
              class="rm-chk-input"
              checked={Boolean(draft.preserveHost)}
              data-testid="rw-ed-preserve-host"
              onchange={(e) => {
                draft = { ...draft, preserveHost: (e.currentTarget as HTMLInputElement).checked };
              }}
            />
            <span>{t('re.preserve_host_lbl')}</span>
          </label>
          <span class="rw-pane-note">{t('re.preserve_host_note')}</span>
        </div>
      {:else if !isCurrentTabOn}
        <div class="rw-pane-off" data-testid="rw-ed-pane-off">
          <Icon name="ic_page_empty2" size={44} />
          <span>{t('re.part_off')}</span>
          <button
            type="button"
            class="rm-btn rm-btn-primary"
            data-testid="rw-ed-enable-part"
            onclick={() => setTabEnabled(activeTab, true)}
          >
            {t('rl.enable')}
          </button>
        </div>
      {:else if isMod}
        <!-- Partial Modify Scope Pane -->
        <div class="rw-pane-bar">
          {#if onOpenModifyAssist}
            <button
              type="button"
              class="rm-btn"
              data-tip={t('re.mod_assist_tip')}
              data-testid="rw-ed-open-mod-assist"
              onclick={openModifyAssist}
            >
              <Icon name="ic_tool_regex" size={14} />
              <span>{t('re.mod_assist')}</span>
            </button>
          {/if}

          <label class="rm-search">
            <Icon name="ui_search" />
            <input
              type="text"
              class="rm-search-input"
              placeholder={t('re.search_mod_ph')}
              value={modFilter[activeModScope]}
              data-testid="rw-ed-mod-search"
              oninput={(e) => {
                modFilter = {
                  ...modFilter,
                  [activeModScope]: (e.currentTarget as HTMLInputElement).value,
                };
              }}
            />
            {#if modFilter[activeModScope]}
              <button
                type="button"
                class="rm-search-clear"
                aria-label={t('common.clear_search')}
                onclick={() => { modFilter = { ...modFilter, [activeModScope]: '' }; }}
              >
                <Icon name="ic_close" />
              </button>
            {/if}
          </label>

          <span class="rw-pane-note">
            {#if scopedMods.isFiltered}
              {t('re.stat_matched', { vis: scopedMods.visible.length, total: scopedMods.all.length })}
            {:else if scopedMods.all.length > 0}
              {t('re.stat_total', { total: scopedMods.all.length, en: scopedMods.enabledVisibleCount })}
            {:else}
              {t('re.stat_zero')}
            {/if}
          </span>

          <span class="rw-pane-bar-spacer"></span>

          <button
            type="button"
            class="rm-btn"
            disabled={scopedMods.visible.length === 0 || scopedMods.disabledVisibleCount === 0}
            onclick={() => handleBatchToggleMods(true)}
          >
            {scopedMods.isFiltered ? t('re.en_matched', { n: scopedMods.visible.length }) : t('re.en_all')}
          </button>
          <button
            type="button"
            class="rm-btn"
            disabled={scopedMods.visible.length === 0 || scopedMods.enabledVisibleCount === 0}
            onclick={() => handleBatchToggleMods(false)}
          >
            {scopedMods.isFiltered ? t('re.dis_matched', { n: scopedMods.visible.length }) : t('re.dis_all')}
          </button>

          {#if activeModScope === 'query'}
            <button type="button" class="rm-btn rm-btn-primary" data-testid="rw-ed-add-mod" onclick={() => addMod('set')}>
              {t('re.add_param')}
            </button>
          {:else if activeModScope === 'header'}
            <button type="button" class="rm-btn rm-btn-primary" data-testid="rw-ed-add-mod" onclick={() => addMod('set')}>
              {t('re.add_side_hdr', { side: sideLabel })}
            </button>
          {:else}
            <button type="button" class="rm-btn rm-btn-primary" data-testid="rw-ed-add-mod-json" onclick={() => addMod('jsonSet')}>
              {t('re.add_json_field')}
            </button>
            <button type="button" class="rm-btn" data-testid="rw-ed-add-mod-form" onclick={() => addMod('formSet')}>
              {t('re.add_form_field')}
            </button>
            <button type="button" class="rm-btn" data-testid="rw-ed-add-mod-text" onclick={() => addMod('textReplace')}>
              {t('re.add_text_rep')}
            </button>
          {/if}
        </div>

        <div class="rw-mod-list" data-testid="rw-ed-mod-list">
          {#if scopedMods.visible.length === 0}
            <div class="rw-pane-off">
              <Icon name="ic_page_empty2" size={40} />
              <span>
                {scopedMods.isFiltered
                  ? t('re.no_match_mod', { kw: scopedMods.kw })
                  : activeModScope === 'body'
                    ? t('re.empty_body_mod')
                    : t('re.empty_side_mod', { title: sideLabel })}
              </span>
            </div>
          {:else}
            {#each scopedMods.visible as entry, pos (entry.globalIndex)}
              {@const op = entry.op}
              {@const gi = entry.globalIndex}
              {@const hasRemark = Boolean((op.remark ?? '').trim())}
              {@const showRemark = hasRemark || expandedRemarks.has(gi)}
              {@const isInvalid = invalidModIdx === gi}
              {@const isRepAction = op.action === 'replace' || op.action === 'textReplace' || op.action === 'formReplace'}
              {@const isJsonSet = op.action === 'jsonSet' || op.action === 'formJsonSet'}
              {@const isFormJson = op.action === 'formJsonSet' || op.action === 'formJsonRemove'}
              {@const jsonCheck = isJsonSet && op.valueType === 'json' ? validateJsonValueText(op.value ?? '') : null}
              <div
                class="rw-mod-card"
                class:is-off={op.enabled === false}
                class:is-invalid={isInvalid}
                class:is-drag-over={dragOverIdx === gi}
                draggable={!scopedMods.isFiltered}
                data-testid={`rw-ed-mod-card-${gi}`}
                role="listitem"
                ondragstart={() => { dragFromIdx = gi; }}
                ondragover={(e) => {
                  if (scopedMods.isFiltered) return;
                  e.preventDefault();
                  dragOverIdx = gi;
                }}
                ondragleave={() => { if (dragOverIdx === gi) dragOverIdx = null; }}
                ondrop={(e) => {
                  e.preventDefault();
                  handleCardDrop(gi);
                }}
                ondragend={() => { dragFromIdx = null; dragOverIdx = null; }}
              >
                <div class="rw-mod-card-head">
                  <span
                    class="rw-mod-grip"
                    class:disabled={scopedMods.isFiltered}
                    data-tip={scopedMods.isFiltered ? t('re.filt_no_drag') : t('re.drag_reorder')}
                  >
                    ⋮⋮
                  </span>
                  <input
                    type="checkbox"
                    class="rm-chk-input"
                    checked={op.enabled !== false}
                    aria-label={t('re.enable_toggle')}
                    data-testid={`rw-ed-mod-toggle-${gi}`}
                    onchange={() => { draft = { ...draft, mods: toggleModOp(draft.mods ?? [], gi) }; }}
                  />
                  <select
                    class="rw-select"
                    value={op.action}
                    data-testid={`rw-ed-mod-action-${gi}`}
                    onchange={(e) => {
                      const action = (e.currentTarget as HTMLSelectElement).value as ModifyAction;
                      patchMod(gi, { action });
                    }}
                  >
                    {#each activeModScope === 'body' ? bodyActions : kvActions as act (act.value)}
                      <option value={act.value}>{t(act.labelKey)}</option>
                    {/each}
                  </select>

                  {#if isJsonSet}
                    <label class="rw-check-inline" data-tip={t('re.auto_add_tip')}>
                      <input
                        type="checkbox"
                        class="rm-chk-input"
                        checked={op.createMissing !== false}
                        data-testid={`rw-ed-mod-autocreate-${gi}`}
                        onchange={(e) => {
                          patchMod(gi, { createMissing: (e.currentTarget as HTMLInputElement).checked });
                        }}
                      />
                      <span>{t('re.auto_add')}</span>
                    </label>
                  {/if}

                  <div class="rw-mod-ops">
                    <button
                      type="button"
                      class="rm-btn rm-btn-icon rm-btn-ghost"
                      class:active={showRemark}
                      aria-label={t('re.mod_remark_btn_tip')}
                      data-tip={t('re.mod_remark_btn_tip')}
                      data-testid={`rw-ed-mod-remark-btn-${gi}`}
                      onclick={() => toggleRemark(gi)}
                    >
                      <Icon name="ic_editor_chat" size={13} />
                    </button>
                    <button
                      type="button"
                      class="rm-btn rm-btn-icon rm-btn-ghost"
                      disabled={scopedMods.isFiltered || pos === 0}
                      aria-label={t('rl.move_up')}
                      data-tip={scopedMods.isFiltered ? t('re.filt_no_reorder') : t('rl.move_up')}
                      onclick={() => { draft = { ...draft, mods: moveModOp(draft.mods ?? [], activeModScope, gi, -1) }; }}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      class="rm-btn rm-btn-icon rm-btn-ghost"
                      disabled={scopedMods.isFiltered || pos >= scopedMods.visible.length - 1}
                      aria-label={t('rl.move_down')}
                      data-tip={scopedMods.isFiltered ? t('re.filt_no_reorder') : t('rl.move_down')}
                      onclick={() => { draft = { ...draft, mods: moveModOp(draft.mods ?? [], activeModScope, gi, 1) }; }}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      class="rm-btn rm-btn-icon rm-btn-ghost"
                      aria-label={t('re.dup_row')}
                      data-tip={t('re.dup_row')}
                      data-testid={`rw-ed-mod-dup-${gi}`}
                      onclick={() => { draft = { ...draft, mods: duplicateModOp(draft.mods ?? [], gi) }; }}
                    >
                      <Icon name="ic_action_copy" size={13} />
                    </button>
                    <button
                      type="button"
                      class="rm-btn rm-btn-icon rm-btn-ghost"
                      aria-label={t('re.del_item')}
                      data-tip={t('re.del_item')}
                      data-testid={`rw-ed-mod-del-${gi}`}
                      onclick={() => { draft = { ...draft, mods: removeModOp(draft.mods ?? [], gi) }; }}
                    >
                      <Icon name="ic_close" size={13} />
                    </button>
                  </div>
                </div>

                <div class="rw-mod-fields">
                  {#if isFormJson}
                    <input
                      type="text"
                      class="rm-input rw-mono"
                      placeholder={t('re.form_field')}
                      value={op.field ?? ''}
                      oninput={(e) => patchMod(gi, { field: (e.currentTarget as HTMLInputElement).value })}
                    />
                  {/if}

                  {#if op.action !== 'textReplace'}
                    <input
                      type="text"
                      class="rm-input rw-mono"
                      placeholder={isJsonSet ? t('re.jpath_ph') : t('re.param_name_ph')}
                      value={op.key ?? ''}
                      data-testid={`rw-ed-mod-key-${gi}`}
                      oninput={(e) => patchMod(gi, { key: (e.currentTarget as HTMLInputElement).value })}
                    />
                  {/if}

                  {#if isRepAction}
                    <div class="rw-mod-pat-wrap">
                      <input
                        type="text"
                        class="rm-input rw-mono"
                        placeholder={t('re.match_pat_ph')}
                        value={op.pattern ?? ''}
                        data-testid={`rw-ed-mod-pattern-${gi}`}
                        oninput={(e) => patchMod(gi, { pattern: (e.currentTarget as HTMLInputElement).value })}
                      />
                      <button
                        type="button"
                        class="rw-flag-btn"
                        class:on={Boolean(op.caseSensitive)}
                        aria-pressed={Boolean(op.caseSensitive)}
                        data-tip={t('common.case_sensitive')}
                        data-testid={`rw-ed-mod-cs-${gi}`}
                        onclick={() => patchMod(gi, { caseSensitive: !op.caseSensitive })}
                      >
                        Aa
                      </button>
                      <button
                        type="button"
                        class="rw-flag-btn"
                        class:on={Boolean(op.regex)}
                        aria-pressed={Boolean(op.regex)}
                        data-tip={t('common.regex')}
                        data-testid={`rw-ed-mod-rx-${gi}`}
                        onclick={() => patchMod(gi, { regex: !op.regex })}
                      >
                        .*
                      </button>
                    </div>
                    <input
                      type="text"
                      class="rm-input rw-mono"
                      placeholder={t('re.replace_with_ph')}
                      value={op.replace ?? ''}
                      data-testid={`rw-ed-mod-replace-${gi}`}
                      oninput={(e) => patchMod(gi, { replace: (e.currentTarget as HTMLInputElement).value })}
                    />
                  {:else if isJsonSet}
                    <select
                      class="rw-select"
                      value={op.valueType || 'string'}
                      onchange={(e) => {
                        const vt = (e.currentTarget as HTMLSelectElement).value as ModifyValueType;
                        patchMod(gi, { valueType: vt, value: vt === 'boolean' ? 'true' : op.value });
                      }}
                    >
                      {#each valueTypes as vt (vt.value)}
                        <option value={vt.value}>{vt.label}</option>
                      {/each}
                    </select>
                    {#if op.valueType === 'boolean'}
                      <select
                        class="rw-select"
                        value={String(op.value || 'true').toLowerCase() === 'false' ? 'false' : 'true'}
                        onchange={(e) => patchMod(gi, { value: (e.currentTarget as HTMLSelectElement).value })}
                      >
                        <option value="true">true</option>
                        <option value="false">false</option>
                      </select>
                    {:else if op.valueType === 'null'}
                      <input type="text" class="rm-input rw-mono" value="null" disabled />
                    {:else if op.valueType === 'json'}
                      <div class="rw-inline-row">
                        <input
                          type="text"
                          class="rm-input rw-mono"
                          placeholder={t('re.json_eg_ph')}
                          value={op.value ?? ''}
                          oninput={(e) => patchMod(gi, { value: (e.currentTarget as HTMLInputElement).value })}
                        />
                        <button type="button" class="rm-btn" onclick={() => handleFormatJsonMod(gi, op.value ?? '', false)}>
                          {t('re.act_format')}
                        </button>
                        <button type="button" class="rm-btn" onclick={() => handleFormatJsonMod(gi, op.value ?? '', true)}>
                          {t('re.act_minify')}
                        </button>
                      </div>
                    {:else}
                      <input
                        type="text"
                        class="rm-input rw-mono"
                        placeholder={t('re.target_val_ph')}
                        value={op.value ?? ''}
                        data-testid={`rw-ed-mod-val-${gi}`}
                        oninput={(e) => patchMod(gi, { value: (e.currentTarget as HTMLInputElement).value })}
                      />
                    {/if}
                  {:else if op.action !== 'jsonRemove' && op.action !== 'formJsonRemove'}
                    <input
                      type="text"
                      class="rm-input rw-mono"
                      placeholder={op.action === 'remove' || op.action === 'formRemove' ? t('re.cond_val_ph') : t('re.target_val_ph')}
                      value={op.value ?? ''}
                      data-testid={`rw-ed-mod-val-${gi}`}
                      oninput={(e) => patchMod(gi, { value: (e.currentTarget as HTMLInputElement).value })}
                    />
                  {/if}
                </div>

                {#if jsonCheck && !jsonCheck.ok}
                  <div class="rw-mod-err">{t('re.json_err_prefix', { err: jsonCheck.error })}</div>
                {/if}

                {#if showRemark}
                  <div class="rw-mod-remark">
                    <Icon name="ic_editor_chat" size={12} />
                    <input
                      type="text"
                      class="rm-input"
                      placeholder={t('re.mod_remark_ph')}
                      value={op.remark ?? ''}
                      data-testid={`rw-ed-mod-remark-in-${gi}`}
                      oninput={(e) => patchMod(gi, { remark: (e.currentTarget as HTMLInputElement).value })}
                    />
                  </div>
                {/if}

                {#if isInvalid && invalidModMsg}
                  <div class="rw-mod-err" data-testid={`rw-ed-mod-err-${gi}`}>{invalidModMsg}</div>
                {/if}
              </div>
            {/each}
          {/if}
        </div>
      {:else if activeTab === 'url'}
        {#if isReq}
          <div class="rw-pane-bar">
            <span class="rw-field-label">{t('fl.find_method')}</span>
            <select
              class="rw-select rw-method-select"
              value={draft.reqMethod ?? ''}
              data-testid="rw-ed-req-method"
              onchange={(e) => { draft = { ...draft, reqMethod: (e.currentTarget as HTMLSelectElement).value }; }}
            >
              {#each REQ_LINE_METHODS as m (m || 'keep')}
                <option value={m}>{m || t('re.no_replace')}</option>
              {/each}
            </select>
            <span class="rw-pane-note">{t('re.req_line_note')}</span>
          </div>
          <div class="rw-editor-box">
            <RuleCodeEditor
              value={draft.reqPath ?? ''}
              lang="text"
              highlightVars={true}
              placeholder="/foo/bar?hello=world"
              testId="rw-ed-req-path-editor"
              onChange={(v) => { draft = { ...draft, reqPath: v }; }}
            />
          </div>
        {:else}
          <div class="rw-status-grid" data-testid="rw-ed-status-grid">
            {#each REWRITE_STATUS_CODES as st (st.code)}
              <button
                type="button"
                class="rw-status-item"
                class:active={String(draft.statusValue ?? '') === String(st.code)}
                data-testid={`rw-ed-status-${st.code}`}
                onclick={() => {
                  draft = { ...draft, statusValue: String(st.code) };
                  customStatus = '';
                }}
              >
                <span class="rw-status-code">{st.code}</span>
                <span>{st.text}</span>
              </button>
            {/each}
          </div>
          <div class="rw-inline-row">
            <span class="rw-field-label">{t('common.custom')}</span>
            <input
              type="text"
              class="rm-input rw-delay-input rw-mono"
              placeholder="403"
              value={customStatus || (!isStandardStatus ? (draft.statusValue ?? '') : '')}
              data-testid="rw-ed-custom-status"
              oninput={(e) => {
                const digits = (e.currentTarget as HTMLInputElement).value.replace(/[^0-9]/g, '').slice(0, 3);
                customStatus = digits;
                draft = { ...draft, statusValue: digits };
              }}
            />
          </div>
        {/if}
      {:else if activeTab === 'header'}
        <div class="rw-pane-bar">
          <span class="rw-pane-note">{t('re.hdr_replace_note', { side: sideLabel })}</span>
          <span class="rw-pane-bar-spacer"></span>
          <button type="button" class="rm-btn rm-btn-primary" data-testid="rw-ed-hdr-add" onclick={addHeaderRow}>
            {t('re.add_side_hdr', { side: sideLabel })}
          </button>
          <button type="button" class="rm-btn" data-tip={t('re.paste_hdr_tip')} onclick={() => void pasteHeaders()}>
            {t('re.paste')}
          </button>
          <button type="button" class="rm-btn" data-tip={t('re.copy_hdr_tip')} onclick={() => void copyHeaders()}>
            {t('common.copy')}
          </button>
        </div>

        <div class="rw-hdr-list" data-testid="rw-ed-hdr-list">
          {#if headerRows.length === 0}
            <div class="rw-pane-note">{t('re.hdr_empty', { side: sideLabel })}</div>
          {:else}
            {#each headerRows as row (row.id)}
              <div class="rw-hdr-row">
                <input
                  type="text"
                  class="rm-input rw-mono"
                  placeholder={t('re.hdr_name_ph')}
                  value={row.name}
                  oninput={(e) => updateHeaderRow(row.id, 'name', (e.currentTarget as HTMLInputElement).value)}
                />
                <input
                  type="text"
                  class="rm-input rw-mono"
                  placeholder={t('re.hdr_val_ph')}
                  value={row.value}
                  oninput={(e) => updateHeaderRow(row.id, 'value', (e.currentTarget as HTMLInputElement).value)}
                />
                <button
                  type="button"
                  class="rm-btn rm-btn-icon rm-btn-ghost"
                  aria-label={t('re.del_row')}
                  data-tip={t('re.del_row')}
                  onclick={() => removeHeaderRow(row.id)}
                >
                  <Icon name="ic_close" size={13} />
                </button>
              </div>
            {/each}
          {/if}
        </div>
      {:else}
        <!-- Body Pane -->
        <div class="rw-pane-bar">
          <span class="rw-field-label">{t('fx.ah_type')}</span>
          <select
            class="rw-select"
            value={currentBodyType}
            data-testid="rw-ed-body-type"
            onchange={(e) => {
              draft = { ...draft, bodyType: (e.currentTarget as HTMLSelectElement).value as RewriteBodyType };
            }}
          >
            <option value="text">{t('fl.mime_text')}</option>
            <option value="json">JSON</option>
            <option value="xml">XML</option>
            <option value="html">HTML</option>
            <option value="dynamic">{isReq ? t('re.dyn_req') : t('re.dyn_resp')}</option>
            <option value="file">{t('re2.body_file')}</option>
            <option value="empty">{t('re.no_replace')}</option>
          </select>

          {#if currentBodyType === 'dynamic' && onOpenDynamicAssist}
            <button
              type="button"
              class="rm-btn"
              data-tip={t('re.var_assist_tip')}
              data-testid="rw-ed-open-dyn-assist"
              onclick={openDynamicAssist}
            >
              <span>{t('re.var_assist')}</span>
            </button>
          {/if}

          <span class="rw-pane-bar-spacer"></span>
          <span class="rw-pane-note" data-tip={t('re.jsonc_hint_tip')}>JSONC</span>
        </div>

        {#if currentBodyType === 'file'}
          <div class="rw-file-card" data-testid="rw-ed-file-card">
            <input
              type="text"
              class="rm-input rw-mono"
              placeholder={t('re2.or_local_path')}
              bind:value={draft.bodyValue}
              data-testid="rw-ed-file-path"
            />
            <div class="rw-file-actions">
              <input
                bind:this={fileInputEl}
                type="file"
                class="rw-file-input-hidden"
                data-testid="rw-ed-file-input"
                onchange={(e) => void handleFileChange(e)}
              />
              <button
                type="button"
                class="rm-btn rm-btn-primary"
                disabled={uploading}
                data-testid="rw-ed-upload-btn"
                onclick={() => fileInputEl?.click()}
              >
                <Icon name="ic_action_import" size={14} />
                <span>{t('re2.upload_file')}</span>
              </button>
              {#if nativeDialogs}
                <button
                  type="button"
                  class="rm-btn"
                  data-testid="rw-ed-native-pick-btn"
                  onclick={() => void handleNativePick()}
                >
                  <span>{t('re2.pick_file')}</span>
                </button>
              {/if}
            </div>
          </div>
        {:else if currentBodyType !== 'empty'}
          <div class="rw-editor-box">
            <RuleCodeEditor
              bind:this={bodyEditorRef}
              value={draft.bodyValue ?? ''}
              lang={bodyTypeToEditorLang(currentBodyType)}
              highlightVars={true}
              placeholder={t('re.body_ph', { side: sideLabel })}
              testId="rw-ed-body-editor"
              onChange={(v) => { draft = { ...draft, bodyValue: v }; }}
            />
          </div>
        {/if}
      {/if}
    </section>
  </div>
{/snippet}

{#snippet editorFooter()}
  <div class="rw-editor-foot">
    {#if !(ruleId || initialRule?.id) && onRepickType}
      <button
        type="button"
        class="rm-btn"
        data-testid="rw-ed-repick-type"
        onclick={() => void handleRepickType()}
      >
        {t('re.back_pick_type')}
      </button>
    {/if}
    {#if hintError}
      <span class="rw-editor-hint" data-testid="rw-ed-error">{hintError}</span>
    {:else if isDirty}
      <RuleStatusPill label={t('fa.unsaved_label')} tone="warning" />
    {/if}
    <span class="rw-editor-foot-spacer"></span>
    <button
      type="button"
      class="rm-btn"
      data-testid="rw-ed-cancel"
      onclick={async () => {
        if (isDirty) {
          const ok = await confirmDialog({
            text: t('common.unsaved_confirm'),
            okText: t('common.discard_and_close'),
            cancelText: t('common.cancel'),
            okVariant: 'danger',
          });
          if (!ok) return;
        }
        open = false;
        onClose?.();
      }}
    >
      {t('common.cancel')}
    </button>
    <button
      type="button"
      class="rm-btn rm-btn-primary"
      disabled={saving}
      data-testid="rw-ed-save"
      onclick={() => void handleSave()}
    >
      {t('common.save')}
    </button>
  </div>
{/snippet}

{#if mode === 'window'}
  <div class="rw-list-pane" data-testid="rw-editor-window">
    <div class="rw-win-head">
      <h1 class="rw-win-title">
        <span>{titleText}</span>
        {#if isDirty}
          <span class="rw-dirty-dot" data-tip={t('fa.unsaved_label')}></span>
        {/if}
      </h1>
      {#if onClose}
        <button
          type="button"
          class="rm-btn rm-btn-icon rm-btn-ghost"
          aria-label={t('common.close')}
          data-tip={t('common.close_esc')}
          onclick={onClose}
        >
          <Icon name="ic_close" size={14} />
        </button>
      {/if}
    </div>
    {@render editorBody()}
    <div class="rw-win-foot">
      {@render editorFooter()}
    </div>
  </div>
{:else}
  <ModalShell
    bind:open
    tier="rich"
    title={titleText}
    dirty={isDirty}
    testId="rw-editor-modal"
    onPopout={handlePopout}
    onClose={() => onClose?.()}
  >
    {@render editorBody()}
    {#snippet footer()}
      {@render editorFooter()}
    {/snippet}
  </ModalShell>
{/if}
