<script lang="ts">
  // ============================================================
  // Modify Assist Modal / Standalone Window (/modassist, Issue #7)
  // - Reuses QJSONCore (lossless BigInt) + DetailJsonTree.svelte
  // - Reuses RuleCodeEditor (lazy CM6, diffMode) for live unified diff
  // - Syncs live with host RewriteEditor via assist-channel.ts
  // ============================================================
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.svelte';
  import { shellOpen } from '../../lib/shell';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import Qsel, { type QselOption } from '../../lib/ui/Qsel.svelte';
  import { toast } from '../../lib/ui/toast';
  import DetailJsonTree from '../detail/DetailJsonTree.svelte';
  import { parseQJson, stringifyQJson, type QJsonValue } from '../detail/qjson-core';
  import { RuleCodeEditor, SegmentedControl, type RuleCodeLanguage, type SegmentedOption } from '../rules';
  import {
    getSharedAssistChannel,
    type AssistModifyOpPayload,
    type ModifyAssistCtx,
  } from './assist-channel';
  import {
    buildModifyPreviewDiffText,
    djtPathToModPath,
    fetchModifyRecent,
    formatModifyOpSummary,
    inspectModifySample,
    lookupQJsonByDjtPath,
    prettyCanonicalJson,
    previewModifySample,
    toWildcardPath,
    type ModifyInspectResp,
    type ModifyPreviewResp,
    type ModifyRawType,
    type ModifyRecentFlowItem,
    type ModifyScope,
    type ModifySide,
  } from './modify-assist-api';
  import './assists.css';

  interface Props {
    open?: boolean;
    mode?: 'modal' | 'window';
    target?: 'req' | 'resp';
    sessionId?: string;
    ruleName?: string;
    ruleUrl?: string;
    ruleMethod?: string;
    wildcard?: boolean;
    preferredFlowId?: string;
    initialOps?: unknown[];
    onPushOp?: (op: AssistModifyOpPayload) => void;
    onPopout?: () => void;
    onClose?: () => void;
  }

  let {
    open = $bindable(false),
    mode = 'modal',
    target = 'req',
    sessionId = '',
    ruleName = '',
    ruleUrl = '',
    ruleMethod = '',
    wildcard = true,
    preferredFlowId = '',
    initialOps = [],
    onPushOp,
    onPopout,
    onClose,
  }: Props = $props();

  const isWindow = $derived(mode === 'window');
  const active = $derived(isWindow || open);

  // Remote context synced over assist-channel when running standalone (/modassist)
  let remoteCtx = $state<ModifyAssistCtx | null>(null);
  let activeSid = $state('');

  const effSide = $derived<ModifySide>(
    isWindow && remoteCtx
      ? remoteCtx.reType === 'modifyResponse'
        ? 'response'
        : 'request'
      : target === 'resp'
        ? 'response'
        : 'request',
  );
  const effRuleName = $derived(isWindow && remoteCtx ? (remoteCtx.ruleName ?? '') : ruleName);
  const effRuleUrl = $derived(isWindow && remoteCtx ? (remoteCtx.ruleUrl ?? '') : ruleUrl);
  const effRuleMethod = $derived(isWindow && remoteCtx ? (remoteCtx.ruleMethod ?? '') : ruleMethod);
  const effWildcard = $derived(isWindow && remoteCtx ? remoteCtx.wildcard !== false : wildcard);
  const effPreferredFlowId = $derived(
    isWindow && remoteCtx ? (remoteCtx.preferredFlowId ?? '') : preferredFlowId,
  );

  let localOps = $state<AssistModifyOpPayload[]>([]);
  const previewOps = $derived<AssistModifyOpPayload[]>(
    isWindow && remoteCtx ? remoteCtx.mods : localOps,
  );

  // Sample & input state
  let recentFlows = $state<ModifyRecentFlowItem[]>([]);
  let flowId = $state('');
  let recentKw = $state('');
  let rawMode = $state(false);
  let rawText = $state('');
  let rawType = $state<ModifyRawType>('auto');
  let inspectData = $state<ModifyInspectResp | null>(null);
  let previewData = $state<ModifyPreviewResp | null>(null);
  let inspectLoading = $state(false);

  // Left pane tabs & filters
  let activeTab = $state<ModifyScope>('body');
  let bodyView = $state<'tree' | 'raw'>('tree');
  let kvFilter = $state('');
  let kvSort = $state<'none' | 'asc' | 'desc'>('none');
  let formFilter = $state('');

  // Selection & Quick Rule Builder state
  interface SelectedField {
    scope: ModifyScope;
    key: string;
    field?: string;
    path: string;
    wildPath: string;
    useWild: boolean;
    value: string;
    valueType: 'string' | 'number' | 'boolean' | 'null' | 'json';
    isJSON: boolean;
    isForm: boolean;
    isFormJSON: boolean;
  }

  let selected = $state<SelectedField | null>(null);
  let bAction = $state<AssistModifyOpPayload['action']>('jsonSet');
  let bField = $state('');
  let bKey = $state('');
  let bValue = $state('');
  let bValueType = $state<'string' | 'number' | 'boolean' | 'null' | 'json'>('string');
  let bCreateMissing = $state(true);
  let bPattern = $state('');
  let bReplace = $state('');
  let bRegex = $state(false);
  let bCaseSensitive = $state(false);
  let bRemark = $state('');

  // Right bottom diff state
  let showDiffContext = $state(true);
  let hitsExpanded = $state(false);
  let pushedCount = $state(0);

  // Splitters
  let leftPct = $state(50);
  let builderHeight = $state(250);
  let mainEl = $state<HTMLDivElement | null>(null);
  let rightPaneEl = $state<HTMLDivElement | null>(null);
  let draggingX = $state(false);
  let draggingY = $state(false);

  let inspectTimer: ReturnType<typeof setTimeout> | null = null;
  let previewTimer: ReturnType<typeof setTimeout> | null = null;
  let recentTimer: ReturnType<typeof setTimeout> | null = null;
  let inspectSeq = 0;
  let previewSeq = 0;

  const sideTitle = $derived(
    effSide === 'response' ? t('re.type_mod_resp_n') : t('re.type_mod_req_n'),
  );
  const fullTitle = $derived(
    t('ma.title_side', { side: sideTitle }) + (effRuleName ? ` · ${effRuleName}` : ''),
  );

  // Lossless QJSONCore parse of current sample body
  const parsedBodyJson = $derived.by<{ ok: true; value: QJsonValue; bigIntCount: number } | null>(
    () => {
      const body = inspectData?.body ?? '';
      if (!body.trim()) return null;
      const res = parseQJson(body, { tolerant: true });
      if (!res.ok) return null;
      return { ok: true, value: res.value, bigIntCount: res.bigIntCount };
    },
  );

  const flowOptions = $derived.by<QselOption[]>(() => {
    const opts: QselOption[] = [{ value: '', text: t('ma.select_recent_flow') }];
    if (flowId && !recentFlows.some((it) => it.id === flowId)) {
      opts.push({
        value: flowId,
        text: `${t('ma.cur_session_tag')} ${effRuleUrl || flowId}`,
      });
    }
    for (const it of recentFlows) {
      const tag = it.matched ? `${t('ma.hit_tag')} ` : '';
      const sc = it.statusCode ? ` ${it.statusCode}` : '';
      opts.push({
        value: it.id,
        text: `${tag}${it.method || 'GET'}${sc} ${it.url || it.path || it.id}`,
      });
    }
    return opts;
  });

  const rawTypeOptions = $derived<QselOption[]>([
    { value: 'auto', text: t('ma.auto_detect') },
    { value: 'form', text: t('ma.fmt_form') },
    { value: 'http', text: t('ma.fmt_http') },
    { value: 'json', text: t('ma.fmt_json') },
    { value: 'query', text: t('ma.fmt_query') },
    { value: 'headers', text: t('ma.req_resp_hdr') },
    { value: 'text', text: t('ma.fmt_text') },
  ]);

  const tabOptions = $derived.by<SegmentedOption[]>(() => {
    if (effSide === 'request') {
      const qCnt = inspectData?.query?.length ?? 0;
      const hCnt = inspectData?.headers?.length ?? 0;
      return [
        { value: 'query', label: `${t('fa.tab_query')} (${qCnt})`, testId: 'ma-tab-query' },
        { value: 'header', label: `${t('fl.find_req_header')} (${hCnt})`, testId: 'ma-tab-header' },
        { value: 'body', label: t('fl.find_req_body'), testId: 'ma-tab-body' },
      ];
    }
    const hCnt = inspectData?.headers?.length ?? 0;
    return [
      { value: 'header', label: `${t('fl.find_resp_header')} (${hCnt})`, testId: 'ma-tab-header' },
      { value: 'body', label: t('fl.find_resp_body'), testId: 'ma-tab-body' },
    ];
  });

  const bodyViewOptions = $derived<SegmentedOption[]>([
    { value: 'tree', label: t('ma.view_tree'), testId: 'ma-body-view-tree' },
    { value: 'raw', label: t('ma.view_raw'), testId: 'ma-body-view-raw' },
  ]);

  const builderActionOptions = $derived.by<QselOption[]>(() => {
    if (!selected || selected.scope === 'query' || selected.scope === 'header') {
      return [
        { value: 'set', text: t('ma.act_set_desc') },
        { value: 'replace', text: t('re.act_replace') },
        { value: 'remove', text: t('common.delete') },
      ];
    }
    if (selected.isForm) {
      return [
        { value: 'formJsonSet', text: t('re.act_form_jset') },
        { value: 'formJsonRemove', text: t('re.act_form_jdel') },
        { value: 'formSet', text: t('re.act_form_set') },
        { value: 'formReplace', text: t('re.act_form_rep') },
        { value: 'formRemove', text: t('re.act_form_del') },
        { value: 'textReplace', text: t('re.act_text_rep') },
      ];
    }
    if (selected.isJSON || parsedBodyJson?.ok) {
      return [
        { value: 'jsonSet', text: t('re.act_json_set') },
        { value: 'jsonRemove', text: t('ma.act_json_del_field') },
        { value: 'textReplace', text: t('re.act_text_rep') },
      ];
    }
    return [{ value: 'textReplace', text: t('re.act_text_rep') }];
  });

  const valueTypeOptions = $derived<QselOption[]>([
    { value: 'string', text: t('re.vt_string') },
    { value: 'number', text: t('re.vt_number') },
    { value: 'boolean', text: t('re.vt_boolean') },
    { value: 'null', text: 'null' },
    { value: 'json', text: 'JSON' },
  ]);

  const boolOptions: QselOption[] = [
    { value: 'true', text: 'true' },
    { value: 'false', text: 'false' },
  ];

  const kvItems = $derived.by(() => {
    const raw = activeTab === 'query' ? (inspectData?.query ?? []) : (inspectData?.headers ?? []);
    const q = kvFilter.trim().toLowerCase();
    const filtered = q
      ? raw.filter((it) => it.key.toLowerCase().includes(q) || it.value.toLowerCase().includes(q))
      : [...raw];
    if (kvSort === 'asc') filtered.sort((a, b) => a.key.localeCompare(b.key));
    else if (kvSort === 'desc') filtered.sort((a, b) => b.key.localeCompare(a.key));
    return filtered;
  });

  const filteredFormFields = $derived.by(() => {
    const list = inspectData?.formFields ?? [];
    const q = formFilter.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (f) => f.key.toLowerCase().includes(q) || f.value.toLowerCase().includes(q),
    );
  });

  const rawBodyLang = $derived<RuleCodeLanguage>(
    parsedBodyJson?.ok ? 'json' : inspectData?.detectedFormat === 'http' ? 'http-raw' : 'text',
  );

  const unifiedDiffText = $derived(buildModifyPreviewDiffText(previewData, showDiffContext));
  const hitCount = $derived(previewData?.opHits?.filter((h) => h.changed).length ?? 0);
  const totalOpsCount = $derived(previewData?.opHits?.length ?? 0);
  const hasWildcard = $derived(Boolean(selected?.wildPath || toWildcardPath(bKey)));
  const isReplaceAction = $derived(
    bAction === 'replace' || bAction === 'textReplace' || bAction === 'formReplace',
  );
  const isJsonSetAction = $derived(bAction === 'jsonSet' || bAction === 'formJsonSet');
  const isJsonAction = $derived(
    bAction === 'jsonSet' ||
      bAction === 'jsonRemove' ||
      bAction === 'formJsonSet' ||
      bAction === 'formJsonRemove',
  );
  const isFormJsonAction = $derived(bAction === 'formJsonSet' || bAction === 'formJsonRemove');

  function normalizeInitialOps(list: unknown[]): AssistModifyOpPayload[] {
    if (!Array.isArray(list)) return [];
    return list
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((x) => ({ ...(x as unknown as AssistModifyOpPayload) }))
      .filter((x) => Boolean(x.scope && x.action));
  }

  // Keep local ops synced from initialOps when opened as modal
  $effect(() => {
    const ops = initialOps;
    if (!isWindow) {
      untrack(() => {
        localOps = normalizeInitialOps(ops);
      });
    }
  });

  // Ensure active tab stays valid when side changes to response
  $effect(() => {
    if (effSide === 'response' && activeTab === 'query') {
      activeTab = 'header';
    }
  });

  // Cross-window BroadcastChannel + localStorage bridge
  $effect(() => {
    if (!active) return;
    const ch = getSharedAssistChannel();
    if (isWindow) {
      const stored = ch.readStoredCtx('modify');
      if (stored && (!sessionId || stored.sid === sessionId)) {
        remoteCtx = stored;
        activeSid = stored.sid;
      } else if (sessionId) {
        activeSid = sessionId;
      }
      if (activeSid) {
        void ch.sendModifyCmd(activeSid, 'ping');
      }
    } else if (sessionId) {
      activeSid = sessionId;
    }

    const unsub = ch.subscribe((msg) => {
      if (msg.kind !== 'modify') return;
      if (isWindow) {
        if (msg.type === 'ctx') {
          if (sessionId && msg.sid !== sessionId) return;
          const prevSide = remoteCtx?.reType;
          const prevUrl = remoteCtx?.ruleUrl;
          remoteCtx = msg.ctx;
          activeSid = msg.sid;
          if (prevSide !== msg.ctx.reType) {
            void runInspect();
          } else if (prevUrl !== msg.ctx.ruleUrl) {
            void loadRecent(false);
          }
          schedulePreview();
        } else if (msg.type === 'ack' && Array.isArray(msg.mods) && remoteCtx) {
          remoteCtx = { ...remoteCtx, mods: msg.mods };
          schedulePreview();
        }
      }
    });

    return () => {
      unsub();
    };
  });

  // Load recent captures on open
  $effect(() => {
    if (!active) return;
    untrack(() => {
      void loadRecent(!rawMode && !flowId);
    });
  });

  async function loadRecent(autoPick: boolean): Promise<void> {
    try {
      const res = await fetchModifyRecent({
        url: effRuleUrl,
        method: effRuleMethod,
        wildcard: effWildcard,
        q: recentKw.trim(),
        limit: 25,
      });
      if (!res?.ok) return;
      recentFlows = Array.isArray(res.items) ? res.items : [];
      if (autoPick && !rawMode && !flowId) {
        if (effPreferredFlowId) {
          flowId = effPreferredFlowId;
          await runInspect();
          if (inspectData?.ok && inspectData.detectedFormat === 'flow') return;
          flowId = '';
        }
        if (recentFlows.length > 0) {
          flowId = recentFlows[0].id;
          await runInspect();
        }
      }
    } catch {
      /* ignore transient fetch failure */
    }
  }

  function scheduleInspect(): void {
    if (inspectTimer) clearTimeout(inspectTimer);
    inspectTimer = setTimeout(() => {
      void runInspect();
    }, 160);
  }

  function schedulePreview(): void {
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      void runPreview();
    }, 120);
  }

  async function runInspect(): Promise<void> {
    const seq = ++inspectSeq;
    inspectLoading = true;
    try {
      const res = await inspectModifySample({
        flowId: rawMode ? '' : flowId,
        side: effSide,
        raw: rawMode ? rawText : '',
        rawType: rawMode ? rawType : 'auto',
      });
      if (seq !== inspectSeq) return;
      inspectData = res;
      if (res.ok && res.bodyIsJSON) {
        activeTab = 'body';
        bodyView = 'tree';
      } else if (res.ok && res.bodyIsForm) {
        activeTab = 'body';
      } else if (res.ok && res.query.length > 0 && effSide === 'request') {
        activeTab = 'query';
      }
      await runPreview();
    } catch {
      /* ignore */
    } finally {
      if (seq === inspectSeq) inspectLoading = false;
    }
  }

  async function runPreview(): Promise<void> {
    const seq = ++previewSeq;
    if (!flowId && !(rawMode && rawText.trim())) {
      previewData = null;
      return;
    }
    try {
      const res = await previewModifySample({
        flowId: rawMode ? '' : flowId,
        side: effSide,
        raw: rawMode ? rawText : '',
        rawType: rawMode ? rawType : 'auto',
        mods: previewOps,
      });
      if (seq !== previewSeq) return;
      previewData = res;
    } catch {
      /* ignore */
    }
  }

  function selectField(info: SelectedField): void {
    selected = info;
    if (info.scope === 'query' || info.scope === 'header') {
      bAction = 'set';
      bField = '';
      bKey = info.key;
      bValue = info.value;
      bValueType = 'string';
      bPattern = info.value;
      bReplace = info.value;
    } else if (info.isForm && info.isFormJSON) {
      bAction = 'formJsonSet';
      bField = info.field ?? '';
      bKey = info.useWild && info.wildPath ? info.wildPath : info.path;
      bValue = info.valueType === 'null' ? '' : info.value;
      bValueType = info.valueType;
      bCreateMissing = true;
      bPattern = info.value;
      bReplace = info.value;
    } else if (info.isForm) {
      bAction = 'formSet';
      bField = info.field ?? info.key;
      bKey = info.key;
      bValue = info.value;
      bValueType = 'string';
      bPattern = info.value;
      bReplace = info.value;
    } else if (info.isJSON) {
      bAction = 'jsonSet';
      bField = '';
      bKey = info.useWild && info.wildPath ? info.wildPath : info.path;
      bValue = info.valueType === 'null' ? '' : info.value;
      bValueType = info.valueType;
      bCreateMissing = true;
      bPattern = info.value;
      bReplace = info.value;
    } else {
      bAction = 'textReplace';
      bField = '';
      bKey = '';
      bValue = '';
      bValueType = 'string';
      bPattern = info.value;
      bReplace = info.value;
    }
  }

  function handleJsonTreeClick(ev: MouseEvent): void {
    const targetEl = ev.target as HTMLElement | null;
    if (!targetEl || targetEl.closest('button')) return;
    const row = targetEl.closest<HTMLElement>('.djt-row[data-path]');
    if (!row) return;
    const djtPath = row.dataset.path ?? '';
    const modPath = djtPathToModPath(djtPath);
    if (!modPath) return;

    const root = parsedBodyJson?.value;
    const hit = root !== undefined ? lookupQJsonByDjtPath(root, djtPath) : null;
    const vt: SelectedField['valueType'] =
      hit?.valueType === 'object' || hit?.valueType === 'array'
        ? 'json'
        : hit?.valueType ?? 'string';
    selectField({
      scope: 'body',
      key: modPath,
      path: modPath,
      wildPath: toWildcardPath(modPath),
      useWild: false,
      value: hit?.rawValue ?? '',
      valueType: vt,
      isJSON: true,
      isForm: false,
      isFormJSON: false,
    });
  }

  function toggleWildcardPath(): void {
    const wild = selected?.wildPath || toWildcardPath(bKey);
    if (!wild) return;
    if (selected) {
      const nextUse = !selected.useWild;
      selected = { ...selected, useWild: nextUse };
      bKey = nextUse ? wild : selected.path;
    } else {
      bKey = wild;
    }
  }

  function handleCopySelectedPath(): void {
    const p = bKey || selected?.path || selected?.key || '';
    if (!p) return;
    copyText(p, t('ma.copied_json_path'));
  }

  function buildCurrentOp(): AssistModifyOpPayload | null {
    const scope: ModifyScope = selected?.scope ?? (activeTab === 'body' ? 'body' : activeTab);
    const op: AssistModifyOpPayload = {
      scope,
      action: bAction,
      key: bKey.trim(),
      value: bValue,
      enabled: true,
    };
    if (isReplaceAction) {
      if (!bPattern) {
        toast(t('ma.fill_match'));
        return null;
      }
      op.pattern = bPattern;
      op.replace = bReplace;
      op.regex = bRegex;
      op.caseSensitive = bCaseSensitive;
    } else if (isJsonSetAction) {
      if (bAction === 'formJsonSet') {
        op.field = bField.trim();
        if (!op.field) {
          toast(t('ma.fill_form_field'));
          return null;
        }
      }
      if (!op.key) {
        toast(t('ma.fill_jpath'));
        return null;
      }
      op.valueType = bValueType;
      op.createMissing = bCreateMissing;
      if (bValueType === 'null') op.value = '';
    } else if (bAction === 'formJsonRemove') {
      op.field = bField.trim();
      if (!op.field) {
        toast(t('ma.fill_form_field'));
        return null;
      }
      if (!op.key) {
        toast(t('ma.fill_jpath'));
        return null;
      }
    } else if (!op.key) {
      toast(t('ma.fill_name_path'));
      return null;
    }

    const rmk = bRemark.trim();
    if (rmk) op.remark = rmk;
    return op;
  }

  async function handlePushOp(): Promise<void> {
    const op = buildCurrentOp();
    if (!op) return;
    const sum = formatModifyOpSummary(op);

    if (isWindow) {
      const ch = getSharedAssistChannel();
      const targetSid = activeSid || remoteCtx?.sid || '';
      if (!targetSid) {
        toast(t('ma.no_rw_win'));
        return;
      }
      const ack = await ch.sendModifyCmd(targetSid, 'addOp', op);
      if (!ack) {
        toast(t('ma.no_rw_win'));
        return;
      }
      if (ack.ok) {
        bRemark = '';
        pushedCount += 1;
        toast(ack.msg || t('ma.pushed', { sum }));
        if (Array.isArray(ack.mods) && remoteCtx) {
          remoteCtx = { ...remoteCtx, mods: ack.mods };
          schedulePreview();
        }
      } else {
        toast(ack.msg || t('ma.push_fail'));
      }
      return;
    }

    localOps = [...localOps, op];
    bRemark = '';
    pushedCount += 1;
    onPushOp?.(op);

    if (activeSid) {
      getSharedAssistChannel().pushModifyCtx({
        sid: activeSid,
        reType: effSide === 'response' ? 'modifyResponse' : 'modifyRequest',
        ruleName: effRuleName,
        ruleUrl: effRuleUrl,
        ruleMethod: effRuleMethod,
        wildcard: effWildcard,
        preferredFlowId: effPreferredFlowId,
        mods: localOps,
      });
    }

    toast(t('ma.pushed', { sum }));
    schedulePreview();
  }

  function handleCopyModified(): void {
    const p = previewData;
    if (!p?.ok) return;
    if (p.bodyChanged) {
      copyText(prettyCanonicalJson(p.afterBody), t('ma.copied_mod_body'));
    } else if (p.headerChanged) {
      copyText(
        (p.afterHeaders ?? []).map((it) => `${it.key}: ${it.value}`).join('\n'),
        t('ma.copied_mod_hdr'),
      );
    } else if (p.queryChanged) {
      copyText(p.afterQuery, t('ma.copied_mod_query'));
    }
  }

  function handlePopout(): void {
    if (onPopout) {
      onPopout();
      return;
    }
    if (activeSid) {
      getSharedAssistChannel().pushModifyCtx({
        sid: activeSid,
        reType: effSide === 'response' ? 'modifyResponse' : 'modifyRequest',
        ruleName: effRuleName,
        ruleUrl: effRuleUrl,
        ruleMethod: effRuleMethod,
        wildcard: effWildcard,
        preferredFlowId: effPreferredFlowId,
        mods: localOps,
      });
    }
    void shellOpen.modifyAssist({
      onUnavailable: () => toast(t('ma.no_rw_win')),
    });
  }

  let cleanupDragX: (() => void) | null = null;
  let cleanupDragY: (() => void) | null = null;

  function startSplitX(ev: PointerEvent): void {
    if (ev.button !== 0 || !mainEl) return;
    ev.preventDefault();
    cleanupDragX?.();
    draggingX = true;
    const rect = mainEl.getBoundingClientRect();
    const onMove = (e: PointerEvent) => {
      if (rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      leftPct = Math.max(28, Math.min(72, pct));
    };
    const onUp = () => {
      draggingX = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      cleanupDragX = null;
    };
    cleanupDragX = () => {
      draggingX = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function startSplitY(ev: PointerEvent): void {
    if (ev.button !== 0 || !rightPaneEl) return;
    ev.preventDefault();
    cleanupDragY?.();
    draggingY = true;
    const rect = rightPaneEl.getBoundingClientRect();
    const onMove = (e: PointerEvent) => {
      const maxH = Math.max(180, rect.height - 160);
      builderHeight = Math.max(140, Math.min(maxH, e.clientY - rect.top));
    };
    const onUp = () => {
      draggingY = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      cleanupDragY = null;
    };
    cleanupDragY = () => {
      draggingY = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  $effect(() => {
    return () => {
      cleanupDragX?.();
      cleanupDragX = null;
      cleanupDragY?.();
      cleanupDragY = null;
    };
  });

  function handleFormJsonTreeClick(formKey: string, formRaw: string, ev: MouseEvent): void {
    const targetEl = ev.target as HTMLElement | null;
    if (!targetEl || targetEl.closest('button')) return;
    const row = targetEl.closest<HTMLElement>('.djt-row[data-path]');
    if (!row) return;
    const djtPath = row.dataset.path ?? '';
    const modPath = djtPathToModPath(djtPath);
    if (!modPath) return;
    const parsed = parseQJson(formRaw);
    const hit = parsed.ok ? lookupQJsonByDjtPath(parsed.value, djtPath) : null;
    const vt: SelectedField['valueType'] =
      hit?.valueType === 'object' || hit?.valueType === 'array'
        ? 'json'
        : hit?.valueType ?? 'string';
    selectField({
      scope: 'body',
      key: formKey,
      field: formKey,
      path: modPath,
      wildPath: toWildcardPath(modPath),
      useWild: false,
      value: hit?.rawValue ?? '',
      valueType: vt,
      isJSON: true,
      isForm: true,
      isFormJSON: true,
    });
  }
</script>

{#snippet assistWorkspace()}
  <div
    class="assist-root"
    class:is-window={isWindow}
    data-testid="modify-assist-root"
    data-mode={mode}
    data-side={effSide}
  >
    {#if isWindow}
      <div class="assist-win-head">
        <h2 class="assist-win-title">{t('re.mod_assist')}</h2>
        <span class="assist-badge">{sideTitle}</span>
        {#if pushedCount > 0}
          <span class="assist-badge is-ok">{t('ma.pushed_n', { n: pushedCount })}</span>
        {/if}
        <span class="assist-spacer"></span>
        {#if onClose}
          <button
            type="button"
            class="assist-btn sm"
            data-testid="ma-close-btn"
            onclick={onClose}
          >
            {t('common.close')}
          </button>
        {/if}
      </div>
    {/if}

    <!-- Top sample capture & raw input toolbar -->
    <div class="assist-topbar">
      <div class="assist-bar-row">
        <span class="assist-lbl">{t('ma.fmt_flow')}</span>
        <div class="assist-flow-select">
          <Qsel
            options={flowOptions}
            bind:value={flowId}
            selectTestid="ma-flow-select"
            ariaLabel={t('ma.select_recent_flow')}
            btnClass="assist-qsel-btn"
            onchange={() => {
              if (flowId) rawMode = false;
              void runInspect();
            }}
          />
        </div>
        <input
          type="text"
          class="assist-input kw"
          data-testid="ma-flow-filter"
          placeholder={t('ma.filter_flow_ph')}
          aria-label={t('ma.filter_flow_ph')}
          bind:value={recentKw}
          oninput={() => {
            if (recentTimer) clearTimeout(recentTimer);
            recentTimer = setTimeout(() => void loadRecent(false), 200);
          }}
        />
        <button
          type="button"
          class="assist-btn"
          data-testid="ma-refresh-btn"
          data-tip={t('ma.refresh_flow_tip')}
          onclick={() => void loadRecent(false)}
        >
          <Icon name="ui_refresh" size={13} />
          {t('dp.refresh')}
        </button>
        <button
          type="button"
          class="assist-btn"
          class:is-active={rawMode}
          data-testid="ma-raw-toggle"
          data-tip={t('ma.paste_raw_tip')}
          onclick={() => {
            rawMode = !rawMode;
            if (rawMode) flowId = '';
            scheduleInspect();
          }}
        >
          {t('ma.paste_raw')}
        </button>
        {#if inspectLoading}
          <span class="assist-badge is-muted">...</span>
        {/if}
      </div>

      {#if rawMode}
        <div class="assist-raw-box" data-testid="ma-raw-box">
          <div class="assist-raw-hd">
            <span>{t('ma.paste_raw_hint')}</span>
            <div class="assist-raw-acts">
              <div style="width:140px">
                <Qsel
                  options={rawTypeOptions}
                  bind:value={rawType}
                  selectTestid="ma-raw-type"
                  ariaLabel={t('ma.auto_detect')}
                  btnClass="assist-qsel-btn"
                  onchange={() => scheduleInspect()}
                />
              </div>
              <button
                type="button"
                class="assist-btn sm"
                data-testid="ma-raw-clear"
                onclick={() => {
                  rawText = '';
                  scheduleInspect();
                }}
              >
                {t('jank.clear_btn')}
              </button>
            </div>
          </div>
          <textarea
            class="assist-textarea"
            data-testid="ma-raw-textarea"
            rows="4"
            placeholder={t('ma.raw_ta_ph')}
            spellcheck="false"
            bind:value={rawText}
            oninput={() => {
              flowId = '';
              scheduleInspect();
            }}
          ></textarea>
        </div>
      {/if}
    </div>

    <!-- Main Split Workspace -->
    <div
      class="assist-main"
      bind:this={mainEl}
      style:--assist-left-pct={`${leftPct}%`}
    >
      <!-- Left Pane: Query / Headers / Body Browser -->
      <div class="assist-pane" data-testid="ma-left-pane">
        <div class="assist-pane-head">
          <SegmentedControl
            options={tabOptions}
            bind:value={activeTab}
            testId="ma-tabs"
          />
          {#if activeTab === 'body' && inspectData?.bodyIsJSON}
            <SegmentedControl
              options={bodyViewOptions}
              bind:value={bodyView}
              testId="ma-body-view"
            />
          {:else if inspectData?.detectedFormat && inspectData.detectedFormat !== 'empty'}
            <span class="assist-badge is-muted">{inspectData.detectedFormat.toUpperCase()}</span>
          {/if}
        </div>

        {#if !inspectData || inspectData.detectedFormat === 'empty'}
          <div class="assist-empty" data-testid="ma-empty-sample">
            {t('ma.empty_pick_sample')}
          </div>
        {:else if activeTab === 'query' || activeTab === 'header'}
          <div class="assist-kv-tools">
            <input
              type="text"
              class="assist-input"
              style="flex:1 1 auto;min-width:0"
              data-testid="ma-kv-filter"
              placeholder={t('df.filter_kv_ph')}
              bind:value={kvFilter}
            />
            <button
              type="button"
              class="assist-btn sm"
              class:is-active={kvSort !== 'none'}
              data-tip={kvSort === 'asc' ? t('df.sort_asc') : kvSort === 'desc' ? t('df.sort_desc') : t('df.sort_default')}
              onclick={() => (kvSort = kvSort === 'none' ? 'asc' : kvSort === 'asc' ? 'desc' : 'none')}
            >
              <Icon
                name={kvSort === 'asc' ? 'ic_action_sort_up' : kvSort === 'desc' ? 'ic_action_sort_down' : 'ic_action_sort'}
                size={13}
              />
            </button>
            <button
              type="button"
              class="assist-btn sm"
              data-tip={t('df.copy_as_json')}
              onclick={() => {
                const obj: Record<string, string | string[]> = {};
                for (const it of kvItems) {
                  if (Object.prototype.hasOwnProperty.call(obj, it.key)) {
                    const prev = obj[it.key];
                    obj[it.key] = Array.isArray(prev) ? [...prev, it.value] : [prev, it.value];
                  } else {
                    obj[it.key] = it.value;
                  }
                }
                copyText(JSON.stringify(obj, null, 2), t('df.copied_json'));
              }}
            >
              <Icon name="ic_code_json" size={13} />
            </button>
          </div>
          <div class="assist-kv-scroll">
            {#if kvItems.length === 0}
              <div class="assist-empty">
                {t('ma.sample_no_side', { side: activeTab === 'query' ? t('fa.tab_query') : 'Header' })}
              </div>
            {:else}
              <table class="assist-kv-table">
                <tbody>
                  {#each kvItems as item, idx (`${activeTab}-${idx}-${item.key}`)}
                    {@const isSel = selected?.scope === activeTab && selected.key === item.key}
                    <tr
                      class="assist-kv-row"
                      class:is-selected={isSel}
                      data-testid={`ma-kv-row-${idx}`}
                      onclick={() =>
                        selectField({
                          scope: activeTab,
                          key: item.key,
                          path: item.key,
                          wildPath: '',
                          useWild: false,
                          value: item.value,
                          valueType: 'string',
                          isJSON: false,
                          isForm: false,
                          isFormJSON: false,
                        })}
                    >
                      <td class="assist-kv-key">{item.key}</td>
                      <td>
                        <div class="assist-kv-val">
                          <span class="assist-kv-val-text">{item.value}</span>
                          <span class="assist-row-acts">
                            <button
                              type="button"
                              class="assist-btn sm icon"
                              data-tip={t('common.copy')}
                              aria-label={t('common.copy')}
                              onclick={(e) => {
                                e.stopPropagation();
                                copyText(item.value, t('df.copied_value'));
                              }}
                            >
                              <Icon name="ic_action_copy" size={12} />
                            </button>
                          </span>
                        </div>
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            {/if}
          </div>
        {:else if !inspectData.body}
          <div class="assist-empty">{t('ma.sample_body_empty')}</div>
        {:else if inspectData.bodyIsJSON && bodyView === 'tree'}
          {#if selected?.scope === 'body' && selected.path}
            <div class="assist-sel-strip" data-testid="ma-selected-strip">
              <span class="assist-lbl">{t('ma.path_lbl')}:</span>
              <span class="assist-sel-path">{selected.useWild && selected.wildPath ? selected.wildPath : selected.path}</span>
              <button
                type="button"
                class="assist-btn sm"
                data-testid="ma-copy-path-btn"
                onclick={handleCopySelectedPath}
              >
                <Icon name="ic_action_copy" size={11} />
                {t('ma.copy_path')}
              </button>
            </div>
          {/if}
          <!-- Delegated click handler maps DetailJsonTree data-path rows into Quick Rule Builder -->
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="assist-sec-body flush"
            data-testid="ma-json-tree-wrap"
            onclick={handleJsonTreeClick}
          >
            <DetailJsonTree
              content={parsedBodyJson?.ok ? stringifyQJson(parsedBodyJson.value, 2) : inspectData.body}
              side={effSide === 'response' ? 'resp' : 'req'}
            />
          </div>
        {:else if inspectData.bodyIsForm && bodyView === 'tree'}
          <div class="assist-kv-tools">
            <input
              type="text"
              class="assist-input"
              style="flex:1 1 auto;min-width:0"
              data-testid="ma-form-filter"
              placeholder={t('ma.filter_form_ph')}
              bind:value={formFilter}
            />
          </div>
          <div class="assist-kv-scroll">
            {#if filteredFormFields.length === 0}
              <div class="assist-empty">{t('ma.no_match_form')}</div>
            {:else}
              {#each filteredFormFields as f (`form-${f.index}-${f.key}`)}
                {@const isSel = selected?.scope === 'body' && selected.isForm && selected.key === f.key}
                <div class="assist-form-group">
                  <!-- svelte-ignore a11y_click_events_have_key_events -->
                  <!-- svelte-ignore a11y_no_static_element_interactions -->
                  <div
                    class="assist-form-head"
                    class:is-selected={isSel}
                    data-testid={`ma-form-field-${f.key}`}
                    onclick={() =>
                      selectField({
                        scope: 'body',
                        key: f.key,
                        field: f.key,
                        path: f.key,
                        wildPath: '',
                        useWild: false,
                        value: f.value,
                        valueType: f.isJSON ? 'json' : 'string',
                        isJSON: false,
                        isForm: true,
                        isFormJSON: false,
                      })}
                  >
                    <span class="assist-form-key">{f.key}</span>
                    {#if f.isJSON}
                      <span class="assist-badge is-muted">JSON</span>
                    {/if}
                    <span class="assist-form-val">{f.value}</span>
                    <button
                      type="button"
                      class="assist-btn sm icon"
                      data-tip={t('common.copy')}
                      aria-label={t('common.copy')}
                      onclick={(e) => {
                        e.stopPropagation();
                        copyText(f.value, t('df.copied_value'));
                      }}
                    >
                      <Icon name="ic_action_copy" size={11} />
                    </button>
                  </div>
                  {#if f.isJSON && f.jsonTree}
                    <!-- svelte-ignore a11y_click_events_have_key_events -->
                    <!-- svelte-ignore a11y_no_static_element_interactions -->
                    <div
                      class="assist-form-json"
                      data-testid={`ma-form-json-${f.key}`}
                      onclick={(e) => handleFormJsonTreeClick(f.key, f.value, e)}
                    >
                      <DetailJsonTree
                        content={f.value}
                        side={effSide === 'response' ? 'resp' : 'req'}
                      />
                    </div>
                  {/if}
                </div>
              {/each}
            {/if}
          </div>
        {:else}
          <div class="assist-editor-fill">
            <RuleCodeEditor
              value={parsedBodyJson?.ok ? stringifyQJson(parsedBodyJson.value, 2) : inspectData.body}
              lang={rawBodyLang}
              readOnly={true}
              highlightVars={false}
              testId="ma-raw-body-editor"
            />
          </div>
        {/if}
      </div>

      <!-- Horizontal Splitter -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="assist-split-x"
        class:dragging={draggingX}
        data-tip={t('ma.split_x_tip')}
        onpointerdown={startSplitX}
        ondblclick={() => (leftPct = 50)}
      ></div>

      <!-- Right Pane: Quick Rule Builder + Live Unified Diff -->
      <div class="assist-pane" bind:this={rightPaneEl} data-testid="ma-right-pane">
        <!-- Top-Right: Quick Modify Builder -->
        <div
          class="assist-sec"
          style:flex={`0 0 ${builderHeight}px`}
          data-testid="ma-builder-sec"
        >
          <div class="assist-sec-head">
            <span>{t('ma.quick_gen')}</span>
            <span class="assist-badge is-muted">
              {selected ? `${selected.scope} · ${selected.key || selected.path}` : t('ma.pick_field_hint')}
            </span>
          </div>
          <div class="assist-sec-body">
            <div class="assist-builder-grid">
              <div class="assist-bf">
                <span class="assist-bf-lbl">{t('re.col_action')}</span>
                <Qsel
                  options={builderActionOptions}
                  bind:value={bAction}
                  selectTestid="ma-builder-action"
                  ariaLabel={t('re.col_action')}
                  btnClass="assist-qsel-btn"
                />
              </div>

              {#if isFormJsonAction}
                <div class="assist-bf">
                  <label class="assist-bf-lbl" for="ma-b-field">{t('re.form_field')}</label>
                  <input
                    id="ma-b-field"
                    type="text"
                    class="assist-input mono"
                    data-testid="ma-builder-field"
                    placeholder={t('ma.eg_data_dev')}
                    bind:value={bField}
                  />
                </div>
              {/if}

              {#if bAction !== 'textReplace'}
                <div class="assist-bf">
                  <label class="assist-bf-lbl" for="ma-b-key">
                    {isJsonAction ? t('ma.path_lbl') : t('re.form_field')}
                  </label>
                  <div class="assist-bf-row">
                    <input
                      id="ma-b-key"
                      type="text"
                      class="assist-input mono"
                      data-testid="ma-builder-path"
                      placeholder={isJsonAction ? t('re.jpath_ph') : t('ma.fill_name_path')}
                      bind:value={bKey}
                    />
                    {#if isJsonAction}
                      <button
                        type="button"
                        class="assist-btn sm"
                        class:is-primary={selected?.useWild}
                        disabled={!hasWildcard}
                        data-testid="ma-wildcard-btn"
                        data-tip={t('ma.wild_btn_tip')}
                        onclick={toggleWildcardPath}
                      >
                        {t('ma.wild_btn')}
                      </button>
                    {/if}
                    <button
                      type="button"
                      class="assist-btn sm icon"
                      disabled={!bKey}
                      data-tip={t('ma.copy_path')}
                      aria-label={t('ma.copy_path')}
                      onclick={handleCopySelectedPath}
                    >
                      <Icon name="ic_action_copy" size={12} />
                    </button>
                  </div>
                </div>
              {/if}

              {#if isJsonSetAction}
                <div class="assist-bf" class:is-top={bValueType === 'json'}>
                  <span class="assist-bf-lbl">{t('fx.ah_type')}</span>
                  <div class="assist-bf-row">
                    <div style="width:110px;flex-shrink:0">
                      <Qsel
                        options={valueTypeOptions}
                        bind:value={bValueType}
                        selectTestid="ma-builder-vtype"
                        ariaLabel={t('fx.ah_type')}
                        btnClass="assist-qsel-btn"
                      />
                    </div>
                    {#if bValueType === 'boolean'}
                      <div style="flex:1 1 auto">
                        <Qsel
                          options={boolOptions}
                          bind:value={bValue}
                          selectTestid="ma-builder-value"
                          ariaLabel={t('ma.target_val')}
                          btnClass="assist-qsel-btn"
                        />
                      </div>
                    {:else if bValueType === 'null'}
                      <input
                        type="text"
                        class="assist-input mono"
                        value="null"
                        disabled
                      />
                    {:else if bValueType === 'json'}
                      <textarea
                        class="assist-textarea"
                        data-testid="ma-builder-value"
                        rows="3"
                        placeholder={t('re.json_eg_ph')}
                        bind:value={bValue}
                      ></textarea>
                    {:else}
                      <input
                        type="text"
                        class="assist-input mono"
                        data-testid="ma-builder-value"
                        placeholder={t('ma.target_val_ph')}
                        bind:value={bValue}
                      />
                    {/if}
                  </div>
                </div>
              {:else if isReplaceAction}
                <div class="assist-bf">
                  <label class="assist-bf-lbl" for="ma-b-pat">{t('re.find_lbl')}</label>
                  <div class="assist-bf-row">
                    <input
                      id="ma-b-pat"
                      type="text"
                      class="assist-input mono"
                      data-testid="ma-builder-pattern"
                      placeholder={t('re.match_pat_ph')}
                      bind:value={bPattern}
                    />
                    <button
                      type="button"
                      class="assist-flag-btn"
                      class:on={bCaseSensitive}
                      data-tip={t('common.case_sensitive')}
                      aria-pressed={bCaseSensitive}
                      onclick={() => (bCaseSensitive = !bCaseSensitive)}
                    >
                      Aa
                    </button>
                    <button
                      type="button"
                      class="assist-flag-btn"
                      class:on={bRegex}
                      data-tip={t('common.regex')}
                      aria-pressed={bRegex}
                      onclick={() => (bRegex = !bRegex)}
                    >
                      .*
                    </button>
                  </div>
                </div>
                <div class="assist-bf">
                  <label class="assist-bf-lbl" for="ma-b-rep">{t('re.rep_with_lbl')}</label>
                  <input
                    id="ma-b-rep"
                    type="text"
                    class="assist-input mono"
                    data-testid="ma-builder-replace"
                    placeholder={t('re.group_hint')}
                    bind:value={bReplace}
                  />
                </div>
              {:else if bAction !== 'jsonRemove' && bAction !== 'formJsonRemove'}
                <div class="assist-bf">
                  <label class="assist-bf-lbl" for="ma-b-val">
                    {bAction === 'remove' || bAction === 'formRemove' ? t('ma.cond_val_lbl') : t('ma.target_val')}
                  </label>
                  <input
                    id="ma-b-val"
                    type="text"
                    class="assist-input mono"
                    data-testid="ma-builder-value"
                    placeholder={bAction === 'remove' || bAction === 'formRemove' ? t('ma.cond_del_key_ph') : t('ma.target_val_ph')}
                    bind:value={bValue}
                  />
                </div>
              {/if}

              <div class="assist-bf">
                <label class="assist-bf-lbl" for="ma-b-rmk">{t('ma.remark_lbl')}</label>
                <input
                  id="ma-b-rmk"
                  type="text"
                  class="assist-input"
                  data-testid="ma-builder-remark"
                  placeholder={t('ma.remark_ph')}
                  bind:value={bRemark}
                />
              </div>
            </div>
          </div>
          <div class="assist-sec-foot">
            {#if isJsonSetAction}
              <label class="assist-chk" data-tip={t('re.auto_add_tip')}>
                <input
                  type="checkbox"
                  data-testid="ma-autocreate-chk"
                  bind:checked={bCreateMissing}
                />
                <span>{t('re.auto_add')}</span>
              </label>
            {:else}
              <span class="assist-lbl">{t('ma.builder_foot_push')}</span>
            {/if}
            <button
              type="button"
              class="assist-btn is-primary"
              data-testid="ma-push-btn"
              data-tip={t('ma.push_tip')}
              onclick={() => void handlePushOp()}
            >
              {t('ma.push_btn')}
            </button>
          </div>
        </div>

        <!-- Vertical Splitter -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="assist-split-y"
          class:dragging={draggingY}
          data-tip={t('ma.split_y_tip')}
          onpointerdown={startSplitY}
          ondblclick={() => (builderHeight = 250)}
        ></div>

        <!-- Bottom-Right: Live Unified Diff Preview -->
        <div class="assist-sec" style="flex:1 1 auto" data-testid="ma-diff-sec">
          <div class="assist-sec-head">
            <span>{t('ma.live_diff')}</span>
            <div class="assist-raw-acts">
              <button
                type="button"
                class="assist-btn sm"
                class:is-active={showDiffContext}
                data-testid="ma-diff-ctx-btn"
                data-tip={t('ma.diff_ctx_tip')}
                onclick={() => (showDiffContext = !showDiffContext)}
              >
                {showDiffContext ? t('ma.diff_ctx') : t('ma.diff_changes_only')}
              </button>
              {#if previewData?.ok && (previewData.queryChanged || previewData.headerChanged || previewData.bodyChanged)}
                <button
                  type="button"
                  class="assist-btn sm"
                  data-testid="ma-diff-copy-btn"
                  data-tip={t('ma.diff_copy_tip')}
                  onclick={handleCopyModified}
                >
                  {t('ma.diff_copy')}
                </button>
              {/if}
              <button
                type="button"
                class="assist-badge"
                class:is-ok={hitCount > 0}
                class:is-muted={hitCount === 0}
                style="border:0;cursor:pointer"
                data-testid="ma-hit-pill"
                data-tip={t('ma.hit_pill_tip')}
                onclick={() => {
                  if (totalOpsCount > 0) hitsExpanded = !hitsExpanded;
                }}
              >
                {previewData?.ok
                  ? t('ma.hit_ratio', { hit: hitCount, total: totalOpsCount })
                  : t('ma.waiting_eval')}
              </button>
            </div>
          </div>

          {#if hitsExpanded && previewData?.opHits?.length}
            <div class="assist-hits-panel" data-testid="ma-hits-panel">
              {#each previewData.opHits as h, i (`hit-${i}-${h.index}`)}
                <div class="assist-hit-row">
                  <span class="wb-mono">#{i + 1}</span>
                  <span
                    class="assist-badge"
                    class:is-err={Boolean(h.error)}
                    class:is-ok={!h.error && h.enabled && h.changed}
                    class:is-muted={!h.error && (!h.enabled || !h.changed)}
                  >
                    {h.error
                      ? t('ma.badge_err')
                      : !h.enabled
                        ? t('ma.badge_off')
                        : h.changed
                          ? t('ma.badge_hit')
                          : t('ma.badge_miss')}
                  </span>
                  <span class="assist-hit-sum">{h.summary}</span>
                  {#if h.error}
                    <span class="assist-hit-err">{h.error}</span>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}

          {#if !previewData}
            <div class="assist-empty" data-testid="ma-diff-empty">{t('ma.diff_empty')}</div>
          {:else if !unifiedDiffText}
            <div class="assist-empty" data-testid="ma-diff-unchanged">
              {totalOpsCount === 0 ? t('ma.no_mod_rules') : t('ma.no_change_eval')}
            </div>
          {:else}
            <div class="assist-editor-fill" data-testid="ma-diff-editor-wrap">
              <RuleCodeEditor
                value={unifiedDiffText}
                lang="text"
                readOnly={true}
                diffMode={true}
                highlightVars={false}
                showToolbar={false}
                showFooter={false}
                testId="ma-diff-editor"
              />
            </div>
          {/if}
        </div>
      </div>
    </div>
  </div>
{/snippet}

{#if isWindow}
  {@render assistWorkspace()}
{:else}
  <ModalShell
    bind:open
    tier="rich"
    class="assist-modal-shell"
    title={fullTitle}
    testId="modify-assist-modal"
    width="min(1180px, 94vw)"
    height="min(800px, 90vh)"
    onPopout={handlePopout}
    onClose={() => onClose?.()}
  >
    {#snippet headerExtra()}
      <span class="assist-badge">{sideTitle}</span>
      {#if pushedCount > 0}
        <span class="assist-badge is-ok" data-testid="ma-pushed-badge">
          {t('ma.pushed_n', { n: pushedCount })}
        </span>
      {/if}
    {/snippet}
    {@render assistWorkspace()}
  </ModalShell>
{/if}
