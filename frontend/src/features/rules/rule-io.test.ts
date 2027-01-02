import { describe, expect, it, vi } from 'vitest';
import {
  serializeRulesJson,
  parseRulesJson,
  extractImportedPayload,
  sanitizeExportFilename,
  isImportShortcut,
  isExportShortcut,
  bindRuleIoShortcuts,
} from './rule-io';

describe('rule-io serialization & parsing', () => {
  it('serializes JSON with pretty indentation', () => {
    expect(serializeRulesJson({ version: 1, rules: [] })).toBe('{\n  "version": 1,\n  "rules": []\n}');
  });

  it('parses valid JSON and rejects invalid JSON with i18n key', () => {
    expect(parseRulesJson('{"rules":[{"id":"1"}]}')).toEqual({
      ok: true,
      data: { rules: [{ id: '1' }] },
      errKey: '',
    });
    const bad = parseRulesJson('{bad');
    expect(bad.ok).toBe(false);
    expect(bad.errKey).toBe('rl.invalid_json_file');
  });

  it('extracts rules/folders from object or raw array payloads', () => {
    expect(extractImportedPayload([{ id: '1' }])).toEqual({
      ok: true,
      rules: [{ id: '1' }],
      folders: [],
      mutexFolders: [],
      meta: {},
    });
    expect(
      extractImportedPayload({
        rules: [{ id: '2' }],
        folders: ['api'],
        mutexFolders: ['api'],
        version: 2,
      }),
    ).toEqual({
      ok: true,
      rules: [{ id: '2' }],
      folders: ['api'],
      mutexFolders: ['api'],
      meta: { version: 2 },
    });
    expect(extractImportedPayload({ rules: [{ id: '3' }] }, 'items').ok).toBe(false);
    expect(extractImportedPayload('nope').ok).toBe(false);
  });

  it('sanitizes export filenames and ensures .json suffix', () => {
    expect(sanitizeExportFilename('my:rules/2027*')).toBe('my_rules_2027_.json');
    expect(sanitizeExportFilename('backup.json')).toBe('backup.json');
    expect(sanitizeExportFilename('   ', 'fallback')).toBe('fallback.json');
  });
});

describe('rule-io keyboard shortcuts', () => {
  it('matches Ctrl+I / Cmd+I without Shift/Alt', () => {
    expect(isImportShortcut({ key: 'i', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })).toBe(true);
    expect(isImportShortcut({ key: 'I', ctrlKey: false, metaKey: true, shiftKey: false, altKey: false })).toBe(true);
    expect(isImportShortcut({ key: 'i', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false })).toBe(false);
    expect(isImportShortcut({ key: 'i', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false })).toBe(false);
  });

  it('matches Ctrl+Shift+E / Cmd+Shift+E without Alt', () => {
    expect(isExportShortcut({ key: 'e', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false })).toBe(true);
    expect(isExportShortcut({ key: 'E', ctrlKey: false, metaKey: true, shiftKey: true, altKey: false })).toBe(true);
    expect(isExportShortcut({ key: 'e', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })).toBe(false);
    expect(isExportShortcut({ key: 'e', ctrlKey: true, metaKey: false, shiftKey: true, altKey: true })).toBe(false);
  });

  it('dispatches shortcuts on target element and skips editable fields', () => {
    const onImport = vi.fn();
    const onExport = vi.fn();
    const listeners: Record<string, (e: KeyboardEvent) => void> = {};
    const target = {
      addEventListener: (ev: string, fn: (e: KeyboardEvent) => void) => {
        listeners[ev] = fn;
      },
      removeEventListener: (ev: string) => {
        delete listeners[ev];
      },
    };
    const detach = bindRuleIoShortcuts(target as unknown as EventTarget, { onImport, onExport });
    const prevent = vi.fn();
    listeners.keydown({
      key: 'i',
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      target: { tagName: 'DIV', isContentEditable: false },
      preventDefault: prevent,
    } as unknown as KeyboardEvent);
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(prevent).toHaveBeenCalledTimes(1);

    listeners.keydown({
      key: 'e',
      ctrlKey: true,
      metaKey: false,
      shiftKey: true,
      altKey: false,
      target: { tagName: 'INPUT', isContentEditable: false },
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(onExport).toHaveBeenCalledTimes(0);

    listeners.keydown({
      key: 'e',
      ctrlKey: false,
      metaKey: true,
      shiftKey: true,
      altKey: false,
      target: { tagName: 'DIV', isContentEditable: false },
      preventDefault: prevent,
    } as unknown as KeyboardEvent);
    expect(onExport).toHaveBeenCalledTimes(1);

    detach();
    expect(listeners.keydown).toBeUndefined();
  });
});
