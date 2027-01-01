import { describe, expect, it } from 'vitest';
import type { DataTransferConflictItem, DataTransferItemStatus, DataTransferManifest } from './data-transfer-api';
import {
  applyConflictDecision,
  buildImportAvailMap,
  buildImportPayload,
  CONFIG_GROUPS,
  countEffectiveAvailableItems,
  createConflictState,
  currentConflictItem,
  formatBytes,
  formatDuration,
  getEffectiveSelectedItems,
  getGroupCheckState,
  getImportSelectableBatches,
  selectAllItems,
  toggleGroupSelection,
  toggleItemSelection,
} from './data-transfer';

function fullAvailMap(): Record<string, DataTransferItemStatus> {
  const map: Record<string, DataTransferItemStatus> = {};
  for (const g of CONFIG_GROUPS) {
    for (const it of g.items) {
      map[it.id] = { available: true, count: it.showCount ? 3 : 1 };
    }
  }
  return map;
}

describe('data-transfer config tree selection', () => {
  it('defines the exact 5 config groups with 24 items', () => {
    expect(CONFIG_GROUPS.map((g) => g.key)).toEqual([
      'coreConfig',
      'rules',
      'scripts',
      'rest',
      'ai',
    ]);
    const total = CONFIG_GROUPS.reduce((sum, g) => sum + g.items.length, 0);
    expect(total).toBe(24);
  });

  it('computes checked / indeterminate / disabled states per group', () => {
    const restGrp = CONFIG_GROUPS.find((g) => g.key === 'rest')!;
    const avail = fullAvailMap();

    // All 4 selectable & selected
    const all = selectAllItems(avail, true, true);
    expect(getGroupCheckState(restGrp, avail, all, true, true)).toEqual({
      disabled: false,
      checked: true,
      indeterminate: false,
      selectedCount: 4,
      selectableCount: 4,
    });

    // Exclude secrets hides rest.cookies from selectableCount (4 -> 3)
    const stNoSecret = getGroupCheckState(restGrp, avail, all, true, false);
    expect(stNoSecret.selectableCount).toBe(3);
    expect(stNoSecret.selectedCount).toBe(3);
    expect(stNoSecret.checked).toBe(true);
    expect(stNoSecret.indeterminate).toBe(false);
    expect(getEffectiveSelectedItems(avail, all, true, false)).not.toContain('rest.cookies');
    expect(countEffectiveAvailableItems(avail, true, false)).toBe(23);

    // Partial selection sets indeterminate = true
    const partial = toggleItemSelection(all, 'rest.collections', false);
    const stPart = getGroupCheckState(restGrp, avail, partial, true, true);
    expect(stPart.checked).toBe(false);
    expect(stPart.indeterminate).toBe(true);
    expect(stPart.selectedCount).toBe(3);

    // Toggle group off clears only selectable items in that group
    const cleared = toggleGroupSelection(restGrp, avail, all, false, true, false);
    expect(cleared.has('rest.collections')).toBe(false);
    expect(cleared.has('rest.environments')).toBe(false);
    expect(cleared.has('rest.workspace')).toBe(false);
    // Secret item was excluded from toggling when secretGate && !includeSecrets
    expect(cleared.has('rest.cookies')).toBe(true);

    // Group with no available items is disabled
    const aiGrp = CONFIG_GROUPS.find((g) => g.key === 'ai')!;
    const emptyAvail: Record<string, DataTransferItemStatus> = {};
    expect(getGroupCheckState(aiGrp, emptyAvail, new Set(), false, true)).toEqual({
      disabled: true,
      checked: false,
      indeterminate: false,
      selectedCount: 0,
      selectableCount: 0,
    });
  });

  it('maps manifest availability and filters batches by import mode', () => {
    const manifest: DataTransferManifest = {
      format: 'qing-data-bundle',
      version: 1,
      exportedAt: '2027-01-01T00:00:00Z',
      platform: 'darwin',
      includeSecrets: false,
      excluded: [],
      modules: {
        coreConfig: true,
        rules: true,
        scripts: true,
        rest: false,
        ai: false,
        captureHistory: true,
        restHistory: true,
        grpcHistory: false,
        aiHistory: false,
      },
      items: ['core.config', 'rules.rules', 'scripts.files'],
      counts: {
        rulesFiles: 1,
        scriptFiles: 7,
        restFiles: 0,
        skillFiles: 0,
        historyBatches: 2,
        restHistory: 4,
        grpcHistory: 0,
        aiHistory: 0,
      },
      historyBatches: [
        { id: 'b1', count: 5, sizeBytes: 100, alreadyExists: true },
        { id: 'b2', count: 3, sizeBytes: 200, alreadyExists: false },
      ],
    };

    const avail = buildImportAvailMap(manifest);
    expect(avail['scripts.files']).toEqual({ available: true, count: 7 });
    expect(avail['core.listui']).toEqual({ available: false, count: 0 });

    expect(getImportSelectableBatches(manifest, 'incremental').map((b) => b.id)).toEqual(['b2']);
    expect(getImportSelectableBatches(manifest, 'replace').map((b) => b.id)).toEqual(['b1', 'b2']);

    const payload = buildImportPayload({
      path: '/tmp/backup.zip',
      mode: 'incremental',
      manifest,
      selectedItems: new Set(['core.config', 'rules.rules']),
      selectedBatches: new Set(['b2']),
      otherHist: { restHistory: true, grpcHistory: true, aiHistory: false },
      conflictDecisions: { 'rules.rules::r1': 'incoming' },
    });
    expect(payload.modules.coreConfig).toBe(true);
    expect(payload.modules.rules).toBe(true);
    expect(payload.modules.scripts).toBe(false);
    expect(payload.modules.captureHistory).toBe(true);
    expect(payload.modules.restHistory).toBe(true);
    expect(payload.modules.grpcHistory).toBe(false);
    expect(payload.historyBatchIds).toEqual(['b2']);
    expect(payload.conflictDecisions).toEqual({ 'rules.rules::r1': 'incoming' });
  });
});

describe('conflict resolution reducer', () => {
  const sample: DataTransferConflictItem[] = [
    { key: 'k1', module: 'rules', itemId: 'rules.rules', name: 'Rule A', localSummary: 'L1', incomingSummary: 'I1' },
    { key: 'k2', module: 'rules', itemId: 'rules.rules', name: 'Rule B', localSummary: 'L2', incomingSummary: 'I2' },
    { key: 'k3', module: 'scripts', itemId: 'scripts.files', name: 'a.js', localSummary: 'L3', incomingSummary: 'I3' },
  ];

  it('resolves items sequentially and tracks overwrite/skip counts', () => {
    let st = createConflictState(sample);
    expect(currentConflictItem(st)?.key).toBe('k1');

    st = applyConflictDecision(st, 'incoming', false);
    expect(st.overwriteCount).toBe(1);
    expect(st.skipCount).toBe(0);
    expect(st.status).toBe('active');
    expect(currentConflictItem(st)?.key).toBe('k2');

    st = applyConflictDecision(st, 'local', false);
    st = applyConflictDecision(st, 'incoming', false);
    expect(st.status).toBe('resolved');
    expect(st.overwriteCount).toBe(2);
    expect(st.skipCount).toBe(1);
    expect(st.decisions).toEqual({ k1: 'incoming', k2: 'local', k3: 'incoming' });
    expect(currentConflictItem(st)).toBeNull();
  });

  it('applies decision to all remaining items when applyAll is true', () => {
    let st = createConflictState(sample);
    st = applyConflictDecision(st, 'local', false);
    st = applyConflictDecision(st, 'incoming', true);

    expect(st.status).toBe('resolved');
    expect(st.defaultPolicy).toBe('incoming');
    expect(st.decisions).toEqual({ k1: 'local', k2: 'incoming', k3: 'incoming' });
    expect(st.overwriteCount).toBe(2);
    expect(st.skipCount).toBe(1);
  });

  it('cancels immediately without recording partial decision', () => {
    let st = createConflictState(sample);
    st = applyConflictDecision(st, 'incoming', false);
    st = applyConflictDecision(st, 'cancel', false);

    expect(st.status).toBe('canceled');
    expect(st.decisions).toEqual({ k1: 'incoming' });
    expect(currentConflictItem(st)).toBeNull();
  });

  it('formats bytes and durations cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB');
    expect(formatDuration(4500)).toBe('4s');
    expect(formatDuration(125000)).toBe('2m 05s');
  });
});
