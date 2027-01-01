<script lang="ts">
  // Docked right drawer for System Proxy configuration (Spec #1 / Ticket #3).
  // Mirrors Stitch RightRailSysproxyDrawer.html with resizable pointer-capture
  // splitter (no document listeners — respects qing/no-self-overlay), protocol
  // switching (http / socks5), proxy rules (1/2/3), loopback & auto-enable
  // options, custom bypass domain list (sysProxyBypass), reset action, and
  // linked SSL status card.
  import { t } from '../../lib/i18n.svelte';
  import { openNativeWindow } from '../../lib/shell';
  import {
    DRAWER_MAX_WIDTH,
    DRAWER_MIN_WIDTH,
    addBypassDomain,
    clampDrawerWidth,
    formatBypassList,
    parseBypassList,
    removeBypassDomain,
  } from '../../lib/tool-registry';
  import Icon from '../../lib/ui/Icon.svelte';
  import { createSplitterHandlers } from '../../lib/ui/splitter';
  import { toast, toastError } from '../../lib/ui/toast';
  import {
    fetchSysproxyConfig,
    resetSysproxy,
    saveSysproxyConfig,
    type SysproxyConfig,
  } from './tools-api';

  interface Props {
    width: number;
    config: SysproxyConfig | null;
    sysproxyActive: boolean;
    sslEnabled: boolean;
    listenAddr: string;
    onResize: (width: number) => void;
    onClose: () => void;
    onToggleSysproxy: () => Promise<void>;
    onConfigChange: (next: SysproxyConfig) => void;
  }

  let {
    width,
    config,
    sysproxyActive,
    sslEnabled,
    listenAddr,
    onResize,
    onClose,
    onToggleSysproxy,
    onConfigChange,
  }: Props = $props();

  let busy = $state(false);
  let bypassInput = $state('');
  let dragging = $state(false);

  // Track queued patch mutations so rapid clicks/chip edits are serialized instead of dropped.
  type ConfigPatch = Partial<
    Pick<
      SysproxyConfig,
      'proxyType' | 'sysProxyRule' | 'sysProxyLoopback' | 'sysProxyAuto' | 'sysProxyBypass'
    >
  >;
  let patchQueue: Array<{ patch: ConfigPatch; successMsg?: string }> = [];
  let draining = false;
  let pendingBypassOverride: string[] | null = null;

  let bypassDomains = $derived(parseBypassList(config?.sysProxyBypass));
  let proxyType = $derived(config?.proxyType ?? 'http');
  let sysProxyRule = $derived(config?.sysProxyRule ?? 1);
  let sysProxyAuto = $derived(config?.sysProxyAuto ?? false);
  let sysProxyLoopback = $derived(config?.sysProxyLoopback ?? true);
  let socks5AuthBlocked = $derived(Boolean(config?.proxyAuthEnabled));
  let sysproxyDrift = $derived(Boolean(config?.systemProxyDrift));
  let sysproxyExternal = $derived(Boolean(config?.systemProxyExternal));

  const splitterHandlers = createSplitterHandlers({
    axis: 'x',
    direction: -1,
    getSize: () => width,
    setSize: (next) => onResize(next),
    clamp: clampDrawerWidth,
    onActiveChange: (active) => {
      dragging = active;
    },
  });

  async function drainPatchQueue(): Promise<void> {
    if (draining) return;
    draining = true;
    busy = true;
    try {
      while (patchQueue.length > 0) {
        const item = patchQueue.shift()!;
        try {
          const next = await saveSysproxyConfig(item.patch);
          onConfigChange(next);
          if (item.successMsg) toast(item.successMsg);
        } catch (err) {
          toastError(t('cap.op_failed'), err);
        }
      }
    } finally {
      pendingBypassOverride = null;
      draining = false;
      busy = false;
    }
  }

  function patchConfig(patch: ConfigPatch, successMsg?: string): Promise<void> {
    patchQueue.push({ patch, successMsg });
    return drainPatchQueue();
  }

  async function handleAddBypass(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    const raw = bypassInput.trim();
    if (!raw) return;
    const baseList = pendingBypassOverride ?? bypassDomains;
    const entries = parseBypassList(raw);
    let nextList = baseList;
    for (const entry of entries) {
      nextList = addBypassDomain(nextList, entry);
    }
    bypassInput = '';
    if (nextList.length === baseList.length) return;
    pendingBypassOverride = nextList;
    await patchConfig({ sysProxyBypass: formatBypassList(nextList) }, t('fx.saved'));
  }

  async function handleRemoveBypass(domain: string): Promise<void> {
    const baseList = pendingBypassOverride ?? bypassDomains;
    const nextList = removeBypassDomain(baseList, domain);
    pendingBypassOverride = nextList;
    await patchConfig({ sysProxyBypass: formatBypassList(nextList) }, t('fx.saved'));
  }

  async function handleReset(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const res = await resetSysproxy();
      if (res.stillActive) {
        toast(t('cap.sysproxy_reset_still_active', { addr: res.currentServer || '-' }));
        if (config) {
          onConfigChange({
            ...config,
            systemProxyActual: true,
          });
        }
        try {
          const fresh = await fetchSysproxyConfig();
          onConfigChange({
            ...fresh,
            systemProxyActual: fresh.systemProxyActual ?? true,
          });
        } catch {
          /* preserve systemProxyActual: true */
        }
      } else {
        toast(t('cap.sysproxy_reset_ok'));
        if (config) {
          onConfigChange({
            ...config,
            systemProxy: false,
            systemProxyActual: false,
          });
        }
      }
    } catch (err) {
      toastError(t('cap.sysproxy_reset_fail', { msg: err instanceof Error ? err.message : String(err) }), err);
    } finally {
      busy = false;
    }
  }

  async function openSettingsWin(): Promise<void> {
    await openNativeWindow('openSettingsWindow', undefined, {
      onUnavailable: () => toast(t('boot.settings_unsupported')),
    });
  }

  async function openSSLWin(): Promise<void> {
    await openNativeWindow('openSSLWindow', undefined, {
      onUnavailable: () => toast(t('det.ab_no_ssl_win')),
    });
  }
</script>

<div
  class="wb-drawer-shell"
  class:wb-drawer-dragging={dragging}
  data-testid="wb-sysproxy-drawer-shell"
>
  <!-- Vertical Resize Splitter -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="wb-drawer-splitter"
    data-testid="wb-sysproxy-splitter"
    role="separator"
    aria-orientation="vertical"
    aria-label={t('ui.drag_width')}
    aria-valuemin={DRAWER_MIN_WIDTH}
    aria-valuemax={DRAWER_MAX_WIDTH}
    aria-valuenow={width}
    tabindex="0"
    onpointerdown={splitterHandlers.onpointerdown}
    onpointermove={splitterHandlers.onpointermove}
    onpointerup={splitterHandlers.onpointerup}
    onpointercancel={splitterHandlers.onpointercancel}
    onkeydown={splitterHandlers.onkeydown}
  ></div>

  <aside
    class="wb-drawer"
    style:width="{width}px"
    data-testid="wb-sysproxy-drawer"
    aria-label={t('menu.proxy.system')}
  >
    <!-- Drawer Header -->
    <header class="wb-drawer-head">
      <div class="wb-drawer-title-row">
        <span class="wb-drawer-title">{t('menu.proxy.system')}</span>
        <span
          class="wb-drawer-pill"
          class:wb-drawer-pill-on={sysproxyActive}
          data-testid="wb-sysproxy-badge"
          data-active={sysproxyActive ? '1' : '0'}
        >
          {sysproxyActive ? t('aic.on') : t('di.tcp_closed')}
        </span>
        <button
          type="button"
          class="wb-switch"
          class:wb-switch-on={sysproxyActive}
          data-testid="wb-sysproxy-master-switch"
          role="switch"
          aria-checked={sysproxyActive}
          aria-label={t('menu.proxy.system')}
          onclick={() => void onToggleSysproxy()}
        >
          <span class="wb-switch-thumb" aria-hidden="true"></span>
        </button>
      </div>

      <div class="wb-drawer-actions">
        <button
          type="button"
          class="wb-icon-btn"
          data-testid="wb-sysproxy-open-settings"
          data-tip={t('win.title.setwin')}
          aria-label={t('win.title.setwin')}
          onclick={() => void openSettingsWin()}
        >
          <Icon name="ic_action_export" />
        </button>
        <button
          type="button"
          class="wb-icon-btn"
          data-testid="wb-sysproxy-close"
          data-tip={t('common.close')}
          aria-label={t('common.close')}
          onclick={onClose}
        >
          <Icon name="ic_close" />
        </button>
      </div>
    </header>

    <!-- Drawer Body -->
    <div class="wb-drawer-body">
      <div class="wb-drawer-stack">
        {#if sysproxyExternal || sysproxyDrift}
          <section
            class="wb-alert-card"
            data-testid="wb-sysproxy-drift-alert"
            data-external={sysproxyExternal ? '1' : '0'}
            data-drift={sysproxyDrift ? '1' : '0'}
            role="status"
          >
            <div class="wb-alert-text">
              {t('cap.sysproxy_external_hint', { addr: config?.systemProxyServer || '-' })}
            </div>
            <div class="wb-alert-actions">
              <button
                type="button"
                class="wb-alert-btn"
                data-testid="wb-sysproxy-drift-reset"
                disabled={busy}
                onclick={() => void handleReset()}
              >
                {t('menu.proxy.reset_direct')}
              </button>
              {#if !sysproxyActive}
                <button
                  type="button"
                  class="wb-alert-btn wb-alert-btn-primary"
                  data-testid="wb-sysproxy-drift-restore"
                  disabled={busy}
                  onclick={() => void onToggleSysproxy()}
                >
                  {t('rule.enable')}
                </button>
              {/if}
            </div>
          </section>
        {/if}

        <!-- Proxy Protocol Switch -->
        <section class="wb-card">
          <div class="wb-card-head">
            <span class="wb-card-title">{t('diff.ov_protocol')}</span>
            {#if listenAddr}
              <span class="wb-card-mono wb-mono">{listenAddr}</span>
            {/if}
          </div>
          <div class="wb-seg" role="group" aria-label={t('diff.ov_protocol')}>
            <button
              type="button"
              class="wb-seg-btn"
              class:wb-seg-btn-active={proxyType === 'http'}
              data-testid="wb-sysproxy-proto-http"
              aria-pressed={proxyType === 'http'}
              onclick={() => void patchConfig({ proxyType: 'http' })}
            >
              {t('menu.proxy.web')}
            </button>
            <button
              type="button"
              class="wb-seg-btn"
              class:wb-seg-btn-active={proxyType === 'socks5'}
              data-testid="wb-sysproxy-proto-socks5"
              aria-pressed={proxyType === 'socks5'}
              disabled={socks5AuthBlocked && proxyType !== 'socks5'}
              data-tip={socks5AuthBlocked ? t('fcp.socks_auth_dis') : undefined}
              onclick={() => void patchConfig({ proxyType: 'socks5' })}
            >
              {t('menu.proxy.socks')}
            </button>
          </div>
          {#if socks5AuthBlocked}
            <p class="wb-mutex-hint" data-testid="wb-sysproxy-socks-mutex">
              {t('fcp.socks_auth_dis')}
            </p>
          {/if}
        </section>

        <!-- Proxy Rule & Options -->
        <section class="wb-card">
          <div class="wb-card-head">
            <span class="wb-card-title">{t('menu.proxy.rules')}</span>
          </div>
          <div class="wb-seg wb-seg-3" role="group" aria-label={t('menu.proxy.rules')}>
            {#each [1, 2, 3] as n (n)}
              <button
                type="button"
                class="wb-seg-btn wb-tabular"
                class:wb-seg-btn-active={sysProxyRule === n}
                data-testid="wb-sysproxy-rule-{n}"
                aria-pressed={sysProxyRule === n}
                onclick={() => void patchConfig({ sysProxyRule: n as 1 | 2 | 3 }, t('up.rule_switched', { n }))}
              >
                {t('up.rule_idx', { n })}
              </button>
            {/each}
          </div>

          <label class="wb-check-row">
            <input
              type="checkbox"
              data-testid="wb-sysproxy-auto"
              checked={sysProxyAuto}
              onchange={(e) =>
                void patchConfig({ sysProxyAuto: (e.currentTarget as HTMLInputElement).checked })}
            />
            <span>{t('menu.proxy.auto_enable')}</span>
          </label>

          <label class="wb-check-row">
            <input
              type="checkbox"
              data-testid="wb-sysproxy-loopback"
              checked={sysProxyLoopback}
              onchange={(e) => {
                const checked = (e.currentTarget as HTMLInputElement).checked;
                void patchConfig(
                  { sysProxyLoopback: checked },
                  t(checked ? 'up.loopback_on' : 'up.loopback_off'),
                );
              }}
            />
            <span>{t('menu.proxy.loopback')}</span>
          </label>
        </section>

        <!-- Custom Bypass Domain List -->
        <section class="wb-card">
          <div class="wb-card-head">
            <span class="wb-card-title">{t('ssl.col_host')}</span>
            <span class="wb-card-count wb-mono">{bypassDomains.length}</span>
          </div>

          <form class="wb-bypass-form" onsubmit={(e) => void handleAddBypass(e)}>
            <input
              type="text"
              class="wb-bypass-input wb-mono"
              data-testid="wb-sysproxy-bypass-input"
              aria-label={t('ssl.col_host')}
              placeholder="*.local / 10.0.0.0/8"
              bind:value={bypassInput}
            />
            <button
              type="submit"
              class="wb-add-btn"
              data-testid="wb-sysproxy-bypass-add"
              disabled={!bypassInput.trim()}
            >
              {t('fx.add')}
            </button>
          </form>

          {#if bypassDomains.length > 0}
            <div class="wb-chip-list" data-testid="wb-sysproxy-bypass-list">
              {#each bypassDomains as domain (domain)}
                <span class="wb-chip wb-mono" data-testid="wb-sysproxy-bypass-chip">
                  <span>{domain}</span>
                  <button
                    type="button"
                    class="wb-chip-del"
                    data-testid="wb-sysproxy-bypass-remove"
                    aria-label={t('common.delete')}
                    onclick={() => void handleRemoveBypass(domain)}
                  >
                    <Icon name="ic_close" />
                  </button>
                </span>
              {/each}
            </div>
          {/if}
        </section>

        <!-- Force Reset Button -->
        <button
          type="button"
          class="wb-reset-btn"
          data-testid="wb-sysproxy-reset"
          disabled={busy}
          onclick={() => void handleReset()}
        >
          <Icon name="ic_action_refresh" />
          <span>{t('menu.proxy.reset_direct')}</span>
        </button>
      </div>

      <!-- Bottom Linked SSL Status Card -->
      <section class="wb-card wb-ssl-card" data-testid="wb-sysproxy-ssl-card">
        <div class="wb-card-head">
          <span class="wb-ssl-state" class:wb-ssl-state-on={sslEnabled}>
            <span class="wb-ssl-dot" aria-hidden="true"></span>
            <span>{t('fx.ssl_proxy')}</span>
          </span>
          <span class="wb-card-count">{sslEnabled ? t('aic.on') : t('di.tcp_closed')}</span>
        </div>
        <button
          type="button"
          class="wb-link-btn"
          data-testid="wb-sysproxy-open-ssl"
          onclick={() => void openSSLWin()}
        >
          <span>{t('win.title.sslwin')}</span>
          <Icon name="ic_action_export" />
        </button>
      </section>
    </div>
  </aside>
</div>

<style>
  .wb-drawer-shell {
    display: flex;
    align-items: stretch;
    min-height: 0;
    flex-shrink: 0;
  }

  .wb-drawer-dragging {
    user-select: none;
  }

  .wb-drawer-splitter {
    position: relative;
    width: 6px;
    flex: 0 0 6px;
    cursor: col-resize;
    background: transparent;
    border: 0;
    outline: none;
  }

  .wb-drawer-splitter::before {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    width: 3px;
    height: 36px;
    border-radius: var(--wb-r-full);
    background: var(--wb-outline-variant);
    transform: translate(-50%, -50%);
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-drawer-splitter:hover::before,
  .wb-drawer-splitter:focus-visible::before,
  .wb-drawer-dragging .wb-drawer-splitter::before {
    background: var(--wb-primary);
  }

  .wb-drawer {
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-radius: var(--wb-r-lg);
    background: var(--wb-surface-container-low);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-card, 0 1px 2px rgba(0, 0, 0, 0.18));
    overflow: hidden;
  }

  .wb-drawer-head {
    height: 42px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 var(--wb-space-sm);
    background: var(--wb-surface-container-lowest);
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .wb-drawer-title-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .wb-drawer-title {
    font-size: var(--wb-fs-title);
    font-weight: 600;
    color: var(--wb-on-surface);
    white-space: nowrap;
  }

  .wb-drawer-pill {
    padding: 1px 7px;
    border: 1px solid transparent;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .wb-drawer-pill-on {
    background: var(--wb-success-container);
    color: var(--wb-on-success-container);
    border-color: color-mix(in srgb, var(--wb-success) 26%, transparent);
  }

  .wb-switch {
    position: relative;
    width: 28px;
    height: 16px;
    padding: 0;
    border: 0;
    border-radius: var(--wb-r-full);
    background: var(--wb-outline);
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
    outline: none;
  }

  .wb-switch-on {
    background: var(--wb-success);
  }

  .wb-switch:focus-visible {
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-switch-thumb {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 12px;
    height: 12px;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container-lowest);
    box-shadow: var(--wb-shadow-pill);
    transition: transform var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-switch-on .wb-switch-thumb {
    transform: translateX(12px);
  }

  .wb-drawer-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .wb-icon-btn {
    width: 26px;
    height: 26px;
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
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-icon-btn:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-icon-btn:focus-visible {
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-icon-btn :global(svg) {
    width: 13px;
    height: 13px;
  }

  .wb-drawer-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: var(--wb-space-sm);
    padding: var(--wb-space-sm);
    background: var(--wb-surface-container-low);
  }

  .wb-drawer-stack {
    display: flex;
    flex-direction: column;
    gap: var(--wb-space-xs);
  }

  .wb-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    border-radius: var(--wb-r-md);
    background: var(--wb-surface-container-lowest);
    border: 1px solid var(--wb-outline-variant);
  }

  .wb-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .wb-card-title {
    font-size: var(--wb-fs-sm);
    font-weight: 600;
    color: var(--wb-on-surface);
  }

  .wb-card-mono {
    font-size: var(--wb-fs-xs);
    color: var(--wb-success);
  }

  .wb-card-count {
    font-size: var(--wb-fs-xs);
    font-variant-numeric: tabular-nums;
    color: var(--wb-on-surface-variant);
  }

  .wb-seg {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 2px;
    padding: 2px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container);
    border: 1px solid var(--wb-outline-variant);
  }

  .wb-seg-3 {
    grid-template-columns: repeat(3, 1fr);
  }

  .wb-seg-btn {
    height: 26px;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    cursor: pointer;
    outline: none;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      box-shadow var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-seg-btn:hover:not(:disabled) {
    color: var(--wb-on-surface);
  }

  .wb-seg-btn-active,
  .wb-seg-btn-active:hover:not(:disabled) {
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    font-weight: 600;
    box-shadow: var(--wb-shadow-pill);
  }

  .wb-seg-btn:focus-visible {
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-check-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface);
    cursor: pointer;
  }

  .wb-check-row input[type='checkbox'] {
    accent-color: var(--wb-primary);
    cursor: pointer;
  }

  .wb-bypass-form {
    display: flex;
    gap: 6px;
  }

  .wb-bypass-input {
    flex: 1 1 auto;
    min-width: 0;
    height: 28px;
    padding: 0 8px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    outline: none;
    transition:
      border-color var(--wb-dur-state) var(--wb-ease-state),
      box-shadow var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-bypass-input:focus {
    border-color: var(--wb-primary);
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-add-btn {
    height: 28px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--wb-r-sm);
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-add-btn:hover:not(:disabled) {
    background: var(--wb-accent-hover);
  }

  .wb-add-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .wb-chip-list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .wb-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 4px 2px 8px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container);
    border: 1px solid var(--wb-outline-variant);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
  }

  .wb-chip-del {
    width: 16px;
    height: 16px;
    padding: 0;
    border: 0;
    border-radius: var(--wb-r-xs);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-chip-del:hover {
    background: var(--wb-error-container);
    color: var(--wb-error);
  }

  .wb-chip-del :global(svg) {
    width: 10px;
    height: 10px;
  }

  .wb-reset-btn {
    height: 30px;
    padding: 0 10px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    cursor: pointer;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      border-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-reset-btn:hover:not(:disabled) {
    background: var(--wb-error-container);
    border-color: color-mix(in srgb, var(--wb-error) 36%, transparent);
    color: var(--wb-on-error-container);
  }

  .wb-reset-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .wb-reset-btn :global(svg) {
    width: 13px;
    height: 13px;
  }

  .wb-ssl-card {
    flex-shrink: 0;
  }

  .wb-ssl-state {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--wb-fs-sm);
    font-weight: 500;
    color: var(--wb-on-surface-variant);
  }

  .wb-ssl-state-on {
    color: var(--wb-success);
  }

  .wb-ssl-dot {
    width: 7px;
    height: 7px;
    border-radius: var(--wb-r-full);
    background: currentColor;
  }

  .wb-ssl-state-on .wb-ssl-dot {
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--wb-success) 16%, transparent);
  }

  .wb-link-btn {
    height: 30px;
    padding: 0 10px;
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
    color: var(--wb-primary);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    cursor: pointer;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      border-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-link-btn:hover {
    background: var(--wb-primary-container);
    border-color: color-mix(in srgb, var(--wb-primary) 28%, transparent);
    color: var(--wb-on-primary-container);
  }

  .wb-link-btn :global(svg) {
    width: 13px;
    height: 13px;
  }

  .wb-alert-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--wb-r-md);
    background: var(--wb-warning-container);
    border: 1px solid color-mix(in srgb, var(--wb-warning) 36%, transparent);
    color: var(--wb-on-warning-container);
    font-size: var(--wb-fs-xs);
    line-height: 1.45;
  }

  .wb-alert-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .wb-alert-btn {
    height: 24px;
    padding: 0 8px;
    border-radius: var(--wb-r-xs);
    border: 1px solid color-mix(in srgb, var(--wb-warning) 42%, transparent);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    cursor: pointer;
  }

  .wb-alert-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .wb-alert-btn-primary {
    background: var(--wb-primary);
    border-color: var(--wb-primary);
    color: var(--wb-on-primary);
  }

  .wb-mutex-hint {
    margin: 0;
    font-size: var(--wb-fs-xs);
    color: var(--wb-warning);
  }

  .wb-seg-btn:disabled {
    opacity: 0.48;
    cursor: not-allowed;
  }
</style>
