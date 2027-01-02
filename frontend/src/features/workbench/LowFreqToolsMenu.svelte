<script lang="ts">
  // Low-frequency native child window menu (Spec #1 / Ticket #3).
  // Uses position:absolute anchored inside its trigger wrapper (no position:fixed,
  // no document click listeners — strictly respects qing/no-self-overlay).
  import { t } from '../../lib/i18n.svelte';
  import { openNativeWindow } from '../../lib/shell';
  import { LOW_FREQ_TOOLS, QUICK_TOOL_PAGE_IDS, type LowFreqToolEntry } from '../../lib/tool-registry';
  import Icon from '../../lib/ui/Icon.svelte';
  import { toast } from '../../lib/ui/toast';

  interface Props {
    placement?: 'rail' | 'topbar';
    onOpenToolPage?: (id: string) => void;
    onOpenScriptEnv?: () => void;
    onOpenAccessTokens?: () => void;
  }

  let { placement = 'rail', onOpenToolPage, onOpenScriptEnv, onOpenAccessTokens }: Props = $props();
  let open = $state(false);
  let wrapEl: HTMLDivElement | undefined = $state();

  function toggleMenu(): void {
    open = !open;
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      open = false;
    }
  }

  function handleFocusOut(e: FocusEvent): void {
    const next = e.relatedTarget as Node | null;
    if (wrapEl && next && wrapEl.contains(next)) return;
    open = false;
  }

  async function launchTool(tool: LowFreqToolEntry): Promise<void> {
    open = false;
    const label = t(tool.labelKey);
    await openNativeWindow(tool.windowFn, undefined, {
      onUnavailable: () => {
        toast(t('qsc.no_standalone_win', { kind: label }));
      },
    });
  }
</script>

<div
  class="wb-lf-wrap"
  bind:this={wrapEl}
  onfocusout={handleFocusOut}
  onkeydown={handleKeydown}
  role="presentation"
>
  <button
    type="button"
    class="wb-lf-trigger"
    class:wb-lf-trigger-rail={placement === 'rail'}
    class:wb-lf-trigger-active={open}
    data-testid="wb-lowfreq-trigger"
    data-tip={t('menu.tools')}
    aria-label={t('menu.tools')}
    aria-haspopup="menu"
    aria-expanded={open}
    onclick={toggleMenu}
  >
    <Icon name="ic_tab_toolbox" />
  </button>

  {#if open}
    <div
      class="wb-lf-menu"
      class:wb-lf-menu-rail={placement === 'rail'}
      class:wb-lf-menu-topbar={placement === 'topbar'}
      data-testid="wb-lowfreq-menu"
      role="menu"
      aria-label={t('menu.tools')}
    >
      {#each LOW_FREQ_TOOLS as tool (tool.id)}
        <button
          type="button"
          class="wb-lf-item"
          data-testid={tool.testId}
          role="menuitem"
          onclick={() => void launchTool(tool)}
        >
          <span class="wb-lf-item-icon" aria-hidden="true">
            <Icon name={tool.icon} />
          </span>
          <span class="wb-lf-item-label">{t(tool.labelKey)}</span>
        </button>
      {/each}

      {#if onOpenScriptEnv || onOpenAccessTokens || onOpenToolPage}
        <div class="wb-lf-sep" role="separator"></div>
      {/if}
      {#if onOpenScriptEnv}
        <button
          type="button"
          class="wb-lf-item"
          data-testid="wb-lowfreq-script-env"
          role="menuitem"
          onclick={() => {
            open = false;
            onOpenScriptEnv?.();
          }}
        >
          <span class="wb-lf-item-icon" aria-hidden="true"><Icon name="ic_capture_script" /></span>
          <span class="wb-lf-item-label">{t('menu.tools.script_env')}</span>
        </button>
      {/if}
      {#if onOpenAccessTokens}
        <button
          type="button"
          class="wb-lf-item"
          data-testid="wb-lowfreq-access-tokens"
          role="menuitem"
          onclick={() => {
            open = false;
            onOpenAccessTokens?.();
          }}
        >
          <span class="wb-lf-item-icon" aria-hidden="true"><Icon name="ic_tool_mcp" /></span>
          <span class="wb-lf-item-label">{t('menu.tools.token')}</span>
        </button>
      {/if}
      {#if onOpenToolPage}
        <div class="wb-lf-toolpages" role="group" aria-label={t('win.title.codecwin')}>
          {#each QUICK_TOOL_PAGE_IDS as pid (pid)}
            <button
              type="button"
              class="wb-lf-pill"
              data-testid="wb-lowfreq-toolpage-{pid}"
              onclick={() => {
                open = false;
                onOpenToolPage?.(pid);
              }}
            >
              {pid}
            </button>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .wb-lf-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .wb-lf-trigger {
    width: 28px;
    height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    cursor: pointer;
    outline: none;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      border-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      box-shadow var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-lf-trigger-rail {
    width: 34px;
    height: 34px;
    border-color: transparent;
    background: transparent;
  }

  .wb-lf-trigger :global(svg) {
    width: 16px;
    height: 16px;
  }

  .wb-lf-trigger-rail :global(svg) {
    width: 18px;
    height: 18px;
  }

  .wb-lf-trigger:hover,
  .wb-lf-trigger-active {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-lf-trigger-active {
    border-color: var(--wb-outline-variant);
  }

  .wb-lf-trigger:focus-visible {
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-lf-menu {
    position: absolute;
    z-index: 60;
    min-width: 204px;
    max-height: calc(100vh - 110px);
    overflow-y: auto;
    padding: 5px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    border-radius: var(--wb-r-md);
    background: var(--wb-surface-bright);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-float);
  }

  .wb-lf-menu-rail {
    right: calc(100% + 10px);
    bottom: 0;
    max-height: min(460px, calc(100vh - 160px));
  }

  .wb-lf-menu-topbar {
    right: 0;
    top: calc(100% + 6px);
  }

  .wb-lf-item {
    width: 100%;
    height: 30px;
    flex-shrink: 0;
    padding: 0 10px;
    display: flex;
    align-items: center;
    gap: 8px;
    border: 0;
    border-radius: var(--wb-r-sm);
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-sm);
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
    outline: none;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-lf-item:hover {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .wb-lf-item:focus-visible {
    box-shadow: inset 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-lf-item-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--wb-on-surface-variant);
    transition: color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-lf-item:hover .wb-lf-item-icon {
    color: inherit;
  }

  .wb-lf-item-icon :global(svg) {
    width: 15px;
    height: 15px;
  }

  .wb-lf-sep {
    height: 1px;
    margin: 3px 6px;
    background: var(--wb-outline-variant);
  }

  .wb-lf-toolpages {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    padding: 4px 6px 2px;
  }

  .wb-lf-pill {
    height: 20px;
    padding: 0 6px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    font-size: 11px;
    cursor: pointer;
  }

  .wb-lf-pill:hover {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }
</style>
