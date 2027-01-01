<script lang="ts">
  // Main window top titlebar matching legacy `.menubar` geometry:
  // - 36px full-width slim titlebar with centered `qing` title
  // - On macOS (`html.mac-shell`): reserves 78px on the left for native traffic lights,
  //   hides the app icon and right-side window buttons
  // - On Windows / non-mac shells: probes window-control bridge functions at call time
  // - Binds `bindCaptionGestures` + `installSnapHover` for drag, double-click zoom/maximize,
  //   and system menu on blank titlebar area
  import type { Snippet } from 'svelte';
  import { t } from '../../lib/i18n.svelte';
  import { hasMacShell, hasShellFn, shellWindow } from '../../lib/shell';
  import { bindCaptionGestures, installSnapHover } from '../../lib/ui/caption';

  let {
    title = 'qing',
    menuBar,
  }: {
    title?: string;
    menuBar?: Snippet;
  } = $props();

  let barEl: HTMLElement | null = $state(null);
  let maxEl: HTMLElement | null = $state(null);

  let showMin = $state(false);
  let showMax = $state(false);
  let showClose = $state(false);
  let isMacShell = $state(false);
  let maximized = $state(false);

  async function syncMaxState(): Promise<void> {
    const z = await shellWindow.isMaximized();
    if (z === null) return;
    maximized = z;
  }

  function onMaxClick(): void {
    void shellWindow
      .toggleMaximize()
      .then(() => {
        setTimeout(() => {
          void syncMaxState();
        }, 0);
      })
      .catch(() => {});
  }

  $effect(() => {
    const bar = barEl;
    if (!bar) return;
    void showMin;
    void showClose;
    const max = showMax ? maxEl : null;
    return bindCaptionGestures(bar, max, () => {
      void syncMaxState();
    });
  });

  $effect(() => {
    installSnapHover(() => (showMax ? maxEl : null));
  });

  $effect(() => {
    const win = window as unknown as { __qingOnMaxState?: (isMax: boolean) => void };
    const prev = win.__qingOnMaxState;
    const onMaxPush = (isMax: boolean): void => {
      maximized = Boolean(isMax);
    };
    win.__qingOnMaxState = onMaxPush;
    const onResize = (): void => {
      void syncMaxState();
    };
    const onVis = (): void => {
      if (!document.hidden) void syncMaxState();
    };
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('qing:win-vis', onVis);

    let tries = 0;
    const probe = (): void => {
      showMin = hasShellFn('winMinimize');
      showMax = hasShellFn('winToggleMaximize');
      showClose = hasShellFn('winClose');
      isMacShell = hasMacShell() || document.documentElement.classList.contains('mac-shell');
      if ((showMin && showMax && showClose) || isMacShell || ++tries > 25) {
        clearInterval(probeTimer);
      }
    };
    const probeTimer = setInterval(probe, 200);
    probe();
    void syncMaxState();
    return () => {
      clearInterval(probeTimer);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('qing:win-vis', onVis);
      if (win.__qingOnMaxState === onMaxPush) {
        if (prev) win.__qingOnMaxState = prev;
        else delete win.__qingOnMaxState;
      }
    };
  });

  const maxTip = $derived(maximized ? t('window.restore') : t('window.maximize'));

  let icMax: SVGElement | null = $state(null);
  let icRest: SVGElement | null = $state(null);
  $effect(() => {
    icMax?.toggleAttribute('hidden', maximized);
    icRest?.toggleAttribute('hidden', !maximized);
  });
</script>

<div
  class="wb-titlebar"
  class:mac-shell={isMacShell}
  data-testid="wb-titlebar"
  bind:this={barEl}
>
  <img class="wb-tb-ico" src="/favicon.ico" alt="" draggable="false" />
  {#if !isMacShell && menuBar}
    {@render menuBar()}
  {/if}
  <span class="wb-tb-title" data-testid="wb-titlebar-title">{title}</span>
  <div class="wb-tb-win">
    {#if showMin}
      <button
        id="winMin"
        class="wb-tb-btn"
        type="button"
        tabindex="-1"
        data-tip={t('window.minimize')}
        aria-label={t('window.minimize')}
        data-testid="wb-win-min"
        onclick={() => void shellWindow.minimize()}
      >
        <svg width="12" height="12" viewBox="0 0 12 12">
          <path d="M2 6h8" stroke="currentColor" stroke-width="1.1" />
        </svg>
      </button>
    {/if}
    {#if showMax}
      <button
        id="winMax"
        class="wb-tb-btn"
        type="button"
        tabindex="-1"
        data-tip={maxTip}
        aria-label={maxTip}
        data-testid="wb-win-max"
        bind:this={maxEl}
        onclick={onMaxClick}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" bind:this={icMax}>
          <rect
            x="2.6"
            y="2.6"
            width="6.8"
            height="6.8"
            fill="none"
            stroke="currentColor"
            stroke-width="1.1"
          />
        </svg>
        <svg width="12" height="12" viewBox="0 0 12 12" bind:this={icRest}>
          <path d="M3.6 1.8h6.6v6.6" fill="none" stroke="currentColor" stroke-width="1.1" />
          <rect
            x="1.8"
            y="3.6"
            width="6.6"
            height="6.6"
            fill="none"
            stroke="currentColor"
            stroke-width="1.1"
          />
        </svg>
      </button>
    {/if}
    {#if showClose}
      <button
        id="winClose"
        class="wb-tb-btn wb-tb-close"
        type="button"
        tabindex="-1"
        data-tip={t('window.close')}
        aria-label={t('window.close')}
        data-testid="wb-win-close"
        onclick={() => void shellWindow.close()}
      >
        <svg width="12" height="12" viewBox="0 0 12 12">
          <path d="M2.4 2.4l7.2 7.2M9.6 2.4l-7.2 7.2" fill="none" stroke="currentColor" stroke-width="1.1" />
        </svg>
      </button>
    {/if}
  </div>
</div>

<style>
  .wb-titlebar {
    position: relative;
    height: 36px;
    flex: 0 0 auto;
    display: flex;
    align-items: stretch;
    padding: 0 0 0 6px;
    background: var(--wb-rail-bg);
    border-bottom: 1px solid var(--wb-outline-variant);
    user-select: none;
    -webkit-user-select: none;
    cursor: default;
  }

  .wb-tb-ico {
    width: 18px;
    height: 18px;
    border-radius: var(--wb-r-xs);
    flex: 0 0 auto;
    align-self: center;
    margin: 0 6px 0 4px;
    display: block;
    object-fit: contain;
    pointer-events: none;
  }

  .wb-tb-title {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    font-size: var(--wb-fs-title);
    font-weight: 600;
    letter-spacing: 0.2px;
    color: var(--wb-on-surface);
    pointer-events: none;
    white-space: nowrap;
  }

  .wb-tb-win {
    display: flex;
    align-items: stretch;
    margin-left: auto;
    flex: 0 0 auto;
  }

  .wb-tb-btn {
    width: 46px;
    height: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--wb-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: default;
    border-radius: 0;
  }

  .wb-tb-btn:hover,
  .wb-tb-btn:global(.snap-hover) {
    background: var(--bar-hover, var(--wb-surface-container-high));
    color: var(--wb-on-surface);
  }

  .wb-tb-btn:active {
    background: var(--bar-active, var(--wb-surface-container-highest));
  }

  .wb-tb-close:hover {
    background: var(--win-close-hover-bg, #c42b1c);
    color: var(--win-close-hover-fg, #ffffff);
  }

  .wb-tb-close:active {
    background: var(--win-close-active-bg, #b3261a);
    color: var(--win-close-active-fg, #ffffff);
  }

  .wb-tb-btn svg {
    display: block;
  }

  .wb-tb-btn :global(svg[hidden]) {
    display: none !important;
  }

  :global(html.mac-shell) .wb-titlebar,
  .wb-titlebar.mac-shell {
    padding-left: 78px;
  }

  :global(html.mac-shell) .wb-titlebar .wb-tb-ico,
  :global(html.mac-shell) .wb-titlebar .wb-tb-win,
  .wb-titlebar.mac-shell .wb-tb-ico,
  .wb-titlebar.mac-shell .wb-tb-win {
    display: none;
  }

  :global(html.stale-hover) .wb-tb-btn {
    transition: none;
  }

  :global(html.stale-hover) .wb-tb-btn:hover,
  :global(html.stale-hover) .wb-tb-btn:active,
  :global(html.stale-hover) .wb-tb-close:hover,
  :global(html.stale-hover) .wb-tb-close:active {
    background: transparent;
    color: var(--wb-on-surface-variant);
  }
</style>
