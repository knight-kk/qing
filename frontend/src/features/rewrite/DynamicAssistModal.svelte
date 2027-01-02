<script lang="ts">
  // ============================================================
  // Dynamic Variable Assist Modal / Standalone Window (/dynassist, Issue #7)
  // - Recent captures, prefix segmented control, reverse value/key lookup
  // - Parsed field tree + searchable built-in dynamic variable catalog
  // - Generated {{...}} expression with | list toggle & runtime preview
  // - JSON-lexical body replace preview + live cross-window sync
  // ============================================================
  import { untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { t } from '../../lib/i18n.svelte';
  import { shellOpen } from '../../lib/shell';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import Qsel, { type QselOption } from '../../lib/ui/Qsel.svelte';
  import { toast } from '../../lib/ui/toast';
  import { SegmentedControl, type SegmentedOption } from '../rules';
  import { getSharedAssistChannel, type DynamicAssistCtx } from './assist-channel';
  import {
    fetchDynamicRecent,
    filterDynamicCatalog,
    inspectDynamicSample,
    planDynamicBodyReplace,
    type DynamicInspectResp,
    type DynamicMatchItem,
    type DynamicRecentFlowItem,
    type DynamicScope,
    type DynamicVarNode,
  } from './dynamic-assist-api';
  import './assists.css';

  interface Props {
    open?: boolean;
    mode?: 'modal' | 'window';
    sessionId?: string;
    reType?: 'replaceRequest' | 'replaceResponse';
    ruleName?: string;
    ruleUrl?: string;
    ruleMethod?: string;
    wildcard?: boolean;
    preferredFlowId?: string;
    bodyText?: string;
    onInsertVar?: (expr: string) => void;
    onReplaceBody?: (nextBody: string) => void;
    onPopout?: () => void;
    onClose?: () => void;
  }

  let {
    open = $bindable(false),
    mode = 'modal',
    sessionId = '',
    reType = 'replaceResponse',
    ruleName = '',
    ruleUrl = '',
    ruleMethod = '',
    wildcard = true,
    preferredFlowId = '',
    bodyText = '',
    onInsertVar,
    onReplaceBody,
    onPopout,
    onClose,
  }: Props = $props();

  const isWindow = $derived(mode === 'window');
  const active = $derived(isWindow || open);

  // Remote context synced over assist-channel when running standalone (/dynassist)
  let remoteCtx = $state<DynamicAssistCtx | null>(null);
  let activeSid = $state('');

  const effReType = $derived(isWindow && remoteCtx ? remoteCtx.reType : reType);
  const effRuleName = $derived(isWindow && remoteCtx ? (remoteCtx.ruleName ?? '') : ruleName);
  const effRuleUrl = $derived(isWindow && remoteCtx ? (remoteCtx.ruleUrl ?? '') : ruleUrl);
  const effRuleMethod = $derived(isWindow && remoteCtx ? (remoteCtx.ruleMethod ?? '') : ruleMethod);
  const effWildcard = $derived(isWindow && remoteCtx ? remoteCtx.wildcard !== false : wildcard);
  const effPreferredFlowId = $derived(
    isWindow && remoteCtx ? (remoteCtx.preferredFlowId ?? '') : preferredFlowId,
  );
  const effBody = $derived(isWindow && remoteCtx ? remoteCtx.body : bodyText);

  const sideTitle = $derived(effReType === 'replaceRequest' ? t('re.dyn_req') : t('re.dyn_resp'));
  const fullTitle = $derived(
    t('da.title_side', { side: sideTitle }) + (effRuleName ? ` · ${effRuleName}` : ''),
  );

  let scope = $state<DynamicScope>('auto');
  let recentFlows = $state<DynamicRecentFlowItem[]>([]);
  let flowId = $state('');
  let recentKw = $state('');
  let rawText = $state('');
  let rawEl = $state<HTMLTextAreaElement | null>(null);
  let selectedRawSnippet = $state('');
  let targetQuery = $state('');
  let inspectData = $state<DynamicInspectResp | null>(null);

  let leftView = $state<'tree' | 'catalog'>('tree');
  let catalogQuery = $state('');
  const collapsedGroups = new SvelteSet<string>();
  const collapsedNodes = new SvelteSet<string>();

  interface SelectedVar {
    key: string;
    path: string;
    expr: string;
    listExpr: string;
    scope: string;
    valueType: string;
    preview: string;
    rawValue: string;
    rendered: string;
    renderedList: string;
  }

  let selected = $state<SelectedVar | null>(null);
  let useList = $state(false);
  let appliedCount = $state(0);
  let tplPreview = $state('');
  let tplError = $state('');
  let leftPct = $state(50);
  let mainEl = $state<HTMLDivElement | null>(null);
  let draggingX = $state(false);

  let inspectTimer: ReturnType<typeof setTimeout> | null = null;
  let recentTimer: ReturnType<typeof setTimeout> | null = null;
  let tplTimer: ReturnType<typeof setTimeout> | null = null;
  let inspectSeq = 0;
  let tplSeq = 0;

  const scopeOptions = $derived<SegmentedOption[]>([
    { value: 'auto', label: t('da.auto_lbl'), testId: 'da-scope-auto' },
    { value: 'data', label: 'req.data', testId: 'da-scope-data' },
    { value: 'json', label: 'req.json', testId: 'da-scope-json' },
    { value: 'form', label: 'req.form', testId: 'da-scope-form' },
    { value: 'query', label: 'req.query', testId: 'da-scope-query' },
    { value: 'headers', label: 'req.headers', testId: 'da-scope-headers' },
  ]);

  const leftViewOptions = $derived<SegmentedOption[]>([
    { value: 'tree', label: t('da.tree_lbl'), testId: 'da-left-tab-tree' },
    { value: 'catalog', label: '{{...}}', testId: 'da-left-tab-catalog' },
  ]);

  const flowOptions = $derived.by<QselOption[]>(() => {
    const opts: QselOption[] = [{ value: '', text: t('da.manual_paste_opt') }];
    if (flowId && !recentFlows.some((it) => it.id === flowId)) {
      opts.push({
        value: flowId,
        text: `${t('ma.cur_session_tag')} ${effRuleUrl || flowId}`,
      });
    }
    for (const it of recentFlows) {
      const tag = it.matched ? `${t('da.match_tag')} ` : '';
      const sc = it.statusCode ? ` (${it.statusCode})` : '';
      opts.push({
        value: it.id,
        text: `${tag}${it.method || 'GET'} ${it.path || it.url || it.id}${sc}`,
      });
    }
    return opts;
  });

  const currentExpr = $derived(
    selected ? (useList ? selected.listExpr : selected.expr) : '',
  );

  const currentNeedle = $derived.by(() => {
    const q = targetQuery.trim();
    if (selected?.rawValue) {
      if (q && selected.rawValue.includes(q) && q.length < selected.rawValue.length && selected.valueType === 'string') {
        return q;
      }
      return selected.rawValue;
    }
    return q;
  });

  const replacePlan = $derived.by(() => {
    if (!selected || !currentExpr) return { nextText: effBody, count: 0, arrayWrappedHits: 0, previews: [] };
    return planDynamicBodyReplace(effBody, currentNeedle, {
      expr: currentExpr,
      useList,
      valueType: selected.valueType,
    });
  });

  const matchPathSet = $derived(new Set((inspectData?.matches ?? []).map((m) => m.path)));
  const catalogEntries = $derived(filterDynamicCatalog(catalogQuery));

  const formatLabel = $derived.by(() => {
    const fmt = inspectData?.detectedFormat;
    if (!fmt) return t('da.fmt_empty');
    switch (fmt) {
      case 'flow':
        return t('da.fmt_flow');
      case 'http':
        return t('da.fmt_http');
      case 'json':
        return t('ma.fmt_json');
      case 'data':
        return t('da.fmt_data');
      case 'form':
        return t('da.fmt_form');
      case 'multipart':
        return t('da.fmt_multipart');
      case 'query':
        return t('re.url_query');
      case 'headers':
        return t('fl.find_req_header');
      case 'text':
        return t('ma.fmt_text');
      default:
        return t('da.parsed_word');
    }
  });

  function matchKindLabel(kind: DynamicMatchItem['matchKind']): string {
    switch (kind) {
      case 'exact_value':
        return t('da.match_exact_val');
      case 'list_item':
        return t('da.match_list_item');
      case 'exact_key':
        return t('da.match_exact_key');
      case 'contains_value':
        return t('da.match_contains_val');
      case 'contains_key':
        return t('da.match_contains_key');
      default:
        return kind;
    }
  }

  // Flatten visible nodes of a group honoring collapsed state
  interface FlatVarRow {
    node: DynamicVarNode;
    depth: number;
    hasKids: boolean;
    collapsed: boolean;
  }

  function flattenGroupNodes(nodes: DynamicVarNode[]): FlatVarRow[] {
    const out: FlatVarRow[] = [];
    const walk = (list: DynamicVarNode[], depth: number) => {
      for (const n of list) {
        const hasKids = Boolean(n.children && n.children.length > 0);
        const collapsed = collapsedNodes.has(n.path);
        out.push({ node: n, depth, hasKids, collapsed });
        if (hasKids && !collapsed && n.children) {
          walk(n.children, depth + 1);
        }
      }
    };
    walk(nodes, 0);
    return out;
  }

  // Cross-window BroadcastChannel + localStorage bridge
  $effect(() => {
    if (!active) return;
    const ch = getSharedAssistChannel();
    if (isWindow) {
      const stored = ch.readStoredCtx('dynamic');
      if (stored && (!sessionId || stored.sid === sessionId)) {
        remoteCtx = stored;
        activeSid = stored.sid;
      } else if (sessionId) {
        activeSid = sessionId;
      }
      if (activeSid) {
        void ch.sendDynamicCmd(activeSid, { action: 'ping' });
      }
    } else if (sessionId) {
      activeSid = sessionId;
    }

    const unsub = ch.subscribe((msg) => {
      if (msg.kind !== 'dynamic') return;
      if (isWindow) {
        if (msg.type === 'ctx') {
          if (sessionId && msg.sid !== sessionId) return;
          const prevUrl = remoteCtx?.ruleUrl;
          const prevBody = remoteCtx?.body;
          remoteCtx = msg.ctx;
          activeSid = msg.sid;
          if (prevUrl !== msg.ctx.ruleUrl) {
            void loadRecent(!rawText && !flowId);
          }
          if (prevBody !== msg.ctx.body) {
            scheduleTemplateCheck();
          }
        } else if (msg.type === 'ack' && typeof msg.body === 'string' && remoteCtx) {
          remoteCtx = { ...remoteCtx, body: msg.body };
          scheduleTemplateCheck();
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
      void loadRecent(!rawText && !flowId);
    });
  });

  async function loadRecent(autoPick: boolean): Promise<void> {
    try {
      const res = await fetchDynamicRecent({
        url: effRuleUrl,
        method: effRuleMethod,
        wildcard: effWildcard,
        q: recentKw.trim(),
        limit: 20,
      });
      if (!res?.ok) return;
      recentFlows = Array.isArray(res.items) ? res.items : [];
      if (autoPick && !rawText && !flowId) {
        if (effPreferredFlowId) {
          flowId = effPreferredFlowId;
          await runInspect(true);
          return;
        }
        const matched = recentFlows.find((it) => it.matched) ?? recentFlows[0];
        if (matched) {
          flowId = matched.id;
          await runInspect(true);
        }
      }
    } catch {
      /* ignore */
    }
  }

  function scheduleInspect(): void {
    if (inspectTimer) clearTimeout(inspectTimer);
    inspectTimer = setTimeout(() => {
      void runInspect(false);
    }, 160);
  }

  function scheduleTemplateCheck(): void {
    if (tplTimer) clearTimeout(tplTimer);
    tplTimer = setTimeout(() => {
      void runTemplateCheck();
    }, 180);
  }

  async function runInspect(fillSampleRaw: boolean): Promise<void> {
    const seq = ++inspectSeq;
    if (!flowId && !rawText.trim()) {
      inspectData = null;
      selected = null;
      return;
    }
    try {
      const res = await inspectDynamicSample({
        flowId: flowId || '',
        raw: flowId ? '' : rawText,
        scope,
        target: targetQuery,
        expr: currentExpr,
        template: '',
      });
      if (seq !== inspectSeq) return;
      if (!res.ok) {
        toast(res.error || t('da.parse_fail'));
        return;
      }
      inspectData = res;
      if (fillSampleRaw && res.sampleRaw) {
        rawText = res.sampleRaw;
      }
      if (targetQuery.trim() && res.matches.length > 0) {
        const keep = selected && res.matches.find((m) => m.path === selected?.path);
        pickItem(keep ?? res.matches[0], Boolean(keep));
      }
      scheduleTemplateCheck();
    } catch {
      /* ignore */
    }
  }

  async function runTemplateCheck(): Promise<void> {
    const seq = ++tplSeq;
    if (!flowId && !rawText.trim()) {
      tplPreview = '';
      tplError = '';
      return;
    }
    const candidate = replacePlan.count > 0 ? replacePlan.nextText : effBody;
    if (!candidate.trim()) {
      tplPreview = '';
      tplError = '';
      return;
    }
    try {
      const res = await inspectDynamicSample({
        flowId: flowId || '',
        raw: flowId ? '' : rawText,
        scope,
        template: candidate,
      });
      if (seq !== tplSeq) return;
      tplError = res.templateError ?? '';
      tplPreview = res.templatePreview ?? '';
    } catch {
      /* ignore */
    }
  }

  function pickItem(item: DynamicVarNode | DynamicMatchItem, keepListChoice = false): void {
    const next: SelectedVar = {
      key: item.key,
      path: item.path,
      expr: item.expr || `{{${item.path}}}`,
      listExpr: item.listExpr || `{{${item.path} | list}}`,
      scope: item.scope,
      valueType: item.valueType,
      preview: item.preview,
      rawValue: item.rawValue ?? '',
      rendered: item.rendered ?? '',
      renderedList: item.renderedList ?? '',
    };
    selected = next;
    if (!keepListChoice) {
      const probe = planDynamicBodyReplace(effBody, next.rawValue || targetQuery.trim(), {
        expr: next.listExpr,
        useList: true,
        valueType: next.valueType,
      });
      useList = probe.arrayWrappedHits > 0;
    }
    scheduleTemplateCheck();
  }

  function handleRawSelection(): void {
    if (!rawEl) return;
    const s = rawEl.selectionStart ?? 0;
    const e = rawEl.selectionEnd ?? 0;
    const picked = e > s ? rawEl.value.slice(s, e).trim() : '';
    selectedRawSnippet = picked && picked.length <= 200 && !picked.includes('\n') ? picked : '';
  }

  function handleCopyExpr(): void {
    if (!currentExpr) return;
    copyText(currentExpr, t('da.copied_expr', { expr: currentExpr }));
  }

  async function handleInsertAtCursor(): Promise<void> {
    if (!currentExpr || !selected) return;
    const expr = currentExpr;

    if (isWindow) {
      const ch = getSharedAssistChannel();
      const targetSid = activeSid || remoteCtx?.sid || '';
      if (!targetSid) {
        copyText(expr, t('da.win_closed_copied', { expr }));
        return;
      }
      const ack = await ch.sendDynamicCmd(targetSid, {
        action: 'insert',
        expr,
        valueType: selected.valueType,
        useList,
      });
      if (!ack) {
        copyText(expr, t('da.win_closed_copied', { expr }));
        return;
      }
      if (ack.ok) {
        appliedCount += ack.count || 1;
        toast(ack.msg || t('da.inserted_at', { expr }));
        if (typeof ack.body === 'string' && remoteCtx) {
          remoteCtx = { ...remoteCtx, body: ack.body };
          scheduleTemplateCheck();
        }
      } else {
        toast(ack.msg || t('da.insert_fail'));
      }
      return;
    }

    onInsertVar?.(expr);
    appliedCount += 1;
    if (activeSid) {
      getSharedAssistChannel().pushDynamicCtx({
        sid: activeSid,
        reType: effReType,
        ruleName: effRuleName,
        ruleUrl: effRuleUrl,
        ruleMethod: effRuleMethod,
        wildcard: effWildcard,
        preferredFlowId: effPreferredFlowId,
        body: effBody,
      });
    }
    toast(t('da.inserted_at', { expr }));
  }

  async function handleReplaceInBody(): Promise<void> {
    if (!replacePlan.count) return;
    const { nextText, count } = replacePlan;

    if (isWindow) {
      const ch = getSharedAssistChannel();
      const targetSid = activeSid || remoteCtx?.sid || '';
      if (!targetSid) {
        copyText(currentExpr, t('da.win_closed_copied', { expr: currentExpr }));
        return;
      }
      const ack = await ch.sendDynamicCmd(targetSid, {
        action: 'replace',
        nextText,
        count,
      });
      if (!ack) {
        copyText(currentExpr, t('da.win_closed_copied', { expr: currentExpr }));
        return;
      }
      if (ack.ok) {
        appliedCount += ack.count || count;
        toast(ack.msg || t('da.replaced_n_body', { n: count }));
        if (remoteCtx) {
          remoteCtx = { ...remoteCtx, body: ack.body ?? nextText };
          scheduleTemplateCheck();
        }
      } else {
        toast(ack.msg || t('da.replace_fail'));
      }
      return;
    }

    onReplaceBody?.(nextText);
    appliedCount += count;
    if (activeSid) {
      getSharedAssistChannel().pushDynamicCtx({
        sid: activeSid,
        reType: effReType,
        ruleName: effRuleName,
        ruleUrl: effRuleUrl,
        ruleMethod: effRuleMethod,
        wildcard: effWildcard,
        preferredFlowId: effPreferredFlowId,
        body: nextText,
      });
    }
    toast(t('da.replaced_n_body', { n: count }));
    scheduleTemplateCheck();
  }

  function handlePopout(): void {
    if (onPopout) {
      onPopout();
      return;
    }
    if (activeSid) {
      getSharedAssistChannel().pushDynamicCtx({
        sid: activeSid,
        reType: effReType,
        ruleName: effRuleName,
        ruleUrl: effRuleUrl,
        ruleMethod: effRuleMethod,
        wildcard: effWildcard,
        preferredFlowId: effPreferredFlowId,
        body: effBody,
      });
    }
    void shellOpen.dynamicAssist({
      onUnavailable: () => toast(t('ma.no_rw_win')),
    });
  }

  let cleanupDrag: (() => void) | null = null;

  function startSplitX(ev: PointerEvent): void {
    if (ev.button !== 0 || !mainEl) return;
    ev.preventDefault();
    cleanupDrag?.();
    draggingX = true;
    const rect = mainEl.getBoundingClientRect();
    const onMove = (e: PointerEvent) => {
      if (rect.width <= 0) return;
      leftPct = Math.max(28, Math.min(72, ((e.clientX - rect.left) / rect.width) * 100));
    };
    const onUp = () => {
      draggingX = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      cleanupDrag = null;
    };
    cleanupDrag = () => {
      draggingX = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  $effect(() => {
    return () => {
      cleanupDrag?.();
      cleanupDrag = null;
    };
  });

  async function insertCatalogExpr(expr: string): Promise<void> {
    if (isWindow) {
      const ch = getSharedAssistChannel();
      const targetSid = activeSid || remoteCtx?.sid || '';
      if (!targetSid) {
        copyText(expr, t('da.win_closed_copied', { expr }));
        return;
      }
      const ack = await ch.sendDynamicCmd(targetSid, { action: 'insert', expr });
      if (!ack) {
        copyText(expr, t('da.win_closed_copied', { expr }));
        return;
      }
      if (ack.ok) {
        appliedCount += ack.count || 1;
        toast(ack.msg || t('da.inserted_at', { expr }));
        if (typeof ack.body === 'string' && remoteCtx) {
          remoteCtx = { ...remoteCtx, body: ack.body };
          scheduleTemplateCheck();
        }
      } else {
        toast(ack.msg || t('da.insert_fail'));
      }
      return;
    }
    onInsertVar?.(expr);
    appliedCount += 1;
    toast(t('da.inserted_at', { expr }));
  }
</script>

{#snippet dynWorkspace()}
  <div
    class="assist-root"
    class:is-window={isWindow}
    data-testid="dynamic-assist-root"
    data-mode={mode}
  >
    {#if isWindow}
      <div class="assist-win-head">
        <h2 class="assist-win-title">{t('re.var_assist')}</h2>
        <span class="assist-badge">{sideTitle}</span>
        {#if appliedCount > 0}
          <span class="assist-badge is-ok">{t('da.applied_n', { n: appliedCount })}</span>
        {/if}
        <span class="assist-spacer"></span>
        {#if onClose}
          <button
            type="button"
            class="assist-btn sm"
            data-testid="da-close-btn"
            onclick={onClose}
          >
            {t('common.close')}
          </button>
        {/if}
      </div>
    {/if}

    <!-- Top Capture & Prefix Controls -->
    <div class="assist-topbar">
      <div class="assist-bar-row">
        <span class="assist-lbl">{t('da.recent_flows')}</span>
        <div class="assist-flow-select">
          <Qsel
            options={flowOptions}
            bind:value={flowId}
            selectTestid="da-flow-select"
            ariaLabel={t('da.recent_flows')}
            btnClass="assist-qsel-btn"
            onchange={() => {
              if (flowId) rawText = '';
              void runInspect(Boolean(flowId));
            }}
          />
        </div>
        <input
          type="text"
          class="assist-input kw"
          data-testid="da-flow-filter"
          placeholder={t('da.filter_url_ph')}
          aria-label={t('da.filter_url_ph')}
          bind:value={recentKw}
          oninput={() => {
            if (recentTimer) clearTimeout(recentTimer);
            recentTimer = setTimeout(() => void loadRecent(false), 180);
          }}
        />
        <button
          type="button"
          class="assist-btn"
          data-testid="da-refresh-btn"
          data-tip={t('ma.refresh_flow_tip')}
          onclick={() => void loadRecent(false)}
        >
          <Icon name="ui_refresh" size={13} />
          {t('dp.refresh')}
        </button>
      </div>
      <div class="assist-bar-row">
        <span class="assist-lbl">{t('da.val_prefix')}</span>
        <SegmentedControl
          options={scopeOptions}
          bind:value={scope}
          testId="da-scope-seg"
          onChange={() => {
            if (rawText || flowId) void runInspect(false);
          }}
        />
      </div>
    </div>

    <!-- Main Two-Pane Workspace -->
    <div
      class="assist-main"
      bind:this={mainEl}
      style:--assist-left-pct={`${leftPct}%`}
    >
      <!-- Left Pane: Reverse Lookup + Raw Request + Tree / Catalog -->
      <div class="assist-pane" data-testid="da-left-pane">
        <div class="assist-sec" style="flex:0 0 auto;border-bottom:1px solid var(--wb-outline-variant)">
          <div class="assist-sec-head">
            <label for="da-target-in">{t('da.target_lbl')}</label>
            {#if selectedRawSnippet}
              <button
                type="button"
                class="assist-btn sm is-primary"
                data-testid="da-fill-sel-btn"
                onclick={() => {
                  targetQuery = selectedRawSnippet;
                  selectedRawSnippet = '';
                  void runInspect(false);
                }}
              >
                {t('da.fill_sel')}
              </button>
            {/if}
          </div>
          <div class="assist-sec-body">
            <input
              id="da-target-in"
              type="text"
              class="assist-input mono"
              style="width:100%"
              data-testid="da-target-input"
              placeholder={t('da.target_ph')}
              bind:value={targetQuery}
              oninput={scheduleInspect}
            />
          </div>
        </div>

        <div class="assist-sec" style="flex:0 0 156px;border-bottom:1px solid var(--wb-outline-variant)">
          <div class="assist-sec-head">
            <label for="da-raw-in">{t('da.raw_req_lbl')}</label>
            <div class="assist-raw-acts">
              <span class="assist-badge is-muted" data-testid="da-fmt-badge">
                {t('da.detected_fmt', { fmt: formatLabel })}
              </span>
              <button
                type="button"
                class="assist-btn sm"
                data-testid="da-raw-clear-btn"
                onclick={() => {
                  flowId = '';
                  rawText = '';
                  selected = null;
                  inspectData = null;
                  tplPreview = '';
                  tplError = '';
                }}
              >
                {t('jank.clear_btn')}
              </button>
            </div>
          </div>
          <div class="assist-sec-body" style="display:flex;flex-direction:column">
            <textarea
              id="da-raw-in"
              bind:this={rawEl}
              class="assist-textarea"
              style="flex:1 1 auto;resize:none"
              data-testid="da-raw-textarea"
              placeholder={t('da.raw_ph')}
              spellcheck="false"
              bind:value={rawText}
              oninput={() => {
                flowId = '';
                scheduleInspect();
              }}
              onmouseup={handleRawSelection}
              onkeyup={handleRawSelection}
            ></textarea>
          </div>
        </div>

        <!-- Parsed Field Tree / Searchable Built-in Catalog -->
        <div class="assist-sec" style="flex:1 1 auto">
          <div class="assist-sec-head">
            <SegmentedControl
              options={leftViewOptions}
              bind:value={leftView}
              testId="da-left-view-seg"
            />
            {#if leftView === 'tree'}
              <span class="assist-lbl">
                {t('ms.n_items', { n: `${inspectData?.totalVars ?? 0}${inspectData?.truncated ? '+' : ''}` })}
              </span>
            {:else}
              <span class="assist-lbl">{catalogEntries.length}</span>
            {/if}
          </div>

          {#if leftView === 'tree'}
            <div class="assist-sec-body flush" data-testid="da-tree-panel">
              {#if !inspectData?.groups?.length}
                <div class="assist-empty">{t('da.empty_tree')}</div>
              {:else}
                <div style="flex:1 1 auto;overflow:auto">
                  {#each inspectData.groups as g (g.scope)}
                    {@const closed = collapsedGroups.has(g.scope)}
                    <button
                      type="button"
                      class="assist-grp-h"
                      style="width:100%;border:0;text-align:left"
                      onclick={() => {
                        if (collapsedGroups.has(g.scope)) collapsedGroups.delete(g.scope);
                        else collapsedGroups.add(g.scope);
                      }}
                    >
                      <span class="assist-twisty">{closed ? '▸' : '▾'}</span>
                      <span>{g.label}</span>
                      <span class="assist-spacer"></span>
                      <span class="assist-badge is-muted">{g.nodes.length}</span>
                    </button>
                    {#if !closed}
                      {#each flattenGroupNodes(g.nodes) as row (row.node.path)}
                        {@const isSel = selected?.path === row.node.path}
                        {@const isHit = matchPathSet.has(row.node.path)}
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        <!-- svelte-ignore a11y_no_static_element_interactions -->
                        <div
                          class="assist-node"
                          class:is-selected={isSel}
                          class:is-hit={isHit && !isSel}
                          class:is-disabled={!row.node.selectable}
                          style:padding-left={`${8 + row.depth * 14}px`}
                          data-testid={`da-node-${row.node.path}`}
                          data-tip={row.node.path}
                          onclick={() => {
                            if (row.node.selectable) pickItem(row.node);
                          }}
                        >
                          {#if row.hasKids}
                            <button
                              type="button"
                              class="assist-twisty"
                              aria-label={row.collapsed ? 'Expand' : 'Collapse'}
                              onclick={(e) => {
                                e.stopPropagation();
                                if (collapsedNodes.has(row.node.path)) collapsedNodes.delete(row.node.path);
                                else collapsedNodes.add(row.node.path);
                              }}
                            >
                              {row.collapsed ? '▸' : '▾'}
                            </button>
                          {:else}
                            <span class="assist-twisty"></span>
                          {/if}
                          <span class="assist-nk">{row.node.key}</span>
                          <span class="assist-nt">{row.node.valueType}</span>
                          <span class="assist-nv">{row.node.preview}</span>
                        </div>
                      {/each}
                    {/if}
                  {/each}
                </div>
              {/if}
            </div>
          {:else}
            <div class="assist-sec-body flush" data-testid="da-catalog-panel">
              <div class="assist-kv-tools">
                <input
                  type="text"
                  class="assist-input"
                  style="flex:1 1 auto;min-width:0"
                  data-testid="da-catalog-search"
                  placeholder={t('common.search')}
                  bind:value={catalogQuery}
                />
              </div>
              <div style="flex:1 1 auto;overflow:auto">
                {#each catalogEntries as entry (entry.id)}
                  <div class="assist-catalog-item" data-testid={`da-catalog-${entry.id}`}>
                    <div class="assist-catalog-top">
                      <code class="assist-catalog-expr">{entry.expr}</code>
                      <div class="assist-raw-acts">
                        <span class="assist-badge is-muted">{entry.category}</span>
                        <button
                          type="button"
                          class="assist-btn sm primary"
                          data-testid={`da-catalog-insert-${entry.id}`}
                          onclick={() => void insertCatalogExpr(entry.example)}
                        >
                          {t('da.insert_cursor')}
                        </button>
                        <button
                          type="button"
                          class="assist-btn sm"
                          onclick={() => copyText(entry.example, t('da.copied_expr', { expr: entry.example }))}
                        >
                          {t('common.copy')}
                        </button>
                      </div>
                    </div>
                    <div class="assist-catalog-desc">{entry.description}</div>
                  </div>
                {/each}
              </div>
            </div>
          {/if}
        </div>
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

      <!-- Right Pane: Matched Candidates + Generated Expr + Replace Preview -->
      <div class="assist-pane" data-testid="da-right-pane">
        <!-- Reverse Lookup Matches -->
        <div class="assist-sec" style="flex:0 0 180px;border-bottom:1px solid var(--wb-outline-variant)">
          <div class="assist-sec-head">
            <span>{t('da.match_lbl')}</span>
            <span class="assist-lbl">
              {#if targetQuery.trim()}
                {inspectData?.matches?.length
                  ? t('da.matched_n', { n: inspectData.matches.length })
                  : t('da.no_match')}
              {/if}
            </span>
          </div>
          <div class="assist-sec-body flush" data-testid="da-matches-panel">
            {#if !targetQuery.trim()}
              <div class="assist-empty">{t('da.empty_matches')}</div>
            {:else if !inspectData?.matches?.length}
              <div class="assist-empty">{t('da.not_found_tpl', { q: targetQuery.trim() })}</div>
            {:else}
              <div style="flex:1 1 auto;overflow:auto">
                {#each inspectData.matches as m, idx (`m-${idx}-${m.path}`)}
                  <button
                    type="button"
                    class="assist-match-item"
                    class:is-selected={selected?.path === m.path}
                    data-testid={`da-match-${idx}`}
                    onclick={() => pickItem(m)}
                  >
                    <div class="assist-match-top">
                      <span class="assist-match-path">{m.path}</span>
                      <span class="assist-badge is-muted">{matchKindLabel(m.matchKind)}</span>
                    </div>
                    <span class="assist-match-val">{m.preview}</span>
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        </div>

        <!-- Generated Expression Card -->
        <div class="assist-sec" style="flex:0 0 auto;border-bottom:1px solid var(--wb-outline-variant)">
          <div class="assist-sec-head">
            <span>{t('da.expr_lbl')}</span>
            {#if selected}
              <span class="assist-badge is-muted">{selected.valueType} · {selected.scope}</span>
            {/if}
          </div>
          <div class="assist-sec-body">
            <div class="assist-expr-box">
              <code class="assist-expr-code" data-testid="da-expr-code">
                {currentExpr || t('da.expr_empty')}
              </code>
              <button
                type="button"
                class="assist-btn sm"
                disabled={!currentExpr}
                data-testid="da-copy-expr-btn"
                onclick={handleCopyExpr}
              >
                {t('common.copy')}
              </button>
            </div>
            <div class="assist-bar-row" style="margin-top:8px">
              <label class="assist-chk">
                <input
                  type="checkbox"
                  disabled={!selected}
                  data-testid="da-list-toggle"
                  bind:checked={useList}
                  onchange={() => scheduleTemplateCheck()}
                />
                <span><code>| list</code></span>
              </label>
              {#if replacePlan.arrayWrappedHits > 0 && !useList}
                <button
                  type="button"
                  class="assist-btn sm is-active"
                  data-testid="da-list-suggest-btn"
                  onclick={() => {
                    useList = true;
                    scheduleTemplateCheck();
                  }}
                >
                  {t('da.list_tip')}
                </button>
              {/if}
            </div>
            <div class="assist-preview-line">
              <span class="assist-lbl">{t('da.runtime_preview')}</span>
              <code class="assist-preview-val" data-testid="da-runtime-preview">
                {#if selected}
                  {(useList ? selected.renderedList : selected.rendered) || t('da.empty_str')}
                {:else}
                  -
                {/if}
              </code>
            </div>
          </div>
        </div>

        <!-- Body Replace Preview & Actions -->
        <div class="assist-sec" style="flex:1 1 auto">
          <div class="assist-sec-head">
            <span>{t('da.rep_preview')}</span>
            <span class="assist-badge" class:is-ok={replacePlan.count > 0} class:is-muted={replacePlan.count === 0}>
              {selected
                ? replacePlan.count > 0
                  ? t('da.matched_places', { n: replacePlan.count })
                  : t('ma.badge_miss')
                : ''}
            </span>
          </div>
          <div class="assist-sec-body" data-testid="da-replace-preview">
            {#if !selected}
              <div class="assist-empty">{t('da.empty_rep_box')}</div>
            {:else if !effBody.trim()}
              <div class="assist-empty">{t('da.rep_box_empty')}</div>
            {:else if replacePlan.count === 0}
              <div class="assist-empty">{t('da.rep_box_nomatch', { q: currentNeedle })}</div>
            {:else}
              {#each replacePlan.previews as p, idx (`diff-${idx}-${p.line}`)}
                <div class="assist-diff-item">
                  <div class="assist-diff-line">
                    {t('da.line_n', { n: p.line })}{p.isArrWrap ? ` ${t('da.arr_wrap')}` : ''}
                  </div>
                  <div class="assist-diff-old">- {p.before}</div>
                  <div class="assist-diff-new">+ {p.after}</div>
                </div>
              {/each}
              {#if replacePlan.count > replacePlan.previews.length}
                <div class="assist-empty" style="padding:6px">
                  {t('da.more_omitted', { n: replacePlan.count - replacePlan.previews.length })}
                </div>
              {/if}
            {/if}

            {#if tplError}
              <div class="assist-tpl-status err" data-testid="da-tpl-status">
                {t('da.tpl_err_pfx')} {tplError}
              </div>
            {:else if tplPreview}
              <div class="assist-tpl-status ok" data-testid="da-tpl-status">
                {replacePlan.count > 0 ? t('da.tpl_ok_rep') : t('da.tpl_ok_cur')}
                {tplPreview.length > 160 ? `${tplPreview.slice(0, 160)}...` : tplPreview}
              </div>
            {/if}
          </div>
          <div class="assist-sec-foot">
            <span class="assist-lbl">{t('da.foot_note')}</span>
            <div class="assist-raw-acts">
              <button
                type="button"
                class="assist-btn"
                disabled={!selected}
                data-testid="da-insert-btn"
                onclick={() => void handleInsertAtCursor()}
              >
                {t('da.insert_cursor')}
              </button>
              <button
                type="button"
                class="assist-btn is-primary"
                disabled={!selected || replacePlan.count === 0}
                data-testid="da-replace-btn"
                onclick={() => void handleReplaceInBody()}
              >
                {t('da.replace_body_btn')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
{/snippet}

{#if isWindow}
  {@render dynWorkspace()}
{:else}
  <ModalShell
    bind:open
    tier="rich"
    class="assist-modal-shell"
    title={fullTitle}
    testId="dynamic-assist-modal"
    width="min(1180px, 94vw)"
    height="min(800px, 90vh)"
    onPopout={handlePopout}
    onClose={() => onClose?.()}
  >
    {#snippet headerExtra()}
      <span class="assist-badge">{sideTitle}</span>
      {#if appliedCount > 0}
        <span class="assist-badge is-ok" data-testid="da-applied-badge">
          {t('da.applied_n', { n: appliedCount })}
        </span>
      {/if}
    {/snippet}
    {@render dynWorkspace()}
  </ModalShell>
{/if}
