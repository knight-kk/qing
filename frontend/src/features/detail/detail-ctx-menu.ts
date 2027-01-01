// ============================================================
// Detail Context Menus (#bodyMenu & #qdJsonMenu) (M1-Parity #21)
//
// Uses global singleton ContextMenu via showContextMenu() from
// lib/ui/context-menu-types.ts (compliant with qing/no-self-overlay).
// ============================================================
import { t } from '../../lib/i18n.svelte';
import { copyText } from '../../lib/ui/clipboard';
import { showContextMenu, type ContextMenuItem } from '../../lib/ui/context-menu-types';
import { detectSmartDecode, qjsonPath, stringifyQJson, type QJsonValue } from './qjson-core';

export interface BodyMenuOptions {
  x: number;
  y: number;
  text: string;
  selection?: string;
  side: 'req' | 'resp';
  onFind?: () => void;
  onFormatJson?: () => void;
  onMinifyJson?: () => void;
  onResetRaw?: () => void;
  onToggleWrap?: () => void;
  onSave?: () => void;
  onSaveRawBinary?: () => void;
  onOpenKv?: (val: string) => void;
  onSwitchTab?: (tabId: string) => void;
  wordWrap?: boolean;
  isJson?: boolean;
  hasRawBinary?: boolean;
  restoreFocusTo?: HTMLElement | null;
}

export function openBodyContextMenu(opts: BodyMenuOptions): void {
  const sel = (opts.selection || '').trim();
  const items: ContextMenuItem[] = [];

  if (sel) {
    items.push({
      id: 'copy-selection',
      label: t('common.copy'),
      icon: 'ic_action_copy',
      shortcut: 'Ctrl+C',
      action: () => copyText(sel),
    });
  }
  items.push({
    id: 'copy-all',
    label: t('df.kv_copy_view'),
    icon: 'ic_action_clipboard',
    disabled: !opts.text,
    action: () => copyText(opts.text),
  });
  if (opts.onOpenKv && (sel || opts.text)) {
    items.push({
      id: 'inspect-kv',
      label: t('df.kv_expand'),
      icon: 'ic_action_expand',
      action: () => opts.onOpenKv?.(sel || opts.text),
    });
  }

  items.push({ kind: 'separator' });

  if (opts.onFind) {
    items.push({
      id: 'find',
      label: t('detail.find_tip'),
      icon: 'ui_search',
      shortcut: 'Ctrl+F',
      action: opts.onFind,
    });
  }
  if (opts.onToggleWrap) {
    items.push({
      id: 'wrap',
      label: t('df.kv_auto_wrap'),
      icon: 'ic_action_word_wrap',
      checked: opts.wordWrap,
      action: opts.onToggleWrap,
    });
  }

  if (opts.isJson && (opts.onFormatJson || opts.onMinifyJson || opts.onResetRaw)) {
    items.push({ kind: 'separator' });
    if (opts.onFormatJson) {
      items.push({
        id: 'fmt-json',
        label: t('df.kv_fmt_toggle'),
        icon: 'ic_code_json',
        action: opts.onFormatJson,
      });
    }
    if (opts.onMinifyJson) {
      items.push({
        id: 'min-json',
        label: t('tp.minify'),
        icon: 'ic_code_json',
        action: opts.onMinifyJson,
      });
    }
    if (opts.onResetRaw) {
      items.push({
        id: 'reset-raw',
        label: t('df.kv_reset_raw'),
        icon: 'ic_action_raw',
        action: opts.onResetRaw,
      });
    }
  }

  if (opts.onSwitchTab) {
    items.push({ kind: 'separator' });
    items.push({
      id: 'view-hex',
      label: 'Hex',
      icon: 'ic_editor_binary',
      action: () => opts.onSwitchTab?.('hex'),
    });
  }

  items.push({ kind: 'separator' });
  if (opts.onSave) {
    items.push({
      id: 'save',
      label: t('be.download'),
      icon: 'ic_action_download',
      disabled: !opts.text,
      action: opts.onSave,
    });
  }
  if (opts.hasRawBinary && opts.onSaveRawBinary) {
    items.push({
      id: 'save-raw-bin',
      label: `${t('be.download')} (RAW)`,
      icon: 'ic_editor_binary',
      action: opts.onSaveRawBinary,
    });
  }

  showContextMenu(opts.x, opts.y, items, {
    id: 'bodyMenu',
    testId: 'body-ctx-menu',
    ariaLabel: t('detail.more_tip'),
    restoreFocusTo: opts.restoreFocusTo,
  });
}

export interface JsonNodeMenuOptions {
  x: number;
  y: number;
  key: string | number | null;
  parentPath: string;
  value: QJsonValue;
  onExpandBranch?: () => void;
  onCollapseBranch?: () => void;
  onInspectValue?: (title: string, valueText: string, format: 'auto' | 'json' | 'text') => void;
  restoreFocusTo?: HTMLElement | null;
}

export function openJsonNodeContextMenu(opts: JsonNodeMenuOptions): void {
  const path = opts.key === null ? opts.parentPath || '$' : qjsonPath(opts.parentPath || '$', opts.key);
  const valStr = typeof opts.value === 'string' ? opts.value : stringifyQJson(opts.value, 2);
  const smart = detectSmartDecode(opts.value);
  const isContainer =
    opts.value !== null &&
    typeof opts.value === 'object' &&
    !('__qjsonNum' in opts.value && opts.value.__qjsonNum === true);

  const items: ContextMenuItem[] = [
    {
      id: 'copy-value',
      label: t('common.copy'),
      icon: 'ic_action_copy',
      action: () => copyText(valStr),
    },
    {
      id: 'copy-path',
      label: `JSONPath (${path})`,
      icon: 'ic_action_clipboard',
      action: () => copyText(path),
    },
  ];

  if (opts.key !== null) {
    items.push({
      id: 'copy-key',
      label: `Key (${String(opts.key)})`,
      icon: 'ic_action_copy',
      action: () => copyText(String(opts.key)),
    });
    items.push({
      id: 'copy-kv',
      label: 'Key: Value',
      icon: 'ic_action_clipboard',
      action: () => copyText(`${JSON.stringify(String(opts.key))}: ${stringifyQJson(opts.value, 0)}`),
    });
  }

  if (smart) {
    items.push({ kind: 'separator' });
    items.push({
      id: 'copy-decoded',
      label: `${t('det.copy_decode_tip')} (${smart.label})`,
      icon: 'ic_action_dig',
      action: () => copyText(smart.decoded),
    });
  }

  if (opts.onInspectValue) {
    items.push({ kind: 'separator' });
    items.push({
      id: 'open-kv-overlay',
      label: t('df.kv_expand'),
      icon: 'ic_action_expand',
      action: () => opts.onInspectValue?.(path, valStr, isContainer ? 'json' : 'auto'),
    });
  }

  if (isContainer && (opts.onExpandBranch || opts.onCollapseBranch)) {
    items.push({ kind: 'separator' });
    if (opts.onExpandBranch) {
      items.push({
        id: 'expand-node',
        label: '+',
        icon: 'ic_action_folder_expand_all',
        action: opts.onExpandBranch,
      });
    }
    if (opts.onCollapseBranch) {
      items.push({
        id: 'collapse-node',
        label: '-',
        icon: 'ic_action_folder_collapse_all',
        action: opts.onCollapseBranch,
      });
    }
  }

  showContextMenu(opts.x, opts.y, items, {
    id: 'qdJsonMenu',
    testId: 'json-node-ctx-menu',
    ariaLabel: 'JSON',
    restoreFocusTo: opts.restoreFocusTo,
  });
}
