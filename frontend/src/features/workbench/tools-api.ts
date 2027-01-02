// ============================================================
// Backend API adapter for the 12-tool registry & System Proxy drawer.
// Strictly uses lib/api/http helpers (never raw fetch) so JSON headers
// and error sanitization stay unified across the app.
// ============================================================
import { ApiError, getJSON, postJSON, putJSON } from '../../lib/api/http';
import type { ToolId, ToolStates } from '../../lib/tool-registry';

export interface SysproxyConfig {
  proxyType: 'http' | 'socks5';
  listenIP: string;
  port: number;
  systemProxy: boolean;
  systemProxyActual?: boolean;
  systemProxyDrift?: boolean;
  systemProxyExternal?: boolean;
  systemProxyServer?: string;
  systemProxyPac?: string;
  sysProxyAuto: boolean;
  sysProxyRule: 1 | 2 | 3;
  sysProxyLoopback: boolean;
  sysProxyBypass: string;
  autoDecrypt?: boolean;
  liveRunning?: boolean;
  capturing?: boolean;
  listenError?: string;
  upstreamProxy?: string;
  upstreamProxyEnabled?: boolean;
  upstreamStatus?: {
    enabled?: boolean;
    url?: string;
    activeId?: string;
    status?: 'disabled' | 'ok' | 'degraded' | 'failed';
    lastError?: string;
    fallbackCount?: number;
  };
  proxyAuthEnabled?: boolean;
  dnsCacheEnabled?: boolean;
  incognito?: boolean;
  autoDebug?: boolean;
}

export interface NetworkLocalIP {
  ip: string;
  iface: string;
  isLoopback?: boolean;
  isPrivate?: boolean;
}

export interface NetworkInfoResponse {
  ips: NetworkLocalIP[];
  config?: RawProxyConfig;
  systemProxyActual?: boolean;
  systemProxyDrift?: boolean;
  systemProxyExternal?: boolean;
  systemProxyServer?: string;
  systemProxyPac?: string;
  liveRunning?: boolean;
  listenError?: string;
  pairToken?: string;
}

export interface UpstreamPreset {
  id: string;
  name?: string;
  url: string;
}

export type RuleEngineFolder =
  | string
  | {
      id?: string;
      name?: string;
    };

export interface RuleEngineItem {
  id?: string;
  kind?: string;
  name?: string;
  host?: string;
  urlPattern?: string;
  pattern?: string;
  url?: string;
  folder?: string;
  folderId?: string;
  enabled?: boolean;
}

export interface RuleEngineData {
  enabled: boolean;
  folders: RuleEngineFolder[];
  rules: RuleEngineItem[];
  activeIndex?: number;
}

export interface ToolStatesSyncResult {
  states: Partial<ToolStates>;
  sysproxyConfig: SysproxyConfig | null;
  sslEnabled: boolean | null;
}

export interface ToggleMasterResult {
  ok: boolean;
  active: boolean;
  error?: string;
  needWindow?: boolean;
  needCert?: boolean;
  portConflict?: boolean;
  conflictPort?: number;
  suggestedPort?: number;
  autoSwitchedWeb?: boolean;
  externalProxy?: boolean;
  currentServer?: string;
}

interface RawProxyConfig extends Partial<SysproxyConfig> {
  upstreamProxyEnabled?: boolean;
}

function normalizeSysproxyConfig(raw: RawProxyConfig): SysproxyConfig {
  const rule = raw.sysProxyRule === 2 || raw.sysProxyRule === 3 ? raw.sysProxyRule : 1;
  return {
    proxyType: raw.proxyType === 'socks5' ? 'socks5' : 'http',
    listenIP: typeof raw.listenIP === 'string' ? raw.listenIP : '127.0.0.1',
    port: typeof raw.port === 'number' ? raw.port : 9000,
    systemProxy: Boolean(raw.systemProxy),
    systemProxyActual: typeof raw.systemProxyActual === 'boolean' ? raw.systemProxyActual : undefined,
    systemProxyDrift: Boolean(raw.systemProxyDrift),
    systemProxyExternal: Boolean(raw.systemProxyExternal),
    systemProxyServer: typeof raw.systemProxyServer === 'string' ? raw.systemProxyServer : '',
    systemProxyPac: typeof raw.systemProxyPac === 'string' ? raw.systemProxyPac : '',
    sysProxyAuto: Boolean(raw.sysProxyAuto),
    sysProxyRule: rule,
    sysProxyLoopback: raw.sysProxyLoopback !== false,
    sysProxyBypass: typeof raw.sysProxyBypass === 'string' ? raw.sysProxyBypass : '',
    autoDecrypt: typeof raw.autoDecrypt === 'boolean' ? raw.autoDecrypt : undefined,
    liveRunning: typeof raw.liveRunning === 'boolean' ? raw.liveRunning : undefined,
    capturing: typeof raw.capturing === 'boolean' ? raw.capturing : undefined,
    listenError: typeof raw.listenError === 'string' ? raw.listenError : '',
    upstreamProxy: typeof raw.upstreamProxy === 'string' ? raw.upstreamProxy : '',
    upstreamProxyEnabled:
      typeof raw.upstreamProxyEnabled === 'boolean'
        ? raw.upstreamProxyEnabled
        : Boolean(raw.upstreamStatus?.enabled),
    upstreamStatus: raw.upstreamStatus,
    proxyAuthEnabled: Boolean(raw.proxyAuthEnabled),
    dnsCacheEnabled: raw.dnsCacheEnabled !== false,
    incognito: Boolean(raw.incognito),
    autoDebug: Boolean(raw.autoDebug),
  };
}

export async function fetchSysproxyConfig(): Promise<SysproxyConfig> {
  const raw = await getJSON<RawProxyConfig>('/api/proxy/config', { cache: 'no-store' });
  return normalizeSysproxyConfig(raw ?? {});
}

export async function saveSysproxyConfig(
  patch: Partial<
    Pick<
      SysproxyConfig,
      'proxyType' | 'sysProxyRule' | 'sysProxyLoopback' | 'sysProxyAuto' | 'sysProxyBypass'
    >
  >,
): Promise<SysproxyConfig> {
  const resp = await postJSON<{ ok?: boolean; config?: RawProxyConfig; error?: string }>(
    '/api/proxy/config',
    patch,
  );
  if (resp && resp.ok === false) {
    throw new Error(resp.error || 'update failed');
  }
  if (resp?.config) {
    return normalizeSysproxyConfig(resp.config);
  }
  return fetchSysproxyConfig();
}

export async function toggleSysproxy(enable: boolean): Promise<ToggleMasterResult> {
  try {
    const resp = await postJSON<{
      ok?: boolean;
      enable?: boolean;
      error?: string;
      autoSwitchedWeb?: boolean;
      externalProxy?: boolean;
      currentServer?: string;
      portConflict?: boolean;
      conflictPort?: number;
      suggestedPort?: number;
    }>('/api/systemproxy', { enable, autoStart: true });
    return {
      ok: resp?.ok !== false,
      active: typeof resp?.enable === 'boolean' ? resp.enable : enable,
      error: resp?.error,
      portConflict: Boolean(resp?.portConflict),
      conflictPort: typeof resp?.conflictPort === 'number' ? resp.conflictPort : undefined,
      suggestedPort: typeof resp?.suggestedPort === 'number' ? resp.suggestedPort : undefined,
      autoSwitchedWeb: Boolean(resp?.autoSwitchedWeb),
      externalProxy: Boolean(resp?.externalProxy),
      currentServer: typeof resp?.currentServer === 'string' ? resp.currentServer : '',
    };
  } catch (err) {
    if (err instanceof ApiError && err.rawDetail) {
      try {
        const parsed = JSON.parse(err.rawDetail) as {
          error?: string;
          portConflict?: boolean;
          conflictPort?: number;
          suggestedPort?: number;
        };
        if (parsed?.portConflict) {
          return {
            ok: false,
            active: !enable,
            error: parsed.error || err.detail,
            portConflict: true,
            conflictPort: typeof parsed.conflictPort === 'number' ? parsed.conflictPort : undefined,
            suggestedPort:
              typeof parsed.suggestedPort === 'number' ? parsed.suggestedPort : undefined,
          };
        }
      } catch {
        /* fall through */
      }
    }
    throw err;
  }
}

export async function resetSysproxy(): Promise<{
  ok: boolean;
  stillActive: boolean;
  currentServer: string;
  error?: string;
}> {
  const resp = await postJSON<{
    ok?: boolean;
    stillActive?: boolean;
    currentServer?: string;
    error?: string;
  }>('/api/systemproxy/reset', {});
  return {
    ok: resp?.ok !== false,
    stillActive: Boolean(resp?.stillActive),
    currentServer: typeof resp?.currentServer === 'string' ? resp.currentServer : '',
    error: resp?.error,
  };
}

export async function fetchAllToolStates(): Promise<ToolStatesSyncResult> {
  const [proxyRes, sslRes, rewriteRes, bpRes, gwRes, itcRes, thRes, mcpRes] =
    await Promise.allSettled([
      getJSON<RawProxyConfig>('/api/proxy/config', { cache: 'no-store' }),
      getJSON<{ autoDecrypt?: boolean }>('/api/autodecrypt', { cache: 'no-store' }),
      getJSON<{ enabled?: boolean }>('/api/rewrite/config', { cache: 'no-store' }),
      getJSON<{ enabled?: boolean }>('/api/breakpoints', { cache: 'no-store' }),
      getJSON<{ enabled?: boolean }>('/api/gateway', { cache: 'no-store' }),
      getJSON<{ config?: { mirrorEnabled?: boolean; scriptEnabled?: boolean } }>(
        '/api/interceptors',
        { cache: 'no-store' },
      ),
      getJSON<{ enabled?: boolean }>('/api/throttle', { cache: 'no-store' }),
      getJSON<{ available?: boolean; clients?: number }>('/api/mcp', { cache: 'no-store' }),
    ]);

  const states: Partial<ToolStates> = {};
  let sysproxyConfig: SysproxyConfig | null = null;
  let sslEnabled: boolean | null = null;

  if (proxyRes.status === 'fulfilled' && proxyRes.value) {
    sysproxyConfig = normalizeSysproxyConfig(proxyRes.value);
    states.sysproxy =
      typeof sysproxyConfig.systemProxyActual === 'boolean'
        ? sysproxyConfig.systemProxyActual
        : sysproxyConfig.systemProxy;
    states.upstream = Boolean(sysproxyConfig.upstreamProxyEnabled);
    if (typeof sysproxyConfig.autoDecrypt === 'boolean') {
      sslEnabled = sysproxyConfig.autoDecrypt;
      states.ssl = sysproxyConfig.autoDecrypt;
    }
  }
  if (sslRes.status === 'fulfilled' && typeof sslRes.value?.autoDecrypt === 'boolean') {
    sslEnabled = sslRes.value.autoDecrypt;
    states.ssl = sslRes.value.autoDecrypt;
  }
  if (rewriteRes.status === 'fulfilled' && rewriteRes.value) {
    states.rewrite = Boolean(rewriteRes.value.enabled);
  }
  if (bpRes.status === 'fulfilled' && bpRes.value) {
    states.breakpoint = Boolean(bpRes.value.enabled);
  }
  if (gwRes.status === 'fulfilled' && gwRes.value) {
    states.gateway = Boolean(gwRes.value.enabled);
  }
  if (itcRes.status === 'fulfilled' && itcRes.value?.config) {
    states.mirror = Boolean(itcRes.value.config.mirrorEnabled);
    states.script = Boolean(itcRes.value.config.scriptEnabled);
  }
  if (thRes.status === 'fulfilled' && thRes.value) {
    states.throttle = Boolean(thRes.value.enabled);
  }
  if (mcpRes.status === 'fulfilled' && mcpRes.value) {
    states.mcp = Boolean(mcpRes.value.available && (mcpRes.value.clients ?? 0) > 0);
  }

  return { states, sysproxyConfig, sslEnabled };
}

export async function toggleToolMaster(
  id: ToolId,
  currentStates: ToolStates,
): Promise<ToggleMasterResult> {
  if (id === 'sysproxy') {
    return toggleSysproxy(!currentStates.sysproxy);
  }

  if (id === 'ssl') {
    const cur = await getJSON<{ autoDecrypt?: boolean }>('/api/autodecrypt', { cache: 'no-store' });
    const next = !cur?.autoDecrypt;
    const resp = await postJSON<{
      ok?: boolean;
      autoDecrypt?: boolean;
      needCert?: boolean;
      error?: string;
    }>('/api/autodecrypt', { enable: next });
    if (resp && resp.ok === false) {
      return {
        ok: false,
        active: Boolean(cur?.autoDecrypt),
        error: resp.error,
        needCert: Boolean(resp.needCert),
      };
    }
    return {
      ok: true,
      active: typeof resp?.autoDecrypt === 'boolean' ? resp.autoDecrypt : next,
    };
  }

  if (id === 'rewrite') {
    const cur = await getJSON<{ enabled?: boolean }>('/api/rewrite/config', { cache: 'no-store' });
    const next = !cur?.enabled;
    await putJSON('/api/rewrite/config', { enabled: next });
    return { ok: true, active: next };
  }

  if (id === 'gateway') {
    const cur = await getJSON<Record<string, unknown>>('/api/gateway', { cache: 'no-store' });
    const next = !cur?.enabled;
    await putJSON('/api/gateway', { ...cur, enabled: next });
    return { ok: true, active: next };
  }

  if (id === 'breakpoint') {
    const cur = await getJSON<Record<string, unknown>>('/api/breakpoints', { cache: 'no-store' });
    const next = !cur?.enabled;
    await putJSON('/api/breakpoints', { ...cur, enabled: next });
    return { ok: true, active: next };
  }

  if (id === 'throttle') {
    const cur = await getJSON<Record<string, unknown>>('/api/throttle', { cache: 'no-store' });
    const next = !cur?.enabled;
    await putJSON('/api/throttle', { ...cur, enabled: next });
    return { ok: true, active: next };
  }

  if (id === 'mirror' || id === 'script') {
    const cur = await getJSON<{ config?: Record<string, unknown> }>('/api/interceptors', {
      cache: 'no-store',
    });
    const cfg = { ...(cur?.config ?? {}) };
    const field = id === 'mirror' ? 'mirrorEnabled' : 'scriptEnabled';
    const next = !cfg[field];
    cfg[field] = next;
    await putJSON('/api/interceptors', { config: cfg });
    return { ok: true, active: next };
  }

  if (id === 'upstream') {
    const cfg = await fetchSysproxyConfig();
    const next = !cfg.upstreamProxyEnabled;
    if (next && !cfg.upstreamProxy?.trim()) {
      return { ok: false, active: false, needWindow: true };
    }
    await postJSON('/api/proxy/config', { upstreamProxyEnabled: next });
    return { ok: true, active: next };
  }

  return { ok: false, active: currentStates[id], needWindow: true };
}

export async function fetchNetworkInterfaces(): Promise<NetworkInfoResponse> {
  return getJSON<NetworkInfoResponse>('/api/network', { cache: 'no-store' });
}

export async function clearDnsCache(): Promise<{ ok?: boolean; error?: string }> {
  return postJSON<{ ok?: boolean; error?: string }>('/api/proxy/dns-cache/clear', {});
}

export async function fetchCertStatus(refresh = false): Promise<{
  installed?: boolean;
  verified?: boolean;
  store?: string;
}> {
  return getJSON(refresh ? '/api/cert?refresh=1' : '/api/cert', { cache: 'no-store' });
}

export async function fetchPendingBreakpointsLite(): Promise<{
  count?: number;
  pending?: Array<{ id?: string; phase?: string }>;
}> {
  return getJSON('/api/breakpoints/pending?lite=1', { cache: 'no-store' });
}

export async function fetchSslAutoBypass(): Promise<{
  enabled?: boolean;
  items?: Array<{ host?: string; deviceId?: string; expiresAt?: number }>;
}> {
  return getJSON('/api/sslproxying/autobypass', { cache: 'no-store' });
}

export async function fetchMcpStatus(): Promise<{
  available?: boolean;
  clients?: number;
  endpoint?: string;
}> {
  return getJSON('/api/mcp', { cache: 'no-store' });
}

export async function fetchRuleEngineData(kind: ToolId): Promise<RuleEngineData | null> {
  if (kind === 'gateway') {
    const j = await getJSON<{
      enabled?: boolean;
      folders?: RuleEngineFolder[];
      gateways?: RuleEngineItem[];
    }>('/api/gateway', { cache: 'no-store' });
    return {
      enabled: Boolean(j?.enabled),
      folders: Array.isArray(j?.folders) ? j.folders : [],
      rules: Array.isArray(j?.gateways) ? j.gateways : [],
    };
  }
  if (kind === 'rewrite') {
    const [cfg, list] = await Promise.all([
      getJSON<{ enabled?: boolean; folders?: RuleEngineFolder[] }>('/api/rewrite/config', {
        cache: 'no-store',
      }),
      getJSON<RuleEngineItem[] | { folders?: RuleEngineFolder[]; rules?: RuleEngineItem[] }>(
        '/api/rules',
        { cache: 'no-store' },
      ),
    ]);
    const rules = Array.isArray(list) ? list : Array.isArray(list?.rules) ? list.rules : [];
    const folders = Array.isArray(cfg?.folders)
      ? cfg.folders
      : !Array.isArray(list) && Array.isArray(list?.folders)
        ? list.folders
        : [];
    return {
      enabled: typeof cfg?.enabled === 'boolean' ? cfg.enabled : rules.length > 0,
      folders,
      rules,
    };
  }
  if (kind === 'breakpoint') {
    const j = await getJSON<{
      enabled?: boolean;
      folders?: RuleEngineFolder[];
      items?: RuleEngineItem[];
      rules?: RuleEngineItem[];
      breakpoints?: RuleEngineItem[];
    }>('/api/breakpoints', { cache: 'no-store' });
    return {
      enabled: Boolean(j?.enabled),
      folders: Array.isArray(j?.folders) ? j.folders : [],
      rules: Array.isArray(j?.items)
        ? j.items
        : Array.isArray(j?.rules)
          ? j.rules
          : Array.isArray(j?.breakpoints)
            ? j.breakpoints
            : [],
    };
  }
  if (kind === 'throttle') {
    const j = await getJSON<{
      enabled?: boolean;
      index?: number;
      folders?: RuleEngineFolder[];
      rules?: RuleEngineItem[];
      profiles?: RuleEngineItem[];
    }>('/api/throttle', { cache: 'no-store' });
    return {
      enabled: Boolean(j?.enabled),
      folders: Array.isArray(j?.folders) ? j.folders : [],
      rules: Array.isArray(j?.profiles) ? j.profiles : Array.isArray(j?.rules) ? j.rules : [],
      activeIndex: typeof j?.index === 'number' ? j.index : -1,
    };
  }
  if (kind === 'mirror' || kind === 'script') {
    const j = await getJSON<{
      config?: {
        mirrorEnabled?: boolean;
        scriptEnabled?: boolean;
        mirrorFolders?: RuleEngineFolder[];
        scriptFolders?: RuleEngineFolder[];
      };
      mirrorRules?: RuleEngineItem[];
      scriptRules?: RuleEngineItem[];
      rules?: RuleEngineItem[];
    }>('/api/interceptors', { cache: 'no-store' });
    const cfg = j?.config ?? {};
    const isMirror = kind === 'mirror';
    const allRules = Array.isArray(j?.rules) ? j.rules : [];
    const filtered = allRules.filter((r) => !r.kind || r.kind === kind);
    return {
      enabled: Boolean(isMirror ? cfg.mirrorEnabled : cfg.scriptEnabled),
      folders: isMirror ? (cfg.mirrorFolders ?? []) : (cfg.scriptFolders ?? []),
      rules: isMirror
        ? (j?.mirrorRules ?? filtered)
        : (j?.scriptRules ?? filtered),
    };
  }
  return null;
}
