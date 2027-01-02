// ============================================================
// Canonical Menu Actions Model (M1-Parity #19)
//
// Single source of truth powering:
//   1. macOS native menu bridge (`mac-menu-bridge.ts`)
//   2. Windows / no-shell 7-group menu bar (`DesktopMenuBar.svelte`)
//   3. Command Palette (`CommandPalette.svelte`)
//
// Covers 50+ canonical action IDs, 7 codec groups (`/tool?id=*`),
// checkable/disabled state resolution, and fuzzy/substring filtering.
// Zero hardcoded CJK; all labels use t(...) from zh-CN.json.
// ============================================================
import { t } from '../../lib/i18n.svelte';
import type { ContextMenuItem } from '../../lib/ui/context-menu-types';
import { getShortcutRegistry, type ShortcutRegistry } from './shortcuts';

export type MenuGroupId = 'file' | 'tools' | 'view' | 'debug' | 'proxy' | 'cert' | 'help';

export interface RecentFileEntry {
  path: string;
  name: string;
  abs?: boolean;
}

export interface MenuStateSnapshot {
  sidebarOpen: boolean;
  layout: 'horizontal' | 'vertical';
  toolLayout?: 'rail' | 'topbar';
  zen: boolean;
  turbo: boolean;
  incognito: boolean;
  capturing: boolean;
  sysProxyOn: boolean;
  autoDebug: boolean;
  proxyType: 'http' | 'socks5';
  sysProxyRule: 1 | 2 | 3;
  sysProxyLoopback: boolean;
  dnsCacheEnabled: boolean;
  sslEnabled: boolean;
  recentFiles: RecentFileEntry[];
  ruleEnabled?: Partial<Record<MenuRuleKind, boolean>>;
}

export type MenuRuleKind =
  | 'mirror'
  | 'gateway'
  | 'rewrite'
  | 'breakpoint'
  | 'script'
  | 'reverseproxy'
  | 'throttle'
  | 'hosts';

export interface MenuActionDef {
  readonly id: string;
  readonly group: MenuGroupId;
  readonly label: (state: MenuStateSnapshot) => string;
  readonly shortcutId?: string;
  readonly shortcutText?: string;
  readonly keywords?: readonly string[];
  readonly arg?: string;
  readonly checked?: (state: MenuStateSnapshot) => boolean;
  readonly disabled?: (state: MenuStateSnapshot) => boolean;
  readonly disabledReason?: (state: MenuStateSnapshot) => string;
  readonly keepOpen?: boolean;
}

export interface ResolvedMenuAction {
  id: string;
  group: MenuGroupId;
  groupLabel: string;
  label: string;
  shortcut: string;
  checked?: boolean;
  disabled: boolean;
  disabledReason?: string;
  keepOpen?: boolean;
  arg?: string;
  keywords: readonly string[];
}

export interface MenuActionDispatcher {
  // File
  newRequest?: (mode: 'http' | 'raw' | 'ws') => void | Promise<void>;
  openFile?: () => void | Promise<void>;
  openRecent?: (path: string) => void | Promise<void>;
  openClipboard?: () => void | Promise<void>;
  openExportData?: () => void | Promise<void>;
  openImportData?: () => void | Promise<void>;
  closeTab?: () => void | Promise<void>;
  closeAllTabs?: () => void | Promise<void>;
  quit?: () => void | Promise<void>;

  // Tools
  openCommandPalette?: () => void | Promise<void>;
  openToolWindow?: (
    kind:
      | 'terminal'
      | 'codec'
      | 'devtools'
      | 'ipquery'
      | 'curlopt'
      | 'reverseproxy'
      | 'upstream'
      | 'shortcuts'
      | 'grpc'
      | 'protobuf'
      | 'diff',
    tab?: string,
  ) => void | Promise<void>;
  openToolPage?: (id: string, params?: Record<string, string>) => void | Promise<void>;
  openCodec?: (op: string, algo: string) => void | Promise<void>;
  openScriptEnv?: () => void | Promise<void>;
  openMcp?: () => void | Promise<void>;
  openAccessTokens?: () => void | Promise<void>;
  openQR?: () => void | Promise<void>;

  // View
  switchToolRail?: (pane: 'workbench' | 'collections' | 'envs' | 'history' | 'devices') => void | Promise<void>;
  toggleSidebar?: () => void | Promise<void>;
  toggleLayout?: () => void | Promise<void>;
  toggleToolLayout?: (mode?: 'rail' | 'topbar') => void | Promise<void>;
  toggleZen?: () => void | Promise<void>;
  openQuickBar?: () => void | Promise<void>;
  openShortcuts?: () => void | Promise<void>;
  zoomStep?: (delta: 1 | -1) => void | Promise<void>;
  zoomReset?: () => void | Promise<void>;

  // Debug
  toggleCapture?: () => void | Promise<void>;
  openSSL?: () => void | Promise<void>;
  openSSLAutoBypass?: () => void | Promise<void>;
  ruleAction?: (kind: MenuRuleKind, subId: string) => void | Promise<void>;
  accessControlAction?: (arg: string) => void | Promise<void>;
  deviceAction?: (arg: string) => void | Promise<void>;
  dnsCacheAction?: (arg: '__toggle' | '__clear') => void | Promise<void>;
  toggleTurbo?: () => void | Promise<void>;
  toggleIncognito?: () => void | Promise<void>;

  // Proxy
  toggleSysProxy?: () => void | Promise<void>;
  toggleAutoDebug?: () => void | Promise<void>;
  openPortEditor?: () => void | Promise<void>;
  setProxyType?: (type: 'http' | 'socks5') => void | Promise<void>;
  setProxyRule?: (ruleId: string) => void | Promise<void>;
  toggleLoopback?: () => void | Promise<void>;
  upstreamAction?: (arg: string) => void | Promise<void>;

  // Cert
  openCertManage?: () => void | Promise<void>;
  installCert?: (target: 'local' | 'android' | 'ios' | 'firefox' | 'java') => void | Promise<void>;
  exportCert?: (fmt: string) => void | Promise<void>;

  // Help
  openDocs?: () => void | Promise<void>;
  openFeedback?: () => void | Promise<void>;
  openAbout?: () => void | Promise<void>;
  openUpdateCheck?: () => void | Promise<void>;
  openSettings?: (goto?: string) => void | Promise<void>;

  // Optional toast hook for disabled reasons / fallback
  notify?: (message: string) => void;
}

export interface CodecEntry {
  readonly id: string;
  readonly label: () => string;
}

export type CodecGroupKey = 'decode' | 'encode' | 'hash' | 'hmac' | 'encrypt' | 'decrypt' | 'view';

export const CODEC_SUB: Record<CodecGroupKey, readonly CodecEntry[]> = {
  decode: [
    { id: 'base64', label: () => 'Base64' },
    { id: 'url', label: () => 'URL' },
    { id: 'hex', label: () => 'Hex' },
    { id: 'html', label: () => t('codec.html_entity') },
    { id: 'unicode', label: () => t('codec.unicode_esc') },
    { id: 'jwt', label: () => 'JWT' },
    { id: 'qrcode', label: () => t('codec.qrcode') },
  ],
  encode: [
    { id: 'base64', label: () => 'Base64' },
    { id: 'url', label: () => 'URL' },
    { id: 'hex', label: () => 'Hex' },
    { id: 'html', label: () => t('codec.html_entity') },
    { id: 'unicode', label: () => t('codec.unicode_esc') },
  ],
  hash: [
    { id: 'md5', label: () => 'MD5' },
    { id: 'sha1', label: () => 'SHA-1' },
    { id: 'sha224', label: () => 'SHA-224' },
    { id: 'sha256', label: () => 'SHA-256' },
    { id: 'sha384', label: () => 'SHA-384' },
    { id: 'sha512', label: () => 'SHA-512' },
    { id: 'sha512_224', label: () => 'SHA-512/224' },
    { id: 'sha512_256', label: () => 'SHA-512/256' },
  ],
  hmac: [
    { id: 'md5', label: () => 'MD5' },
    { id: 'sha1', label: () => 'SHA-1' },
    { id: 'sha224', label: () => 'SHA-224' },
    { id: 'sha256', label: () => 'SHA-256' },
    { id: 'sha384', label: () => 'SHA-384' },
    { id: 'sha512', label: () => 'SHA-512' },
    { id: 'sha512_224', label: () => 'SHA-512/224' },
    { id: 'sha512_256', label: () => 'SHA-512/256' },
  ],
  encrypt: [
    { id: 'aes', label: () => 'AES' },
    { id: 'des', label: () => 'DES' },
    { id: '3des', label: () => '3DES' },
  ],
  decrypt: [
    { id: 'aes', label: () => 'AES' },
    { id: 'des', label: () => 'DES' },
    { id: '3des', label: () => '3DES' },
  ],
  view: [
    { id: 'json_fmt', label: () => t('codec.json_fmt') },
    { id: 'json_esc', label: () => t('codec.json_esc') },
    { id: 'json_unesc', label: () => t('codec.json_unesc') },
    { id: 'xml_fmt', label: () => t('codec.xml_fmt') },
  ],
};

export const MENU_GROUP_ORDER: readonly MenuGroupId[] = [
  'file',
  'tools',
  'view',
  'debug',
  'proxy',
  'cert',
  'help',
] as const;

export function menuGroupLabel(group: MenuGroupId): string {
  switch (group) {
    case 'file':
      return t('menu.file');
    case 'tools':
      return t('menu.tools');
    case 'view':
      return t('menu.view');
    case 'debug':
      return t('menu.debug');
    case 'proxy':
      return t('menu.proxy');
    case 'cert':
      return t('menu.cert');
    case 'help':
      return t('menu.help');
  }
}

export function createDefaultMenuState(): MenuStateSnapshot {
  return {
    sidebarOpen: true,
    layout: 'horizontal',
    zen: false,
    turbo: false,
    incognito: false,
    capturing: false,
    sysProxyOn: false,
    autoDebug: false,
    proxyType: 'http',
    sysProxyRule: 1,
    sysProxyLoopback: true,
    dnsCacheEnabled: true,
    sslEnabled: false,
    recentFiles: [],
    ruleEnabled: {},
  };
}

/**
 * 58 canonical menu actions covering macOS native menu bridge (`__qingRunNativeMenuAction`),
 * Windows 7-group menu bar, and Command Palette.
 */
export const MENU_ACTIONS: readonly MenuActionDef[] = [
  // File (9)
  { id: 'file.newHttp', group: 'file', label: () => t('menu.file.new_http'), shortcutId: 'file.newHttp', keywords: ['new', 'http', 'request'] },
  { id: 'file.newRaw', group: 'file', label: () => t('menu.file.new_raw'), shortcutId: 'file.newRaw', keywords: ['new', 'raw', 'http'] },
  { id: 'file.newWs', group: 'file', label: () => t('menu.file.new_ws'), shortcutId: 'file.newWs', keywords: ['new', 'websocket', 'ws'] },
  { id: 'file.open', group: 'file', label: () => t('menu.file.open'), shortcutId: 'file.open', keywords: ['open', 'file', 'har'] },
  { id: 'file.openClipboard', group: 'file', label: () => t('menu.file.open_clip'), shortcutId: 'file.openClipboard', keywords: ['clipboard', 'paste', 'curl'] },
  { id: 'file.exportData', group: 'file', label: () => t('datatransfer.menu_export'), keywords: ['export', 'backup', 'data'] },
  { id: 'file.importData', group: 'file', label: () => t('datatransfer.menu_import'), keywords: ['import', 'restore', 'data'] },
  { id: 'file.closeTab', group: 'file', label: () => t('menu.file.close_tab'), shortcutId: 'file.closeTab', keywords: ['close', 'tab'] },
  { id: 'file.closeAllTabs', group: 'file', label: () => t('menu.file.close_all_tabs'), shortcutId: 'file.closeAllTabs', keywords: ['close', 'all', 'tabs'] },
  { id: 'file.quit', group: 'file', label: () => t('menu.file.quit'), shortcutId: 'app.quit', keywords: ['quit', 'exit'] },

  // Tools (12)
  { id: 'tools.palette', group: 'tools', label: () => t('menu.tools.cmd_palette'), shortcutId: 'tools.palette', keywords: ['command', 'palette', 'search'] },
  { id: 'tools.terminal', group: 'tools', label: () => t('menu.tools.terminal'), shortcutId: 'tools.terminal', keywords: ['terminal', 'shell'] },
  { id: 'tools.scriptEnv', group: 'tools', label: () => t('menu.tools.script_env'), shortcutId: 'tools.scriptEnv', keywords: ['script', 'env', 'runtime', 'python', 'node'] },
  { id: 'tools.mcp', group: 'tools', label: () => 'MCP', shortcutId: 'tools.mcp', keywords: ['mcp', 'ai', 'server'] },
  { id: 'tools.curlOpt', group: 'tools', label: () => t('menu.tools.curl_opt'), shortcutId: 'tools.curlOpt', keywords: ['curl', 'options'] },
  { id: 'tools.grpc', group: 'tools', label: () => 'gRPC', shortcutId: 'tools.grpc', keywords: ['grpc', 'rpc'] },
  { id: 'tools.protobuf', group: 'tools', label: () => 'Protobuf', shortcutId: 'tools.protobuf', keywords: ['protobuf', 'proto'] },
  { id: 'tools.accessToken', group: 'tools', label: () => t('menu.tools.token'), shortcutId: 'tools.tokens', keywords: ['token', 'auth', 'mcp'] },
  { id: 'tools.timestamp', group: 'tools', label: () => t('menu.tools.ts'), shortcutId: 'tools.timestamp', keywords: ['timestamp', 'date', 'epoch'] },
  { id: 'tools.uuid', group: 'tools', label: () => 'UUID', shortcutId: 'tools.uuid', keywords: ['uuid', 'guid'] },
  { id: 'tools.regex', group: 'tools', label: () => t('menu.tools.regex'), shortcutId: 'tools.regex', keywords: ['regex', 'regexp'] },
  { id: 'tools.qrcode', group: 'tools', label: () => t('menu.tools.qr'), shortcutId: 'tools.qrcode', keywords: ['qr', 'qrcode'] },
  { id: 'tools.ipquery', group: 'tools', label: () => t('menu.tools.ipquery'), shortcutId: 'tools.ipquery', keywords: ['ip', 'geo', 'lookup'] },

  // View (13)
  { id: 'view.workbench', group: 'view', label: () => t('menu.view.workbench'), shortcutId: 'view.workbench', keywords: ['workbench', 'f1'] },
  { id: 'view.collections', group: 'view', label: () => t('menu.view.collections'), shortcutId: 'view.collections', keywords: ['collections', 'f2'] },
  { id: 'view.envs', group: 'view', label: () => t('menu.view.envs'), shortcutId: 'view.envs', keywords: ['env', 'environment', 'f3'] },
  { id: 'view.history', group: 'view', label: () => t('menu.view.history'), shortcutId: 'view.history', keywords: ['history', 'f4'] },
  { id: 'view.devices', group: 'view', label: () => t('menu.view.devices'), shortcutId: 'view.devices', disabled: () => true, disabledReason: () => t('menu.view.devices_why'), keywords: ['devices', 'f5'] },
  { id: 'view.toolbox', group: 'view', label: () => t('menu.view.toolbox'), shortcutId: 'view.toolbox', keywords: ['codec', 'toolbox', 'f6'] },
  { id: 'view.toggleSidebar', group: 'view', label: (s) => t(s.sidebarOpen ? 'menu.view.collapse_sidebar' : 'menu.view.expand_sidebar'), shortcutId: 'view.sidebar', keywords: ['sidebar'] },
  { id: 'view.toggleLayout', group: 'view', label: (s) => t(s.layout === 'horizontal' ? 'menu.view.layout_v' : 'menu.view.layout_h'), shortcutId: 'view.layout', keywords: ['layout', 'split'] },
  { id: 'view.toggleToolLayout', group: 'view', label: (s) => t(s.toolLayout === 'topbar' ? 'menu.view.tool_layout_rail' : 'menu.view.tool_layout_topbar'), keywords: ['toolbar', 'rail', 'dock', 'topbar'] },
  { id: 'view.toggleZen', group: 'view', label: () => t('menu.view.zen'), shortcutId: 'view.zen', checked: (s) => s.zen, keywords: ['zen', 'fullscreen', 'f11'] },
  { id: 'view.quickbar', group: 'view', label: () => t('menu.view.quickbar'), shortcutId: 'view.quickbar', keywords: ['quickbar', 'toolbar', 'customize'] },
  { id: 'view.shortcuts', group: 'view', label: () => t('menu.view.shortcuts'), shortcutId: 'view.shortcuts', keywords: ['shortcuts', 'hotkey', 'keymap'] },
  { id: 'view.zoomIn', group: 'view', label: () => t('menu.view.zoom_in'), shortcutId: 'view.zoomIn', keywords: ['zoom', 'in', 'scale'] },
  { id: 'view.zoomOut', group: 'view', label: () => t('menu.view.zoom_out'), shortcutId: 'view.zoomOut', keywords: ['zoom', 'out', 'scale'] },
  { id: 'view.zoomReset', group: 'view', label: () => t('menu.view.zoom_reset'), shortcutId: 'view.zoomReset', keywords: ['zoom', 'reset', '100%'] },

  // Debug (10)
  { id: 'debug.run', group: 'debug', label: () => t('menu.debug.run'), shortcutId: 'debug.capture', checked: (s) => s.capturing, keepOpen: true, keywords: ['capture', 'record', 'start', 'stop'] },
  { id: 'debug.sslWin', group: 'debug', label: () => t('menu.debug.ssl'), shortcutId: 'debug.sslWin', checked: (s) => s.sslEnabled, keywords: ['ssl', 'tls', 'https', 'decrypt'] },
  { id: 'debug.sslAutoBypassWin', group: 'debug', label: () => t('menu.debug.ssl_autobypass'), shortcutId: 'debug.sslAutoBypassWin', keywords: ['ssl', 'bypass', 'pinning'] },
  { id: 'debug.dnsCache.toggle', group: 'debug', label: () => t('menu.debug.dns_cache_enable'), checked: (s) => s.dnsCacheEnabled, keepOpen: true, keywords: ['dns', 'cache', 'toggle'] },
  { id: 'debug.dnsCache.clear', group: 'debug', label: () => t('menu.debug.dns_cache_clear'), keywords: ['dns', 'cache', 'clear', 'flush'] },
  { id: 'debug.turbo', group: 'debug', label: () => t('menu.debug.turbo'), shortcutId: 'debug.turbo', checked: (s) => s.turbo, keepOpen: true, keywords: ['turbo', 'performance', 'f9'] },
  { id: 'debug.incognito', group: 'debug', label: () => t('menu.debug.incognito'), shortcutId: 'debug.incognito', checked: (s) => s.incognito, keepOpen: true, keywords: ['incognito', 'private', 'f10'] },
  { id: 'debug.hosts', group: 'debug', label: () => t('rule.label.hosts'), shortcutId: 'rule.hosts.manage', keywords: ['hosts', 'dns'] },
  { id: 'debug.reverseproxy', group: 'debug', label: () => t('rule.label.reverseproxy'), shortcutId: 'rule.rp.manage', keywords: ['reverse', 'proxy'] },
  { id: 'debug.reportServer', group: 'debug', label: () => t('menu.debug.report_srv'), disabled: () => true, disabledReason: () => t('menu.debug.report_srv_why'), keywords: ['report'] },

  // Proxy (7)
  { id: 'proxy.sysProxy', group: 'proxy', label: () => t('menu.proxy.system'), shortcutId: 'proxy.sysproxy', checked: (s) => s.sysProxyOn, keywords: ['system', 'proxy', 'f12'] },
  { id: 'proxy.autoDebug', group: 'proxy', label: () => t('menu.proxy.auto_enable'), shortcutId: 'proxy.autoDebug', checked: (s) => s.autoDebug, keywords: ['auto', 'debug'] },
  { id: 'proxy.editPort', group: 'proxy', label: () => t('menu.proxy.edit_port'), shortcutId: 'proxy.port', keywords: ['port', 'listen'] },
  { id: 'proxy.type.http', group: 'proxy', label: () => t('menu.proxy.web'), checked: (s) => s.proxyType !== 'socks5', arg: 'http', keywords: ['http', 'web', 'proxy'] },
  { id: 'proxy.type.socks5', group: 'proxy', label: () => t('menu.proxy.socks'), checked: (s) => s.proxyType === 'socks5', arg: 'socks5', keywords: ['socks', 'socks5', 'proxy'] },
  { id: 'proxy.loopback', group: 'proxy', label: () => t('menu.proxy.loopback'), checked: (s) => s.sysProxyLoopback, keywords: ['loopback', 'localhost'] },
  { id: 'proxy.upstream', group: 'proxy', label: () => t('menu.proxy.upstream'), shortcutId: 'proxy.upstreamWin', keywords: ['upstream', 'secondary', 'proxy'] },

  // Cert (9)
  { id: 'cert.manage', group: 'cert', label: () => t('menu.cert.manage'), shortcutId: 'cert.manage', keywords: ['ca', 'cert', 'certificate', 'trust'] },
  { id: 'cert.installLocal', group: 'cert', label: () => t('menu.cert.install_local'), keywords: ['cert', 'install', 'local', 'system'] },
  { id: 'cert.installAndroid', group: 'cert', label: () => t('menu.cert.install_android'), keywords: ['cert', 'install', 'android', 'adb'] },
  { id: 'cert.installIOS', group: 'cert', label: () => t('menu.cert.install_ios'), keywords: ['cert', 'install', 'ios', 'iphone'] },
  { id: 'cert.installFirefox', group: 'cert', label: () => t('menu.cert.install_firefox'), keywords: ['cert', 'install', 'firefox'] },
  { id: 'cert.installJavaVM', group: 'cert', label: () => t('menu.cert.install_java'), keywords: ['cert', 'install', 'java', 'jvm'] },
  { id: 'cert.ssl', group: 'cert', label: () => t('menu.cert.ssl'), keywords: ['ssl', 'tls'] },
  { id: 'cert.sslAutoBypass', group: 'cert', label: () => t('menu.cert.ssl_autobypass'), keywords: ['ssl', 'autobypass'] },

  // Help (4)
  { id: 'help.docs', group: 'help', label: () => t('menu.help.docs'), disabled: () => true, disabledReason: () => t('help.docs_checking'), keywords: ['docs', 'help'] },
  { id: 'help.feedback', group: 'help', label: () => t('menu.help.feedback'), shortcutId: 'help.feedback', keywords: ['feedback', 'issue', 'bug'] },
  { id: 'help.about', group: 'help', label: () => t('menu.help.about'), shortcutId: 'help.about', keywords: ['about', 'version'] },
  { id: 'help.checkUpdate', group: 'help', label: () => t('menu.help.check_update'), shortcutId: 'help.update', keywords: ['update', 'upgrade', 'version'] },
] as const;

export function resolveMenuActions(
  state: MenuStateSnapshot,
  shortcuts: ShortcutRegistry = getShortcutRegistry(),
): ResolvedMenuAction[] {
  return MENU_ACTIONS.map((def) => {
    const disabled = def.disabled ? def.disabled(state) : false;
    const shortcut = def.shortcutId
      ? shortcuts.getText(def.shortcutId)
      : def.shortcutText ?? '';
    return {
      id: def.id,
      group: def.group,
      groupLabel: menuGroupLabel(def.group),
      label: def.label(state),
      shortcut,
      checked: def.checked ? def.checked(state) : undefined,
      disabled,
      disabledReason: disabled && def.disabledReason ? def.disabledReason(state) : undefined,
      keepOpen: def.keepOpen,
      arg: def.arg,
      keywords: def.keywords ?? [],
    };
  });
}

function fuzzyScore(haystack: string, needle: string): number {
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase();
  if (!n) return 1;
  if (h === n) return 100;
  const idx = h.indexOf(n);
  if (idx === 0) return 85;
  if (idx > 0) return 60 - Math.min(idx, 30);
  // Ordered subsequence check
  let hi = 0;
  let score = 0;
  let streak = 0;
  for (let ni = 0; ni < n.length; ni++) {
    const ch = n[ni];
    const found = h.indexOf(ch, hi);
    if (found < 0) return 0;
    streak = found === hi ? streak + 1 : 0;
    score += 2 + streak;
    hi = found + 1;
  }
  return score;
}

export function filterMenuActions(
  actions: readonly ResolvedMenuAction[],
  query: string,
): ResolvedMenuAction[] {
  const q = query.trim();
  if (!q) return [...actions];
  const scored: Array<{ item: ResolvedMenuAction; score: number }> = [];
  for (const item of actions) {
    const labelScore = fuzzyScore(item.label, q) * 2;
    const groupScore = fuzzyScore(item.groupLabel, q);
    const idScore = fuzzyScore(item.id, q);
    const kwScore = item.keywords.reduce((best, kw) => Math.max(best, fuzzyScore(kw, q)), 0);
    const best = Math.max(labelScore, groupScore, idScore, kwScore);
    if (best > 0) scored.push({ item, score: best });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.item);
}

/** Dispatch any canonical action ID (including macOS native bridge aliases) */
export function executeMenuAction(
  actionId: string,
  arg: string | undefined,
  d: MenuActionDispatcher,
): void | Promise<void> {
  const id = String(actionId || '');
  switch (id) {
    // File
    case 'file.newHttp':
      return d.newRequest?.('http');
    case 'file.newRaw':
      return d.newRequest?.('raw');
    case 'file.newWs':
      return d.newRequest?.('ws');
    case 'file.open':
      return d.openFile?.();
    case 'file.openRecent':
      return d.openRecent?.(String(arg || ''));
    case 'file.openClipboard':
      return d.openClipboard?.();
    case 'file.exportData':
      return d.openExportData?.();
    case 'file.importData':
      return d.openImportData?.();
    case 'file.closeTab':
      return d.closeTab?.();
    case 'file.closeAllTabs':
      return d.closeAllTabs?.();
    case 'file.quit':
    case 'app.quit':
      return d.quit?.();

    // Tools
    case 'tools.palette':
      return d.openCommandPalette?.();
    case 'tools.terminal':
      return d.openToolWindow?.('terminal');
    case 'tools.scriptEnv':
      return d.openScriptEnv?.();
    case 'tools.mcp':
      return d.openMcp?.();
    case 'tools.curlOpt':
      return d.openToolWindow?.('curlopt');
    case 'tools.grpc':
      return d.openToolWindow?.('grpc');
    case 'tools.protobuf':
      return d.openToolWindow?.('protobuf');
    case 'tools.accessToken':
    case 'tools.tokens':
      return d.openAccessTokens?.();
    case 'tools.codec': {
      const s = String(arg || '');
      const idx = s.indexOf(':');
      const op = idx >= 0 ? s.slice(0, idx) : s;
      const algo = idx >= 0 ? s.slice(idx + 1) : '';
      return d.openCodec?.(op, algo);
    }
    case 'tools.devtools': {
      if (arg === 'ts') return d.openToolPage?.('timestamp');
      if (arg === 'uuid') return d.openToolPage?.('uuid');
      if (arg === 'regex') return d.openToolPage?.('regex');
      return d.openToolWindow?.('devtools', arg);
    }
    case 'tools.timestamp':
      return d.openToolPage?.('timestamp');
    case 'tools.uuid':
      return d.openToolPage?.('uuid');
    case 'tools.regex':
      return d.openToolPage?.('regex');
    case 'tools.qrcode':
      return d.openQR?.();
    case 'tools.ipquery':
      return d.openToolWindow?.('ipquery');

    // View
    case 'view.workbench':
      return d.switchToolRail?.('workbench');
    case 'view.collections':
      return d.switchToolRail?.('collections');
    case 'view.envs':
      return d.switchToolRail?.('envs');
    case 'view.history':
      return d.switchToolRail?.('history');
    case 'view.devices':
      return d.notify?.(t('menu.view.devices_why'));
    case 'view.toolbox':
      return d.openToolWindow?.('codec');
    case 'view.toggleSidebar':
    case 'view.sidebar':
      return d.toggleSidebar?.();
    case 'view.toggleLayout':
    case 'view.layout':
      return d.toggleLayout?.();
    case 'view.toggleToolLayout':
      return d.toggleToolLayout?.();
    case 'view.toggleZen':
    case 'view.zen':
      return d.toggleZen?.();
    case 'view.quickbar':
      return d.openQuickBar?.();
    case 'view.shortcuts':
      return d.openShortcuts?.();
    case 'view.zoomIn':
      return d.zoomStep?.(1);
    case 'view.zoomOut':
      return d.zoomStep?.(-1);
    case 'view.zoomReset':
      return d.zoomReset?.();

    // Debug
    case 'debug.run':
    case 'debug.capture':
      return d.toggleCapture?.();
    case 'debug.sslWin':
      return d.openSSL?.();
    case 'debug.sslAutoBypassWin':
      return d.openSSLAutoBypass?.();
    case 'debug.rule': {
      const s = String(arg || '');
      const idx = s.indexOf('|');
      const kind = (idx >= 0 ? s.slice(0, idx) : s) as MenuRuleKind;
      const subId = idx >= 0 ? s.slice(idx + 1) : '';
      return d.ruleAction?.(kind, subId);
    }
    case 'debug.hosts':
      return d.ruleAction?.('hosts', '__manage');
    case 'debug.reverseproxy':
      return d.openToolWindow?.('reverseproxy');
    case 'debug.accessControl':
      return d.accessControlAction?.(arg || '__goto');
    case 'debug.device':
      return d.deviceAction?.(arg || '__qr');
    case 'debug.dnsCache':
      return d.dnsCacheAction?.(arg === '__clear' ? '__clear' : '__toggle');
    case 'debug.dnsCache.toggle':
      return d.dnsCacheAction?.('__toggle');
    case 'debug.dnsCache.clear':
      return d.dnsCacheAction?.('__clear');
    case 'debug.turbo':
      return d.toggleTurbo?.();
    case 'debug.incognito':
      return d.toggleIncognito?.();
    case 'debug.reportServer':
      return d.notify?.(t('menu.debug.report_srv_why'));

    // Proxy
    case 'proxy.sysProxy':
    case 'proxy.sysproxy':
      return d.toggleSysProxy?.();
    case 'proxy.autoDebug':
      return d.toggleAutoDebug?.();
    case 'proxy.editPort':
    case 'proxy.port':
      return d.openPortEditor?.();
    case 'proxy.type':
      return d.setProxyType?.(arg === 'socks5' ? 'socks5' : 'http');
    case 'proxy.type.http':
      return d.setProxyType?.('http');
    case 'proxy.type.socks5':
      return d.setProxyType?.('socks5');
    case 'proxy.rule':
      return d.setProxyRule?.(String(arg || 'r1'));
    case 'proxy.loopback':
      return d.toggleLoopback?.();
    case 'proxy.upstream':
      return d.upstreamAction?.(arg || '__manage');

    // Cert
    case 'cert.manage':
      return d.openCertManage?.();
    case 'cert.installLocal':
      return d.installCert?.('local');
    case 'cert.installAndroid':
      return d.installCert?.('android');
    case 'cert.installIOS':
      return d.installCert?.('ios');
    case 'cert.installFirefox':
      return d.installCert?.('firefox');
    case 'cert.installJavaVM':
      return d.installCert?.('java');
    case 'cert.export':
      return d.exportCert?.(String(arg || 'crt'));
    case 'cert.ssl':
      return d.openSSL?.();
    case 'cert.sslAutoBypass':
      return d.openSSLAutoBypass?.();

    // Help
    case 'help.docs':
      return d.openDocs ? d.openDocs() : d.notify?.(t('help.docs_checking'));
    case 'help.feedback':
      return d.openFeedback?.();
    case 'help.about':
      return d.openAbout?.();
    case 'help.checkUpdate':
    case 'help.update':
      return d.openUpdateCheck?.();
    case 'app.settings':
      return d.openSettings?.(arg);
    default:
      return undefined;
  }
}

export interface DynamicMenuSources {
  ruleSubmenu?: (kind: MenuRuleKind) => ContextMenuItem[] | Promise<ContextMenuItem[]>;
  upstreamSubmenu?: () => ContextMenuItem[] | Promise<ContextMenuItem[]>;
}

/** Resolve codec op+algo into a single-page `/tool?id=*` route target */
export function resolveCodecToolPage(op: string, algo: string): { id: string; params?: Record<string, string> } {
  if (op === 'decode' || op === 'encode') {
    if (algo === 'jwt') return { id: 'jwt' };
    if (algo === 'qrcode') return { id: 'qr', params: { mode: 'decode' } };
    return { id: algo || 'base64', params: { dir: op } };
  }
  if (op === 'hash') return { id: 'hash', params: algo ? { algo } : undefined };
  if (op === 'hmac') return { id: 'hmac', params: algo ? { algo } : undefined };
  if (op === 'encrypt' || op === 'decrypt') {
    return { id: 'cipher', params: { dir: op, algo: algo || 'aes' } };
  }
  if (op === 'view') {
    if (algo === 'json_fmt') return { id: 'json', params: { act: 'fmt' } };
    if (algo === 'json_esc') return { id: 'json', params: { act: 'esc' } };
    if (algo === 'json_unesc') return { id: 'json', params: { act: 'unesc' } };
    if (algo === 'xml_fmt') return { id: 'xml' };
    if (algo === 'ts') return { id: 'timestamp' };
  }
  return { id: 'base64' };
}

function ruleLabel(kind: MenuRuleKind): string {
  switch (kind) {
    case 'mirror':
      return t('rule.label.mirror');
    case 'gateway':
      return t('rule.label.gateway');
    case 'rewrite':
      return t('rule.label.rewrite');
    case 'breakpoint':
      return t('rule.label.breakpoint');
    case 'script':
      return t('rule.label.script');
    case 'reverseproxy':
      return t('rule.label.reverseproxy');
    case 'throttle':
      return t('rule.label.throttle');
    case 'hosts':
      return t('rule.label.hosts');
  }
}

export function buildMenuGroupItems(
  group: MenuGroupId,
  state: MenuStateSnapshot,
  d: MenuActionDispatcher,
  shortcuts: ShortcutRegistry = getShortcutRegistry(),
  dynamic?: DynamicMenuSources,
): ContextMenuItem[] {
  const sc = (id: string) => shortcuts.getText(id) || undefined;
  const run = (actionId: string, arg?: string) => () => void executeMenuAction(actionId, arg, d);
  const codecSub = (op: CodecGroupKey): ContextMenuItem[] =>
    CODEC_SUB[op].map((c) => ({
      id: `codec.${op}.${c.id}`,
      label: c.label(),
      action: () => void executeMenuAction('tools.codec', `${op}:${c.id}`, d),
    }));

  if (group === 'file') {
    const recentSub: ContextMenuItem[] = state.recentFiles.length
      ? state.recentFiles.map((f) => ({
          id: `recent:${f.path}`,
          label: f.name || f.path,
          action: run('file.openRecent', f.path),
        }))
      : [{ id: 'recent:empty', label: t('recent.empty'), disabled: true }];
    return [
      { id: 'file.newHttp', label: t('menu.file.new_http'), shortcut: sc('file.newHttp'), action: run('file.newHttp'), testId: 'wb-mi-file-new-http' },
      { id: 'file.newRaw', label: t('menu.file.new_raw'), action: run('file.newRaw'), testId: 'wb-mi-file-new-raw' },
      { id: 'file.newWs', label: t('menu.file.new_ws'), shortcut: sc('file.newWs'), action: run('file.newWs'), testId: 'wb-mi-file-new-ws' },
      { kind: 'separator' },
      { id: 'file.open', label: t('menu.file.open'), shortcut: sc('file.open'), action: run('file.open') },
      { id: 'file.openRecent', label: t('menu.file.open_recent'), submenu: recentSub },
      { id: 'file.openClipboard', label: t('menu.file.open_clip'), shortcut: sc('file.openClipboard'), action: run('file.openClipboard') },
      { kind: 'separator' },
      { id: 'file.exportData', label: t('datatransfer.menu_export'), action: run('file.exportData') },
      { id: 'file.importData', label: t('datatransfer.menu_import'), action: run('file.importData') },
      { kind: 'separator' },
      { id: 'file.closeTab', label: t('menu.file.close_tab'), shortcut: sc('file.closeTab'), action: run('file.closeTab') },
      { id: 'file.closeAllTabs', label: t('menu.file.close_all_tabs'), shortcut: sc('file.closeAllTabs'), action: run('file.closeAllTabs') },
      { kind: 'separator' },
      { id: 'file.quit', label: t('menu.file.quit'), action: run('file.quit') },
    ];
  }

  if (group === 'tools') {
    return [
      { id: 'tools.palette', label: t('menu.tools.cmd_palette'), shortcut: sc('tools.palette'), action: run('tools.palette'), testId: 'wb-mi-tools-palette' },
      { kind: 'separator' },
      { id: 'tools.terminal', label: t('menu.tools.terminal'), shortcut: sc('tools.terminal'), action: run('tools.terminal') },
      { id: 'tools.scriptEnv', label: t('menu.tools.script_env'), action: run('tools.scriptEnv') },
      { id: 'tools.mcp', label: 'MCP', action: run('tools.mcp') },
      { id: 'tools.curlOpt', label: t('menu.tools.curl_opt'), action: run('tools.curlOpt') },
      { kind: 'separator' },
      { id: 'tools.grpc', label: 'gRPC', action: run('tools.grpc') },
      { id: 'tools.protobuf', label: 'Protobuf', action: run('tools.protobuf') },
      { kind: 'separator' },
      { id: 'tools.accessToken', label: t('menu.tools.token'), action: run('tools.accessToken') },
      { kind: 'separator' },
      { id: 'tools.decode', label: t('menu.tools.decode'), submenu: codecSub('decode') },
      { id: 'tools.encode', label: t('menu.tools.encode'), submenu: codecSub('encode') },
      { id: 'tools.hash', label: 'Hash', submenu: codecSub('hash') },
      { id: 'tools.hmac', label: 'HMAC', submenu: codecSub('hmac') },
      { id: 'tools.encrypt', label: t('menu.tools.encrypt'), submenu: codecSub('encrypt') },
      { id: 'tools.decrypt', label: t('menu.tools.decrypt'), submenu: codecSub('decrypt') },
      { id: 'tools.view', label: t('menu.tools.view'), submenu: codecSub('view') },
      { kind: 'separator' },
      { id: 'tools.timestamp', label: t('menu.tools.ts'), action: run('tools.timestamp') },
      { id: 'tools.uuid', label: 'UUID', action: run('tools.uuid') },
      { id: 'tools.regex', label: t('menu.tools.regex'), action: run('tools.regex') },
      { id: 'tools.qrcode', label: t('menu.tools.qr'), action: run('tools.qrcode') },
      { id: 'tools.ipquery', label: t('menu.tools.ipquery'), action: run('tools.ipquery') },
    ];
  }

  if (group === 'view') {
    return [
      { id: 'view.workbench', label: t('menu.view.workbench'), shortcut: sc('view.workbench'), action: run('view.workbench') },
      { id: 'view.collections', label: t('menu.view.collections'), shortcut: sc('view.collections'), action: run('view.collections') },
      { id: 'view.envs', label: t('menu.view.envs'), shortcut: sc('view.envs'), action: run('view.envs') },
      { id: 'view.history', label: t('menu.view.history'), shortcut: sc('view.history'), action: run('view.history') },
      { id: 'view.devices', label: t('menu.view.devices'), shortcut: sc('view.devices'), disabled: true, tip: t('menu.view.devices_why') },
      { id: 'view.toolbox', label: t('menu.view.toolbox'), shortcut: sc('view.toolbox'), action: run('view.toolbox') },
      { kind: 'separator' },
      { id: 'view.toggleSidebar', label: t(state.sidebarOpen ? 'menu.view.collapse_sidebar' : 'menu.view.expand_sidebar'), shortcut: sc('view.sidebar'), action: run('view.toggleSidebar') },
      { id: 'view.toggleLayout', label: t(state.layout === 'horizontal' ? 'menu.view.layout_v' : 'menu.view.layout_h'), shortcut: sc('view.layout'), action: run('view.toggleLayout') },
      { id: 'view.toggleToolLayout', label: t(state.toolLayout === 'topbar' ? 'menu.view.tool_layout_rail' : 'menu.view.tool_layout_topbar'), action: run('view.toggleToolLayout'), testId: 'wb-mi-view-tool-layout' },
      { id: 'view.toggleZen', label: t('menu.view.zen'), shortcut: sc('view.zen'), checked: state.zen, action: run('view.toggleZen') },
      { kind: 'separator' },
      { id: 'view.quickbar', label: t('menu.view.quickbar'), action: run('view.quickbar'), testId: 'wb-mi-view-quickbar' },
      { id: 'view.shortcuts', label: t('menu.view.shortcuts'), action: run('view.shortcuts') },
      { kind: 'separator' },
      { id: 'view.zoomIn', label: t('menu.view.zoom_in'), shortcut: sc('view.zoomIn'), action: run('view.zoomIn') },
      { id: 'view.zoomOut', label: t('menu.view.zoom_out'), shortcut: sc('view.zoomOut'), action: run('view.zoomOut') },
      { id: 'view.zoomReset', label: t('menu.view.zoom_reset'), shortcut: sc('view.zoomReset'), action: run('view.zoomReset') },
    ];
  }

  if (group === 'debug') {
    const ruleEntry = (kind: MenuRuleKind): ContextMenuItem => {
      const staticSub: ContextMenuItem[] = [
        { id: `rule.${kind}.toggle`, label: t(state.ruleEnabled?.[kind] ? 'rule.state_enabled' : 'rule.state_disabled', { label: ruleLabel(kind) }), checked: Boolean(state.ruleEnabled?.[kind]), action: run('debug.rule', `${kind}|__toggle`) },
        { id: `rule.${kind}.add`, label: t('qsc.e.rule_add_l', { rule: ruleLabel(kind) }), action: run('debug.rule', `${kind}|__add`) },
        { id: `rule.${kind}.manage`, label: t('qsc.e.rule_manage_l', { rule: ruleLabel(kind) }), action: run('debug.rule', `${kind}|__manage`) },
      ];
      return {
        id: `debug.rule.${kind}`,
        label: ruleLabel(kind),
        checked: Boolean(state.ruleEnabled?.[kind]),
        submenu: dynamic?.ruleSubmenu
          ? () => {
              const res = dynamic.ruleSubmenu!(kind);
              return Array.isArray(res) ? res : staticSub;
            }
          : staticSub,
      };
    };
    return [
      { id: 'debug.run', label: t('menu.debug.run'), shortcut: sc('debug.capture'), checked: state.capturing, keepOpen: true, action: run('debug.run') },
      { id: 'debug.sslWin', label: t('menu.debug.ssl'), shortcut: sc('debug.sslWin'), checked: state.sslEnabled, action: run('debug.sslWin') },
      { id: 'debug.sslAutoBypassWin', label: t('menu.debug.ssl_autobypass'), shortcut: sc('debug.sslAutoBypassWin'), action: run('debug.sslAutoBypassWin') },
      { kind: 'separator' },
      ruleEntry('mirror'),
      ruleEntry('gateway'),
      ruleEntry('rewrite'),
      ruleEntry('breakpoint'),
      ruleEntry('script'),
      { kind: 'separator' },
      ruleEntry('reverseproxy'),
      {
        id: 'debug.accessControl',
        label: t('menu.debug.access_ctrl'),
        submenu: [
          { id: 'ac.goto', label: t('up.open_auth_settings'), action: run('debug.accessControl', '__goto') },
          { id: 'ac.enable', label: t('up.enable_auth_access'), disabled: true, tip: t('up.no_unified_toggle') },
        ],
      },
      ruleEntry('throttle'),
      ruleEntry('hosts'),
      { id: 'debug.reportServer', label: t('menu.debug.report_srv'), disabled: true, tip: t('menu.debug.report_srv_why') },
      { kind: 'separator' },
      {
        id: 'debug.device',
        label: t('menu.view.devices'),
        submenu: [
          { id: 'dev.qr', label: t('up.device_qr'), action: run('debug.device', '__qr') },
          { id: 'dev.sync', label: t('up.collab_ctrl'), checked: true, disabled: true, tip: t('up.no_collab_toggle') },
          { id: 'dev.discover', label: t('up.device_discover'), checked: true, disabled: true, tip: t('up.no_discover_toggle') },
        ],
      },
      {
        id: 'debug.dnsCache',
        label: t('menu.debug.dns_cache'),
        checked: state.dnsCacheEnabled,
        submenu: [
          { id: 'dns.toggle', label: t('menu.debug.dns_cache_enable'), checked: state.dnsCacheEnabled, keepOpen: true, action: run('debug.dnsCache', '__toggle') },
          { id: 'dns.clear', label: t('menu.debug.dns_cache_clear'), action: run('debug.dnsCache', '__clear') },
        ],
      },
      { id: 'debug.turbo', label: t('menu.debug.turbo'), shortcut: sc('debug.turbo'), checked: state.turbo, keepOpen: true, action: run('debug.turbo') },
      { id: 'debug.incognito', label: t('menu.debug.incognito'), shortcut: sc('debug.incognito'), checked: state.incognito, keepOpen: true, action: run('debug.incognito') },
    ];
  }

  if (group === 'proxy') {
    const upFallback: ContextMenuItem[] = [
      { id: 'up.none', label: t('up.none'), action: run('proxy.upstream', '__none') },
      { id: 'up.add', label: t('up.add_rule'), action: run('proxy.upstream', '__add') },
      { id: 'up.manage', label: t('up.manage_rules'), action: run('proxy.upstream', '__manage') },
    ];
    return [
      { id: 'proxy.sysProxy', label: t('menu.proxy.system'), shortcut: sc('proxy.sysproxy'), checked: state.sysProxyOn, action: run('proxy.sysProxy') },
      { id: 'proxy.autoDebug', label: t('menu.proxy.auto_enable'), checked: state.autoDebug, action: run('proxy.autoDebug') },
      { kind: 'separator' },
      { id: 'proxy.editPort', label: t('menu.proxy.edit_port'), action: run('proxy.editPort'), testId: 'wb-mi-proxy-port' },
      { kind: 'separator' },
      { id: 'proxy.type.http', label: t('menu.proxy.web'), radio: state.proxyType !== 'socks5', action: run('proxy.type', 'http') },
      { id: 'proxy.type.socks5', label: t('menu.proxy.socks'), radio: state.proxyType === 'socks5', action: run('proxy.type', 'socks5') },
      { kind: 'separator' },
      {
        id: 'proxy.rules',
        label: t('menu.proxy.rules'),
        submenu: [
          { id: 'r1', label: 'ip:port', radio: state.sysProxyRule === 1, action: run('proxy.rule', 'r1') },
          { id: 'r2', label: 'http=http://ip:port;https=http://ip:port', radio: state.sysProxyRule === 2, action: run('proxy.rule', 'r2') },
          { id: 'r3', label: 'http=ip:port;https=ip:port', radio: state.sysProxyRule === 3, action: run('proxy.rule', 'r3') },
        ],
      },
      { id: 'proxy.loopback', label: t('menu.proxy.loopback'), checked: state.sysProxyLoopback, action: run('proxy.loopback') },
      { kind: 'separator' },
      {
        id: 'proxy.upstream',
        label: t('menu.proxy.upstream'),
        submenu: dynamic?.upstreamSubmenu
          ? () => {
              const res = dynamic.upstreamSubmenu!();
              return Array.isArray(res) ? res : upFallback;
            }
          : upFallback,
      },
    ];
  }

  if (group === 'cert') {
    return [
      { id: 'cert.manage', label: t('menu.cert.manage'), action: run('cert.manage'), testId: 'wb-mi-cert-manage' },
      { kind: 'separator' },
      { id: 'cert.installLocal', label: t('menu.cert.install_local'), action: run('cert.installLocal') },
      { id: 'cert.installAndroid', label: t('menu.cert.install_android'), action: run('cert.installAndroid') },
      { id: 'cert.installIOS', label: t('menu.cert.install_ios'), action: run('cert.installIOS') },
      { id: 'cert.installFirefox', label: t('menu.cert.install_firefox'), action: run('cert.installFirefox') },
      { id: 'cert.installJavaVM', label: t('menu.cert.install_java'), action: run('cert.installJavaVM') },
      { kind: 'separator' },
      {
        id: 'cert.export',
        label: t('menu.cert.export'),
        submenu: [
          { id: 'mobileconfig', label: t('menu.cert.exp_mobileconfig'), action: run('cert.export', 'mobileconfig') },
          { id: 'crt', label: t('menu.cert.exp_crt'), action: run('cert.export', 'crt') },
          { id: 'pem', label: t('menu.cert.exp_pem'), action: run('cert.export', 'pem') },
          { id: 'zero', label: t('menu.cert.exp_zero'), action: run('cert.export', 'zero') },
          { kind: 'separator' },
          { id: 'p12', label: t('menu.cert.exp_p12'), action: run('cert.export', 'p12') },
        ],
      },
      { kind: 'separator' },
      { id: 'cert.ssl', label: t('menu.cert.ssl'), action: run('cert.ssl') },
      { id: 'cert.sslAutoBypass', label: t('menu.cert.ssl_autobypass'), action: run('cert.sslAutoBypass') },
    ];
  }

  return [
    { id: 'help.shortcuts', label: t('menu.help.shortcuts'), action: run('view.shortcuts') },
    { id: 'help.docs', label: t('menu.help.docs'), disabled: true, tip: t('help.docs_checking') },
    { id: 'help.feedback', label: t('menu.help.feedback'), action: run('help.feedback') },
    { kind: 'separator' },
    { id: 'help.about', label: t('menu.help.about'), action: run('help.about'), testId: 'wb-mi-help-about' },
    { id: 'help.checkUpdate', label: t('menu.help.check_update'), action: run('help.checkUpdate'), testId: 'wb-mi-help-update' },
  ];
}
