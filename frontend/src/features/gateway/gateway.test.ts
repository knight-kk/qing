import { describe, expect, it } from 'vitest';
import { enableRulesWithMutex, enforceMutexRules } from '../rules/rule-folder-tree';
import {
  GATEWAY_ACTIONS_BY_LAYER,
  GATEWAY_RULE_TYPES_BY_LAYER,
  appendGatewayValuesToEntry,
  coerceGatewayEntryForLayer,
  createBlankGatewayEntry,
  findGatewayAppRuleIndex,
  flattenGatewayEntriesForSave,
  gatewayActionPriority,
  gatewayAppValueKey,
  normalizeGatewayConfig,
  normalizeGatewayEntry,
  parseGatewayPrefill,
  resolveGatewayPrefillAction,
  shouldShowInListOption,
} from './gateway-api';

describe('gateway-api L4 / L7 matrix', () => {
  it('enforces exact L7 and L4 action & ruleType matrices', () => {
    expect(GATEWAY_ACTIONS_BY_LAYER.l7).toEqual([
      'allow',
      'bypass',
      'block',
      'blockIn',
      'suspend',
      'suspendIn',
    ]);
    expect(GATEWAY_ACTIONS_BY_LAYER.l4).toEqual(['allow', 'bypass', 'block']);
    expect(GATEWAY_RULE_TYPES_BY_LAYER.l7).toEqual(['domain', 'ip', 'app', 'http', 'ws']);
    expect(GATEWAY_RULE_TYPES_BY_LAYER.l4).toEqual(['domain', 'ip', 'app']);
  });

  it('coerces incompatible action/ruleType/showInList when switching L7 -> L4', () => {
    const l7 = createBlankGatewayEntry({
      layer: 'l7',
      action: 'suspendIn',
      ruleType: 'ws',
      showInList: true,
    });
    expect(l7.showInList).toBe(false); // suspendIn does not support showInList

    const coerced = coerceGatewayEntryForLayer(l7, 'l4');
    expect(coerced.layer).toBe('l4');
    expect(coerced.action).toBe('allow');
    expect(coerced.ruleType).toBe('domain');
    expect(coerced.showInList).toBe(false);
  });

  it('shows showInList option ONLY for block and blockIn', () => {
    expect(shouldShowInListOption('block')).toBe(true);
    expect(shouldShowInListOption('blockIn')).toBe(true);
    expect(shouldShowInListOption('allow')).toBe(false);
    expect(shouldShowInListOption('bypass')).toBe(false);
    expect(shouldShowInListOption('suspend')).toBe(false);
    expect(shouldShowInListOption('suspendIn')).toBe(false);
  });

  it('orders priorities as allow > bypass > block/blockIn > suspend/suspendIn', () => {
    expect(gatewayActionPriority('allow')).toBeLessThan(gatewayActionPriority('bypass'));
    expect(gatewayActionPriority('bypass')).toBeLessThan(gatewayActionPriority('block'));
    expect(gatewayActionPriority('block')).toBe(gatewayActionPriority('blockIn'));
    expect(gatewayActionPriority('block')).toBeLessThan(gatewayActionPriority('suspend'));
    expect(gatewayActionPriority('suspend')).toBe(gatewayActionPriority('suspendIn'));
  });
});

describe('gateway-api app matching and prefill resolution', () => {
  it('normalizes app keys ignoring case and .exe suffix (non-wildcard)', () => {
    expect(gatewayAppValueKey('Chrome.EXE')).toBe('chrome');
    expect(gatewayAppValueKey('chrome')).toBe('chrome');
    expect(gatewayAppValueKey('com.tencent.mm')).toBe('com.tencent.mm');
    expect(gatewayAppValueKey('*chrome*.exe')).toBe('*chrome*.exe');
  });

  it('detects existing app matcher and avoids duplicates on append', () => {
    const entry = normalizeGatewayEntry({
      id: 'g1',
      layer: 'l7',
      action: 'bypass',
      ruleType: 'app',
      rules: [{ method: '', url: 'chrome.exe', wildcard: true, enabled: true }],
    });
    expect(findGatewayAppRuleIndex(entry, 'CHROME')).toBe(0);
    const dup = appendGatewayValuesToEntry(entry, ['chrome', 'firefox.exe']);
    expect(dup.added).toBe(1);
    expect(dup.entry.rules).toHaveLength(2);
    expect(dup.entry.rules[1].url).toBe('firefox.exe');
  });

  it('resolves prefill into hit-existing, append-single, pick-target, or create-new', () => {
    const prefill = parseGatewayPrefill({
      kind: 'gateway',
      ruleType: 'app',
      action: 'bypass',
      values: ['slack.exe'],
      reuseExisting: true,
    });
    expect(prefill).not.toBeNull();

    // 0 candidates -> create-new
    expect(resolveGatewayPrefillAction([], prefill)).toEqual({ mode: 'create-new' });

    const r1 = normalizeGatewayEntry({
      id: 'a1',
      name: 'Work Apps',
      action: 'bypass',
      ruleType: 'app',
      rules: [{ method: '', url: 'teams.exe', wildcard: true, enabled: true }],
    });
    // 1 candidate -> append-single
    expect(resolveGatewayPrefillAction([r1], prefill)).toEqual({
      mode: 'append-single',
      entryId: 'a1',
    });

    const r2 = normalizeGatewayEntry({
      id: 'a2',
      name: 'Chat Apps',
      action: 'bypass',
      ruleType: 'app',
      rules: [{ method: '', url: 'discord.exe', wildcard: true, enabled: true }],
    });
    // >=2 candidates -> pick-target
    const pick = resolveGatewayPrefillAction([r1, r2], prefill);
    expect(pick.mode).toBe('pick-target');
    if (pick.mode === 'pick-target') {
      expect(pick.candidates.map((c) => c.id)).toEqual(['a1', 'a2']);
      expect(pick.targetLabel).toBe('slack.exe');
    }

    const r3 = normalizeGatewayEntry({
      id: 'a3',
      name: 'Existing Slack',
      action: 'bypass',
      ruleType: 'app',
      enabled: true,
      rules: [{ method: '', url: 'SLACK', wildcard: true, enabled: true }],
    });
    // Exact hit -> hit-existing
    expect(resolveGatewayPrefillAction([r1, r2, r3], prefill)).toEqual({
      mode: 'hit-existing',
      entryId: 'a3',
      matcherIdx: 0,
      active: true,
    });
  });
});

describe('gateway-api ordering & mutex folder integration', () => {
  it('flattens root entries before folder entries regardless of collapse state', () => {
    const cfg = normalizeGatewayConfig({
      enabled: true,
      folders: ['prod', 'dev'],
      collapsed: { prod: true },
      gateways: [
        { id: '1', name: 'Prod1', folder: 'prod', layer: 'l7', action: 'bypass', ruleType: 'domain', rules: [], enabled: true, showInList: false },
        { id: '2', name: 'Root1', folder: '', layer: 'l7', action: 'allow', ruleType: 'domain', rules: [], enabled: true, showInList: false },
        { id: '3', name: 'Dev1', folder: 'dev', layer: 'l7', action: 'block', ruleType: 'domain', rules: [], enabled: true, showInList: false },
      ],
    });
    expect(flattenGatewayEntriesForSave(cfg).map((e) => e.id)).toEqual(['2', '1', '3']);
  });

  it('keeps only one active rule inside a mutex folder', () => {
    const cfg = normalizeGatewayConfig({
      enabled: true,
      folders: ['profiles'],
      mutexFolders: ['profiles'],
      gateways: [
        { id: 'm1', name: 'Env A', folder: 'profiles', layer: 'l7', action: 'bypass', ruleType: 'domain', rules: [], enabled: true, showInList: false },
        { id: 'm2', name: 'Env B', folder: 'profiles', layer: 'l7', action: 'bypass', ruleType: 'domain', rules: [], enabled: true, showInList: false },
      ],
    });
    const enforced = enforceMutexRules(cfg.mutexFolders, cfg.gateways, {
      getFolder: (e) => e.folder,
      isEnabled: (e) => e.enabled,
    });
    expect(enforced.disabled).toHaveLength(1);
    expect(cfg.gateways.filter((g) => g.enabled)).toHaveLength(1);

    const target = cfg.gateways[1];
    enableRulesWithMutex(cfg.mutexFolders, cfg.gateways, [target], {
      getFolder: (e) => e.folder,
      isEnabled: (e) => e.enabled,
    });
    expect(cfg.gateways[0].enabled).toBe(false);
    expect(cfg.gateways[1].enabled).toBe(true);
  });
});
