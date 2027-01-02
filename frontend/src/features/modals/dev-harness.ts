// ============================================================
// E2E / Dev Harness Helper (NOT imported by production entries)
// Provides a Vite-resolved module URL so Playwright can mount
// DialogHost, SystemModalsHost, and 4-tier ModalShell instances
// against the live Go uisrv proxy without modifying App.svelte.
// ============================================================
import { createRawSnippet, mount, unmount } from 'svelte';
import DialogHost from '../../lib/ui/DialogHost.svelte';
import ModalShell from '../../lib/ui/ModalShell.svelte';
import SystemModalsHost from './SystemModalsHost.svelte';
import * as bus from './modal-bus';

export type ModalTier = 'compact' | 'rule-list' | 'rich' | 'sub-modal';

export interface TierModalHandle {
  unmount: () => Promise<void>;
}

export function mountHosts(): typeof bus {
  // App.svelte already mounts singleton DialogHost & SystemModalsHost inside wb-root.
  if (!document.querySelector('[data-testid="wb-root"]')) {
    mount(DialogHost, { target: document.body });
    mount(SystemModalsHost, { target: document.body });
    bus.resetModalBusForTest();
  }
  return bus;
}

export function mountTierModal(opts: {
  tier: ModalTier;
  testId: string;
  dirty?: boolean;
  btnId: string;
  onClose?: () => void;
}): TierModalHandle {
  const children = createRawSnippet(() => ({
    render: () =>
      `<div><input type="text" data-testid="${opts.btnId}-input" aria-label="Test input" /><button type="button" data-testid="${opts.btnId}">Action</button></div>`,
  }));
  const comp = mount(ModalShell, {
    target: document.body,
    props: {
      open: true,
      tier: opts.tier,
      testId: opts.testId,
      title: `Title ${opts.tier}`,
      dirty: Boolean(opts.dirty),
      children,
      onClose: opts.onClose,
    },
  });
  return {
    unmount: async () => {
      await unmount(comp);
    },
  };
}
