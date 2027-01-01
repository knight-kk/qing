<script lang="ts">
  // Listen IP Switcher Popover backed by GET /api/network and POST /api/proxy/config.
  // Built on lib/ui/Popover.svelte (no position:fixed / no document listeners).
  import { postJSON } from '../../lib/api/http';
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import Popover from '../../lib/ui/Popover.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import { fetchNetworkInterfaces, type NetworkLocalIP } from '../workbench/tools-api';

  interface Props {
    open?: boolean;
    anchor?: HTMLElement | null;
    currentIP?: string;
    currentPort?: number;
    onSelectIP?: (ip: string) => void;
    onOpenPortEditor?: () => void;
    onClose?: () => void;
  }

  let {
    open = $bindable(false),
    anchor = null,
    currentIP = '127.0.0.1',
    currentPort = 9000,
    onSelectIP,
    onOpenPortEditor,
    onClose,
  }: Props = $props();

  let ips = $state<NetworkLocalIP[]>([]);
  let activeIP = $state('127.0.0.1');
  let loading = $state(false);
  let busy = $state(false);

  $effect(() => {
    if (!open) return;
    activeIP = currentIP;
    loading = true;
    void fetchNetworkInterfaces()
      .then((res) => {
        ips = Array.isArray(res?.ips) ? res.ips : [];
        if (res?.config?.listenIP) activeIP = res.config.listenIP;
      })
      .catch(() => {})
      .finally(() => {
        loading = false;
      });
  });

  async function selectIP(ip: string): Promise<void> {
    if (busy || ip === activeIP) {
      open = false;
      onClose?.();
      return;
    }
    busy = true;
    try {
      const res = await postJSON<{ ok?: boolean; error?: string }>('/api/proxy/config', {
        listenIP: ip,
      });
      if (res && res.ok === false) {
        toast(res.error || t('cap.op_failed'));
        return;
      }
      activeIP = ip;
      toast(t('cap.listening', { addr: `${ip}:${currentPort}` }));
      onSelectIP?.(ip);
      open = false;
      onClose?.();
    } catch (err) {
      toastError(t('cap.op_failed'), err);
    } finally {
      busy = false;
    }
  }
</script>

<Popover
  bind:open
  {anchor}
  placement="bottom-start"
  offset={6}
  minWidth="240px"
  maxWidth="340px"
  testId="listen-ip-popover"
  role="menu"
  ariaLabel={t('cap.listening', { addr: `${activeIP}:${currentPort}` })}
  onClose={() => onClose?.()}
>
  <div class="lip-wrap">
    {#if loading && ips.length === 0}
      <div class="lip-empty">{t('boot.loading')}</div>
    {:else}
      <button
        type="button"
        class="lip-item"
        role="menuitemradio"
        aria-checked={activeIP === '0.0.0.0'}
        data-testid="listen-ip-0.0.0.0"
        disabled={busy}
        onclick={() => void selectIP('0.0.0.0')}
      >
        <span class="lip-check" aria-hidden="true">
          {#if activeIP === '0.0.0.0'}<Icon name="ui_check" />{/if}
        </span>
        <span class="lip-ip">0.0.0.0</span>
        <span class="lip-tag">LAN</span>
      </button>

      {#each ips as entry (entry.ip)}
        <button
          type="button"
          class="lip-item"
          role="menuitemradio"
          aria-checked={activeIP === entry.ip}
          data-testid="listen-ip-{entry.ip}"
          disabled={busy}
          onclick={() => void selectIP(entry.ip)}
        >
          <span class="lip-check" aria-hidden="true">
            {#if activeIP === entry.ip}<Icon name="ui_check" />{/if}
          </span>
          <span class="lip-ip">{entry.ip}</span>
          {#if entry.iface}
            <span class="lip-tag">{entry.iface}</span>
          {/if}
        </button>
      {/each}
    {/if}

    {#if onOpenPortEditor}
      <div class="lip-sep" role="separator"></div>
      <button
        type="button"
        class="lip-item"
        role="menuitem"
        data-testid="listen-ip-edit-port"
        onclick={() => {
          open = false;
          onClose?.();
          onOpenPortEditor?.();
        }}
      >
        <span class="lip-check" aria-hidden="true"></span>
        <span class="lip-ip">{t('menu.proxy.edit_port')}</span>
        <span class="lip-tag">:{currentPort}</span>
      </button>
    {/if}
  </div>
</Popover>

<style>
  .lip-wrap {
    display: flex;
    flex-direction: column;
    padding: 4px;
    min-width: 230px;
  }

  .lip-item {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-height: 28px;
    padding: 0 8px;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-sm);
    text-align: left;
    cursor: pointer;
  }

  .lip-item:hover:not(:disabled) {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .lip-check {
    width: 14px;
    height: 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .lip-check :global(svg) {
    width: 13px;
    height: 13px;
  }

  .lip-ip {
    flex: 1 1 auto;
    font-variant-numeric: tabular-nums;
  }

  .lip-tag {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    flex-shrink: 0;
  }

  .lip-item:hover .lip-tag {
    color: inherit;
    opacity: 0.8;
  }

  .lip-sep {
    height: 1px;
    margin: 4px 6px;
    background: var(--wb-outline-variant);
  }

  .lip-empty {
    padding: 10px 8px;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    text-align: center;
  }
</style>
