<script lang="ts">
  // Notices & Script Console Logs Pane (M1-Parity #21)
  // Error / Warn / Info filter, quick action jump, collapsible JSON logs.
  import type { FlowDetail, FlowScriptLog } from '../../lib/flow-detail';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';

  interface Props {
    flow: FlowDetail;
    onJumpTool?: (toolId: string, ctx?: Record<string, unknown>) => void;
    onInspectKv?: (title: string, value: string, isKey?: boolean) => void;
  }

  let { flow, onJumpTool, onInspectKv }: Props = $props();

  type LevelFilter = 'all' | 'error' | 'warn' | 'info';
  let levelFilter = $state<LevelFilter>('all');
  let expandedIdx = $state<Record<number, boolean>>({});

  interface NoticeItem {
    id: string;
    level: 'error' | 'warn' | 'info';
    source: string;
    message: string;
    payload?: string;
    jumpTool?: string;
    jumpCtx?: Record<string, unknown>;
  }

  let items = $derived.by<NoticeItem[]>(() => {
    const out: NoticeItem[] = [];
    if (flow.error) {
      out.push({ id: 'flow-err', level: 'error', source: 'HTTP', message: flow.error });
    }
    if (flow.tls?.handshakeError) {
      out.push({
        id: 'tls-err',
        level: 'error',
        source: 'TLS',
        message: flow.tls.handshakeError,
        jumpTool: 'sslproxying',
        jumpCtx: { host: flow.host },
      });
    }
    if (flow.tls?.certWarning) {
      out.push({
        id: 'tls-warn',
        level: 'warn',
        source: 'TLS',
        message: flow.tls.certWarning,
        jumpTool: 'sslproxying',
        jumpCtx: { host: flow.host },
      });
    }
    (flow.notes || []).forEach((n, i) => {
      out.push({ id: `note-${i}`, level: 'info', source: 'Proxy', message: n });
    });
    (flow.scriptLogs || []).forEach((log: FlowScriptLog, i) => {
      const lv = String(log.level || (log.error || log.action === 'error' ? 'error' : 'info')).toLowerCase();
      const level: 'error' | 'warn' | 'info' =
        lv === 'error' || lv === 'err' ? 'error' : lv === 'warn' || lv === 'warning' ? 'warn' : 'info';
      const lines = Array.isArray(log.logs) ? log.logs.filter((l) => typeof l === 'string' && l.length > 0) : [];
      const joinedLogs = lines.join('\n');
      const message = joinedLogs || log.message || log.msg || log.error || '';
      const payload =
        log.data !== undefined
          ? JSON.stringify(log.data, null, 2)
          : joinedLogs && log.error
            ? log.error
            : log.error && message !== log.error
              ? log.error
              : '';
      const ruleId = log.ruleId || '';
      out.push({
        id: `scr-${i}`,
        level,
        source: log.ruleName || log.script || 'Script',
        message,
        payload,
        jumpTool: 'script',
        jumpCtx: ruleId ? { ruleId, scriptId: ruleId } : { script: log.script },
      });
    });
    return out;
  });

  let filtered = $derived(
    levelFilter === 'all' ? items : items.filter((it) => it.level === levelFilter),
  );
  let counts = $derived({
    all: items.length,
    error: items.filter((it) => it.level === 'error').length,
    warn: items.filter((it) => it.level === 'warn').length,
    info: items.filter((it) => it.level === 'info').length,
  });
</script>

<div class="dnp" data-testid="detail-notices-pane">
  <div class="dnp-bar">
    {#each (['all', 'error', 'warn', 'info'] as const) as lv (lv)}
      <button
        type="button"
        class="dnp-chip"
        class:dnp-chip-on={levelFilter === lv}
        onclick={() => (levelFilter = lv)}
      >
        <span>{lv === 'all' ? t('common.all') : lv.toUpperCase()}</span>
        <span class="wb-tabular">{counts[lv]}</span>
      </button>
    {/each}
  </div>

  <div class="dnp-list">
    {#if filtered.length === 0}
      <div class="dnp-empty">{t('dbt.no_console')}</div>
    {:else}
      {#each filtered as it, i (it.id)}
        {@const open = Boolean(expandedIdx[i])}
        <div class={`dnp-item dnp-${it.level}`}>
          <div class="dnp-head">
            <span class={`dnp-badge dnp-badge-${it.level} wb-mono`}>{it.level.toUpperCase()}</span>
            <span class="dnp-src wb-mono">{it.source}</span>
            <span class="dnp-msg wb-break">{it.message}</span>
            <div class="dnp-acts">
              {#if it.payload}
                <button
                  type="button"
                  class="dnp-mini"
                  aria-label="Toggle payload"
                  onclick={() => (expandedIdx = { ...expandedIdx, [i]: !open })}
                >
                  <Icon name={open ? 'ui_arrow_up' : 'ui_arrow_down'} />
                </button>
              {/if}
              {#if it.jumpTool && onJumpTool}
                {@const jumpLabel = it.jumpTool === 'script' ? t('al.open_script') : it.jumpTool}
                <button
                  type="button"
                  class="dnp-mini"
                  aria-label={jumpLabel}
                  data-tip={jumpLabel}
                  onclick={() => onJumpTool?.(it.jumpTool!, it.jumpCtx)}
                >
                  <Icon name="ic_action_locate" />
                </button>
              {/if}
              <button
                type="button"
                class="dnp-mini"
                aria-label={t('common.copy')}
                data-tip={t('common.copy')}
                onclick={() => copyText(it.payload ? `${it.message}\n${it.payload}` : it.message)}
              >
                <Icon name="ic_action_copy" />
              </button>
            </div>
          </div>
          {#if open && it.payload}
            <div class="dnp-payload-wrap">
              <pre
                class="dnp-payload wb-mono"
                ondblclick={() => onInspectKv?.(it.source, it.payload || '', false)}
              >{it.payload}</pre>
            </div>
          {/if}
        </div>
      {/each}
    {/if}
  </div>
</div>

<style>
  .dnp {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .dnp-bar {
    flex-shrink: 0;
    padding: 6px 8px;
    display: flex;
    align-items: center;
    gap: 5px;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .dnp-chip {
    height: 22px;
    padding: 0 8px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
  }

  .dnp-chip-on {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    border-color: color-mix(in srgb, var(--wb-primary) 30%, transparent);
    font-weight: 600;
  }

  .dnp-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .dnp-item {
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container-low);
    overflow: hidden;
  }

  .dnp-head {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 6px 8px;
    font-size: var(--wb-fs-xs);
  }

  .dnp-badge {
    padding: 0 5px;
    border-radius: var(--wb-r-xs);
    line-height: 18px;
    font-weight: 600;
    flex-shrink: 0;
  }

  .dnp-badge-error { background: var(--wb-error-container); color: var(--wb-on-error-container); }
  .dnp-badge-warn { background: var(--wb-warning-container); color: var(--wb-on-warning-container); }
  .dnp-badge-info { background: var(--wb-primary-container); color: var(--wb-on-primary-container); }

  .dnp-src {
    color: var(--wb-on-surface-variant);
    flex-shrink: 0;
  }

  .dnp-msg {
    flex: 1 1 auto;
    min-width: 0;
    color: var(--wb-on-surface);
    user-select: text;
  }

  .dnp-acts {
    display: inline-flex;
    gap: 2px;
    flex-shrink: 0;
  }

  .dnp-mini {
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .dnp-mini :global(svg) {
    width: 12px;
    height: 12px;
  }

  .dnp-mini:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .dnp-payload-wrap {
    border-top: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    padding: 6px 8px;
  }

  .dnp-payload {
    margin: 0;
    font-size: var(--wb-fs-xs);
    white-space: pre-wrap;
    word-break: break-all;
    color: var(--wb-on-surface);
    user-select: text;
  }

  .dnp-empty {
    padding: 20px;
    text-align: center;
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface-variant);
  }

  .wb-break {
    word-break: break-all;
  }
</style>
