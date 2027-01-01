// ============================================================
// Imperative Dialog Service (M1-Parity #18 Phase 1)
//
// Replaces native confirm() / prompt() with #cfmDlg and #nameDlg
// mounted by <DialogHost />. Safe for re-entrant calls: opening a
// new dialog settles any pending previous promise with its cancel value.
// ============================================================

export type ConfirmResult = boolean | 'ok' | 'alt' | 'cancel';

export interface ConfirmDialogOptions {
  /** Optional dialog heading */
  title?: string;
  /** Plain text body message */
  text: string;
  /** Primary button label */
  okText?: string;
  /** Cancel button label */
  cancelText?: string;
  /** Optional third button label (switches return value to 'ok' | 'alt' | 'cancel') */
  altText?: string;
  /** Primary button visual variant (default 'danger' when no altText? Caller decides; defaults to 'danger' matching legacy confirm.js) */
  okVariant?: 'primary' | 'danger';
  /** Alt button visual variant (default 'secondary') */
  altVariant?: 'secondary' | 'danger';
  /** Allow dismissing by clicking the backdrop (default true) */
  closeOnBackdrop?: boolean;
  /** Optional data-testid override */
  testId?: string;
}

export interface ConfirmDialogState {
  id: number;
  options: ConfirmDialogOptions;
  hasAlt: boolean;
}

export interface NameDialogOptions {
  /** Dialog heading */
  title: string;
  /** Optional description above the input */
  description?: string;
  /** Optional label for the text input */
  label?: string;
  /** Initial text value */
  initialValue?: string;
  /** Placeholder text */
  placeholder?: string;
  /** Confirm button label */
  okText?: string;
  /** Cancel button label */
  cancelText?: string;
  /** Max length constraint on the input */
  maxLength?: number;
  /** Allow submitting an empty string (default false) */
  allowEmpty?: boolean;
  /** Trim whitespace before validating/resolving (default true) */
  trim?: boolean;
  /** Optional custom validator; return an error message to block submission */
  validate?: (value: string) => string | null | undefined;
  /** Optional data-testid override */
  testId?: string;
}

export interface NameDialogState {
  id: number;
  options: NameDialogOptions;
}

let dialogSeq = 0;

let activeConfirm: {
  state: ConfirmDialogState;
  resolve: (value: ConfirmResult) => void;
  cancelVal: ConfirmResult;
} | null = null;

const confirmListeners = new Set<(state: ConfirmDialogState | null) => void>();

function emitConfirm(): void {
  const s = activeConfirm ? activeConfirm.state : null;
  for (const fn of confirmListeners) fn(s);
}

export function subscribeConfirmDialog(
  listener: (state: ConfirmDialogState | null) => void,
): () => void {
  confirmListeners.add(listener);
  listener(activeConfirm ? activeConfirm.state : null);
  return () => {
    confirmListeners.delete(listener);
  };
}

export function settleConfirmDialog(value: ConfirmResult): void {
  if (!activeConfirm) return;
  const { resolve } = activeConfirm;
  activeConfirm = null;
  emitConfirm();
  resolve(value);
}

/**
 * Open the global confirmation dialog (#cfmDlg).
 * - Without `altText`: resolves `true` (OK) or `false` (Cancel/Esc/Backdrop).
 * - With `altText`: resolves `'ok' | 'alt' | 'cancel'`.
 */
export function confirmDialog(
  options: ConfirmDialogOptions & { altText: string },
): Promise<'ok' | 'alt' | 'cancel'>;
export function confirmDialog(
  options: ConfirmDialogOptions & { altText?: undefined },
): Promise<boolean>;
export function confirmDialog(options: ConfirmDialogOptions): Promise<ConfirmResult>;
export function confirmDialog(options: ConfirmDialogOptions): Promise<ConfirmResult> {
  if (activeConfirm) {
    const prev = activeConfirm;
    activeConfirm = null;
    prev.resolve(prev.cancelVal);
  }
  const hasAlt = typeof options.altText === 'string' && options.altText.trim().length > 0;
  const cancelVal: ConfirmResult = hasAlt ? 'cancel' : false;
  const state: ConfirmDialogState = {
    id: ++dialogSeq,
    options,
    hasAlt,
  };
  return new Promise<ConfirmResult>((resolve) => {
    activeConfirm = { state, resolve, cancelVal };
    emitConfirm();
  });
}

let activeName: {
  state: NameDialogState;
  resolve: (value: string | null) => void;
} | null = null;

const nameListeners = new Set<(state: NameDialogState | null) => void>();

function emitName(): void {
  const s = activeName ? activeName.state : null;
  for (const fn of nameListeners) fn(s);
}

export function subscribeNameDialog(
  listener: (state: NameDialogState | null) => void,
): () => void {
  nameListeners.add(listener);
  listener(activeName ? activeName.state : null);
  return () => {
    nameListeners.delete(listener);
  };
}

export function settleNameDialog(value: string | null): void {
  if (!activeName) return;
  const { resolve } = activeName;
  activeName = null;
  emitName();
  resolve(value);
}

/**
 * Open the global name/input dialog (#nameDlg).
 * Resolves with the validated string (trimmed by default) or `null` if cancelled.
 */
export function nameDialog(options: NameDialogOptions): Promise<string | null> {
  if (activeName) {
    const prev = activeName;
    activeName = null;
    prev.resolve(null);
  }
  const state: NameDialogState = {
    id: ++dialogSeq,
    options,
  };
  return new Promise<string | null>((resolve) => {
    activeName = { state, resolve };
    emitName();
  });
}
