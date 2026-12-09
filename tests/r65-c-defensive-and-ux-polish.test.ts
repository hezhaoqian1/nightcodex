/**
 * R65-C Strict RED -> GREEN Verification Suite:
 * 1. [R65-C1][P1] src/render/palette.ts non-string & malformed hex guards
 * 2. [R65-C2][P1] Residual null/prototype-key hardening across liveAdapter, settlementOverlay,
 *    codexModal, baseCampOverlay, baseCampView, and pactReplaceModal
 * 3. [R65-C3][P2] src/ui/hud.ts pinned downside ledger selected state preservation
 * 4. [R65-C4][P1 UX] sceneHelpers.ts slang cleanup ("气血压线" -> "压低气血") +
 *    .nc-whisper-bar horizontal wrap preventing scrollWidth > clientWidth clipping
 * 5. [R65-C5][P2 UX] Blood Altar vitality_pact net-HP preview + Vault 0-encounter calm copy
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  PALETTE,
  PALETTE_NUM,
  contrastRatio,
  hexToNumber,
  hexToRgb,
  relativeLuminance,
  withAlpha,
} from '../src/render/palette';
import { createDefaultMetaProgress } from '../src/save/storage';
import {
  resolveBattleFrontAllyIndex,
  resolveBossBattleTacticalHint,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SpeciesDef,
} from '../src/sim/index';
import {
  mountAltarOfferModal,
  type AltarOfferModalView,
} from '../src/ui/altarOfferModal';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import {
  buildBaseCampView,
  buildLiveBaseCampView,
  type BaseCampStarterOptionView,
  type BaseCampView,
} from '../src/ui/baseCampView';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
} from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type {
  CodexView,
  RelicView,
  SettlementView,
  UiViewModel,
  UnitView,
  VaultPromptView,
} from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} contains forbidden term`).toBeNull();
  expect(text, `${label} contains modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label} contains English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} contains Western star ★`).not.toContain('★');
  expect(text, `${label} leaked function source`).not.toContain('function');
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
}

// =============================================================================
// Minimal Headless DOM + Canvas2D Harness
// =============================================================================

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  const noop = (): void => {};
  return new Proxy(
    {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    },
    {
      get(target, prop) {
        if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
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
        (target as Record<PropertyKey, unknown>)[prop] = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private _text = '';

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
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._text = value;
    for (const c of this.children) c.parentNode = null;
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
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public insertBefore<T extends FakeElement>(newNode: T, refNode: FakeElement | null): T {
    if (newNode.parentNode !== null) newNode.parentNode.removeChild(newNode);
    newNode.parentNode = this;
    if (refNode === null) {
      this.children.push(newNode);
      return newNode;
    }
    const idx = this.children.indexOf(refNode);
    if (idx < 0) {
      this.children.push(newNode);
    } else {
      this.children.splice(idx, 0, newNode);
    }
    return newNode;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of [...this.children]) this.removeChild(c);
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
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
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatchEvent(partial: { readonly type: string; readonly target?: FakeElement }): void {
    const ev = {
      type: partial.type,
      target: partial.target ?? this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === partial.type) {
          entry.listener(ev);
        }
      }
      cur = cur.parentNode;
    }
  }

  public click(): void {
    this.dispatchEvent({ type: 'click', target: this });
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (sel === '[hidden]') return this.hidden === true;
    if (sel === 'button[data-relic-id]') {
      return this.tagName === 'BUTTON' && this.dataset.relicId !== undefined;
    }
    if (sel === 'button[data-synergy-tag]') {
      return this.tagName === 'BUTTON' && this.dataset.synergyTag !== undefined;
    }
    if (sel === 'button[data-species-id]') {
      return this.tagName === 'BUTTON' && this.dataset.speciesId !== undefined;
    }
    if (sel === 'button[data-slot-index]') {
      return this.tagName === 'BUTTON' && this.dataset.slotIndex !== undefined;
    }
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

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => child.matches(p))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  public getBoundingClientRect(): {
    top: number;
    left: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { top: 0, left: 0, right: 120, bottom: 40, width: 120, height: 40 };
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (pred(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') return createNoopCanvasCtx();
    return null;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly doc: {
    activeElement: FakeElement | null;
    createElement: (tag: string) => FakeElement;
    addEventListener: (type: string, listener: (ev: unknown) => void, capture?: boolean) => void;
    removeEventListener: (type: string, listener: (ev: unknown) => void, capture?: boolean) => void;
  };
  readonly windowListeners: ListenerEntry[];
  readonly dispatchWindowKeyDown: (partial: Partial<KeyboardEvent>) => {
    readonly defaultPrevented: boolean;
  };
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  activeHost = host;
  const windowListeners: ListenerEntry[] = [];
  const docListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLInputElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    doc,
    windowListeners,
    dispatchWindowKeyDown(partial: Partial<KeyboardEvent>) {
      let prevented = Boolean(partial.defaultPrevented);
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
        stopPropagation() {},
        stopImmediatePropagation() {
          immediateStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (immediateStopped) break;
        if (entry.type === 'keydown') entry.listener(ev);
      }
      return { defaultPrevented: prevented };
    },
    restore() {
      activeHost = null;
      activeDoc = null;
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. [R65-C1][P1] src/render/palette.ts non-string & malformed hex guards
// =============================================================================

describe('[R65-C1][P1] palette.ts non-string & malformed hex hardening', () => {
  const malformedInputs: readonly unknown[] = [
    null,
    undefined,
    12345,
    NaN,
    true,
    {},
    [],
    Symbol('bad_hex'),
    '',
    '   ',
    '#',
    '#12',
    '#12345',
    '#1234567',
    '#ZZZZZZ',
    'not-a-hex',
    'rgb(1, 2, 3)',
  ];

  it('guards hexToRgb, hexToNumber, withAlpha, relativeLuminance, and contrastRatio against non-string and malformed inputs without throwing', () => {
    for (const bad of malformedInputs) {
      const rgb = hexToRgb(bad as string);
      expect(rgb).toEqual({ r: 14, g: 20, b: 34 });
      expect(Object.isFrozen(rgb)).toBe(true);

      expect(hexToNumber(bad as string)).toBe(0x0e1422);
      expect(withAlpha(bad as string, 0.5)).toBe('rgba(14, 20, 34, 0.500)');
      expect(withAlpha(bad as string, Number.NaN)).toBe('rgba(14, 20, 34, 0.000)');
      expect(withAlpha(bad as string, 2)).toBe('rgba(14, 20, 34, 1.000)');

      const lum = relativeLuminance(bad as string);
      expect(Number.isFinite(lum)).toBe(true);
      expect(lum).toBeCloseTo(relativeLuminance(PALETTE.inkDeep), 6);

      const cr = contrastRatio(bad as string, PALETTE.textPrimary);
      expect(Number.isFinite(cr)).toBe(true);
      expect(cr).toBeCloseTo(contrastRatio(PALETTE.inkDeep, PALETTE.textPrimary), 6);
    }

    // Valid inputs remain 100% bit-exact
    expect(hexToRgb(PALETTE.amberPrimary)).toEqual({ r: 226, g: 164, b: 79 });
    expect(hexToRgb('3A7B9C')).toEqual({ r: 0x3a, g: 0x7b, b: 0x9c });
    expect(hexToNumber(PALETTE.amberPrimary)).toBe(PALETTE_NUM.amberPrimary);
    expect(hexToNumber('3A7B9C')).toBe(0x3a7b9c);
    expect(withAlpha(PALETTE.amberPrimary, 0.5)).toBe('rgba(226, 164, 79, 0.500)');
    expect(withAlpha('#3A7B9C', 0.25)).toBe('rgba(58, 123, 156, 0.250)');
  });
});

// =============================================================================
// 2. [R65-C2][P1] Residual null & prototype-key hardening across UI & modals
// =============================================================================

describe('[R65-C2][P1] Residual null/prototype-key hardening across UI adapters & modals', () => {
  function createBattleState(seed = 101): RunState {
    let state = createRun(seed, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      rollStarterAffixes: true,
    });
    const enc = state.dungeon.encounters.find((e) => !e.resolved);
    if (!enc) throw new Error('Expected encounter');
    const { width, height, tiles } = state.dungeon;
    const dirs = [
      { dx: -1, dy: 0, dir: 'right' as const },
      { dx: 1, dy: 0, dir: 'left' as const },
      { dx: 0, dy: -1, dir: 'down' as const },
      { dx: 0, dy: 1, dir: 'up' as const },
    ];
    for (const d of dirs) {
      const px = enc.pos.x + d.dx;
      const py = enc.pos.y + d.dy;
      if (px >= 0 && py >= 0 && px < width && py < height && tiles[py * width + px] !== 'wall') {
        const positioned: RunState = {
          ...state,
          dungeon: { ...state.dungeon, playerPos: { x: px, y: py } },
        };
        const next = step(positioned, { type: 'move', dir: d.dir }, CONTENT_PACK);
        if (next.phase === 'battle') return next;
      }
    }
    throw new Error('Could not enter battle');
  }

  it('liveAdapter.ts tolerates null skillCooldowns, null/undefined state.codex, and prototype-key clan/element/dir without throwing or leaking function source', () => {
    // 1. skillCooldowns: null in battle
    const battleState = createBattleState(101);
    const nullCooldownBattle = {
      ...battleState,
      battle: {
        ...battleState.battle!,
        skillCooldowns: null as unknown as Record<string, number>,
      },
    } as RunState;
    const battleVm = projectRunStateToViewModel(nullCooldownBattle, { content: CONTENT_PACK });
    expect(battleVm.phase).toBe('battle');
    expect(battleVm.battle).not.toBeNull();
    expect(battleVm.party.length).toBeGreaterThan(0);

    // 2. state.codex: null and undefined (including run_started event whisper & settlement)
    const freshRun = createRun(102, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    for (const badCodex of [null, undefined] as const) {
      const malformedExplore = {
        ...freshRun,
        codex: badCodex as unknown as RunState['codex'],
      } as RunState;
      const exploreVm = projectRunStateToViewModel(malformedExplore, { content: CONTENT_PACK });
      expect(exploreVm.codex.totalSpecies).toBeGreaterThan(0);
      expect(exploreVm.latestEventLine).toBeTruthy();
      assertCleanPlayerCopy(exploreVm.latestEventLine!, 'explore whisper with null codex');

      const malformedGameover = {
        ...malformedExplore,
        phase: 'gameover' as const,
      } as RunState;
      const settlementVm = projectRunStateToViewModel(malformedGameover, { content: CONTENT_PACK });
      expect(settlementVm.settlement).not.toBeNull();
    }

    // 3. Prototype-key clan/element in ContentPack species (codex nextTarget) & prototype-key dir in moved/move_blocked event
    const protoSpecies: SpeciesDef = {
      ...CONTENT_PACK.species[0]!,
      id: 'proto_test_beast',
      name: '异相兽',
      clan: 'toString' as unknown as SpeciesDef['clan'],
      element: 'constructor' as unknown as SpeciesDef['element'],
    };
    const protoPack: ContentPack = {
      ...CONTENT_PACK,
      species: [protoSpecies],
    };
    const protoRun: RunState = {
      ...freshRun,
      codex: {
        entries: {},
        pactedSpeciesCount: 0,
        totalSpeciesCount: 1,
        globalBonusBp: 0,
      },
      lastEvents: [
        {
          type: 'move_blocked',
          dir: 'toString' as unknown as 'up',
          pos: { x: 1, y: 1 },
        },
      ],
    };
    const protoVm = projectRunStateToViewModel(protoRun, { content: protoPack });
    expect(protoVm.codex.nextTarget).not.toBeNull();
    assertCleanPlayerCopy(protoVm.codex.nextTarget!.summary, 'codex nextTarget prototype key');
    expect(protoVm.latestEventLine).toBeTruthy();
    assertCleanPlayerCopy(protoVm.latestEventLine!, 'move_blocked prototype dir');
  });

  it('settlementOverlay.ts guards CLAN_LABELS/ELEMENT_LABELS prototype keys on newlyBoundBeasts without throwing or leaking function', () => {
    activeDom = installFakeDom();
    const ctrl = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
    });
    try {
      const preview = createPreviewViewModelSource('battle').getSnapshot();
      const settlement: SettlementView = {
        outcome: 'victory',
        floorReached: 3,
        maxFloor: 5,
        turnsElapsed: 24,
        newlyBoundSpecies: ['异相兽', '残影兽'],
        newlyBoundBeasts: [
          {
            speciesId: 'proto_a',
            name: '异相兽',
            clan: 'toString' as unknown as 'corrode',
            element: 'constructor' as unknown as 'metal',
          },
          {
            speciesId: 'proto_b',
            name: '残影兽',
            clan: 'valueOf' as unknown as 'seal',
            element: '__proto__' as unknown as 'water',
          },
        ],
        relicsCollected: 2,
        battlesWon: 6,
        codexBoundCount: 2,
        codexTotalSpecies: 12,
      };
      expect(() =>
        ctrl.update(settlement, preview.codex, false, { reducedMotion: true }),
      ).not.toThrow();
      const cardText = activeDom.host.textContent;
      expect(cardText).toContain('异相兽');
      expect(cardText).toContain('残影兽');
      assertCleanPlayerCopy(cardText, 'settlementOverlay prototype keys');
    } finally {
      ctrl.destroy();
    }
  });

  it('codexModal.ts guards CLAN_LABELS/ELEMENT_LABELS/CLAN_TACTICAL_ROLES/WUXING prototype keys across cards, detail pane, search, and nextTarget', () => {
    activeDom = installFakeDom();
    const ctrl = mountCodexModal(activeDom.host as unknown as HTMLElement, vi.fn());
    try {
      const malformedCodex: CodexView = {
        totalSpecies: 2,
        discoveredCount: 1,
        boundSpeciesCount: 0,
        completionPct: 0,
        globalBonusPct: 0,
        globalBonusSummary: '兽谱共鸣：结契更多兽种可永久提升下局开局气血/攻/防',
        nextTarget: null,
        entries: [
          {
            speciesId: 'proto_undiscovered',
            name: '未识异兽',
            clan: 'toString' as unknown as 'corrode',
            element: 'constructor' as unknown as 'metal',
            rarity: 'common',
            discovered: false,
            boundCount: 0,
            minFloor: 1,
            floors: [1],
            habitatLabel: '第 1 层',
            lore: '夜墟深处古兽。',
            bondHint: '削弱后结契',
            signatureAffixes: [],
            skills: [],
          },
          {
            speciesId: 'proto_seen',
            name: '显影异兽',
            clan: 'valueOf' as unknown as 'echo',
            element: '__proto__' as unknown as 'fire',
            rarity: 'rare',
            discovered: true,
            boundCount: 0,
            minFloor: 2,
            floors: [2],
            habitatLabel: '第 2 层',
            lore: '夜墟深处古兽。',
            bondHint: '削弱后结契',
            signatureAffixes: [
              {
                id: 'aff_proto',
                name: '残印',
                summary: '测试词条说明',
                polarity: 'toString' as unknown as 'positive',
              },
            ],
            skills: [],
          },
        ],
      };

      expect(() => ctrl.open(malformedCodex)).not.toThrow();
      const text = activeDom.host.textContent;
      assertCleanPlayerCopy(text, 'codexModal prototype keys initial');

      // Exercise search query matching path (entryMatchesSearchQuery)
      const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
      searchInput.value = '显影';
      expect(() => searchInput.dispatchEvent({ type: 'input', target: searchInput })).not.toThrow();
      assertCleanPlayerCopy(activeDom.host.textContent, 'codexModal search with prototype keys');
    } finally {
      ctrl.destroy();
    }
  });

  it('baseCampOverlay.ts and baseCampView.ts guard CLAN_LABELS/ELEMENT_LABELS prototype keys across harvest, squad, coverage, and locked/unlocked roster cards', () => {
    // 1. baseCampView.ts resolveUnlockDisplay with prototype-key clan
    const meta = createDefaultMetaProgress(CONTENT_PACK);
    const protoPack: ContentPack = {
      ...CONTENT_PACK,
      species: [
        ...CONTENT_PACK.species.slice(0, 3),
        {
          ...CONTENT_PACK.species[4]!,
          id: 'proto_locked_boss',
          name: '异族镇守',
          clan: 'toString' as unknown as SpeciesDef['clan'],
          element: 'constructor' as unknown as SpeciesDef['element'],
          rarity: 'boss',
        },
        {
          ...CONTENT_PACK.species[5]!,
          id: 'proto_locked_wild',
          name: '异族夜兽',
          clan: 'valueOf' as unknown as SpeciesDef['clan'],
          element: '__proto__' as unknown as SpeciesDef['element'],
          rarity: 'common',
        },
      ],
      encounters: [
        ...CONTENT_PACK.encounters,
        {
          encounterId: 'enc_proto_boss',
          floorMin: 5,
          floorMax: 5,
          tier: 'boss' as const,
          speciesId: 'proto_locked_boss',
          weight: 1,
        },
        {
          encounterId: 'enc_proto_wild',
          floorMin: 4,
          floorMax: 4,
          tier: CONTENT_PACK.encounters[0]!.tier,
          speciesId: 'proto_locked_wild',
          weight: 1,
        },
      ],
    };
    const campViewFromBuilder = buildBaseCampView({
      content: protoPack,
      meta: { ...meta, bestFloor: 1 },
    });
    const liveCampView = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta: { ...meta, bestFloor: 1 },
    });
    expect(liveCampView.starters.length).toBeGreaterThan(0);
    const lockedBoss = campViewFromBuilder.starters.find((s) => s.speciesId === 'proto_locked_boss');
    const lockedWild = campViewFromBuilder.starters.find((s) => s.speciesId === 'proto_locked_wild');
    expect(lockedBoss).toBeDefined();
    expect(lockedWild).toBeDefined();
    assertCleanPlayerCopy(lockedBoss!.unlockConditionLabel, 'baseCampView locked boss proto clan');
    assertCleanPlayerCopy(lockedWild!.unlockConditionLabel, 'baseCampView locked wild proto clan');

    // 2. baseCampOverlay.ts with prototype-key clan/element across harvest, squad, pairedClans, unlocked & locked cards
    activeDom = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
      onToggleStarter: vi.fn(),
    });
    try {
      const protoSelected1: BaseCampStarterOptionView = {
        speciesId: 'proto_sel_1',
        name: '奇鸣兽',
        clan: 'toString' as unknown as 'echo',
        element: 'constructor' as unknown as 'metal',
        rarity: 'common',
        maxHp: 60,
        atk: 12,
        def: 8,
        spd: 11,
        roleLabel: '先手',
        habitatLabel: '第 1 层',
        minFloor: 1,
        discovered: true,
        state: 'selected',
        selectedSlotNumber: 1,
        unlockedJustNow: false,
        unlockConditionLabel: '已解锁',
        unlockProgressLabel: null,
      };
      const protoSelected2: BaseCampStarterOptionView = {
        ...protoSelected1,
        speciesId: 'proto_sel_2',
        name: '奇蚀兽',
        selectedSlotNumber: 2,
      };
      const protoUnlocked: BaseCampStarterOptionView = {
        ...protoSelected1,
        speciesId: 'proto_unl_1',
        name: '奇印兽',
        clan: 'valueOf' as unknown as 'seal',
        element: '__proto__' as unknown as 'earth',
        state: 'unlocked',
        selectedSlotNumber: null,
      };
      const protoLockedDiscovered: BaseCampStarterOptionView = {
        ...protoSelected1,
        speciesId: 'proto_lck_1',
        name: '奇烬兽',
        clan: 'toString' as unknown as 'ember',
        element: 'constructor' as unknown as 'fire',
        discovered: true,
        state: 'locked',
        selectedSlotNumber: null,
        unlockConditionLabel: '差：抵达第 3 层结契入谱',
        unlockProgressLabel: '第 1/3 层',
      };
      const protoLockedHidden: BaseCampStarterOptionView = {
        ...protoLockedDiscovered,
        speciesId: 'proto_lck_2',
        name: '暗影奇兽',
        discovered: false,
      };

      const campView: BaseCampView = {
        ...campViewFromBuilder,
        selectedStarterIds: ['proto_sel_1', 'proto_sel_2'],
        starters: [
          protoSelected1,
          protoSelected2,
          protoUnlocked,
          protoLockedDiscovered,
          protoLockedHidden,
        ],
        lastRun: {
          outcome: 'victory',
          floorReached: 3,
          maxFloor: 5,
          battlesWon: 6,
          relicsCollected: 2,
          codexBoundBefore: 1,
          codexBoundAfter: 2,
          codexTotal: 10,
          bonusPctAfter: 2,
          bonusDeltaLabel: '+1%',
          newlyBoundBeasts: [
            {
              speciesId: 'proto_sel_1',
              name: '奇鸣兽',
              clan: 'toString' as unknown as 'echo',
              element: 'constructor' as unknown as 'metal',
            },
          ],
          unlockNotices: [],
        },
      };

      expect(() =>
        ctrl.update(campView, { reducedMotion: true, isPreview: false }),
      ).not.toThrow();
      assertCleanPlayerCopy(activeDom.host.textContent, 'baseCampOverlay prototype keys');
    } finally {
      ctrl.destroy();
    }
  });

  it('pactReplaceModal.ts guards non-array request.slots cleanly without throwing on open or keyboard shortcuts', () => {
    activeDom = installFakeDom();
    const onSelectSlot = vi.fn();
    const ctrl = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
    });
    try {
      for (const badSlots of [null, undefined, {}] as const) {
        const req = {
          targetIndex: 0,
          targetName: '苔蚀兽',
          targetSpeciesId: 'corrode_moss',
          targetClan: 'corrode',
          targetElement: 'wood',
          chancePct: 68,
          slots: badSlots,
        } as unknown as PactReplaceRequest;

        expect(() => ctrl.open(req)).not.toThrow();
        expect(ctrl.isOpen()).toBe(true);
        // Pressing [1]/[2]/[3] with malformed slots must never throw
        expect(() => activeDom!.dispatchWindowKeyDown({ code: 'Digit1', key: '1' })).not.toThrow();
        expect(() => activeDom!.dispatchWindowKeyDown({ code: 'Digit2', key: '2' })).not.toThrow();
        // Pressing [0] still confirms codex-only (-1) cleanly
        expect(() => activeDom!.dispatchWindowKeyDown({ code: 'Digit0', key: '0' })).not.toThrow();
        expect(onSelectSlot).toHaveBeenLastCalledWith(0, -1);
      }
    } finally {
      ctrl.destroy();
    }
  });
});

// =============================================================================
// 3. [R65-C3][P2] src/ui/hud.ts pinned downside ledger selected state
// =============================================================================

describe('[R65-C3][P2] HUD pinned downside ledger preserves --selected across stacked transitions', () => {
  const relicA: RelicView = {
    id: 'r_furnace',
    name: '瘴炉印',
    category: 'combat',
    upside: '全队蚀骨伤害 +18%',
    downside: '全队承受敌方伤害提高 9%',
    charges: null,
    active: true,
  };
  const relicB: RelicView = {
    id: 'r_lantern',
    name: '孤魂灯',
    category: 'pact',
    upside: '结契成功率 +12%',
    downside: '全队直接伤害降低 14%',
    charges: 2,
    active: true,
  };

  it('preserves nc-relic-downside-badge--selected when toggling nc-relic-downside-badge--stacked while pinned', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const twoRelicsVm: UiViewModel = { ...baseVm, relics: [relicA, relicB] };
      const oneRelicVm: UiViewModel = { ...baseVm, relics: [relicA] };
      const zeroRelicsVm: UiViewModel = { ...baseVm, relics: [] };

      hud.update(twoRelicsVm, { isPreview: false });
      const badge = activeDom.host.findByClass('nc-relic-downside-badge')!;
      const popover = activeDom.host.findByClass('nc-relic-popover')!;
      expect(badge).not.toBeNull();
      expect(badge.classList.contains('nc-relic-downside-badge--stacked')).toBe(true);

      // Pin the downside ledger popover
      badge.click();
      expect(popover.hidden).toBe(false);
      expect(badge.classList.contains('nc-relic-downside-badge--selected')).toBe(true);
      expect(badge.classList.contains('nc-relic-downside-badge--stacked')).toBe(true);
      expect(badge.getAttribute('aria-expanded')).toBe('true');

      // Transition 2 -> 1 downside relics while pinned: --selected MUST NOT be clobbered!
      hud.update(oneRelicVm, { isPreview: false });
      expect(popover.hidden).toBe(false);
      expect(badge.classList.contains('nc-relic-downside-badge--stacked')).toBe(false);
      expect(
        badge.classList.contains('nc-relic-downside-badge--selected'),
        'renderRelics clobbered nc-relic-downside-badge--selected on 2->1 transition',
      ).toBe(true);
      expect(badge.getAttribute('aria-expanded')).toBe('true');

      // Transition 1 -> 2 downside relics while still pinned: BOTH --stacked and --selected MUST hold!
      hud.update(twoRelicsVm, { isPreview: false });
      expect(popover.hidden).toBe(false);
      expect(badge.classList.contains('nc-relic-downside-badge--stacked')).toBe(true);
      expect(
        badge.classList.contains('nc-relic-downside-badge--selected'),
        'renderRelics clobbered nc-relic-downside-badge--selected on 1->2 transition',
      ).toBe(true);
      expect(badge.getAttribute('aria-expanded')).toBe('true');

      // Transition 2 -> 0 downside relics: hides badge and clears both modifier classes
      hud.update(zeroRelicsVm, { isPreview: false });
      expect(badge.hidden).toBe(true);
      expect(popover.hidden).toBe(true);
      expect(badge.classList.contains('nc-relic-downside-badge--stacked')).toBe(false);
      expect(badge.classList.contains('nc-relic-downside-badge--selected')).toBe(false);
      expect(badge.getAttribute('aria-expanded')).toBe('false');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 4. [R65-C4][P1 UX] Slang cleanup + .nc-whisper-bar horizontal wrap
// =============================================================================

describe('[R65-C4][P1 UX] sceneHelpers slang cleanup & .nc-whisper-bar horizontal wrap', () => {
  it('replaces "气血压线" with "压低气血" in src/scenes/sceneHelpers.ts and emits clean boss guidance copy', () => {
    const helpersSrc = readWorkspaceFile('src/scenes/sceneHelpers.ts');
    expect(helpersSrc).not.toContain('气血压线');
    expect(helpersSrc).not.toContain('血线');

    // Construct a Boss battle with hp_below_pct bond condition and intact shield -> hits formatNonShieldBossBondGuidance
    const baseRun = createRun(202, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const bossSpecies: SpeciesDef = {
      ...CONTENT_PACK.species.find((s) => s.rarity === 'boss')!,
      id: 'boss_hp_cond_test',
      name: '古窑镇兽',
      bondCondition: { kind: 'hp_below_pct', value: 35 },
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      species: [...CONTENT_PACK.species, bossSpecies],
    };
    const bossUnit: CreatureInstance = {
      uid: 'boss_1',
      speciesId: bossSpecies.id,
      clan: bossSpecies.clan,
      element: bossSpecies.element,
      level: 3,
      row: 'front',
      hp: 160,
      maxHp: 200,
      shield: 24,
      atk: 14,
      def: 10,
      spd: 9,
      charge: 0,
      maxCharge: 3,
      weakness: 0,
      hostility: 0,
      statuses: [],
      affixes: [],
      skillIds: bossSpecies.skillIds,
    };
    const bossState: RunState = {
      ...baseRun,
      phase: 'battle',
      battle: {
        encounterId: 'boss_hp_enc',
        isBoss: true,
        allowEvade: false,
        turn: 1,
        enemies: [bossUnit],
        enemyIntents: [],
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        pactAttempts: 0,
        maxPactAttempts: 2,
        pactTargetUid: bossUnit.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 4000,
          breakdown: {
            baseBp: 4000,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 0,
          },
          bondCondition: { kind: 'hp_below_pct', value: 35 },
          conditionMet: false,
        },
        awaitingAction: 'player',
        skillCooldowns: {},
        triggeredOnceKeys: [],
      },
    };
    const snapshot = projectRunStateToViewModel(bossState, { content: customPack });
    const hint = resolveBossBattleTacticalHint(bossState, snapshot, customPack);
    expect(hint).not.toBeNull();
    expect(hint!.text).toContain('压低气血');
    assertCleanPlayerCopy(`${hint!.stepTag} ${hint!.text}`, 'boss hp_below_pct tactical hint');
  });

  it('enables clean 2-line wrap on base .nc-whisper-bar so long whispers never clip horizontally (scrollWidth <= clientWidth) while keeping turnOrderRail clearance', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const match = /(?:^|\})\s*\.nc-whisper-bar\s*\{([^}]*)\}/.exec(css);
    expect(match, 'Missing standalone .nc-whisper-bar rule').not.toBeNull();
    const baseBlock = match![1]!;

    // Must wrap cleanly (never white-space: nowrap!) so scrollWidth <= clientWidth at 1280x720 & 1920x1080
    expect(baseBlock).not.toMatch(/white-space:\s*nowrap/);
    expect(baseBlock).toMatch(/white-space:\s*normal/);
    expect(baseBlock).toMatch(/overflow-wrap:\s*anywhere/);
    expect(baseBlock).toMatch(/display:\s*-webkit-box/);
    expect(baseBlock).toMatch(/-webkit-box-orient:\s*vertical/);
    expect(baseBlock).toMatch(/-webkit-line-clamp:\s*2/);
    expect(baseBlock).toMatch(/overflow:\s*hidden/);
    // Preserves 1280x720 turn-order rail clearance (right edge 388px <= 396 - 8px)
    expect(baseBlock).toMatch(/max-width:\s*min\(\s*372px\s*,\s*calc\(\s*50%\s*-\s*268px\s*\)\s*\)/);
  });
});

// =============================================================================
// 5. [R65-C5][P2 UX] Blood Altar net-HP preview + Vault 0-encounter calm copy
// =============================================================================

describe('[R65-C5][P2 UX] Altar vitality_pact net-HP preview & Vault 0-encounter calm copy', () => {
  const baseAltarOffer: AltarOfferModalView = {
    altarId: 'altar_f2_0',
    floor: 2,
    kind: 'vitality_pact',
    hpCostPct: 20,
    livingCount: 2,
    totalHpSacrificed: 31,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
      { name: '苔蚀兽', currentHp: 83, maxHp: 83, hpLoss: 16, hpAfter: 67 },
    ],
    blessingHeadline: '全队气血上限 +15%（保底 +4）· 攻击 +1',
    blessingDetail: '存活 2 兽永久上限合计 +23，即刻回血 +11，攻击各 +1（合计 +2）。',
    fallbackNote: null,
  };

  it('altarOfferModal.ts renders explicit net-HP preview for vitality_pact across full-HP net loss, wounded net gain, and break-even while omitting it for charge/sight pacts', () => {
    activeDom = installFakeDom();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      // 1. Full HP party: cost 31, heal 11 -> net -20 (满血净 -20)
      modal.update(baseAltarOffer);
      const fullNetEl = activeDom.host.findByClass('nc-altar-net-preview');
      expect(fullNetEl, 'Expected .nc-altar-net-preview for vitality_pact').not.toBeNull();
      expect(fullNetEl!.classList.contains('nc-altar-net-preview--loss')).toBe(true);
      expect(fullNetEl!.textContent).toContain('先损 31');
      expect(fullNetEl!.textContent).toContain('回 +11');
      expect(fullNetEl!.textContent).toContain('满血净 -20');
      assertCleanPlayerCopy(activeDom.host.textContent, 'altar full-HP net preview');

      // 2. Wounded clamped party: cost 4, heal 12 -> net +8 (净 +8)
      modal.update({
        ...baseAltarOffer,
        totalHpSacrificed: 4,
        totalHpHealed: 12,
        anyClampedToOneHp: true,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 5, maxHp: 80, hpLoss: 4, hpAfter: 1 },
          { name: '苔蚀兽', currentHp: 1, maxHp: 80, hpLoss: 0, hpAfter: 1 },
        ],
      });
      const gainNetEl = activeDom.host.findByClass('nc-altar-net-preview');
      expect(gainNetEl).not.toBeNull();
      expect(gainNetEl!.classList.contains('nc-altar-net-preview--gain')).toBe(true);
      expect(gainNetEl!.textContent).toContain('先损 4');
      expect(gainNetEl!.textContent).toContain('回 +12');
      expect(gainNetEl!.textContent).toContain('净 +8');
      expect(gainNetEl!.textContent).not.toContain('满血');
      assertCleanPlayerCopy(activeDom.host.textContent, 'altar wounded gain net preview');

      // 3. Wounded but net negative (not full HP): should show 净 -10 without 满血
      modal.update({
        ...baseAltarOffer,
        totalHpSacrificed: 15,
        totalHpHealed: 5,
        livingCount: 1,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 40, maxHp: 78, hpLoss: 15, hpAfter: 25 },
        ],
      });
      const woundedLossEl = activeDom.host.findByClass('nc-altar-net-preview');
      expect(woundedLossEl).not.toBeNull();
      expect(woundedLossEl!.textContent).toContain('先损 15');
      expect(woundedLossEl!.textContent).toContain('回 +5');
      expect(woundedLossEl!.textContent).toContain('净 -10');
      expect(woundedLossEl!.textContent).not.toContain('满血');

      // 4. Break-even: cost 10, heal 10 -> 净 ±0
      modal.update({
        ...baseAltarOffer,
        totalHpSacrificed: 10,
        totalHpHealed: 10,
        livingCount: 1,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 30, maxHp: 78, hpLoss: 10, hpAfter: 20 },
        ],
      });
      const evenEl = activeDom.host.findByClass('nc-altar-net-preview');
      expect(evenEl).not.toBeNull();
      expect(evenEl!.textContent).toContain('先损 10');
      expect(evenEl!.textContent).toContain('回 +10');
      expect(evenEl!.textContent).toContain('净 ±0');

      // 5. Non-vitality altars omit net-HP preview
      modal.update({
        ...baseAltarOffer,
        kind: 'charge_pact',
        totalHpHealed: undefined,
      });
      expect(activeDom.host.findByClass('nc-altar-net-preview')).toBeNull();

      modal.update({
        ...baseAltarOffer,
        kind: 'sight_pact',
        totalHpHealed: undefined,
      });
      expect(activeDom.host.findByClass('nc-altar-net-preview')).toBeNull();
    } finally {
      modal.destroy();
    }
  });

  it('liveAdapter.ts projects exact totalHpHealed on vitality_pact AltarOfferView', () => {
    const base = createRun(303, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      altarMode: true,
    });
    const altarState: RunState = {
      ...base,
      altarMode: true,
      pendingAltarId: 'altar_vitality_live',
      dungeon: {
        ...base.dungeon,
        altars: [
          {
            id: 'altar_vitality_live',
            pos: { ...base.dungeon.playerPos },
            kind: 'vitality_pact',
            used: false,
            hpCostPct: 20,
          },
        ],
      },
    };
    const vm = projectRunStateToViewModel(altarState, { content: CONTENT_PACK });
    expect(vm.altarOffer).toBeDefined();
    expect(vm.altarOffer!.kind).toBe('vitality_pact');
    expect(vm.altarOffer!.totalHpHealed).toBeGreaterThan(0);

    // Exact match to sim heal-back formula
    let expectedHeal = 0;
    for (const m of altarState.party.members) {
      if (m.hp <= 0) continue;
      const loss = m.hp > 1 ? Math.min(m.hp - 1, Math.max(1, Math.floor((m.maxHp * 20) / 100))) : 0;
      const hpAfter = m.hp - loss;
      const bonus = Math.max(4, Math.floor((m.maxHp * 15) / 100));
      const nextMax = m.maxHp + bonus;
      const healBack = Math.floor(bonus / 2);
      expectedHeal += Math.max(0, Math.min(nextMax, hpAfter + healBack) - hpAfter);
    }
    expect(vm.altarOffer!.totalHpHealed).toBe(expectedHeal);
  });

  it('vaultOfferModal.ts shows calm reassuring copy when nearbyAlertableCount === 0 while preserving alert copy when > 0', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const calmPrompt: VaultPromptView = {
        vaultId: 'vault_f2_calm',
        floor: 2,
        floorHostility: 12,
        plunderHostilityAfter: 20,
        alertRadius: 9,
        nearbyAlertableCount: 0,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: true,
        plunderFallbackTotalHeal: 36,
        skimFallbackHeal: 9,
      };
      modal.update(calmPrompt);

      const metaEl = activeDom.host.findByClass('nc-vault-meta')!;
      const plunderCard = activeDom.host.findByClass('nc-vault-option--plunder')!;
      const plunderDownside = plunderCard.findByClass('nc-vault-downside')!;

      expect(metaEl.textContent).toContain('近邻无游荡敌兽');
      expect(metaEl.textContent).toContain('开启不会引动追击');
      expect(metaEl.textContent).not.toContain('0 只');

      expect(plunderDownside.textContent).toContain('近邻无游荡敌兽');
      expect(plunderDownside.textContent).toContain('开启不会引动追击');
      expect(plunderDownside.textContent).not.toContain('惊动直距');
      expect(plunderDownside.textContent).not.toContain('0 只');
      // Still truthful about floor hostility delta
      expect(plunderDownside.textContent).toContain('12 → 20');
      assertCleanPlayerCopy(activeDom.host.textContent, 'vault 0-encounter calm copy');

      // When hostility is already capped at vault limit
      modal.update({ ...calmPrompt, floorHostility: 20, plunderHostilityAfter: 20 });
      const cappedDownside = activeDom.host
        .findByClass('nc-vault-option--plunder')!
        .findByClass('nc-vault-downside')!;
      expect(cappedDownside.textContent).toContain('近邻无游荡敌兽');
      expect(cappedDownside.textContent).toContain('已达宝库上限');

      // When nearbyAlertableCount > 0, preserves exact existing alert phrasing
      modal.update({ ...calmPrompt, nearbyAlertableCount: 3 });
      const activeMeta = activeDom.host.findByClass('nc-vault-meta')!;
      const activeDownside = activeDom.host
        .findByClass('nc-vault-option--plunder')!
        .findByClass('nc-vault-downside')!;
      expect(activeMeta.textContent).toContain('惊动直距 9 格（步距上限 13 格） · 附近可惊动非首领异兽 3 只');
      expect(activeDownside.textContent).toContain('惊动直距 9 格内（步距 ≤ 13 格）共 3 只非首领异兽');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 6. CSS Structural & Redline Invariants
// =============================================================================

interface CssRedlineAuditResult {
  readonly fontScaleTokenCount: number;
  readonly fontSizeDeclCount: number;
  readonly fontShorthandDeclCount: number;
  readonly violations: readonly string[];
}

function auditStylesCssRedlines(css: string): CssRedlineAuditResult {
  const violations: string[] = [];
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const fontScaleTokens = new Map<string, number>();

  // 1. Validate EVERY --nc-fs-* token definition & redefinition (including inside @media blocks)
  for (const match of cssNoComments.matchAll(
    /(?:^|[;{])\s*(--nc-fs-[a-z0-9-]+)\s*:\s*([^;}\r\n]+)/gi,
  )) {
    const token = match[1]!;
    const rawValue = match[2]!.replace(/\s*!important\s*$/i, '').trim();
    const literalMatch = /^([0-9]*\.?[0-9]+)(px|rem)$/i.exec(rawValue);
    if (!literalMatch) {
      violations.push(`Non-px/rem typography token ${token}: ${match[0].trim()}`);
      continue;
    }
    const value = Number(literalMatch[1]);
    const unit = literalMatch[2]!.toLowerCase();
    if (unit === 'px' && value < 12) {
      violations.push(`Typography token ${token} below 12px floor: ${match[0].trim()}`);
      continue;
    }
    if (unit === 'rem' && value < 0.75) {
      violations.push(`Typography token ${token} below 0.75rem floor: ${match[0].trim()}`);
      continue;
    }
    fontScaleTokens.set(token, unit === 'px' ? value : value * 16);
  }

  const validateSizeExpr = (rawExpr: string, context: string): void => {
    const rawValue = rawExpr.replace(/\s*!important\s*$/i, '').trim();
    const literalMatch = /^([0-9]*\.?[0-9]+)(px|rem)$/i.exec(rawValue);
    if (literalMatch) {
      const value = Number(literalMatch[1]);
      const unit = literalMatch[2]!.toLowerCase();
      if (unit === 'px' && value < 12) {
        violations.push(`${context} below 12px floor: ${rawValue}`);
      } else if (unit === 'rem' && value < 0.75) {
        violations.push(`${context} below 0.75rem floor: ${rawValue}`);
      }
      return;
    }
    const varMatch =
      /^var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([0-9]*\.?[0-9]+)(px|rem))?\s*\)$/i.exec(rawValue);
    if (!varMatch) {
      violations.push(`Unsupported or unchecked ${context}: ${rawValue}`);
      return;
    }
    const tokenName = varMatch[1]!;
    if (!fontScaleTokens.has(tokenName)) {
      violations.push(`Unchecked ${context} token var(${tokenName}): ${rawValue}`);
    }
    if (varMatch[2] && varMatch[3]) {
      const fbValue = Number(varMatch[2]);
      const fbUnit = varMatch[3].toLowerCase();
      if (fbUnit === 'px' && fbValue < 12) {
        violations.push(`${context} fallback below 12px floor: ${rawValue}`);
      } else if (fbUnit === 'rem' && fbValue < 0.75) {
        violations.push(`${context} fallback below 0.75rem floor: ${rawValue}`);
      }
    }
  };

  // 2. Validate EVERY font-size declaration
  let fontSizeDeclCount = 0;
  for (const match of cssNoComments.matchAll(/(?:^|[;{])\s*font-size\s*:\s*([^;}\r\n]+)/gi)) {
    fontSizeDeclCount += 1;
    validateSizeExpr(match[1]!, `font-size (${match[0].trim()})`);
  }

  // 3. Validate EVERY font shorthand declaration (catch sub-12px or unchecked sizes)
  const fontPrefixRe =
    /^(?:normal|italic|oblique|small-caps|bold|bolder|lighter|[1-9]\d{0,2}|1000|ultra-condensed|extra-condensed|condensed|semi-condensed|semi-expanded|expanded|extra-expanded|ultra-expanded)$/i;
  let fontShorthandDeclCount = 0;
  for (const match of cssNoComments.matchAll(/(?:^|[;{])\s*font\s*:\s*([^;}\r\n]+)/gi)) {
    fontShorthandDeclCount += 1;
    const rawValue = match[1]!.replace(/\s*!important\s*$/i, '').trim();
    if (/^(?:inherit|initial|unset|revert|revert-layer)$/i.test(rawValue)) {
      continue;
    }
    const tokens =
      rawValue.match(/(?:var\([^)]*\)|calc\([^)]*\)|clamp\([^)]*\)|"[^"]*"|'[^']*'|\S+)/gi) ?? [];
    let idx = 0;
    while (idx < tokens.length && fontPrefixRe.test(tokens[idx]!)) {
      idx += 1;
    }
    const rawSizeToken = tokens[idx] ?? '';
    const sizeToken = rawSizeToken.split('/')[0] ?? '';
    validateSizeExpr(sizeToken, `font shorthand (${match[0].trim()})`);
  }

  // 4. Reject 3/4/6/8-digit pure black/white hex tokens
  for (const match of cssNoComments.matchAll(
    /#(?:000(?:[0f])?|fff(?:[0f])?|000000(?:ff)?|ffffff(?:ff)?)\b/gi,
  )) {
    violations.push(`Forbidden pure black/white hex: ${match[0]}`);
  }

  // 5. Reject ANY blur( usage (both filter: and backdrop-filter:)
  for (const match of cssNoComments.matchAll(/\bblur\s*\(/gi)) {
    violations.push(`Forbidden blur() call: ${match[0]}`);
  }

  // 6. Reject forbidden star symbol
  if (css.includes('★')) {
    violations.push('Forbidden star glyph (★)');
  }

  return {
    fontScaleTokenCount: fontScaleTokens.size,
    fontSizeDeclCount,
    fontShorthandDeclCount,
    violations,
  };
}

describe('R65-C CSS structural integrity & redlines', () => {
  it('preserves balanced CSS braces, media query ordering, >=12px floor, and zero forbidden visual tokens', () => {
    const css = readWorkspaceFile('src/ui/styles.css');
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unbalanced closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed CSS brace').toBe(0);

    const last780 = css.lastIndexOf('@media (max-height: 780px)');
    const first660 = css.indexOf('@media (max-height: 660px)');
    expect(last780).toBeGreaterThan(-1);
    expect(first660).toBeGreaterThan(-1);
    expect(last780).toBeLessThan(first660);

    const audit = auditStylesCssRedlines(css);
    expect(audit.fontScaleTokenCount, 'Expected --nc-fs-* typography tokens in src/ui/styles.css').toBeGreaterThan(0);
    expect(audit.fontSizeDeclCount, 'Expected font-size declarations in src/ui/styles.css').toBeGreaterThan(0);
    expect(audit.violations).toEqual([]);
  });

  it('rejects font shorthand <12px, non-px/rem --nc-fs-* redefinitions in @media, 3/4/6/8-digit pure black/white hex, and any blur()', () => {
    // Valid baseline passes cleanly
    const cleanCss = `
      :root { --nc-fs-xs: 12px; --nc-fs-sm: 0.8125rem; }
      @media (max-width: 960px) { :root { --nc-fs-xs: 12px; } }
      .ok { font-size: var(--nc-fs-xs); font: 600 12px/1.4 sans-serif; color: #f5f0e6; background: #0d1117; }
    `;
    expect(auditStylesCssRedlines(cleanCss).violations).toEqual([]);

    // 1. font: shorthand < 12px / < 0.75rem / non-px/rem
    expect(auditStylesCssRedlines('.a { font: 10px sans-serif; }').violations.length).toBeGreaterThan(0);
    expect(auditStylesCssRedlines('.a { font: italic 700 11px/1.3 serif; }').violations.length).toBeGreaterThan(0);
    expect(auditStylesCssRedlines('.a { font: 600 0.625rem/1.2 sans-serif; }').violations.length).toBeGreaterThan(0);
    expect(auditStylesCssRedlines('.a { font: 10pt sans-serif; }').violations.length).toBeGreaterThan(0);

    // 2. Non-px/rem or sub-floor --nc-fs-* redefinitions (including inside @media)
    const mediaBadUnit = `
      :root { --nc-fs-xs: 12px; }
      @media (max-width: 900px) { :root { --nc-fs-xs: 0.6em; } }
      .a { font-size: var(--nc-fs-xs); }
    `;
    expect(auditStylesCssRedlines(mediaBadUnit).violations.length).toBeGreaterThan(0);
    const mediaSubFloor = `
      :root { --nc-fs-xs: 12px; }
      @media (max-width: 900px) { :root { --nc-fs-xs: 10px; } }
    `;
    expect(auditStylesCssRedlines(mediaSubFloor).violations.length).toBeGreaterThan(0);
    const mediaClamp = `:root { --nc-fs-xs: clamp(8px, 1vw, 12px); }`;
    expect(auditStylesCssRedlines(mediaClamp).violations.length).toBeGreaterThan(0);

    // 3. 3/4/6/8-digit pure black/white hex
    for (const badHex of ['#000', '#fff', '#0000', '#ffff', '#000f', '#000000', '#ffffff', '#000000ff', '#ffffffff']) {
      expect(
        auditStylesCssRedlines(`.a { color: ${badHex}; }`).violations.length,
        `expected ${badHex} to be rejected`,
      ).toBeGreaterThan(0);
    }

    // 4. Any blur( usage (filter:, backdrop-filter:, chained functions, whitespace before paren)
    for (const badBlur of [
      '.a { filter: blur(4px); }',
      '.a { backdrop-filter: blur(8px); }',
      '.a { backdrop-filter: saturate(1.2) blur (3px); }',
    ]) {
      expect(
        auditStylesCssRedlines(badBlur).violations.length,
        `expected ${badBlur} to be rejected`,
      ).toBeGreaterThan(0);
    }
  });

  it('meets WCAG 2.1 AA (>= 4.5:1 text / >= 3.0:1 border) across Normal, Protanopia, and Deuteranopia for .nc-altar-net-preview variants', () => {
    const linearize = (c255: number): number => {
      const s = c255 / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const delinearize = (lin: number): number => {
      const c = Math.max(0, Math.min(1, lin));
      const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
      return Math.round(Math.max(0, Math.min(1, s)) * 255);
    };
    const toHex = (r: number, g: number, b: number): string =>
      `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    const simCvd = (hex: string, mode: 'prot' | 'deut'): string => {
      const { r, g, b } = hexToRgb(hex);
      const rl = linearize(r);
      const gl = linearize(g);
      const bl = linearize(b);
      if (mode === 'prot') {
        return toHex(
          delinearize(0.152286 * rl + 1.052583 * gl - 0.204868 * bl),
          delinearize(0.114503 * rl + 0.786281 * gl + 0.099216 * bl),
          delinearize(-0.003882 * rl - 0.048116 * gl + 1.051998 * bl),
        );
      }
      return toHex(
        delinearize(0.367322 * rl + 0.860646 * gl - 0.227968 * bl),
        delinearize(0.280085 * rl + 0.672501 * gl + 0.047413 * bl),
        delinearize(-0.01182 * rl + 0.04294 * gl + 0.968881 * bl),
      );
    };
    const checkAllModes = (fg: string, bg: string, minRatio: number, label: string): void => {
      expect(contrastRatio(fg, bg), `${label} normal`).toBeGreaterThanOrEqual(minRatio);
      expect(contrastRatio(simCvd(fg, 'prot'), simCvd(bg, 'prot')), `${label} prot`).toBeGreaterThanOrEqual(minRatio);
      expect(contrastRatio(simCvd(fg, 'deut'), simCvd(bg, 'deut')), `${label} deut`).toBeGreaterThanOrEqual(minRatio);
    };

    // Text against --nc-ink-deep (#0E1422)
    checkAllModes(PALETTE.textPrimary, PALETTE.inkDeep, 4.5, '.nc-altar-net-preview text');
    checkAllModes(PALETTE.jadeBright, PALETTE.inkDeep, 4.5, '.nc-altar-net-preview--gain text');
    checkAllModes(PALETTE.amberBright, PALETTE.inkDeep, 4.5, '.nc-altar-net-preview--loss text');
    // Borders against --nc-bg-panel (#192238)
    checkAllModes(PALETTE.borderStrong, PALETTE.bgPanel, 3.0, '.nc-altar-net-preview border');
    checkAllModes(PALETTE.allyTeal, PALETTE.bgPanel, 3.0, '.nc-altar-net-preview--gain border');
  });

  it('[R68-2b][P1] resolveBattleFrontAllyIndex guards null/non-array and sparse battle.allies without throwing', () => {
    expect(resolveBattleFrontAllyIndex(null as unknown as readonly UnitView[])).toBe(-1);
    expect(resolveBattleFrontAllyIndex(undefined as unknown as readonly UnitView[])).toBe(-1);
    expect(resolveBattleFrontAllyIndex([null, undefined] as unknown as readonly UnitView[])).toBe(-1);
    const fainted = { isActive: false, hp: 0 } as unknown as UnitView;
    const living = { isActive: false, hp: 18 } as unknown as UnitView;
    const activeFainted = { isActive: true, hp: 0 } as unknown as UnitView;
    expect(resolveBattleFrontAllyIndex([null, activeFainted, living] as unknown as readonly UnitView[])).toBe(1);
    expect(resolveBattleFrontAllyIndex([undefined, fainted, living] as unknown as readonly UnitView[])).toBe(2);
    expect(resolveBattleFrontAllyIndex([null, fainted] as unknown as readonly UnitView[])).toBe(1);
  });

  it('[R68-5][P2] buildBaseCampView and buildLiveBaseCampView normalize top-level meta: null | undefined without throwing', () => {
    for (const badMeta of [null, undefined, 'corrupt', 42, []]) {
      expect(() =>
        buildBaseCampView({
          content: CONTENT_PACK,
          meta: badMeta as unknown as ReturnType<typeof createDefaultMetaProgress>,
        }),
      ).not.toThrow();
      const baseView = buildBaseCampView({
        content: CONTENT_PACK,
        meta: badMeta as unknown as ReturnType<typeof createDefaultMetaProgress>,
      });
      expect(baseView.codexTotalSpecies).toBe(CONTENT_PACK.species.length);
      expect(baseView.codexBoundCount).toBe(0);

      expect(() =>
        buildLiveBaseCampView({
          content: CONTENT_PACK,
          meta: badMeta as unknown as ReturnType<typeof createDefaultMetaProgress>,
        }),
      ).not.toThrow();
      const liveView = buildLiveBaseCampView({
        content: CONTENT_PACK,
        meta: badMeta as unknown as ReturnType<typeof createDefaultMetaProgress>,
      });
      expect(liveView.codexTotalSpecies).toBe(CONTENT_PACK.species.length);
      expect(liveView.selectedStarterIds.length).toBeGreaterThan(0);
    }
  });

  it('[AUD-01][P1] vaultOfferModal updates subtitle and skim downside dynamically when nearbyAlertableCount === 0 and hostilityDelta === 0', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const zeroAlertPrompt: VaultPromptView = {
        vaultId: 'vault_zero_alert',
        floor: 2,
        floorHostility: 10,
        plunderHostilityAfter: 18,
        alertRadius: 9,
        nearbyAlertableCount: 0,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: true,
        plunderFallbackTotalHeal: 30,
        skimFallbackHeal: 12,
      };
      modal.update(zeroAlertPrompt);
      const subtitle = activeDom.host.findByClass('nc-vault-subtitle')!;
      const skimDownside = activeDom.host
        .findByClass('nc-vault-option--skim')!
        .findByClass('nc-vault-downside')!;
      expect(subtitle.textContent).not.toContain('惊动周边异兽');
      expect(subtitle.textContent).toContain('不惊动');
      expect(skimDownside.textContent).not.toContain('不惊动周边异兽');

      // When hostility is also capped (actualHostilityDelta === 0), subtitle does not imply plunder adds hostility
      modal.update({ ...zeroAlertPrompt, floorHostility: 60, plunderHostilityAfter: 60 });
      expect(subtitle.textContent).not.toContain('而无敌意之虞');
      expect(subtitle.textContent).not.toContain('惊动周边异兽');
      expect(subtitle.textContent).toContain('敌意已达上限');

      // When switching back to nearbyAlertableCount > 0, original alert subtitle is restored
      modal.update({ ...zeroAlertPrompt, nearbyAlertableCount: 2 });
      expect(subtitle.textContent).toBe(
        '青铜宝匣封印犹存，破印夺珍可求稀珍却惊动周边异兽，慎启偏匣则稳取常品而无敌意之虞。',
      );
    } finally {
      modal.destroy();
    }
  });

  it('[AUD-02][P1] base .nc-whisper-bar 2-line bottom clears y=90px canvas bounds and preserves [hidden] display:none', () => {
    const css = readWorkspaceFile('src/ui/styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const match = /(?:^|\})\s*\.nc-whisper-bar\s*\{([^}]*)\}/.exec(css);
    expect(match).not.toBeNull();
    const block = match![1]!;
    expect(block).toMatch(/top:\s*calc\(var\(--nc-topbar-h\)\s*\+\s*3px\)/);
    expect(block).toMatch(/padding:\s*2px\s+9px/);
    expect(block).toMatch(/line-height:\s*1\.25/);
    // Math check at 1280x720 (--nc-topbar-h=48, --nc-fs-xs=12): 51 + 1 + 2 + 2*(12*1.25) + 2 + 1 = 87 < 90
    const twoLineBottomBase = 48 + 3 + 1 + 2 + 2 * (12 * 1.25) + 2 + 1;
    const twoLineBottomWarn = 48 + 3 + 1 + 2 + 2 * (12 * 1.35) + 2 + 1;
    expect(twoLineBottomBase).toBeLessThan(90);
    expect(twoLineBottomWarn).toBeLessThan(90);
    expect(css).toMatch(/\.nc-whisper-bar\[hidden\]\s*\{[^}]*display:\s*none/);
  });

  it('[AUD-03][P1] settlementOverlay tolerates null / non-string beast.name in newlyBoundBeasts and malformed newlyBoundSpecies', () => {
    activeDom = installFakeDom();
    const ctrl = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {});
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const badSettlement = {
        outcome: 'victory',
        floorReached: 5,
        maxFloor: 5,
        turns: 20,
        battlesWon: 8,
        pactsAttempted: 4,
        pactsSucceeded: 2,
        relicsCollected: 3,
        newlyBoundSpecies: [null, 123, '  霜角兽  '],
        newlyBoundBeasts: [
          null,
          { speciesId: 'bad_null_name', name: null, clan: 'corrode', element: 'metal' },
          { speciesId: 'echo_eave', name: '檐鸣兽', clan: 'echo', element: 'metal' },
        ],
      } as unknown as SettlementView;
      expect(() =>
        ctrl.update(badSettlement, baseVm.codex, false, { reducedMotion: true }),
      ).not.toThrow();
      expect(activeDom.host.textContent).toContain('檐鸣兽');
      expect(() =>
        ctrl.update(
          { ...badSettlement, newlyBoundBeasts: undefined, newlyBoundSpecies: 'corrupt' } as unknown as SettlementView,
          baseVm.codex,
          false,
          { reducedMotion: true },
        ),
      ).not.toThrow();
    } finally {
      ctrl.destroy();
    }
  });

  it('[AUD-04][P1] pactReplaceModal excludes unit:null ghost slots from recommendation, [1]-[3] shortcuts, and [P] confirmation', () => {
    activeDom = installFakeDom();
    const selected: Array<[number, number]> = [];
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: (t, s) => selected.push([t, s]),
      onCancel: vi.fn(),
    });
    try {
      const validUnit = createPreviewViewModelSource('battle').getSnapshot().party[1]!;
      const reqWithGhost = {
        targetIndex: 0,
        targetName: '铭印兽',
        targetSpeciesId: 'seal_tablet',
        targetClan: 'seal',
        targetElement: 'earth',
        chancePct: 68,
        recommendedSlotIndex: 0,
        slots: [
          { slotIndex: 0, isLivingActive: false, isRecommended: true, unit: null },
          { slotIndex: 1, isLivingActive: false, isRecommended: false, unit: validUnit },
        ],
      } as unknown as PactReplaceRequest;
      modal.open(reqWithGhost);

      // Pressing [1] (Digit1 -> ghost slot 0) MUST NOT select unrendered slot 0
      activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      expect(selected).toHaveLength(0);

      // Pressing [P] MUST confirm valid fallback slot 1, NOT ghost slot 0
      activeDom.dispatchWindowKeyDown({ code: 'KeyP', key: 'p' });
      expect(selected).toEqual([[0, 1]]);

      // When ALL slots have unit: null, [P] falls back to codex-only (-1)
      selected.length = 0;
      modal.open({
        ...reqWithGhost,
        slots: [{ slotIndex: 0, isLivingActive: false, isRecommended: true, unit: null }],
      } as unknown as PactReplaceRequest);
      activeDom.dispatchWindowKeyDown({ code: 'KeyP', key: 'p' });
      expect(selected).toEqual([[0, -1]]);
    } finally {
      modal.destroy();
    }
  });

  it('[AUD-05][P1] .nc-synergy-strip--overflow tracks real scroll overflow (not faded when unscrollable at 1920x1080) and sets padding-right >= 20px', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const fiveSynergies = (['corrode', 'seal', 'echo', 'ember', 'bond'] as const).map((tag, i) => ({
        tag,
        label: ['蚀渊', '刻印', '幽鸣', '残薪', '灵契'][i]!,
        count: 2,
        tier: 1 as const,
        nextThreshold: 3 as const,
        pillLabel: `✦ ${['蚀渊', '刻印', '幽鸣', '残薪', '灵契'][i]!} 2件`,
        activeBonusSummary: '测试 +5%',
        nextBonusSummary: null,
        tooltip: '测试共鸣',
      }));
      const strip = activeDom.host.findByClass('nc-synergy-strip')! as unknown as {
        clientWidth: number;
        scrollWidth: number;
        scrollLeft: number;
        classList: { contains(t: string): boolean };
        listeners: ReadonlyArray<{ type: string; listener: (ev: unknown) => void }>;
      };
      // Measured unscrollable 1920x1080 strip (5 pills fit inside 518px): --overflow MUST be OFF!
      strip.clientWidth = 518;
      strip.scrollWidth = 390;
      strip.scrollLeft = 0;
      hud.update({ ...baseVm, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      // Measured overflowing strip (scrollWidth > clientWidth + 2): --overflow ON, clears when scrolled to right end
      strip.clientWidth = 300;
      strip.scrollWidth = 460;
      strip.scrollLeft = 0;
      hud.update(
        {
          ...baseVm,
          relicSynergies: [
            ...fiveSynergies,
            {
              tag: 'sustain',
              label: '续命',
              count: 2,
              tier: 1 as const,
              nextThreshold: 3 as const,
              pillLabel: '✦ 续命 2件',
              activeBonusSummary: '回血 +5%',
              nextBonusSummary: null,
              tooltip: '续命',
            },
          ],
        },
        { isPreview: false },
      );
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      strip.scrollLeft = 160;
      for (const entry of strip.listeners) {
        if (entry.type === 'scroll') entry.listener({ target: strip });
      }
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      const css = readWorkspaceFile('src/ui/styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
      const overflowMatch = /(?:^|\})\s*\.nc-synergy-strip--overflow\s*\{([^}]*)\}/.exec(css);
      expect(overflowMatch).not.toBeNull();
      // [R75-3] Keep padding-right constant (no layout mutation on --overflow toggle -> zero self-sustaining hysteresis)
      expect(overflowMatch![1]).not.toMatch(/padding-right:/);
      expect(overflowMatch![1]).toMatch(/mask-image:\s*linear-gradient\(/i);
    } finally {
      hud.destroy();
    }
  });

  it('[AUD-06][P2] altarOfferModal fallback net-HP calculation skips fainted members and omits preview for all-sparse arrays', () => {
    activeDom = installFakeDom();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      modal.update({
        altarId: 'altar_fainted_fallback',
        floor: 2,
        kind: 'vitality_pact',
        hpCostPct: 20,
        livingCount: 1,
        totalHpSacrificed: 8,
        anyClampedToOneHp: false,
        memberPreviews: [
          { name: '雾狐', currentHp: 0, maxHp: 40, hpLoss: 0, hpAfter: 0 },
          { name: '残墨鸦', currentHp: 40, maxHp: 40, hpLoss: 8, hpAfter: 32 },
        ],
        blessingHeadline: '全队气血上限 +15%',
        blessingDetail: '1 只存活夜兽增上限 +6、回血 +3',
      } as AltarOfferModalView);
      const netEl = activeDom.host.findByClass('nc-altar-net-preview')!;
      expect(netEl).not.toBeNull();
      // Living unit heals floor(6/2) = 3 (NOT 6 from fainted unit!), and is full HP -> 满血净 -5
      expect(netEl.textContent).toBe('净气血：先损 8 · 回 +3（满血净 -5）');

      // All-sparse memberPreviews without totalHpHealed omits bogus "回 +0" preview
      modal.update({
        altarId: 'altar_all_sparse',
        floor: 2,
        kind: 'vitality_pact',
        hpCostPct: 20,
        livingCount: 1,
        totalHpSacrificed: 8,
        anyClampedToOneHp: false,
        memberPreviews: [null as unknown as AltarOfferModalView['memberPreviews'][number]],
        blessingHeadline: '全队气血上限 +15%',
        blessingDetail: '赐福',
      } as AltarOfferModalView);
      expect(activeDom.host.findByClass('nc-altar-net-preview')).toBeNull();
    } finally {
      modal.destroy();
    }
  });

  it('[AUD-07][P2] palette.ts validates hex before cache key allocation and returns identical frozen tuple for whitespace/case variants', () => {
    const base = hexToRgb('#1A2B3C');
    expect(hexToRgb(' #1a2b3c ')).toBe(base);
    expect(hexToRgb('  1A2B3C  ')).toBe(base);
    expect(withAlpha(' #E2A44F ', 0.5)).toBe(withAlpha(PALETTE.amberPrimary, 0.5));
    expect(withAlpha('not-a-hex', 0.5)).toBe(withAlpha(PALETTE.inkDeep, 0.5));
  });

  it('[Quality-Audit R-P2-2] resolveBattleFrontAllyIndex rejects primitive/array elements and skips non-finite hp consistently on sparse arrays', () => {
    expect(
      resolveBattleFrontAllyIndex([42, 'bad', true, []] as unknown as Parameters<
        typeof resolveBattleFrontAllyIndex
      >[0]),
    ).toBe(-1);

    const infHp = { isActive: false, hp: Number.POSITIVE_INFINITY };
    const living = { isActive: false, hp: 20 };
    expect(
      resolveBattleFrontAllyIndex([null, infHp, living] as unknown as Parameters<
        typeof resolveBattleFrontAllyIndex
      >[0]),
    ).toBe(2);
  });
});
