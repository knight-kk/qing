<script lang="ts">
  // ============================================================
  // Standalone Child Window Host for all 13 M2 Rule Routes
  // Served at app/rules.html:
  //   /rewrite, /rewriteedit, /modassist, /dynassist,
  //   /mirror, /gateway,
  //   /breakpoint, /bpedit, /bpexec, /bpresp,
  //   /script, /scriptedit, /scripttpl
  // ============================================================
  import type { Component } from 'svelte';
  import { t } from '../../lib/i18n.svelte';
  import { shellOpen, shellWindow } from '../../lib/shell';
  import ChildTitleBar from '../../lib/ui/ChildTitleBar.svelte';
  import DialogHost from '../../lib/ui/DialogHost.svelte';
  import {
    generateAssistSessionId,
    getSharedAssistChannel,
  } from '../../features/rewrite/assist-channel';
  import type {
    DynamicAssistContext,
    ModifyAssistContext,
  } from '../../features/rewrite/rewrite-types';
  import { SCRIPT_EDIT_TS_KEY, writeTemplateInsert } from '../../features/script/script-api';

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type AnyComp = Component<any>;

  const pathname =
    typeof window !== 'undefined' ? window.location.pathname.replace(/\/+$/, '') || '/rewrite' : '/rewrite';
  const params =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
  const queryId = params.get('id') ?? '';

  function resolveTitleKey(path: string): Parameters<typeof t>[0] {
    switch (path) {
      case '/rewrite':
        return 'win.title.rewritewin';
      case '/rewriteedit':
        return 'win.title.rewriteeditwin';
      case '/modassist':
        return 'win.title.modassistwin';
      case '/dynassist':
        return 'win.title.dynassistwin';
      case '/mirror':
        return 'win.title.mirrorwin';
      case '/gateway':
        return 'win.title.gatewaywin';
      case '/breakpoint':
        return 'win.title.bpwin';
      case '/bpedit':
        return 'win.title.bpeditwin';
      case '/bpexec':
        return 'be.win_title_req';
      case '/bpresp':
        return 'be.win_title_resp';
      case '/script':
        return 'win.title.scriptwin';
      case '/scriptedit':
        return 'win.title.scripteditwin';
      case '/scripttpl':
        return 'win.title.scripttplwin';
      default:
        return 'win.title.rewritewin';
    }
  }

  let ViewComp = $state<AnyComp | null>(null);
  let titleText = $derived(t(resolveTitleKey(pathname)));

  let assistSid = $state('');
  let assistTarget = $state<'req' | 'resp'>('resp');
  let assistReType = $state<'replaceRequest' | 'replaceResponse'>('replaceResponse');
  let assistRuleName = $state('');
  let assistRuleUrl = $state('');
  let assistRuleMethod = $state('');
  let assistWildcard = $state(true);
  let assistOps = $state<unknown[]>([]);
  let assistBody = $state('');
  let scriptEditId = $state(readStoredId('qing.script.edit'));

  function handleStandaloneModifyAssist(ctx: ModifyAssistContext): void {
    const sid = generateAssistSessionId('ma');
    getSharedAssistChannel().pushModifyCtx({
      sid,
      reType: ctx.target === 'req' ? 'modifyRequest' : 'modifyResponse',
      ruleName: ctx.ruleName,
      ruleUrl: ctx.ruleUrl,
      ruleMethod: ctx.ruleMethod,
      wildcard: ctx.wildcard,
      preferredFlowId: ctx.preferredFlowId,
      mods: ctx.ops.map((op) => ({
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
      })),
    });
    void shellOpen.modifyAssist();
  }

  function handleStandaloneDynamicAssist(ctx: DynamicAssistContext): void {
    const sid = generateAssistSessionId('da');
    getSharedAssistChannel().pushDynamicCtx({
      sid,
      reType: ctx.target === 'req' ? 'replaceRequest' : 'replaceResponse',
      ruleName: ctx.ruleName,
      ruleUrl: ctx.ruleUrl,
      ruleMethod: ctx.ruleMethod,
      wildcard: ctx.wildcard,
      preferredFlowId: ctx.preferredFlowId,
      body: ctx.bodyText,
    });
    void shellOpen.dynamicAssist();
  }

  $effect(() => {
    if (pathname !== '/scriptedit') return;
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === SCRIPT_EDIT_TS_KEY || ev.key === 'qing.script.edit') {
        scriptEditId = readStoredId('qing.script.edit');
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  });

  $effect(() => {
    document.title = `${titleText} — qing`;
  });

  function readStoredId(key: string): string {
    if (queryId) return queryId;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return '';
      if (raw.startsWith('{')) {
        const parsed = JSON.parse(raw) as { id?: string; ruleId?: string };
        return String(parsed.ruleId || parsed.id || '');
      }
      return raw;
    } catch {
      return '';
    }
  }

  function closeWindow(): void {
    void shellWindow.close().then((ok) => {
      if (!ok && typeof window !== 'undefined') window.close();
    });
  }

  $effect(() => {
    let active = true;
    const loadRoute = async (): Promise<void> => {
      let mod: { default: AnyComp } | null = null;
      switch (pathname) {
        case '/rewrite':
          mod = await import('../../features/rewrite/RewriteListModal.svelte');
          break;
        case '/rewriteedit':
          mod = await import('../../features/rewrite/RewriteEditorModal.svelte');
          break;
        case '/modassist': {
          const ctx = getSharedAssistChannel().readStoredCtx('modify');
          if (ctx) {
            assistSid = ctx.sid;
            assistTarget = ctx.reType === 'modifyRequest' ? 'req' : 'resp';
            assistRuleName = ctx.ruleName ?? '';
            assistRuleUrl = ctx.ruleUrl ?? '';
            assistRuleMethod = ctx.ruleMethod ?? '';
            assistWildcard = ctx.wildcard !== false;
            assistOps = Array.isArray(ctx.mods) ? ctx.mods : [];
          }
          mod = await import('../../features/rewrite/ModifyAssistModal.svelte');
          break;
        }
        case '/dynassist': {
          const ctx = getSharedAssistChannel().readStoredCtx('dynamic');
          if (ctx) {
            assistSid = ctx.sid;
            assistReType = ctx.reType;
            assistRuleName = ctx.ruleName ?? '';
            assistRuleUrl = ctx.ruleUrl ?? '';
            assistRuleMethod = ctx.ruleMethod ?? '';
            assistWildcard = ctx.wildcard !== false;
            assistBody = ctx.body ?? '';
          }
          mod = await import('../../features/rewrite/DynamicAssistModal.svelte');
          break;
        }
        case '/mirror':
          mod = await import('../../features/mirror/MirrorListModal.svelte');
          break;
        case '/gateway':
          mod = await import('../../features/gateway/GatewayListModal.svelte');
          break;
        case '/breakpoint':
          mod = await import('../../features/breakpoint/BreakpointListModal.svelte');
          break;
        case '/bpedit':
          mod = await import('../../features/breakpoint/BreakpointEditorModal.svelte');
          break;
        case '/bpexec':
        case '/bpresp':
          mod = await import('../../features/breakpoint/BreakpointExecModal.svelte');
          break;
        case '/script':
          mod = await import('../../features/script/ScriptListModal.svelte');
          break;
        case '/scriptedit':
          mod = await import('../../features/script/ScriptEditorModal.svelte');
          break;
        case '/scripttpl':
          mod = await import('../../features/script/ScriptTemplatesModal.svelte');
          break;
        default:
          mod = await import('../../features/rewrite/RewriteListModal.svelte');
          break;
      }
      if (active && mod) ViewComp = mod.default;
    };
    void loadRoute();
    return () => {
      active = false;
    };
  });
</script>

<div class="rules-win-shell" data-testid="rules-standalone-shell" data-route={pathname}>
  <ChildTitleBar title={titleText} />
  <main class="rules-win-body">
    {#if ViewComp}
      {#if pathname === '/rewrite'}
        <ViewComp
          mode="window"
          open={true}
          onClose={closeWindow}
          onNew={() => void shellOpen.rewriteEdit()}
          onEdit={(rule: { id?: string }) => void shellOpen.rewriteEdit(rule.id)}
        />
      {:else if pathname === '/rewriteedit'}
        <ViewComp
          mode="window"
          open={true}
          ruleId={readStoredId('qing.rw.edit') || null}
          onClose={closeWindow}
          onOpenModifyAssist={handleStandaloneModifyAssist}
          onOpenDynamicAssist={handleStandaloneDynamicAssist}
        />
      {:else if pathname === '/modassist'}
        <ViewComp
          mode="window"
          open={true}
          target={assistTarget}
          sessionId={assistSid}
          ruleName={assistRuleName}
          ruleUrl={assistRuleUrl}
          ruleMethod={assistRuleMethod}
          wildcard={assistWildcard}
          initialOps={assistOps}
          onClose={closeWindow}
        />
      {:else if pathname === '/dynassist'}
        <ViewComp
          mode="window"
          open={true}
          sessionId={assistSid}
          reType={assistReType}
          ruleName={assistRuleName}
          ruleUrl={assistRuleUrl}
          ruleMethod={assistRuleMethod}
          wildcard={assistWildcard}
          bodyText={assistBody}
          onClose={closeWindow}
        />
      {:else if pathname === '/mirror' || pathname === '/gateway' || pathname === '/breakpoint'}
        <ViewComp mode="window" open={true} onClose={closeWindow} />
      {:else if pathname === '/bpedit'}
        <ViewComp
          mode="window"
          open={true}
          ruleId={readStoredId('qing.bp.edit')}
          onClose={closeWindow}
        />
      {:else if pathname === '/bpexec'}
        <ViewComp mode="window" open={true} phase="request" onClose={closeWindow} />
      {:else if pathname === '/bpresp'}
        <ViewComp mode="window" open={true} phase="response" onClose={closeWindow} />
      {:else if pathname === '/script'}
        <ViewComp
          mode="window"
          open={true}
          onClose={closeWindow}
          onEditScript={(id: string) => {
            try {
              localStorage.setItem('qing.script.edit', id);
              localStorage.setItem('qing.script.edit.ts', String(Date.now()));
            } catch {
              /* ignore */
            }
            void shellOpen.scriptEdit();
          }}
          onOpenTemplates={() => void shellOpen.scriptTpl()}
        />
      {:else if pathname === '/scriptedit'}
        <ViewComp
          mode="window"
          open={true}
          ruleId={scriptEditId}
          onClose={closeWindow}
          onOpenTemplates={() => void shellOpen.scriptTpl()}
        />
      {:else if pathname === '/scripttpl'}
        <ViewComp
          mode="window"
          open={true}
          onClose={closeWindow}
          onInsertCode={(code: string) => writeTemplateInsert(code)}
        />
      {:else}
        <ViewComp mode="window" open={true} onClose={closeWindow} />
      {/if}
    {/if}
  </main>
  <DialogHost />
</div>

<style>
  .rules-win-shell {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100vh;
    min-height: 0;
    background: var(--wb-background);
    color: var(--wb-on-background);
    overflow: hidden;
  }

  .rules-win-body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
</style>
