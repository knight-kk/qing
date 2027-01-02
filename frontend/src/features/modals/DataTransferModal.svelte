<script lang="ts">
  // ============================================================
  // Data Transfer Modal (#dataTransferDlg + #dtConflictDlg)
  // M1-Parity #18 Part 2:
  // - 5-group config tree export/import with indeterminate checkboxes
  // - Sensitive credentials toggle
  // - History batch selection drawer + search + large warning
  // - Merge (incremental) vs overwrite (replace) mode
  // - SSE export/import progress streams + cancel
  // - Conflict resolution sub-modal (#dtConflictDlg)
  // ============================================================
  import './modals.css';
  import { onDestroy } from 'svelte';
  import { ApiError } from '../../lib/api/http';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import { confirmDialog } from '../../lib/ui/dialog-service';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import { revealPath } from '../../lib/save';
  import {
    applyConflictDecision,
    batchDisplayName,
    buildImportAvailMap,
    buildImportPayload,
    CONFIG_GROUPS,
    countEffectiveAvailableItems,
    createConflictState,
    currentConflictItem,
    formatBytes,
    formatDuration,
    formatTimestamp,
    getEffectiveSelectedItems,
    getGroupCheckState,
    getImportSelectableBatches,
    getItemStatus,
    isItemExcludedBySecret,
    LARGE_HISTORY_WARN_BYTES,
    selectAllItems,
    toggleGroupSelection,
    toggleItemSelection,
    type ConflictAction,
    type ConflictState,
  } from './data-transfer';
  import {
    cancelDataTransferExport,
    cancelDataTransferImport,
    checkImportConflicts,
    exportProgressEventUrl,
    fetchDataTransferOverview,
    importProgressEventUrl,
    inspectImportArchive,
    pickNativeDirectory,
    pickNativeZipFile,
    startDataTransferExport,
    startDataTransferImport,
    type DataTransferExportProgress,
    type DataTransferImportProgress,
    type DataTransferItemStatus,
    type DataTransferManifest,
    type DataTransferOverview,
  } from './data-transfer-api';
  import type { DataTransferTab } from './modal-bus';

  let {
    open = $bindable(false),
    initialTab = 'export',
    onClose,
  }: {
    open?: boolean;
    initialTab?: DataTransferTab;
    onClose?: () => void;
  } = $props();

  let mode = $state<DataTransferTab>('export');
  let busy = $state(false);
  let wasOpen = false;

  // Export state
  let overview = $state<DataTransferOverview | null>(null);
  let overviewLoading = $state(false);
  let overviewError = $state('');
  let exportTargetDir = $state('');
  let exportTargetDirValid = $state<boolean | null>(null);
  let includeSecrets = $state(true);
  let exportSelectedItems = $state<Set<string>>(new Set());
  let exportExpandedGroups = $state<Set<string>>(new Set());
  let exportSelectedBatches = $state<Set<string>>(new Set());
  let exportBatchDrawerOpen = $state(false);
  let exportBatchSearch = $state('');
  let exportOtherHist = $state({ restHistory: false, grpcHistory: false, aiHistory: false });
  let exportView = $state<'edit' | 'progress' | 'done'>('edit');
  let exportTaskId = $state('');
  let exportCanceling = $state(false);
  let exportProgress = $state<DataTransferExportProgress | null>(null);
  let exportDoneInfo = $state<{ path: string; size: number; elapsedMs: number; summary: string } | null>(null);

  // Import state
  let importPath = $state('');
  let importFilename = $state('');
  let importZipSize = $state(0);
  let importMode = $state<'incremental' | 'replace'>('incremental');
  let importManifest = $state<DataTransferManifest | null>(null);
  let importAvailMap = $state<Record<string, DataTransferItemStatus>>({});
  let importSelectedItems = $state<Set<string>>(new Set());
  let importExpandedGroups = $state<Set<string>>(new Set());
  let importSelectedBatches = $state<Set<string>>(new Set());
  let importBatchDrawerOpen = $state(false);
  let importHistSelected = $state({ restHistory: false, grpcHistory: false, aiHistory: false });
  let importView = $state<'edit' | 'progress'>('edit');
  let importTaskId = $state('');
  let importCanceling = $state(false);
  let importProgress = $state<DataTransferImportProgress | null>(null);

  // Conflict sub-modal state
  let conflictOpen = $state(false);
  let conflictState = $state<ConflictState | null>(null);
  let conflictApplyAll = $state(false);
  let conflictResolver: ((res: ConflictState) => void) | null = null;

  let exportES: EventSource | null = null;
  let importES: EventSource | null = null;
  let warmTimer: ReturnType<typeof setTimeout> | null = null;
  let warmAttempts = 0;

  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);

  function setIndeterminate(node: HTMLInputElement, value: boolean) {
    node.indeterminate = value;
    return {
      update(next: boolean) {
        node.indeterminate = next;
      },
    };
  }

  function loadSavedDir(): string {
    try {
      return localStorage.getItem('qing.savedir') || '';
    } catch {
      return '';
    }
  }

  function saveSavedDir(dir: string): void {
    if (!dir) return;
    try {
      localStorage.setItem('qing.savedir', dir);
    } catch {
      /* ignore */
    }
  }

  function moduleDisplayName(mod?: string): string {
    switch (mod) {
      case 'coreConfig':
        return t('datatransfer.grp_core');
      case 'rules':
        return t('datatransfer.grp_rules');
      case 'scripts':
        return t('datatransfer.grp_scripts');
      case 'rest':
        return t('datatransfer.grp_rest');
      case 'ai':
        return t('datatransfer.grp_ai');
      case 'captureHistory':
        return t('datatransfer.mod_name_cap_hist');
      case 'restHistory':
        return t('datatransfer.mod_name_rest_hist');
      case 'grpcHistory':
        return t('datatransfer.mod_name_grpc_hist');
      case 'aiHistory':
        return t('datatransfer.mod_name_ai_hist');
      case 'manifest':
        return t('datatransfer.mod_name_manifest');
      default:
        return '';
    }
  }

  function stopStreams(): void {
    if (exportES) {
      exportES.close();
      exportES = null;
    }
    if (importES) {
      importES.close();
      importES = null;
    }
    if (warmTimer) {
      clearTimeout(warmTimer);
      warmTimer = null;
    }
    warmAttempts = 0;
  }

  onDestroy(stopStreams);

  function buildSelectionSummary(cfgCount: number, capCount: number, otherCount: number): string[] {
    const parts: string[] = [];
    if (cfgCount > 0) parts.push(t('datatransfer.summary_cfg', { n: cfgCount }));
    if (capCount > 0) parts.push(t('datatransfer.summary_batches', { n: capCount }));
    if (otherCount > 0) parts.push(t('datatransfer.summary_other_hist', { n: otherCount }));
    return parts;
  }

  // Export derived values
  const exportEffectiveItems = $derived(
    overview ? getEffectiveSelectedItems(overview.items, exportSelectedItems, true, includeSecrets) : [],
  );
  const exportAvailCount = $derived(
    overview ? countEffectiveAvailableItems(overview.items, true, includeSecrets) : 0,
  );
  const exportBatches = $derived(overview?.historyBatches ?? []);
  const filteredExportBatches = $derived.by(() => {
    const q = exportBatchSearch.trim().toLowerCase();
    if (!q) return exportBatches;
    return exportBatches.filter((b) =>
      `${batchDisplayName(b)} ${formatTimestamp(b.startedAt)} ${b.name ?? ''} ${b.id}`.toLowerCase().includes(q),
    );
  });
  const exportSelectedBatchBytes = $derived.by(() => {
    let total = 0;
    for (const b of exportBatches) {
      if (exportSelectedBatches.has(b.id)) total += b.sizeBytes || 0;
    }
    return total;
  });
  const exportOtherHistCount = $derived(
    (overview?.counts.restHistory && exportOtherHist.restHistory ? 1 : 0) +
      (overview?.counts.grpcHistory && exportOtherHist.grpcHistory ? 1 : 0) +
      (overview?.counts.aiHistory && exportOtherHist.aiHistory ? 1 : 0),
  );
  const canStartExport = $derived(
    Boolean(overview) &&
      !busy &&
      exportView === 'edit' &&
      (exportEffectiveItems.length > 0 || exportSelectedBatches.size > 0 || exportOtherHistCount > 0),
  );
  const exportFootSummary = $derived.by(() => {
    if (!overview) return '';
    const parts = buildSelectionSummary(
      exportEffectiveItems.length,
      exportSelectedBatches.size,
      exportOtherHistCount,
    );
    if (parts.length === 0) return t('datatransfer.empty_selection');
    if (exportSelectedBatchBytes > 0) {
      return t('datatransfer.summary_export_size', {
        items: parts.join(' · '),
        size: formatBytes(exportSelectedBatchBytes),
      });
    }
    return t('datatransfer.summary_export', { items: parts.join(' · ') });
  });

  // Import derived values
  const importAvailCount = $derived(
    importManifest ? countEffectiveAvailableItems(importAvailMap, false, true) : 0,
  );
  const importSelectableBatches = $derived(getImportSelectableBatches(importManifest, importMode));
  const importSelectedBatchBytes = $derived.by(() => {
    let total = 0;
    for (const b of importSelectableBatches) {
      if (importSelectedBatches.has(b.id)) total += b.sizeBytes || 0;
    }
    return total;
  });
  const importOtherHistCount = $derived(
    (importManifest?.modules.restHistory && importHistSelected.restHistory ? 1 : 0) +
      (importManifest?.modules.grpcHistory && importHistSelected.grpcHistory ? 1 : 0) +
      (importManifest?.modules.aiHistory && importHistSelected.aiHistory ? 1 : 0),
  );
  const canStartImport = $derived(
    Boolean(importManifest) &&
      !busy &&
      importView === 'edit' &&
      (importSelectedItems.size > 0 || importSelectedBatches.size > 0 || importOtherHistCount > 0),
  );
  const importFootSummary = $derived.by(() => {
    if (!importManifest) return '';
    const parts = buildSelectionSummary(
      importSelectedItems.size,
      importSelectedBatches.size,
      importOtherHistCount,
    );
    if (parts.length === 0) return t('datatransfer.summary_import_empty');
    if (importMode === 'replace') {
      return t('datatransfer.import_summary_replace_mode', { items: parts.join(' · ') });
    }
    return t('datatransfer.summary_import', { items: parts.join(' · ') });
  });

  const activeConflict = $derived(conflictState ? currentConflictItem(conflictState) : null);
  const conflictRemaining = $derived(
    conflictState ? Math.max(0, conflictState.conflicts.length - conflictState.index - 1) : 0,
  );

  const headBadge = $derived.by(() => {
    if (exportView === 'progress' || importView === 'progress') {
      return { text: t('datatransfer.badge_in_progress'), warn: false };
    }
    if (mode === 'export') {
      if (exportView === 'done') return { text: '', warn: false };
      return { text: t('datatransfer.badge_no_ca'), warn: false };
    }
    return {
      text: t(importMode === 'replace' ? 'datatransfer.badge_replace' : 'datatransfer.badge_merge'),
      warn: importMode === 'replace',
    };
  });

  const modalTitle = $derived(
    mode === 'export'
      ? exportView === 'done'
        ? t('datatransfer.done_title')
        : t('datatransfer.export_title')
      : t('datatransfer.import_title'),
  );

  function scheduleWarmPoll(): void {
    if (warmTimer) clearTimeout(warmTimer);
    if (warmAttempts >= 6 || !open || mode !== 'export' || exportView !== 'edit') return;
    warmAttempts += 1;
    warmTimer = setTimeout(async () => {
      warmTimer = null;
      if (!open || mode !== 'export' || exportView !== 'edit' || !overview) return;
      try {
        const fresh = await fetchDataTransferOverview();
        const sizeById: Record<string, number> = Object.create(null);
        for (const fb of fresh.historyBatches ?? []) {
          if (fb.id && fb.sizeBytes > 0) sizeById[fb.id] = fb.sizeBytes;
        }
        let changed = false;
        const nextBatches = overview.historyBatches.map((b) => {
          const sz = Object.hasOwn(sizeById, b.id) ? sizeById[b.id] : 0;
          if (sz && b.sizeBytes !== sz) {
            changed = true;
            return { ...b, sizeBytes: sz };
          }
          return b;
        });
        if (changed) overview = { ...overview, historyBatches: nextBatches };
        if (fresh.warmingSizes) scheduleWarmPoll();
      } catch {
        /* ignore warm poll errors */
      }
    }, 1200);
  }

  async function loadOverview(): Promise<void> {
    overviewLoading = true;
    overviewError = '';
    overview = null;
    try {
      const data = await fetchDataTransferOverview(exportTargetDir || undefined);
      overview = data;
      if (exportTargetDir && typeof data.targetDirValid === 'boolean') {
        exportTargetDirValid = data.targetDirValid;
      }
      exportSelectedItems = selectAllItems(data.items, false, true);
      if (data.warmingSizes) scheduleWarmPoll();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      overviewError = t('datatransfer.overview_fail', { err: msg });
      toastError(overviewError, e);
    } finally {
      overviewLoading = false;
    }
  }

  function resetExportState(): void {
    exportTargetDir = loadSavedDir();
    exportTargetDirValid = exportTargetDir ? null : false;
    includeSecrets = true;
    exportSelectedItems = new Set();
    exportExpandedGroups = new Set();
    exportSelectedBatches = new Set();
    exportBatchDrawerOpen = false;
    exportBatchSearch = '';
    exportOtherHist = { restHistory: false, grpcHistory: false, aiHistory: false };
    exportView = 'edit';
    exportTaskId = '';
    exportCanceling = false;
    exportProgress = null;
    exportDoneInfo = null;
    void loadOverview();
  }

  function resetImportState(): void {
    importPath = '';
    importFilename = '';
    importZipSize = 0;
    importMode = 'incremental';
    importManifest = null;
    importAvailMap = {};
    importSelectedItems = new Set();
    importExpandedGroups = new Set();
    importSelectedBatches = new Set();
    importBatchDrawerOpen = false;
    importHistSelected = { restHistory: false, grpcHistory: false, aiHistory: false };
    importView = 'edit';
    importTaskId = '';
    importCanceling = false;
    importProgress = null;
  }

  function switchMode(next: DataTransferTab): void {
    if (exportView === 'progress' || importView === 'progress') return;
    mode = next;
    if (next === 'export') {
      if (!overview) resetExportState();
    } else if (!importManifest && !importPath) {
      resetImportState();
    }
  }

  async function pickExportDir(): Promise<string> {
    try {
      const res = await pickNativeDirectory(t('datatransfer.pick_export_dir'), exportTargetDir);
      if (res.canceled || !res.path) return '';
      exportTargetDir = res.path;
      exportTargetDirValid = true;
      saveSavedDir(res.path);
      return res.path;
    } catch (e) {
      if (e instanceof ApiError && e.status === 501) {
        toast(t('io.export_desktop_only'));
        return '';
      }
      const msg = e instanceof Error ? e.message : String(e);
      toastError(t('datatransfer.export_fail', { err: msg }), e);
      return '';
    }
  }

  function toggleExpand(isExport: boolean, grpKey: string): void {
    const cur = isExport ? exportExpandedGroups : importExpandedGroups;
    const next = cur.has(grpKey)
      ? new Set(Array.from(cur).filter((k) => k !== grpKey))
      : new Set([...cur, grpKey]);
    if (isExport) exportExpandedGroups = next;
    else importExpandedGroups = next;
  }

  function closeModal(): void {
    open = false;
    onClose?.();
  }

  function subscribeExport(taskId: string): void {
    const es = new EventSource(exportProgressEventUrl(taskId));
    exportES = es;
    es.onmessage = (evt) => {
      let data: DataTransferExportProgress | null = null;
      try {
        data = JSON.parse(evt.data) as DataTransferExportProgress;
      } catch {
        return;
      }
      if (!data) return;
      if (data.status === 'done') {
        es.close();
        exportES = null;
        exportCanceling = false;
        const dir = data.dir || exportTargetDir;
        if (dir) saveSavedDir(dir);
        const parts = buildSelectionSummary(
          exportEffectiveItems.length,
          exportSelectedBatches.size,
          exportOtherHistCount,
        );
        exportDoneInfo = {
          path: data.path || '',
          size: data.size || 0,
          elapsedMs: data.elapsedMs || 0,
          summary: parts.join(' · '),
        };
        exportView = 'done';
        return;
      }
      if (data.status === 'canceled') {
        es.close();
        exportES = null;
        exportView = 'edit';
        exportCanceling = false;
        toast(t('datatransfer.export_canceled'));
        return;
      }
      if (data.status === 'error') {
        es.close();
        exportES = null;
        exportView = 'edit';
        exportCanceling = false;
        toast(t('datatransfer.export_fail', { err: data.error || '' }));
        return;
      }
      exportProgress = data;
    };
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED && exportView === 'progress' && !exportCanceling) {
        exportES = null;
        exportView = 'edit';
        toast(t('datatransfer.export_fail', { err: 'connection closed' }));
      }
    };
  }

  async function handleStartExport(): Promise<void> {
    if (!canStartExport) return;
    if (!exportTargetDir || exportTargetDirValid === false) {
      const picked = await pickExportDir();
      if (!picked) return;
    }
    const payload = {
      targetDir: exportTargetDir,
      includeSecrets,
      items: exportEffectiveItems,
      includeCaptureHistory: exportSelectedBatches.size > 0,
      historyBatchIds: Array.from(exportSelectedBatches),
      includeRestHistory: Boolean(overview?.counts.restHistory && exportOtherHist.restHistory),
      includeGrpcHistory: Boolean(overview?.counts.grpcHistory && exportOtherHist.grpcHistory),
      includeAiHistory: Boolean(overview?.counts.aiHistory && exportOtherHist.aiHistory),
    };
    busy = true;
    try {
      const res = await startDataTransferExport(payload);
      if (!res.taskId) throw new Error(res.error || 'Missing taskId');
      exportTaskId = res.taskId;
      exportView = 'progress';
      exportCanceling = false;
      exportProgress = {
        taskId: res.taskId,
        status: 'scanning',
        doneFiles: 0,
        totalFiles: 0,
        doneBytes: 0,
        totalBytes: 0,
        percent: -1,
      };
      subscribeExport(res.taskId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toastError(t('datatransfer.export_fail', { err: msg }), e);
    } finally {
      busy = false;
    }
  }

  async function handleCancelExport(): Promise<void> {
    if (exportView !== 'progress' || exportCanceling) return;
    exportCanceling = true;
    if (exportES) {
      exportES.close();
      exportES = null;
    }
    try {
      await cancelDataTransferExport(exportTaskId);
    } catch {
      /* ignore */
    }
    exportCanceling = false;
    exportView = 'edit';
    toast(t('datatransfer.export_canceled'));
  }

  async function inspectPath(path: string, hintSize = 0): Promise<void> {
    importPath = path.trim();
    importZipSize = hintSize;
    importManifest = null;
    if (!importPath) return;
    busy = true;
    try {
      const res = await inspectImportArchive(importPath);
      importPath = res.path || importPath;
      importFilename = res.filename || importPath.split(/[\\/]/).pop() || importPath;
      importZipSize = res.zipSize || hintSize;
      importManifest = res.manifest;
      const avail = buildImportAvailMap(res.manifest);
      importAvailMap = avail;
      importSelectedItems = selectAllItems(avail, false, true);
      importExpandedGroups = new Set();
      importBatchDrawerOpen = false;
      importHistSelected = {
        restHistory: Boolean(res.manifest.modules.restHistory && res.manifest.counts.restHistory > 0),
        grpcHistory: Boolean(res.manifest.modules.grpcHistory && res.manifest.counts.grpcHistory > 0),
        aiHistory: Boolean(res.manifest.modules.aiHistory && res.manifest.counts.aiHistory > 0),
      };
      importSelectedBatches = new Set(getImportSelectableBatches(res.manifest, importMode).map((b) => b.id));
    } catch (e) {
      importPath = '';
      importManifest = null;
      const msg = e instanceof Error ? e.message : String(e);
      toastError(t('datatransfer.inspect_fail', { err: msg }), e);
    } finally {
      busy = false;
    }
  }

  async function pickImportFile(): Promise<void> {
    if (busy || importView === 'progress') return;
    try {
      const res = await pickNativeZipFile(t('datatransfer.pick_import_file'), loadSavedDir());
      if (res.canceled || !res.path) return;
      await inspectPath(res.path);
    } catch (e) {
      if (e instanceof ApiError && e.status === 501) {
        toast(t('datatransfer.import_desktop_only'));
        return;
      }
      const msg = e instanceof Error ? e.message : String(e);
      toastError(t('datatransfer.inspect_fail', { err: msg }), e);
    }
  }

  function setImportMode(next: 'incremental' | 'replace'): void {
    if (importMode === next) return;
    importMode = next;
    if (importManifest) {
      const selectable = getImportSelectableBatches(importManifest, next);
      const allowed = new Set(selectable.map((b) => b.id));
      if (next === 'replace') {
        importSelectedBatches = new Set(selectable.map((b) => b.id));
      } else {
        importSelectedBatches = new Set(Array.from(importSelectedBatches).filter((id) => allowed.has(id)));
      }
    }
  }

  function openConflictModal(initial: ConflictState): Promise<ConflictState> {
    conflictState = initial;
    conflictApplyAll = false;
    conflictOpen = true;
    return new Promise((resolve) => {
      conflictResolver = resolve;
    });
  }

  function resolveConflictStep(action: ConflictAction): void {
    if (!conflictState) return;
    const next = applyConflictDecision(conflictState, action, action !== 'cancel' && conflictApplyAll);
    conflictState = next;
    conflictApplyAll = false;
    if (next.status !== 'active') {
      conflictOpen = false;
      const done = conflictResolver;
      conflictResolver = null;
      done?.(next);
    }
  }

  function subscribeImport(taskId: string): void {
    const es = new EventSource(importProgressEventUrl(taskId));
    importES = es;
    es.onmessage = (evt) => {
      let data: DataTransferImportProgress | null = null;
      try {
        data = JSON.parse(evt.data) as DataTransferImportProgress;
      } catch {
        return;
      }
      if (!data) return;
      if (data.status === 'done') {
        es.close();
        importES = null;
        importView = 'edit';
        importCanceling = false;
        const r = data.result;
        const added = r?.importedBatches ?? 0;
        const ow = r?.overwrittenConflicts ?? 0;
        const sk = r?.skippedConflicts ?? 0;
        if (r?.mode === 'replace') {
          toast(t('datatransfer.import_ok_replace', { added }));
        } else if (ow > 0 || sk > 0) {
          toast(t('datatransfer.import_ok_detail', { added, ow, sk }));
        } else {
          toast(added > 0 ? t('datatransfer.import_ok_batches', { n: added }) : t('datatransfer.import_ok'));
        }
        open = false;
        onClose?.();
        return;
      }
      if (data.status === 'canceled') {
        es.close();
        importES = null;
        importView = 'edit';
        importCanceling = false;
        toast(t('datatransfer.import_canceled'));
        return;
      }
      if (data.status === 'error') {
        es.close();
        importES = null;
        importView = 'edit';
        importCanceling = false;
        toast(t('datatransfer.import_fail', { err: data.error || '' }));
        return;
      }
      importProgress = data;
    };
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED && importView === 'progress' && !importCanceling) {
        importES = null;
        importView = 'edit';
        toast(t('datatransfer.import_fail', { err: 'connection closed' }));
      }
    };
  }

  async function handleStartImport(): Promise<void> {
    if (!importManifest || !importPath || !canStartImport) return;
    let conflictDecisions: Record<string, 'local' | 'incoming'> = {};
    let defaultPolicy: 'local' | 'incoming' | undefined;
    let owCount = 0;
    let skCount = 0;

    const basePayload = buildImportPayload({
      path: importPath,
      mode: importMode,
      manifest: importManifest,
      selectedItems: importSelectedItems,
      selectedBatches: importSelectedBatches,
      otherHist: importHistSelected,
    });

    if (importMode === 'incremental') {
      busy = true;
      try {
        const cRes = await checkImportConflicts(basePayload);
        const list = cRes.conflicts ?? [];
        if (list.length > 0) {
          busy = false;
          const solved = await openConflictModal(createConflictState(list));
          if (solved.status === 'canceled') return;
          conflictDecisions = solved.decisions;
          if (solved.defaultPolicy) defaultPolicy = solved.defaultPolicy;
          owCount = solved.overwriteCount;
          skCount = solved.skipCount;
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        toastError(t('datatransfer.conflict_check_fail', { err: msg }), e);
        return;
      } finally {
        busy = false;
      }
    }

    const confirmText =
      importMode === 'replace'
        ? basePayload.modules.captureHistory
          ? t('datatransfer.import_confirm_replace_hist', { n: basePayload.historyBatchIds.length })
          : t('datatransfer.import_confirm_replace')
        : owCount > 0 || skCount > 0
          ? t('datatransfer.import_confirm_inc_cfl', { ow: owCount, sk: skCount })
          : t('datatransfer.import_confirm_inc');

    const ok = await confirmDialog({
      text: confirmText,
      okText: t('datatransfer.btn_import_start'),
      okVariant: importMode === 'replace' ? 'danger' : 'primary',
    });
    if (!ok) return;

    const finalPayload = buildImportPayload({
      path: importPath,
      mode: importMode,
      manifest: importManifest,
      selectedItems: importSelectedItems,
      selectedBatches: importSelectedBatches,
      otherHist: importHistSelected,
      conflictDecisions,
      defaultConflictPolicy: defaultPolicy,
    });

    busy = true;
    try {
      const res = await startDataTransferImport(finalPayload);
      if (!res.taskId) throw new Error(res.error || 'Missing taskId');
      importTaskId = res.taskId;
      importView = 'progress';
      importCanceling = false;
      importProgress = {
        taskId: res.taskId,
        status: 'preparing',
        doneFiles: 0,
        totalFiles: 0,
        doneBytes: 0,
        totalBytes: 0,
        percent: -1,
      };
      subscribeImport(res.taskId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toastError(t('datatransfer.import_fail', { err: msg }), e);
    } finally {
      busy = false;
    }
  }

  async function handleCancelImport(): Promise<void> {
    if (importView !== 'progress' || importCanceling) return;
    importCanceling = true;
    if (importES) {
      importES.close();
      importES = null;
    }
    try {
      await cancelDataTransferImport(importTaskId);
    } catch {
      /* ignore */
    }
    importCanceling = false;
    importView = 'edit';
    toast(t('datatransfer.import_canceled'));
  }

  async function handleBeforeClose(): Promise<boolean> {
    if (exportView === 'progress') {
      await handleCancelExport();
      return false;
    }
    if (importView === 'progress') {
      await handleCancelImport();
      return false;
    }
    stopStreams();
    return true;
  }

  $effect(() => {
    if (open && !wasOpen) {
      wasOpen = true;
      mode = initialTab;
      if (initialTab === 'import') resetImportState();
      else resetExportState();
    } else if (!open && wasOpen) {
      wasOpen = false;
      stopStreams();
      if (conflictResolver) {
        const done = conflictResolver;
        conflictResolver = null;
        conflictOpen = false;
        if (conflictState) done(applyConflictDecision(conflictState, 'cancel'));
      }
    }
  });

  $effect(() => {
    return () => {
      stopStreams();
    };
  });
</script>

<ModalShell
  bind:open
  id="dataTransferDlg"
  testId="data-transfer-dlg"
  tier="rich"
  title={modalTitle}
  beforeClose={handleBeforeClose}
  onClose={() => onClose?.()}
>
  {#snippet headerExtra()}
    {#if headBadge.text}
      <span class={`sm-badge ${headBadge.warn ? 'warn' : ''}`} data-testid="dt-head-badge">
        {headBadge.text}
      </span>
    {/if}
  {/snippet}

  <div class="sm-stack">
    {#if exportView === 'edit' && importView === 'edit'}
      <div class="sm-seg" role="tablist" aria-label={modalTitle}>
        <button
          type="button"
          role="tab"
          class="sm-seg-btn"
          class:is-active={mode === 'export'}
          aria-selected={mode === 'export'}
          data-testid="dt-tab-export"
          onclick={() => switchMode('export')}
        >
          {t('datatransfer.export_title')}
        </button>
        <button
          type="button"
          role="tab"
          class="sm-seg-btn"
          class:is-active={mode === 'import'}
          aria-selected={mode === 'import'}
          data-testid="dt-tab-import"
          onclick={() => switchMode('import')}
        >
          {t('datatransfer.import_title')}
        </button>
      </div>
    {/if}

    {#if exportView === 'progress' && exportProgress}
      <div class="sm-card" data-testid="dt-export-progress">
        <div class="sm-card-top">
          <span class="sm-card-title">
            {exportCanceling
              ? t('datatransfer.canceling')
              : exportProgress.status === 'packing'
                ? t('datatransfer.stage_packing')
                : exportProgress.status === 'finalizing'
                  ? t('datatransfer.stage_finalizing')
                  : t('datatransfer.stage_scanning')}
          </span>
          {#if exportProgress.percent >= 0}
            <span class="sm-dt-muted">{Math.round(exportProgress.percent)}%</span>
          {/if}
        </div>
        <progress
          class="sm-dt-prog"
          max="100"
          value={exportProgress.percent >= 0 ? Math.round(exportProgress.percent) : undefined}
        ></progress>
        <div class="sm-dt-prog-meta">
          <span>
            {exportProgress.status === 'scanning' || exportProgress.percent < 0
              ? t('datatransfer.prog_scan_found', {
                  files: exportProgress.totalFiles || 0,
                  size: formatBytes(exportProgress.totalBytes || 0),
                })
              : t('datatransfer.prog_files', {
                  done: exportProgress.doneFiles || 0,
                  total: exportProgress.totalFiles || 0,
                })}
          </span>
          {#if exportProgress.totalBytes > 0 && exportProgress.status !== 'scanning'}
            <span>{formatBytes(exportProgress.doneBytes || 0)} / {formatBytes(exportProgress.totalBytes)}</span>
          {/if}
          {#if exportProgress.bytesPerSec && exportProgress.bytesPerSec > 0}
            <span>{t('datatransfer.prog_speed', { speed: formatBytes(exportProgress.bytesPerSec) })}</span>
          {/if}
          <span>{t('datatransfer.prog_elapsed', { time: formatDuration(exportProgress.elapsedMs || 0) })}</span>
        </div>
        {#if moduleDisplayName(exportProgress.module)}
          <div class="sm-hint">
            {t('datatransfer.prog_current', { mod: moduleDisplayName(exportProgress.module) })}
          </div>
        {/if}
      </div>
    {:else if importView === 'progress' && importProgress}
      <div class="sm-card" data-testid="dt-import-progress">
        <div class="sm-card-top">
          <span class="sm-card-title">
            {importCanceling
              ? t('datatransfer.import_canceling')
              : importProgress.status === 'backing_up'
                ? t('datatransfer.import_stage_backing_up')
                : importProgress.status === 'applying'
                  ? t('datatransfer.import_stage_applying')
                  : importProgress.status === 'reloading'
                    ? t('datatransfer.import_stage_reloading')
                    : t('datatransfer.import_stage_preparing')}
          </span>
          {#if importProgress.percent >= 0}
            <span class="sm-dt-muted">{Math.round(importProgress.percent)}%</span>
          {/if}
        </div>
        <progress
          class="sm-dt-prog"
          max="100"
          value={importProgress.percent >= 0 ? Math.round(importProgress.percent) : undefined}
        ></progress>
        <div class="sm-dt-prog-meta">
          {#if importProgress.status === 'applying' && importProgress.percent >= 0}
            <span>
              {t('datatransfer.prog_files', {
                done: importProgress.doneFiles || 0,
                total: importProgress.totalFiles || 0,
              })}
            </span>
            {#if importProgress.totalBytes > 0}
              <span>{formatBytes(importProgress.doneBytes || 0)} / {formatBytes(importProgress.totalBytes)}</span>
            {/if}
          {/if}
          <span>{t('datatransfer.prog_elapsed', { time: formatDuration(importProgress.elapsedMs || 0) })}</span>
        </div>
      </div>
    {:else if mode === 'export' && exportView === 'done' && exportDoneInfo}
      <div class="sm-card" data-testid="dt-export-done">
        <div class="sm-card-top">
          <div>
            <div class="sm-card-title">{t('datatransfer.done_heading')}</div>
            <div class="sm-card-sub">{exportDoneInfo.summary}</div>
          </div>
          <Icon name="ic_state_done" size={20} />
        </div>
        <div class="sm-path-row">
          <code>{exportDoneInfo.path}</code>
        </div>
        <div class="sm-dt-prog-meta">
          {#if exportDoneInfo.size > 0}
            <span>{t('datatransfer.done_size', { size: formatBytes(exportDoneInfo.size) })}</span>
          {/if}
          <span>{t('datatransfer.done_elapsed', { time: formatDuration(exportDoneInfo.elapsedMs) })}</span>
        </div>
      </div>
    {:else if mode === 'export'}
      <div class="sm-dt-strip">
        <span class="sm-dt-strip-lbl">{t('datatransfer.save_to')}</span>
        <span
          class="sm-dt-path"
          class:is-empty={!exportTargetDir}
          data-tip={exportTargetDir || undefined}
        >
          {exportTargetDir || t('datatransfer.save_dir_unset')}
        </span>
        <button type="button" class="sm-btn sm" onclick={() => void pickExportDir()}>
          {t('datatransfer.btn_change_dir')}
        </button>
      </div>

      {#if exportTargetDir && exportTargetDirValid === false}
        <div class="sm-banner warn">{t('datatransfer.save_dir_invalid')}</div>
      {/if}

      <div class="sm-dt-split">
        <div class="sm-dt-col">
          <div class="sm-dt-col-head">
            <span class="sm-dt-col-title">{t('datatransfer.cfg_col_export')}</span>
            <span class="sm-dt-col-cnt">
              {overview ? `${exportEffectiveItems.length}/${exportAvailCount}` : ''}
            </span>
            <span class="sm-spacer"></span>
            <button
              type="button"
              class="sm-btn ghost sm"
              onclick={() => {
                if (overview) exportSelectedItems = selectAllItems(overview.items, true, includeSecrets);
              }}
            >
              {t('datatransfer.sel_all')}
            </button>
            <button
              type="button"
              class="sm-btn ghost sm"
              onclick={() => (exportSelectedItems = new Set())}
            >
              {t('datatransfer.sel_none')}
            </button>
          </div>

          <div class="sm-dt-col-scroll" data-testid="dt-export-tree">
            {#if overviewLoading}
              <div class="sm-hint">{t('datatransfer.loading_overview')}</div>
            {:else if overviewError}
              <div class="sm-hint err">{overviewError}</div>
            {:else if overview}
              {#each CONFIG_GROUPS as grp (grp.key)}
                {@const gst = getGroupCheckState(grp, overview.items, exportSelectedItems, true, includeSecrets)}
                {@const isOpen = exportExpandedGroups.has(grp.key)}
                <div class="sm-dt-group" data-testid={`dt-grp-${grp.key}`}>
                  <div class="sm-dt-group-head">
                    <button
                      type="button"
                      class="sm-dt-exp-btn"
                      aria-expanded={isOpen}
                      aria-label={t('datatransfer.expand_toggle')}
                      onclick={() => toggleExpand(true, grp.key)}
                    >
                      <Icon name={isOpen ? 'ui_chevron_down' : 'ic_action_expand'} size={12} />
                    </button>
                    <label class="sm-dt-grp-lbl" class:sm-dt-is-disabled={gst.disabled}>
                      <input
                        type="checkbox"
                        checked={gst.checked}
                        disabled={gst.disabled}
                        use:setIndeterminate={gst.indeterminate}
                        onchange={(e) => {
                          if (!overview) return;
                          exportSelectedItems = toggleGroupSelection(
                            grp,
                            overview.items,
                            exportSelectedItems,
                            (e.currentTarget as HTMLInputElement).checked,
                            true,
                            includeSecrets,
                          );
                        }}
                      />
                      <span>{t(grp.labelKey as Parameters<typeof t>[0])}</span>
                    </label>
                    <span class="sm-dt-muted">
                      {gst.disabled ? t('datatransfer.not_configured') : `${gst.selectedCount}/${gst.selectableCount}`}
                    </span>
                  </div>
                  {#if isOpen}
                    <div class="sm-dt-group-children">
                      {#each grp.items as item (item.id)}
                        {@const st = getItemStatus(overview.items, item.id)}
                        {@const secOff = st.available && isItemExcludedBySecret(item, true, includeSecrets)}
                        {@const selectable = st.available && !secOff}
                        <label class="sm-dt-child-row" class:sm-dt-is-disabled={!selectable}>
                          <input
                            type="checkbox"
                            checked={selectable && exportSelectedItems.has(item.id)}
                            disabled={!selectable}
                            onchange={(e) => {
                              exportSelectedItems = toggleItemSelection(
                                exportSelectedItems,
                                item.id,
                                (e.currentTarget as HTMLInputElement).checked,
                              );
                            }}
                          />
                          <span>
                            {t(item.labelKey as Parameters<typeof t>[0])}{item.showCount && st.available && st.count > 0 ? ` (${st.count})` : ''}
                            {#if !st.available}
                              <span class="sm-dt-muted">({t('datatransfer.not_configured')})</span>
                            {:else if secOff}
                              <span class="sm-dt-muted">({t('datatransfer.secrets_excluded')})</span>
                            {/if}
                          </span>
                        </label>
                      {/each}
                    </div>
                  {/if}
                </div>
              {/each}
            {/if}
          </div>

          <div class="sm-dt-col-foot">
            <label class="sm-dt-check-row">
              <input
                type="checkbox"
                data-testid="dt-include-secrets"
                bind:checked={includeSecrets}
              />
              <span>{t('datatransfer.inc_secrets')}</span>
            </label>
          </div>
        </div>

        <div class="sm-dt-col">
          <div class="sm-dt-col-head">
            <span class="sm-dt-col-title">{t('datatransfer.hist_title')}</span>
            <span class="sm-dt-col-cnt">
              {exportSelectedBatchBytes > 0 ? formatBytes(exportSelectedBatchBytes) : t('datatransfer.hist_optional')}
            </span>
            <span class="sm-spacer"></span>
            <button
              type="button"
              class="sm-btn ghost sm"
              onclick={() => {
                exportSelectedBatches = new Set(exportBatches.map((b) => b.id));
                exportOtherHist = {
                  restHistory: Boolean(overview?.counts.restHistory),
                  grpcHistory: Boolean(overview?.counts.grpcHistory),
                  aiHistory: Boolean(overview?.counts.aiHistory),
                };
              }}
            >
              {t('datatransfer.sel_all')}
            </button>
            <button
              type="button"
              class="sm-btn ghost sm"
              onclick={() => {
                exportSelectedBatches = new Set();
                exportBatchDrawerOpen = false;
                exportOtherHist = { restHistory: false, grpcHistory: false, aiHistory: false };
              }}
            >
              {t('datatransfer.sel_none')}
            </button>
          </div>

          <div class="sm-dt-col-scroll">
            <div class="sm-dt-hist-item">
              <label class="sm-dt-hist-main" class:sm-dt-is-disabled={exportBatches.length === 0}>
                <input
                  type="checkbox"
                  disabled={exportBatches.length === 0}
                  checked={exportBatches.length > 0 && exportSelectedBatches.size === exportBatches.length}
                  use:setIndeterminate={
                    exportSelectedBatches.size > 0 && exportSelectedBatches.size < exportBatches.length
                  }
                  onchange={(e) => {
                    if ((e.currentTarget as HTMLInputElement).checked) {
                      exportSelectedBatches = new Set(exportBatches.map((b) => b.id));
                    } else {
                      exportSelectedBatches = new Set();
                      exportBatchDrawerOpen = false;
                    }
                  }}
                />
                <span class="sm-dt-hist-name">{t('datatransfer.cap_hist_title')}</span>
                <span class="sm-dt-hist-meta">
                  {exportBatches.length > 0
                    ? t('datatransfer.cap_hist_count', { n: exportBatches.length })
                    : t('datatransfer.no_data')}
                </span>
              </label>

              {#if exportSelectedBatches.size > 0 || exportBatchDrawerOpen}
                <div class="sm-dt-cap-sub">
                  <span>
                    {exportSelectedBatchBytes > 0
                      ? t('datatransfer.batch_selected', {
                          sel: exportSelectedBatches.size,
                          total: exportBatches.length,
                          size: formatBytes(exportSelectedBatchBytes),
                        })
                      : t('datatransfer.batch_selected_plain', {
                          sel: exportSelectedBatches.size,
                          total: exportBatches.length,
                        })}
                  </span>
                  <button
                    type="button"
                    class="sm-btn ghost sm"
                    onclick={() => (exportBatchDrawerOpen = !exportBatchDrawerOpen)}
                  >
                    {t(exportBatchDrawerOpen ? 'datatransfer.btn_hide_batches' : 'datatransfer.btn_pick_batches')}
                  </button>
                </div>
              {/if}

              {#if exportBatchDrawerOpen}
                <div class="sm-dt-batch-drawer">
                  <div class="sm-dt-batch-bar">
                    <input
                      type="text"
                      class="sm-input"
                      placeholder={t('datatransfer.search_batches')}
                      bind:value={exportBatchSearch}
                    />
                    <button
                      type="button"
                      class="sm-btn ghost sm"
                      onclick={() => {
                        const next = new Set(exportSelectedBatches);
                        for (const b of filteredExportBatches) next.add(b.id);
                        exportSelectedBatches = next;
                      }}
                    >
                      {t('datatransfer.sel_all')}
                    </button>
                    <button
                      type="button"
                      class="sm-btn ghost sm"
                      onclick={() => {
                        const next = new Set(exportSelectedBatches);
                        for (const b of filteredExportBatches) next.delete(b.id);
                        exportSelectedBatches = next;
                      }}
                    >
                      {t('datatransfer.sel_none')}
                    </button>
                  </div>
                  <div class="sm-dt-batch-rows">
                    {#if filteredExportBatches.length === 0}
                      <div class="sm-hint">
                        {exportBatches.length === 0
                          ? t('datatransfer.empty_batches')
                          : t('datatransfer.no_match_batches')}
                      </div>
                    {:else}
                      {#each filteredExportBatches as b (b.id)}
                        <label class="sm-dt-batch-row">
                          <input
                            type="checkbox"
                            checked={exportSelectedBatches.has(b.id)}
                            onchange={(e) => {
                              const next = new Set(exportSelectedBatches);
                              if ((e.currentTarget as HTMLInputElement).checked) next.add(b.id);
                              else next.delete(b.id);
                              exportSelectedBatches = next;
                            }}
                          />
                          <span class="sm-dt-batch-main">
                            <span class="sm-dt-batch-name">{batchDisplayName(b)}</span>
                            <span class="sm-dt-batch-meta">
                              {formatTimestamp(b.startedAt)} · {b.count || 0} {t('datatransfer.unit_flows')}{b.sizeBytes > 0 ? ` · ${formatBytes(b.sizeBytes)}` : ''}
                            </span>
                          </span>
                        </label>
                      {/each}
                    {/if}
                  </div>
                </div>
              {/if}
            </div>

            <div class="sm-dt-hist-item">
              <label class="sm-dt-hist-main" class:sm-dt-is-disabled={!overview?.counts.restHistory}>
                <input
                  type="checkbox"
                  disabled={!overview?.counts.restHistory}
                  bind:checked={exportOtherHist.restHistory}
                />
                <span class="sm-dt-hist-name">{t('datatransfer.rest_hist_title')}</span>
                <span class="sm-dt-hist-meta">
                  {overview?.counts.restHistory
                    ? t('datatransfer.count_flows_unit', { n: overview.counts.restHistory })
                    : t('datatransfer.no_data')}
                </span>
              </label>
            </div>

            <div class="sm-dt-hist-item">
              <label class="sm-dt-hist-main" class:sm-dt-is-disabled={!overview?.counts.grpcHistory}>
                <input
                  type="checkbox"
                  disabled={!overview?.counts.grpcHistory}
                  bind:checked={exportOtherHist.grpcHistory}
                />
                <span class="sm-dt-hist-name">{t('datatransfer.grpc_hist_title')}</span>
                <span class="sm-dt-hist-meta">
                  {overview?.counts.grpcHistory
                    ? t('datatransfer.count_flows_unit', { n: overview.counts.grpcHistory })
                    : t('datatransfer.no_data')}
                </span>
              </label>
            </div>

            <div class="sm-dt-hist-item">
              <label class="sm-dt-hist-main" class:sm-dt-is-disabled={!overview?.counts.aiHistory}>
                <input
                  type="checkbox"
                  disabled={!overview?.counts.aiHistory}
                  bind:checked={exportOtherHist.aiHistory}
                />
                <span class="sm-dt-hist-name">{t('datatransfer.ai_hist_title')}</span>
                <span class="sm-dt-hist-meta">
                  {overview?.counts.aiHistory
                    ? t('datatransfer.count_items_unit', { n: overview.counts.aiHistory })
                    : t('datatransfer.no_data')}
                </span>
              </label>
            </div>

            {#if exportSelectedBatchBytes > LARGE_HISTORY_WARN_BYTES}
              <div class="sm-banner warn">
                {t('datatransfer.size_warn_large', { size: formatBytes(exportSelectedBatchBytes) })}
              </div>
            {/if}
          </div>
        </div>
      </div>
    {:else}
      <!-- IMPORT MODE -->
      <button
        type="button"
        class="sm-dt-drop"
        data-testid="dt-import-drop"
        onclick={() => void pickImportFile()}
      >
        <Icon name="ic_action_import" size={18} />
        <div style="flex:1 1 auto;min-width:0">
          <div>
            {importFilename
              ? `${importFilename}${importZipSize > 0 ? ` (${formatBytes(importZipSize)})` : ''}`
              : t('datatransfer.pick_hint')}
          </div>
          {#if importManifest}
            <div class="sm-hint">
              {[
                importManifest.exportedAt ? formatTimestamp(Date.parse(importManifest.exportedAt)) || importManifest.exportedAt : '',
                importManifest.appVersion ? `v${importManifest.appVersion}` : '',
                importManifest.platform || '',
                t(importManifest.includeSecrets ? 'datatransfer.secrets_yes' : 'datatransfer.secrets_no'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          {/if}
        </div>
      </button>

      <div class="sm-dt-strip">
        <span class="sm-dt-strip-lbl">{t('datatransfer.import_mode_lbl')}</span>
        <div class="sm-seg" role="radiogroup" aria-label={t('datatransfer.import_mode_lbl')}>
          <button
            type="button"
            class="sm-seg-btn"
            class:is-active={importMode === 'incremental'}
            aria-pressed={importMode === 'incremental'}
            data-testid="dt-mode-incremental"
            onclick={() => setImportMode('incremental')}
          >
            {t('datatransfer.mode_incremental')}
          </button>
          <button
            type="button"
            class="sm-seg-btn is-warn"
            class:is-active={importMode === 'replace'}
            aria-pressed={importMode === 'replace'}
            data-testid="dt-mode-replace"
            onclick={() => setImportMode('replace')}
          >
            {t('datatransfer.mode_replace')}
          </button>
        </div>
        <span class={`sm-hint ${importMode === 'replace' ? 'warn' : ''}`} style="flex:1 1 auto;min-width:0">
          {t(importMode === 'replace' ? 'datatransfer.mode_desc_replace' : 'datatransfer.mode_desc_incremental')}
        </span>
      </div>

      {#if importManifest}
        <div class="sm-dt-split" data-testid="dt-import-preview">
          <div class="sm-dt-col">
            <div class="sm-dt-col-head">
              <span class="sm-dt-col-title">{t('datatransfer.cfg_col_import')}</span>
              <span class="sm-dt-col-cnt">{importSelectedItems.size}/{importAvailCount}</span>
              <span class="sm-spacer"></span>
              <button
                type="button"
                class="sm-btn ghost sm"
                onclick={() => (importSelectedItems = selectAllItems(importAvailMap, false, true))}
              >
                {t('datatransfer.sel_all')}
              </button>
              <button
                type="button"
                class="sm-btn ghost sm"
                onclick={() => (importSelectedItems = new Set())}
              >
                {t('datatransfer.sel_none')}
              </button>
            </div>
            <div class="sm-dt-col-scroll">
              {#each CONFIG_GROUPS as grp (grp.key)}
                {@const gst = getGroupCheckState(grp, importAvailMap, importSelectedItems, false, true)}
                {@const isOpen = importExpandedGroups.has(grp.key)}
                <div class="sm-dt-group">
                  <div class="sm-dt-group-head">
                    <button
                      type="button"
                      class="sm-dt-exp-btn"
                      aria-expanded={isOpen}
                      aria-label={t('datatransfer.expand_toggle')}
                      onclick={() => toggleExpand(false, grp.key)}
                    >
                      <Icon name={isOpen ? 'ui_chevron_down' : 'ic_action_expand'} size={12} />
                    </button>
                    <label class="sm-dt-grp-lbl" class:sm-dt-is-disabled={gst.disabled}>
                      <input
                        type="checkbox"
                        checked={gst.checked}
                        disabled={gst.disabled}
                        use:setIndeterminate={gst.indeterminate}
                        onchange={(e) => {
                          importSelectedItems = toggleGroupSelection(
                            grp,
                            importAvailMap,
                            importSelectedItems,
                            (e.currentTarget as HTMLInputElement).checked,
                            false,
                            true,
                          );
                        }}
                      />
                      <span>{t(grp.labelKey as Parameters<typeof t>[0])}</span>
                    </label>
                    <span class="sm-dt-muted">
                      {gst.disabled ? t('datatransfer.not_in_bundle') : `${gst.selectedCount}/${gst.selectableCount}`}
                    </span>
                  </div>
                  {#if isOpen}
                    <div class="sm-dt-group-children">
                      {#each grp.items as item (item.id)}
                        {@const st = getItemStatus(importAvailMap, item.id)}
                        <label class="sm-dt-child-row" class:sm-dt-is-disabled={!st.available}>
                          <input
                            type="checkbox"
                            checked={st.available && importSelectedItems.has(item.id)}
                            disabled={!st.available}
                            onchange={(e) => {
                              importSelectedItems = toggleItemSelection(
                                importSelectedItems,
                                item.id,
                                (e.currentTarget as HTMLInputElement).checked,
                              );
                            }}
                          />
                          <span>
                            {t(item.labelKey as Parameters<typeof t>[0])}{item.showCount && st.available && st.count > 0 ? ` (${st.count})` : ''}
                            {#if !st.available}
                              <span class="sm-dt-muted">({t('datatransfer.not_in_bundle')})</span>
                            {/if}
                          </span>
                        </label>
                      {/each}
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
            <div class="sm-dt-col-foot">
              {t(importMode === 'replace' ? 'datatransfer.import_keep_note_replace' : 'datatransfer.import_keep_note')}
            </div>
          </div>

          <div class="sm-dt-col">
            <div class="sm-dt-col-head">
              <span class="sm-dt-col-title">{t('datatransfer.hist_title')}</span>
              <span class="sm-dt-col-cnt">
                {importSelectedBatchBytes > 0 ? formatBytes(importSelectedBatchBytes) : t('datatransfer.hist_optional')}
              </span>
            </div>
            <div class="sm-dt-col-scroll">
              <div class="sm-dt-hist-item">
                <label class="sm-dt-hist-main" class:sm-dt-is-disabled={importSelectableBatches.length === 0}>
                  <input
                    type="checkbox"
                    disabled={importSelectableBatches.length === 0}
                    checked={
                      importSelectableBatches.length > 0 &&
                      importSelectedBatches.size === importSelectableBatches.length
                    }
                    use:setIndeterminate={
                      importSelectedBatches.size > 0 &&
                      importSelectedBatches.size < importSelectableBatches.length
                    }
                    onchange={(e) => {
                      if ((e.currentTarget as HTMLInputElement).checked) {
                        importSelectedBatches = new Set(importSelectableBatches.map((b) => b.id));
                      } else {
                        importSelectedBatches = new Set();
                        importBatchDrawerOpen = false;
                      }
                    }}
                  />
                  <span class="sm-dt-hist-name">{t('datatransfer.cap_hist_title')}</span>
                  <span class="sm-dt-hist-meta">
                    {#if !(importManifest.historyBatches?.length)}
                      {t('datatransfer.no_data')}
                    {:else if importSelectableBatches.length === 0}
                      {t('datatransfer.all_exists')}
                    {:else}
                      {t('datatransfer.cap_hist_count', { n: importSelectableBatches.length })}
                    {/if}
                  </span>
                </label>

                {#if (importSelectedBatches.size > 0 || importBatchDrawerOpen) && (importManifest.historyBatches?.length ?? 0) > 0}
                  <div class="sm-dt-cap-sub">
                    <span>
                      {t('datatransfer.batch_selected_plain', {
                        sel: importSelectedBatches.size,
                        total: importSelectableBatches.length,
                      })}
                    </span>
                    <button
                      type="button"
                      class="sm-btn ghost sm"
                      onclick={() => (importBatchDrawerOpen = !importBatchDrawerOpen)}
                    >
                      {t(importBatchDrawerOpen ? 'datatransfer.btn_hide_batches' : 'datatransfer.btn_pick_batches')}
                    </button>
                  </div>
                {/if}

                {#if importBatchDrawerOpen && importManifest.historyBatches}
                  <div class="sm-dt-batch-drawer">
                    <div class="sm-dt-batch-rows">
                      {#each importManifest.historyBatches as b (b.id)}
                        {@const locked = Boolean(b.alreadyExists && importMode !== 'replace')}
                        <label class="sm-dt-batch-row" class:sm-dt-is-disabled={locked}>
                          <input
                            type="checkbox"
                            disabled={locked}
                            checked={!locked && importSelectedBatches.has(b.id)}
                            onchange={(e) => {
                              const next = new Set(importSelectedBatches);
                              if ((e.currentTarget as HTMLInputElement).checked) next.add(b.id);
                              else next.delete(b.id);
                              importSelectedBatches = next;
                            }}
                          />
                          <span class="sm-dt-batch-main">
                            <span class="sm-dt-batch-name">{batchDisplayName(b)}</span>
                            <span class="sm-dt-batch-meta">
                              {formatTimestamp(b.startedAt)} · {b.count || 0} {t('datatransfer.unit_flows')}{b.alreadyExists ? ` · ${t(importMode === 'replace' ? 'datatransfer.batch_exists_replace' : 'datatransfer.batch_exists')}` : ''}
                            </span>
                          </span>
                        </label>
                      {/each}
                    </div>
                  </div>
                {/if}
              </div>

              <div class="sm-dt-hist-item">
                <label
                  class="sm-dt-hist-main"
                  class:sm-dt-is-disabled={!(importManifest.modules.restHistory && importManifest.counts.restHistory > 0)}
                >
                  <input
                    type="checkbox"
                    disabled={!(importManifest.modules.restHistory && importManifest.counts.restHistory > 0)}
                    bind:checked={importHistSelected.restHistory}
                  />
                  <span class="sm-dt-hist-name">{t('datatransfer.rest_hist_title')}</span>
                  <span class="sm-dt-hist-meta">
                    {importManifest.modules.restHistory && importManifest.counts.restHistory > 0
                      ? t('datatransfer.count_flows_unit', { n: importManifest.counts.restHistory })
                      : t('datatransfer.not_in_bundle')}
                  </span>
                </label>
              </div>

              <div class="sm-dt-hist-item">
                <label
                  class="sm-dt-hist-main"
                  class:sm-dt-is-disabled={!(importManifest.modules.grpcHistory && importManifest.counts.grpcHistory > 0)}
                >
                  <input
                    type="checkbox"
                    disabled={!(importManifest.modules.grpcHistory && importManifest.counts.grpcHistory > 0)}
                    bind:checked={importHistSelected.grpcHistory}
                  />
                  <span class="sm-dt-hist-name">{t('datatransfer.grpc_hist_title')}</span>
                  <span class="sm-dt-hist-meta">
                    {importManifest.modules.grpcHistory && importManifest.counts.grpcHistory > 0
                      ? t('datatransfer.count_flows_unit', { n: importManifest.counts.grpcHistory })
                      : t('datatransfer.not_in_bundle')}
                  </span>
                </label>
              </div>

              <div class="sm-dt-hist-item">
                <label
                  class="sm-dt-hist-main"
                  class:sm-dt-is-disabled={!(importManifest.modules.aiHistory && importManifest.counts.aiHistory > 0)}
                >
                  <input
                    type="checkbox"
                    disabled={!(importManifest.modules.aiHistory && importManifest.counts.aiHistory > 0)}
                    bind:checked={importHistSelected.aiHistory}
                  />
                  <span class="sm-dt-hist-name">{t('datatransfer.ai_hist_title')}</span>
                  <span class="sm-dt-hist-meta">
                    {importManifest.modules.aiHistory && importManifest.counts.aiHistory > 0
                      ? t('datatransfer.count_items_unit', { n: importManifest.counts.aiHistory })
                      : t('datatransfer.not_in_bundle')}
                  </span>
                </label>
              </div>
            </div>
          </div>
        </div>
      {/if}
    {/if}
  </div>

  {#snippet footer()}
    <div class="sm-foot-row">
      <span class="sm-hint" data-testid="dt-foot-summary">
        {#if exportView === 'done'}
          {t('datatransfer.done_keep_open_tip')}
        {:else if mode === 'export' && exportView === 'edit'}
          {exportFootSummary}
        {:else if mode === 'import' && importView === 'edit'}
          {importFootSummary}
        {/if}
      </span>
      <span class="sm-spacer"></span>

      {#if exportView === 'progress'}
        <button
          type="button"
          class="sm-btn"
          disabled={exportCanceling}
          onclick={() => void handleCancelExport()}
        >
          {t('datatransfer.btn_cancel_export')}
        </button>
      {:else if importView === 'progress'}
        <button
          type="button"
          class="sm-btn"
          disabled={importCanceling}
          onclick={() => void handleCancelImport()}
        >
          {t('datatransfer.btn_cancel_import')}
        </button>
      {:else if exportView === 'done' && exportDoneInfo}
        <button
          type="button"
          class="sm-btn"
          onclick={() => copyText(exportDoneInfo?.path || '', t('datatransfer.copied_path'))}
        >
          {t('datatransfer.btn_copy_path')}
        </button>
        <button
          type="button"
          class="sm-btn primary"
          onclick={() => void revealPath(exportDoneInfo?.path || '')}
        >
          {t(isMac ? 'io.reveal_finder' : 'io.open_folder')}
        </button>
        <button type="button" class="sm-btn" data-testid="dt-done-btn" onclick={closeModal}>
          {t('datatransfer.btn_done')}
        </button>
      {:else}
        <button type="button" class="sm-btn" data-testid="dt-cancel-btn" onclick={closeModal}>
          {t('common.cancel')}
        </button>
        {#if mode === 'export'}
          <button
            type="button"
            class="sm-btn primary"
            disabled={!canStartExport}
            data-testid="dt-ok-btn"
            onclick={() => void handleStartExport()}
          >
            {t('datatransfer.btn_export')}
          </button>
        {:else}
          <button
            type="button"
            class="sm-btn primary"
            disabled={!canStartImport}
            data-testid="dt-ok-btn"
            onclick={() => void handleStartImport()}
          >
            {t('datatransfer.btn_import_start')}
          </button>
        {/if}
      {/if}
    </div>
  {/snippet}
</ModalShell>

<!-- Conflict Resolution Sub-Modal (#dtConflictDlg) -->
<ModalShell
  bind:open={conflictOpen}
  id="dtConflictDlg"
  testId="dt-conflict-dlg"
  tier="sub-modal"
  title={t('datatransfer.conflict_title')}
  beforeClose={() => {
    if (conflictState?.status === 'active') {
      resolveConflictStep('cancel');
      return false;
    }
    return true;
  }}
>
  {#snippet headerExtra()}
    {#if conflictState}
      <span class="sm-badge" data-testid="dt-conflict-counter">
        {t('datatransfer.conflict_counter', {
          cur: conflictState.index + 1,
          total: conflictState.conflicts.length,
        })}
      </span>
    {/if}
  {/snippet}

  {#if activeConflict}
    <div class="sm-stack">
      <div class="sm-actions">
        <span class="sm-badge">{moduleDisplayName(activeConflict.module) || activeConflict.module}</span>
        <strong>{activeConflict.name || activeConflict.key}</strong>
      </div>
      <div class="sm-dt-cfl-cards">
        <div class="sm-dt-cfl-card">
          <div class="sm-dt-cfl-lbl">{t('datatransfer.conflict_local_lbl')}</div>
          <div class="sm-dt-cfl-val">{activeConflict.localSummary}</div>
        </div>
        <div class="sm-dt-cfl-card is-incoming">
          <div class="sm-dt-cfl-lbl">{t('datatransfer.conflict_incoming_lbl')}</div>
          <div class="sm-dt-cfl-val">{activeConflict.incomingSummary}</div>
        </div>
      </div>
      {#if conflictRemaining > 0}
        <label class="sm-dt-check-row">
          <input type="checkbox" bind:checked={conflictApplyAll} />
          <span>{t('datatransfer.conflict_apply_all', { n: conflictRemaining })}</span>
        </label>
      {/if}
    </div>
  {/if}

  {#snippet footer()}
    <div class="sm-foot-row">
      <button
        type="button"
        class="sm-btn ghost"
        data-testid="dt-conflict-cancel-btn"
        onclick={() => resolveConflictStep('cancel')}
      >
        {t('datatransfer.conflict_btn_cancel')}
      </button>
      <span class="sm-spacer"></span>
      <button
        type="button"
        class="sm-btn"
        data-testid="dt-conflict-keep-btn"
        onclick={() => resolveConflictStep('local')}
      >
        {t('datatransfer.conflict_btn_keep')}
      </button>
      <button
        type="button"
        class="sm-btn primary"
        data-testid="dt-conflict-overwrite-btn"
        onclick={() => resolveConflictStep('incoming')}
      >
        {t('datatransfer.conflict_btn_overwrite')}
      </button>
    </div>
  {/snippet}
</ModalShell>
