<script lang="ts">
  // Matched Rewrite / Breakpoint / Mirror / Script / Gateway Interceptor Snapshot Pane
  import type { FlowDetail, InterceptorHit } from '../../lib/flow-detail';
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';

  interface Props {
    flow: FlowDetail;
    onJumpTool?: (toolId: string, ctx?: Record<string, unknown>) => void;
  }

  let { flow, onJumpTool }: Props = $props();

  let hits = $derived<InterceptorHit[]>(flow.interceptorHits ?? []);
  let cats = $derived<string[]>(flow.interceptors ?? []);

  function mapToolId(raw?: string): string {
    const s = (raw || '').toLowerCase();
    if (s.includes('rewrite') || s.includes('map')) return 'rewrite';
    if (s.includes('break') || s === 'bp') return 'breakpoint';
    if (s.includes('mirror')) return 'mirror';
    if (s.includes('script')) return 'script';
    if (s.includes('gate')) return 'gateway';
    return s;
  }
</script>

<div class="dip" data-testid="detail-interceptor-pane">
  {#if hits.length === 0 && cats.length === 0 && !flow.gatewayAction}
    <div class="dip-empty">{t('df.kv_empty')}</div>
  {:else}
    {#if cats.length > 0 || flow.gatewayAction}
      <div class="dip-cats">
        {#each cats as cat (cat)}
          <button
            type="button"
            class="dip-chip wb-mono"
            onclick={() => onJumpTool?.(mapToolId(cat), { flowId: flow.id })}
          >
            {cat}
          </button>
        {/each}
        {#if flow.gatewayAction}
          <button
            type="button"
            class="dip-chip dip-chip-warn wb-mono"
            onclick={() => onJumpTool?.('gateway', { rule: flow.gatewayRule })}
          >
            gateway: {flow.gatewayAction}{flow.gatewayRule ? ` (${flow.gatewayRule})` : ''}
          </button>
        {/if}
      </div>
    {/if}

    {#if hits.length > 0}
      <div class="dip-scroll">
        <table class="dip-table">
          <thead>
            <tr>
              <th>Type</th>
              <th>Rule</th>
              <th>Phase</th>
              <th>Count</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {#each hits as h, i (`hit-${i}-${h.ruleId || h.id || h.name}`)}
              <tr>
                <td class="wb-mono">{h.kind || h.category || '-'}</td>
                <td class="wb-break">{h.name || h.rule || h.ruleId || '-'}</td>
                <td class="wb-mono">{h.phase || h.action || '-'}</td>
                <td class="wb-mono wb-tabular">{h.count ?? 1}</td>
                <td class="dip-act">
                  {#if onJumpTool}
                    <button
                      type="button"
                      class="dip-mini"
                      aria-label={t('detail.tab_intercept')}
                      data-tip={t('detail.tab_intercept')}
                      onclick={() => onJumpTool?.(mapToolId(h.kind || h.category), { ruleId: h.ruleId || h.id, name: h.name || h.rule })}
                    >
                      <Icon name="ic_action_locate" />
                    </button>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/if}
</div>

<style>
  .dip {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .dip-cats {
    flex-shrink: 0;
    padding: 8px;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .dip-chip {
    height: 22px;
    padding: 0 8px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-full);
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    cursor: pointer;
  }

  .dip-chip-warn {
    background: var(--wb-warning-container);
    color: var(--wb-on-warning-container);
  }

  .dip-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
  }

  .dip-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--wb-fs-xs);
  }

  .dip-table th,
  .dip-table td {
    padding: 6px 10px;
    text-align: left;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .dip-table thead th {
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface-variant);
    font-weight: 600;
  }

  .dip-act {
    width: 32px;
    text-align: right;
  }

  .dip-mini {
    width: 22px;
    height: 22px;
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

  .dip-mini :global(svg) {
    width: 13px;
    height: 13px;
  }

  .dip-mini:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .dip-empty {
    padding: 20px;
    text-align: center;
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface-variant);
  }

  .wb-break {
    word-break: break-all;
  }
</style>
