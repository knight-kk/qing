<script lang="ts">
  // Collapsible, resizable 7-group Workbench sidebar (Spec #1 / Ticket #4 + M1-Parity #20).
  // Groups: Favorites (multi-folder + snapshots), Bookmarks (multi-folder CRUD),
  // Devices (server + local aliases, pin), Sources, Apps (/api/appicon + /api/apppath),
  // Domains (pin + bookmark toggle), Structure.
  import { SvelteSet } from 'svelte/reactivity';
  import type { FlowSourceKey, WorkbenchTreeSelection } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import { showContextMenu, type ContextMenuItem } from '../../lib/ui/context-menu-types';
  import Icon from '../../lib/ui/Icon.svelte';
  import { createSplitterHandlers } from '../../lib/ui/splitter';
  import {
    clampSidebarWidth,
    getAppIconUrl,
    type TreeStructNode,
    type WorkbenchGroupId,
    type WorkbenchTreeModel,
  } from '../../lib/workbench-tree';

  interface Props {
    tree: WorkbenchTreeModel;
    selection: WorkbenchTreeSelection;
    groupOpen: Record<WorkbenchGroupId, boolean>;
    structOpen: Record<string, boolean>;
    width: number;
    collapsed: boolean;
    appMetaRev?: number;
    onWidthChange: (width: number) => void;
    onToggleCollapse: () => void;
    onToggleGroup: (groupId: WorkbenchGroupId) => void;
    onToggleStructNode: (path: string, defaultOpen: boolean) => void;
    onToggleSelection: (
      group: 'favoriteIds' | 'bookmarkDomains' | 'devices' | 'sources' | 'apps' | 'domains' | 'structPrefixes',
      value: string,
    ) => void;
    onToggleBookmarkDomain: (domain: string) => void;
    onClearSelection: () => void;
    onCreateFavFolder?: () => void;
    onRenameFavFolder?: (folderId: string, currentName: string) => void;
    onDeleteFavFolder?: (folderId: string, folderName: string) => void;
    onOpenFavFolderTab?: (folderId: string) => void;
    onCreateBmFolder?: () => void;
    onRenameBmFolder?: (folderId: string, currentName: string) => void;
    onDeleteBmFolder?: (folderId: string, folderName: string) => void;
    onAddBookmarkToFolder?: (folderId: string) => void;
    onEditBookmarkDomain?: (folderId: string, domain: string) => void;
    onRemoveBookmarkFromFolder?: (folderId: string, domain: string) => void;
    onToggleFolderOpen?: (kind: 'fav' | 'bm', folderId: string) => void;
    onSetDeviceAlias?: (deviceKey: string, currentLabel: string) => void;
    onTogglePin?: (group: 'devices' | 'apps' | 'domains', value: string) => void;
    onCopyAppDir?: (appName: string) => void;
  }

  let {
    tree,
    selection,
    groupOpen,
    structOpen,
    width,
    collapsed,
    appMetaRev = 0,
    onWidthChange,
    onToggleCollapse,
    onToggleGroup,
    onToggleStructNode,
    onToggleSelection,
    onToggleBookmarkDomain,
    onClearSelection,
    onCreateFavFolder,
    onRenameFavFolder,
    onDeleteFavFolder,
    onOpenFavFolderTab,
    onCreateBmFolder,
    onRenameBmFolder,
    onDeleteBmFolder,
    onAddBookmarkToFolder,
    onEditBookmarkDomain,
    onRemoveBookmarkFromFolder,
    onToggleFolderOpen,
    onSetDeviceAlias,
    onTogglePin,
    onCopyAppDir,
  }: Props = $props();

  let dragging = $state(false);
  let failedAppIcons = new SvelteSet<string>();

  $effect(() => {
    void appMetaRev;
    failedAppIcons.clear();
  });

  function sourceLabel(key: FlowSourceKey): string {
    switch (key) {
      case 'ai-local':
        return t('fc.origin_ai_local');
      case 'ai-driven':
        return t('fc.origin_ai_driven');
      case 'replay':
        return t('fc.replay');
      case 'user':
      default:
        return t('fc.origin_user');
    }
  }

  function isSelected(group: keyof WorkbenchTreeSelection, value: string): boolean {
    const arr = selection[group] as readonly string[] | undefined;
    return Boolean(arr && arr.includes(value));
  }

  function hasAnySelection(): boolean {
    return Boolean(
      (selection.favoriteIds?.length ?? 0) > 0 ||
        (selection.bookmarkDomains?.length ?? 0) > 0 ||
        (selection.devices?.length ?? 0) > 0 ||
        (selection.sources?.length ?? 0) > 0 ||
        (selection.apps?.length ?? 0) > 0 ||
        (selection.domains?.length ?? 0) > 0 ||
        (selection.structPrefixes?.length ?? 0) > 0,
    );
  }

  const splitterHandlers = createSplitterHandlers({
    axis: 'x',
    direction: 1,
    getSize: () => width,
    setSize: (next) => onWidthChange(next),
    clamp: clampSidebarWidth,
    onActiveChange: (active) => {
      dragging = active;
    },
  });

  interface FlatStructRow {
    node: TreeStructNode;
    expanded: boolean;
  }

  let flatStructRows = $derived.by<FlatStructRow[]>(() => {
    const out: FlatStructRow[] = [];
    const visit = (nodes: readonly TreeStructNode[]): void => {
      for (const node of nodes) {
        const expanded = structOpen[node.path] ?? node.depth === 0;
        out.push({ node, expanded });
        if (expanded && node.children.length > 0) {
          visit(node.children);
        }
      }
    };
    visit(tree.struct);
    return out;
  });

  const bookmarkedSet = $derived(new Set(tree.bookmarks.domains.map((d) => d.domain)));
  const hasMultipleBmFolders = $derived(tree.bookmarks.folders.length > 1);

  function openFavFolderMenu(ev: MouseEvent, folderId: string, name: string, builtin: boolean): void {
    ev.preventDefault();
    ev.stopPropagation();
    const items: ContextMenuItem[] = [
      ...(onOpenFavFolderTab
        ? [{ id: 'fav-open-tab', label: t('fx.view'), action: () => onOpenFavFolderTab(folderId) }]
        : []),
      ...(onCreateFavFolder
        ? [{ id: 'fav-new-folder', label: t('wp.new_folder'), action: () => onCreateFavFolder() }]
        : []),
      ...(!builtin && onRenameFavFolder
        ? [{ id: 'fav-rename', label: t('wp.rename'), action: () => onRenameFavFolder(folderId, name) }]
        : []),
      ...(!builtin && onDeleteFavFolder
        ? [
            { kind: 'separator' as const },
            {
              id: 'fav-delete',
              label: t('common.delete'),
              danger: true,
              action: () => onDeleteFavFolder(folderId, name),
            },
          ]
        : []),
    ];
    if (items.length > 0) showContextMenu(ev.clientX, ev.clientY, items, { minWidth: 168 });
  }

  function openBmFolderMenu(ev: MouseEvent, folderId: string, name: string, builtin: boolean): void {
    ev.preventDefault();
    ev.stopPropagation();
    const items: ContextMenuItem[] = [
      ...(onAddBookmarkToFolder
        ? [{ id: 'bm-add-domain', label: t('fx.add_bookmark'), action: () => onAddBookmarkToFolder(folderId) }]
        : []),
      ...(onCreateBmFolder
        ? [{ id: 'bm-new-folder', label: t('wp.new_folder'), action: () => onCreateBmFolder() }]
        : []),
      ...(!builtin && onRenameBmFolder
        ? [{ id: 'bm-rename', label: t('wp.rename'), action: () => onRenameBmFolder(folderId, name) }]
        : []),
      ...(!builtin && onDeleteBmFolder
        ? [
            { kind: 'separator' as const },
            {
              id: 'bm-delete',
              label: t('common.delete'),
              danger: true,
              action: () => onDeleteBmFolder(folderId, name),
            },
          ]
        : []),
    ];
    if (items.length > 0) showContextMenu(ev.clientX, ev.clientY, items, { minWidth: 168 });
  }

  function openBmDomainMenu(ev: MouseEvent, folderId: string, domain: string): void {
    ev.preventDefault();
    ev.stopPropagation();
    const items: ContextMenuItem[] = [
      { id: 'bm-copy', label: t('wp.copy_domain'), action: () => copyText(domain) },
      ...(onEditBookmarkDomain
        ? [{ id: 'bm-edit', label: t('wp.edit_bookmark'), action: () => onEditBookmarkDomain(folderId, domain) }]
        : []),
      {
        id: 'bm-remove',
        label: t('fx.remove_bookmark'),
        danger: true,
        action: () => {
          if (onRemoveBookmarkFromFolder) onRemoveBookmarkFromFolder(folderId, domain);
          else onToggleBookmarkDomain(domain);
        },
      },
    ];
    showContextMenu(ev.clientX, ev.clientY, items, { minWidth: 168 });
  }

  function openDeviceMenu(ev: MouseEvent, key: string, label: string, pinned: boolean): void {
    ev.preventDefault();
    ev.stopPropagation();
    const items: ContextMenuItem[] = [
      ...(onSetDeviceAlias
        ? [{ id: 'dev-alias', testId: 'ctx-dev-alias', label: t('wp.set_alias'), action: () => onSetDeviceAlias(key, label) }]
        : []),
      ...(onTogglePin
        ? [
            {
              id: 'dev-pin',
              label: pinned ? t('wp.unpin') : t('wp.pin'),
              action: () => onTogglePin('devices', key),
            },
          ]
        : []),
      { id: 'dev-copy', label: t('common.copy'), action: () => copyText(label) },
    ];
    showContextMenu(ev.clientX, ev.clientY, items, { minWidth: 160 });
  }

  function openAppMenu(ev: MouseEvent, key: string, label: string, isPkg: boolean, pinned: boolean): void {
    ev.preventDefault();
    ev.stopPropagation();
    const items: ContextMenuItem[] = [
      {
        id: 'app-copy-name',
        label: t('wp.copy_name'),
        action: () => copyText(label, t('wp.copied_name')),
      },
      ...(isPkg
        ? [
            {
              id: 'app-copy-pkg',
              label: t('wp.copy_pkg'),
              action: () => copyText(key, t('wp.copied_pkg')),
            },
          ]
        : []),
      ...(onCopyAppDir
        ? [
            {
              id: 'app-copy-dir',
              label: t('wp.copy_dir'),
              action: () => onCopyAppDir(label),
            },
          ]
        : []),
      ...(onTogglePin
        ? [
            { kind: 'separator' as const },
            {
              id: 'app-pin',
              label: pinned ? t('wp.unpin') : t('wp.pin'),
              action: () => onTogglePin('apps', key),
            },
          ]
        : []),
    ];
    showContextMenu(ev.clientX, ev.clientY, items, { minWidth: 168 });
  }

  function openDomainMenu(ev: MouseEvent, host: string, pinned: boolean, isBm: boolean): void {
    ev.preventDefault();
    ev.stopPropagation();
    const items: ContextMenuItem[] = [
      { id: 'dom-copy', label: t('wp.copy_domain'), action: () => copyText(host) },
      {
        id: 'dom-bm',
        label: isBm ? t('fx.remove_bookmark') : t('fx.add_bookmark'),
        action: () => onToggleBookmarkDomain(host),
      },
      ...(onTogglePin
        ? [
            {
              id: 'dom-pin',
              label: pinned ? t('wp.unpin') : t('wp.pin'),
              action: () => onTogglePin('domains', host),
            },
          ]
        : []),
    ];
    showContextMenu(ev.clientX, ev.clientY, items, { minWidth: 168 });
  }
</script>

{#if collapsed}
  <aside
    class="wb-sb-collapsed"
    data-testid="wb-sidebar"
    data-collapsed="1"
    aria-label={t('tool.workbench')}
  >
    <button
      type="button"
      class="wb-sb-expand-btn"
      data-testid="wb-sidebar-toggle"
      aria-label={t('menu.view.expand_sidebar')}
      data-tip={t('menu.view.expand_sidebar')}
      onclick={onToggleCollapse}
    >
      <Icon name="ic_action_expand" />
    </button>
  </aside>
{:else}
  <div class="wb-sb-wrap" style:width={`${width}px`}>
    <aside
      class="wb-sb"
      data-testid="wb-sidebar"
      data-collapsed="0"
      data-width={width}
      aria-label={t('tool.workbench')}
    >
      <div class="wb-sb-head">
        <span class="wb-sb-title">{t('tool.workbench')}</span>
        <div class="wb-sb-head-actions">
          {#if hasAnySelection()}
            <button
              type="button"
              class="wb-sb-mini-btn"
              data-testid="wb-sidebar-clear"
              onclick={onClearSelection}
            >
              {t('ms.clear_filter')}
            </button>
          {/if}
          <button
            type="button"
            class="wb-sb-icon-btn"
            data-testid="wb-sidebar-toggle"
            aria-label={t('menu.view.collapse_sidebar')}
            data-tip={t('menu.view.collapse_sidebar')}
            onclick={onToggleCollapse}
          >
            <Icon name="ic_action_folder_collapse" />
          </button>
        </div>
      </div>

      <div class="wb-sb-scroll">
        <!-- 1. Favorites (multi custom folders with Clear-resilient snapshots) -->
        <section class="wb-tg" data-testid="wb-tree-group-favorites" data-open={groupOpen.favorites ? '1' : '0'}>
          <div class="wb-tg-head-row">
            <button
              type="button"
              class="wb-tg-head"
              data-testid="wb-tree-toggle-favorites"
              aria-expanded={groupOpen.favorites}
              onclick={() => onToggleGroup('favorites')}
            >
              <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.favorites} aria-hidden="true">
                <Icon name="ui_chevron_down" />
              </span>
              <span>{t('wt.fav_group')}</span>
            </button>
            {#if onCreateFavFolder}
              <button
                type="button"
                class="wb-tg-add-btn"
                data-testid="wb-fav-new-folder"
                data-tip={t('wp.new_folder')}
                aria-label={t('wp.new_folder')}
                onclick={onCreateFavFolder}
              >
                <Icon name="ic_action_add" size={11} />
              </button>
            {/if}
          </div>
          {#if groupOpen.favorites}
            <div class="wb-tg-body">
              {#each tree.favorites.folders as fo (fo.id)}
                {#if fo.builtin}
                  <button
                    type="button"
                    class="wb-ti"
                    class:wb-ti-active={isSelected('favoriteIds', '__all__')}
                    data-testid="wb-tree-item-favorites-all"
                    aria-pressed={isSelected('favoriteIds', '__all__')}
                    onclick={() => onToggleSelection('favoriteIds', '__all__')}
                    ondblclick={() => onOpenFavFolderTab?.(fo.id)}
                    oncontextmenu={(e) => openFavFolderMenu(e, fo.id, t('fx.my_favorites'), true)}
                  >
                    <span class="wb-ti-label">
                      <span class="wb-star-ico" aria-hidden="true"><Icon name="ui_star_fill" /></span>
                      <span>{t('fx.my_favorites')}</span>
                    </span>
                    <span class="wb-ti-count wb-tabular">{fo.count}</span>
                  </button>
                {:else}
                  <button
                    type="button"
                    class="wb-ti"
                    data-testid="wb-tree-item-fav-folder"
                    data-folder-id={fo.id}
                    onclick={() => onOpenFavFolderTab?.(fo.id)}
                    oncontextmenu={(e) => openFavFolderMenu(e, fo.id, fo.name, false)}
                  >
                    <span class="wb-ti-label">
                      <Icon name="ic_tab_favorite" />
                      <span class="wb-trunc">{fo.name}</span>
                    </span>
                    <span class="wb-ti-count wb-tabular">{fo.count}</span>
                  </button>
                {/if}
              {/each}
            </div>
          {/if}
        </section>

        <!-- 2. Bookmarks (multi custom folders CRUD) -->
        <section class="wb-tg" data-testid="wb-tree-group-bookmarks" data-open={groupOpen.bookmarks ? '1' : '0'}>
          <div class="wb-tg-head-row">
            <button
              type="button"
              class="wb-tg-head"
              data-testid="wb-tree-toggle-bookmarks"
              aria-expanded={groupOpen.bookmarks}
              onclick={() => onToggleGroup('bookmarks')}
            >
              <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.bookmarks} aria-hidden="true">
                <Icon name="ui_chevron_down" />
              </span>
              <span>{t('fx.bookmark_label')}</span>
            </button>
            {#if onCreateBmFolder}
              <button
                type="button"
                class="wb-tg-add-btn"
                data-testid="wb-bm-new-folder"
                data-tip={t('wp.new_folder')}
                aria-label={t('wp.new_folder')}
                onclick={onCreateBmFolder}
              >
                <Icon name="ic_action_add" size={11} />
              </button>
            {/if}
          </div>
          {#if groupOpen.bookmarks}
            <div class="wb-tg-body">
              {#if !hasMultipleBmFolders}
                {@const rootFo = tree.bookmarks.folders[0]}
                {#if !rootFo || rootFo.domains.length === 0}
                  <div
                    class="wb-tg-empty"
                    role="button"
                    tabindex="-1"
                    oncontextmenu={(e) => rootFo && openBmFolderMenu(e, rootFo.id, t('wt.my_bookmarks'), true)}
                  >
                    {t('wt.my_bookmarks')}
                  </div>
                {:else}
                  {#each rootFo.domains as item (item.domain)}
                    {@const active = isSelected('bookmarkDomains', item.domain)}
                    <button
                      type="button"
                      class="wb-ti wb-ti-mono"
                      class:wb-ti-active={active}
                      data-testid="wb-tree-item-bookmarks"
                      data-value={item.domain}
                      aria-pressed={active}
                      onclick={() => onToggleSelection('bookmarkDomains', item.domain)}
                      oncontextmenu={(e) => openBmDomainMenu(e, rootFo.id, item.domain)}
                    >
                      <span class="wb-ti-label">
                        <Icon name="ic_action_folder_bookmark" />
                        <span class="wb-trunc">{item.domain}</span>
                      </span>
                      <span class="wb-ti-count wb-tabular">{item.count}</span>
                    </button>
                  {/each}
                {/if}
              {:else}
                {#each tree.bookmarks.folders as fo (fo.id)}
                  {@const foLabel = fo.builtin ? t('wt.my_bookmarks') : fo.name}
                  <button
                    type="button"
                    class="wb-ti wb-ti-folder"
                    data-testid="wb-tree-item-bm-folder"
                    data-folder-id={fo.id}
                    onclick={() => onToggleFolderOpen?.('bm', fo.id)}
                    oncontextmenu={(e) => openBmFolderMenu(e, fo.id, foLabel, fo.builtin)}
                  >
                    <span class="wb-ti-label">
                      <span class="wb-tg-chev" class:wb-tg-chev-open={fo.open} aria-hidden="true">
                        <Icon name="ui_chevron_down" />
                      </span>
                      <span class="wb-trunc">{foLabel}</span>
                    </span>
                    <span class="wb-ti-count wb-tabular">{fo.domains.length}</span>
                  </button>
                  {#if fo.open}
                    <div class="wb-tg-sub">
                      {#if fo.domains.length === 0}
                        <div class="wb-tg-empty">{t('wp.folder_empty')}</div>
                      {:else}
                        {#each fo.domains as item (`${fo.id}:${item.domain}`)}
                          {@const active = isSelected('bookmarkDomains', item.domain)}
                          <button
                            type="button"
                            class="wb-ti wb-ti-mono"
                            class:wb-ti-active={active}
                            data-testid="wb-tree-item-bookmarks"
                            data-value={item.domain}
                            aria-pressed={active}
                            onclick={() => onToggleSelection('bookmarkDomains', item.domain)}
                            oncontextmenu={(e) => openBmDomainMenu(e, fo.id, item.domain)}
                          >
                            <span class="wb-ti-label">
                              <Icon name="ic_action_folder_bookmark" />
                              <span class="wb-trunc">{item.domain}</span>
                            </span>
                            <span class="wb-ti-count wb-tabular">{item.count}</span>
                          </button>
                        {/each}
                      {/if}
                    </div>
                  {/if}
                {/each}
              {/if}
            </div>
          {/if}
        </section>

        <!-- 3. Devices -->
        <section class="wb-tg" data-testid="wb-tree-group-devices" data-open={groupOpen.devices ? '1' : '0'}>
          <button
            type="button"
            class="wb-tg-head"
            data-testid="wb-tree-toggle-devices"
            aria-expanded={groupOpen.devices}
            onclick={() => onToggleGroup('devices')}
          >
            <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.devices} aria-hidden="true">
              <Icon name="ui_chevron_down" />
            </span>
            <span>{t('col.device')}</span>
          </button>
          {#if groupOpen.devices}
            <div class="wb-tg-body">
              {#if tree.devices.length === 0}
                <div class="wb-tg-empty">{t('dv.no_data')}</div>
              {:else}
                {#each tree.devices as dev (dev.key)}
                  {@const active = isSelected('devices', dev.key)}
                  {@const labelText = dev.key === 'local' ? t('fc.local') : dev.label}
                  <button
                    type="button"
                    class="wb-ti"
                    class:wb-ti-active={active}
                    data-testid="wb-tree-item-devices"
                    data-value={dev.key}
                    aria-pressed={active}
                    onclick={() => onToggleSelection('devices', dev.key)}
                    oncontextmenu={(e) => openDeviceMenu(e, dev.key, labelText, Boolean(dev.pinned))}
                  >
                    <span class="wb-ti-label">
                      <Icon name={dev.key === 'local' ? 'ic_device_desktop' : 'ic_device_iphone'} />
                      <span class="wb-trunc">{labelText}</span>
                      {#if dev.pinned}
                        <span class="wb-pin-dot" aria-label={t('wp.pin')}>●</span>
                      {/if}
                    </span>
                    <span class="wb-ti-count wb-tabular">{dev.count}</span>
                  </button>
                {/each}
              {/if}
            </div>
          {/if}
        </section>

        <!-- 4. Sources -->
        <section class="wb-tg" data-testid="wb-tree-group-sources" data-open={groupOpen.sources ? '1' : '0'}>
          <button
            type="button"
            class="wb-tg-head"
            data-testid="wb-tree-toggle-sources"
            aria-expanded={groupOpen.sources}
            onclick={() => onToggleGroup('sources')}
          >
            <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.sources} aria-hidden="true">
              <Icon name="ui_chevron_down" />
            </span>
            <span>{t('fc.origin')}</span>
          </button>
          {#if groupOpen.sources}
            <div class="wb-tg-body">
              {#if tree.sources.length === 0}
                <div class="wb-tg-empty">{t('dv.no_data')}</div>
              {:else}
                {#each tree.sources as src (src.key)}
                  {@const active = isSelected('sources', src.key)}
                  <button
                    type="button"
                    class="wb-ti"
                    class:wb-ti-active={active}
                    data-testid="wb-tree-item-sources"
                    data-value={src.key}
                    aria-pressed={active}
                    onclick={() => onToggleSelection('sources', src.key)}
                  >
                    <span class="wb-ti-label wb-trunc">{sourceLabel(src.key)}</span>
                    <span class="wb-ti-count wb-tabular">{src.count}</span>
                  </button>
                {/each}
              {/if}
            </div>
          {/if}
        </section>

        <!-- 5. Applications -->
        <section class="wb-tg" data-testid="wb-tree-group-apps" data-open={groupOpen.apps ? '1' : '0'}>
          <button
            type="button"
            class="wb-tg-head"
            data-testid="wb-tree-toggle-apps"
            aria-expanded={groupOpen.apps}
            onclick={() => onToggleGroup('apps')}
          >
            <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.apps} aria-hidden="true">
              <Icon name="ui_chevron_down" />
            </span>
            <span>{t('fc.app')}</span>
          </button>
          {#if groupOpen.apps}
            <div class="wb-tg-body">
              {#if tree.apps.length === 0}
                <div class="wb-tg-empty">{t('fc.unknown_app')}</div>
              {:else}
                {#each tree.apps as app (app.key)}
                  {@const active = isSelected('apps', app.key)}
                  {@const useImg = !failedAppIcons.has(app.key)}
                  <button
                    type="button"
                    class="wb-ti"
                    class:wb-ti-active={active}
                    data-testid="wb-tree-item-apps"
                    data-value={app.key}
                    aria-pressed={active}
                    onclick={() => onToggleSelection('apps', app.key)}
                    oncontextmenu={(e) =>
                      openAppMenu(e, app.key, app.label, Boolean(app.isPkg), Boolean(app.pinned))}
                  >
                    <span class="wb-ti-label">
                      {#if useImg}
                        <img
                          class="wb-app-ico"
                          src={getAppIconUrl(app.key, Boolean(app.isPkg), appMetaRev)}
                          alt=""
                          onerror={() => failedAppIcons.add(app.key)}
                        />
                      {:else}
                        <Icon name={app.isPkg ? 'ic_device_iphone' : 'ic_device_desktop'} />
                      {/if}
                      <span class="wb-trunc">{app.label}</span>
                      {#if app.pinned}
                        <span class="wb-pin-dot" aria-label={t('wp.pin')}>●</span>
                      {/if}
                    </span>
                    <span class="wb-ti-count wb-tabular">{app.count}</span>
                  </button>
                {/each}
              {/if}
            </div>
          {/if}
        </section>

        <!-- 6. Domains -->
        <section class="wb-tg" data-testid="wb-tree-group-domains" data-open={groupOpen.domains ? '1' : '0'}>
          <button
            type="button"
            class="wb-tg-head"
            data-testid="wb-tree-toggle-domains"
            aria-expanded={groupOpen.domains}
            onclick={() => onToggleGroup('domains')}
          >
            <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.domains} aria-hidden="true">
              <Icon name="ui_chevron_down" />
            </span>
            <span>{t('col.host')}</span>
          </button>
          {#if groupOpen.domains}
            <div class="wb-tg-body">
              {#if tree.domains.length === 0}
                <div class="wb-tg-empty">{t('dv.no_data')}</div>
              {:else}
                {#each tree.domains as dom (dom.host)}
                  {@const active = isSelected('domains', dom.host)}
                  {@const isBm = bookmarkedSet.has(dom.host)}
                  <div class="wb-ti-row" class:wb-ti-row-active={active}>
                    <button
                      type="button"
                      class="wb-ti wb-ti-mono wb-ti-grow"
                      class:wb-ti-active={active}
                      data-testid="wb-tree-item-domains"
                      data-value={dom.host}
                      aria-pressed={active}
                      onclick={() => onToggleSelection('domains', dom.host)}
                      oncontextmenu={(e) => openDomainMenu(e, dom.host, Boolean(dom.pinned), isBm)}
                    >
                      <span class="wb-ti-label">
                        <span class="wb-trunc">{dom.host}</span>
                        {#if dom.pinned}
                          <span class="wb-pin-dot" aria-label={t('wp.pin')}>●</span>
                        {/if}
                      </span>
                      <span class="wb-ti-count wb-tabular">{dom.count}</span>
                    </button>
                    <button
                      type="button"
                      class="wb-ti-bm"
                      class:wb-ti-bm-on={isBm}
                      data-testid="wb-tree-bookmark-toggle"
                      data-value={dom.host}
                      aria-label={isBm ? t('fx.remove_bookmark') : t('fx.add_bookmark')}
                      aria-pressed={isBm}
                      onclick={() => onToggleBookmarkDomain(dom.host)}
                    >
                      <Icon name="ic_action_folder_bookmark" />
                    </button>
                  </div>
                {/each}
              {/if}
            </div>
          {/if}
        </section>

        <!-- 7. Structure Tree -->
        <section class="wb-tg" data-testid="wb-tree-group-struct" data-open={groupOpen.struct ? '1' : '0'}>
          <button
            type="button"
            class="wb-tg-head"
            data-testid="wb-tree-toggle-struct"
            aria-expanded={groupOpen.struct}
            onclick={() => onToggleGroup('struct')}
          >
            <span class="wb-tg-chev" class:wb-tg-chev-open={groupOpen.struct} aria-hidden="true">
              <Icon name="ui_chevron_down" />
            </span>
            <span>{t('wt.struct_group')}</span>
          </button>
          {#if groupOpen.struct}
            <div class="wb-tg-body">
              {#if flatStructRows.length === 0}
                <div class="wb-tg-empty">{t('dv.no_data')}</div>
              {:else}
                {#each flatStructRows as row (row.node.path)}
                  {@const active = isSelected('structPrefixes', row.node.path)}
                  <div class="wb-st-row" style:padding-left={`${row.node.depth * 12 + 4}px`}>
                    {#if row.node.children.length > 0}
                      <button
                        type="button"
                        class="wb-st-chev"
                        class:wb-tg-chev-open={row.expanded}
                        aria-label={t('wt.toggle_expand_aria')}
                        onclick={() => onToggleStructNode(row.node.path, row.node.depth === 0)}
                      >
                        <Icon name="ui_chevron_down" />
                      </button>
                    {:else}
                      <span class="wb-st-spacer" aria-hidden="true"></span>
                    {/if}
                    <button
                      type="button"
                      class="wb-ti wb-ti-mono wb-ti-grow"
                      class:wb-ti-active={active}
                      data-testid="wb-tree-item-struct"
                      data-value={row.node.path}
                      aria-pressed={active}
                      onclick={() => onToggleSelection('structPrefixes', row.node.path)}
                    >
                      <span class="wb-ti-label wb-trunc">{row.node.label}</span>
                      <span class="wb-ti-count wb-tabular">{row.node.count}</span>
                    </button>
                  </div>
                {/each}
              {/if}
            </div>
          {/if}
        </section>
      </div>
    </aside>

    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="wb-sb-resize"
      class:wb-sb-resize-active={dragging}
      data-testid="wb-sidebar-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('ui.drag_width')}
      aria-valuemin={180}
      aria-valuemax={440}
      aria-valuenow={width}
      tabindex="0"
      onpointerdown={splitterHandlers.onpointerdown}
      onpointermove={splitterHandlers.onpointermove}
      onpointerup={splitterHandlers.onpointerup}
      onpointercancel={splitterHandlers.onpointercancel}
      onkeydown={splitterHandlers.onkeydown}
    ></div>
  </div>
{/if}

<style>
  .wb-sb-wrap {
    display: flex;
    flex-shrink: 0;
    min-width: 180px;
    max-width: 440px;
    min-height: 0;
  }

  .wb-sb {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-radius: var(--wb-r-lg);
    background: var(--wb-surface-container-lowest);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-card, 0 1px 2px rgba(0, 0, 0, 0.18));
    overflow: hidden;
  }

  .wb-sb-collapsed {
    width: 34px;
    flex-shrink: 0;
    margin-right: var(--wb-space-xs);
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-top: var(--wb-space-xs);
    border-radius: var(--wb-r-lg);
    background: var(--wb-surface-container-lowest);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-card, 0 1px 2px rgba(0, 0, 0, 0.18));
  }

  .wb-sb-expand-btn,
  .wb-sb-icon-btn,
  .wb-tg-add-btn {
    width: 24px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-tg-add-btn {
    width: 20px;
    height: 20px;
    opacity: 0;
  }

  .wb-tg-head-row:hover .wb-tg-add-btn,
  .wb-tg-add-btn:focus-visible {
    opacity: 1;
  }

  .wb-sb-expand-btn :global(svg),
  .wb-sb-icon-btn :global(svg) {
    width: 14px;
    height: 14px;
  }

  .wb-sb-expand-btn:hover,
  .wb-sb-icon-btn:hover,
  .wb-tg-add-btn:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-sb-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 34px;
    padding: 5px 10px;
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
    flex-shrink: 0;
  }

  .wb-sb-title {
    font-size: var(--wb-fs-sm);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--wb-on-surface);
  }

  .wb-sb-head-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .wb-sb-mini-btn {
    height: 20px;
    padding: 0 6px;
    border-radius: var(--wb-r-xs);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
  }

  .wb-sb-mini-btn:hover {
    color: var(--wb-on-surface);
    background: var(--wb-surface-container-high);
  }

  .wb-sb-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .wb-tg {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .wb-tg-head-row {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .wb-tg-head {
    width: 100%;
    flex: 1 1 auto;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 4px 6px;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
    text-align: left;
    cursor: pointer;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-tg-head:hover {
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
  }

  .wb-tg-chev,
  .wb-st-chev {
    width: 14px;
    height: 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transform: rotate(-90deg);
    transition: transform var(--wb-dur-state) var(--wb-ease-state);
    border: 0;
    background: transparent;
    color: inherit;
    padding: 0;
    cursor: pointer;
  }

  .wb-tg-chev :global(svg),
  .wb-st-chev :global(svg) {
    width: 12px;
    height: 12px;
  }

  .wb-tg-chev-open {
    transform: rotate(0deg);
  }

  .wb-tg-body {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding-left: 8px;
  }

  .wb-tg-sub {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding-left: 12px;
  }

  .wb-tg-empty {
    padding: 3px 8px;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    opacity: 0.7;
  }

  .wb-ti-row {
    display: flex;
    align-items: center;
    gap: 2px;
    border-radius: var(--wb-r-xs);
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-ti-row:hover {
    background: var(--wb-surface-container-low);
  }

  .wb-ti-row-active,
  .wb-ti-row-active:hover {
    background: var(--wb-primary-container);
  }

  .wb-ti {
    position: relative;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 4px 8px;
    border: 0;
    border-left: 2px solid transparent;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-sm);
    text-align: left;
    cursor: pointer;
    min-width: 0;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      border-left-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-ti-folder {
    font-weight: 500;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
  }

  .wb-ti-grow {
    flex: 1 1 auto;
    width: auto;
  }

  .wb-ti-mono {
    font-family: var(--wb-font-mono);
    font-size: var(--wb-fs-xs);
  }

  .wb-ti:hover {
    background: var(--wb-surface-container-low);
  }

  .wb-ti-row:hover .wb-ti:hover {
    background: transparent;
  }

  .wb-ti-active,
  .wb-ti-active:hover {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    font-weight: 500;
    border-left-color: var(--wb-row-sel-indicator);
  }

  .wb-ti-row-active .wb-ti-active,
  .wb-ti-row-active .wb-ti-active:hover {
    background: transparent;
  }

  .wb-ti-label {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }

  .wb-ti-label :global(svg) {
    width: 13px;
    height: 13px;
    flex-shrink: 0;
    color: var(--wb-on-surface-variant);
  }

  .wb-app-ico {
    width: 13px;
    height: 13px;
    border-radius: 3px;
    object-fit: cover;
    flex-shrink: 0;
  }

  .wb-pin-dot {
    font-size: 8px;
    color: var(--wb-primary);
    flex-shrink: 0;
  }

  .wb-ti-active .wb-ti-label :global(svg) {
    color: var(--wb-primary);
  }

  .wb-star-ico {
    display: inline-flex;
    color: var(--wb-warning);
  }

  .wb-star-ico :global(svg) {
    color: var(--wb-warning);
  }

  .wb-ti-count {
    font-family: var(--wb-font-mono);
    font-variant-numeric: tabular-nums;
    font-size: var(--wb-fs-xs);
    line-height: 1;
    color: var(--wb-on-surface-variant);
    padding: 2px 5px;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container);
    flex-shrink: 0;
  }

  .wb-ti-active .wb-ti-count {
    color: var(--wb-primary);
    background: color-mix(in srgb, var(--wb-primary) 12%, transparent);
    font-weight: 600;
  }

  .wb-ti-bm {
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    opacity: 0.45;
    cursor: pointer;
  }

  .wb-ti-bm :global(svg) {
    width: 12px;
    height: 12px;
  }

  .wb-ti-bm:hover,
  .wb-ti-bm-on {
    opacity: 1;
    color: var(--wb-primary);
  }

  .wb-st-row {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
  }

  .wb-st-spacer {
    width: 14px;
    flex-shrink: 0;
  }

  .wb-trunc {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .wb-sb-resize {
    width: 8px;
    flex-shrink: 0;
    cursor: col-resize;
    position: relative;
    background: transparent;
    outline: none;
  }

  .wb-sb-resize::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    width: 3px;
    height: 36px;
    border-radius: var(--wb-r-full);
    background: transparent;
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-sb-resize:hover::after,
  .wb-sb-resize:focus-visible::after,
  .wb-sb-resize-active::after {
    background: var(--wb-primary);
  }
</style>
