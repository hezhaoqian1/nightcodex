import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockCanvasStyle = { cursor: '' };
const mockCanvasEl = { style: mockCanvasStyle };

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: mockCanvasEl };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import { drawCreature } from '../src/render/creatures';
import { PALETTE, contrastRatio, hexToRgb, type RgbTuple } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { RelicView, SanctuaryPromptView, ShrineOfferView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Colorblind & Alpha Compositing Math (Machado 2009 + Viénot 1999)
// =============================================================================

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const PROTANOPIA_MACHADO: Matrix3x3 = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const PROTANOPIA_VIENOT: Matrix3x3 = [
  [0.11238, 0.88762, 0],
  [0.11238, 0.88762, 0],
  [0.00401, -0.00401, 1],
];

const DEUTERANOPIA_MACHADO: Matrix3x3 = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

function srgbToLinear(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function linearToSrgb(linear: number): number {
  const clamped = Math.max(0, Math.min(1, linear));
  const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(encoded * 255)));
}

function rgbToHex(rgb: RgbTuple): string {
  const b = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${b(rgb.r)}${b(rgb.g)}${b(rgb.b)}`;
}

function compositeRgbaOverHex(fg: RgbTuple, alpha: number, bgHex: string): string {
  const bg = hexToRgb(bgHex);
  return rgbToHex({
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  });
}

function simulateCvdHex(hex: string, m: Matrix3x3): string {
  const { r, g, b } = hexToRgb(hex);
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  return rgbToHex({
    r: linearToSrgb(m[0][0] * lr + m[0][1] * lg + m[0][2] * lb),
    g: linearToSrgb(m[1][0] * lr + m[1][1] * lg + m[1][2] * lb),
    b: linearToSrgb(m[2][0] * lr + m[2][1] * lg + m[2][2] * lb),
  });
}

function extractAllMediaBlocks(css: string, headerRe: RegExp): string[] {
  const out: string[] = [];
  const globalRe = new RegExp(headerRe.source, headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`);
  for (const m of css.matchAll(globalRe)) {
    if (m.index === undefined) continue;
    const open = css.indexOf('{', m.index);
    if (open < 0) continue;
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          out.push(css.slice(open + 1, i));
          break;
        }
      }
    }
  }
  return out;
}

// =============================================================================
// Minimal Instrumented Headless DOM Harness
// =============================================================================

interface WinListenerEntry {
  readonly type: string;
  readonly fn: (ev: unknown) => void;
  readonly capture: boolean;
}

interface LayoutHooks {
  scrollHeight: number;
  clientHeight: number;
  layoutReads: number;
}

class FakeEl {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public isContentEditable = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public isConnected = true;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeEl[] = [];
  public readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  public parentNode: FakeEl | null = null;
  private _textContent = '';
  private readonly hooks?: LayoutHooks;

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string, hooks?: LayoutHooks) {
    this.tagName = tagName.toUpperCase();
    this.hooks = hooks;
  }

  public get scrollHeight(): number {
    if (this.hooks && this.classList.contains('nc-codex-detail-pane')) {
      this.hooks.layoutReads += 1;
      return this.hooks.scrollHeight;
    }
    return 0;
  }

  public get clientHeight(): number {
    if (this.hooks && this.classList.contains('nc-codex-detail-pane')) {
      this.hooks.layoutReads += 1;
      return this.hooks.clientHeight;
    }
    return 0;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(v: string) {
    this._textContent = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeEl>(c: T): T {
    c.parentNode = this;
    this.children.push(c);
    return c;
  }

  public removeChild(c: FakeEl): void {
    const idx = this.children.indexOf(c);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      c.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public click(): void {
    const ev = { target: this, currentTarget: this as FakeEl, preventDefault() {}, stopPropagation() {} };
    let cur: FakeEl | null = this;
    while (cur !== null) {
      ev.currentTarget = cur;
      for (const fn of cur.listeners.get('click') ?? []) {
        fn(ev);
      }
      cur = cur.parentNode;
    }
  }

  public focus(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc) doc.activeElement = this;
  }

  public blur(): void {}

  public closest(selector: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      if (selector === '[hidden]' && cur.hidden) return cur;
      if (selector === 'button[data-species-id]' && cur.tagName === 'BUTTON' && typeof cur.dataset.speciesId === 'string') return cur;
      if (selector.includes('.nc-codex-card') && cur.classList.contains('nc-codex-card')) return cur;
      if (selector.startsWith('.') && cur.classList.contains(selector.slice(1))) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = [];
    const visit = (node: FakeEl): void => {
      if (selector === '[role="dialog"]' && node.getAttribute('role') === 'dialog') {
        out.push(node);
      } else if (selector.startsWith('.') && node.classList.contains(selector.slice(1))) {
        out.push(node);
      }
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    return new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
            return () => ({ addColorStop: noop });
          }
          if (prop === 'measureText') return () => ({ width: 40 });
          if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
          return noop;
        },
        set() {
          return true;
        },
      },
    ) as unknown as CanvasRenderingContext2D;
  }
}

const GLOBAL_KEYS = ['document', 'window', 'Element', 'HTMLElement', 'HTMLButtonElement', 'Node'] as const;

interface InstalledDom {
  readonly host: FakeEl;
  readonly doc: { activeElement: FakeEl | null; querySelectorAll: (sel: string) => FakeEl[] };
  readonly winListeners: WinListenerEntry[];
  readonly rafQueue: Array<() => void>;
  readonly hooks: LayoutHooks;
  readonly dispatchWindowKey: (ev: Record<string, unknown>) => { defaultPrevented: boolean; propagationStopped: boolean };
  readonly restore: () => void;
}

function installDom(): InstalledDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }
  const hooks: LayoutHooks = { scrollHeight: 923, clientHeight: 527, layoutReads: 0 };
  const host = new FakeEl('div', hooks);
  const winListeners: WinListenerEntry[] = [];
  const rafQueue: Array<() => void> = [];

  const fakeDoc = {
    activeElement: null as FakeEl | null,
    head: new FakeEl('head', hooks),
    body: host,
    visibilityState: 'visible',
    createElement(tag: string) {
      return new FakeEl(tag, hooks);
    },
    getElementById() {
      return null;
    },
    querySelectorAll(sel: string) {
      return host.querySelectorAll(sel);
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const fakeWin = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    location: { search: '' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener(type: string, fn: (ev: unknown) => void, options?: boolean | { capture?: boolean }) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      winListeners.push({ type, fn, capture });
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, options?: boolean | { capture?: boolean }) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const idx = winListeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    requestAnimationFrame(cb: () => void) {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout,
  };

  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeEl, configurable: true, writable: true });

  return {
    host,
    doc: fakeDoc,
    winListeners,
    rafQueue,
    hooks,
    dispatchWindowKey(overrides: Record<string, unknown>) {
      let defaultPrevented = false;
      let propagationStopped = false;
      const ev = {
        code: '',
        key: '',
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        target: host,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          propagationStopped = true;
        },
        ...overrides,
      };
      for (const entry of [...winListeners].filter((l) => l.type === 'keydown' && l.capture)) {
        if (propagationStopped) break;
        entry.fn(ev);
      }
      if (!propagationStopped) {
        for (const entry of [...winListeners].filter((l) => l.type === 'keydown' && !l.capture)) {
          if (propagationStopped) break;
          entry.fn(ev);
        }
      }
      return { defaultPrevented, propagationStopped };
    },
    restore() {
      for (const k of GLOBAL_KEYS) {
        const d = prev.get(k);
        if (d === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, d);
      }
    },
  };
}

function makeBattleRunState(seed = 3): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved)!;
  const dirs: ReadonlyArray<{ readonly n: Direction; readonly dx: number; readonly dy: number }> = [
    { n: 'right', dx: 1, dy: 0 },
    { n: 'left', dx: -1, dy: 0 },
    { n: 'down', dx: 0, dy: 1 },
    { n: 'up', dx: 0, dy: -1 },
  ];
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set([`${d.playerPos.x},${d.playerPos.y}`]);
  let moves: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      moves = cur.path;
      break;
    }
    for (const dir of dirs) {
      const nx = cur.x + dir.dx;
      const ny = cur.y + dir.dy;
      const k = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(k)
      ) {
        seen.add(k);
        q.push({ x: nx, y: ny, path: [...cur.path, dir.n] });
      }
    }
  }
  for (const mv of moves) {
    state = step(state, { type: 'move', dir: mv }, CONTENT_PACK);
    if (state.phase === 'battle') break;
  }
  return state;
}

function makeRelicOptions(count: number): readonly RelicView[] {
  return CONTENT_PACK.relics.slice(0, count).map((r) => ({
    id: r.id,
    name: r.name,
    category: r.category,
    upside: r.upsideSummary,
    downside: r.downsideSummary,
    charges: null,
    active: true,
  }));
}

let activeDom: InstalledDom | null = null;
afterEach(() => {
  mockCanvasStyle.cursor = '';
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// R33 Strict Audit Reproduction Tests (RED before fix -> GREEN after fix)
// =============================================================================

describe('R33 Strict Quality Audit Fixes (3xP1 + 4xP2 + live 16781 Codex scroll-cue fix)', () => {
  it('P1-1a: KeyC is blocked & default-prevented while Shrine, Sanctuary, or Pact-Replace modal is open (and toggleCodex refuses to stack/close them)', () => {
    activeDom = installDom();
    const scene = new ExploreScene() as unknown as Record<string, unknown>;
    const codexOpenSpy = vi.fn();
    const pactCloseSpy = vi.fn();
    let shrineOpen = false;
    let sanctuaryOpen = false;
    let pactOpen = false;

    scene.codexModal = { isOpen: () => false, open: codexOpenSpy, close: vi.fn() };
    scene.settlementOverlay = { isOpen: () => false };
    scene.shrineOfferModal = { isOpen: () => shrineOpen };
    scene.sanctuaryModal = { isOpen: () => sanctuaryOpen };
    scene.pactReplaceModal = { isOpen: () => pactOpen, close: pactCloseSpy };
    scene.hud = { clearSkillInspect: vi.fn() };
    scene.audio = { playCue: vi.fn(), unlock: vi.fn(), isUnlocked: () => true };
    scene.battleEntrance = { isActive: () => false };
    scene.currentVm = createPreviewViewModelSource('dungeon').getSnapshot();

    const onKeyDown = scene.onKeyDown as (ev: KeyboardEvent) => void;
    const toggleCodex = scene.toggleCodex as () => void;

    const checkModalBlocksKeyC = (label: string, enable: () => void, reset: () => void) => {
      codexOpenSpy.mockClear();
      pactCloseSpy.mockClear();
      enable();

      let prevented = false;
      onKeyDown.call(scene, {
        code: 'KeyC',
        key: 'c',
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: activeDom!.host,
        preventDefault: () => {
          prevented = true;
        },
      } as unknown as KeyboardEvent);

      expect(prevented, `${label}: KeyC must call preventDefault so hud.ts cannot open Codex`).toBe(true);
      expect(codexOpenSpy, `${label}: KeyC must not open Codex`).not.toHaveBeenCalled();

      toggleCodex.call(scene);
      expect(codexOpenSpy, `${label}: toggleCodex() must not stack Codex on top`).not.toHaveBeenCalled();
      expect(pactCloseSpy, `${label}: toggleCodex() must not silently close Pact-Replace`).not.toHaveBeenCalled();

      reset();
    };

    checkModalBlocksKeyC('ShrineOffer', () => (shrineOpen = true), () => (shrineOpen = false));
    checkModalBlocksKeyC('Sanctuary', () => (sanctuaryOpen = true), () => (sanctuaryOpen = false));
    checkModalBlocksKeyC('PactReplace', () => (pactOpen = true), () => (pactOpen = false));
  });

  it('P1-1b: Shrine & Sanctuary capture listeners yield when a higher dialog is open or when typing inside an editable input', () => {
    activeDom = installDom();
    const shrinePick = vi.fn();
    const shrineSkip = vi.fn();
    const sanctuaryChoose = vi.fn();

    const shrine = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: shrinePick,
      onSkip: shrineSkip,
    });
    const sanctuary = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: sanctuaryChoose,
    });

    const offer: ShrineOfferView = { shrineId: 's1', options: makeRelicOptions(2) };
    const sanctOffer: SanctuaryPromptView = {
      sanctuaryId: 'san1',
      floor: 1,
      floorHostility: 10,
      livingCount: 3,
      faintedCount: 0,
      partyCount: 3,
      kindleLivingHealPct: 45,
      kindleRevivePct: 35,
      kindleHostilityDelta: 10,
      kindleTotalHeal: 20,
      meditateHostilityRelief: 15,
      meditateActualHostilityDelta: -10,
      meditateLivingHealPct: 15,
      meditateTotalHeal: 10,
      meditateChargeGain: 1,
    };
    shrine.update(offer);

    // Case 1: Higher dialog (e.g. Codex) mounted later and visible in the same container
    const higherDialog = new FakeEl('div');
    higherDialog.setAttribute('role', 'dialog');
    const searchInput = new FakeEl('input');
    higherDialog.appendChild(searchInput);
    activeDom.host.appendChild(higherDialog);
    searchInput.focus();

    for (const k of [
      { code: 'Digit1', key: '1' },
      { code: 'Digit2', key: '2' },
      { code: 'Digit0', key: '0' },
      { code: 'KeyS', key: 's' },
      { code: 'Tab', key: 'Tab' },
    ]) {
      const res = activeDom.dispatchWindowKey({ ...k, target: searchInput });
      expect(res.defaultPrevented, `Shrine must not intercept ${k.key} while higher dialog/input is active`).toBe(false);
    }
    expect(shrinePick).not.toHaveBeenCalled();
    expect(shrineSkip).not.toHaveBeenCalled();

    // Case 2: Same defensive check for Sanctuary modal
    shrine.update(null);
    sanctuary.update(sanctOffer);
    for (const k of [
      { code: 'Digit1', key: '1' },
      { code: 'Digit2', key: '2' },
      { code: 'KeyS', key: 's' },
      { code: 'Tab', key: 'Tab' },
    ]) {
      const res = activeDom.dispatchWindowKey({ ...k, target: searchInput });
      expect(res.defaultPrevented, `Sanctuary must not intercept ${k.key} while higher dialog/input is active`).toBe(false);
    }
    expect(sanctuaryChoose).not.toHaveBeenCalled();

    shrine.destroy();
    sanctuary.destroy();
  });

  it('P1-2: handleStagePointerDown rejects right-click (no accidental turn loss) and rejects DOM overlay click-through (no entrance skip or target switch)', () => {
    activeDom = installDom();
    const battleState = makeBattleRunState(3);
    expect(battleState.phase).toBe('battle');

    const scene = new ExploreScene() as unknown as Record<string, unknown>;
    const vm = projectRunStateToViewModel(battleState, { content: CONTENT_PACK });
    const dispatchSpy = vi.fn();
    const skipEntranceSpy = vi.fn();
    const selectTargetSpy = vi.fn();
    const audioUnlockSpy = vi.fn();

    scene.currentVm = vm;
    scene.runState = battleState;
    scene.isPreview = false;
    scene.dispatch = dispatchSpy;
    scene.skipBattleEntrance = skipEntranceSpy;
    scene.selectBattleTarget = selectTargetSpy;
    scene.unlockAudioIfNeeded = audioUnlockSpy;
    scene.battleEntrance = { isActive: () => false };
    scene.codexModal = { isOpen: () => false };
    scene.settlementOverlay = { isOpen: () => false };
    scene.shrineOfferModal = { isOpen: () => false };
    scene.sanctuaryModal = { isOpen: () => false };
    scene.pactReplaceModal = { isOpen: () => false };

    const handleDown = scene.handleStagePointerDown as (pointer: unknown) => void;
    const backAllyPos = BATTLE_STAGE_SLOTS.allyBackSlots[0]!;
    const foePos = BATTLE_STAGE_SLOTS.foeFront;

    // 1. Right-clicking living back-row ally [2] must NOT dispatch switch_active (turn loss!)
    handleDown({
      x: backAllyPos.x,
      y: backAllyPos.y,
      button: 2,
      rightButtonDown: () => true,
      event: { target: mockCanvasEl },
    });
    expect(dispatchSpy).not.toHaveBeenCalled();

    // 2. Clicking a DOM overlay element (e.g. .nc-relic-popover) over back-row ally or foe must NOT click through
    const overlayEl = new FakeEl('div');
    handleDown({
      x: backAllyPos.x,
      y: backAllyPos.y,
      button: 0,
      rightButtonDown: () => false,
      event: { target: overlayEl },
    });
    expect(dispatchSpy).not.toHaveBeenCalled();

    // 3. Clicking a topbar DOM button during active battleEntrance must NOT abort entrance
    scene.battleEntrance = { isActive: () => true };
    const topbarBtn = new FakeEl('button');
    handleDown({
      x: foePos.x,
      y: foePos.y,
      button: 0,
      rightButtonDown: () => false,
      event: { target: topbarBtn },
    });
    expect(skipEntranceSpy).not.toHaveBeenCalled();

    // 4. Primary click directly on canvas DOES skip entrance, and when idle DOES switch back-row ally
    handleDown({
      x: foePos.x,
      y: foePos.y,
      button: 0,
      rightButtonDown: () => false,
      event: { target: mockCanvasEl },
    });
    expect(skipEntranceSpy).toHaveBeenCalledTimes(1);

    scene.battleEntrance = { isActive: () => false };
    handleDown({
      x: backAllyPos.x,
      y: backAllyPos.y,
      button: 0,
      rightButtonDown: () => false,
      event: { target: mockCanvasEl },
    });
    expect(dispatchSpy).toHaveBeenCalledWith({ type: 'switch_active', memberIndex: 1 });
  });

  it('P1-3: narrows .nc-minimap-panel to 188px at @media (max-width: 1200px) so roamerScoutPill clears across 1121-1200x720 while preserving 204px at 1280x720 and 170px at <=1120px', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');

    // Base desktop stays 204px for 1280x720 single-row telemetry
    const baseMinimap = /\.nc-minimap-panel\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(baseMinimap).toMatch(/width:\s*204px/);

    // Narrow desktop @media (max-width: 1200px) restores 188px width (logical left 1047.07px > 1044px at 1121x720)
    const idx1200 = css.search(/@media\s*\(\s*max-width:\s*1200px\s*\)/);
    const blocks1200 = extractAllMediaBlocks(css, /@media\s*\(\s*max-width:\s*1200px\s*\)/);
    expect(idx1200).toBeGreaterThan(-1);
    expect(blocks1200.join('\n')).toMatch(/\.nc-minimap-panel\s*\{[^}]*width:\s*188px/);

    // Exact Phaser.Scale.FIT clearance math at 1121x720 with 188px minimap + 16px right padding = 204px
    const logicalLeftAt1121 = ((1121 - (188 + 16)) * 1280) / 1121;
    expect(logicalLeftAt1121).toBeGreaterThan(1044);

    // Trailing compact @media (max-width: 1120px), (max-height: 680px) appears AFTER 1200px and restores 170px
    const idxLastCompact = css.lastIndexOf('@media (max-width: 1120px), (max-height: 680px)');
    expect(idxLastCompact).toBeGreaterThan(idx1200);
    const compactBlocks = extractAllMediaBlocks(css, /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/);
    const trailingCompact = compactBlocks[compactBlocks.length - 1] ?? '';
    expect(trailingCompact).toMatch(/\.nc-minimap-panel\s*\{[^}]*width:\s*170px/);
  });

  it('P2-1: syncBattleStageHoverValidity clears stale pointer cursor when clickable living foes drop from 2 to 1', () => {
    activeDom = installDom();
    const previewVm = createPreviewViewModelSource('battle').getSnapshot();
    expect(previewVm.battle).not.toBeNull();
    expect(previewVm.battle!.foes.filter((e) => e.hp > 0).length).toBeGreaterThanOrEqual(2);

    const scene = new ExploreScene() as unknown as Record<string, unknown>;
    scene.currentVm = previewVm;
    scene.battleEntrance = { isActive: () => false };
    scene.codexModal = { isOpen: () => false };
    scene.settlementOverlay = { isOpen: () => false };
    scene.shrineOfferModal = { isOpen: () => false };
    scene.sanctuaryModal = { isOpen: () => false };
    scene.pactReplaceModal = { isOpen: () => false };

    const handleMove = scene.handleStagePointerMove as (pointer: unknown) => void;
    const syncHover = scene.syncBattleStageHoverValidity as () => void;

    // Hover over front living enemy while 2 foes are alive -> cursor becomes 'pointer'
    handleMove({ x: BATTLE_STAGE_SLOTS.foeFront.x, y: BATTLE_STAGE_SLOTS.foeFront.y });
    expect(mockCanvasStyle.cursor).toBe('pointer');

    // Now reduce living foes to 1 without moving the mouse and sync hover validity
    const soloVm: UiViewModel = {
      ...previewVm,
      battle: {
        ...previewVm.battle!,
        foes: previewVm.battle!.foes.map((e, i) => (i === 0 ? e : { ...e, hp: 0 })),
      },
    };
    scene.currentVm = soloVm;
    syncHover.call(scene);

    expect(mockCanvasStyle.cursor).toBe('');
  });

  it('P2-2: .nc-relic-panel--empty border (>=3.0:1) and .nc-enrage-pill / .nc-settlement-badge--defeat text (>=4.5:1) pass WCAG 2.1 AA across Normal, Protanopia (Machado & Vienot) & Deuteranopia', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');

    // 1. .nc-relic-panel--empty uses solid --nc-border-strong without opacity reduction
    const emptyPanelBlock = /\.nc-relic-panel--empty\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(emptyPanelBlock).not.toMatch(/opacity:\s*0\.\d+/);
    expect(emptyPanelBlock).toMatch(/border-color:\s*var\(--nc-border-strong\)/);

    const borderHex = PALETTE.borderStrong;
    for (const bg of [PALETTE.bgPanel, PALETTE.bgIndigo]) {
      expect(contrastRatio(borderHex, bg)).toBeGreaterThanOrEqual(3.0);
      expect(
        contrastRatio(simulateCvdHex(borderHex, PROTANOPIA_MACHADO), simulateCvdHex(bg, PROTANOPIA_MACHADO)),
      ).toBeGreaterThanOrEqual(3.0);
      expect(
        contrastRatio(simulateCvdHex(borderHex, PROTANOPIA_VIENOT), simulateCvdHex(bg, PROTANOPIA_VIENOT)),
      ).toBeGreaterThanOrEqual(3.0);
      expect(
        contrastRatio(simulateCvdHex(borderHex, DEUTERANOPIA_MACHADO), simulateCvdHex(bg, DEUTERANOPIA_MACHADO)),
      ).toBeGreaterThanOrEqual(3.0);
    }

    // 2. .nc-enrage-pill and .nc-settlement-badge--defeat pass >= 4.5:1 in all vision modes
    const checkCoralPill = (selectorName: string, selectorRe: RegExp) => {
      const block = selectorRe.exec(css)?.[1] ?? '';
      expect(block.length, `${selectorName} rule found`).toBeGreaterThan(0);
      const bgAlphaMatch = /background:\s*rgba\(\s*230\s*,\s*141\s*,\s*128\s*,\s*([0-9.]+)\s*\)/.exec(block);
      expect(bgAlphaMatch, `${selectorName} uses coral tint rgba`).not.toBeNull();
      const alpha = Number.parseFloat(bgAlphaMatch![1]!);
      const fgHex = block.includes('var(--nc-amber-bright)') ? PALETTE.amberBright : PALETTE.dangerCoral;
      const coralRgb = hexToRgb(PALETTE.dangerCoral);

      for (const baseSurface of [PALETTE.bgPanel, PALETTE.bgIndigo]) {
        const bgHex = compositeRgbaOverHex(coralRgb, alpha, baseSurface);
        expect(contrastRatio(fgHex, bgHex), `${selectorName} Normal on ${baseSurface}`).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(simulateCvdHex(fgHex, PROTANOPIA_MACHADO), simulateCvdHex(bgHex, PROTANOPIA_MACHADO)),
          `${selectorName} Machado Protan on ${baseSurface}`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(simulateCvdHex(fgHex, PROTANOPIA_VIENOT), simulateCvdHex(bgHex, PROTANOPIA_VIENOT)),
          `${selectorName} Vienot Protan on ${baseSurface}`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(simulateCvdHex(fgHex, DEUTERANOPIA_MACHADO), simulateCvdHex(bgHex, DEUTERANOPIA_MACHADO)),
          `${selectorName} Machado Deutan on ${baseSurface}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    };

    checkCoralPill('.nc-enrage-pill', /\.nc-enrage-pill\s*\{([^}]*)\}/);
    checkCoralPill('.nc-settlement-badge--defeat', /\.nc-settlement-badge--defeat\s*\{([^}]*)\}/);
  });

  it('P2-3: creatures.ts performs zero gradient & zero cache-hit closure allocations on frames 2..5 across all 4 clans + Boss + Hit-Flash', () => {
    const creaturesSrc = fs.readFileSync(path.resolve('src/render/creatures.ts'), 'utf8');
    // Zero per-call closure factory pattern on cache hit & raised cache ceiling >= 256
    expect(creaturesSrc).not.toMatch(/getCachedGradient\s*\(\s*ctx\s*,[^)]*,\s*\(\s*\)\s*=>/);
    const capMatch = /MAX_CACHED_GRADIENTS_PER_CTX\s*=\s*(\d+)/.exec(creaturesSrc);
    expect(Number.parseInt(capMatch?.[1] ?? '0', 10)).toBeGreaterThanOrEqual(256);

    let linCount = 0;
    let radCount = 0;
    const fakeGrad = { addColorStop() {} };
    const ctx = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'createLinearGradient') return () => ((linCount += 1), fakeGrad);
          if (prop === 'createRadialGradient') return () => ((radCount += 1), fakeGrad);
          if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
          return () => {};
        },
        set() {
          return true;
        },
      },
    ) as unknown as CanvasRenderingContext2D;

    // Pick 1 representative from every clan (corrode, seal, echo, ember) + 2 extra
    const clans = ['corrode', 'seal', 'echo', 'ember'] as const;
    const sample = clans.map((c) => CONTENT_PACK.species.find((s) => s.clan === c)!);

    for (let frame = 0; frame < 5; frame += 1) {
      linCount = 0;
      radCount = 0;
      for (let i = 0; i < sample.length; i += 1) {
        const sp = sample[i]!;
        drawCreature(
          ctx,
          {
            speciesId: sp.id,
            clan: sp.clan,
            element: sp.element,
            isBoss: i === 0,
            hitFlash: i === 1 ? 0.5 : 0,
          },
          120,
          120,
          120,
          frame * 0.016,
        );
      }
      if (frame === 0) {
        expect(linCount + radCount, 'frame 0 warms gradient cache').toBeGreaterThan(0);
      } else {
        expect(linCount, `frame ${frame} linear gradients`).toBe(0);
        expect(radCount, `frame ${frame} radial gradients`).toBe(0);
      }
    }
  });

  it('P2-4: trailing 1120px/680px restores 440px popover width after 1220px rule, and 780px blocked 2-line impact fits comfortably inside max-height: 122px without clipping or back-row overlap', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');

    // 1. Trailing compact block after @media (max-width: 1220px) restores width: min(440px, 100%)
    const idx1220 = css.search(/@media\s*\(\s*max-width:\s*1220px\s*\)/);
    const idxLastCompact = css.lastIndexOf('@media (max-width: 1120px), (max-height: 680px)');
    expect(idx1220).toBeGreaterThan(-1);
    expect(idxLastCompact).toBeGreaterThan(idx1220);
    const compactBlocks = extractAllMediaBlocks(css, /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/);
    const trailingCompact = compactBlocks[compactBlocks.length - 1] ?? '';
    expect(trailingCompact).toMatch(/\.nc-skill-popover\s*\{[^}]*width:\s*min\(\s*440px\s*,\s*100%\s*\)/);

    // 2. Inside @media (max-height: 780px), preserve R44-R2 max-height: 122px (zero dead overflow-y: auto) while keeping tightened badge/status/matchup line-heights
    const block780 = extractAllMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)[0] ?? '';
    expect(block780).toMatch(/\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{[^}]*max-height:\s*122px/);
    expect(block780).not.toMatch(/\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{[^}]*overflow-y:\s*auto/);
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-pop-badge\s*\{[^}]*line-height:\s*1\.2/);
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-pop-status\s*\{[^}]*line-height:\s*1\.18/);
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-impact-matchup\s*\{[^}]*line-height:\s*1\.2/);
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-popover-impact\s*\{[^}]*gap:\s*1px\s+6px/);
  });

  it('Live-16781-Bonus: codexModal clears stale nc-codex-detail-pane--has-more-below immediately when switching to an undiscovered species without synchronous layout reads', () => {
    activeDom = installDom();
    const codexVm = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement);
    modal.open(codexVm);

    // Flush initial rAF on tall discovered species -> --has-more-below becomes true
    while (activeDom.rafQueue.length > 0) activeDom.rafQueue.shift()!();
    const detailPane = activeDom.host.querySelectorAll('.nc-codex-detail-pane')[0]!;
    expect(detailPane.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(true);

    // Find an undiscovered card button and click it
    const undiscoveredBtn = activeDom.host.querySelectorAll('.nc-codex-card--undiscovered')[0]!;
    expect(undiscoveredBtn).toBeDefined();

    activeDom.hooks.scrollHeight = 527;
    activeDom.hooks.clientHeight = 527;
    const readsBefore = activeDom.hooks.layoutReads;

    undiscoveredBtn.click();

    // Immediately (before rAF fires!) the undiscovered detail rendered and stale scroll-fade class is cleared with ZERO sync layout reads
    expect(detailPane.textContent).toContain('未知之兽');
    expect(activeDom.hooks.layoutReads).toBe(readsBefore);
    expect(detailPane.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(false);

    modal.destroy();
  });
});
