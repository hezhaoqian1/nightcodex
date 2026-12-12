/**
 * Shared modal-stacking layer check and editable-control visibility guard for capture-phase keyboard handlers.
 *
 * `hasHigherVisibleDialog` returns `true` only when a genuinely visible, connected `[role="dialog"]`
 * exists strictly above `selfDialog` in DOM stacking order (preventing double-modal keyboard deadlocks
 * when focus remains in an underlying dialog, while ignoring stale focus inside hidden or detached dialogs).
 */

function isDialogElementVisible(dlg: HTMLElement): boolean {
  if (dlg.isConnected === false) {
    return false;
  }
  const hiddenAncestor = typeof dlg.closest === 'function' ? dlg.closest('[hidden]') : null;
  return !dlg.hidden && hiddenAncestor === null;
}

export function isVisibleConnectedEditable(target: unknown): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  const el = target as {
    readonly tagName?: unknown;
    readonly isContentEditable?: unknown;
    readonly hidden?: unknown;
    readonly isConnected?: unknown;
    readonly closest?: (selector: string) => unknown;
  };
  let isEditable = false;
  try {
    if (el.isContentEditable === true) {
      isEditable = true;
    }
  } catch {
    // Continue checking tagName independently on hostile stubs.
  }
  if (!isEditable) {
    try {
      const tag = typeof el.tagName === 'string' ? el.tagName.trim().toUpperCase() : '';
      isEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    } catch {
      return false;
    }
  }
  if (!isEditable) {
    return false;
  }
  try {
    if (el.isConnected === false) {
      return false;
    }
  } catch {
    // Ignore restricted/throwing isConnected getter on stubs.
  }
  try {
    if (el.hidden === true) {
      return false;
    }
  } catch {
    // Ignore restricted/throwing hidden getter on stubs.
  }
  try {
    if (typeof el.closest === 'function' && el.closest('[hidden]') != null) {
      return false;
    }
  } catch {
    // Ignore restricted/throwing closest() on stubs.
  }
  return true;
}

function hasVisibleDialogAfterSelf(root: ParentNode, selfDialog: HTMLElement): boolean {
  if (typeof root.querySelectorAll !== 'function') {
    return false;
  }
  const dialogs = root.querySelectorAll('[role="dialog"]');
  let seenSelf = false;
  for (let i = 0; i < dialogs.length; i += 1) {
    const dlg = dialogs[i] as HTMLElement | undefined;
    if (!dlg) {
      continue;
    }
    if (dlg === selfDialog) {
      seenSelf = true;
      continue;
    }
    if (!seenSelf) {
      continue;
    }
    if (isDialogElementVisible(dlg)) {
      return true;
    }
  }
  return false;
}

function isOtherDialogStrictlyAfterSelf(
  root: ParentNode,
  selfDialog: HTMLElement,
  otherDialog: HTMLElement,
): boolean | null {
  if (typeof root.querySelectorAll !== 'function') {
    return null;
  }
  const dialogs = root.querySelectorAll('[role="dialog"]');
  let seenSelf = false;
  let seenOther = false;
  for (let i = 0; i < dialogs.length; i += 1) {
    const dlg = dialogs[i] as HTMLElement | undefined;
    if (!dlg) {
      continue;
    }
    if (dlg === selfDialog) {
      if (seenOther) {
        return false;
      }
      seenSelf = true;
      continue;
    }
    if (dlg === otherDialog) {
      if (seenSelf) {
        return true;
      }
      seenOther = true;
    }
  }
  return null;
}

export function hasHigherVisibleDialog(
  selfDialog: HTMLElement,
  container: ParentNode,
): boolean {
  if (hasVisibleDialogAfterSelf(container, selfDialog)) {
    return true;
  }
  if (typeof document !== 'undefined' && hasVisibleDialogAfterSelf(document, selfDialog)) {
    return true;
  }
  const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
  if (active !== null && typeof (active as Element).closest === 'function') {
    const activeDialog = (active as Element).closest('[role="dialog"]') as HTMLElement | null;
    if (activeDialog !== null && activeDialog !== selfDialog && isDialogElementVisible(activeDialog)) {
      if (typeof selfDialog.compareDocumentPosition === 'function') {
        const pos = selfDialog.compareDocumentPosition(activeDialog);
        if ((pos & 1) === 0) {
          if ((pos & 2) !== 0) {
            return false;
          }
          if ((pos & 4) !== 0) {
            return true;
          }
        }
      }
      const order =
        isOtherDialogStrictlyAfterSelf(container, selfDialog, activeDialog) ??
        (typeof document !== 'undefined'
          ? isOtherDialogStrictlyAfterSelf(document, selfDialog, activeDialog)
          : null);
      if (order === false) {
        return false;
      }
      return true;
    }
  }
  return false;
}
