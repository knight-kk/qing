// ============================================================
// Tool Quick Context Menus & 6 Real-Time Badge Controller (M1-Parity #19)
//
// Builds cascading ContextMenuItem[] for all 12 workbench tools:
//   - Master toggle first for toggleable tools
//   - Folder-cascaded rule toggles for rule engines (rewrite, gateway, breakpoint, mirror, script, throttle)
//   - Upstream proxy presets + retry / add / manage
//   - SSL auto-bypass count + settings / manage
//   - Sysproxy protocol, rules 1/2/3, loopback, reset, settings
//   - MCP configure & token jump
//
// Plus real-time polling controller for the 6 rich status badges:
//   1. #bpPause breakpoint pending count + activateBreakpointExec/Resp
//   2. sslMainAbWatch auto-bypass count + expiry timer
//   3. Untrusted CA warning state
//   4. Upstream 4-state indicator (disabled / ok / degraded / failed) + fallback tooltip
//   5. MCP 10s poll + online client count
//   6. Sysproxy external takeover / drift alert + SOCKS5/auth mutex helper
// ============================================================
import { getJSON, postJSON, putJSON } from '../../lib/api/http';
import { t } from '../../lib/i18n.svelte';
import { shellActivate } from '../../lib/shell';
import type { ToolEntry, ToolId, ToolRichBadgeMeta, ToolStates } from '../../lib/tool-registry';
import type { ContextMenuItem } from '../../lib/ui/context-menu-types';
import {
  fetchCertStatus,
  fetchMcpStatus,
  fetchPendingBreakpointsLite,
  fetchRuleEngineData,
  fetchSslAutoBypass,
  fetchSysproxyConfig,
  type RuleEngineFolder,
  type RuleEngineItem,
  type SysproxyConfig,
  type UpstreamPreset,
} from '../workbench/tools-api';
import { isWindowHiddenNow } from './desktop-lifecycle';
import { getShortcutRegistry } from './shortcuts';

/** SOCKS5 and proxy authentication cannot be enabled together */
export function isSocks5AuthMutexBlocked(cfg: { proxyAuthEnabled?: boolean } | null | undefined): boolean {
  return Boolean(cfg?.proxyAuthEnabled);
}

/** Build folder-cascaded rule toggle submenu items */
function buildFolderCascadedRuleItems(
  kind: string,
  rules: readonly RuleEngineItem[],
  folders: readonly RuleEngineFolder[],
  onToggleRule: (rule: RuleEngineItem, index: number) => void,
  activeIndex = -1,
): ContextMenuItem[] {
  if (!rules.length) {
    return [{ id: `${kind}.empty`, label: t('htmlui.no_rules'), disabled: true }];
  }
  const folderNameById = new Map<string, string>();
  for (const f of folders) {
    if (typeof f === 'string') {
      if (f) folderNameById.set(f, f);
    } else if (f.id) {
      folderNameById.set(f.id, f.name || f.id);
    }
  }
  const byFolder = new Map<string, Array<{ rule: RuleEngineItem; index: number }>>();
  const rootRules: Array<{ rule: RuleEngineItem; index: number }> = [];

  rules.forEach((rule, index) => {
    const fid = String(rule.folderId || rule.folder || '');
    if (fid) {
      if (!folderNameById.has(fid)) folderNameById.set(fid, fid);
      const list = byFolder.get(fid) ?? [];
      list.push({ rule, index });
      byFolder.set(fid, list);
    } else {
      rootRules.push({ rule, index });
    }
  });

  const isRuleChecked = (rule: RuleEngineItem, index: number): boolean =>
    kind === 'throttle' ? index === activeIndex : rule.enabled !== false;

  const out: ContextMenuItem[] = [];
  for (const [fid, entries] of byFolder.entries()) {
    const fname = folderNameById.get(fid) ?? fid;
    const anyOn = entries.some((e) => isRuleChecked(e.rule, e.index));
    out.push({
      id: `${kind}.folder.${fid}`,
      label: fname,
      checked: anyOn,
      submenu: entries.map(({ rule, index }) => ({
        id: `${kind}.rule.${rule.id || index}`,
        label: rule.name || rule.host || rule.urlPattern || rule.pattern || rule.url || t('rule.fallback_n', { n: index + 1 }),
        checked: isRuleChecked(rule, index),
        keepOpen: true,
        action: () => onToggleRule(rule, index),
      })),
    });
  }
  for (const { rule, index } of rootRules) {
    out.push({
      id: `${kind}.rule.${rule.id || index}`,
      label: rule.name || rule.host || rule.urlPattern || rule.pattern || rule.url || t('rule.fallback_n', { n: index + 1 }),
      checked: isRuleChecked(rule, index),
      keepOpen: true,
      action: () => onToggleRule(rule, index),
    });
  }
  return out;
}

export interface ToolQuickMenuHooks {
  states: ToolStates;
  sysproxyConfig: SysproxyConfig | null;
  sslAutoBypassCount: number;
  upstreamPresets?: UpstreamPreset[];
  upstreamStatus?: 'disabled' | 'ok' | 'degraded' | 'failed';
  onToggleMaster: (tool: ToolEntry) => void | Promise<void>;
  onOpenWindow: (tool: ToolEntry) => void | Promise<void>;
  onNewRule?: (tool: ToolEntry) => void | Promise<void>;
  onOpenSSLAutoBypass?: () => void | Promise<void>;
  onOpenSettings?: (goto?: string) => void | Promise<void>;
  onResetSysproxy?: () => void | Promise<void>;
  onRefreshStates?: () => void | Promise<void>;
  onNotify?: (msg: string) => void;
}

async function toggleSingleRuleOnServer(
  kind: string,
  rule: RuleEngineItem,
  index: number,
  onDone?: () => void | Promise<void>,
): Promise<void> {
  const id = rule.id;
  if (kind === 'rewrite') {
    const rules = await getJSON<RuleEngineItem[]>('/api/rules', { cache: 'no-store' });
    const target = id ? rules.find((x) => x.id === id) : rules[index];
    if (!target) return;
    target.enabled = target.enabled === false;
    await putJSON('/api/rules', rules);
  } else if (kind === 'gateway') {
    const j = await getJSON<{ gateways?: RuleEngineItem[] } & Record<string, unknown>>(
      '/api/gateway',
      { cache: 'no-store' },
    );
    const list = Array.isArray(j.gateways) ? j.gateways : [];
    const target = id ? list.find((x) => x.id === id) : list[index];
    if (!target) return;
    target.enabled = !target.enabled;
    await putJSON('/api/gateway', j);
  } else if (kind === 'breakpoint') {
    const j = await getJSON<{ items?: RuleEngineItem[] } & Record<string, unknown>>(
      '/api/breakpoints',
      { cache: 'no-store' },
    );
    const list = Array.isArray(j.items) ? j.items : [];
    const target = id ? list.find((x) => x.id === id) : list[index];
    if (!target) return;
    target.enabled = target.enabled === false;
    await putJSON('/api/breakpoints', j);
  } else if (kind === 'throttle') {
    const j = await getJSON<{ index?: number; profiles?: RuleEngineItem[] } & Record<string, unknown>>(
      '/api/throttle',
      { cache: 'no-store' },
    );
    const profiles = Array.isArray(j.profiles) ? j.profiles : [];
    if (index < 0 || index >= profiles.length) return;
    j.index = j.index === index ? -1 : index;
    await putJSON('/api/throttle', j);
  } else if (kind === 'mirror' || kind === 'script') {
    const j = await getJSON<{ rules?: RuleEngineItem[] } & Record<string, unknown>>(
      '/api/interceptors',
      { cache: 'no-store' },
    );
    const allRules = Array.isArray(j.rules) ? j.rules : [];
    const kindRules = allRules.filter((x) => !x.kind || x.kind === kind);
    const target = id ? allRules.find((x) => x.id === id) : kindRules[index];
    if (!target) return;
    target.enabled = target.enabled === false;
    await putJSON('/api/interceptors', { rules: allRules });
  }
  await onDone?.();
}

export async function buildToolQuickMenuItems(
  tool: ToolEntry,
  hooks: ToolQuickMenuHooks,
): Promise<ContextMenuItem[]> {
  const sc = getShortcutRegistry();
  const active = Boolean(hooks.states[tool.id]);
  const items: ContextMenuItem[] = [];

  // Master toggle first for toggleable tools
  if (tool.toggleable) {
    items.push({
      id: `${tool.id}.master`,
      label: t(active ? 'rule.state_enabled' : 'rule.state_disabled', { label: t(tool.labelKey) }),
      checked: active,
      shortcut: sc.quickBarHint(tool.id) || undefined,
      action: () => void hooks.onToggleMaster(tool),
      testId: `wb-qm-${tool.id}-master`,
    });
  }

  // Tool-specific cascading items
  if (tool.id === 'ssl') {
    const abLabel =
      hooks.sslAutoBypassCount > 0
        ? t('ssl.ab_btn_n', { n: hooks.sslAutoBypassCount })
        : t('ssl.ab_btn');
    items.push({ kind: 'separator' });
    items.push({
      id: 'ssl.autobypass',
      label: abLabel,
      action: () => void hooks.onOpenSSLAutoBypass?.(),
      testId: 'wb-qm-ssl-autobypass',
    });
    items.push({
      id: 'ssl.manage',
      label: t('menu.debug.ssl'),
      action: () => void hooks.onOpenWindow(tool),
    });
    return items;
  }

  if (tool.id === 'sysproxy') {
    const cfg = hooks.sysproxyConfig;
    const isSocks = cfg?.proxyType === 'socks5';
    const rule = cfg?.sysProxyRule ?? 1;
    const loopback = cfg?.sysProxyLoopback !== false;
    const authBlocked = isSocks5AuthMutexBlocked(cfg);
    items.push({ kind: 'separator' });
    items.push({
      id: 'sysproxy.http',
      label: t('menu.proxy.web'),
      radio: !isSocks,
      action: () => {
        void postJSON('/api/proxy/config', { proxyType: 'http' }).then(() => hooks.onRefreshStates?.());
      },
    });
    items.push({
      id: 'sysproxy.socks5',
      label: t('menu.proxy.socks'),
      radio: isSocks,
      disabled: authBlocked && !isSocks,
      tip: authBlocked ? t('fcp.socks_auth_dis') : undefined,
      action: () => {
        void postJSON('/api/proxy/config', { proxyType: 'socks5' }).then(() => hooks.onRefreshStates?.());
      },
    });
    items.push({ kind: 'separator' });
    items.push({
      id: 'sysproxy.rules',
      label: t('menu.proxy.rules'),
      submenu: [
        {
          id: 'sysproxy.r1',
          label: 'ip:port',
          radio: rule === 1,
          action: () => {
            void postJSON('/api/proxy/config', { sysProxyRule: 1 }).then(() => hooks.onRefreshStates?.());
          },
        },
        {
          id: 'sysproxy.r2',
          label: 'http=http://ip:port;https=http://ip:port',
          radio: rule === 2,
          action: () => {
            void postJSON('/api/proxy/config', { sysProxyRule: 2 }).then(() => hooks.onRefreshStates?.());
          },
        },
        {
          id: 'sysproxy.r3',
          label: 'http=ip:port;https=ip:port',
          radio: rule === 3,
          action: () => {
            void postJSON('/api/proxy/config', { sysProxyRule: 3 }).then(() => hooks.onRefreshStates?.());
          },
        },
      ],
    });
    items.push({
      id: 'sysproxy.loopback',
      label: t('menu.proxy.loopback'),
      checked: loopback,
      action: () => {
        void postJSON('/api/proxy/config', { sysProxyLoopback: !loopback }).then(() =>
          hooks.onRefreshStates?.(),
        );
      },
    });
    if (hooks.onResetSysproxy) {
      items.push({ kind: 'separator' });
      items.push({
        id: 'sysproxy.reset',
        label: t('cap.sysproxy_reset_ok'),
        danger: true,
        action: () => void hooks.onResetSysproxy?.(),
      });
    }
    items.push({
      id: 'sysproxy.settings',
      label: t('win.title.setwin'),
      action: () => void hooks.onOpenSettings?.(),
    });
    return items;
  }

  if (tool.id === 'upstream') {
    const presets = hooks.upstreamPresets ?? [];
    const activeId = hooks.sysproxyConfig?.upstreamStatus?.activeId ?? '';
    const status = hooks.upstreamStatus ?? hooks.sysproxyConfig?.upstreamStatus?.status ?? 'disabled';
    items.push({ kind: 'separator' });
    items.push({
      id: 'upstream.none',
      label: t('up.none'),
      radio: !active,
      action: () => {
        void postJSON('/api/proxy/config', { upstreamProxyEnabled: false }).then(() =>
          hooks.onRefreshStates?.(),
        );
      },
    });
    for (let i = 0; i < presets.length; i++) {
      const p = presets[i];
      items.push({
        id: `upstream.preset.${p.id}`,
        label: p.name || p.url || t('up.rule_idx', { n: i + 1 }),
        radio: active && activeId === p.id,
        action: () => {
          void postJSON('/api/proxy/config', {
            upstreamProxyEnabled: true,
            upstreamProxy: p.url,
            upstreamProxyActiveId: p.id,
          }).then(() => hooks.onRefreshStates?.());
        },
      });
    }
    if (status === 'degraded' || status === 'failed') {
      items.push({
        id: 'upstream.retry',
        label: t('up.retry_now'),
        action: () => {
          void postJSON('/api/upstream/retry', {}).catch(() => {}).finally(() => hooks.onRefreshStates?.());
        },
      });
    }
    items.push({ kind: 'separator' });
    items.push({
      id: 'upstream.add',
      label: t('up.add_rule'),
      action: () => void (hooks.onNewRule ? hooks.onNewRule(tool) : hooks.onOpenWindow(tool)),
    });
    items.push({
      id: 'upstream.manage',
      label: t('up.manage_rules'),
      action: () => void hooks.onOpenWindow(tool),
    });
    return items;
  }

  if (tool.id === 'mcp') {
    items.push({
      id: 'mcp.configure',
      label: t('tm.mcp_cfg_menu'),
      action: () => void hooks.onOpenWindow(tool),
    });
    items.push({
      id: 'mcp.tokens',
      label: t('menu.tools.token'),
      action: () => void hooks.onOpenSettings?.('#setAiPaneMcp'),
    });
    return items;
  }

  if (tool.id === 'ai' || tool.id === 'qr') {
    items.push({
      id: `${tool.id}.open`,
      label: t(tool.labelKey),
      action: () => void hooks.onOpenWindow(tool),
    });
    return items;
  }

  // Rule engines: rewrite, gateway, breakpoint, mirror, script, throttle
  items.push({ kind: 'separator' });
  try {
    const data = await fetchRuleEngineData(tool.id);
    if (data) {
      const ruleItems = buildFolderCascadedRuleItems(
        tool.id,
        data.rules,
        data.folders,
        (rule, index) => {
          void toggleSingleRuleOnServer(tool.id, rule, index, () => hooks.onRefreshStates?.()).catch((e) => {
            hooks.onNotify?.(e instanceof Error ? e.message : String(e));
          });
        },
        data.activeIndex ?? -1,
      );
      items.push(...ruleItems);
      items.push({ kind: 'separator' });
    }
  } catch {
    /* keep fallback add/manage entries */
  }
  items.push({
    id: `${tool.id}.add`,
    label: t('qsc.e.rule_add_l', { rule: t(tool.labelKey) }),
    action: () => void (hooks.onNewRule ? hooks.onNewRule(tool) : hooks.onOpenWindow(tool)),
  });
  items.push({
    id: `${tool.id}.manage`,
    label: t('qsc.e.rule_manage_l', { rule: t(tool.labelKey) }),
    action: () => void hooks.onOpenWindow(tool),
  });
  return items;
}

// ============================================================
// 6 Real-Time Badge Polling Controller
// ============================================================
export interface LiveBadgeUpdate {
  meta: Partial<Record<ToolId, ToolRichBadgeMeta>>;
  mcpActive: boolean;
  bpPendingCount: number;
  bpPendingReqCount: number;
  bpPendingRespCount: number;
  sslAbCount: number;
  certInstalled: boolean | null;
  upstreamStatus: 'disabled' | 'ok' | 'degraded' | 'failed';
  sysproxyDrift: boolean;
  sysproxyExternal: boolean;
}

export interface LiveBadgeControllerOptions {
  onUpdate: (update: LiveBadgeUpdate) => void;
  onAutoBypassAdded?: (hosts: string[]) => void;
  onSysproxyConfig?: (cfg: SysproxyConfig) => void;
}

export function createLiveBadgeController(opts: LiveBadgeControllerOptions) {
  let bpTimer: ReturnType<typeof setInterval> | null = null;
  let mcpTimer: ReturnType<typeof setInterval> | null = null;
  let upTimer: ReturnType<typeof setInterval> | null = null;
  let abExpireTimer: ReturnType<typeof setTimeout> | null = null;

  let bpPrevCount = 0;
  let bpPrevReqIds = new Set<string>();
  let bpPrevRespIds = new Set<string>();
  let abInitDone = false;
  let abKeys = new Set<string>();
  let abItems: Array<{ host?: string; deviceId?: string; expiresAt?: number }> = [];
  let certInstalled: boolean | null = null;
  let upstreamStatus: 'disabled' | 'ok' | 'degraded' | 'failed' = 'disabled';
  let upstreamTip = '';
  let upstreamFallback = 0;
  let mcpClients = 0;
  let sysproxyDrift = false;
  let sysproxyExternal = false;
  let sysproxyServer = '';

  const emit = (): void => {
    const meta: Partial<Record<ToolId, ToolRichBadgeMeta>> = {
      breakpoint: {
        count: bpPrevCount > 0 ? bpPrevCount : undefined,
        tip: bpPrevCount > 0 ? `${t('htmlui.bp_pending')}: ${bpPrevCount}` : undefined,
      },
      ssl: {
        count: abItems.length > 0 ? abItems.length : undefined,
        alert: certInstalled === false ? 'error' : undefined,
        tip:
          certInstalled === false
            ? t('ssl.ca_not_installed')
            : abItems.length > 0
              ? t('ssl.ab_btn_n', { n: abItems.length })
              : undefined,
      },
      upstream: {
        upstreamState: upstreamStatus,
        alert:
          upstreamStatus === 'failed'
            ? 'error'
            : upstreamStatus === 'degraded'
              ? 'warning'
              : undefined,
        tip: upstreamTip || undefined,
        count: upstreamFallback > 0 ? upstreamFallback : undefined,
      },
      mcp: {
        count: mcpClients > 0 ? mcpClients : undefined,
        tip: mcpClients > 0 ? t('tm.mcp_running_n', { n: mcpClients }) : t('tm.mcp_none'),
      },
      sysproxy: {
        alert: sysproxyDrift || sysproxyExternal ? 'warning' : undefined,
        tip: sysproxyExternal
          ? t('cap.sysproxy_external_hint', { addr: sysproxyServer })
          : undefined,
      },
    };
    opts.onUpdate({
      meta,
      mcpActive: mcpClients > 0,
      bpPendingCount: bpPrevCount,
      bpPendingReqCount: bpPrevReqIds.size,
      bpPendingRespCount: bpPrevRespIds.size,
      sslAbCount: abItems.length,
      certInstalled,
      upstreamStatus,
      sysproxyDrift,
      sysproxyExternal,
    });
  };

  const scheduleAbExpire = (): void => {
    if (abExpireTimer) {
      clearTimeout(abExpireTimer);
      abExpireTimer = null;
    }
    if (isWindowHiddenNow() || !abItems.length) return;
    let minExp = 0;
    for (const it of abItems) {
      const exp = Number(it.expiresAt || 0);
      if (exp > 0 && (!minExp || exp < minExp)) minExp = exp;
    }
    if (!minExp) return;
    const rawWait = minExp - Date.now();
    const delay = rawWait <= 0 ? 1500 : Math.min(rawWait + 200, 2147483000);
    abExpireTimer = setTimeout(() => {
      abExpireTimer = null;
      if (isWindowHiddenNow()) return;
      const now = Date.now();
      abItems = abItems.filter((it) => !(Number(it.expiresAt || 0) > 0 && Number(it.expiresAt) <= now));
      abKeys = new Set(abItems.map((it) => `${it.deviceId || ''}|${it.host || ''}`));
      emit();
      void pollSslAutoBypass();
    }, delay);
  };

  const pollBreakpoints = async (): Promise<void> => {
    if (isWindowHiddenNow()) return;
    try {
      const d = await fetchPendingBreakpointsLite();
      const list = Array.isArray(d?.pending) ? d.pending : [];
      const count = typeof d?.count === 'number' ? d.count : list.length;
      const prev = bpPrevCount;
      bpPrevCount = count;
      const nextReqIds = new Set<string>();
      const nextRespIds = new Set<string>();
      let newReq = false;
      let newResp = false;
      for (const p of list) {
        const pid = String(p.id || '');
        if (p.phase === 'response') {
          if (pid) {
            nextRespIds.add(pid);
            if (!bpPrevRespIds.has(pid)) newResp = true;
          } else if (prev === 0) {
            newResp = true;
          }
        } else {
          if (pid) {
            nextReqIds.add(pid);
            if (!bpPrevReqIds.has(pid)) newReq = true;
          } else if (prev === 0) {
            newReq = true;
          }
        }
      }
      bpPrevReqIds = nextReqIds;
      bpPrevRespIds = nextRespIds;
      emit();
      if (count > 0 && (newReq || newResp || prev === 0)) {
        const hasResp = newResp || (prev === 0 && list.some((p) => p.phase === 'response'));
        const hasReq = newReq || (prev === 0 && list.some((p) => p.phase !== 'response'));
        if (hasReq) void shellActivate.breakpointExec();
        if (hasResp) void shellActivate.breakpointResp();
      }
    } catch {
      /* ignore transient poll failures */
    }
  };

  const pollSslAutoBypass = async (): Promise<void> => {
    if (isWindowHiddenNow()) return;
    try {
      const d = await fetchSslAutoBypass();
      const items = Array.isArray(d?.items) ? d.items : [];
      const nextKeys = new Set<string>();
      const addedHosts: string[] = [];
      for (const it of items) {
        const k = `${it.deviceId || ''}|${it.host || ''}`;
        nextKeys.add(k);
        if (abInitDone && !abKeys.has(k) && it.host) addedHosts.push(it.host);
      }
      abItems = items;
      abKeys = nextKeys;
      abInitDone = true;
      emit();
      scheduleAbExpire();
      if (addedHosts.length > 0) opts.onAutoBypassAdded?.(addedHosts);
    } catch {
      /* ignore */
    }
  };

  const pollCert = async (): Promise<void> => {
    if (isWindowHiddenNow()) return;
    try {
      const d = await fetchCertStatus();
      if (typeof d?.installed === 'boolean') {
        certInstalled = d.installed;
        emit();
      }
    } catch {
      /* ignore */
    }
  };

  const pollMcp = async (): Promise<void> => {
    if (isWindowHiddenNow()) return;
    try {
      const d = await fetchMcpStatus();
      mcpClients = Number(d?.clients) || 0;
      emit();
    } catch {
      /* ignore */
    }
  };

  const pollProxyAndUpstream = async (): Promise<void> => {
    if (isWindowHiddenNow()) return;
    try {
      const cfg = await fetchSysproxyConfig();
      opts.onSysproxyConfig?.(cfg);
      sysproxyDrift = Boolean(cfg.systemProxyDrift);
      sysproxyExternal = Boolean(cfg.systemProxyExternal);
      sysproxyServer = String(cfg.systemProxyServer || '');
      const up = cfg.upstreamStatus;
      if (!cfg.upstreamProxyEnabled) {
        upstreamStatus = 'disabled';
        upstreamFallback = 0;
        upstreamTip = t('up.st_off');
      } else {
        const st = up?.status;
        upstreamStatus = st === 'degraded' || st === 'failed' ? st : 'ok';
        upstreamFallback = Number(up?.fallbackCount || 0);
        if (upstreamStatus === 'degraded') {
          const n = upstreamFallback > 0 ? t('up.st_fallback_n', { n: upstreamFallback }) : '';
          upstreamTip = up?.lastError || t('up.st_degraded', { n });
        } else if (upstreamStatus === 'failed') {
          upstreamTip = up?.lastError || t('up.st_err_tip');
        } else {
          upstreamTip = t('up.st_ok_tip');
        }
      }
      emit();
    } catch {
      /* ignore */
    }
  };

  const refreshAll = async (): Promise<void> => {
    await Promise.allSettled([
      pollBreakpoints(),
      pollSslAutoBypass(),
      pollCert(),
      pollMcp(),
      pollProxyAndUpstream(),
    ]);
  };

  const onVis = (): void => {
    if (isWindowHiddenNow()) {
      if (abExpireTimer) {
        clearTimeout(abExpireTimer);
        abExpireTimer = null;
      }
      return;
    }
    void refreshAll();
  };

  const start = (): void => {
    if (bpTimer) return;
    void refreshAll();
    bpTimer = setInterval(() => void pollBreakpoints(), 1200);
    mcpTimer = setInterval(() => void pollMcp(), 10_000);
    upTimer = setInterval(() => void pollProxyAndUpstream(), 5000);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
    if (typeof window !== 'undefined') window.addEventListener('qing:win-vis', onVis);
  };

  const stop = (): void => {
    if (bpTimer) {
      clearInterval(bpTimer);
      bpTimer = null;
    }
    if (mcpTimer) {
      clearInterval(mcpTimer);
      mcpTimer = null;
    }
    if (upTimer) {
      clearInterval(upTimer);
      upTimer = null;
    }
    if (abExpireTimer) {
      clearTimeout(abExpireTimer);
      abExpireTimer = null;
    }
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
    if (typeof window !== 'undefined') window.removeEventListener('qing:win-vis', onVis);
  };

  return {
    start,
    stop,
    refreshAll,
    pollBreakpoints,
    pollSslAutoBypass,
    pollCert,
    pollMcp,
    pollProxyAndUpstream,
  };
}
