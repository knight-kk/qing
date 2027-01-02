import { describe, expect, it, vi } from 'vitest';
import {
  DRAWER_DEFAULT_WIDTH,
  DRAWER_MAX_WIDTH,
  DRAWER_MIN_WIDTH,
  DRAWER_WIDTH_STORAGE_KEY,
  LOW_FREQ_TOOLS,
  QUICKBAR_STORAGE_KEY,
  TOOL_GROUPS,
  TOOL_LAYOUT_STORAGE_KEY,
  TOOL_REGISTRY,
  addBypassDomain,
  applyQuickBarToTools,
  clampDrawerWidth,
  createDefaultToolStates,
  createToolRegistryState,
  dispatchToolShortcut,
  formatBypassList,
  normalizeQuickBarConfig,
  normalizeToolLayout,
  parseBypassList,
  readQuickBarConfig,
  removeBypassDomain,
  resolveToolBadges,
  toLegacyQuickBarDoc,
  writeQuickBarConfig,
  type ToolId,
} from './tool-registry';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

describe('TOOL_REGISTRY completeness', () => {
  it('contains all 12 core tools with unique IDs grouped into 3 semantic clusters', () => {
    const expectedIds: ToolId[] = [
      'ai',
      'throttle',
      'qr',
      'gateway',
      'rewrite',
      'breakpoint',
      'mirror',
      'script',
      'mcp',
      'upstream',
      'sysproxy',
      'ssl',
    ];
    expect(TOOL_REGISTRY).toHaveLength(12);
    expect(TOOL_REGISTRY.map((item) => item.id)).toEqual(expectedIds);
    expect(new Set(TOOL_REGISTRY.map((item) => item.id)).size).toBe(12);

    const groupedIds = TOOL_GROUPS.flatMap((g) => g.items.map((i) => i.id));
    expect(groupedIds).toEqual(expectedIds);
    expect(TOOL_GROUPS.map((g) => g.id)).toEqual(['assistant', 'intercept', 'proxy']);
  });

  it('registers all 14 low-frequency native windows with distinct open functions', () => {
    expect(LOW_FREQ_TOOLS.map((t) => t.windowFn)).toEqual([
      'openTerminalWindow',
      'openCodecWindow',
      'openDevToolsWindow',
      'openIPQueryWindow',
      'openCurlOptWindow',
      'openReverseProxyWindow',
      'openUpstreamWindow',
      'openShortcutsWindow',
      'openGrpcWindow',
      'openProtobufWindow',
      'openDiffWindow',
      'openHostsWindow',
      'openSSLAutoBypassWindow',
      'openDetailWindow',
    ]);
  });
});

describe('dual-layout mode & drawer width persistence', () => {
  it('normalizes layout mode and clamps drawer width to [260, 520]', () => {
    expect(normalizeToolLayout(null)).toBe('rail');
    expect(normalizeToolLayout('unknown')).toBe('rail');
    expect(normalizeToolLayout('rail')).toBe('rail');
    expect(normalizeToolLayout('topbar')).toBe('topbar');

    expect(clampDrawerWidth(Number.NaN)).toBe(DRAWER_DEFAULT_WIDTH);
    expect(clampDrawerWidth(100)).toBe(DRAWER_MIN_WIDTH);
    expect(clampDrawerWidth(260)).toBe(DRAWER_MIN_WIDTH);
    expect(clampDrawerWidth(345.6)).toBe(346);
    expect(clampDrawerWidth(800)).toBe(DRAWER_MAX_WIDTH);
  });

  it('persists layout mode switch and drawer toggle/resize in storage', () => {
    const storage = createMemoryStorage();
    const state = createToolRegistryState({ storage });

    expect(state.getSnapshot().layout).toBe('rail');
    expect(state.getSnapshot().drawerWidth).toBe(DRAWER_DEFAULT_WIDTH);
    expect(state.getSnapshot().openDrawer).toBeNull();

    state.setLayout('topbar');
    expect(storage.getItem(TOOL_LAYOUT_STORAGE_KEY)).toBe('topbar');
    expect(state.getSnapshot().layout).toBe('topbar');

    state.toggleDrawer('sysproxy');
    expect(state.getSnapshot().openDrawer).toBe('sysproxy');
    state.toggleDrawer('sysproxy');
    expect(state.getSnapshot().openDrawer).toBeNull();

    state.setDrawerWidth(180);
    expect(state.getSnapshot().drawerWidth).toBe(DRAWER_MIN_WIDTH);
    expect(storage.getItem(DRAWER_WIDTH_STORAGE_KEY)).toBe(String(DRAWER_MIN_WIDTH));

    state.setDrawerWidth(410);
    expect(state.getSnapshot().drawerWidth).toBe(410);
    expect(storage.getItem(DRAWER_WIDTH_STORAGE_KEY)).toBe('410');

    // Fresh instance reloads persisted values
    const reloaded = createToolRegistryState({ storage });
    expect(reloaded.getSnapshot().layout).toBe('topbar');
    expect(reloaded.getSnapshot().drawerWidth).toBe(410);
  });
});

describe('active badge synchronization', () => {
  it('resolves badges identically across all 12 tools from shared state', () => {
    const states = createDefaultToolStates();
    states.sysproxy = true;
    states.ssl = true;
    states.rewrite = true;
    states.breakpoint = true;

    const badges = resolveToolBadges(states);
    expect(badges.sysproxy).toEqual({ active: true, tone: 'success' });
    expect(badges.ssl).toEqual({ active: true, tone: 'success' });
    expect(badges.rewrite).toEqual({ active: true, tone: 'success' });
    expect(badges.breakpoint).toEqual({ active: true, tone: 'warning' });
    expect(badges.mirror).toEqual({ active: false, tone: 'success' });
    expect(badges.gateway).toEqual({ active: false, tone: 'success' });
  });
});

describe('shortcut dispatch', () => {
  it('dispatches Ctrl+Shift+Alt+P to script toggle and ignores editable targets', () => {
    const onToggle = vi.fn();
    const matched = dispatchToolShortcut(
      { key: 'P', ctrlKey: true, shiftKey: true, altKey: true, target: { tagName: 'DIV' } },
      { onToggle },
    );
    expect(matched?.id).toBe('script');
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle.mock.calls[0][0].id).toBe('script');

    const ignored = dispatchToolShortcut(
      { key: 'p', ctrlKey: true, shiftKey: true, altKey: true, target: { tagName: 'INPUT' } },
      { onToggle },
    );
    expect(ignored).toBeNull();
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('returns null when modifiers or key do not match any registered tool shortcut', () => {
    const onToggle = vi.fn();
    const onPrimary = vi.fn();
    expect(
      dispatchToolShortcut({ key: 'p', ctrlKey: true, shiftKey: false, altKey: false }, { onToggle, onPrimary }),
    ).toBeNull();
    expect(onToggle).not.toHaveBeenCalled();
    expect(onPrimary).not.toHaveBeenCalled();
  });
});

describe('bypass domain list helpers', () => {
  it('parses, deduplicates, adds, removes, and formats bypass entries', () => {
    const parsed = parseBypassList('*.internal, corp.example.com;\n10.0.0.0/8  CORP.EXAMPLE.COM');
    expect(parsed).toEqual(['*.internal', 'corp.example.com', '10.0.0.0/8']);

    const added = addBypassDomain(parsed, ' api.local ');
    expect(added).toEqual(['*.internal', 'corp.example.com', '10.0.0.0/8', 'api.local']);
    expect(addBypassDomain(added, 'API.LOCAL')).toEqual(added);

    const removed = removeBypassDomain(added, 'corp.example.com');
    expect(removed).toEqual(['*.internal', '10.0.0.0/8', 'api.local']);
    expect(formatBypassList(removed)).toBe('*.internal;10.0.0.0/8;api.local');
  });
});

describe('quickbar customize config', () => {
  it('normalizes legacy tb* IDs, displayMode, grouped, persists to qing.quickbar, and reorders/hides tools', () => {
    const storage = createMemoryStorage();
    const norm = normalizeQuickBarConfig({
      order: ['tbSsl', 'tbRewrite', 'invalidId'],
      hidden: ['tbAI'],
    });
    expect(norm.order.slice(0, 2)).toEqual(['ssl', 'rewrite']);
    expect(norm.order).toHaveLength(12);
    expect(norm.hidden).toEqual(['ai']);
    expect(norm.displayMode).toBe('auto');
    expect(norm.grouped).toBe(true);

    const custom = normalizeQuickBarConfig({
      order: ['tbSsl'],
      hidden: [],
      displayMode: 'icon',
      grouped: false,
    });
    expect(custom.displayMode).toBe('icon');
    expect(custom.grouped).toBe(false);

    const bogus = normalizeQuickBarConfig({
      order: [],
      hidden: [],
      displayMode: 'unknown_mode',
    });
    expect(bogus.displayMode).toBe('auto');
    expect(bogus.grouped).toBe(true);

    writeQuickBarConfig(custom, storage);
    const saved = JSON.parse(storage.getItem(QUICKBAR_STORAGE_KEY) || '{}');
    expect(saved.displayMode).toBe('icon');
    expect(saved.grouped).toBe(false);
    expect(readQuickBarConfig(storage)).toEqual(custom);

    const legacy = toLegacyQuickBarDoc(norm);
    expect(legacy.order.slice(0, 2)).toEqual(['tbSsl', 'tbRewrite']);
    expect(legacy.displayMode).toBe('auto');
    expect(legacy.grouped).toBe(true);

    const ordered = applyQuickBarToTools(
      TOOL_GROUPS[0].items,
      ['qr', 'ai', 'throttle'],
      new Set<ToolId>(['ai']),
    );
    expect(ordered.map((t) => t.id)).toEqual(['qr', 'throttle']);
  });
});
