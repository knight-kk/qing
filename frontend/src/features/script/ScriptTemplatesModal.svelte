<script lang="ts">
  import { untrack } from 'svelte';
  import type { Extension } from '@codemirror/state';
  import { t } from '../../lib/i18n.svelte';
  import { shellOpen } from '../../lib/shell';
  import { confirmDialog, nameDialog } from '../../lib/ui/dialog-service';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast } from '../../lib/ui/toast';
  import { RuleCodeEditor, SegmentedControl } from '../rules';
  import {
    createPythonIntellisense,
    type DiagStats,
    type PythonIntellisenseHandle,
  } from './python-intellisense';
  import {
    BUILTIN_SCRIPT_TEMPLATES,
    bumpScriptSync,
    defaultPythonScriptCode,
    generateScriptId,
    generateTemplateId,
    getInterceptors,
    getScriptTemplates,
    nowTimestamp,
    putInterceptors,
    saveScriptFile,
    saveScriptTemplates,
    writeEditTarget,
    writeTemplateInsert,
    type BuiltinScriptTemplate,
    type ExtRule,
    type ScriptTemplate,
  } from './script-api';
  import './script.css';

  interface Props {
    open?: boolean;
    mode?: 'modal' | 'window';
    testId?: string;
    onClose?: () => void;
    onPopout?: () => void;
    onInsertCode?: (code: string) => void;
    onRuleCreated?: (ruleId: string) => void;
  }

  let {
    open = $bindable(false),
    mode = 'modal',
    testId = 'script-templates-modal',
    onClose,
    onPopout,
    onInsertCode,
    onRuleCreated,
  }: Props = $props();

  let activeTab = $state<'mine' | 'repo'>('mine');
  let items = $state<ScriptTemplate[]>([]);
  let selectedId = $state<string | null>(null);
  let builtinId = $state<string>(BUILTIN_SCRIPT_TEMPLATES[0].id);
  let draftCode = $state('');
  let dirty = $state(false);
  let loadError = $state('');
  let diagStats = $state<DiagStats | null>(null);
  let intelExtensions = $state<Extension[]>([]);
  let intelHandle: PythonIntellisenseHandle | null = null;

  const selectedMine = $derived(
    items.find((it) => it.id === selectedId) ?? items[0] ?? null,
  );
  const selectedBuiltin = $derived<BuiltinScriptTemplate>(
    BUILTIN_SCRIPT_TEMPLATES.find((b) => b.id === builtinId) ?? BUILTIN_SCRIPT_TEMPLATES[0],
  );
  const isMineEditable = $derived(activeTab === 'mine' && selectedMine !== null);
  const currentCode = $derived(
    activeTab === 'mine' ? draftCode : selectedBuiltin.code,
  );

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

  const tabOptions = $derived([
    { value: 'mine', label: t('sc.my_tpl'), testId: `${testId}-tab-mine` },
    { value: 'repo', label: t('sc.builtin_tpl'), testId: `${testId}-tab-builtin` },
  ]);

  function syncDraftFromSelection(): void {
    if (activeTab === 'mine') {
      draftCode = selectedMine?.code ?? '';
    }
    dirty = false;
  }

  async function loadTemplates(): Promise<void> {
    loadError = '';
    try {
      const res = await getScriptTemplates();
      items = Array.isArray(res?.items) ? res.items : [];
      if (items.length > 0 && !items.some((x) => x.id === selectedId)) {
        selectedId = items[0].id;
      } else if (items.length === 0) {
        selectedId = null;
      }
      syncDraftFromSelection();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      loadError = t('sc.read_tpl_fail', { msg });
    }
  }

  $effect(() => {
    if (mode !== 'window' && !open) return;
    void loadTemplates();
  });

  $effect(() => {
    if (mode !== 'window' && !open) return;
    let cancelled = false;
    void createPythonIntellisense({
      readOnly: untrack(() => !isMineEditable),
      getPhase: () => '',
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
        /* fallback: editor still works without intellisense */
      });

    return () => {
      cancelled = true;
      intelHandle?.destroy();
      intelHandle = null;
      intelExtensions = [];
    };
  });

  $effect(() => {
    intelHandle?.setReadOnly(!isMineEditable);
  });

  function selectTab(next: string): void {
    if (next !== 'mine' && next !== 'repo') return;
    activeTab = next;
    syncDraftFromSelection();
  }

  function selectMineItem(item: ScriptTemplate): void {
    selectedId = item.id;
    draftCode = item.code || '';
    dirty = false;
  }

  function selectBuiltinItem(item: BuiltinScriptTemplate): void {
    builtinId = item.id;
    dirty = false;
  }

  async function handleSaveCurrent(): Promise<void> {
    if (!isMineEditable || !selectedMine) return;
    const nextItems = items.map((it) =>
      it.id === selectedMine.id
        ? { ...it, code: draftCode, updated: nowTimestamp() }
        : it,
    );
    try {
      await saveScriptTemplates(nextItems);
      items = nextItems;
      dirty = false;
      toast(t('sc.tpl_saved'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('common.save_failed', { msg }));
    }
  }

  async function handleNewTemplate(): Promise<void> {
    const name = await nameDialog({
      title: t('sc.new_tpl'),
      label: t('sc.name_req'),
      initialValue: t('rl.unnamed'),
    });
    if (!name) return;
    const baseCode = activeTab === 'mine' && selectedMine ? draftCode : selectedBuiltin.code;
    const created: ScriptTemplate = {
      id: generateTemplateId(),
      name,
      code: baseCode || defaultPythonScriptCode(),
      updated: nowTimestamp(),
    };
    const nextItems = [created, ...items];
    try {
      await saveScriptTemplates(nextItems);
      items = nextItems;
      activeTab = 'mine';
      selectedId = created.id;
      draftCode = created.code;
      dirty = false;
      toast(t('sc.tpl_created'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('common.save_failed', { msg }));
    }
  }

  async function handleRenameTemplate(): Promise<void> {
    if (!isMineEditable || !selectedMine) return;
    const name = await nameDialog({
      title: t('sc.tpl_rename'),
      label: t('sc.name_req'),
      initialValue: selectedMine.name,
    });
    if (!name) return;
    const nextItems = items.map((it) =>
      it.id === selectedMine.id
        ? { ...it, name, updated: nowTimestamp() }
        : it,
    );
    try {
      await saveScriptTemplates(nextItems);
      items = nextItems;
      toast(t('sc.tpl_renamed'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('common.save_failed', { msg }));
    }
  }

  async function handleDeleteTemplate(): Promise<void> {
    if (!isMineEditable || !selectedMine) return;
    const ok = await confirmDialog({
      text: t('sc.tpl_del_confirm', { name: selectedMine.name }),
      okVariant: 'danger',
    });
    if (!ok) return;
    const nextItems = items.filter((it) => it.id !== selectedMine.id);
    try {
      await saveScriptTemplates(nextItems);
      items = nextItems;
      selectedId = nextItems[0]?.id ?? null;
      syncDraftFromSelection();
      toast(t('sc.tpl_deleted'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('sc.del_fail', { msg }));
    }
  }

  async function handleCopyToMine(): Promise<void> {
    const srcName = activeTab === 'repo' ? t(selectedBuiltin.nameKey) : (selectedMine?.name ?? t('rl.unnamed'));
    const srcCode = activeTab === 'mine' && dirty ? draftCode : currentCode;
    const copy: ScriptTemplate = {
      id: generateTemplateId(),
      name: `${srcName}${t('sc.copy_suffix_dash')}`,
      code: srcCode,
      updated: nowTimestamp(),
    };
    const nextItems = [copy, ...items];
    try {
      await saveScriptTemplates(nextItems);
      items = nextItems;
      activeTab = 'mine';
      selectedId = copy.id;
      draftCode = copy.code;
      dirty = false;
      toast(t('sc.copied_to_mine'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('common.save_failed', { msg }));
    }
  }

  function handleInsertIntoEditor(): void {
    const code = activeTab === 'mine' && dirty ? draftCode : currentCode;
    if (onInsertCode) {
      onInsertCode(code);
      toast(t('sc.inserted_to_ed'));
      return;
    }
    writeTemplateInsert(code);
    try {
      window.opener?.focus();
    } catch {
      /* ignore */
    }
    toast(t('sc.inserted_to_ed'));
  }

  async function handleCreateRuleFromTemplate(): Promise<void> {
    const ruleId = generateScriptId();
    const ruleName =
      activeTab === 'repo'
        ? t(selectedBuiltin.nameKey)
        : (selectedMine?.name || t('rl.unnamed'));
    const code = activeTab === 'mine' && dirty ? draftCode : currentCode;
    const fileName = `${ruleId}.py`;
    const rule: ExtRule = {
      id: ruleId,
      kind: 'script',
      enabled: false,
      name: ruleName,
      method: 'ANY',
      url: '',
      filter: '',
      script: `scripts/${fileName}`,
      runtime: 'python',
      phase: 'both',
      folder: '',
    };
    try {
      await saveScriptFile(fileName, code);
      const cur = await getInterceptors();
      const freshScripts = (cur?.rules ?? []).filter((r) => r.kind === 'script' && r.id !== ruleId);
      await putInterceptors({ rulesKind: 'script', rules: [rule, ...freshScripts] });
      bumpScriptSync();
      if (onRuleCreated) {
        onRuleCreated(ruleId);
        return;
      }
      writeEditTarget(ruleId);
      await shellOpen.scriptEdit({
        onUnavailable: () => toast(t('sc.desktop_only_ed')),
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('sc.new_fail', { msg }));
    }
  }

  function handleKeydown(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
      if (isMineEditable) {
        e.preventDefault();
        void handleSaveCurrent();
      }
    }
  }
</script>

{#snippet tplContent()}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="qs-tpl-shell" data-testid={`${testId}-shell`} onkeydown={handleKeydown}>
    <aside class="qs-tpl-left">
      <div class="qs-tpl-tabs">
        <SegmentedControl
          options={tabOptions}
          value={activeTab}
          ariaLabel={t('sc.tpl_btn_tip')}
          testId={`${testId}-tabs`}
          onChange={selectTab}
        />
      </div>

      <div class="qs-tpl-list" data-testid={`${testId}-list`}>
        {#if loadError}
          <div class="qs-log-empty">{loadError}</div>
        {:else if activeTab === 'mine'}
          {#if items.length === 0}
            <div class="qs-log-empty" data-testid={`${testId}-empty`}>{t('sc.tpl_empty')}</div>
          {:else}
            {#each items as item (item.id)}
              <button
                type="button"
                class="qs-tpl-item"
                class:active={selectedMine?.id === item.id}
                data-testid={`${testId}-item-${item.id}`}
                onclick={() => selectMineItem(item)}
              >
                <b>{item.name}</b>
                <small>{item.updated || ''}</small>
              </button>
            {/each}
          {/if}
        {:else}
          {#each BUILTIN_SCRIPT_TEMPLATES as tpl (tpl.id)}
            <button
              type="button"
              class="qs-tpl-item"
              class:active={selectedBuiltin.id === tpl.id}
              data-testid={`${testId}-builtin-${tpl.id}`}
              onclick={() => selectBuiltinItem(tpl)}
            >
              <b>{t(tpl.nameKey)}</b>
              <small>{tpl.author}</small>
            </button>
          {/each}
        {/if}
      </div>

      <div class="qs-tpl-foot">
        <button
          type="button"
          class="rm-btn qs-btn-sm"
          data-testid={`${testId}-new-btn`}
          onclick={() => void handleNewTemplate()}
        >
          {t('sc.new_plus')}
        </button>
        <span class="qs-sp"></span>
        <button
          type="button"
          class="rm-btn qs-btn-sm"
          data-testid={`${testId}-refresh-btn`}
          onclick={() => void loadTemplates()}
        >
          {t('dp.refresh')}
        </button>
      </div>
    </aside>

    <section class="qs-tpl-right">
      <div class="qs-tpl-status">
        <span class="qs-py-badge">Python 3</span>
        {#if isMineEditable && dirty}
          <span class="qs-saved-ind">
            <span class="qs-saved-dot dirty"></span>
            <span>{t('sc.tpl_unsaved')}</span>
          </span>
        {:else}
          <span>{activeTab === 'mine' ? t('sc.local_tpl') : t('sc.builtin_tpl_ro')}</span>
        {/if}

        <div class="qs-tools">
          {#if isMineEditable}
            <button
              type="button"
              class="rm-btn qs-btn-sm rm-btn-primary"
              data-testid={`${testId}-save-btn`}
              onclick={() => void handleSaveCurrent()}
            >
              <Icon name="ic_action_save" />
              <span>{t('sc.tpl_save')}</span>
            </button>
            <button
              type="button"
              class="rm-btn rm-btn-icon qs-btn-sm"
              aria-label={t('sc.tpl_rename')}
              data-tip={t('sc.tpl_rename')}
              data-testid={`${testId}-rename-btn`}
              onclick={() => void handleRenameTemplate()}
            >
              <Icon name="ui_edit" />
            </button>
            <button
              type="button"
              class="rm-btn rm-btn-icon qs-btn-sm"
              aria-label={t('sc.tpl_delete')}
              data-tip={t('sc.tpl_delete')}
              data-testid={`${testId}-delete-btn`}
              onclick={() => void handleDeleteTemplate()}
            >
              <Icon name="ic_action_delete" />
            </button>
          {/if}
          <button
            type="button"
            class="rm-btn qs-btn-sm"
            data-tip={t('sc.copy_to_mine')}
            data-testid={`${testId}-copy-btn`}
            onclick={() => void handleCopyToMine()}
          >
            <Icon name="ic_action_copy" />
            <span>{t('sc.copy_to_mine')}</span>
          </button>
          <button
            type="button"
            class="rm-btn qs-btn-sm"
            data-tip={t('sc.insert_to_ed')}
            data-testid={`${testId}-insert-btn`}
            onclick={handleInsertIntoEditor}
          >
            <Icon name="ic_action_import" />
            <span>{t('sc.insert_to_ed')}</span>
          </button>
          <button
            type="button"
            class="rm-btn qs-btn-sm rm-btn-primary"
            data-tip={t('mr.new_script')}
            data-testid={`${testId}-create-rule-btn`}
            onclick={() => void handleCreateRuleFromTemplate()}
          >
            <Icon name="ic_action_add" />
            <span>{t('mr.new_script')}</span>
          </button>
        </div>
      </div>

      <div class="qs-tpl-code">
        {#if activeTab === 'mine' && !selectedMine}
          <div class="qs-msg-empty">{t('sc.tpl_empty')}</div>
        {:else}
          <RuleCodeEditor
            value={currentCode}
            lang="python"
            readOnly={!isMineEditable}
            wordWrap={false}
            highlightVars={false}
            showToolbar={false}
            showFooter={false}
            extraExtensions={intelExtensions}
            testId={`${testId}-editor`}
            onChange={(next) => {
              if (!isMineEditable) return;
              draftCode = next;
              dirty = true;
            }}
          />
        {/if}
      </div>

      <div class="qs-ed-foot">
        <span class="qs-sp"></span>
        {#if isMineEditable && diagStats}
          <button
            id="qsTplDiagBadge"
            type="button"
            class={`qs-diag-badge ${diagTone}`}
            data-tip={t('sc.intel_badge_tip')}
            data-testid={`${testId}-diag-badge`}
            onclick={() => intelHandle?.nextDiagnostic()}
          >
            {diagText}
          </button>
        {/if}
      </div>
    </section>
  </div>
{/snippet}

{#if mode === 'window'}
  {@render tplContent()}
{:else}
  <ModalShell
    bind:open
    tier="rich"
    title={t('sc.win_tpl')}
    width="1140px"
    height="760px"
    maxWidth="96vw"
    maxHeight="94vh"
    {dirty}
    {testId}
    {onPopout}
    onClose={() => onClose?.()}
  >
    {@render tplContent()}
  </ModalShell>
{/if}
