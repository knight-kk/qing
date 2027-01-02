<script lang="ts">
  // ============================================================
  // M2 Rule Modals Lazy Host (Step 3A Integration)
  //
  // Dynamically imports every migrated rule modal ONLY on first open
  // so zero rule UI / CodeMirror code enters main.html's first screen.
  // Wires in-modal handoffs AND BroadcastChannel('qing-mod-assist')
  // live sync for popped-out /modassist & /dynassist child windows.
  // ============================================================
  import type { Component } from 'svelte';
  import { t } from '../../lib/i18n.svelte';
  import { shellOpen } from '../../lib/shell';
  import { toast } from '../../lib/ui/toast';
  import type { AssistModifyOpPayload, AssistMsg } from '../rewrite/assist-channel';
  import { generateAssistSessionId, getSharedAssistChannel } from '../rewrite/assist-channel';
  import { formatSmartInsertExpr } from '../rewrite/dynamic-assist-api';
  import { writeEditTarget } from '../script/script-api';
  import type {
    DynamicAssistContext,
    ModifyAssistContext,
    ModifyOp,
    RewriteRule,
    RewriteType,
  } from '../rewrite/rewrite-types';
  import {
    bumpRewriteList,
    bumpScriptList,
    closeBreakpointEditor,
    closeBreakpointExec,
    closeBreakpointList,
    closeDynamicAssist,
    closeGatewayEditor,
    closeGatewayList,
    closeGatewayTargetPick,
    closeMirrorEditor,
    closeMirrorList,
    closeModifyAssist,
    closeRewriteEditor,
    closeRewriteList,
    closeRewritePicker,
    closeScriptEditor,
    closeScriptEnv,
    closeScriptList,
    closeScriptTemplates,
    getRulesModalBusSnapshot,
    openBreakpointEditor,
    openDynamicAssist,
    openModifyAssist,
    openRewriteEditor,
    openRewritePicker,
    openScriptEditor,
    openScriptEnv,
    openScriptTemplates,
    subscribeRulesModalBus,
    type RulesModalBusSnapshot,
  } from './rules-modal-bus';

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type AnyComp = Component<any>;

  interface RewriteEditorHandle {
    pushModifyOp?: (op: ModifyOp) => void;
    insertDynamicVar?: (expr: string) => void;
    replaceBodyText?: (nextBody: string) => void;
    getAssistSnapshot?: () => {
      ruleName: string;
      ruleUrl: string;
      ruleMethod: string;
      wildcard: boolean;
      mods: ModifyOp[];
      body: string;
    };
  }

  interface ScriptEditorHandle {
    insertCode?: (code: string) => boolean;
  }

  let bus = $state<RulesModalBusSnapshot>(getRulesModalBusSnapshot());

  // Lazy component refs (zero static imports into main.html)
  let RewriteListComp = $state<AnyComp | null>(null);
  let RewritePickerComp = $state<AnyComp | null>(null);
  let RewriteEditorComp = $state<AnyComp | null>(null);
  let ModifyAssistComp = $state<AnyComp | null>(null);
  let DynamicAssistComp = $state<AnyComp | null>(null);
  let MirrorListComp = $state<AnyComp | null>(null);
  let MirrorEditorComp = $state<AnyComp | null>(null);
  let GatewayListComp = $state<AnyComp | null>(null);
  let GatewayEditorComp = $state<AnyComp | null>(null);
  let GatewayTargetPickComp = $state<AnyComp | null>(null);
  let BreakpointListComp = $state<AnyComp | null>(null);
  let BreakpointEditorComp = $state<AnyComp | null>(null);
  let BreakpointExecComp = $state<AnyComp | null>(null);
  let ScriptListComp = $state<AnyComp | null>(null);
  let ScriptEditorComp = $state<AnyComp | null>(null);
  let ScriptTemplatesComp = $state<AnyComp | null>(null);
  let ScriptEnvComp = $state<AnyComp | null>(null);

  // Local bindable open flags synced with bus AFTER dynamic import finishes
  let rwListOpen = $state(false);
  let rwPickerOpen = $state(false);
  let rwEditorOpen = $state(false);
  let maOpen = $state(false);
  let daOpen = $state(false);
  let mrListOpen = $state(false);
  let mrEditorOpen = $state(false);
  let gwListOpen = $state(false);
  let gwEditorOpen = $state(false);
  let gwPickOpen = $state(false);
  let bpListOpen = $state(false);
  let bpEditorOpen = $state(false);
  let bpExecOpen = $state(false);
  let scListOpen = $state(false);
  let scEditorOpen = $state(false);
  let scTplOpen = $state(false);
  let scEnvOpen = $state(false);

  let rwEditorRef = $state<unknown>(null);
  let scEditorRef = $state<unknown>(null);
  function rwEditorHandle(): RewriteEditorHandle | null {
    return rwEditorRef as RewriteEditorHandle | null;
  }
  function scEditorHandle(): ScriptEditorHandle | null {
    return scEditorRef as ScriptEditorHandle | null;
  }
  let maSessionId = $state('');
  let daSessionId = $state('');

  function loadRewriteStyles(): void {
    void import('./rules.css');
  }

  async function ensureRewriteList(): Promise<void> {
    if (!RewriteListComp) {
      loadRewriteStyles();
      const mod = await import('../rewrite/RewriteListModal.svelte');
      RewriteListComp = mod.default;
    }
  }

  async function ensureRewritePicker(): Promise<void> {
    if (!RewritePickerComp) {
      loadRewriteStyles();
      const mod = await import('../rewrite/RewriteTypePickerModal.svelte');
      RewritePickerComp = mod.default;
    }
  }

  async function ensureRewriteEditor(): Promise<void> {
    if (!RewriteEditorComp) {
      loadRewriteStyles();
      const mod = await import('../rewrite/RewriteEditorModal.svelte');
      RewriteEditorComp = mod.default;
    }
  }

  async function ensureModifyAssist(): Promise<void> {
    if (!ModifyAssistComp) {
      loadRewriteStyles();
      const mod = await import('../rewrite/ModifyAssistModal.svelte');
      ModifyAssistComp = mod.default;
    }
  }

  async function ensureDynamicAssist(): Promise<void> {
    if (!DynamicAssistComp) {
      loadRewriteStyles();
      const mod = await import('../rewrite/DynamicAssistModal.svelte');
      DynamicAssistComp = mod.default;
    }
  }

  async function ensureMirrorList(): Promise<void> {
    if (!MirrorListComp) {
      loadRewriteStyles();
      const mod = await import('../mirror/MirrorListModal.svelte');
      MirrorListComp = mod.default;
    }
  }

  async function ensureMirrorEditor(): Promise<void> {
    if (!MirrorEditorComp) {
      loadRewriteStyles();
      const mod = await import('../mirror/MirrorEditorModal.svelte');
      MirrorEditorComp = mod.default;
    }
  }

  async function ensureGatewayList(): Promise<void> {
    if (!GatewayListComp) {
      loadRewriteStyles();
      const mod = await import('../gateway/GatewayListModal.svelte');
      GatewayListComp = mod.default;
    }
  }

  async function ensureGatewayEditor(): Promise<void> {
    if (!GatewayEditorComp) {
      loadRewriteStyles();
      const mod = await import('../gateway/GatewayEditorModal.svelte');
      GatewayEditorComp = mod.default;
    }
  }

  async function ensureGatewayTargetPick(): Promise<void> {
    if (!GatewayTargetPickComp) {
      loadRewriteStyles();
      const mod = await import('../gateway/GatewayTargetPickModal.svelte');
      GatewayTargetPickComp = mod.default;
    }
  }

  async function ensureBreakpointList(): Promise<void> {
    if (!BreakpointListComp) {
      loadRewriteStyles();
      const mod = await import('../breakpoint/BreakpointListModal.svelte');
      BreakpointListComp = mod.default;
    }
  }

  async function ensureBreakpointEditor(): Promise<void> {
    if (!BreakpointEditorComp) {
      loadRewriteStyles();
      const mod = await import('../breakpoint/BreakpointEditorModal.svelte');
      BreakpointEditorComp = mod.default;
    }
  }

  async function ensureBreakpointExec(): Promise<void> {
    if (!BreakpointExecComp) {
      loadRewriteStyles();
      const mod = await import('../breakpoint/BreakpointExecModal.svelte');
      BreakpointExecComp = mod.default;
    }
  }

  async function ensureScriptList(): Promise<void> {
    if (!ScriptListComp) {
      loadRewriteStyles();
      const mod = await import('../script/ScriptListModal.svelte');
      ScriptListComp = mod.default;
    }
  }

  async function ensureScriptEditor(): Promise<void> {
    if (!ScriptEditorComp) {
      loadRewriteStyles();
      const mod = await import('../script/ScriptEditorModal.svelte');
      ScriptEditorComp = mod.default;
    }
  }

  async function ensureScriptTemplates(): Promise<void> {
    if (!ScriptTemplatesComp) {
      loadRewriteStyles();
      const mod = await import('../script/ScriptTemplatesModal.svelte');
      ScriptTemplatesComp = mod.default;
    }
  }

  async function ensureScriptEnv(): Promise<void> {
    if (!ScriptEnvComp) {
      loadRewriteStyles();
      const mod = await import('../script/ScriptEnvModal.svelte');
      ScriptEnvComp = mod.default;
    }
  }

  function mapAssistOpToModifyOp(op: AssistModifyOpPayload): ModifyOp {
    return {
      scope: op.scope,
      action: op.action,
      field: op.field,
      key: op.key,
      value: op.value,
      valueType: op.valueType,
      createMissing: op.createMissing,
      pattern: op.pattern,
      replace: op.replace,
      regex: op.regex,
      caseSensitive: op.caseSensitive,
      enabled: op.enabled !== false,
      remark: op.remark,
    };
  }

  function mapModifyOpToAssistOp(op: ModifyOp): AssistModifyOpPayload {
    return {
      scope: op.scope,
      action: op.action,
      field: op.field,
      key: op.key,
      value: op.value,
      valueType: op.valueType || undefined,
      createMissing: op.createMissing,
      pattern: op.pattern,
      replace: op.replace,
      regex: op.regex,
      caseSensitive: op.caseSensitive,
      enabled: op.enabled !== false,
      remark: op.remark,
    };
  }

  function popoutWarn(label: string): void {
    toast(t('qsc.no_standalone_win', { kind: label }));
  }

  function handleOpenModifyAssist(ctx: ModifyAssistContext): void {
    const sid = generateAssistSessionId('ma');
    maSessionId = sid;
    const snap = rwEditorHandle()?.getAssistSnapshot?.();
    const ruleName = ctx.ruleName ?? snap?.ruleName ?? '';
    const ruleUrl = ctx.ruleUrl ?? snap?.ruleUrl ?? '';
    const ruleMethod = ctx.ruleMethod ?? snap?.ruleMethod ?? '';
    const wildcard = ctx.wildcard ?? snap?.wildcard ?? true;
    const ops = snap?.mods ?? ctx.ops;
    const ch = getSharedAssistChannel();
    ch.pushModifyCtx({
      sid,
      reType: ctx.target === 'req' ? 'modifyRequest' : 'modifyResponse',
      ruleName,
      ruleUrl,
      ruleMethod,
      wildcard,
      preferredFlowId: ctx.preferredFlowId,
      mods: ops.map(mapModifyOpToAssistOp),
    });
    openModifyAssist({
      ...ctx,
      ruleName,
      ruleUrl,
      ruleMethod,
      wildcard,
      ops,
      sessionId: sid,
    });
  }

  function handleOpenDynamicAssist(ctx: DynamicAssistContext): void {
    const sid = generateAssistSessionId('da');
    daSessionId = sid;
    const snap = rwEditorHandle()?.getAssistSnapshot?.();
    const ruleName = ctx.ruleName ?? snap?.ruleName ?? '';
    const ruleUrl = ctx.ruleUrl ?? snap?.ruleUrl ?? '';
    const ruleMethod = ctx.ruleMethod ?? snap?.ruleMethod ?? '';
    const wildcard = ctx.wildcard ?? snap?.wildcard ?? true;
    const bodyText = snap?.body ?? ctx.bodyText;
    const ch = getSharedAssistChannel();
    ch.pushDynamicCtx({
      sid,
      reType: ctx.target === 'req' ? 'replaceRequest' : 'replaceResponse',
      ruleName,
      ruleUrl,
      ruleMethod,
      wildcard,
      preferredFlowId: ctx.preferredFlowId,
      body: bodyText,
    });
    openDynamicAssist({
      ...ctx,
      ruleName,
      ruleUrl,
      ruleMethod,
      wildcard,
      bodyText,
      sessionId: sid,
    });
  }

  function handlePopoutModifyAssist(): void {
    const sid = maSessionId || generateAssistSessionId('ma');
    maSessionId = sid;
    const snap = rwEditorHandle()?.getAssistSnapshot?.();
    const ch = getSharedAssistChannel();
    ch.pushModifyCtx({
      sid,
      reType: bus.modifyAssist.target === 'req' ? 'modifyRequest' : 'modifyResponse',
      ruleName: snap?.ruleName ?? bus.modifyAssist.ruleName,
      ruleUrl: snap?.ruleUrl ?? bus.modifyAssist.ruleUrl,
      ruleMethod: snap?.ruleMethod ?? bus.modifyAssist.ruleMethod,
      wildcard: snap?.wildcard ?? bus.modifyAssist.wildcard,
      mods: (snap?.mods ?? bus.modifyAssist.initialOps).map(mapModifyOpToAssistOp),
    });
    void shellOpen.modifyAssist({ onUnavailable: () => popoutWarn('modassist') });
  }

  function handlePopoutDynamicAssist(): void {
    const sid = daSessionId || generateAssistSessionId('da');
    daSessionId = sid;
    const snap = rwEditorHandle()?.getAssistSnapshot?.();
    const ch = getSharedAssistChannel();
    ch.pushDynamicCtx({
      sid,
      reType: bus.dynamicAssist.reType,
      ruleName: snap?.ruleName ?? bus.dynamicAssist.ruleName,
      ruleUrl: snap?.ruleUrl ?? bus.dynamicAssist.ruleUrl,
      ruleMethod: snap?.ruleMethod ?? bus.dynamicAssist.ruleMethod,
      wildcard: snap?.wildcard ?? bus.dynamicAssist.wildcard,
      body: snap?.body ?? bus.dynamicAssist.bodyText,
    });
    void shellOpen.dynamicAssist({ onUnavailable: () => popoutWarn('dynassist') });
  }

  $effect(() => {
    const unsubBus = subscribeRulesModalBus((snap) => {
      bus = snap;

      if (snap.rewriteList.open) {
        void ensureRewriteList().then(() => {
          if (bus.rewriteList.open) rwListOpen = true;
        });
      } else rwListOpen = false;

      if (snap.rewritePicker.open) {
        void ensureRewritePicker().then(() => {
          if (bus.rewritePicker.open) rwPickerOpen = true;
        });
      } else rwPickerOpen = false;

      if (snap.rewriteEditor.open) {
        void ensureRewriteEditor().then(() => {
          if (bus.rewriteEditor.open) rwEditorOpen = true;
        });
      } else rwEditorOpen = false;

      if (snap.modifyAssist.open) {
        void ensureModifyAssist().then(() => {
          if (bus.modifyAssist.open) maOpen = true;
        });
      } else maOpen = false;

      if (snap.dynamicAssist.open) {
        void ensureDynamicAssist().then(() => {
          if (bus.dynamicAssist.open) daOpen = true;
        });
      } else daOpen = false;

      if (snap.mirrorList.open) {
        void ensureMirrorList().then(() => {
          if (bus.mirrorList.open) mrListOpen = true;
        });
      } else mrListOpen = false;

      if (snap.mirrorEditor.open) {
        void ensureMirrorEditor().then(() => {
          if (bus.mirrorEditor.open) mrEditorOpen = true;
        });
      } else mrEditorOpen = false;

      if (snap.gatewayList.open) {
        void ensureGatewayList().then(() => {
          if (bus.gatewayList.open) gwListOpen = true;
        });
      } else gwListOpen = false;

      if (snap.gatewayEditor.open) {
        void ensureGatewayEditor().then(() => {
          if (bus.gatewayEditor.open) gwEditorOpen = true;
        });
      } else gwEditorOpen = false;

      if (snap.gatewayTargetPick.open) {
        void ensureGatewayTargetPick().then(() => {
          if (bus.gatewayTargetPick.open) gwPickOpen = true;
        });
      } else gwPickOpen = false;

      if (snap.breakpointList.open) {
        void ensureBreakpointList().then(() => {
          if (bus.breakpointList.open) bpListOpen = true;
        });
      } else bpListOpen = false;

      if (snap.breakpointEditor.open) {
        void ensureBreakpointEditor().then(() => {
          if (bus.breakpointEditor.open) bpEditorOpen = true;
        });
      } else bpEditorOpen = false;

      if (snap.breakpointExec.open) {
        void ensureBreakpointExec().then(() => {
          if (bus.breakpointExec.open) bpExecOpen = true;
        });
      } else bpExecOpen = false;

      if (snap.scriptList.open) {
        void ensureScriptList().then(() => {
          if (bus.scriptList.open) scListOpen = true;
        });
      } else scListOpen = false;

      if (snap.scriptEditor.open) {
        void ensureScriptEditor().then(() => {
          if (bus.scriptEditor.open) scEditorOpen = true;
        });
      } else scEditorOpen = false;

      if (snap.scriptTemplates.open) {
        void ensureScriptTemplates().then(() => {
          if (bus.scriptTemplates.open) scTplOpen = true;
        });
      } else scTplOpen = false;

      if (snap.scriptEnv.open) {
        void ensureScriptEnv().then(() => {
          if (bus.scriptEnv.open) scEnvOpen = true;
        });
      } else scEnvOpen = false;
    });

    // Listen to BroadcastChannel('qing-mod-assist') so popped-out /modassist & /dynassist
    // child windows sync ops, variable inserts, and body replacements live into RewriteEditorModal.
    const ch = getSharedAssistChannel();
    const unsubAssist = ch.subscribe((msg: AssistMsg) => {
      if (msg.type !== 'cmd') return;
      const handle = rwEditorHandle();
      if (msg.kind === 'modify') {
        if (maSessionId && msg.sid !== maSessionId) return;
        if (msg.action === 'ping') {
          ch.postAck({ kind: 'modify', sid: msg.sid, reqId: msg.reqId, ok: Boolean(rwEditorOpen && handle) });
          return;
        }
        if (msg.action === 'addOp' && msg.op) {
          if (!rwEditorOpen || !handle?.pushModifyOp) {
            ch.postAck({ kind: 'modify', sid: msg.sid, reqId: msg.reqId, ok: false });
            return;
          }
          handle.pushModifyOp(mapAssistOpToModifyOp(msg.op));
          const updatedMods = handle.getAssistSnapshot?.().mods.map(mapModifyOpToAssistOp);
          ch.postAck({ kind: 'modify', sid: msg.sid, reqId: msg.reqId, ok: true, mods: updatedMods });
        }
        return;
      }
      if (msg.kind === 'dynamic') {
        if (daSessionId && msg.sid !== daSessionId) return;
        if (msg.action === 'ping') {
          ch.postAck({ kind: 'dynamic', sid: msg.sid, reqId: msg.reqId, ok: Boolean(rwEditorOpen && handle) });
          return;
        }
        if (msg.action === 'insert' && msg.expr) {
          if (!rwEditorOpen || !handle?.insertDynamicVar) {
            ch.postAck({ kind: 'dynamic', sid: msg.sid, reqId: msg.reqId, ok: false });
            return;
          }
          const curBody = handle.getAssistSnapshot?.().body ?? '';
          const { inserted } = formatSmartInsertExpr(
            curBody,
            curBody.length,
            msg.expr,
            msg.valueType ?? 'string',
            Boolean(msg.useList),
          );
          handle.insertDynamicVar(inserted);
          const updatedBody = handle.getAssistSnapshot?.().body;
          ch.postAck({
            kind: 'dynamic',
            sid: msg.sid,
            reqId: msg.reqId,
            ok: true,
            body: updatedBody,
            count: 1,
          });
          return;
        }
        if (msg.action === 'replace' && typeof msg.nextText === 'string') {
          if (!rwEditorOpen || !handle?.replaceBodyText) {
            ch.postAck({ kind: 'dynamic', sid: msg.sid, reqId: msg.reqId, ok: false });
            return;
          }
          handle.replaceBodyText(msg.nextText);
          const updatedBody = handle.getAssistSnapshot?.().body;
          ch.postAck({
            kind: 'dynamic',
            sid: msg.sid,
            reqId: msg.reqId,
            ok: true,
            body: updatedBody,
            count: msg.count ?? 1,
          });
        }
      }
    });

    return () => {
      unsubBus();
      unsubAssist();
    };
  });

  function handleScriptInsertCode(code: string): void {
    const handle = scEditorHandle();
    if (bus.scriptEditor.open && handle?.insertCode) {
      handle.insertCode(code);
      closeScriptTemplates();
      return;
    }
    closeScriptTemplates();
    openScriptEditor('', code);
  }

  function mapRuleTypeToEditorType(raw?: string): RewriteType {
    const k = String(raw || '').trim().toLowerCase();
    if (k === 'replacerequest' || k === 'replace-req') return 'replace-req';
    if (k === 'redirect') return 'redirect';
    if (k === 'modifyrequest' || k === 'modify-req') return 'modify-req';
    if (k === 'modifyresponse' || k === 'modify-resp') return 'modify-resp';
    return 'replace-resp';
  }
</script>

{#if RewriteListComp}
  <RewriteListComp
    bind:open={rwListOpen}
    mode="modal"
    prefill={bus.rewriteList.prefill}
    refreshKey={bus.rewriteList.refreshKey}
    onClose={() => closeRewriteList()}
    onNew={(folder?: string, prefill?: unknown) => {
      openRewritePicker({
        folder: folder ?? '',
        prefill: (prefill as typeof bus.rewriteList.prefill) ?? null,
      });
    }}
    onEdit={(rule: RewriteRule) => {
      openRewriteEditor({
        ruleId: rule.id,
        initialType: mapRuleTypeToEditorType(rule.type),
        initialRule: rule,
      });
    }}
    onPopout={() => {
      void shellOpen.rewrite({ onUnavailable: () => popoutWarn(t('rule.label.rewrite')) });
    }}
  />
{/if}

{#if RewritePickerComp}
  <RewritePickerComp
    bind:open={rwPickerOpen}
    mode="modal"
    onPick={(picked: RewriteType) => {
      const folder = bus.rewritePicker.folder;
      const prefill = bus.rewritePicker.prefill;
      closeRewritePicker();
      openRewriteEditor({
        initialType: picked,
        prefill: prefill
          ? { ...prefill, folder: prefill.folder ?? folder, type: picked }
          : folder
            ? { folder, type: picked }
            : { type: picked },
      });
    }}
    onClose={() => closeRewritePicker()}
  />
{/if}

{#if RewriteEditorComp}
  <RewriteEditorComp
    bind:this={rwEditorRef}
    bind:open={rwEditorOpen}
    mode="modal"
    ruleId={bus.rewriteEditor.ruleId}
    initialType={bus.rewriteEditor.initialType}
    initialRule={bus.rewriteEditor.initialRule}
    prefill={bus.rewriteEditor.prefill}
    folders={bus.rewriteEditor.folders}
    onSaved={() => {
      bumpRewriteList();
    }}
    onClose={() => closeRewriteEditor()}
    onRepickType={(folder: string) => {
      closeRewriteEditor();
      openRewritePicker({ folder });
    }}
    onPopout={() => {
      const id = bus.rewriteEditor.ruleId ?? undefined;
      void shellOpen.rewriteEdit(id, {
        onUnavailable: () => popoutWarn(t('rule.label.rewrite')),
      });
    }}
    onOpenModifyAssist={handleOpenModifyAssist}
    onOpenDynamicAssist={handleOpenDynamicAssist}
  />
{/if}

{#if ModifyAssistComp}
  <ModifyAssistComp
    bind:open={maOpen}
    mode="modal"
    target={bus.modifyAssist.target}
    sessionId={bus.modifyAssist.sessionId || maSessionId}
    ruleName={bus.modifyAssist.ruleName}
    ruleUrl={bus.modifyAssist.ruleUrl}
    ruleMethod={bus.modifyAssist.ruleMethod}
    wildcard={bus.modifyAssist.wildcard}
    initialOps={bus.modifyAssist.initialOps}
    onPushOp={(op: AssistModifyOpPayload) => {
      rwEditorHandle()?.pushModifyOp?.(mapAssistOpToModifyOp(op));
    }}
    onPopout={handlePopoutModifyAssist}
    onClose={() => closeModifyAssist()}
  />
{/if}

{#if DynamicAssistComp}
  <DynamicAssistComp
    bind:open={daOpen}
    mode="modal"
    sessionId={bus.dynamicAssist.sessionId || daSessionId}
    reType={bus.dynamicAssist.reType}
    ruleName={bus.dynamicAssist.ruleName}
    ruleUrl={bus.dynamicAssist.ruleUrl}
    ruleMethod={bus.dynamicAssist.ruleMethod}
    wildcard={bus.dynamicAssist.wildcard}
    bodyText={bus.dynamicAssist.bodyText}
    onInsertVar={(expr: string) => {
      rwEditorHandle()?.insertDynamicVar?.(expr);
    }}
    onReplaceBody={(nextBody: string) => {
      rwEditorHandle()?.replaceBodyText?.(nextBody);
    }}
    onPopout={handlePopoutDynamicAssist}
    onClose={() => closeDynamicAssist()}
  />
{/if}

{#if MirrorListComp}
  <MirrorListComp
    bind:open={mrListOpen}
    mode="modal"
    prefill={bus.mirrorList.prefill}
    onClose={() => closeMirrorList()}
  />
{/if}

{#if MirrorEditorComp}
  <MirrorEditorComp
    bind:open={mrEditorOpen}
    rule={bus.mirrorEditor.rule}
    folders={bus.mirrorEditor.folders}
    defaultFolder={bus.mirrorEditor.defaultFolder}
    initialFilter={bus.mirrorEditor.initialFilter}
    onSaved={() => {
      closeMirrorEditor();
    }}
    onClose={() => closeMirrorEditor()}
  />
{/if}

{#if GatewayListComp}
  <GatewayListComp
    bind:open={gwListOpen}
    mode="modal"
    prefill={bus.gatewayList.prefill}
    onClose={() => closeGatewayList()}
  />
{/if}

{#if GatewayEditorComp && bus.gatewayEditor.onSave}
  <GatewayEditorComp
    bind:open={gwEditorOpen}
    entry={bus.gatewayEditor.entry}
    isNew={bus.gatewayEditor.isNew}
    folders={bus.gatewayEditor.folders}
    defaultFolder={bus.gatewayEditor.defaultFolder}
    onSave={bus.gatewayEditor.onSave}
    onDelete={bus.gatewayEditor.onDelete}
    onClose={() => closeGatewayEditor()}
  />
{/if}

{#if GatewayTargetPickComp && bus.gatewayTargetPick.onSelect}
  <GatewayTargetPickComp
    bind:open={gwPickOpen}
    candidates={bus.gatewayTargetPick.candidates}
    folders={bus.gatewayTargetPick.folders}
    targetLabel={bus.gatewayTargetPick.targetLabel}
    onSelect={(choice: unknown) => {
      bus.gatewayTargetPick.onSelect?.(choice as Parameters<NonNullable<typeof bus.gatewayTargetPick.onSelect>>[0]);
      closeGatewayTargetPick();
    }}
  />
{/if}

{#if BreakpointListComp}
  <BreakpointListComp
    bind:open={bpListOpen}
    mode="modal"
    prefill={bus.breakpointList.prefill}
    onClose={() => closeBreakpointList()}
    onPopout={() => {
      void shellOpen.breakpoint({
        onUnavailable: () => popoutWarn(t('rule.label.breakpoint')),
      });
    }}
    onOpenEditor={(id: string, item?: unknown) => {
      openBreakpointEditor({
        ruleId: id,
        initialItem: (item as typeof bus.breakpointEditor.initialItem) ?? null,
      });
    }}
  />
{/if}

{#if BreakpointEditorComp}
  <BreakpointEditorComp
    bind:open={bpEditorOpen}
    mode="modal"
    ruleId={bus.breakpointEditor.ruleId}
    initialItem={bus.breakpointEditor.initialItem}
    presetFolder={bus.breakpointEditor.presetFolder}
    onSaved={() => {
      closeBreakpointEditor();
    }}
    onClose={() => closeBreakpointEditor()}
    onPopout={(id: string) => {
      void shellOpen.breakpointEdit(id || undefined, {
        onUnavailable: () => popoutWarn(t('rule.label.breakpoint')),
      });
    }}
  />
{/if}

{#if BreakpointExecComp}
  <BreakpointExecComp
    bind:open={bpExecOpen}
    mode="modal"
    phase={bus.breakpointExec.phase}
    onClose={() => closeBreakpointExec()}
    onPopout={() => {
      const fn =
        bus.breakpointExec.phase === 'response'
          ? shellOpen.breakpointResp
          : shellOpen.breakpointExec;
      void fn({ onUnavailable: () => popoutWarn(t('rule.label.breakpoint')) });
    }}
  />
{/if}

{#if ScriptListComp}
  <ScriptListComp
    bind:open={scListOpen}
    mode="modal"
    refreshKey={bus.scriptList.refreshKey}
    prefill={bus.scriptList.prefill}
    onClose={() => closeScriptList()}
    onPopout={() => {
      void shellOpen.script({ onUnavailable: () => popoutWarn(t('rule.label.script')) });
    }}
    onEditScript={(ruleId: string) => {
      openScriptEditor(ruleId);
    }}
    onOpenTemplates={() => {
      openScriptTemplates();
    }}
    onOpenEnv={() => {
      openScriptEnv();
    }}
  />
{/if}

{#if ScriptEditorComp}
  <ScriptEditorComp
    bind:this={scEditorRef}
    bind:open={scEditorOpen}
    mode="modal"
    ruleId={bus.scriptEditor.ruleId}
    initialCode={bus.scriptEditor.initialCode}
    onClose={() => closeScriptEditor()}
    onPopout={() => {
      if (bus.scriptEditor.ruleId) {
        writeEditTarget(bus.scriptEditor.ruleId);
      }
      void shellOpen.scriptEdit({ onUnavailable: () => popoutWarn(t('rule.label.script')) });
    }}
    onSaved={() => {
      bumpScriptList();
    }}
    onOpenTemplates={() => {
      openScriptTemplates();
    }}
  />
{/if}

{#if ScriptTemplatesComp}
  <ScriptTemplatesComp
    bind:open={scTplOpen}
    mode="modal"
    onClose={() => closeScriptTemplates()}
    onPopout={() => {
      void shellOpen.scriptTpl({ onUnavailable: () => popoutWarn(t('rule.label.script')) });
    }}
    onInsertCode={handleScriptInsertCode}
    onRuleCreated={(ruleId: string) => {
      bumpScriptList();
      closeScriptTemplates();
      openScriptEditor(ruleId);
    }}
  />
{/if}

{#if ScriptEnvComp}
  <ScriptEnvComp
    bind:open={scEnvOpen}
    mode="modal"
    onClose={() => closeScriptEnv()}
  />
{/if}
