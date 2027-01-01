// ============================================================
// Shared contract types for the Precision Workbench shell (Spec #1).
// Extension points used by Ticket #3 (12-tool registry / right rail /
// sysproxy drawer), Ticket #4 (sidebar / SSE virtual list), and Ticket #5
// (detail inspector).
// ============================================================
import type { I18nKey } from './i18n.svelte';
import type { IconName } from './ui/icon-names';

export type WorkbenchView =
  | 'workbench'
  | 'collections'
  | 'environments'
  | 'stats'
  | 'history'
  | 'settings';

export interface WorkbenchNavItem {
  id: WorkbenchView;
  icon: IconName;
  labelKey: I18nKey;
  testId: string;
}

export const WORKBENCH_PRIMARY_VIEWS: readonly WorkbenchNavItem[] = [
  { id: 'workbench', icon: 'ic_tab_capture', labelKey: 'tool.workbench', testId: 'wb-rail-workbench' },
  { id: 'collections', icon: 'ic_tab_collection', labelKey: 'tool.collections', testId: 'wb-rail-collections' },
  { id: 'environments', icon: 'ic_tab_variable', labelKey: 'tool.envs', testId: 'wb-rail-environments' },
  { id: 'stats', icon: 'ui_stats', labelKey: 'tool.stats', testId: 'wb-rail-stats' },
  { id: 'history', icon: 'ic_tab_history', labelKey: 'tool.history', testId: 'wb-rail-history' },
] as const;

export const WORKBENCH_SETTINGS_ITEM: WorkbenchNavItem = {
  id: 'settings',
  icon: 'ic_tab_settings',
  labelKey: 'tool.settings',
  testId: 'wb-rail-settings',
};

export interface WorkbenchStatus {
  listening: boolean;
  capturing: boolean;
  listenAddr: string;
  systemProxy: boolean;
  sslEnabled: boolean;
  totalCount: number;
  visibleCount: number;
  selectedCount: number;
  version: string;
}
