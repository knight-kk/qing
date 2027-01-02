<script lang="ts">
  import type { FlowSummary } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import { downloadFile } from '../../lib/save';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import Qsel, { type QselOption } from '../../lib/ui/Qsel.svelte';
  import { CODEGEN_TARGETS, generateCode, getCodegenExt } from './flow-codegen';

  const CG_TARGET_KEY = 'qing.cg.target';

  interface Props {
    open?: boolean;
    flow: FlowSummary | null;
  }

  let { open = $bindable(false), flow }: Props = $props();

  function loadInitialTarget(): string {
    try {
      const saved = localStorage.getItem(CG_TARGET_KEY) || '';
      if (saved && CODEGEN_TARGETS.some((x) => x.id === saved)) return saved;
    } catch {
      /* ignore */
    }
    return 'shell-curl';
  }

  let targetId = $state(loadInitialTarget());

  const targetOptions: QselOption[] = CODEGEN_TARGETS.map((c) => ({
    value: c.id,
    text: c.label,
  }));

  let codeText = $derived(flow ? generateCode(flow, targetId) : '');
  let lines = $derived(codeText ? codeText.split('\n') : []);

  function handleTargetChange(next: string): void {
    targetId = next;
    try {
      localStorage.setItem(CG_TARGET_KEY, next);
    } catch {
      /* ignore */
    }
  }

  function handleCopy(): void {
    copyText(codeText, t('common.copied'));
  }

  async function handleSave(): Promise<void> {
    if (!codeText) return;
    const ext = getCodegenExt(targetId);
    const idPart = flow?.id ? `_${flow.id}` : '';
    const fname = `request${idPart}.${ext}`;
    await downloadFile(fname, new Blob([codeText], { type: 'text/plain;charset=utf-8' }));
  }
</script>

<ModalShell
  bind:open
  id="cgDlg"
  testId="codegen-modal"
  tier="rich"
  title={t('fx.codegen')}
  width="min(780px, calc(100vw - 36px))"
  maxHeight="min(82vh, 720px)"
>
  <div class="cg-toolbar">
    <div class="cg-lang-field">
      <span class="cg-lbl">{t('htmlui.cg_language')}</span>
      <div class="cg-sel">
        <Qsel
          options={targetOptions}
          value={targetId}
          selectTestid="codegen-target-select"
          ariaLabel={t('htmlui.cg_language')}
          onchange={handleTargetChange}
        />
      </div>
    </div>
    <span class="cg-lines-badge wb-mono">{t('aic.code_lines_n', { n: lines.length })}</span>
  </div>

  <div class="cg-code-box" data-testid="codegen-output">
    <div class="cg-gutter wb-mono" aria-hidden="true">
      {#each { length: lines.length } as _unused, idx (idx)}
        <div class="cg-ln" data-unused={_unused ? undefined : undefined}>{idx + 1}</div>
      {/each}
    </div>
    <pre class="cg-pre wb-mono">{codeText}</pre>
  </div>

  {#snippet footer()}
    <button
      type="button"
      class="cg-btn"
      data-testid="codegen-close"
      onclick={() => (open = false)}
    >
      {t('common.close')}
    </button>
    <button
      type="button"
      class="cg-btn"
      data-testid="codegen-save"
      disabled={!codeText}
      onclick={() => void handleSave()}
    >
      <Icon name="ic_action_export" size={14} />
      <span>{t('htmlui.cg_save_file')}</span>
    </button>
    <button
      type="button"
      class="cg-btn cg-btn-primary"
      data-testid="codegen-copy"
      disabled={!codeText}
      onclick={handleCopy}
    >
      <Icon name="ic_action_copy" size={14} />
      <span>{t('common.copy')}</span>
    </button>
  {/snippet}
</ModalShell>

<style>
  .cg-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
  }

  .cg-lang-field {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .cg-lbl {
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    color: var(--wb-on-surface-variant);
  }

  .cg-sel {
    min-width: 210px;
  }

  .cg-lines-badge {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    padding: 2px 8px;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container);
  }

  .cg-code-box {
    display: flex;
    min-height: 240px;
    max-height: 460px;
    overflow: auto;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
    font-size: var(--wb-fs-xs);
    line-height: 1.55;
  }

  .cg-gutter {
    flex-shrink: 0;
    padding: 10px 8px;
    text-align: right;
    color: var(--wb-on-surface-variant);
    background: var(--wb-surface-container);
    border-right: 1px solid var(--wb-outline-variant);
    user-select: none;
    opacity: 0.72;
  }

  .cg-ln {
    min-width: 22px;
  }

  .cg-pre {
    flex: 1 1 auto;
    margin: 0;
    padding: 10px 12px;
    color: var(--wb-on-surface);
    white-space: pre;
    tab-size: 4;
  }

  .cg-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 12px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    cursor: pointer;
  }

  .cg-btn:hover:not(:disabled) {
    background: var(--wb-surface-container-high);
  }

  .cg-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .cg-btn-primary {
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    border-color: var(--wb-primary);
  }

  .cg-btn-primary:hover:not(:disabled) {
    background: var(--wb-accent-hover, var(--wb-primary));
    border-color: var(--wb-accent-hover, var(--wb-primary));
  }
</style>
