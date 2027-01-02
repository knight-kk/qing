<script module lang="ts">
  export type { TrailingColumn } from './rule-ui-types';
</script>

<script lang="ts" generics="T">
  import type { Snippet } from 'svelte';
  import type { TrailingColumn } from './rule-ui-types';
  import { t } from '../../lib/i18n.svelte';
  import { showContextMenu, type ContextMenuItem } from '../../lib/ui/ContextMenu.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import {
    base,
    computeDropContext,
    depth,
    flattenTree,
    isSameOrDescendant,
    norm,
    planFolderDrop,
    planRuleDrop,
    type DropRowInfo,
    type FlatFolderRow,
    type FlatRuleRow,
    type FlatTreeRow,
    type FolderDropRef,
    type RuleDropRef,
  } from './rule-folder-tree';
  import { isExportShortcut, isImportShortcut } from './rule-io';

  interface Props {
    folders: readonly string[];
    rules: readonly T[];
    openFolders?: Set<string>;
    mutexFolders?: readonly string[];
    selectedRuleIds?: Set<string>;
    selectedFolders?: Set<string>;
    touchedRuleIds?: Set<string>;
    masterEnabled?: boolean;
    searchQuery?: string;
    nameHeader?: string;
    emptyText?: string;
    trailingColumns?: readonly TrailingColumn[];
    testIdPrefix?: string;
    getId: (rule: T) => string;
    getName: (rule: T) => string;
    getFolder: (rule: T) => string;
    isEnabled: (rule: T) => boolean;
    matchRule?: (rule: T, queryLower: string) => boolean;
    trailingCells?: Snippet<[T]>;
    extraHeaders?: Snippet;
    onToggleOpenFolder?: (path: string) => void;
    onToggleFolderEnabled?: (path: string, wantEnabled: boolean) => void;
    onToggleRuleEnabled?: (rule: T, wantEnabled: boolean) => void;
    onSelectionChange?: (ruleIds: Set<string>, folders: Set<string>) => void;
    onEditRule?: (rule: T) => void;
    onDuplicateRule?: (rule: T) => void;
    onRenameRule?: (rule: T) => void;
    onMoveRuleDir?: (rule: T, dir: -1 | 1) => void;
    onNewRule?: (folder: string) => void;
    onNewFolder?: (parentPath: string) => void;
    onRenameFolder?: (path: string) => void;
    onToggleMutex?: (path: string) => void;
    onMoveFolderDir?: (path: string, dir: -1 | 1) => void;
    onDeleteSelection?: (ruleIds: string[], folders: string[]) => void;
    onDropRules?: (ids: string[], destFolder: string, ref: RuleDropRef) => void;
    onDropFolder?: (srcFolder: string, destParent: string, ref: FolderDropRef) => void;
    onImport?: () => void;
    onExport?: () => void;
  }

  let {
    folders,
    rules,
    openFolders = new Set<string>(),
    mutexFolders = [],
    selectedRuleIds = new Set<string>(),
    selectedFolders = new Set<string>(),
    touchedRuleIds = new Set<string>(),
    masterEnabled = true,
    searchQuery = '',
    nameHeader,
    emptyText,
    trailingColumns = [],
    testIdPrefix = 'rm',
    getId,
    getName,
    getFolder,
    isEnabled,
    matchRule,
    trailingCells,
    extraHeaders,
    onToggleOpenFolder,
    onToggleFolderEnabled,
    onToggleRuleEnabled,
    onSelectionChange,
    onEditRule,
    onDuplicateRule,
    onRenameRule,
    onMoveRuleDir,
    onNewRule,
    onNewFolder,
    onRenameFolder,
    onToggleMutex,
    onMoveFolderDir,
    onDeleteSelection,
    onDropRules,
    onDropFolder,
    onImport,
    onExport,
  }: Props = $props();

  let wrapEl = $state<HTMLDivElement | null>(null);
  let dragInfo = $state<
    | { kind: 'rule'; id: string; folder: string; ids: string[] }
    | { kind: 'folder'; folder: string }
    | null
  >(null);
  let dropTargetIdx = $state(-1);
  let dropMode = $state<'into' | 'before' | 'after' | 'root' | null>(null);

  const mutexSet = $derived(new Set(mutexFolders.map(norm).filter(Boolean)));
  const isFiltered = $derived(searchQuery.trim().length > 0);
  const rows = $derived<FlatTreeRow<T>[]>(
    flattenTree({
      folders,
      rules,
      openSet: openFolders,
      mutexSet,
      query: searchQuery,
      getFolder,
      getId,
      isEnabled,
      matchRule:
        matchRule ??
        ((rule, q) => {
          return getName(rule).toLowerCase().includes(q) || getFolder(rule).toLowerCase().includes(q);
        }),
    }),
  );

  const allRuleIds = $derived(rules.map(getId));
  const totalSelected = $derived(selectedRuleIds.size + selectedFolders.size);

  function rowKey(row: FlatTreeRow<T>): string {
    return row.kind === 'folder' ? `f:${row.path}` : `r:${getId(row.rule)}`;
  }

  function rowInfoOf(row: FlatTreeRow<T>): DropRowInfo {
    return row.kind === 'folder'
      ? { kind: 'folder', folder: row.path }
      : { kind: 'rule', id: getId(row.rule), folder: row.folder };
  }

  function selectSingleRule(id: string): void {
    onSelectionChange?.(new Set([id]), new Set());
  }

  function selectSingleFolder(path: string): void {
    onSelectionChange?.(new Set(), new Set([path]));
  }

  function handleRuleClick(e: MouseEvent, row: FlatRuleRow<T>): void {
    const id = getId(row.rule);
    if (e.metaKey || e.ctrlKey) {
      const nextRules = selectedRuleIds.has(id)
        ? new Set(Array.from(selectedRuleIds).filter((v) => v !== id))
        : new Set([...selectedRuleIds, id]);
      onSelectionChange?.(nextRules, new Set(selectedFolders));
      return;
    }
    selectSingleRule(id);
  }

  function handleFolderClick(e: MouseEvent, row: FlatFolderRow): void {
    if (e.metaKey || e.ctrlKey) {
      const nextFolders = selectedFolders.has(row.path)
        ? new Set(Array.from(selectedFolders).filter((v) => v !== row.path))
        : new Set([...selectedFolders, row.path]);
      onSelectionChange?.(new Set(selectedRuleIds), nextFolders);
      return;
    }
    selectSingleFolder(row.path);
  }

  function selectAllRules(): void {
    onSelectionChange?.(new Set(allRuleIds), new Set());
  }

  function clearSelection(): void {
    onSelectionChange?.(new Set(), new Set());
  }

  function buildMoveToSubmenu(ids: string[]): ContextMenuItem[] {
    const items: ContextMenuItem[] = [
      {
        id: 'move-root',
        label: t('rl.move_to_root'),
        action: () => onDropRules?.(ids, '', null),
      },
    ];
    if (folders.length > 0) {
      items.push({ kind: 'separator' });
      for (const fp of folders) {
        const d = depth(fp);
        const prefix = d > 0 ? `${'\u00a0\u00a0'.repeat(Math.min(d, 6))}\u2514 ` : '';
        items.push({
          id: `move-${fp}`,
          label: `${prefix}${base(fp)}`,
          action: () => onDropRules?.(ids, fp, null),
        });
      }
    }
    return items;
  }

  function openEmptyContextMenu(e: MouseEvent): void {
    const items: ContextMenuItem[] = [];
    if (onNewRule) {
      items.push({
        id: 'new-rule',
        label: t('rl.new_rule'),
        icon: 'ic_action_add',
        shortcut: 'Ctrl+N',
        action: () => onNewRule(''),
      });
    }
    if (onNewFolder) {
      items.push({
        id: 'new-folder',
        label: t('rl.new_folder'),
        icon: 'ic_action_folder_bookmark',
        action: () => onNewFolder(''),
      });
    }
    if (allRuleIds.length > 0) {
      items.push({ kind: 'separator' });
      items.push({
        id: 'select-all',
        label: t('rl.select_all_menu'),
        action: selectAllRules,
      });
    }
    if (onImport || onExport) {
      items.push({ kind: 'separator' });
      if (onImport) {
        items.push({
          id: 'import',
          label: t('rl.import'),
          icon: 'ic_action_import',
          shortcut: 'Ctrl+I',
          action: onImport,
        });
      }
      if (onExport) {
        items.push({
          id: 'export',
          label: t('fx.export'),
          icon: 'ic_action_export',
          shortcut: 'Ctrl+Shift+E',
          action: onExport,
        });
      }
    }
    if (items.length === 0) return;
    showContextMenu(e.clientX, e.clientY, items, {
      testId: `${testIdPrefix}-ctx-empty`,
      restoreFocusTo: wrapEl,
    });
  }

  function openSingleRuleContextMenu(e: MouseEvent, row: FlatRuleRow<T>): void {
    const rule = row.rule;
    const id = getId(rule);
    const enabled = isEnabled(rule);
    const items: ContextMenuItem[] = [];
    if (onEditRule) {
      items.push({
        id: 'edit',
        label: t('fx.edit'),
        icon: 'ui_edit',
        shortcut: 'Enter',
        action: () => onEditRule(rule),
      });
    }
    if (onDuplicateRule) {
      items.push({
        id: 'dup',
        label: t('rl.dup_rule'),
        icon: 'ic_action_copy',
        action: () => onDuplicateRule(rule),
      });
    }
    if (onRenameRule) {
      items.push({
        id: 'rename',
        label: t('rl.rename_rule'),
        action: () => onRenameRule(rule),
      });
    }
    if (onToggleRuleEnabled) {
      items.push({
        id: 'toggle',
        label: enabled ? t('rl.disable') : t('rl.enable'),
        shortcut: 'Space',
        action: () => onToggleRuleEnabled(rule, !enabled),
      });
    }
    if (onMoveRuleDir || onDropRules) {
      items.push({ kind: 'separator' });
      if (onMoveRuleDir) {
        items.push({
          id: 'up',
          label: t('rl.move_up'),
          icon: 'ui_arrow_up',
          action: () => onMoveRuleDir(rule, -1),
        });
        items.push({
          id: 'down',
          label: t('rl.move_down'),
          icon: 'ui_arrow_down',
          action: () => onMoveRuleDir(rule, 1),
        });
      }
      if (onDropRules) {
        items.push({
          id: 'move-to',
          label: t('rl.move_to'),
          submenu: () => buildMoveToSubmenu([id]),
        });
      }
    }
    if (onDeleteSelection) {
      items.push({ kind: 'separator' });
      items.push({
        id: 'delete',
        label: t('common.delete'),
        icon: 'ic_action_delete',
        shortcut: 'Delete',
        danger: true,
        action: () => onDeleteSelection([id], []),
      });
    }
    showContextMenu(e.clientX, e.clientY, items, {
      testId: `${testIdPrefix}-ctx-rule`,
      restoreFocusTo: wrapEl,
    });
  }

  function openSingleFolderContextMenu(e: MouseEvent, row: FlatFolderRow): void {
    const items: ContextMenuItem[] = [];
    if (onToggleOpenFolder) {
      items.push({
        id: 'fold',
        label: row.open ? t('dp.collapse_all') : t('dp.expand_all'),
        action: () => onToggleOpenFolder(row.path),
      });
    }
    if (onNewRule) {
      items.push({
        id: 'new-rule',
        label: t('rl.new_rule'),
        icon: 'ic_action_add',
        action: () => onNewRule(row.path),
      });
    }
    if (onNewFolder) {
      items.push({
        id: 'new-sub',
        label: t('rl.new_subfolder'),
        icon: 'ic_action_folder_bookmark',
        action: () => onNewFolder(row.path),
      });
    }
    if (onRenameFolder) {
      items.push({
        id: 'rename',
        label: t('rl.rename_folder'),
        action: () => onRenameFolder(row.path),
      });
    }
    if (onToggleMutex) {
      items.push({
        id: 'mutex',
        label: row.isMutex ? t('rl.mutex_off') : t('rl.mutex_on'),
        checked: row.isMutex,
        action: () => onToggleMutex(row.path),
      });
    }
    if (onMoveFolderDir) {
      items.push({ kind: 'separator' });
      items.push({
        id: 'up',
        label: t('rl.move_up'),
        icon: 'ui_arrow_up',
        action: () => onMoveFolderDir(row.path, -1),
      });
      items.push({
        id: 'down',
        label: t('rl.move_down'),
        icon: 'ui_arrow_down',
        action: () => onMoveFolderDir(row.path, 1),
      });
    }
    if (onDeleteSelection) {
      items.push({ kind: 'separator' });
      items.push({
        id: 'delete',
        label: t('common.delete'),
        icon: 'ic_action_delete',
        shortcut: 'Delete',
        danger: true,
        action: () => onDeleteSelection([], [row.path]),
      });
    }
    showContextMenu(e.clientX, e.clientY, items, {
      testId: `${testIdPrefix}-ctx-folder`,
      restoreFocusTo: wrapEl,
    });
  }

  function openMultiContextMenu(e: MouseEvent): void {
    const rIds = Array.from(selectedRuleIds);
    const fPaths = Array.from(selectedFolders);
    const items: ContextMenuItem[] = [];
    if (onToggleRuleEnabled && rIds.length > 0) {
      items.push({
        id: 'enable-all',
        label: t('rl.enable'),
        action: () => {
          for (const r of rules) {
            if (rIds.includes(getId(r))) onToggleRuleEnabled(r, true);
          }
        },
      });
      items.push({
        id: 'disable-all',
        label: t('rl.disable'),
        action: () => {
          for (const r of rules) {
            if (rIds.includes(getId(r))) onToggleRuleEnabled(r, false);
          }
        },
      });
    }
    if (onDropRules && rIds.length > 0 && fPaths.length === 0) {
      items.push({
        id: 'move-to',
        label: t('rl.move_to'),
        submenu: () => buildMoveToSubmenu(rIds),
      });
    }
    items.push({
      id: 'clear-sel',
      label: t('rl.clear_sel'),
      action: clearSelection,
    });
    if (onDeleteSelection) {
      items.push({ kind: 'separator' });
      items.push({
        id: 'delete',
        label: t('common.delete'),
        icon: 'ic_action_delete',
        shortcut: 'Delete',
        danger: true,
        action: () => onDeleteSelection(rIds, fPaths),
      });
    }
    showContextMenu(e.clientX, e.clientY, items, {
      testId: `${testIdPrefix}-ctx-multi`,
      restoreFocusTo: wrapEl,
    });
  }

  function handleContextMenuEmpty(e: MouseEvent): void {
    e.preventDefault();
    openEmptyContextMenu(e);
  }

  function handleRowContextMenu(e: MouseEvent, row: FlatTreeRow<T>): void {
    e.preventDefault();
    e.stopPropagation();
    if (row.kind === 'rule') {
      const id = getId(row.rule);
      if (!selectedRuleIds.has(id) || selectedFolders.size > 0) {
        selectSingleRule(id);
        openSingleRuleContextMenu(e, row);
        return;
      }
      if (selectedRuleIds.size === 1 && selectedFolders.size === 0) {
        openSingleRuleContextMenu(e, row);
        return;
      }
      openMultiContextMenu(e);
      return;
    }
    if (!selectedFolders.has(row.path) || selectedRuleIds.size > 0) {
      selectSingleFolder(row.path);
      openSingleFolderContextMenu(e, row);
      return;
    }
    if (selectedFolders.size === 1 && selectedRuleIds.size === 0) {
      openSingleFolderContextMenu(e, row);
      return;
    }
    openMultiContextMenu(e);
  }

  function handleKeydown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return;
    }
    if (isImportShortcut(e) && onImport) {
      e.preventDefault();
      onImport();
      return;
    }
    if (isExportShortcut(e) && onExport) {
      e.preventDefault();
      onExport();
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n' && onNewRule) {
      e.preventDefault();
      const firstFolder = Array.from(selectedFolders)[0] ?? '';
      onNewRule(firstFolder);
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (totalSelected > 0 && onDeleteSelection) {
        e.preventDefault();
        onDeleteSelection(Array.from(selectedRuleIds), Array.from(selectedFolders));
      }
      return;
    }
    if (e.key === ' ') {
      if (selectedRuleIds.size === 1 && selectedFolders.size === 0 && onToggleRuleEnabled) {
        const id = Array.from(selectedRuleIds)[0];
        const rule = rules.find((r) => getId(r) === id);
        if (rule) {
          e.preventDefault();
          onToggleRuleEnabled(rule, !isEnabled(rule));
        }
      } else if (selectedFolders.size === 1 && selectedRuleIds.size === 0 && onToggleFolderEnabled) {
        const fp = Array.from(selectedFolders)[0];
        const fRow = rows.find((r): r is FlatFolderRow => r.kind === 'folder' && r.path === fp);
        if (fRow) {
          e.preventDefault();
          onToggleFolderEnabled(fp, fRow.checkState !== 'all');
        }
      }
      return;
    }
    if (e.key === 'Enter') {
      if (selectedRuleIds.size === 1 && selectedFolders.size === 0 && onEditRule) {
        const id = Array.from(selectedRuleIds)[0];
        const rule = rules.find((r) => getId(r) === id);
        if (rule) {
          e.preventDefault();
          onEditRule(rule);
        }
      } else if (selectedFolders.size === 1 && selectedRuleIds.size === 0 && onToggleOpenFolder) {
        const fp = Array.from(selectedFolders)[0];
        e.preventDefault();
        onToggleOpenFolder(fp);
      }
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length > 0) {
      e.preventDefault();
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      const curIdx = rows.findIndex((r) =>
        r.kind === 'folder' ? selectedFolders.has(r.path) : selectedRuleIds.has(getId(r.rule)),
      );
      const nextIdx =
        curIdx < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, curIdx + dir));
      const nextRow = rows[nextIdx];
      if (nextRow.kind === 'folder') selectSingleFolder(nextRow.path);
      else selectSingleRule(getId(nextRow.rule));
    }
  }

  function clearDragState(): void {
    dragInfo = null;
    dropTargetIdx = -1;
    dropMode = null;
  }

  function handleDragStart(e: DragEvent, row: FlatTreeRow<T>): void {
    if (isFiltered) {
      e.preventDefault();
      return;
    }
    if (row.kind === 'folder') {
      dragInfo = { kind: 'folder', folder: row.path };
    } else {
      const id = getId(row.rule);
      const ids = selectedRuleIds.has(id) && selectedRuleIds.size > 1 ? Array.from(selectedRuleIds) : [id];
      dragInfo = { kind: 'rule', id, folder: row.folder, ids };
    }
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', rowKey(row));
    }
  }

  function handleRowDragOver(e: DragEvent, idx: number, row: FlatTreeRow<T>): void {
    if (!dragInfo || isFiltered) return;
    if (dragInfo.kind === 'folder' && row.kind === 'folder' && isSameOrDescendant(row.path, dragInfo.folder)) {
      return;
    }
    e.preventDefault();
    const tr = e.currentTarget as HTMLElement;
    const rect = tr.getBoundingClientRect();
    const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
    dropTargetIdx = idx;
    if (row.kind === 'folder' && ratio >= 0.25 && ratio <= 0.75) {
      dropMode = 'into';
    } else {
      dropMode = ratio < 0.5 ? 'before' : 'after';
    }
  }

  function handleRowDrop(e: DragEvent, idx: number, row: FlatTreeRow<T>): void {
    e.preventDefault();
    e.stopPropagation();
    const active = dragInfo;
    const mode = dropMode;
    clearDragState();
    if (!active || !mode) return;

    const above = mode === 'after' ? rowInfoOf(row) : idx > 0 ? rowInfoOf(rows[idx - 1]) : null;
    const below = mode === 'before' ? rowInfoOf(row) : idx + 1 < rows.length ? rowInfoOf(rows[idx + 1]) : null;
    const intoFolder = mode === 'into' && row.kind === 'folder' ? row.path : null;
    const ctx = computeDropContext(above, below, false);

    if (active.kind === 'rule' && onDropRules) {
      const plan = planRuleDrop({
        ids: active.ids,
        origFolder: active.folder,
        intoFolder,
        dropToRoot: false,
        destFolder: ctx.targetFolder,
        above,
        below,
        posChanged: true,
      });
      if (plan.shouldCommit) {
        onDropRules(active.ids, plan.destFolder, plan.ref);
      }
      return;
    }
    if (active.kind === 'folder' && onDropFolder) {
      const plan = planFolderDrop({
        srcFolder: active.folder,
        intoFolder,
        dropToRoot: false,
        destFolder: ctx.targetFolder,
        above,
        below,
        posChanged: true,
      });
      if (plan.shouldCommit && !plan.rejected) {
        onDropFolder(active.folder, plan.destParent, plan.ref);
      }
    }
  }

  function handleWrapDragOver(e: DragEvent): void {
    if (!dragInfo || isFiltered) return;
    if ((e.target as HTMLElement | null)?.closest('tr')) return;
    e.preventDefault();
    dropTargetIdx = -1;
    dropMode = 'root';
  }

  function handleWrapDrop(e: DragEvent): void {
    if (!dragInfo || isFiltered) return;
    if ((e.target as HTMLElement | null)?.closest('tr')) return;
    e.preventDefault();
    const active = dragInfo;
    clearDragState();
    if (active.kind === 'rule' && onDropRules) {
      onDropRules(active.ids, '', null);
    } else if (active.kind === 'folder' && onDropFolder) {
      onDropFolder(active.folder, '', null);
    }
  }
</script>

<div class="rm-table-stage">
  <div
    class="rm-table-wrap"
    class:master-off={!masterEnabled}
    class:drop-root={dropMode === 'root'}
    tabindex="0"
    role="grid"
    data-testid={`${testIdPrefix}-table-wrap`}
    bind:this={wrapEl}
    onkeydown={handleKeydown}
    oncontextmenu={handleContextMenuEmpty}
    ondragover={handleWrapDragOver}
    ondrop={handleWrapDrop}
  >
    <table class="rm-table" data-testid={`${testIdPrefix}-table`}>
      <thead>
        <tr>
          <th class="rm-col-chk"></th>
          <th>{nameHeader ?? t('rl.rule_word')}</th>
          {#if extraHeaders}
            {@render extraHeaders()}
          {:else}
            {#each trailingColumns as col (col.id)}
              <th style:width={col.width} style:text-align={col.align}>{col.label}</th>
            {/each}
          {/if}
        </tr>
      </thead>
      <tbody class="rm-table-body">
        {#if rows.length === 0}
          <tr>
            <td colspan={2 + trailingColumns.length} class="rm-empty" data-testid={`${testIdPrefix}-empty`}>
              {emptyText ?? (isFiltered ? t('common.no_results') : t('fl.list_empty'))}
            </td>
          </tr>
        {:else}
          {#each rows as row, idx (rowKey(row))}
            {#if row.kind === 'folder'}
              <tr
                class="rm-row is-folder"
                class:is-selected={selectedFolders.has(row.path)}
                class:is-drop-into={dropTargetIdx === idx && dropMode === 'into'}
                class:is-drop-before={dropTargetIdx === idx && dropMode === 'before'}
                class:is-drop-after={dropTargetIdx === idx && dropMode === 'after'}
                class:is-dragging={dragInfo?.kind === 'folder' && dragInfo.folder === row.path}
                draggable={!isFiltered}
                data-testid={`${testIdPrefix}-folder-${row.path}`}
                onclick={(e) => handleFolderClick(e, row)}
                ondblclick={() => onToggleOpenFolder?.(row.path)}
                oncontextmenu={(e) => handleRowContextMenu(e, row)}
                ondragstart={(e) => handleDragStart(e, row)}
                ondragover={(e) => handleRowDragOver(e, idx, row)}
                ondrop={(e) => handleRowDrop(e, idx, row)}
                ondragend={clearDragState}
              >
                <td class="rm-col-chk" onclick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    class="rm-chk-input"
                    checked={row.checkState === 'all'}
                    indeterminate={row.checkState === 'some'}
                    aria-label={row.name}
                    onchange={() => onToggleFolderEnabled?.(row.path, row.checkState !== 'all')}
                  />
                </td>
                <td colspan={1 + trailingColumns.length}>
                  <div class="rm-name-cell" style:padding-left={`${row.indentPx}px`}>
                    <button
                      type="button"
                      class="rm-fold-btn"
                      class:open={row.open}
                      aria-label={row.name}
                      onclick={(e) => {
                        e.stopPropagation();
                        onToggleOpenFolder?.(row.path);
                      }}
                    >
                      <Icon name="ui_chevron_down" size={13} />
                    </button>
                    <span class="rm-folder-icon" class:is-open={row.open}>
                      <Icon name={row.open ? 'ic_action_folder_expand' : 'ic_action_folder_collapse'} size={15} />
                    </span>
                    <span class="rm-name-text">{row.name}</span>
                    <span class="rm-folder-count">{row.enabledRuleCount}/{row.subtreeRuleCount}</span>
                    {#if row.isMutex}
                      <span
                        class="rm-mutex-badge"
                        class:active={row.enabledRuleCount > 0}
                        data-tip={t('rl.mutex_badge_tip')}
                      >
                        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                          <circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" stroke-width="1.3" />
                          <circle cx="6" cy="6" r="2" fill="currentColor" />
                        </svg>
                      </span>
                    {/if}
                  </div>
                </td>
              </tr>
            {:else}
              {@const rId = getId(row.rule)}
              {@const rEnabled = isEnabled(row.rule)}
              <tr
                class="rm-row"
                class:is-selected={selectedRuleIds.has(rId)}
                class:is-disabled={!rEnabled}
                class:is-drop-before={dropTargetIdx === idx && dropMode === 'before'}
                class:is-drop-after={dropTargetIdx === idx && dropMode === 'after'}
                class:is-dragging={dragInfo?.kind === 'rule' && dragInfo.ids.includes(rId)}
                draggable={!isFiltered}
                data-testid={`${testIdPrefix}-rule-${rId}`}
                onclick={(e) => handleRuleClick(e, row)}
                ondblclick={() => onEditRule?.(row.rule)}
                oncontextmenu={(e) => handleRowContextMenu(e, row)}
                ondragstart={(e) => handleDragStart(e, row)}
                ondragover={(e) => handleRowDragOver(e, idx, row)}
                ondrop={(e) => handleRowDrop(e, idx, row)}
                ondragend={clearDragState}
              >
                <td class="rm-col-chk" onclick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    class="rm-chk-input"
                    checked={rEnabled}
                    aria-label={getName(row.rule)}
                    onchange={() => onToggleRuleEnabled?.(row.rule, !rEnabled)}
                  />
                </td>
                <td>
                  <div class="rm-name-cell" style:padding-left={`${row.indentPx}px`}>
                    <span class="rm-name-text">{getName(row.rule)}</span>
                    {#if touchedRuleIds.has(rId)}
                      <span class="rm-ai-badge">AI</span>
                    {/if}
                  </div>
                </td>
                {#if trailingCells}
                  {@render trailingCells(row.rule)}
                {/if}
              </tr>
            {/if}
          {/each}
        {/if}
      </tbody>
    </table>
  </div>
</div>
