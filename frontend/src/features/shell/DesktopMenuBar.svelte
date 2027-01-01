<script lang="ts">
  // Windows / no-shell 7-group dropdown menu bar inside the 36px titlebar left slot.
  // Hidden on macOS (`html.mac-shell`), where mac-menu-bridge.ts drives the native menu bar.
  // Strictly uses lib/ui/Popover.svelte (no position:fixed / no document listeners).
  import type { ContextMenuItem } from '../../lib/ui/context-menu-types';
  import { hasSubmenu, isContextMenuActionItem, resolveSubmenuItems } from '../../lib/ui/context-menu-types';
  import Icon from '../../lib/ui/Icon.svelte';
  import Popover from '../../lib/ui/Popover.svelte';
  import {
    MENU_GROUP_ORDER,
    buildMenuGroupItems,
    menuGroupLabel,
    type DynamicMenuSources,
    type MenuActionDispatcher,
    type MenuGroupId,
    type MenuStateSnapshot,
  } from './menu-actions';

  interface Props {
    menuState: MenuStateSnapshot;
    dispatcher: MenuActionDispatcher;
    dynamicSources?: DynamicMenuSources;
  }

  let { menuState, dispatcher, dynamicSources }: Props = $props();

  let openGroup = $state<MenuGroupId | null>(null);
  let hoveredSubKey = $state<string | null>(null);
  let asyncSubCache = $state<Record<string, ContextMenuItem[]>>({});
  let btnEls = $state<Partial<Record<MenuGroupId, HTMLButtonElement | null>>>({});

  const activeAnchor = $derived(openGroup ? btnEls[openGroup] ?? null : null);
  const activeItems = $derived(
    openGroup ? buildMenuGroupItems(openGroup, menuState, dispatcher, undefined, dynamicSources) : [],
  );

  function toggleGroup(group: MenuGroupId): void {
    if (openGroup === group) {
      openGroup = null;
      hoveredSubKey = null;
    } else {
      openGroup = group;
      hoveredSubKey = null;
      asyncSubCache = {};
    }
  }

  function onGroupHover(group: MenuGroupId): void {
    if (openGroup !== null && openGroup !== group) {
      openGroup = group;
      hoveredSubKey = null;
      asyncSubCache = {};
    }
  }

  function prefetchDynamicSub(item: ContextMenuItem): void {
    if (!isContextMenuActionItem(item) || !item.id || !dynamicSources) return;
    const id = item.id;
    if (id.startsWith('debug.rule.') && dynamicSources.ruleSubmenu) {
      const kind = id.slice('debug.rule.'.length) as Parameters<NonNullable<DynamicMenuSources['ruleSubmenu']>>[0];
      void Promise.resolve(dynamicSources.ruleSubmenu(kind)).then((items) => {
        if (Array.isArray(items)) asyncSubCache = { ...asyncSubCache, [id]: items };
      });
    } else if (id === 'proxy.upstream' && dynamicSources.upstreamSubmenu) {
      void Promise.resolve(dynamicSources.upstreamSubmenu()).then((items) => {
        if (Array.isArray(items)) asyncSubCache = { ...asyncSubCache, [id]: items };
      });
    }
  }

  function onGroupKeydown(e: KeyboardEvent, idx: number): void {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = MENU_GROUP_ORDER[(idx + 1) % MENU_GROUP_ORDER.length];
      openGroup = next;
      hoveredSubKey = null;
      btnEls[next]?.focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = MENU_GROUP_ORDER[(idx - 1 + MENU_GROUP_ORDER.length) % MENU_GROUP_ORDER.length];
      openGroup = prev;
      hoveredSubKey = null;
      btnEls[prev]?.focus();
    } else if (e.key === 'Escape' && openGroup) {
      e.preventDefault();
      openGroup = null;
      hoveredSubKey = null;
    }
  }

  function activateItem(item: ContextMenuItem): void {
    if (!isContextMenuActionItem(item)) return;
    if (item.disabled) {
      if (item.tip) dispatcher.notify?.(item.tip);
      return;
    }
    if (hasSubmenu(item)) {
      const k = item.id ?? item.label ?? '';
      hoveredSubKey = hoveredSubKey === k ? null : k;
      if (hoveredSubKey === k) prefetchDynamicSub(item);
      return;
    }
    if (!item.keepOpen) {
      openGroup = null;
      hoveredSubKey = null;
    }
    void item.action?.();
  }

  function getSubmenuItems(item: ContextMenuItem): ContextMenuItem[] {
    if (!isContextMenuActionItem(item)) return [];
    const cached = item.id ? asyncSubCache[item.id] : undefined;
    return cached ?? resolveSubmenuItems(item);
  }

  function bindBtn(el: HTMLButtonElement, group: MenuGroupId) {
    btnEls[group] = el;
    return {
      update(nextGroup: MenuGroupId) {
        if (btnEls[group] === el) delete btnEls[group];
        btnEls[nextGroup] = el;
      },
      destroy() {
        if (btnEls[group] === el) delete btnEls[group];
      },
    };
  }
</script>

<nav class="wb-menubar" data-testid="wb-menubar" aria-label="Menu">
  {#each MENU_GROUP_ORDER as group, idx (group)}
    <button
      type="button"
      class="wb-mb-btn"
      class:open={openGroup === group}
      data-testid="wb-menu-btn-{group}"
      aria-haspopup="menu"
      aria-expanded={openGroup === group}
      use:bindBtn={group}
      onclick={() => toggleGroup(group)}
      onmouseenter={() => onGroupHover(group)}
      onkeydown={(e) => onGroupKeydown(e, idx)}
    >
      {menuGroupLabel(group)}
    </button>
  {/each}
</nav>

<Popover
  open={openGroup !== null}
  anchor={activeAnchor}
  placement="bottom-start"
  offset={2}
  minWidth="216px"
  maxWidth="320px"
  role="menu"
  testId={openGroup ? `wb-menu-panel-${openGroup}` : 'wb-menu-panel'}
  ariaLabel={openGroup ? menuGroupLabel(openGroup) : 'Menu'}
  onClose={() => {
    openGroup = null;
    hoveredSubKey = null;
  }}
>
  <div class="wb-md-list">
    {#each activeItems as item, idx (isContextMenuActionItem(item) ? item.id ?? `i-${idx}` : `s-${idx}`)}
      {#if item.kind === 'separator'}
        <div class="wb-md-sep" role="separator"></div>
      {:else if item.kind === 'header'}
        <div class="wb-md-hdr">{item.label}</div>
      {:else}
        {@const key = item.id ?? item.label ?? `i-${idx}`}
        {@const sub = hasSubmenu(item)}
        {@const subOpen = sub && hoveredSubKey === key}
        <div
          class="wb-md-row"
          role="presentation"
          onmouseenter={() => {
            hoveredSubKey = sub ? key : null;
            if (sub) prefetchDynamicSub(item);
          }}
        >
          <button
            type="button"
            class="wb-md-item"
            class:disabled={item.disabled}
            class:sub-open={subOpen}
            role={item.radio !== undefined ? 'menuitemradio' : item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={item.radio !== undefined ? item.radio : item.checked !== undefined ? item.checked : undefined}
            aria-disabled={item.disabled ? 'true' : undefined}
            aria-haspopup={sub ? 'menu' : undefined}
            data-testid={item.testId}
            data-tip={item.tip}
            onclick={() => activateItem(item)}
          >
            <span class="wb-md-mark" aria-hidden="true">
              {#if item.radio}
                <span class="wb-md-radio"></span>
              {:else if item.checked}
                <Icon name="ui_check" />
              {/if}
            </span>
            <span class="wb-md-lbl">{item.label}</span>
            {#if item.shortcut}
              <span class="wb-md-sc">{item.shortcut}</span>
            {/if}
            {#if sub}
              <span class="wb-md-arrow" aria-hidden="true">›</span>
            {/if}
          </button>

          {#if subOpen}
            <div class="wb-md-sub" role="menu">
              {#each getSubmenuItems(item) as subItem, sIdx (isContextMenuActionItem(subItem) ? subItem.id ?? `sub-${sIdx}` : `subsep-${sIdx}`)}
                {#if subItem.kind === 'separator'}
                  <div class="wb-md-sep" role="separator"></div>
                {:else if subItem.kind === 'header'}
                  <div class="wb-md-hdr">{subItem.label}</div>
                {:else}
                  <button
                    type="button"
                    class="wb-md-item"
                    class:disabled={subItem.disabled}
                    role={subItem.radio !== undefined ? 'menuitemradio' : subItem.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
                    aria-checked={subItem.radio !== undefined ? subItem.radio : subItem.checked !== undefined ? subItem.checked : undefined}
                    aria-disabled={subItem.disabled ? 'true' : undefined}
                    data-testid={subItem.testId}
                    data-tip={subItem.tip}
                    onclick={() => activateItem(subItem)}
                  >
                    <span class="wb-md-mark" aria-hidden="true">
                      {#if subItem.radio}
                        <span class="wb-md-radio"></span>
                      {:else if subItem.checked}
                        <Icon name="ui_check" />
                      {/if}
                    </span>
                    <span class="wb-md-lbl">{subItem.label}</span>
                    {#if subItem.shortcut}
                      <span class="wb-md-sc">{subItem.shortcut}</span>
                    {/if}
                  </button>
                {/if}
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    {/each}
  </div>
</Popover>

<style>
  .wb-menubar {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    height: 100%;
    padding-left: 2px;
    -webkit-app-region: no-drag;
  }

  .wb-mb-btn {
    height: 24px;
    padding: 0 8px;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    line-height: 1;
  }

  .wb-mb-btn:hover,
  .wb-mb-btn.open {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .wb-md-list {
    display: flex;
    flex-direction: column;
    padding: 4px;
    min-width: 212px;
  }

  .wb-md-row {
    position: relative;
  }

  .wb-md-item {
    width: 100%;
    min-height: 28px;
    padding: 0 8px;
    display: flex;
    align-items: center;
    gap: 6px;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-sm);
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
  }

  .wb-md-item:hover,
  .wb-md-item.sub-open {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .wb-md-item.disabled {
    opacity: 0.48;
  }

  .wb-md-item.disabled:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface-variant);
  }

  .wb-md-mark {
    width: 14px;
    height: 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .wb-md-mark :global(svg) {
    width: 13px;
    height: 13px;
  }

  .wb-md-radio {
    width: 6px;
    height: 6px;
    border-radius: var(--wb-r-full);
    background: currentColor;
  }

  .wb-md-lbl {
    flex: 1 1 auto;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .wb-md-sc {
    margin-left: 16px;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    flex-shrink: 0;
  }

  .wb-md-item:hover .wb-md-sc,
  .wb-md-item.sub-open .wb-md-sc {
    color: inherit;
    opacity: 0.85;
  }

  .wb-md-arrow {
    margin-left: 8px;
    font-size: 14px;
    opacity: 0.7;
    flex-shrink: 0;
  }

  .wb-md-sep {
    height: 1px;
    margin: 4px 6px;
    background: var(--wb-outline-variant);
  }

  .wb-md-hdr {
    padding: 4px 8px 2px;
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    color: var(--wb-on-surface-variant);
  }

  .wb-md-sub {
    position: absolute;
    left: calc(100% + 2px);
    top: -4px;
    min-width: 196px;
    max-height: 360px;
    overflow-y: auto;
    padding: 4px;
    border-radius: var(--wb-r-md);
    background: var(--wb-surface-bright);
    border: 1px solid var(--wb-outline-variant);
    box-shadow: var(--wb-shadow-float);
    z-index: 2;
  }

  :global(html.mac-shell) .wb-menubar {
    display: none;
  }
</style>
