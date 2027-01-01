// ============================================================
// Main workbench entry (Spec #1 / Ticket #2).
//
// Follows the same shell-contract boot sequence as the /qr pilot entry:
//   scriptStart -> bootMarkFirstPaintAndFlush -> stale-hover / tip / toast
//   -> mount(App) -> bootMotion + bindMotionSync -> bootLocale + bindLocaleSync
//   -> bootTheme + bindThemeSync -> bindWorkbenchAccentSync -> hideBootMask.
// ============================================================
import { mount } from 'svelte';
// Cascade order: fonts -> legacy tokens -> code themes -> workbench tokens -> base -> boot -> primitives
import '../../styles/fonts.css';
import '../../styles/tokens.css';
import '../../styles/codethemes.css';
import '../../styles/workbench-tokens.css';
import '../../styles/base.css';
import '../../styles/boot.css';
import '../../styles/primitives.css';
import { bootMarkFirstPaintAndFlush, hideBootMask, markBoot } from '../../lib/boot';
import { bindLocaleSync, bootLocale, t } from '../../lib/i18n.svelte';
import { bindMotionSync, bootMotion } from '../../lib/motion';
import { bindThemeSync, bootTheme } from '../../lib/theme';
import { installStaleHover } from '../../lib/ui/stale-hover';
import { mountTip } from '../../lib/ui/tip';
import { mountToast } from '../../lib/ui/toast';
import { bindWorkbenchAccentSync, capturePreBootAccentSnapshot } from '../../lib/workbench-accent-sync';
import App from './App.svelte';

markBoot('scriptStart');
bootMarkFirstPaintAndFlush();

installStaleHover();
mountTip();
mountToast();

mount(App, { target: document.body });

async function boot(): Promise<void> {
  markBoot('initStart');
  capturePreBootAccentSnapshot();
  bootMotion();
  bindMotionSync();
  await bootLocale();
  const bootText = document.getElementById('bootText');
  if (bootText) bootText.textContent = t('boot.loading');
  bindLocaleSync();
  await bootTheme();
  markBoot('themeLoaded');
  bindThemeSync();
  bindWorkbenchAccentSync();
  markBoot('mainReady');
  hideBootMask();
  markBoot('bootMaskHidden');
}

void boot();
