<script lang="ts">
  import type { Extension } from '@codemirror/state';
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import {
    createRuleCodeEditor,
    type CursorPosition,
    type RuleCodeEditorController,
    type RuleCodeLanguage,
  } from './code-editor-loader';

  interface Props {
    value?: string;
    lang?: RuleCodeLanguage;
    wordWrap?: boolean;
    readOnly?: boolean;
    highlightVars?: boolean;
    diffMode?: boolean;
    placeholder?: string;
    showToolbar?: boolean;
    showFooter?: boolean;
    extraExtensions?: Extension[];
    testId?: string;
    onChange?: (next: string) => void;
    onCursorChange?: (pos: CursorPosition) => void;
  }

  let {
    value = $bindable(''),
    lang = 'text',
    wordWrap = $bindable(true),
    readOnly = false,
    highlightVars = true,
    diffMode = false,
    placeholder = '',
    showToolbar = true,
    showFooter = true,
    extraExtensions = [],
    testId = 'rm-code-editor',
    onChange,
    onCursorChange,
  }: Props = $props();

  let hostEl = $state<HTMLDivElement | null>(null);
  let controller: RuleCodeEditorController | null = null;
  let cmReady = $state(false);
  let cmError = $state('');
  let cursor = $state<CursorPosition>({ line: 1, col: 1 });

  export function insertAtCursor(text: string): void {
    if (controller) {
      controller.insertAtCursor(text);
    } else {
      value = `${value}${text}`;
      onChange?.(value);
    }
  }

  export function openFind(): void {
    controller?.openFind();
  }

  export function focus(): void {
    controller?.focus();
  }

  function destroyController(): void {
    if (controller) {
      controller.destroy();
      controller = null;
      cmReady = false;
    }
  }

  $effect(() => {
    const el = hostEl;
    if (!el) {
      destroyController();
      return;
    }
    if (controller) return;

    let cancelled = false;
    cmError = '';
    const initDoc = untrack(() => value);
    const initLang = untrack(() => lang);
    const initWrap = untrack(() => wordWrap);
    const initReadOnly = untrack(() => readOnly);
    const initVars = untrack(() => highlightVars);
    const initDiff = untrack(() => diffMode);
    const initPlaceholder = untrack(() => placeholder);
    const initExtra = untrack(() => extraExtensions);

    void createRuleCodeEditor({
      parent: el,
      doc: initDoc,
      lang: initLang,
      wordWrap: initWrap,
      readOnly: initReadOnly,
      highlightVars: initVars,
      diffMode: initDiff,
      placeholder: initPlaceholder,
      extraExtensions: initExtra,
      onChange: (next) => {
        if (value !== next) {
          value = next;
          onChange?.(next);
        }
      },
      onCursorChange: (pos) => {
        cursor = pos;
        onCursorChange?.(pos);
      },
    })
      .then((ctrl) => {
        if (cancelled) {
          ctrl.destroy();
          return;
        }
        controller = ctrl;
        cmReady = true;
        // Apply any prop updates that arrived while CM6 was dynamically loading.
        const latestDoc = value;
        if (ctrl.getDoc() !== latestDoc) ctrl.setDoc(latestDoc);
        if (lang !== initLang) void ctrl.setLanguage(lang);
        if (wordWrap !== initWrap) ctrl.setWordWrap(wordWrap);
        if (readOnly !== initReadOnly) ctrl.setReadOnly(readOnly);
        if (diffMode !== initDiff) ctrl.setDiffMode(diffMode);
        if (extraExtensions !== initExtra) ctrl.setExtraExtensions(extraExtensions);
      })
      .catch((err) => {
        if (cancelled) return;
        cmError = err instanceof Error ? err.message : String(err);
      });

    return () => {
      cancelled = true;
    };
  });

  $effect(() => {
    const doc = value;
    if (cmReady && controller && controller.getDoc() !== doc) {
      controller.setDoc(doc);
    }
  });

  $effect(() => {
    const nextLang = lang;
    if (cmReady && controller) void controller.setLanguage(nextLang);
  });

  $effect(() => {
    const wrap = wordWrap;
    if (cmReady && controller) controller.setWordWrap(wrap);
  });

  $effect(() => {
    const ro = readOnly;
    if (cmReady && controller) controller.setReadOnly(ro);
  });

  $effect(() => {
    const diff = diffMode;
    if (cmReady && controller) controller.setDiffMode(diff);
  });

  $effect(() => {
    const ext = extraExtensions;
    if (cmReady && controller) controller.setExtraExtensions(ext);
  });

  $effect(() => {
    return () => {
      destroyController();
    };
  });

  function toggleWrap(): void {
    wordWrap = !wordWrap;
  }
</script>

<div class="rm-editor" data-testid={testId} data-lang={lang} data-ready={cmReady ? '1' : '0'}>
  {#if showToolbar}
    <div class="rm-editor-bar">
      <div class="rm-editor-meta">
        <span>{lang.toUpperCase()}</span>
      </div>
      <div class="rm-editor-actions">
        <button
          type="button"
          class="rm-btn rm-btn-icon rm-btn-ghost"
          aria-label={t('detail.find_tip')}
          data-tip={t('detail.find_tip')}
          data-testid={`${testId}-find`}
          onclick={openFind}
        >
          <Icon name="ui_search" />
        </button>
        <button
          type="button"
          class="rm-btn rm-btn-icon rm-btn-ghost"
          aria-label={t('df.kv_auto_wrap')}
          aria-pressed={wordWrap}
          data-tip={t('df.kv_auto_wrap')}
          data-testid={`${testId}-wrap`}
          onclick={toggleWrap}
        >
          <Icon name="ic_action_word_wrap" />
        </button>
      </div>
    </div>
  {/if}

  <div class="rm-editor-stage">
    {#if cmError}
      <textarea
        class="rm-editor-fallback"
        value={value}
        readonly={readOnly}
        {placeholder}
        oninput={(e) => {
          const next = (e.currentTarget as HTMLTextAreaElement).value;
          value = next;
          onChange?.(next);
        }}
      ></textarea>
    {:else}
      <div class="rm-editor-host" bind:this={hostEl}></div>
    {/if}
  </div>

  {#if showFooter}
    <div class="rm-editor-foot" data-testid={`${testId}-footer`}>
      <span>{t('ex.cursor_pos', { line: cursor.line, col: cursor.col })}</span>
      <span>{wordWrap ? t('df.kv_auto_wrap') : ''}</span>
    </div>
  {/if}
</div>
