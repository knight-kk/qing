// ============================================================
// 壳能力探测与窗口操作封装（工单 #28；Phase 0 只封装二维码窗口用到的
// 七个窗口控制函数，25 个开窗函数的封装随第一个调用方所在的工单补齐）。
//
// 铁律（工单正文 + spec #18「壳契约：新前端必须保住的义务」）：
// - 只在调用时做 `typeof window.* === 'function'` 探测，禁止模块加载时快照
//   （mac 桌面壳在导航完成后才注入，加载期快照会把「将有」误判为「没有」）；
// - 返回值一律按 Promise 消费：Windows 壳（webview Bind）返回 Promise，
//   mac 壳同步返回 true/false —— Promise.resolve() 把两种形态归一；
// - 函数不存在时不发起调用，包装函数返回 false 供上层走无壳回退，禁止裸调用；
// - 壳能力判据只认 typeof window.*，不用 /api/shell/caps（Windows 与无壳内核恒 501）。
// ============================================================

/** Phase 0 封装的窗口控制函数（= Windows 壳 windowControl 组中 /qr 用到的七个） */
export type WindowControlName =
  | 'winClose'
  | 'winMinimize'
  | 'winToggleMaximize'
  | 'winIsMaximized'
  | 'winStartDrag'
  | 'winShowSystemMenu'
  | 'winArmSnap';

/** All open-window functions defined in src/core/internal/shellapi/shellapi.go */
export type OpenWindowName =
  | 'openSettingsWindow'
  | 'openRewriteWindow'
  | 'openRewriteEditWindow'
  | 'openDynamicAssistWindow'
  | 'openModifyAssistWindow'
  | 'openBreakpointEditWindow'
  | 'openDetailWindow'
  | 'openGatewayWindow'
  | 'openBreakpointWindow'
  | 'openBreakpointExecWindow'
  | 'openBreakpointRespWindow'
  | 'openMirrorWindow'
  | 'openScriptWindow'
  | 'openScriptEditWindow'
  | 'openScriptTplWindow'
  | 'openMcpWindow'
  | 'openThrottleWindow'
  | 'openHostsWindow'
  | 'openQRWindow'
  | 'openSSLWindow'
  | 'openSSLAutoBypassWindow'
  | 'openAIWindow'
  | 'openTerminalWindow'
  | 'openCodecWindow'
  | 'openToolPageWindow'
  | 'openDevToolsWindow'
  | 'openIPQueryWindow'
  | 'openCurlOptWindow'
  | 'openReverseProxyWindow'
  | 'openUpstreamWindow'
  | 'openShortcutsWindow'
  | 'openGrpcWindow'
  | 'openProtobufWindow'
  | 'openDiffWindow';

export type ActivateWindowName = 'activateBreakpointExec' | 'activateBreakpointResp';

export interface OpenWindowResult {
  opened: boolean;
  name: OpenWindowName;
}

export interface OpenWindowOptions {
  /** Called when the native bridge function is missing or returns false / throws */
  onUnavailable?: (name: OpenWindowName) => void;
}

function getWin(): Record<string, unknown> | null {
  if (typeof window === 'undefined' || window === null) return null;
  return window as unknown as Record<string, unknown>;
}

/** 调用时探测：`window[name]` 此刻是不是函数（不快照、不缓存） */
export function hasShellFn(name: string): boolean {
  const win = getWin();
  return win !== null && typeof win[name] === 'function';
}

/**
 * 探测后调用并按 Promise 归一返回值。
 * - 函数缺失 ⇒ 不调用、返回 false（无壳回退）；
 * - 调用抛错 ⇒ 吞掉并返回 false（与旧前端 try/catch 空转同语义）；
 * - 返回值 `!== false` 视为成功（Windows 返回 Promise<void>，mac 同步 true）。
 */
async function invoke(
  name: WindowControlName | OpenWindowName | ActivateWindowName,
  ...args: unknown[]
): Promise<boolean> {
  const win = getWin();
  if (!win || typeof win[name] !== 'function') return false;
  try {
    const r = (win[name] as (...a: unknown[]) => unknown)(...args);
    return (await Promise.resolve(r)) !== false;
  } catch {
    return false;
  }
}

/**
 * Call-time probed open helper for any native child window in shell-contract.json.
 * Returns `{ opened: false, name }` when running in no-shell / unsupported environments
 * and optionally triggers `opts.onUnavailable` for graceful toast fallback.
 */
export async function openNativeWindow(
  name: OpenWindowName,
  id?: string,
  opts?: OpenWindowOptions,
): Promise<OpenWindowResult> {
  const ok = id === undefined ? await invoke(name) : await invoke(name, id);
  if (!ok) {
    opts?.onUnavailable?.(name);
  }
  return { opened: ok, name };
}

/** Typed call-time probed helpers for native child windows */
export const shellOpen = {
  settings: (opts?: OpenWindowOptions) => openNativeWindow('openSettingsWindow', undefined, opts),
  rewrite: (opts?: OpenWindowOptions) => openNativeWindow('openRewriteWindow', undefined, opts),
  rewriteEdit: (id?: string, opts?: OpenWindowOptions) =>
    openNativeWindow('openRewriteEditWindow', id, opts),
  dynamicAssist: (opts?: OpenWindowOptions) =>
    openNativeWindow('openDynamicAssistWindow', undefined, opts),
  modifyAssist: (opts?: OpenWindowOptions) =>
    openNativeWindow('openModifyAssistWindow', undefined, opts),
  breakpointEdit: (id?: string, opts?: OpenWindowOptions) =>
    openNativeWindow('openBreakpointEditWindow', id, opts),
  detail: (opts?: OpenWindowOptions) => openNativeWindow('openDetailWindow', undefined, opts),
  gateway: (opts?: OpenWindowOptions) => openNativeWindow('openGatewayWindow', undefined, opts),
  breakpoint: (opts?: OpenWindowOptions) =>
    openNativeWindow('openBreakpointWindow', undefined, opts),
  breakpointExec: (opts?: OpenWindowOptions) =>
    openNativeWindow('openBreakpointExecWindow', undefined, opts),
  breakpointResp: (opts?: OpenWindowOptions) =>
    openNativeWindow('openBreakpointRespWindow', undefined, opts),
  mirror: (opts?: OpenWindowOptions) => openNativeWindow('openMirrorWindow', undefined, opts),
  script: (opts?: OpenWindowOptions) => openNativeWindow('openScriptWindow', undefined, opts),
  scriptEdit: (opts?: OpenWindowOptions) =>
    openNativeWindow('openScriptEditWindow', undefined, opts),
  scriptTpl: (opts?: OpenWindowOptions) => openNativeWindow('openScriptTplWindow', undefined, opts),
  mcp: (opts?: OpenWindowOptions) => openNativeWindow('openMcpWindow', undefined, opts),
  throttle: (opts?: OpenWindowOptions) => openNativeWindow('openThrottleWindow', undefined, opts),
  hosts: (opts?: OpenWindowOptions) => openNativeWindow('openHostsWindow', undefined, opts),
  qr: (opts?: OpenWindowOptions) => openNativeWindow('openQRWindow', undefined, opts),
  ssl: (opts?: OpenWindowOptions) => openNativeWindow('openSSLWindow', undefined, opts),
  sslAutoBypass: (opts?: OpenWindowOptions) =>
    openNativeWindow('openSSLAutoBypassWindow', undefined, opts),
  ai: (opts?: OpenWindowOptions) => openNativeWindow('openAIWindow', undefined, opts),
  terminal: (opts?: OpenWindowOptions) => openNativeWindow('openTerminalWindow', undefined, opts),
  codec: (opts?: OpenWindowOptions) => openNativeWindow('openCodecWindow', undefined, opts),
  toolPage: (id: string, opts?: OpenWindowOptions) =>
    openNativeWindow('openToolPageWindow', id, opts),
  devtools: (opts?: OpenWindowOptions) => openNativeWindow('openDevToolsWindow', undefined, opts),
  ipquery: (opts?: OpenWindowOptions) => openNativeWindow('openIPQueryWindow', undefined, opts),
  curlopt: (opts?: OpenWindowOptions) => openNativeWindow('openCurlOptWindow', undefined, opts),
  reverseproxy: (opts?: OpenWindowOptions) =>
    openNativeWindow('openReverseProxyWindow', undefined, opts),
  upstream: (opts?: OpenWindowOptions) => openNativeWindow('openUpstreamWindow', undefined, opts),
  shortcuts: (opts?: OpenWindowOptions) => openNativeWindow('openShortcutsWindow', undefined, opts),
  grpc: (opts?: OpenWindowOptions) => openNativeWindow('openGrpcWindow', undefined, opts),
  protobuf: (opts?: OpenWindowOptions) => openNativeWindow('openProtobufWindow', undefined, opts),
  diff: (opts?: OpenWindowOptions) => openNativeWindow('openDiffWindow', undefined, opts),
};

export const shellActivate = {
  breakpointExec: (): Promise<boolean> => invoke('activateBreakpointExec'),
  breakpointResp: (): Promise<boolean> => invoke('activateBreakpointResp'),
};

/** 七个窗口控制函数的探测式封装（全部返回 Promise<boolean>） */
export const shellWindow = {
  /** 关闭窗口（子窗标题栏 #ctbClose 与系统菜单「关闭」同一出口） */
  close: (): Promise<boolean> => invoke('winClose'),
  /** 最小化 */
  minimize: (): Promise<boolean> => invoke('winMinimize'),
  /** 切换最大化 / 还原 */
  toggleMaximize: (): Promise<boolean> => invoke('winToggleMaximize'),
  /**
   * 查询最大化状态。返回 `null` 表示无壳（函数不存在或调用异常）——调用方据此
   * 跳过同步，不覆盖当前图标态；`true` / `false` 为布尔查询结果（不复用 invoke
   * 的 `!== false` 语义，避免 undefined/null 被误判为 true）。
   */
  isMaximized: async (): Promise<boolean | null> => {
    const win = getWin();
    if (!win || typeof win['winIsMaximized'] !== 'function') return null;
    try {
      const r = (win['winIsMaximized'] as () => unknown)();
      return Boolean(await Promise.resolve(r));
    } catch {
      return null;
    }
  },
  /** 进入系统拖拽（标题栏拖动超过阈值后由壳接管移动） */
  startDrag: (): Promise<boolean> => invoke('winStartDrag'),
  /** 在屏幕坐标 (x, y)（client × devicePixelRatio 取整）弹出系统菜单 */
  showSystemMenu: (x: number, y: number): Promise<boolean> =>
    invoke('winShowSystemMenu', x, y),
  /** 布防 Win11 贴靠布局：按钮矩形四边（× devicePixelRatio 取整，左上右下序） */
  armSnap: (left: number, top: number, right: number, bottom: number): Promise<boolean> =>
    invoke('winArmSnap', left, top, right, bottom),
};

interface MacShellBridge {
  drag?: () => unknown;
  zoom?: () => unknown;
}

export function hasMacShell(): boolean {
  const win = getWin();
  if (!win) return false;
  const m = win['__qingMacShell'];
  return typeof m === 'object' && m !== null;
}

export const macShell = {
  drag: (): boolean => {
    const win = getWin();
    if (!win || !hasMacShell()) return false;
    try {
      const m = win['__qingMacShell'] as MacShellBridge;
      if (typeof m.drag === 'function') {
        m.drag();
        return true;
      }
    } catch {
      return false;
    }
    return false;
  },
  zoom: (): boolean => {
    const win = getWin();
    if (!win || !hasMacShell()) return false;
    try {
      const m = win['__qingMacShell'] as MacShellBridge;
      if (typeof m.zoom === 'function') {
        m.zoom();
        return true;
      }
    } catch {
      return false;
    }
    return false;
  },
};
