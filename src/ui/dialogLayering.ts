/**
 * Shared modal-stacking layer check and editable-control visibility guard for capture-phase keyboard handlers.
 *
 * `hasHigherVisibleDialog` returns `true` only when a genuinely visible, connected `[role="dialog"]`
 * exists strictly above `selfDialog` in DOM stacking order (preventing double-modal keyboard deadlocks
 * when focus remains in an underlying dialog, while ignoring stale focus inside hidden or detached dialogs).
 */

const CONTENTEDITABLE_SELECTOR =
  '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable="false"]';

function safeClosest(el: unknown, selector: string): unknown {
  if (el === null || el === undefined || typeof el !== 'object') {
    return null;
  }
  try {
    const fn = (el as { readonly closest?: unknown }).closest;
    if (typeof fn !== 'function') {
      return null;
    }
    return (fn as (sel: string) => unknown).call(el, selector) ?? null;
  } catch {
    return null;
  }
}

function safeGetAttribute(el: unknown, name: string): string | null {
  if (el === null || el === undefined || typeof el !== 'object') {
    return null;
  }
  try {
    const fn = (el as { readonly getAttribute?: unknown }).getAttribute;
    if (typeof fn !== 'function') {
      return null;
    }
    const val = (fn as (attr: string) => unknown).call(el, name);
    return typeof val === 'string' ? val : null;
  } catch {
    return null;
  }
}

function getNextParentSafe(node: unknown): unknown {
  if (node === null || node === undefined || typeof node !== 'object') {
    return null;
  }
  const candidate = node as {
    readonly parentElement?: unknown;
    readonly parentNode?: unknown;
  };
  try {
    const parentEl = candidate.parentElement;
    if (parentEl !== undefined && parentEl !== null && typeof parentEl === 'object') {
      return parentEl;
    }
  } catch {
    // Fall through to parentNode on hostile stubs.
  }
  try {
    const parentNode = candidate.parentNode;
    if (parentNode !== undefined && parentNode !== null && typeof parentNode === 'object') {
      return parentNode;
    }
  } catch {
    // Ignore restricted/throwing parentNode getter.
  }
  return null;
}

function isNonElementNodeSafe(node: unknown): boolean {
  if (node === null || node === undefined || typeof node !== 'object') {
    return true;
  }
  if (typeof document !== 'undefined' && document !== null && node === document) {
    return true;
  }
  try {
    const nodeType = (node as { readonly nodeType?: unknown }).nodeType;
    if (typeof nodeType === 'number') {
      return nodeType !== 1;
    }
  } catch {
    // Fall through to duck-typed element detection.
  }
  // Treat duck-typed Text/non-Element stubs (missing both tagName and closest, but carrying a parent)
  // as non-Element so we resolve their nearest enclosing Element before inspecting visibility/editability.
  let hasTagName = false;
  try {
    hasTagName = typeof (node as { readonly tagName?: unknown }).tagName === 'string';
  } catch {
    // Hostile throwing tagName getter on an Element stub -> treat as Element.
    return false;
  }
  let hasClosest = false;
  try {
    hasClosest = typeof (node as { readonly closest?: unknown }).closest === 'function';
  } catch {
    return false;
  }
  let hasGetAttribute = false;
  try {
    hasGetAttribute =
      typeof (node as { readonly getAttribute?: unknown }).getAttribute === 'function';
  } catch {
    return false;
  }
  let hasHidden = false;
  try {
    const rawHidden = (node as { readonly hidden?: unknown }).hidden;
    hasHidden = typeof rawHidden === 'boolean' || typeof rawHidden === 'string';
  } catch {
    return false;
  }
  if (!hasTagName && !hasClosest && !hasGetAttribute && !hasHidden) {
    return getNextParentSafe(node) !== null;
  }
  return false;
}

function resolveNearestElementSafe(node: unknown): unknown {
  let cur: unknown = node;
  let hops = 0;
  const seen = new Set<unknown>();
  while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 32) {
    if (seen.has(cur)) {
      return null;
    }
    seen.add(cur);
    if (!isNonElementNodeSafe(cur)) {
      return cur;
    }
    cur = getNextParentSafe(cur);
    hops += 1;
  }
  return null;
}

function isDialogElementVisible(dlg: unknown): boolean {
  if (dlg === null || dlg === undefined || typeof dlg !== 'object') {
    return false;
  }
  let cur: unknown = dlg;
  let hops = 0;
  const seen = new Set<unknown>();
  while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 64) {
    if (seen.has(cur)) {
      break;
    }
    seen.add(cur);
    if (cur !== dlg && isNonElementNodeSafe(cur)) {
      break;
    }
    const candidate = cur as {
      readonly isConnected?: unknown;
      readonly hidden?: unknown;
    };
    try {
      if (candidate.isConnected === false) {
        return false;
      }
    } catch {
      // Ignore restricted/throwing isConnected getter on stubs.
    }
    try {
      if (
        candidate.hidden === true ||
        (typeof candidate.hidden === 'string' && candidate.hidden.length > 0)
      ) {
        return false;
      }
    } catch {
      // Ignore restricted/throwing hidden getter on stubs.
    }
    if (safeGetAttribute(cur, 'hidden') !== null) {
      return false;
    }
    if (safeClosest(cur, '[hidden]') != null) {
      return false;
    }
    cur = getNextParentSafe(cur);
    hops += 1;
  }
  return true;
}

export function isVisibleConnectedEditable(target: unknown): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  if (typeof document !== 'undefined' && document !== null && target === document) {
    return false;
  }

  let cur: unknown = target;
  let firstElement: unknown = null;
  let targetContentEditable = false;
  let resolvedEditable: boolean | null = null;
  let hops = 0;
  const seen = new Set<unknown>();
  while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 32) {
    if (seen.has(cur)) {
      break;
    }
    seen.add(cur);
    if (isNonElementNodeSafe(cur)) {
      if (cur === target) {
        try {
          if ((cur as { readonly isContentEditable?: unknown }).isContentEditable === true) {
            targetContentEditable = true;
          }
        } catch {
          // Ignore throwing isContentEditable getter.
        }
      }
      cur = getNextParentSafe(cur);
      hops += 1;
      continue;
    }
    if (firstElement === null) {
      firstElement = cur;
    }
    try {
      const rawTag = (cur as { readonly tagName?: unknown }).tagName;
      const tag = typeof rawTag === 'string' ? rawTag.trim().toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        resolvedEditable = true;
        break;
      }
    } catch {
      // Continue checking contenteditable independently on hostile stubs.
    }
    const ceAttr = safeGetAttribute(cur, 'contenteditable');
    if (ceAttr !== null) {
      const norm = ceAttr.trim().toLowerCase();
      if (norm === '' || norm === 'true' || norm === 'plaintext-only') {
        resolvedEditable = true;
        break;
      }
      if (norm === 'false') {
        resolvedEditable = false;
        break;
      }
    }
    try {
      if ((cur as { readonly isContentEditable?: unknown }).isContentEditable === true) {
        resolvedEditable = true;
        break;
      }
    } catch {
      // Ignore throwing isContentEditable getter.
    }
    cur = getNextParentSafe(cur);
    hops += 1;
  }

  if (resolvedEditable === null && firstElement !== null) {
    const nearestCe = safeClosest(firstElement, CONTENTEDITABLE_SELECTOR);
    if (nearestCe !== null && nearestCe !== undefined) {
      const nearestAttr = safeGetAttribute(nearestCe, 'contenteditable');
      if (nearestAttr !== null) {
        const norm = nearestAttr.trim().toLowerCase();
        resolvedEditable = norm === '' || norm === 'true' || norm === 'plaintext-only';
      } else {
        try {
          resolvedEditable =
            (nearestCe as { readonly isContentEditable?: unknown }).isContentEditable === true;
        } catch {
          resolvedEditable = false;
        }
      }
    }
  }

  const isEditable = resolvedEditable !== null ? resolvedEditable : targetContentEditable;
  if (!isEditable) {
    return false;
  }

  try {
    if ((target as { readonly isConnected?: unknown }).isConnected === false) {
      return false;
    }
  } catch {
    // Ignore restricted/throwing isConnected getter on stubs.
  }

  const inspectNode = firstElement ?? target;
  if (typeof document !== 'undefined' && document !== null && inspectNode === document) {
    return false;
  }
  if (safeClosest(inspectNode, '[hidden]') != null) {
    return false;
  }

  let visCur: unknown = inspectNode;
  let visHops = 0;
  const visSeen = new Set<unknown>();
  while (visCur !== null && visCur !== undefined && typeof visCur === 'object' && visHops < 32) {
    if (visSeen.has(visCur)) {
      break;
    }
    visSeen.add(visCur);
    if (visCur !== inspectNode && isNonElementNodeSafe(visCur)) {
      // Stop before Document / DocumentFragment so Document.hidden (Page Visibility API) is never misread.
      break;
    }
    const nodeObj = visCur as {
      readonly isConnected?: unknown;
      readonly hidden?: unknown;
    };
    try {
      if (nodeObj.isConnected === false) {
        return false;
      }
    } catch {
      // Ignore restricted/throwing isConnected getter on stubs.
    }
    try {
      if (
        nodeObj.hidden === true ||
        (typeof nodeObj.hidden === 'string' && nodeObj.hidden.length > 0)
      ) {
        return false;
      }
    } catch {
      // Ignore restricted/throwing hidden getter on stubs.
    }
    if (safeGetAttribute(visCur, 'hidden') !== null) {
      return false;
    }
    visCur = getNextParentSafe(visCur);
    visHops += 1;
  }
  return true;
}

function safeQueryDialogs(root: unknown): ArrayLike<unknown> | null {
  if (root === null || root === undefined || typeof root !== 'object') {
    return null;
  }
  try {
    const qsa = (root as { readonly querySelectorAll?: unknown }).querySelectorAll;
    if (typeof qsa !== 'function') {
      return null;
    }
    const dialogs = (qsa as (sel: string) => unknown).call(root, '[role="dialog"]');
    if (dialogs === null || dialogs === undefined || typeof dialogs !== 'object') {
      return null;
    }
    return dialogs as ArrayLike<unknown>;
  } catch {
    return null;
  }
}

const MAX_DIALOG_COLLECTION_SCAN = 1024;

function safeCollectionLength(collection: ArrayLike<unknown>): number {
  try {
    const len = collection.length;
    return typeof len === 'number' && Number.isFinite(len) && len > 0
      ? Math.min(Math.floor(len), MAX_DIALOG_COLLECTION_SCAN)
      : 0;
  } catch {
    return 0;
  }
}

function safeCollectionItem(collection: ArrayLike<unknown>, index: number): unknown {
  try {
    return collection[index];
  } catch {
    return undefined;
  }
}

function hasVisibleDialogAfterSelf(
  root: ParentNode | null | undefined,
  selfDialog: HTMLElement | null | undefined,
): boolean {
  if (selfDialog === null || selfDialog === undefined) {
    return false;
  }
  const dialogs = safeQueryDialogs(root);
  if (dialogs === null) {
    return false;
  }
  const len = safeCollectionLength(dialogs);
  let seenSelf = false;
  for (let i = 0; i < len; i += 1) {
    const dlg = safeCollectionItem(dialogs, i);
    if (dlg === null || dlg === undefined || typeof dlg !== 'object') {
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
  root: ParentNode | null | undefined,
  selfDialog: HTMLElement | null | undefined,
  otherDialog: unknown,
): boolean | null {
  if (
    selfDialog === null ||
    selfDialog === undefined ||
    otherDialog === null ||
    otherDialog === undefined
  ) {
    return null;
  }
  const dialogs = safeQueryDialogs(root);
  if (dialogs === null) {
    return null;
  }
  const len = safeCollectionLength(dialogs);
  let seenSelf = false;
  let seenOther = false;
  for (let i = 0; i < len; i += 1) {
    const dlg = safeCollectionItem(dialogs, i);
    if (dlg === null || dlg === undefined || typeof dlg !== 'object') {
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
  selfDialog: HTMLElement | null | undefined,
  container: ParentNode | null | undefined,
): boolean {
  if (selfDialog === null || selfDialog === undefined || typeof selfDialog !== 'object') {
    return false;
  }
  if (container !== null && container !== undefined && hasVisibleDialogAfterSelf(container, selfDialog)) {
    return true;
  }
  const hasDoc = typeof document !== 'undefined' && document !== null;
  if (hasDoc && hasVisibleDialogAfterSelf(document, selfDialog)) {
    return true;
  }
  let active: unknown = null;
  if (hasDoc) {
    try {
      active = document.activeElement ?? null;
    } catch {
      active = null;
    }
  }
  if (active !== null && active !== undefined && typeof active === 'object') {
    const activeEl = isNonElementNodeSafe(active) ? resolveNearestElementSafe(active) : active;
    const activeDialog = safeClosest(activeEl, '[role="dialog"]');
    if (
      activeDialog !== null &&
      activeDialog !== undefined &&
      activeDialog !== selfDialog &&
      isDialogElementVisible(activeDialog)
    ) {
      let cmpPos: number | null = null;
      try {
        const cmpFn = (selfDialog as { readonly compareDocumentPosition?: unknown })
          .compareDocumentPosition;
        if (typeof cmpFn === 'function') {
          const rawPos = (cmpFn as (other: unknown) => unknown).call(selfDialog, activeDialog);
          if (typeof rawPos === 'number' && Number.isFinite(rawPos)) {
            cmpPos = rawPos;
          }
        }
      } catch {
        cmpPos = null;
      }
      if (cmpPos !== null && (cmpPos & 1) === 0) {
        if ((cmpPos & 2) !== 0) {
          return false;
        }
        if ((cmpPos & 4) !== 0) {
          return true;
        }
      }
      const order =
        (container !== null && container !== undefined
          ? isOtherDialogStrictlyAfterSelf(container, selfDialog, activeDialog)
          : null) ??
        (hasDoc ? isOtherDialogStrictlyAfterSelf(document, selfDialog, activeDialog) : null);
      if (order === false) {
        return false;
      }
      return true;
    }
  }
  return false;
}
