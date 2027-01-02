import { mount } from 'svelte';
import '../../styles/fonts.css';
import '../../styles/tokens.css';
import '../../styles/codethemes.css';
import '../../styles/workbench-tokens.css';
import '../../styles/base.css';
import '../../styles/boot.css';
import '../../styles/primitives.css';
import '../../features/rules/rules.css';
import { bootMarkFirstPaintAndFlush, hideBootMask, markBoot } from '../../lib/boot';
import { bindLocaleSync, bootLocale, t } from '../../lib/i18n.svelte';
import { bindMotionSync, bootMotion } from '../../lib/motion';
import { bindThemeSync, bootTheme } from '../../lib/theme';
import { installStaleHover } from '../../lib/ui/stale-hover';
import { mountTip } from '../../lib/ui/tip';
import { mountToast } from '../../lib/ui/toast';
import RulesStandaloneApp from './RulesStandaloneApp.svelte';

markBoot('scriptStart');
bootMarkFirstPaintAndFlush();
installStaleHover();
mountTip();
mountToast();

const target = document.getElementById('app') ?? document.body;
mount(RulesStandaloneApp, { target });

async function boot(): Promise<void> {
  markBoot('initStart');
  bootMotion();
  bindMotionSync();
  await bootLocale();
  const bootText = document.getElementById('bootText');
  if (bootText) bootText.textContent = t('boot.loading');
  bindLocaleSync();
  await bootTheme();
  bindThemeSync();
  hideBootMask();
}

void boot();
