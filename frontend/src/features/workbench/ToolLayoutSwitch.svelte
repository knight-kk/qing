<script lang="ts">
  // Compact segmented switch toggling between "rail" (default compact topbar +
  // right icon rail) and "topbar" (grouped quick toolbar in topbar).
  import { t } from '../../lib/i18n.svelte';
  import type { ToolLayoutMode } from '../../lib/tool-registry';
  import Icon from '../../lib/ui/Icon.svelte';

  interface Props {
    layout: ToolLayoutMode;
    onChange: (mode: ToolLayoutMode) => void;
  }

  let { layout, onChange }: Props = $props();
</script>

<div
  class="wb-layout-switch"
  data-testid="wb-layout-switch"
  data-layout={layout}
  role="group"
  aria-label={t('htmlui.set_layout_title')}
>
  <button
    type="button"
    class="wb-layout-opt"
    class:wb-layout-opt-active={layout === 'rail'}
    data-testid="wb-layout-opt-rail"
    data-tip={t('menu.view.layout_v')}
    aria-label={t('menu.view.layout_v')}
    aria-pressed={layout === 'rail'}
    onclick={() => onChange('rail')}
  >
    <Icon name="ic_bar_state_layout" />
  </button>
  <button
    type="button"
    class="wb-layout-opt"
    class:wb-layout-opt-active={layout === 'topbar'}
    data-testid="wb-layout-opt-topbar"
    data-tip={t('menu.view.layout_h')}
    aria-label={t('menu.view.layout_h')}
    aria-pressed={layout === 'topbar'}
    onclick={() => onChange('topbar')}
  >
    <Icon name="ic_state_list_table" />
  </button>
</div>

<style>
  .wb-layout-switch {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    gap: 2px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container);
    border: 1px solid var(--wb-outline-variant);
    flex-shrink: 0;
  }

  .wb-layout-opt {
    width: 24px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
    outline: none;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      box-shadow var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-layout-opt :global(svg) {
    width: 14px;
    height: 14px;
  }

  .wb-layout-opt:hover {
    color: var(--wb-on-surface);
    background: var(--wb-surface-container-high);
  }

  .wb-layout-opt-active,
  .wb-layout-opt-active:hover {
    background: var(--wb-surface-container-lowest);
    color: var(--wb-primary);
    box-shadow: var(--wb-shadow-pill);
  }

  .wb-layout-opt:focus-visible {
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }
</style>
