<script lang="ts">
  import { t } from '../../lib/i18n.svelte';
  import { shellOpen } from '../../lib/shell';
  import Icon from '../../lib/ui/Icon.svelte';
  import { toast } from '../../lib/ui/toast';
  import {
    loadAiIndepFeatureSnapshot,
    type AiIndepFeatureKey,
    type AiIndepFeatureSnapshot,
  } from './ai-indep-api';

  interface Props {
    feature: AiIndepFeatureKey;
    /** Increment to force a refresh from parent when config changes */
    refreshKey?: number;
    testId?: string;
    onTouchedLoaded?: (touchedIds: string[]) => void;
    onOpenMcp?: () => void;
  }

  let {
    feature,
    refreshKey = 0,
    testId = 'ai-indep-strip',
    onTouchedLoaded,
    onOpenMcp,
  }: Props = $props();

  let snapshot = $state<AiIndepFeatureSnapshot | null>(null);

  $effect(() => {
    const feat = feature;
    void refreshKey;
    let cancelled = false;
    void loadAiIndepFeatureSnapshot(feat)
      .then((res) => {
        if (cancelled) return;
        snapshot = res;
        onTouchedLoaded?.(res.touchedIds);
      })
      .catch(() => {
        if (cancelled) return;
        snapshot = null;
      });
    return () => {
      cancelled = true;
    };
  });

  const visible = $derived(Boolean(snapshot && snapshot.enabled && snapshot.count > 0));
  const bannerText = $derived.by(() => {
    if (!snapshot || !visible) return '';
    const base = t('tm.ai_banner_txt', { n: snapshot.count });
    const devs = snapshot.deviceNames.length > 0 ? ` (${snapshot.deviceNames.join(', ')})` : '';
    const touched =
      snapshot.touchedCount > 0 ? ` ${t('tm.ai_banner_touched', { n: snapshot.touchedCount })}` : '';
    return `${base}${devs}${touched}`;
  });

  function handleClick(): void {
    if (onOpenMcp) {
      onOpenMcp();
      return;
    }
    void shellOpen.mcp({
      onUnavailable: () => toast(t('tm.open_in_mcp')),
    });
  }
</script>

{#if visible}
  <button
    type="button"
    class="rm-ai-strip"
    data-testid={testId}
    data-tip={t('tm.ai_banner_tip')}
    onclick={handleClick}
  >
    <span class="rm-ai-strip-left">
      <Icon name="ic_tool_mcp" />
      <span>{bannerText}</span>
    </span>
  </button>
{/if}
