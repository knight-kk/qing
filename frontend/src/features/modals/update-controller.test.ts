import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateCheckResult } from './modal-bus';
import {
  classifyUpdateAsset,
  createUpdateController,
  formatUpdateSize,
  formatUpdateSpeed,
  formatVersionTag,
  normalizeSourceMode,
  shouldPromptUpdate,
  UPDATE_IDLE_COOLDOWN_MS,
  UPDATE_POLL_TICK_MS,
  UPDATE_REMIND_RETRY_MS,
  UPDATE_STARTUP_DELAY_MS,
  type UpdateConfigPayload,
} from './update-controller';

function baseConfig(overrides: Partial<UpdateConfigPayload> = {}): UpdateConfigPayload {
  return {
    ok: true,
    source: 'auto',
    customMirror: '',
    autoCheck: true,
    checkIntervalHours: 24,
    lastCheckMs: 0,
    skippedVersion: '',
    snoozedVersion: '',
    snoozedAtMs: 0,
    ...overrides,
  };
}

function updateResult(overrides: Partial<UpdateCheckResult> = {}): UpdateCheckResult {
  return {
    ok: true,
    currentVersion: '1.0.0',
    latestVersion: 'v1.2.0',
    hasUpdate: true,
    currentIsDev: false,
    notes: '## Highlights\n- Faster proxy',
    ...overrides,
  };
}

describe('update-controller pure helpers', () => {
  it('formats version tags, sizes, speeds, and classifies assets', () => {
    expect(formatVersionTag('1.2.3')).toBe('v1.2.3');
    expect(formatVersionTag('V1.2.3')).toBe('v1.2.3');
    expect(formatUpdateSize(2 * 1024 * 1024)).toBe('2.0 MB');
    expect(formatUpdateSpeed(512 * 1024)).toBe('512.0 KB/s');
    expect(classifyUpdateAsset({ name: 'SHA256SUMS.txt', size: 100, downloadUrl: '' })).toBe('checksum');
    expect(classifyUpdateAsset({ name: 'README.md', size: 100, downloadUrl: '' })).toBe('meta');
    expect(classifyUpdateAsset({ name: 'qing-darwin-arm64.zip', size: 100, downloadUrl: '' })).toBe('package');
    expect(normalizeSourceMode('cn')).toBe('cn');
    expect(normalizeSourceMode('github')).toBe('github');
    expect(normalizeSourceMode('custom')).toBe('custom');
    expect(normalizeSourceMode('bogus')).toBe('auto');
  });

  it('evaluates skipped, snoozed, session-dismissed, and clock rollback', () => {
    const now = 1_000_000_000;
    const cfg = {
      autoCheck: true,
      checkIntervalHours: 6,
      skippedVersion: '1.2.0',
      snoozedVersion: '',
      snoozedAtMs: 0,
    };
    expect(shouldPromptUpdate(updateResult(), cfg, new Set(), now)).toBe(false);

    // Snoozed within interval -> suppressed
    const snoozed = {
      ...cfg,
      skippedVersion: '',
      snoozedVersion: 'v1.2.0',
      snoozedAtMs: now - 3600 * 1000,
    };
    expect(shouldPromptUpdate(updateResult(), snoozed, new Set(), now)).toBe(false);

    // Snoozed past interval -> allowed
    expect(shouldPromptUpdate(updateResult(), snoozed, new Set(), now + 6 * 3600 * 1000)).toBe(true);

    // Clock moved backwards -> not permanently frozen
    expect(shouldPromptUpdate(updateResult(), snoozed, new Set(), snoozed.snoozedAtMs - 10_000)).toBe(true);

    // Session dismissed -> suppressed
    expect(
      shouldPromptUpdate(updateResult(), { ...cfg, skippedVersion: '' }, new Set(['1.2.0']), now),
    ).toBe(false);

    // autoCheck disabled -> suppressed
    expect(
      shouldPromptUpdate(updateResult(), { ...cfg, autoCheck: false, skippedVersion: '' }, new Set(), now),
    ).toBe(false);
  });
});

describe('createUpdateController scheduling and suppression', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits startup delay, runs auto-check, and respects checkIntervalHours on poll', async () => {
    const loadConfig = vi.fn(async () => baseConfig({ checkIntervalHours: 6 }));
    const checkUpdate = vi.fn(async () => updateResult());
    const onRemind = vi.fn();

    const ctrl = createUpdateController({
      loadConfig,
      patchConfig: async (p) => baseConfig(p),
      checkUpdate,
      isHidden: () => false,
      isSuppressed: () => false,
      onRemind,
    });

    ctrl.start();
    expect(checkUpdate).not.toHaveBeenCalled();

    // Advance startup delay
    await vi.advanceTimersByTimeAsync(UPDATE_STARTUP_DELAY_MS);
    expect(checkUpdate).toHaveBeenCalledTimes(1);
    expect(onRemind).toHaveBeenCalledTimes(1);

    // Next poll tick (15m) is within 6h interval -> skipped
    await vi.advanceTimersByTimeAsync(UPDATE_POLL_TICK_MS);
    expect(checkUpdate).toHaveBeenCalledTimes(1);

    ctrl.stop();
  });

  it('respects autoCheck=false without calling checkUpdate', async () => {
    const checkUpdate = vi.fn(async () => updateResult());
    const ctrl = createUpdateController({
      loadConfig: async () => baseConfig({ autoCheck: false }),
      patchConfig: async (p) => baseConfig(p),
      checkUpdate,
      isHidden: () => false,
      isSuppressed: () => false,
      onRemind: vi.fn(),
    });

    ctrl.start();
    await vi.advanceTimersByTimeAsync(UPDATE_STARTUP_DELAY_MS);
    expect(checkUpdate).not.toHaveBeenCalled();
    ctrl.stop();
  });

  it('suppresses reminder while typing or blocking modal is open, then waits idle cooldown', async () => {
    let suppressed = true;
    const onRemind = vi.fn();
    const ctrl = createUpdateController({
      loadConfig: async () => baseConfig(),
      patchConfig: async (p) => baseConfig(p),
      checkUpdate: async () => updateResult(),
      isHidden: () => false,
      isSuppressed: () => suppressed,
      onRemind,
    });

    await ctrl.runAutoCheck();
    expect(onRemind).not.toHaveBeenCalled();

    // User finishes typing / closes modal
    suppressed = false;
    await vi.advanceTimersByTimeAsync(UPDATE_REMIND_RETRY_MS);
    // Still inside idle cooldown after lastBusyAt
    expect(onRemind).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(UPDATE_IDLE_COOLDOWN_MS);
    expect(onRemind).toHaveBeenCalledTimes(1);
    ctrl.stop();
  });

  it('supports mirror mode config updates and snooze/skip actions', async () => {
    const patchConfig = vi.fn(async (p: Record<string, unknown>) => baseConfig(p));
    const onRemind = vi.fn();
    const ctrl = createUpdateController({
      loadConfig: async () => baseConfig({ source: 'cn' }),
      patchConfig,
      checkUpdate: async () => updateResult(),
      isHidden: () => false,
      isSuppressed: () => false,
      onRemind,
    });

    ctrl.applyConfig({ source: 'custom', customMirror: 'https://mirror.example.com/' });
    expect(ctrl.getState().sourceMode).toBe('custom');
    expect(ctrl.getState().customMirror).toBe('https://mirror.example.com/');

    await ctrl.skipVersion('v1.2.0');
    expect(patchConfig).toHaveBeenCalledWith({ skippedVersion: 'v1.2.0' });

    await ctrl.snoozeVersion('v1.3.0');
    expect(patchConfig).toHaveBeenCalledWith({ snoozedVersion: 'v1.3.0' });
    ctrl.stop();
  });
});
