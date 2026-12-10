import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { contrastRatio, PALETTE } from '../src/render/palette';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import {
  buildBaseCampView,
  buildLiveBaseCampView,
  createPreviewBaseCampView,
  type BaseCampLastRunView,
  type BaseCampView,
} from '../src/ui/baseCampView';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { SettlementView, ShrineOfferView, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Canvas2D Harness (tracks alpha, save/restore, focus,
// and exact stopPropagation / stopImmediatePropagation flags)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface RecordedCanvasOp {
  readonly alphas: number[];
  saveCount: number;
  restoreCount: number;
}

function createTrackingCanvasCtx(record: RecordedCanvasOp): CanvasRenderingContext2D {
  const noop = () => {};
  const alphaStack: number[] = [];
  let currentAlpha = 1;
  const state: Record<PropertyKey, unknown> = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };

  return new Proxy(state, {
    get(target, prop) {
      if (prop === 'globalAlpha') {
        return currentAlpha;
      }
      if (prop === 'save') {
        return () => {
          record.saveCount += 1;
          alphaStack.push(currentAlpha);
        };
      }
      if (prop === 'restore') {
        return () => {
          record.restoreCount += 1;
          if (alphaStack.length > 0) {
            currentAlpha = alphaStack.pop()!;
          }
        };
      }
      if (prop in target) {
        return target[prop];
      }
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return () => ({ addColorStop: noop });
      }
      if (prop === 'measureText') {
        return (text: string) => ({ width: text.length * 7 });
      }
      if (prop === 'getTransform') {
        return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
      }
      return noop;
    },
    set(target, prop, value) {
      if (prop === 'globalAlpha' && typeof value === 'number') {
        currentAlpha = value;
        record.alphas.push(value);
        return true;
      }
      target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public readonly canvasRecord: RecordedCanvasOp = {
    alphas: [],
    saveCount: 0,
    restoreCount: 0,
  };
  private _textContent = '';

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
    contains: (token: string): boolean => {
      return this.className.split(/\s+/).filter(Boolean).includes(token);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this.className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this.className = tokens.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
    }
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._textContent = value;
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      // Simulate real browser behavior: detaching the focused element drops activeElement!
      if (blurOnDetach && activeDoc && activeDoc.activeElement && child.contains(activeDoc.activeElement)) {
        activeDoc.activeElement = null;
      }
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const child of [...this.children]) {
      this.removeChild(child);
    }
    this._textContent = '';
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    if (this.parentNode !== null) {
      this.parentNode.removeChild(this);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public click(): void {
    const event = {
      type: 'click',
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') {
        entry.listener(event);
      }
    }
  }

  public focus(): void {
    if (activeDoc) {
      activeDoc.activeElement = this;
    }
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) {
      activeDoc.activeElement = null;
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (sel === '[hidden]') return this.hidden === true;
    if (sel === 'button:not([disabled])') return this.tagName === 'BUTTON' && !this.disabled;
    if (sel === '[tabindex]:not([tabindex="-1"])') return this.tabIndex >= 0;
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => child.matches(p))) {
          found.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return found;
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

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') {
      return createTrackingCanvasCtx(this.canvasRecord);
    }
    return null;
  }
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly doc: { activeElement: FakeElement | null; createElement: (tag: string) => FakeElement };
  readonly createdCanvases: FakeElement[];
  readonly windowListeners: ListenerEntry[];
  readonly dispatchWindowKeyDown: (partial: Partial<KeyboardEvent>) => {
    readonly defaultPrevented: boolean;
    readonly propagationStopped: boolean;
    readonly immediatePropagationStopped: boolean;
  };
  readonly restore: () => void;
}

const DOM_GLOBALS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeEnv: InstalledEnv | null = null;
let blurOnDetach = false;

function installFakeDom(options?: { readonly blurOnDetach?: boolean }): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  blurOnDetach = Boolean(options?.blurOnDetach);
  const host = new FakeElement('div');
  activeHost = host;
  const createdCanvases: FakeElement[] = [];
  const windowListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      if (el.tagName === 'CANVAS') {
        createdCanvases.push(el);
      }
      return el;
    },
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 2,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    doc,
    createdCanvases,
    windowListeners,
    dispatchWindowKeyDown(partial: Partial<KeyboardEvent>) {
      let prevented = Boolean(partial.defaultPrevented);
      let stopped = false;
      let immediateStopped = false;
      const ev = {
        key: partial.key ?? '',
        code: partial.code ?? '',
        shiftKey: Boolean(partial.shiftKey),
        ctrlKey: Boolean(partial.ctrlKey),
        metaKey: Boolean(partial.metaKey),
        altKey: Boolean(partial.altKey),
        repeat: Boolean(partial.repeat),
        isComposing: Boolean(partial.isComposing),
        target: partial.target ?? null,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          immediateStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (immediateStopped) {
          break;
        }
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return {
        defaultPrevented: prevented,
        propagationStopped: stopped,
        immediatePropagationStopped: immediateStopped,
      };
    },
    restore() {
      activeHost = null;
      activeDoc = null;
      blurOnDetach = false;
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

function makeMetaWithBoundAndSeen(
  boundIds: readonly string[],
  seenOnlyIds: readonly string[] = [],
  overrides?: Partial<MetaProgress>,
): MetaProgress {
  const base = createDefaultMetaProgress(CONTENT_PACK);
  const entries = { ...base.codex.entries };
  for (const id of boundIds) {
    entries[id] = { speciesId: id, seenCount: 2, pactedCount: 1, discoveredAffixes: [] };
  }
  for (const id of seenOnlyIds) {
    entries[id] = { speciesId: id, seenCount: 1, pactedCount: 0, discoveredAffixes: [] };
  }
  const pactedSpeciesCount = Object.values(entries).filter((e) => e.pactedCount > 0).length;
  const totalSpeciesCount = CONTENT_PACK.species.length;
  const globalBonusBp = Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount));
  return {
    ...base,
    codex: {
      entries,
      pactedSpeciesCount,
      totalSpeciesCount,
      globalBonusBp,
    },
    bestFloor: 3,
    runsAttempted: 4,
    runsCompleted: 1,
    ...overrides,
  };
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function alphaCompositeOver(fgHex: string, bgHex: string, alpha: number): string {
  const [fr, fg, fb] = parseHexRgb(fgHex);
  const [br, bg, bb] = parseHexRgb(bgHex);
  return rgbToHex(
    fr * alpha + br * (1 - alpha),
    fg * alpha + bg * (1 - alpha),
    fb * alpha + bb * (1 - alpha),
  );
}

function srgbToLinear(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function linearToSrgb(linear: number): number {
  const clamped = Math.max(0, Math.min(1, linear));
  const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(encoded * 255)));
}

// Machado (2009) Deuteranopia 1.0 simulation matrix in linear RGB
const DEUTERANOPIA_MATRIX: readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
] = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

function simulateDeuteranopiaHex(hex: string): string {
  const [r, g, b] = parseHexRgb(hex);
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const [m0, m1, m2] = DEUTERANOPIA_MATRIX;
  return rgbToHex(
    linearToSrgb(m0[0] * lr + m0[1] * lg + m0[2] * lb),
    linearToSrgb(m1[0] * lr + m1[1] * lg + m1[2] * lb),
    linearToSrgb(m2[0] * lr + m2[1] * lg + m2[2] * lb),
  );
}

function makeSampleUnit(overrides: Partial<UnitView>): UnitView {
  return {
    instanceId: 'u-1',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    isActive: false,
    isBoss: false,
    hp: 40,
    maxHp: 50,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 2,
    maxCharge: 4,
    spd: 12,
    statuses: [],
    affixes: [],
    ...overrides,
  };
}

function makeRichSettlement(overrides?: Partial<SettlementView>): SettlementView {
  return {
    outcome: 'victory',
    floorReached: 5,
    maxFloor: 5,
    turnsElapsed: 84,
    battlesWon: 7,
    pactsSucceeded: 3,
    pactsAttempted: 4,
    relicsCollected: 3,
    codexBoundCount: 8,
    previousCodexBoundCount: 3,
    codexTotalSpecies: 48,
    nextRunBonusPct: 1.7,
    nextRunBonusLabel: '+1.7%',
    runBonusDeltaLabel: '+1.1%',
    newlyBoundSpecies: ['檐鸣兽', '苔蚀兽'],
    newlyBoundBeasts: [
      { speciesId: 'echo_eave', name: '檐鸣兽', clan: 'echo', element: 'metal' },
      { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
    ],
    ...overrides,
  };
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
  vi.useRealTimers();
});

// =============================================================================
// 1. R43 Pillar 1 #5 [P1] — Base Camp 3/3 Quick-Swap & Keyboard Reachability
// =============================================================================

describe('R44-B Item 1: Base Camp 3/3 full-squad quick-swap & keyboard reachability', () => {
  it('keeps unselected unlocked cards enabled, focusable, non-blocked, with explicit slot-3 swap hint, and swaps slot 3 synchronously while preserving focus', () => {
    activeEnv = installFakeDom({ blurOnDetach: true });
    const meta = makeMetaWithBoundAndSeen(
      ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_salt', 'corrode_rust', 'seal_stele'],
      ['seal_vermilion'],
      {
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        lastRunSummary: {
          outcome: 'gameover',
          floorReached: 3,
          maxFloors: 5,
          battlesWon: 7,
          newlyPactedSpeciesIds: ['corrode_rust', 'seal_stele'],
          difficultyId: 'standard',
          deathCause: null,
        },
        lastRunUnlocks: [
          {
            id: 'starter_seal_stele',
            kind: 'starter_species',
            title: '碑印兽',
            detail: '刻印族·土·普通：开场 22 点厚盾与回合末续盾。',
            speciesId: 'seal_stele',
          },
        ],
      },
    );

    let currentStarterIds = ['echo_eave', 'corrode_moss', 'ember_candle'];
    const toggleCalls: string[] = [];
    const makeView = () =>
      buildLiveBaseCampView({
        content: CONTENT_PACK,
        meta: { ...meta, selectedStarterIds: currentStarterIds },
      });

    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onToggleStarter: (id) => {
        toggleCalls.push(id);
        currentStarterIds = currentStarterIds.includes(id)
          ? currentStarterIds.filter((s) => s !== id)
          : [...currentStarterIds, id];
        ctrl.update(makeView(), { isPreview: false, reducedMotion: true });
      },
      onPromoteLead: (id) => {
        currentStarterIds = [id, ...currentStarterIds.filter((s) => s !== id)];
        ctrl.update(makeView(), { isPreview: false, reducedMotion: true });
      },
      onStartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    ctrl.update(makeView(), { isPreview: false, reducedMotion: true });

    const steleCard = activeEnv.host.findAll(
      (el) => el.classList.contains('nc-starter-card') && el.dataset.speciesId === 'seal_stele',
    )[0]!;
    const rustCard = activeEnv.host.findAll(
      (el) => el.classList.contains('nc-starter-card') && el.dataset.speciesId === 'corrode_rust',
    )[0]!;

    // Both newly unlocked & regular unlocked cards stay ENABLED and focusable when squad is 3/3!
    expect(steleCard.disabled).toBe(false);
    expect(steleCard.getAttribute('aria-disabled')).toBeNull();
    expect(steleCard.classList.contains('nc-starter-card--squad-full')).toBe(false);
    expect(steleCard.classList.contains('nc-basecamp-roster-card--full-locked')).toBe(false);
    expect(steleCard.textContent).toContain('点击替换 [3] 烛烬兽');
    expect(steleCard.textContent).not.toContain('先点左侧移出');
    expect(steleCard.title).toContain('烛烬兽');
    expect(steleCard.getAttribute('aria-label') ?? '').toContain('点击替换 [3] 烛烬兽');

    expect(rustCard.disabled).toBe(false);
    expect(rustCard.getAttribute('aria-disabled')).toBeNull();
    expect(rustCard.textContent).toContain('点击替换 [3] 烛烬兽');

    // Keyboard focusable query includes unselected unlocked cards when 3/3 full
    const shell = activeEnv.host.findByClass('nc-basecamp-shell')!;
    const focusableButtons = shell.querySelectorAll('button:not([disabled])');
    expect(focusableButtons).toContain(steleCard);
    expect(focusableButtons).toContain(rustCard);

    // Tab wrap from the last focusable button wraps cleanly to first, and Shift+Tab from first reaches last (enabled!) card
    const lastFocusable = focusableButtons[focusableButtons.length - 1]!;
    lastFocusable.focus();
    const wrapFwd = activeEnv.dispatchWindowKeyDown({ key: 'Tab', shiftKey: false });
    expect(wrapFwd.defaultPrevented).toBe(true);
    expect(activeEnv.doc.activeElement).toBe(focusableButtons[0]);
    const wrapBack = activeEnv.dispatchWindowKeyDown({ key: 'Tab', shiftKey: true });
    expect(wrapBack.defaultPrevented).toBe(true);
    expect(activeEnv.doc.activeElement).toBe(lastFocusable);

    // Focus `seal_stele` and click it -> synchronously swaps out slot 3 (`ember_candle`) and adds `seal_stele`
    steleCard.focus();
    steleCard.click();

    expect(toggleCalls).toEqual(['ember_candle', 'seal_stele']);
    expect(currentStarterIds).toEqual(['echo_eave', 'corrode_moss', 'seal_stele']);
    expect(steleCard.classList.contains('nc-starter-card--selected')).toBe(true);
    expect(steleCard.getAttribute('aria-pressed')).toBe('true');

    // Keyboard focus survives the 2-step quick-swap DOM reconciliation cleanly!
    expect(activeEnv.doc.activeElement).toBe(steleCard);

    // Now the displaced `ember_candle` card shows the updated slot-3 swap target (`碑印兽`)!
    const emberCard = activeEnv.host.findAll(
      (el) => el.classList.contains('nc-starter-card') && el.dataset.speciesId === 'ember_candle',
    )[0]!;
    expect(emberCard.disabled).toBe(false);
    expect(emberCard.textContent).toContain('点击替换 [3] 碑印兽');

    // Promoting slot 3 (`seal_stele`) to lead changes slot 3 to `corrode_moss` -> flat roster signature updates swap hint!
    const promoteStele = activeEnv.host.findAll(
      (el) => el.dataset.action === 'promote' && el.dataset.speciesId === 'seal_stele',
    )[0]!;
    promoteStele.click();
    expect(currentStarterIds).toEqual(['seal_stele', 'echo_eave', 'corrode_moss']);
    expect(emberCard.textContent).toContain('点击替换 [3] 苔蚀兽');

    // Preview mode still disables quick-swap cards and blocks clicks
    toggleCalls.length = 0;
    ctrl.update(makeView(), { isPreview: true, reducedMotion: true });
    expect(emberCard.disabled).toBe(true);
    emberCard.click();
    expect(toggleCalls).toEqual([]);

    ctrl.destroy();
  });

  it('falls back to 点击替换末位后排 when slot-3 starter name is missing from view.starters', () => {
    activeEnv = installFakeDom();
    const meta = makeMetaWithBoundAndSeen(
      ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_salt', 'corrode_rust', 'seal_stele'],
      [],
      { selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'] },
    );
    const baseView = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta,
    });
    const namelessSlot3View: BaseCampView = {
      ...baseView,
      selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      starters: baseView.starters.map((s) =>
        s.speciesId === 'ember_candle' ? { ...s, name: '' } : s,
      ),
    };

    const onToggleStarter = vi.fn();
    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onToggleStarter,
    });
    ctrl.update(namelessSlot3View, { isPreview: false, reducedMotion: true });

    expect(activeEnv.host.findByClass('nc-basecamp-squad-count')?.textContent).toBe('3/3');
    expect(activeEnv.host.findAllByClass('nc-basecamp-slot--filled')).toHaveLength(3);

    const steleCard = activeEnv.host.findAll(
      (el) => el.classList.contains('nc-starter-card') && el.dataset.speciesId === 'seal_stele',
    )[0]!;
    expect(steleCard.disabled).toBe(false);
    expect(steleCard.textContent).toContain('点击替换末位后排');
    expect(steleCard.title).toContain('末位后排');

    ctrl.destroy();
  });
});

// =============================================================================
// 2. R43 Pillar 2 #4 [P2] — Locked-but-Discovered Portrait Contrast (alpha 0.88)
// =============================================================================

describe('R44-B Item 2: Base Camp locked-but-discovered portrait contrast in Deuteranopia', () => {
  it('draws locked-but-discovered starter portraits at globalAlpha = 0.88 with balanced save/restore and >= 3.0:1 Deuteranopia contrast for jadeMid', () => {
    activeEnv = installFakeDom();
    const meta = makeMetaWithBoundAndSeen(
      ['echo_eave', 'corrode_moss', 'ember_candle'],
      ['seal_vermilion'],
    );
    const view = buildLiveBaseCampView({ content: CONTENT_PACK, meta });

    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    ctrl.update(view, { isPreview: false, reducedMotion: true });

    const vermilionCard = activeEnv.host.findAll(
      (el) => el.classList.contains('nc-starter-card--locked') && el.dataset.speciesId === 'seal_vermilion',
    )[0]!;
    const portraitCanvas = vermilionCard.findByClass('nc-starter-portrait')!;
    expect(portraitCanvas.canvasRecord.alphas[0]).toBeCloseTo(0.88, 4);
    expect(portraitCanvas.canvasRecord.saveCount).toBe(portraitCanvas.canvasRecord.restoreCount);
    expect(portraitCanvas.canvasRecord.saveCount).toBeGreaterThan(0);

    // Mathematical Deuteranopia check: PALETTE.jadeMid at alpha 0.88 over PALETTE.inkDeep >= 3.0:1
    const composited = alphaCompositeOver(PALETTE.jadeMid, PALETTE.inkDeep, 0.88);
    const deutFg = simulateDeuteranopiaHex(composited);
    const deutBg = simulateDeuteranopiaHex(PALETTE.inkDeep);
    expect(contrastRatio(deutFg, deutBg)).toBeGreaterThanOrEqual(3.0);

    ctrl.destroy();
  });
});

// =============================================================================
// 3. R43 Pillar 4 #2 & Pillar 5 #4 + R42 P2 Defense-in-Depth
// =============================================================================

describe('R44-B Item 3: Concise unlock pill, clean baseCampView handles, keyboard defense-in-depth & flat signatures', () => {
  it('renders concise unlock pill details (<= 18 chars) with full untruncated title tooltips so 3 unlock notices stay compact', () => {
    activeEnv = installFakeDom();
    const preview = createPreviewBaseCampView();
    const threeLongNotices: BaseCampLastRunView = {
      ...preview.lastRun!,
      unlockNotices: [
        {
          id: 'u1',
          kind: 'starter',
          title: '✦ 碑印兽',
          detail: '刻印族·土·普通：开场 22 点厚盾与回合末续盾，补齐四族开局防线选择。',
          speciesId: 'seal_stele',
        },
        {
          id: 'u2',
          kind: 'milestone',
          title: '✦ 夜巡竹灯',
          detail: '开局遗物（普通·行夜探路）：探索视野 +1、撤退敌意增幅减半，专精探图避强；入战初始敌意 +5。',
        },
        {
          id: 'u3',
          kind: 'resonance',
          title: '✦ 渊夜试炼',
          detail: '高阶难度档：敌强 +25%、敌方初始护盾 +6、每层起始敌意 +10，奖励更多高阶夜兽出没。',
        },
      ],
    };
    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    ctrl.update({ ...preview, lastRun: threeLongNotices }, { isPreview: false, reducedMotion: true });

    const pills = activeEnv.host.findAllByClass('nc-basecamp-unlock-pill');
    expect(pills).toHaveLength(3);

    for (let i = 0; i < pills.length; i += 1) {
      const pill = pills[i]!;
      const notice = threeLongNotices.unlockNotices[i]!;
      const detailEl = pill.findByClass('nc-basecamp-unlock-detail')!;
      expect(detailEl.textContent.length).toBeLessThanOrEqual(18);
      expect(detailEl.textContent.length).toBeGreaterThanOrEqual(4);
      expect(pill.title).toContain(notice.title);
      expect(pill.title).toContain(notice.detail);
    }

    // Combined text of 3 pills stays well under 1280px horizontal budget
    const totalChars = pills.reduce((sum, p) => sum + p.textContent.length, 0);
    expect(totalChars).toBeLessThanOrEqual(75);

    ctrl.destroy();
  });

  it('swallows repeat KeyC and Enter in baseCampOverlay and calls stopPropagation alongside stopImmediatePropagation in baseCampOverlay & settlementOverlay', () => {
    activeEnv = installFakeDom();
    const onOpenCodex = vi.fn();
    const onStartRun = vi.fn();
    const camp = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onOpenCodex,
      onStartRun,
    });
    camp.update(createPreviewBaseCampView(), { isPreview: false, reducedMotion: true });

    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy, true);

    // Repeat KeyC must swallow (preventDefault + stopPropagation + stopImmediatePropagation) without invoking handler
    activeEnv.doc.activeElement = null;
    const repC = activeEnv.dispatchWindowKeyDown({ code: 'KeyC', key: 'c', repeat: true });
    expect(repC).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(onOpenCodex).not.toHaveBeenCalled();
    expect(downstreamSpy).not.toHaveBeenCalled();

    // Repeat Enter must swallow without invoking onStartRun
    const repEnter = activeEnv.dispatchWindowKeyDown({ code: 'Enter', key: 'Enter', repeat: true });
    expect(repEnter).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(onStartRun).not.toHaveBeenCalled();
    expect(downstreamSpy).not.toHaveBeenCalled();

    // Non-repeat Tab, KeyC, Enter all set BOTH propagationStopped and immediatePropagationStopped
    const tabRes = activeEnv.dispatchWindowKeyDown({ key: 'Tab' });
    expect(tabRes.propagationStopped).toBe(true);
    expect(tabRes.immediatePropagationStopped).toBe(true);

    activeEnv.doc.activeElement = null;
    const keyCRes = activeEnv.dispatchWindowKeyDown({ code: 'KeyC', key: 'c' });
    expect(keyCRes.propagationStopped).toBe(true);
    expect(keyCRes.immediatePropagationStopped).toBe(true);
    expect(onOpenCodex).toHaveBeenCalledTimes(1);

    activeEnv.doc.activeElement = null;
    const enterRes = activeEnv.dispatchWindowKeyDown({ code: 'Enter', key: 'Enter' });
    expect(enterRes.propagationStopped).toBe(true);
    expect(enterRes.immediatePropagationStopped).toBe(true);
    expect(onStartRun).toHaveBeenCalledTimes(1);

    camp.destroy();

    // SettlementOverlay Tab must also set BOTH propagationStopped and immediatePropagationStopped
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const settle = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    settle.update(makeRichSettlement(), codex, false, { reducedMotion: true });

    const baseCampBtn = activeEnv.host.findByClass('nc-settlement-basecamp-btn')!;
    baseCampBtn.focus();
    const settleTab = activeEnv.dispatchWindowKeyDown({ key: 'Tab', shiftKey: true });
    expect(settleTab).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });

    // Non-wrapping Tab inside settlement also calls both stopPropagation & stopImmediatePropagation
    baseCampBtn.focus();
    const settleInnerTab = activeEnv.dispatchWindowKeyDown({ key: 'Tab', shiftKey: false });
    expect(settleInnerTab.propagationStopped).toBe(true);
    expect(settleInnerTab.immediatePropagationStopped).toBe(true);

    window.removeEventListener('keydown', downstreamSpy, true);
    settle.destroy();
  });

  it('replaces JSON.stringify signatures in baseCampOverlay.ts and settlementOverlay.ts with flat delimiter strings and strips mon-core/mon-content handles from baseCampView.ts', () => {
    const root = process.cwd();
    const baseCampOverlaySrc = fs.readFileSync(path.join(root, 'src/ui/baseCampOverlay.ts'), 'utf8');
    const settlementOverlaySrc = fs.readFileSync(path.join(root, 'src/ui/settlementOverlay.ts'), 'utf8');
    const baseCampViewSrc = fs.readFileSync(path.join(root, 'src/ui/baseCampView.ts'), 'utf8');

    expect(baseCampOverlaySrc).not.toContain('JSON.stringify');
    expect(settlementOverlaySrc).not.toContain('JSON.stringify');
    expect(baseCampViewSrc).not.toMatch(/\bmon-(?:core|content|ui|qa)\b/i);
    expect(baseCampViewSrc).not.toContain('普通·地牢');
  });
});

// =============================================================================
// 4. R43 Pillar 5 #3 [P1] & #4 [P2] — Modal Copy Polish & Geometric Ink Marks
// =============================================================================

describe('R44-B Item 4: Remove roguelike jargon & Western five-point stars across modals', () => {
  it('uses authentic ink-codex title 古坛择遗 (never 古坛遗物三选一) in shrineOfferModal', () => {
    activeEnv = installFakeDom();
    const modal = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    const offer: ShrineOfferView = {
      shrineId: 'shrine-1-0',
      options: CONTENT_PACK.relics.slice(0, 3).map((r) => ({
        id: r.id,
        name: r.name,
        category: r.category,
        upside: r.upsideSummary,
        downside: r.downsideSummary,
        charges: null,
        active: true,
      })),
    };
    modal.update(offer);
    const titleEl = activeEnv.host.findByClass('nc-shrine-title')!;
    expect(titleEl.textContent).toBe('古坛择遗');
    expect(activeEnv.host.textContent).not.toContain('三选一');

    modal.destroy();
  });

  it('uses geometric ink-seal mark ◆ instead of Western ★ in settlementOverlay victory badge & pactReplaceModal recommended badge', () => {
    activeEnv = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const settle = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    settle.update(makeRichSettlement({ outcome: 'victory' }), codex, false, { reducedMotion: true });

    const badge = activeEnv.host.findByClass('nc-settlement-badge')!;
    expect(badge.textContent).toBe('◆ 凯旋归夜');
    expect(badge.textContent).not.toContain('★');
    // Existing ink-seal unveil CSS classes remain intact
    const revealedChips = activeEnv.host.findAllByClass('nc-settlement-beast-chip--revealed');
    expect(revealedChips).toHaveLength(2);
    const dingBanner = activeEnv.host.findByClass('nc-settlement-unlock-banner--ding');
    expect(dingBanner).not.toBeNull();
    settle.destroy();

    const pact = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
    });
    const req: PactReplaceRequest = {
      targetIndex: 0,
      targetName: '碑印兽',
      targetSpeciesId: 'seal_stele',
      targetClan: 'seal',
      targetElement: 'earth',
      chancePct: 76,
      recommendedSlotIndex: 2,
      slots: [
        { slotIndex: 0, unit: makeSampleUnit({ instanceId: 'u0', isActive: true }), isLivingActive: true, isRecommended: false },
        { slotIndex: 1, unit: makeSampleUnit({ instanceId: 'u1', speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' }), isLivingActive: false, isRecommended: false },
        { slotIndex: 2, unit: makeSampleUnit({ instanceId: 'u2', speciesId: 'ember_candle', name: '烛烬兽', clan: 'ember', element: 'fire', hp: 10 }), isLivingActive: false, isRecommended: true },
      ],
    };
    pact.open(req);
    const recBadge = activeEnv.host.findByClass('nc-pact-replace-badge--recommended')!;
    expect(recBadge.textContent).toBe('◆ 推荐替换');
    expect(recBadge.textContent).not.toContain('★');
    pact.destroy();
  });

  it('passes all R44-B source redlines across all 5 owned UI files', () => {
    const ownedFiles = [
      'src/ui/baseCampOverlay.ts',
      'src/ui/baseCampView.ts',
      'src/ui/settlementOverlay.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/pactReplaceModal.ts',
    ];
    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Pure white/black hex in ${rel}`).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      expect(src, `Math random in ${rel}`).not.toContain('Math.' + 'random');
      expect(src, `shadow blur in ${rel}`).not.toContain('shadow' + 'Blur');
      expect(src, `Western five-point star in ${rel}`).not.toContain('★');
    }
  });
});
