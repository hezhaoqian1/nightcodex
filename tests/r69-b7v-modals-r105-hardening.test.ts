/**
 * R69-B7V Regression, Hardening & 60fps Perf Suite (RED-FIRST)
 *
 * Closes `@mon-core [R105-4][P1]` AND `R105` 5-dim audit `[P1-2]`, `[P2-1]`, `[P2-3]`
 * across:
 * - `src/ui/chronicleModal.ts`
 * - `src/ui/altarOfferModal.ts`
 * - `src/ui/pactReplaceModal.ts`
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import type { MetaChronicleSummary } from '../src/save/chronicle';
import { mountAltarOfferModal, type AltarOfferModalView } from '../src/ui/altarOfferModal';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
  type PactReplaceSlotOption,
} from '../src/ui/pactReplaceModal';
import type { UnitView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(import.meta.dirname, '..');

// =============================================================================
// Instrumented Headless DOM Harness (Tracks DOM Writes vs Read/Recalc Timeline)
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface TimelineEvent {
  readonly kind: 'write' | 'getComputedStyle' | 'querySelectorAll';
  readonly detail: string;
}

interface FakeDomOptions {
  readonly enableDocQuerySelectorAll?: boolean;
  readonly throwingBody?: boolean;
  readonly throwingDocumentElement?: boolean;
  readonly defaultComputedPosition?: string;
}

class FakeElement {
  public nodeType = 1;
  public readonly tagName: string;
  public id = '';
  public className = '';
  public disabled = false;
  public readOnly = false;
  public rows = 0;
  public placeholder = '';
  public title = '';
  public type = '';
  public tabIndex = 0;
  public isContentEditable = false;
  public isConnected = true;
  public parentNode: FakeElement | FakeDocument | null = null;
  public parentElement: FakeElement | null = null;
  public style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: Array<{
    readonly type: string;
    readonly listener: (ev: unknown) => void;
  }> = [];
  public focusCount = 0;
  public blurCount = 0;
  private _hidden = false;
  private _textContent = '';
  private _value = '';
  private _width = 0;
  private _height = 0;
  private readonly ownerDoc: FakeDocument;

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) {
        if (token) this.classList.toggle(token, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) {
        if (token) this.classList.toggle(token, false);
      }
    },
    contains: (token: string): boolean =>
      this.className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) {
        this.ownerDoc.recordEvent('write', `classList.add(${token})`);
        list.push(token);
      }
      if (!want && has) {
        this.ownerDoc.recordEvent('write', `classList.remove(${token})`);
        list.splice(list.indexOf(token), 1);
      }
      this.className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string, ownerDoc: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this.ownerDoc.recordEvent('write', `${this.tagName}.hidden=${String(Boolean(val))}`);
    this._hidden = Boolean(val);
  }

  public get value(): string {
    return this._value;
  }

  public set value(val: string) {
    this.ownerDoc.recordEvent('write', `${this.tagName}.value`);
    this._value = String(val);
  }

  public get width(): number {
    return this._width;
  }

  public set width(val: number) {
    this.ownerDoc.recordEvent('write', `${this.tagName}.width=${String(val)}`);
    this._width = val;
  }

  public get height(): number {
    return this._height;
  }

  public set height(val: number) {
    this.ownerDoc.recordEvent('write', `${this.tagName}.height=${String(val)}`);
    this._height = val;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.ownerDoc.recordEvent('write', `${this.tagName}.textContent`);
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.setConnectedRecursive(false);
    }
    this.children.length = 0;
  }

  private setConnectedRecursive(connected: boolean): void {
    this.isConnected = connected;
    for (const c of this.children) {
      c.setConnectedRecursive(connected);
    }
  }

  public appendChild<T extends FakeElement>(child: T): T {
    this.ownerDoc.recordEvent('write', `${this.tagName}.appendChild(${child.tagName})`);
    if (child.parentNode instanceof FakeElement) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.parentElement = this;
    child.setConnectedRecursive(this.isConnected);
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    this.ownerDoc.recordEvent('write', `${this.tagName}.removeChild(${child.tagName})`);
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      child.setConnectedRecursive(false);
      if (this.ownerDoc.rawActiveElement === child) {
        this.ownerDoc.rawActiveElement = null;
      }
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.ownerDoc.recordEvent('write', `${this.tagName}.replaceChildren(${nodes.length})`);
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.setConnectedRecursive(false);
    }
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    this.ownerDoc.recordEvent('write', `${this.tagName}.remove()`);
    if (this.parentNode instanceof FakeElement) {
      this.parentNode.removeChild(this);
    } else {
      this.parentNode = null;
      this.parentElement = null;
      this.setConnectedRecursive(false);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | FakeDocument | null = this;
    let depth = 0;
    while (cur instanceof FakeElement && depth < 64) {
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') {
        return cur;
      }
      if (selector === '[hidden]' && (cur._hidden || cur.attributes.has('hidden'))) {
        return cur;
      }
      if (
        selector === 'button[data-slot-index]' &&
        cur.tagName === 'BUTTON' &&
        cur.dataset.slotIndex !== undefined
      ) {
        return cur;
      }
      cur = cur.parentNode;
      depth += 1;
    }
    return null;
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    for (let i = this.listeners.length - 1; i >= 0; i -= 1) {
      if (this.listeners[i]!.type === type && this.listeners[i]!.listener === listener) {
        this.listeners.splice(i, 1);
      }
    }
  }

  public focus(): void {
    this.focusCount += 1;
    this.ownerDoc.rawActiveElement = this;
  }

  public blur(): void {
    this.blurCount += 1;
    if (this.ownerDoc.rawActiveElement === this) {
      this.ownerDoc.rawActiveElement = null;
    }
  }

  public select(): void {}

  public getContext(): null {
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    this.ownerDoc.recordEvent('querySelectorAll', `${this.tagName}.qsa(${selector})`);
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.getAttribute('role') === 'dialog');
    }
    return [];
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
  }
}

class FakeDocument {
  public readonly nodeType = 9;
  public rawActiveElement: unknown = null;
  public rawBody: FakeElement;
  public rawDocumentElement: FakeElement;
  public timeline: TimelineEvent[] = [];
  public trackingTimeline = false;
  public querySelectorAll?: (selector: string) => FakeElement[];

  constructor(options?: FakeDomOptions) {
    this.rawDocumentElement = new FakeElement('html', this);
    this.rawDocumentElement.parentElement = null;
    this.rawDocumentElement.parentNode = this;
    this.rawBody = new FakeElement('body', this);
    this.rawDocumentElement.appendChild(this.rawBody);

    Object.defineProperty(this, 'activeElement', {
      configurable: true,
      get: () => this.rawActiveElement,
      set: (v: unknown) => {
        this.rawActiveElement = v;
      },
    });

    if (options?.throwingBody) {
      Object.defineProperty(this, 'body', {
        configurable: true,
        get() {
          throw new Error('Restricted document.body getter');
        },
      });
    } else {
      Object.defineProperty(this, 'body', {
        configurable: true,
        get: () => this.rawBody,
        set: (v: FakeElement) => {
          this.rawBody = v;
        },
      });
    }

    if (options?.throwingDocumentElement) {
      Object.defineProperty(this, 'documentElement', {
        configurable: true,
        get() {
          throw new Error('Restricted document.documentElement getter');
        },
      });
    } else {
      Object.defineProperty(this, 'documentElement', {
        configurable: true,
        get: () => this.rawDocumentElement,
        set: (v: FakeElement) => {
          this.rawDocumentElement = v;
        },
      });
    }

    if (options?.enableDocQuerySelectorAll) {
      this.querySelectorAll = (selector: string): FakeElement[] => {
        this.recordEvent('querySelectorAll', `document.qsa(${selector})`);
        return this.rawBody.findAll((el) =>
          selector === '[role="dialog"]' ? el.getAttribute('role') === 'dialog' : false,
        );
      };
    }
  }

  public recordEvent(kind: TimelineEvent['kind'], detail: string): void {
    if (this.trackingTimeline) {
      this.timeline.push({ kind, detail });
    }
  }

  public resetTimeline(track = true): void {
    this.timeline = [];
    this.trackingTimeline = track;
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
}

const DOM_KEYS = ['document', 'window', 'Node', 'Element', 'HTMLElement'] as const;

interface KeyDispatchResult {
  readonly defaultPrevented: boolean;
  readonly propagationStopped: boolean;
  readonly immediatePropagationStopped: boolean;
}

interface InstalledDom {
  readonly doc: FakeDocument;
  readonly body: FakeElement;
  readonly host: FakeElement;
  readonly computedStyles: WeakMap<object, Partial<CSSStyleDeclaration>>;
  readonly windowListeners: WindowListenerEntry[];
  readonly getComputedStyleSpy: ReturnType<typeof vi.fn>;
  dispatchWindowKeyDown(init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly altKey?: boolean;
    readonly metaKey?: boolean;
    readonly repeat?: boolean;
    readonly isComposing?: boolean;
    readonly target?: EventTarget | null;
  }): KeyDispatchResult;
  restore(): void;
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

function installFakeDom(options?: FakeDomOptions): InstalledDom {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const computedStyles = new WeakMap<object, Partial<CSSStyleDeclaration>>();
  const doc = new FakeDocument(options);
  const host = doc.createElement('div');
  host.id = 'nc-r69-b7v-host';
  doc.rawBody.appendChild(host);

  const windowListeners: WindowListenerEntry[] = [];
  const getComputedStyleSpy = vi.fn((el: unknown): Partial<CSSStyleDeclaration> => {
    doc.recordEvent(
      'getComputedStyle',
      el instanceof FakeElement ? `${el.tagName}.${el.className}` : String(el),
    );
    if (!(el instanceof FakeElement) || el.nodeType !== 1) {
      throw new TypeError(
        "Failed to execute 'getComputedStyle' on 'Window': parameter 1 is not of type 'Element'.",
      );
    }
    const over = computedStyles.get(el);
    const out: Record<string, string> = {
      display: over?.display ?? (el.style.display || 'block'),
      visibility: over?.visibility ?? (el.style.visibility || 'visible'),
      zIndex: over?.zIndex ?? (el.style.zIndex || 'auto'),
    };
    const pos = over?.position ?? el.style.position ?? options?.defaultComputedPosition;
    if (pos !== undefined) {
      out.position = pos;
    }
    return out as Partial<CSSStyleDeclaration>;
  });

  const winObj: Record<string, unknown> = {
    devicePixelRatio: 1,
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      opts?: boolean | { readonly capture?: boolean },
    ): void {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      windowListeners.push({ type, listener, capture });
    },
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      opts?: boolean | { readonly capture?: boolean },
    ): void {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      for (let i = windowListeners.length - 1; i >= 0; i -= 1) {
        const entry = windowListeners[i]!;
        if (entry.type === type && entry.listener === listener && entry.capture === capture) {
          windowListeners.splice(i, 1);
        }
      }
    },
    getComputedStyle: getComputedStyleSpy,
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });

  const installed: InstalledDom = {
    doc,
    body: doc.rawBody,
    host,
    computedStyles,
    windowListeners,
    getComputedStyleSpy,
    dispatchWindowKeyDown(init) {
      let defaultPrevented = false;
      let propagationStopped = false;
      let immediatePropagationStopped = false;
      const ev = {
        key: init.key,
        code: init.code ?? init.key,
        shiftKey: Boolean(init.shiftKey),
        ctrlKey: Boolean(init.ctrlKey),
        altKey: Boolean(init.altKey),
        metaKey: Boolean(init.metaKey),
        repeat: Boolean(init.repeat),
        isComposing: Boolean(init.isComposing),
        target: init.target !== undefined ? init.target : (doc.rawActiveElement ?? doc.rawBody),
        get defaultPrevented(): boolean {
          return defaultPrevented;
        },
        preventDefault(): void {
          defaultPrevented = true;
        },
        stopPropagation(): void {
          propagationStopped = true;
        },
        stopImmediatePropagation(): void {
          immediatePropagationStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type !== 'keydown') continue;
        entry.listener(ev);
        if (immediatePropagationStopped) break;
      }
      return { defaultPrevented, propagationStopped, immediatePropagationStopped };
    },
    restore(): void {
      for (const key of DOM_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };

  activeDom = installed;
  return installed;
}

function assertNoComputedStyleAfterFirstWrite(timeline: readonly TimelineEvent[], label: string): void {
  const firstWriteIdx = timeline.findIndex((e) => e.kind === 'write');
  if (firstWriteIdx === -1) {
    return;
  }
  const postWriteComputed = timeline
    .slice(firstWriteIdx + 1)
    .filter((e) => e.kind === 'getComputedStyle');
  expect(
    postWriteComputed,
    `${label}: expected 0 getComputedStyle calls after first DOM write (${timeline[firstWriteIdx]!.detail})`,
  ).toEqual([]);
}

function assertNoQuerySelectorAllAfterFirstWrite(
  timeline: readonly TimelineEvent[],
  label: string,
): void {
  const firstWriteIdx = timeline.findIndex((e) => e.kind === 'write');
  if (firstWriteIdx === -1) {
    return;
  }
  const postWriteQsa = timeline
    .slice(firstWriteIdx + 1)
    .filter((e) => e.kind === 'querySelectorAll');
  expect(
    postWriteQsa,
    `${label}: expected 0 querySelectorAll calls after first DOM write (${timeline[firstWriteIdx]!.detail})`,
  ).toEqual([]);
}

function createDialogLayer(
  doc: FakeDocument,
  parent: FakeElement,
  backdropClass: string,
  zIndex?: string,
  position?: string,
): { readonly backdrop: FakeElement; readonly dialog: FakeElement; readonly btn: FakeElement } {
  const backdrop = doc.createElement('div');
  backdrop.className = backdropClass;
  if (zIndex !== undefined) {
    backdrop.style.zIndex = zIndex;
  }
  if (position !== undefined) {
    backdrop.style.position = position;
  }
  const dialog = doc.createElement('section');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  const btn = doc.createElement('button');
  btn.textContent = 'Action';
  dialog.appendChild(btn);
  backdrop.appendChild(dialog);
  parent.appendChild(backdrop);
  return { backdrop, dialog, btn };
}

function createThrowingEditableTarget(tagName: string): EventTarget {
  const target: Record<string, unknown> = { tagName };
  Object.defineProperty(target, 'isContentEditable', {
    configurable: true,
    get() {
      throw new Error('Restricted isContentEditable getter');
    },
  });
  return target as unknown as EventTarget;
}

// =============================================================================
// Fixture Builders
// =============================================================================

function makeChronicleSummary(totalRuns = 4): MetaChronicleSummary {
  return {
    totalRuns,
    totalVictories: 2,
    winRateBp: 5000,
    bestFloor: 5,
    bestWinStreak: 2,
    currentBestStreak: 1,
    fastestVictoryTurns: 26,
    clearedDifficultyCount: 1,
    totalDifficultyCount: 3,
    difficulties: [
      {
        difficulty: 'standard',
        unlocked: true,
        cleared: true,
        runs: totalRuns,
        victories: 2,
        winRateBp: 5000,
        currentStreak: 1,
        bestStreak: 2,
        bestFloor: 5,
        fastestVictoryTurns: 26,
      },
      {
        difficulty: 'ashen',
        unlocked: true,
        cleared: false,
        runs: 0,
        victories: 0,
        winRateBp: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 0,
        fastestVictoryTurns: null,
      },
      {
        difficulty: 'abyssal',
        unlocked: false,
        cleared: false,
        runs: 0,
        victories: 0,
        winRateBp: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 0,
        fastestVictoryTurns: null,
      },
    ],
    recentRuns: [
      {
        runNumber: totalRuns,
        seed: 20261211,
        difficulty: 'standard',
        outcome: 'victory',
        maxFloor: 5,
        turns: 26,
        defeatedCount: 8,
        bondedCount: 2,
        partySpeciesIds: ['echo_eave'],
        relicIds: [],
      },
    ],
  };
}

function makeAltarOffer(
  altarId = 'altar_r105',
  overrides?: Partial<AltarOfferModalView>,
): AltarOfferModalView {
  return {
    altarId,
    floor: 2,
    kind: 'vitality_pact',
    hpCostPct: 20,
    livingCount: 2,
    totalHpSacrificed: 30,
    totalHpHealed: 10,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
      { name: '苔蚀兽', currentHp: 82, maxHp: 82, hpLoss: 15, hpAfter: 67 },
    ],
    blessingHeadline: '存活全队最大气血 +15% 且攻击 +2',
    blessingDetail: '立契后按新增上限的一半回复气血。',
    fallbackNote: null,
    ...overrides,
  };
}

function makeUnit(
  overrides: Partial<UnitView> & { readonly speciesId: string; readonly name: string },
): UnitView {
  return {
    instanceId: overrides.instanceId ?? `uid_${overrides.speciesId}`,
    speciesId: overrides.speciesId,
    name: overrides.name,
    clan: overrides.clan ?? 'echo',
    element: overrides.element ?? 'water',
    side: overrides.side ?? 'ally',
    row: overrides.row ?? 'front',
    isActive: overrides.isActive ?? false,
    isBoss: overrides.isBoss ?? false,
    hp: overrides.hp ?? 60,
    maxHp: overrides.maxHp ?? 78,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [],
  };
}

function makePactRequest(overrides?: Partial<PactReplaceRequest>): PactReplaceRequest {
  const slots: readonly PactReplaceSlotOption[] = [
    {
      slotIndex: 0,
      unit: makeUnit({
        speciesId: 'echo_eave',
        name: '檐鸣兽',
        clan: 'echo',
        element: 'water',
        isActive: true,
        hp: 72,
        maxHp: 78,
      }),
      isLivingActive: true,
      isRecommended: false,
    },
    {
      slotIndex: 1,
      unit: makeUnit({
        speciesId: 'corrode_moss',
        name: '苔蚀兽',
        clan: 'corrode',
        element: 'wood',
        row: 'back',
        hp: 84,
        maxHp: 84,
      }),
      isLivingActive: false,
      isRecommended: false,
    },
    {
      slotIndex: 2,
      unit: makeUnit({
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        element: 'fire',
        row: 'back',
        hp: 40,
        maxHp: 84,
      }),
      isLivingActive: false,
      isRecommended: true,
    },
  ];
  return {
    targetIndex: 0,
    targetName: '碑印兽',
    targetSpeciesId: 'seal_stele',
    targetClan: 'seal',
    targetElement: 'earth',
    targetAlreadyInCodex: false,
    chancePct: 76,
    slots,
    recommendedSlotIndex: 2,
    ...overrides,
  };
}

// =============================================================================
// 1. chronicleModal.ts: [R105-4][P1] + R105 [P1-2]
// =============================================================================

describe('R69-B7V [1] chronicleModal.ts: in-container LCA, safe root check, static z-index, split editable, 60fps perf', () => {
  it('uses in-container LCA so a shared z-index:60 wrapper with chronicle z=75 mounted before z=50 never deadlocks chronicleModal', () => {
    const dom = installFakeDom();
    const sharedLayer = dom.doc.createElement('div');
    sharedLayer.style.position = 'relative';
    sharedLayer.style.zIndex = '60';
    dom.host.appendChild(sharedLayer);

    const onClose = vi.fn();
    const onUiSound = vi.fn();
    const modal = mountChronicleModal(dom.host as unknown as HTMLElement, { onClose, onUiSound });
    const chronicleBackdrop = dom.host.findByClass('nc-chronicle-backdrop')!;
    chronicleBackdrop.style.position = 'fixed';
    chronicleBackdrop.style.zIndex = '75';
    sharedLayer.appendChild(chronicleBackdrop);

    // Mounted AFTER chronicle inside the same shared z=60 wrapper, with lower z=50
    const lowerDialog = createDialogLayer(dom.doc, sharedLayer, 'nc-lower-layer', '50', 'fixed');

    try {
      lowerDialog.btn.focus();
      modal.open(makeChronicleSummary());
      const closeBtn = dom.host.findByClass('nc-chronicle-close-btn')!;
      expect(
        dom.doc.rawActiveElement,
        'chronicle (z=75) must claim initial focus over later lower-z (z=50) inside shared z=60 wrapper',
      ).toBe(closeBtn);

      // Even if focus drifts back to lower z=50 dialog, Tab and Escape must still belong to chronicle (z=75)
      lowerDialog.btn.focus();
      const tabRes = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabRes.defaultPrevented).toBe(true);
      expect(dom.doc.rawActiveElement).toBe(closeBtn);

      lowerDialog.btn.focus();
      const escRes = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escRes.defaultPrevented).toBe(true);
      expect(modal.isOpen()).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);

      // Raising sibling inside same shared z=60 wrapper to z=90 (> 75) MUST block chronicle
      lowerDialog.backdrop.style.zIndex = '90';
      lowerDialog.btn.focus();
      modal.open(makeChronicleSummary(5));
      expect(dom.doc.rawActiveElement).toBe(lowerDialog.btn);
      const escBlocked = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escBlocked.defaultPrevented).toBe(false);
      expect(modal.isOpen()).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('catches throwing document.body and document.documentElement getters in isDocumentRootElement without leaving a half-open blank modal', () => {
    for (const opts of [
      { throwingBody: true },
      { throwingDocumentElement: true },
      { throwingBody: true, throwingDocumentElement: true },
    ] as const) {
      activeDom?.restore();
      const dom = installFakeDom(opts);
      const opener = dom.doc.createElement('button');
      dom.host.appendChild(opener);
      opener.focus();

      const modal = mountChronicleModal(dom.host as unknown as HTMLElement, {});
      try {
        expect(() => modal.open(makeChronicleSummary(6))).not.toThrow();
        expect(modal.isOpen()).toBe(true);
        const diffCards = dom.host.findAllByClass('nc-chronicle-diff-card');
        expect(diffCards).toHaveLength(3);
        const runsVal = dom.host.findByClass('nc-chronicle-stat-val');
        expect(runsVal?.textContent).toContain('2 / 6');
        expect(() => modal.close()).not.toThrow();
        expect(modal.isOpen()).toBe(false);
      } finally {
        expect(() => modal.destroy()).not.toThrow();
      }
    }
  });

  it('ignores z-index on explicit position:static non-flex/grid elements, respects it inside flex/grid parents, and keeps unset FakeDOM position green', () => {
    const dom = installFakeDom();
    const blockParent = dom.doc.createElement('div');
    blockParent.style.display = 'block';
    dom.host.appendChild(blockParent);

    // Mounted BEFORE chronicle with huge z=999 but explicit position: static inside display: block
    const staticInline = createDialogLayer(dom.doc, blockParent, 'nc-static-inline', '999', 'static');
    // Second sibling: z=999 via inline, position: static via getComputedStyle
    const staticComputed = createDialogLayer(dom.doc, blockParent, 'nc-static-computed', '999');
    dom.computedStyles.set(staticComputed.backdrop, { position: 'static', display: 'block' });

    // Static wrapper with z=1 wrapping chronicle (z=85, position: fixed) must NOT flatten chronicle to z=1
    const staticWrapper = dom.doc.createElement('div');
    staticWrapper.style.position = 'static';
    staticWrapper.style.zIndex = '1';
    dom.host.appendChild(staticWrapper);

    const onClose = vi.fn();
    const modal = mountChronicleModal(dom.host as unknown as HTMLElement, { onClose });
    const chronicleBackdrop = dom.host.findByClass('nc-chronicle-backdrop')!;
    chronicleBackdrop.style.position = 'fixed';
    chronicleBackdrop.style.zIndex = '85';
    staticWrapper.appendChild(chronicleBackdrop);

    // Lower positioned dialog (z=50) mounted AFTER chronicle: if staticWrapper's z=1 weren't ignored, z=50 would wrongly beat chronicle!
    const lowerPositioned = createDialogLayer(dom.doc, dom.host, 'nc-lower-pos', '50', 'fixed');
    void lowerPositioned;

    try {
      modal.open(makeChronicleSummary());
      const closeBtn = dom.host.findByClass('nc-chronicle-close-btn')!;
      expect(dom.doc.rawActiveElement).toBe(closeBtn);
      const esc1 = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(esc1.defaultPrevented).toBe(true);
      expect(modal.isOpen()).toBe(false);

      // Now switch blockParent to flex / inline-flex / grid / inline-grid -> static flex/grid item z=999 MUST apply!
      for (const flexOrGrid of ['flex', 'inline-flex', 'grid', 'inline-grid'] as const) {
        blockParent.style.display = flexOrGrid;
        staticInline.btn.focus();
        modal.open(makeChronicleSummary(7));
        expect(
          dom.doc.rawActiveElement,
          `static flex/grid item under display:${flexOrGrid} must respect z-index:999`,
        ).toBe(staticInline.btn);
        const escBlocked = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escBlocked.defaultPrevented).toBe(false);
        expect(modal.isOpen()).toBe(true);
        modal.update(null);
      }

      // Computed flex parent (inline display unset) also honors static flex item z=999
      blockParent.style.display = '';
      dom.computedStyles.set(blockParent, { display: 'inline-grid' });
      modal.open(makeChronicleSummary(8));
      expect(dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(
        false,
      );
      modal.update(null);

      // Minimal FakeDOM stub with unset position (neither inline nor computed) remains positioned
      dom.computedStyles.set(blockParent, { display: 'block' });
      staticInline.backdrop.hidden = true;
      staticComputed.backdrop.hidden = true;
      const unsetPosHigh = createDialogLayer(dom.doc, dom.host, 'nc-unset-pos-high', '90');
      modal.open(makeChronicleSummary(9));
      expect(dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(
        false,
      );
      unsetPosHigh.backdrop.hidden = true;
    } finally {
      modal.destroy();
    }
  });

  it('splits isEditableEventTarget so a throwing isContentEditable getter still detects INPUT/TEXTAREA/SELECT on Escape', () => {
    const dom = installFakeDom();
    const onClose = vi.fn();
    const modal = mountChronicleModal(dom.host as unknown as HTMLElement, { onClose });
    try {
      modal.open(makeChronicleSummary());
      for (const tag of ['INPUT', 'TEXTAREA', 'SELECT'] as const) {
        const hostileTarget = createThrowingEditableTarget(tag);
        const res = dom.dispatchWindowKeyDown({
          key: 'Escape',
          code: 'Escape',
          target: hostileTarget,
        });
        expect(res.defaultPrevented, `Escape on throwing-editable ${tag} must not close`).toBe(
          false,
        );
        expect(modal.isOpen()).toBe(true);
      }
      expect(onClose).not.toHaveBeenCalled();

      // Non-editable DIV with throwing isContentEditable still allows Escape to close cleanly
      const hostileDiv = createThrowingEditableTarget('DIV');
      const resDiv = dom.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: hostileDiv,
      });
      expect(resDiv.defaultPrevented).toBe(true);
      expect(modal.isOpen()).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      modal.destroy();
    }
  });

  it('enforces 60fps perf: 0 QSA/getComputedStyle on non-Tab/Esc typing, 0 getComputedStyle when solo, and 0 Write->getComputedStyle in open(), hideSilently(), and destroy()', () => {
    const dom = installFakeDom();
    const opener = dom.doc.createElement('button');
    dom.host.appendChild(opener);
    const modal = mountChronicleModal(dom.host as unknown as HTMLElement, {});
    const chronicleBackdrop = dom.host.findByClass('nc-chronicle-backdrop')!;
    chronicleBackdrop.style.position = 'fixed';
    dom.computedStyles.set(chronicleBackdrop, { zIndex: '85', position: 'fixed' });

    // Hidden closed sibling dialog
    const closedSibling = createDialogLayer(dom.doc, dom.host, 'nc-closed-sibling', '90', 'fixed');
    closedSibling.backdrop.hidden = true;

    try {
      // 1) Solo open() + 10 Tab keydowns -> 0 getComputedStyle calls (lazy selfZ!)
      dom.getComputedStyleSpy.mockClear();
      modal.open(makeChronicleSummary());
      for (let i = 0; i < 10; i += 1) {
        dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      }
      expect(
        dom.getComputedStyleSpy,
        'solo chronicleModal open + Tab must trigger 0 getComputedStyle calls',
      ).toHaveBeenCalledTimes(0);

      // 2) Add visible lower-z sibling dialog; typing 20 non-Tab/non-Escape keys inside backup textarea
      //    must trigger 0 querySelectorAll AND 0 getComputedStyle calls!
      const visibleLower = createDialogLayer(dom.doc, dom.host, 'nc-lower-visible', '50', 'fixed');
      const backupInput = dom.host.findByClass('nc-chronicle-backup-input')!;
      backupInput.focus();

      const qsaSpy = vi.spyOn(dom.host, 'querySelectorAll');
      qsaSpy.mockClear();
      dom.getComputedStyleSpy.mockClear();
      const typingKeys = [
        { key: 'N', code: 'KeyN' },
        { key: 'C', code: 'KeyC' },
        { key: '1', code: 'Digit1' },
        { key: '-', code: 'Minus' },
        { key: 'a', code: 'KeyA' },
        { key: 'Backspace', code: 'Backspace' },
        { key: 'ArrowLeft', code: 'ArrowLeft' },
        { key: 'Enter', code: 'Enter' },
        { key: ' ', code: 'Space' },
        { key: 'v', code: 'KeyV' },
      ] as const;
      for (let i = 0; i < 20; i += 1) {
        const k = typingKeys[i % typingKeys.length]!;
        dom.dispatchWindowKeyDown({
          key: k.key,
          code: k.code,
          target: backupInput as unknown as EventTarget,
        });
      }
      expect(qsaSpy, 'typing non-Tab/Escape keys must trigger 0 querySelectorAll calls').toHaveBeenCalledTimes(0);
      expect(
        dom.getComputedStyleSpy,
        'typing non-Tab/Escape keys must trigger 0 getComputedStyle calls',
      ).toHaveBeenCalledTimes(0);

      // 3) hideSilently() (update(null)): pre-checks visibility & drops redundant post-write hasHigherOpenDialog
      modal.update(null);
      opener.focus();
      modal.open(makeChronicleSummary(10));
      dom.doc.resetTimeline(true);
      modal.update(null);
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'chronicleModal.hideSilently()');
      assertNoQuerySelectorAllAfterFirstWrite(dom.doc.timeline, 'chronicleModal.hideSilently()');
      expect(dom.doc.rawActiveElement).toBe(opener);

      // 4) open(): evaluates higherOpenOnEnter ONCE BEFORE DOM writes (0 Write->getComputedStyle, 1 QSA)
      qsaSpy.mockClear();
      dom.doc.resetTimeline(true);
      modal.open(makeChronicleSummary(11));
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'chronicleModal.open()');
      assertNoQuerySelectorAllAfterFirstWrite(dom.doc.timeline, 'chronicleModal.open()');
      expect(qsaSpy).toHaveBeenCalledTimes(1);

      // 5) destroy(): 0 Write->getComputedStyle and 0 Write->querySelectorAll while restoring visible opener
      dom.doc.resetTimeline(true);
      modal.destroy();
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'chronicleModal.destroy()');
      assertNoQuerySelectorAllAfterFirstWrite(dom.doc.timeline, 'chronicleModal.destroy()');
      expect(dom.doc.rawActiveElement).toBe(opener);
      void visibleLower;
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. altarOfferModal.ts: [R105-4][P1] + R105 [P2-1]
// =============================================================================

describe('R69-B7V [2] altarOfferModal.ts: static z-index guard, split editable, 60fps perf', () => {
  it('ignores z-index on explicit position:static non-flex/grid elements, respects it under flex/grid parents, and keeps unset FakeDOM position green', () => {
    const dom = installFakeDom();
    const blockParent = dom.doc.createElement('div');
    blockParent.style.display = 'block';
    dom.host.appendChild(blockParent);

    const staticInline = createDialogLayer(dom.doc, blockParent, 'nc-altar-static-inline', '999', 'static');
    const staticComputed = createDialogLayer(dom.doc, blockParent, 'nc-altar-static-comp', '999');
    dom.computedStyles.set(staticComputed.backdrop, { position: 'static', display: 'block' });

    const onChoose = vi.fn();
    const modal = mountAltarOfferModal(dom.host as unknown as HTMLElement, { onChoose });
    const altarBackdrop = dom.host.findByClass('nc-altar-backdrop')!;
    altarBackdrop.style.position = 'fixed';
    altarBackdrop.style.zIndex = '56';

    try {
      // Static non-flex/non-grid z=999 must be ignored -> altar (z=56) stays interactive
      modal.update(makeAltarOffer('altar_static_ignored'));
      expect(dom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
      expect(onChoose).toHaveBeenCalledTimes(1);

      // Under flex / inline-flex / grid / inline-grid parents -> static item z=999 applies!
      for (const flexOrGrid of ['flex', 'inline-flex', 'grid', 'inline-grid'] as const) {
        blockParent.style.display = flexOrGrid;
        const res = dom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
        expect(
          res.defaultPrevented,
          `altar must yield to static z=999 inside display:${flexOrGrid}`,
        ).toBe(false);
      }
      expect(onChoose).toHaveBeenCalledTimes(1);

      // Computed flex/grid parent also applies static item z=999
      blockParent.style.display = '';
      dom.computedStyles.set(blockParent, { display: 'flex' });
      expect(dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(
        false,
      );

      // Minimal FakeDOM stub with unset position still respects z-index: 90
      dom.computedStyles.set(blockParent, { display: 'block' });
      staticInline.backdrop.hidden = true;
      staticComputed.backdrop.hidden = true;
      const unsetPosHigh = createDialogLayer(dom.doc, dom.host, 'nc-altar-unset-pos', '90');
      expect(dom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
      unsetPosHigh.backdrop.hidden = true;
    } finally {
      modal.destroy();
    }
  });

  it('splits isEditableEventTarget so a throwing isContentEditable getter still suppresses hotkeys on INPUT/TEXTAREA/SELECT', () => {
    const dom = installFakeDom();
    const onChoose = vi.fn();
    const modal = mountAltarOfferModal(dom.host as unknown as HTMLElement, { onChoose });
    try {
      modal.update(makeAltarOffer('altar_editable_split'));
      for (const tag of ['INPUT', 'TEXTAREA', 'SELECT'] as const) {
        const hostile = createThrowingEditableTarget(tag);
        for (const k of [
          { key: '1', code: 'Digit1' },
          { key: '2', code: 'Digit2' },
          { key: '0', code: 'Digit0' },
          { key: 's', code: 'KeyS' },
          { key: 'Escape', code: 'Escape' },
        ] as const) {
          const res = dom.dispatchWindowKeyDown({ ...k, target: hostile });
          expect(res.defaultPrevented, `${k.key} on throwing-editable ${tag} must pass through`).toBe(
            false,
          );
        }
      }
      expect(onChoose).not.toHaveBeenCalled();

      // Non-editable BUTTON with throwing isContentEditable still works cleanly
      const hostileBtn = createThrowingEditableTarget('BUTTON');
      const resBtn = dom.dispatchWindowKeyDown({ key: '1', code: 'Digit1', target: hostileBtn });
      expect(resBtn.defaultPrevented).toBe(true);
      expect(onChoose).toHaveBeenCalledTimes(1);
    } finally {
      modal.destroy();
    }
  });

  it('enforces 60fps perf: gates onWindowKeyDown before hasHigherOpenDialog and eliminates Write->getComputedStyle in update(offer), update(null), and destroy()', () => {
    const dom = installFakeDom();
    const opener = dom.doc.createElement('button');
    dom.host.appendChild(opener);

    // Mount an earlier equal-z dialog (hidden initially) and a visible lower-z dialog
    const earlierSameZ = createDialogLayer(dom.doc, dom.host, 'nc-earlier-same-z', '56', 'fixed');
    earlierSameZ.backdrop.hidden = true;
    const visibleLower = createDialogLayer(dom.doc, dom.host, 'nc-lower-mixer', '50', 'fixed');

    const onChoose = vi.fn();
    const modal = mountAltarOfferModal(dom.host as unknown as HTMLElement, { onChoose });
    const altarBackdrop = dom.host.findByClass('nc-altar-backdrop')!;
    altarBackdrop.style.position = 'fixed';
    altarBackdrop.style.zIndex = '56';

    const qsaSpy = vi.spyOn(dom.host, 'querySelectorAll');

    try {
      // 1) Initial open update(offer) (!wasOpen): 1 QSA before writes, 0 Write->getComputedStyle
      opener.focus();
      qsaSpy.mockClear();
      dom.doc.resetTimeline(true);
      modal.update(makeAltarOffer('altar_perf_1'));
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'altarOfferModal.update(open)');
      assertNoQuerySelectorAllAfterFirstWrite(dom.doc.timeline, 'altarOfferModal.update(open)');
      expect(qsaSpy).toHaveBeenCalledTimes(1);

      // 2) Steady-state same-signature update(offer): 0 QSA, 0 getComputedStyle
      qsaSpy.mockClear();
      dom.getComputedStyleSpy.mockClear();
      modal.update(makeAltarOffer('altar_perf_1'));
      expect(qsaSpy).toHaveBeenCalledTimes(0);
      expect(dom.getComputedStyleSpy).toHaveBeenCalledTimes(0);

      // 3) Live refresh update(offer2) (wasOpen): 0 Write->getComputedStyle, 0 Write->QSA
      dom.doc.resetTimeline(true);
      modal.update(makeAltarOffer('altar_perf_2', { totalHpSacrificed: 33 }));
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'altarOfferModal.update(refresh)');
      assertNoQuerySelectorAllAfterFirstWrite(dom.doc.timeline, 'altarOfferModal.update(refresh)');

      // 4) Non-modal keydowns: 0 QSA and 0 getComputedStyle!
      qsaSpy.mockClear();
      dom.getComputedStyleSpy.mockClear();
      const nonModalKeys = [
        { key: 'a', code: 'KeyA' },
        { key: 'w', code: 'KeyW' },
        { key: 'd', code: 'KeyD' },
        { key: ' ', code: 'Space' },
        { key: 'Enter', code: 'Enter' },
        { key: '3', code: 'Digit3' },
        { key: '9', code: 'Digit9' },
        { key: 'x', code: 'KeyX' },
        { key: 'Shift', code: 'ShiftLeft' },
        { key: 'F1', code: 'F1' },
      ] as const;
      for (let i = 0; i < 20; i += 1) {
        const k = nonModalKeys[i % nonModalKeys.length]!;
        dom.dispatchWindowKeyDown(k);
      }
      expect(qsaSpy, 'non-modal keys must trigger 0 querySelectorAll calls').toHaveBeenCalledTimes(
        0,
      );
      expect(
        dom.getComputedStyleSpy,
        'non-modal keys must trigger 0 getComputedStyle calls',
      ).toHaveBeenCalledTimes(0);

      // 5) Contract check: !wasOpen -> false vs wasOpen -> true for earlier equal-z dialog
      modal.update(null);
      earlierSameZ.backdrop.hidden = false;
      earlierSameZ.btn.focus();
      modal.update(makeAltarOffer('altar_same_z_enter'));
      expect(dom.doc.rawActiveElement).toBe(dom.host.findByClass('nc-altar-option--offer'));
      earlierSameZ.btn.focus();
      modal.update(makeAltarOffer('altar_same_z_refresh'));
      expect(dom.doc.rawActiveElement).toBe(earlierSameZ.btn);
      earlierSameZ.backdrop.hidden = true;

      // 6) update(null): 0 Write->getComputedStyle and 0 Write->QSA, still restores visible opener
      modal.update(null);
      opener.focus();
      modal.update(makeAltarOffer('altar_close_perf'));
      dom.doc.resetTimeline(true);
      modal.update(null);
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'altarOfferModal.update(null)');
      assertNoQuerySelectorAllAfterFirstWrite(dom.doc.timeline, 'altarOfferModal.update(null)');
      expect(dom.doc.rawActiveElement).toBe(opener);

      // 7) destroy(): 0 Write->getComputedStyle and 0 Write->QSA, still restores visible opener
      opener.focus();
      modal.update(makeAltarOffer('altar_destroy_perf'));
      dom.doc.resetTimeline(true);
      modal.destroy();
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'altarOfferModal.destroy()');
      assertNoQuerySelectorAllAfterFirstWrite(dom.doc.timeline, 'altarOfferModal.destroy()');
      expect(dom.doc.rawActiveElement).toBe(opener);
      void visibleLower;
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. pactReplaceModal.ts: R105 [P2-3] + position: static parity
// =============================================================================

describe('R69-B7V [3] pactReplaceModal.ts: position:static z-index guard & zero Write->getComputedStyle', () => {
  it('ignores z-index on explicit position:static non-flex/grid elements in inspectVisibleDialogZIndex & getEffectiveZIndex, respects flex/grid parents, and keeps unset position green', () => {
    const dom = installFakeDom();
    const blockParent = dom.doc.createElement('div');
    blockParent.style.display = 'block';
    dom.host.appendChild(blockParent);

    const staticInline = createDialogLayer(dom.doc, blockParent, 'nc-pact-static-inline', '999', 'static');
    const staticComputed = createDialogLayer(dom.doc, blockParent, 'nc-pact-static-comp', '999');
    dom.computedStyles.set(staticComputed.backdrop, { position: 'static', display: 'block' });

    const staticWrapper = dom.doc.createElement('div');
    staticWrapper.style.position = 'static';
    staticWrapper.style.zIndex = '1';
    dom.host.appendChild(staticWrapper);

    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const modal = mountPactReplaceModal(dom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
    });
    const pactBackdrop = dom.host.findByClass('nc-pact-replace-backdrop')!;
    pactBackdrop.style.position = 'fixed';
    pactBackdrop.style.zIndex = '60';
    staticWrapper.appendChild(pactBackdrop);

    // Lower positioned dialog (z=50) mounted AFTER pactReplaceModal: verifies staticWrapper z=1 did not flatten selfZ!
    const lowerAfter = createDialogLayer(dom.doc, dom.host, 'nc-pact-lower-after', '50', 'fixed');
    void lowerAfter;

    try {
      modal.open(makePactRequest());
      expect(dom.doc.rawActiveElement).not.toBe(staticInline.btn);
      const esc1 = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(esc1.defaultPrevented).toBe(true);
      expect(modal.isOpen()).toBe(false);
      expect(onCancel).toHaveBeenCalledTimes(1);

      // Under flex / inline-flex / grid / inline-grid -> static item z=999 MUST apply!
      for (const flexOrGrid of ['flex', 'inline-flex', 'grid', 'inline-grid'] as const) {
        blockParent.style.display = flexOrGrid;
        staticInline.btn.focus();
        modal.open(makePactRequest({ chancePct: 80 }));
        expect(
          dom.doc.rawActiveElement,
          `pactReplaceModal must yield open focus to static z=999 under display:${flexOrGrid}`,
        ).toBe(staticInline.btn);
        expect(dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(
          false,
        );
        modal.close();
      }

      // Computed grid parent also honors static item z=999
      blockParent.style.display = '';
      dom.computedStyles.set(blockParent, { display: 'grid' });
      staticInline.btn.focus();
      modal.open(makePactRequest({ chancePct: 82 }));
      expect(dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(
        false,
      );
      modal.close();

      // Minimal FakeDOM stub with unset position still respects z-index: 90
      dom.computedStyles.set(blockParent, { display: 'block' });
      staticInline.backdrop.hidden = true;
      staticComputed.backdrop.hidden = true;
      const unsetPosHigh = createDialogLayer(dom.doc, dom.host, 'nc-pact-unset-pos', '90');
      unsetPosHigh.btn.focus();
      modal.open(makePactRequest({ chancePct: 84 }));
      expect(dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(
        false,
      );
      unsetPosHigh.backdrop.hidden = true;
    } finally {
      modal.destroy();
    }
  });

  it('eliminates residual Write->getComputedStyle in open(refresh), closeInternal(), and destroy() while preserving visibility & higher-dialog guards', () => {
    const dom = installFakeDom();
    const opener = dom.doc.createElement('button');
    dom.host.appendChild(opener);
    const visibleLower = createDialogLayer(dom.doc, dom.host, 'nc-pact-lower-vis', '40', 'fixed');

    const modal = mountPactReplaceModal(dom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
    });
    const pactBackdrop = dom.host.findByClass('nc-pact-replace-backdrop')!;
    pactBackdrop.style.position = 'fixed';
    pactBackdrop.style.zIndex = '60';

    try {
      // 1) Initial open (!wasOpen): 0 Write->getComputedStyle
      opener.focus();
      dom.doc.resetTimeline(true);
      modal.open(makePactRequest({ chancePct: 76 }));
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'pactReplaceModal.open(initial)');
      assertNoQuerySelectorAllAfterFirstWrite(dom.doc.timeline, 'pactReplaceModal.open(initial)');

      // 2) Live refresh open(updatedReq) when wasOpen === true: 0 Write->getComputedStyle & 0 Write->QSA!
      dom.doc.resetTimeline(true);
      modal.open(makePactRequest({ chancePct: 89 }));
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'pactReplaceModal.open(refresh)');
      assertNoQuerySelectorAllAfterFirstWrite(dom.doc.timeline, 'pactReplaceModal.open(refresh)');

      // 3) Same-signature refresh when focus dropped to body and backdrop.hidden flipped: 0 Write->getComputedStyle!
      dom.doc.rawActiveElement = dom.body;
      pactBackdrop.hidden = true;
      dom.doc.resetTimeline(true);
      modal.open(makePactRequest({ chancePct: 89 }));
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'pactReplaceModal.open(same-sig)');
      assertNoQuerySelectorAllAfterFirstWrite(dom.doc.timeline, 'pactReplaceModal.open(same-sig)');

      // 4) close() (closeInternal): pre-checks opener visibility before DOM writes -> 0 Write->getComputedStyle!
      dom.doc.resetTimeline(true);
      modal.close();
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'pactReplaceModal.closeInternal()');
      assertNoQuerySelectorAllAfterFirstWrite(dom.doc.timeline, 'pactReplaceModal.closeInternal()');
      expect(dom.doc.rawActiveElement).toBe(opener);

      // 5) Verify hidden opener is still skipped on close()
      opener.focus();
      modal.open(makePactRequest({ chancePct: 77 }));
      const openerFocusBefore = opener.focusCount;
      dom.computedStyles.set(opener, { visibility: 'collapse' });
      dom.doc.resetTimeline(true);
      modal.close();
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'pactReplaceModal.closeInternal(hidden-opener)');
      expect(opener.focusCount).toBe(openerFocusBefore);

      // 6) destroy(): pre-checks opener visibility before DOM writes -> 0 Write->getComputedStyle!
      dom.computedStyles.set(opener, { visibility: 'visible' });
      opener.focus();
      modal.open(makePactRequest({ chancePct: 78 }));
      dom.doc.resetTimeline(true);
      modal.destroy();
      assertNoComputedStyleAfterFirstWrite(dom.doc.timeline, 'pactReplaceModal.destroy()');
      assertNoQuerySelectorAllAfterFirstWrite(dom.doc.timeline, 'pactReplaceModal.destroy()');
      expect(dom.doc.rawActiveElement).toBe(opener);
      void visibleLower;
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 4. Hard Redlines & Source Hygiene
// =============================================================================

describe('R69-B7V [4] Hard redlines & source hygiene', () => {
  it('enforces zero explicit any, suppressions, unsafe HTML writes, unseeded RNG, JSON serialization, DOM instanceof checks, or forbidden terms', () => {
    const tsIgnoreDirective = '@' + 'ts-ignore';
    const eslintDisableDirective = 'eslint-' + 'disable';
    const unseededRng = 'Math.' + 'random';
    const jsonStringify = 'JSON.' + 'stringify';
    const rawInnerHtml = 'inner' + 'HTML';
    const instanceofHtmlEl = 'instanceof ' + 'HTMLElement';
    const explicitAnyPattern = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b|<' + 'any>');

    for (const rel of [
      'src/ui/chronicleModal.ts',
      'src/ui/altarOfferModal.ts',
      'src/ui/pactReplaceModal.ts',
      'tests/r69-b7v-modals-r105-hardening.test.ts',
    ] as const) {
      const src = fs.readFileSync(path.join(WORKTREE_ROOT, rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `explicit any in ${rel}`).not.toMatch(explicitAnyPattern);
      expect(src, `ts suppression in ${rel}`).not.toContain(tsIgnoreDirective);
      expect(src, `lint suppression in ${rel}`).not.toContain(eslintDisableDirective);
      expect(src, `raw HTML write in ${rel}`).not.toContain(rawInnerHtml);
      expect(src, `unseeded RNG in ${rel}`).not.toContain(unseededRng);
      expect(src, `JSON serialization in ${rel}`).not.toContain(jsonStringify);
      expect(src, `DOM instanceof check in ${rel}`).not.toContain(instanceofHtmlEl);
    }
  });
});
