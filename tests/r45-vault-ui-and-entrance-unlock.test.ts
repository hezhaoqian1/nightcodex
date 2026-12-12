import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
      public readonly game = { canvas: null };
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
import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_ENTRANCE_MS, BattleEntranceDirector } from '../src/render/battleEntrance';
import type { RoomMarker } from '../src/render/coords';
import { drawRoomMarker } from '../src/render/emblems';
import { contrastRatio, PALETTE } from '../src/render/palette';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type Direction,
  type DungeonFloor,
  type RunState,
  type TileKind,
  type VaultChoice,
  type VaultNode,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type { UiViewModel, VaultPromptView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM + Recording Canvas2D Harness
// =============================================================================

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
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private _textContent = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, false);
      }
    },
    contains: (token: string): boolean =>
      this.className.split(/\s+/).filter(Boolean).includes(token),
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
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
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

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of [...this.children]) this.removeChild(c);
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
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

  public click(): void {
    const ev = {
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
      if (entry.type === 'click') entry.listener(ev);
    }
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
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
        if (parts.some((p) => child.matches(p))) found.push(child);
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

  public getContext(): CanvasRenderingContext2D {
    return createRecordingCanvas().ctx;
  }
}

interface CanvasRecord {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillStyles: string[];
  readonly strokeStyles: string[];
  readonly nonFinite: string[];
  readonly saveDepth: () => number;
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly drawCalls: () => number;
}

function createRecordingCanvas(): CanvasRecord {
  let depth = 0;
  let saves = 0;
  let restores = 0;
  let draws = 0;
  let fillStyle = '';
  let strokeStyle = '';
  const fillStyles: string[] = [];
  const strokeStyles: string[] = [];
  const nonFinite: string[] = [];

  const check = (op: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${op}:${String(v)}`);
    }
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      depth += 1;
      saves += 1;
    },
    restore() {
      depth -= 1;
      restores += 1;
    },
    setTransform() {},
    translate(x: number, y: number) {
      check('translate', [x, y]);
    },
    scale(x: number, y: number) {
      check('scale', [x, y]);
    },
    rotate(a: number) {
      check('rotate', [a]);
    },
    setLineDash() {},
    clearRect(x: number, y: number, w: number, h: number) {
      check('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', [x, y, w, h]);
      draws += 1;
      fillStyles.push(fillStyle);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', [x, y, w, h]);
      draws += 1;
      strokeStyles.push(strokeStyle);
    },
    drawImage() {
      draws += 1;
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      check('moveTo', [x, y]);
    },
    lineTo(x: number, y: number) {
      check('lineTo', [x, y]);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      check('quadraticCurveTo', [cpx, cpy, x, y]);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      check('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      check('arc', [x, y, r, s, e]);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      check('ellipse', [x, y, rx, ry, rot, s, e]);
    },
    rect(x: number, y: number, w: number, h: number) {
      check('rect', [x, y, w, h]);
    },
    clip() {},
    fill() {
      draws += 1;
      fillStyles.push(fillStyle);
    },
    stroke() {
      draws += 1;
      strokeStyles.push(strokeStyle);
    },
    fillText(_t: string, x: number, y: number) {
      check('fillText', [x, y]);
      draws += 1;
      fillStyles.push(fillStyle);
    },
    strokeText(_t: string, x: number, y: number) {
      check('strokeText', [x, y]);
      draws += 1;
      strokeStyles.push(strokeStyle);
    },
    measureText(t: string) {
      return { width: t.length * 8 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fillStyles,
    strokeStyles,
    nonFinite,
    saveDepth: () => depth,
    saveCount: () => saves,
    restoreCount: () => restores,
    drawCalls: () => draws,
  };
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly doc: {
    activeElement: FakeElement | null;
    visibilityState: string;
    body: FakeElement;
    createElement: (tag: string) => FakeElement;
    getElementById: () => null;
    addEventListener: () => void;
    removeEventListener: () => void;
  };
  readonly storage: Map<string, string>;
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
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeEnv: InstalledEnv | null = null;

function installFakeEnv(options?: { readonly search?: string; readonly reducedMotion?: boolean }): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  activeHost = host;
  const storage = new Map<string, string>();
  const storageApi = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => {
      storage.clear();
    },
  };
  const windowListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    body: new FakeElement('body'),
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: options?.search ?? '?new=1&seed=3' },
    localStorage: storageApi,
    matchMedia: (query: string) => ({
      matches: Boolean(options?.reducedMotion) && query.includes('prefers-reduced-motion: reduce'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  const setGlobal = (k: string, v: unknown) => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setGlobal('Node', FakeElement);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('document', doc);
  setGlobal('window', win);
  setGlobal('localStorage', storageApi);

  return {
    host,
    doc,
    storage,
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
        if (immediateStopped) break;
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
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
};

function makeKey(code: string, repeat = false): KeyboardEvent {
  return {
    code,
    key: code,
    repeat,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
  } as unknown as KeyboardEvent;
}

function findEncounterApproach(seed = 3): { readonly preState: RunState; readonly triggerDir: Direction } {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let st = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
    sanctuaryMode: true,
  });
  const d = st.dungeon;
  const enc = d.encounters.find((e) => !e.resolved)!;
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      pathDirs = cur.path;
      break;
    }
    for (const entry of dirs) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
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
        q.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of pathDirs) {
    const next = step(st, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return { preState: st, triggerDir: dir };
    st = next;
  }
  throw new Error('Failed to locate encounter approach');
}

function positionAdjacentToVault(
  state: RunState,
  options?: { readonly preserveEncounters?: boolean },
): { readonly positioned: RunState; readonly dir: Direction; readonly vault: VaultNode } {
  const vault = state.dungeon.vaults?.find((v) => !v.opened);
  if (!vault) throw new Error('Expected an unopened vault');
  const offsets: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  const { width, height, tiles } = state.dungeon;
  for (const cand of offsets) {
    const px = vault.pos.x + cand.dx;
    const py = vault.pos.y + cand.dy;
    if (px < 0 || px >= width || py < 0 || py >= height) continue;
    const tile = tiles[py * width + px];
    if (tile === undefined || tile === 'wall') continue;
    if (
      options?.preserveEncounters === true &&
      state.dungeon.encounters.some((e) => !e.resolved && e.pos.x === px && e.pos.y === py)
    ) {
      continue;
    }
    const vis = [...state.dungeon.visible];
    const exp = [...state.dungeon.explored];
    vis[py * width + px] = true;
    exp[py * width + px] = true;
    vis[vault.pos.y * width + vault.pos.x] = true;
    exp[vault.pos.y * width + vault.pos.x] = true;
    return {
      positioned: {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          visible: vis,
          explored: exp,
          encounters:
            options?.preserveEncounters === true
              ? state.dungeon.encounters
              : state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          shrines: state.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
        },
      },
      dir: cand.dir,
      vault,
    };
  }
  throw new Error('Expected a walkable tile adjacent to vault');
}

// Machado (2009) CVD simulation matrices in linear RGB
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
function srgbToLinear(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}
function linearToSrgb(linear: number): number {
  const clamped = Math.max(0, Math.min(1, linear));
  const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(encoded * 255)));
}
const CVD_MATRICES = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
} as const;

function simulateCvdHex(hex: string, mode: 'protanopia' | 'deuteranopia'): string {
  const [r, g, b] = parseHexRgb(hex);
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const m = CVD_MATRICES[mode];
  return rgbToHex(
    linearToSrgb(m[0][0] * lr + m[0][1] * lg + m[0][2] * lb),
    linearToSrgb(m[1][0] * lr + m[1][1] * lg + m[1][2] * lb),
    linearToSrgb(m[2][0] * lr + m[2][1] * lg + m[2][2] * lb),
  );
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. Battle Entrance Instant Unlock when hudAlpha >= 1
// =============================================================================

describe('R45-A Item 1: Battle Entrance Instant Unlock on hudAlpha >= 1', () => {
  it('unlocks inputLocked the exact millisecond hudAlpha reaches 1 across normal (820ms), boss (1200ms), and reduced (340ms) while keeping active=true for smooth banner fade', () => {
    const cases: readonly {
      readonly label: string;
      readonly isBoss: boolean;
      readonly reducedMotion: boolean;
      readonly lockedAtMs: number;
      readonly unlockAtMs: number;
      readonly totalMs: number;
    }[] = [
      {
        label: 'normal',
        isBoss: false,
        reducedMotion: false,
        lockedAtMs: 810,
        unlockAtMs: 820,
        totalMs: BATTLE_ENTRANCE_MS.normalTotal,
      },
      {
        label: 'boss',
        isBoss: true,
        reducedMotion: false,
        lockedAtMs: 1190,
        unlockAtMs: 1200,
        totalMs: BATTLE_ENTRANCE_MS.bossTotal,
      },
      {
        label: 'reduced',
        isBoss: false,
        reducedMotion: true,
        lockedAtMs: 330,
        unlockAtMs: 340,
        totalMs: BATTLE_ENTRANCE_MS.reducedTotal,
      },
    ];

    for (const c of cases) {
      const dir = new BattleEntranceDirector();
      dir.start({
        isBoss: c.isBoss,
        reducedMotion: c.reducedMotion,
        enemyWorldPos: { x: 8, y: 6 },
        playerWorldPos: { x: 7, y: 6 },
        enemyName: c.isBoss ? '镇碑兽尊' : '苔蚀幼傀',
        seed: 42,
      });

      // Right before hudAlpha === 1: strictly locked
      dir.update(c.lockedAtMs / 1000);
      const before = dir.getSnapshot();
      expect(before.active, `${c.label} active before unlock`).toBe(true);
      expect(before.hudAlpha, `${c.label} hudAlpha < 1 before unlock`).toBeLessThan(1);
      expect(before.inputLocked, `${c.label} inputLocked before unlock`).toBe(true);
      expect(dir.isInputLocked()).toBe(true);

      // Exact unlock millisecond: hudAlpha === 1 -> inputLocked === false while active === true!
      dir.update((c.unlockAtMs - c.lockedAtMs) / 1000);
      const atUnlock = dir.getSnapshot();
      expect(atUnlock.phase, `${c.label} still in arrive at unlock`).toBe('arrive');
      expect(atUnlock.active, `${c.label} active stays true for smooth banner fade`).toBe(true);
      expect(atUnlock.hudAlpha, `${c.label} hudAlpha === 1 at unlock`).toBe(1);
      expect(atUnlock.inputLocked, `${c.label} inputLocked unlocks at hudAlpha=1`).toBe(false);
      expect(dir.isInputLocked()).toBe(false);

      // Mid-banner tail: still active & unlocked with visible fading banner
      dir.update(0.06);
      const midTail = dir.getSnapshot();
      expect(midTail.active).toBe(true);
      expect(midTail.phase).toBe('arrive');
      expect(midTail.inputLocked).toBe(false);
      expect(midTail.bannerAlpha).toBeGreaterThan(0);

      // Finish cleanly at totalMs
      dir.update((c.totalMs - c.unlockAtMs - 60) / 1000);
      const done = dir.getSnapshot();
      expect(done.active).toBe(false);
      expect(done.phase).toBe('idle');
      expect(done.inputLocked).toBe(false);
    }
  });

  it('ExploreScene dispatches [J]/[K]/[2]/[P] immediately once hudAlpha reaches 1 in arrive while still skipping cleanly during locked alert/wipe/early-arrive', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=3' });
    const { preState, triggerDir } = findEncounterApproach(3);

    // 1. Normal mode: at 820ms (hudAlpha === 1, active === true), pressing [J] fires attack immediately!
    const sceneNormal = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      battleEntrance: BattleEntranceDirector;
      onKeyDown(ev: KeyboardEvent): void;
      onKeyUp(ev: KeyboardEvent): void;
      update(time: number, delta: number): void;
    };
    sceneNormal.create();
    try {
      sceneNormal.runState = preState;
      sceneNormal.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      sceneNormal.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
      expect(sceneNormal.runState?.phase).toBe('battle');

      // Advance to 820ms in 20ms frames (ExploreScene clamps dtSec to 50ms/frame)
      for (let t = 0; t < 41; t += 1) {
        sceneNormal.update(1000 + t * 20, 20);
      }
      expect(sceneNormal.battleEntrance.isActive()).toBe(true);
      expect(sceneNormal.battleEntrance.getSnapshot().hudAlpha).toBe(1);
      expect(sceneNormal.battleEntrance.isInputLocked()).toBe(false);

      const tickBefore = sceneNormal.runState!.tick;
      sceneNormal.onKeyDown(makeKey('KeyJ'));
      expect(sceneNormal.runState!.tick).toBeGreaterThan(tickBefore);
      // R45-4a: executing an unlocked battle action clears the Round-1 entrance banner immediately
      expect(sceneNormal.battleEntrance.isActive()).toBe(false);
    } finally {
      sceneNormal.dispose();
    }

    // 2. Reduced mode: at 340ms (500ms before totalMs!), pressing [2] swaps party immediately!
    const sceneReduced = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      battleEntrance: BattleEntranceDirector;
      toggleMotionMode(): void;
      onKeyDown(ev: KeyboardEvent): void;
      onKeyUp(ev: KeyboardEvent): void;
      update(time: number, delta: number): void;
    };
    sceneReduced.create();
    try {
      sceneReduced.toggleMotionMode();
      sceneReduced.runState = preState;
      sceneReduced.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      sceneReduced.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

      for (let t = 0; t < 17; t += 1) {
        sceneReduced.update(1000 + t * 20, 20);
      }
      expect(sceneReduced.battleEntrance.isActive()).toBe(true);
      expect(sceneReduced.battleEntrance.getSnapshot().hudAlpha).toBe(1);
      expect(sceneReduced.battleEntrance.isInputLocked()).toBe(false);

      const tickBefore = sceneReduced.runState!.tick;
      sceneReduced.onKeyDown(makeKey('Digit2'));
      expect(sceneReduced.runState!.tick).toBeGreaterThan(tickBefore);
      // R45-4a: executing an unlocked switch in reduced mode also dismisses the Round-1 banner immediately
      expect(sceneReduced.battleEntrance.isActive()).toBe(false);
    } finally {
      sceneReduced.dispose();
    }

    // 3. Early arrive (640ms normal, hudAlpha < 1, inputLocked === true): [J] still skips WITHOUT attacking
    activeEnv.storage.clear();
    const sceneEarly = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      battleEntrance: BattleEntranceDirector;
      onKeyDown(ev: KeyboardEvent): void;
      onKeyUp(ev: KeyboardEvent): void;
      update(time: number, delta: number): void;
    };
    sceneEarly.create();
    try {
      sceneEarly.runState = preState;
      sceneEarly.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      sceneEarly.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
      for (let t = 0; t < 32; t += 1) {
        sceneEarly.update(1000 + t * 20, 20);
      }
      expect(sceneEarly.battleEntrance.getSnapshot().phase).toBe('arrive');
      expect(sceneEarly.battleEntrance.isInputLocked()).toBe(true);

      const tickBefore = sceneEarly.runState!.tick;
      sceneEarly.onKeyDown(makeKey('KeyJ'));
      expect(sceneEarly.battleEntrance.isActive()).toBe(false);
      expect(sceneEarly.runState!.tick).toBe(tickBefore);
    } finally {
      sceneEarly.dispose();
    }
  });

  it('[P2-4] draws back-row ally hover reticle once hudAlpha reaches 1 in arrive (matching canInteractWithBattleStage) while suppressing it during locked early-arrive', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=3' });
    const { preState, triggerDir } = findEncounterApproach(3);

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      battleEntrance: BattleEntranceDirector;
      hoveredBackAllyPartyIndex: number | null;
      onKeyDown(ev: KeyboardEvent): void;
      onKeyUp(ev: KeyboardEvent): void;
      update(time: number, delta: number): void;
      renderBattleStage(
        ctx: CanvasRenderingContext2D,
        battle: NonNullable<UiViewModel['battle']>,
        width: number,
        height: number,
        hidePrimaryFoePlate?: boolean,
        entrance?: ReturnType<BattleEntranceDirector['getSnapshot']> | null,
      ): void;
      drawBackAllyHoverReticle(ctx: CanvasRenderingContext2D, entry: unknown): void;
    };
    scene.create();
    try {
      scene.runState = preState;
      scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
      expect(scene.runState?.phase).toBe('battle');

      const reticleSpy = vi.spyOn(scene, 'drawBackAllyHoverReticle');

      // Advance to 640ms (early arrive: hudAlpha < 1, inputLocked === true) -> reticle suppressed
      for (let t = 0; t < 32; t += 1) {
        scene.update(1000 + t * 20, 20);
      }
      expect(scene.battleEntrance.isActive()).toBe(true);
      expect(scene.battleEntrance.isInputLocked()).toBe(true);
      scene.hoveredBackAllyPartyIndex = 1;
      const recLocked = createRecordingCanvas();
      scene.renderBattleStage(
        recLocked.ctx,
        scene.currentVm.battle!,
        1280,
        720,
        false,
        scene.battleEntrance.getSnapshot(),
      );
      expect(reticleSpy).not.toHaveBeenCalled();

      // Advance to 820ms (hudAlpha === 1, active === true, inputLocked === false) -> reticle renders!
      for (let t = 32; t < 41; t += 1) {
        scene.update(1000 + t * 20, 20);
      }
      expect(scene.battleEntrance.isActive()).toBe(true);
      expect(scene.battleEntrance.getSnapshot().hudAlpha).toBe(1);
      expect(scene.battleEntrance.isInputLocked()).toBe(false);
      scene.hoveredBackAllyPartyIndex = 1;
      const recUnlocked = createRecordingCanvas();
      scene.renderBattleStage(
        recUnlocked.ctx,
        scene.currentVm.battle!,
        1280,
        720,
        false,
        scene.battleEntrance.getSnapshot(),
      );
      expect(reticleSpy).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. Treasure Vault Modal (src/ui/vaultOfferModal.ts)
// =============================================================================

describe('R45-A Item 2: Vault Offer Modal (藏器宝库) DOM, Copy & Keyboard Defense-in-Depth', () => {
  const samplePrompt: VaultPromptView = {
    vaultId: 'vault_f2_0',
    floor: 2,
    floorHostility: 12,
    plunderHostilityAfter: 20,
    alertRadius: 9,
    nearbyAlertableCount: 3,
    hasUnownedHighTierRelic: true,
    hasUnownedCommonRelic: true,
    plunderFallbackTotalHeal: 36,
    skimFallbackHeal: 9,
  };

  it('mounts with all 18 coordinated CSS classes, accurate risk/reward copy, fallback heal copy, ARIA & focus restoration', () => {
    activeEnv = installFakeEnv();
    const opener = new FakeElement('button');
    activeEnv.host.appendChild(opener);
    opener.focus();

    const chosen: VaultChoice[] = [];
    const modal = mountVaultOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    expect(modal.isOpen()).toBe(false);

    modal.update(samplePrompt);
    expect(modal.isOpen()).toBe(true);

    const requiredClasses = [
      'nc-vault-backdrop',
      'nc-vault-card',
      'nc-vault-eyebrow',
      'nc-vault-title',
      'nc-vault-subtitle',
      'nc-vault-meta',
      'nc-vault-options',
      'nc-vault-option',
      'nc-vault-option--plunder',
      'nc-vault-option--skim',
      'nc-vault-option-head',
      'nc-vault-option-key',
      'nc-vault-option-tag',
      'nc-vault-option-name',
      'nc-vault-upside',
      'nc-vault-downside',
      'nc-vault-cta',
      'nc-vault-leave-btn',
    ];
    for (const cls of requiredClasses) {
      expect(activeEnv.host.findByClass(cls), `Missing required class .${cls}`).not.toBeNull();
    }

    const dialog = activeEnv.host.findByClass('nc-vault-card')!;
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const titleId = dialog.getAttribute('aria-labelledby');
    expect(titleId).toBeTruthy();
    expect(activeEnv.host.findByClass('nc-vault-title')!.id).toBe(titleId);

    const subtitleEl = activeEnv.host.findByClass('nc-vault-subtitle')!;
    const metaEl = activeEnv.host.findByClass('nc-vault-meta')!;
    const plunderBtn = activeEnv.host.findByClass('nc-vault-option--plunder')!;
    const skimBtn = activeEnv.host.findByClass('nc-vault-option--skim')!;
    const leaveBtn = activeEnv.host.findByClass('nc-vault-leave-btn')!;

    expect(activeEnv.doc.activeElement).toBe(plunderBtn);
    expect(subtitleEl.textContent).toBe(
      '青铜宝匣封印犹存，破印夺珍可求稀珍却惊动周边异兽，慎启偏匣则稳取常品而无敌意之虞。',
    );
    expect(metaEl.textContent).toContain('直距 9');
    expect(metaEl.textContent).toContain('步距上限 13');
    expect(plunderBtn.textContent).toContain('破印夺珍');
    expect(plunderBtn.textContent).toContain('直距 9');
    expect(plunderBtn.textContent).toContain('13'); // alertRadius + 4 = 13
    expect(plunderBtn.textContent).toContain('3'); // nearbyAlertableCount
    expect(plunderBtn.textContent).toContain('12 → 20');
    expect(skimBtn.textContent).toContain('慎启偏匣');
    expect(skimBtn.textContent).toContain('按 [2] 或点击慎启偏匣');
    expect(skimBtn.textContent).toContain('零敌意');
    expect(dialog.textContent).not.toContain('轻探取稳');
    expect(leaveBtn.textContent).toContain('暂离保留');

    // Click callbacks
    plunderBtn.click();
    skimBtn.click();
    leaveBtn.click();
    expect(chosen).toEqual(['plunder', 'skim', 'leave']);

    // Exhausted-relic fallback copy displays exact projected heal numbers & living-member charge copy
    modal.update({
      ...samplePrompt,
      hasUnownedHighTierRelic: false,
      hasUnownedCommonRelic: false,
      plunderFallbackTotalHeal: 42,
      skimFallbackHeal: 11,
    });
    const exhaustedPlunderText = activeEnv.host.findByClass('nc-vault-option--plunder')!.textContent;
    expect(exhaustedPlunderText).toContain('+42');
    expect(exhaustedPlunderText).toContain('存活成员回血 +25%');
    expect(exhaustedPlunderText).toContain('存活成员充能 +1');
    expect(exhaustedPlunderText).not.toContain('全员充能 +1');
    expect(activeEnv.host.findByClass('nc-vault-option--skim')!.textContent).toContain('+11');

    // Closing restores focus to opener
    modal.update(null);
    expect(modal.isOpen()).toBe(false);
    expect(activeEnv.doc.activeElement).toBe(opener);

    modal.destroy();
  });

  it('enforces full capture-phase keyboard defense-in-depth (shortcuts, defaultPrevented, repeat swallowing, wrapping & non-wrapping Tab stopImmediatePropagation, destroy cleanup)', () => {
    activeEnv = installFakeEnv();
    const chosen: VaultChoice[] = [];
    const modal = mountVaultOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });

    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy, true);

    modal.update(samplePrompt);
    const plunderBtn = activeEnv.host.findByClass('nc-vault-option--plunder')!;
    const skimBtn = activeEnv.host.findByClass('nc-vault-option--skim')!;
    const leaveBtn = activeEnv.host.findByClass('nc-vault-leave-btn')!;

    // 1. Respects event.defaultPrevented at entry
    const prePrevented = activeEnv.dispatchWindowKeyDown({
      code: 'Digit1',
      key: '1',
      defaultPrevented: true,
    });
    expect(chosen).toEqual([]);
    expect(prePrevented.immediatePropagationStopped).toBe(false);
    downstreamSpy.mockClear();

    // 2. Ignores modifier combos & editable targets
    activeEnv.dispatchWindowKeyDown({ code: 'Digit1', key: '1', ctrlKey: true });
    const fakeInput = new FakeElement('input');
    activeEnv.host.appendChild(fakeInput);
    activeEnv.dispatchWindowKeyDown({ code: 'Digit2', key: '2', target: fakeInput as unknown as EventTarget });
    fakeInput.remove();
    expect(chosen).toEqual([]);

    // 3. Shortcuts: [1]/Numpad1 -> plunder, [2]/Numpad2 -> skim, [0]/Numpad0/KeyS/Escape -> leave
    const k1 = activeEnv.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
    expect(k1).toEqual({ defaultPrevented: true, propagationStopped: true, immediatePropagationStopped: true });
    activeEnv.dispatchWindowKeyDown({ code: 'Numpad1', key: '1' });
    activeEnv.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
    activeEnv.dispatchWindowKeyDown({ code: 'Numpad2', key: '2' });
    activeEnv.dispatchWindowKeyDown({ code: 'Digit0', key: '0' });
    activeEnv.dispatchWindowKeyDown({ code: 'Numpad0', key: '0' });
    activeEnv.dispatchWindowKeyDown({ code: 'KeyS', key: 's' });
    activeEnv.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape' });
    expect(chosen).toEqual(['plunder', 'plunder', 'skim', 'skim', 'leave', 'leave', 'leave', 'leave']);

    // 4. Repeat shortcut keys swallow (preventDefault + stopPropagation + stopImmediatePropagation) WITHOUT invoking callback
    chosen.length = 0;
    downstreamSpy.mockClear();
    for (const rep of [
      { code: 'Digit1', key: '1' },
      { code: 'Digit2', key: '2' },
      { code: 'Digit0', key: '0' },
      { code: 'KeyS', key: 's' },
      { code: 'Escape', key: 'Escape' },
    ]) {
      const res = activeEnv.dispatchWindowKeyDown({ ...rep, repeat: true });
      expect(res).toEqual({
        defaultPrevented: true,
        propagationStopped: true,
        immediatePropagationStopped: true,
      });
    }
    expect(chosen).toEqual([]);
    expect(downstreamSpy).not.toHaveBeenCalled();

    // 5. Tab focus trap: BOTH wrapping AND non-wrapping Tab call stopPropagation + stopImmediatePropagation!
    plunderBtn.focus();
    const nonWrapTab = activeEnv.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: false });
    expect(nonWrapTab.defaultPrevented).toBe(false);
    expect(nonWrapTab.propagationStopped).toBe(true);
    expect(nonWrapTab.immediatePropagationStopped).toBe(true);
    expect(downstreamSpy).not.toHaveBeenCalled();

    leaveBtn.focus();
    const wrapFwd = activeEnv.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: false });
    expect(wrapFwd).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeEnv.doc.activeElement).toBe(plunderBtn);

    const wrapBack = activeEnv.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: true });
    expect(wrapBack).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeEnv.doc.activeElement).toBe(leaveBtn);

    skimBtn.focus();
    const nonWrapBack = activeEnv.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: true });
    expect(nonWrapBack.defaultPrevented).toBe(false);
    expect(nonWrapBack.propagationStopped).toBe(true);
    expect(nonWrapBack.immediatePropagationStopped).toBe(true);

    // 6. Destroy removes DOM & window listener cleanly
    modal.destroy();
    expect(modal.isOpen()).toBe(false);
    expect(activeEnv.host.findByClass('nc-vault-backdrop')).toBeNull();
    activeEnv.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
    expect(chosen).toEqual([]);
    window.removeEventListener('keydown', downstreamSpy, true);
  });
});

// =============================================================================
// 3. ViewModel & LiveAdapter Vault Projection Parity
// =============================================================================

describe('R45-A Item 3: LiveAdapter Vault Projection & Whisper Formatting', () => {
  it('projects VaultPromptView with exact sim parity for alert count (incl. BFS wall gate & boss exclusion), hostility cap, relic availability, and fallback heals', () => {
    const run = createRun(20261130, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
      vaultMode: true,
    });

    // Build a deterministic 15x5 corridor + walled side room so we verify BFS wall gating!
    const width = 15;
    const height = 5;
    const tiles: TileKind[] = new Array(width * height).fill('wall');
    // Top open corridor y=1, x=1..13
    for (let x = 1; x <= 13; x++) tiles[1 * width + x] = 'floor';
    // Solid wall at y=2 separating y=1 and y=3, except doorway far right at x=13, y=2
    tiles[2 * width + 13] = 'floor';
    // Bottom corridor y=3, x=1..13
    for (let x = 1; x <= 13; x++) tiles[3 * width + x] = 'floor';

    const vaultPos = { x: 2, y: 1 };
    // Candidate A: (5, 1) -> Manhattan 3 <= 9, BFS walk 3 <= 13 -> ALERTABLE
    // Candidate B: (2, 3) -> Manhattan 2 <= 9, BFS walk = 11+2+11 = 24 > 13 -> BLOCKED BY WALL!
    // Candidate C: (4, 1) boss -> SKIPPED (boss)
    // Candidate D: (6, 1) already chasing -> SKIPPED
    // Candidate E: (7, 1) resolved -> SKIPPED
    const customFloor: DungeonFloor = {
      ...run.dungeon,
      width,
      height,
      tiles,
      playerPos: { x: 2, y: 1 },
      stairsPos: { x: 13, y: 3 },
      visible: new Array(width * height).fill(true),
      explored: new Array(width * height).fill(true),
      shrines: [],
      vaults: [{ id: 'vault_f1_0', pos: vaultPos, opened: false, alertRadius: 9 }],
      encounters: [
        {
          id: 'enc_alertable',
          speciesId: 'corrode_moss',
          pos: { x: 5, y: 1 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 3,
          resolved: false,
        },
        {
          id: 'enc_behind_wall',
          speciesId: 'corrode_moss',
          pos: { x: 2, y: 3 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 3,
          resolved: false,
        },
        {
          id: 'enc_boss',
          speciesId: 'seal_stele',
          pos: { x: 4, y: 1 },
          tier: 'boss',
          aiState: 'idle',
          aggroRadius: 3,
          resolved: false,
        },
        {
          id: 'enc_chasing',
          speciesId: 'echo_eave',
          pos: { x: 6, y: 1 },
          tier: 'common',
          aiState: 'chasing',
          aggroRadius: 3,
          resolved: false,
        },
        {
          id: 'enc_resolved',
          speciesId: 'ember_candle',
          pos: { x: 7, y: 1 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 3,
          resolved: true,
        },
      ],
    };

    const woundedParty = {
      ...run.party,
      members: run.party.members.map((m, idx) => ({
        ...m,
        hp: idx === 2 ? 0 : Math.max(1, Math.floor(m.maxHp * 0.4)),
      })),
    };

    const pendingState: RunState = {
      ...run,
      floorHostility: 96,
      pendingVaultId: 'vault_f1_0',
      party: woundedParty,
      dungeon: customFloor,
      lastEvents: [{ type: 'vault_entered', vaultId: 'vault_f1_0', pos: vaultPos, alertRadius: 9 }],
    };

    const vm = projectRunStateToViewModel(pendingState, { content: CONTENT_PACK });
    expect(vm.pendingVault).toBeDefined();
    expect(vm.pendingVault).not.toBeNull();
    const pv = vm.pendingVault!;
    expect(pv.vaultId).toBe('vault_f1_0');
    expect(pv.floor).toBe(1);
    expect(pv.floorHostility).toBe(96);
    expect(pv.plunderHostilityAfter).toBe(100);
    expect(pv.alertRadius).toBe(9);
    expect(pv.nearbyAlertableCount).toBe(1);
    expect(pv.hasUnownedHighTierRelic).toBe(true);
    expect(pv.hasUnownedCommonRelic).toBe(true);

    // Exact sim parity check for plunder alert count & hostility
    const afterPlunder = step(pendingState, { type: 'choose_vault', choice: 'plunder' }, CONTENT_PACK);
    const resolvedEv = afterPlunder.lastEvents.find((e) => e.type === 'vault_resolved');
    expect(resolvedEv?.type).toBe('vault_resolved');
    if (resolvedEv?.type === 'vault_resolved') {
      expect(resolvedEv.alertedEncounterIds?.length).toBe(pv.nearbyAlertableCount);
      expect(afterPlunder.floorHostility).toBe(pv.plunderHostilityAfter);
    }

    // All relics owned -> fallback heal totals match sim `healed` 1:1!
    const allRelicsHeld = CONTENT_PACK.relics.map((r) => ({
      id: r.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    }));
    const exhaustedState: RunState = {
      ...pendingState,
      floorHostility: 105,
      relics: allRelicsHeld,
    };
    const vmEx = projectRunStateToViewModel(exhaustedState, { content: CONTENT_PACK });
    expect(vmEx.pendingVault!.hasUnownedHighTierRelic).toBe(false);
    expect(vmEx.pendingVault!.hasUnownedCommonRelic).toBe(false);
    expect(vmEx.pendingVault!.plunderHostilityAfter).toBe(105);

    const afterExPlunder = step(exhaustedState, { type: 'choose_vault', choice: 'plunder' }, CONTENT_PACK);
    const plEv = afterExPlunder.lastEvents.find((e) => e.type === 'vault_resolved');
    if (plEv?.type === 'vault_resolved') {
      expect(plEv.healed).toBe(vmEx.pendingVault!.plunderFallbackTotalHeal);
    }

    const afterExSkim = step(exhaustedState, { type: 'choose_vault', choice: 'skim' }, CONTENT_PACK);
    const skEv = afterExSkim.lastEvents.find((e) => e.type === 'vault_resolved');
    if (skEv?.type === 'vault_resolved') {
      expect(skEv.healed).toBe(vmEx.pendingVault!.skimFallbackHeal);
    }

    // Whisper formatting checks for vault_entered, vault_resolved (plunder/skim/leave), pending headline & vault_choice_pending
    expect(vm.latestEventLine).toContain('藏器宝库');
    expect(vm.latestEventLine).toContain('慎启偏匣');
    expect(vm.latestEventLine).not.toContain('轻探取稳');
    const vmAfterPlunder = projectRunStateToViewModel(afterPlunder, { content: CONTENT_PACK });
    expect(vmAfterPlunder.latestEventLine).toContain('破印夺珍');
    const vmAfterSkim = projectRunStateToViewModel(afterExSkim, { content: CONTENT_PACK });
    expect(vmAfterSkim.latestEventLine).toContain('慎启偏匣');
    expect(vmAfterSkim.latestEventLine).not.toContain('轻探取稳');
    const afterLeave = step(pendingState, { type: 'choose_vault', choice: 'leave' }, CONTENT_PACK);
    const vmAfterLeave = projectRunStateToViewModel(afterLeave, { content: CONTENT_PACK });
    expect(vmAfterLeave.latestEventLine).toContain('暂离');

    // Direct event-formatter checks for vault_entered (with & without finite pos) and vault_choice_pending
    const { pendingVaultId: _omitPending, ...stateWithoutPending } = pendingState;
    const vmEnteredWithPos = projectRunStateToViewModel(
      {
        ...stateWithoutPending,
        lastEvents: [{ type: 'vault_entered', vaultId: 'vault_f1_0', pos: vaultPos, alertRadius: 9 }],
      },
      { content: CONTENT_PACK },
    );
    expect(vmEnteredWithPos.latestEventLine).toContain('慎启偏匣');
    expect(vmEnteredWithPos.latestEventLine).not.toContain('轻探取稳');

    const vmEnteredNoPos = projectRunStateToViewModel(
      {
        ...stateWithoutPending,
        lastEvents: [
          {
            type: 'vault_entered',
            vaultId: 'vault_f1_0',
            pos: { x: Number.NaN, y: Number.NaN },
            alertRadius: 9,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(vmEnteredNoPos.latestEventLine).toContain('慎启偏匣');
    expect(vmEnteredNoPos.latestEventLine).not.toContain('轻探取稳');

    const vmChoicePending = projectRunStateToViewModel(
      {
        ...stateWithoutPending,
        lastEvents: [
          {
            type: 'action_ignored',
            inputType: 'wait',
            reason: 'vault_choice_pending',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(vmChoicePending.latestEventLine).toContain('慎启偏匣');
    expect(vmChoicePending.latestEventLine).not.toContain('轻探取稳');

    // Minimap cell marks unopened vault with RoomMarker 'vault' and clears it once opened
    const vaultMarkerCheck: RoomMarker = 'vault';
    expect(vaultMarkerCheck).toBe('vault');
    const vaultCell = vm.dungeon.cells.find((c) => c.x === vaultPos.x && c.y === vaultPos.y);
    expect(vaultCell?.marker).toBe('vault');
    const openedVaultCell = vmAfterPlunder.dungeon.cells.find(
      (c) => c.x === vaultPos.x && c.y === vaultPos.y,
    );
    expect(openedVaultCell?.marker).toBe('none');

    // drawRoomMarker('vault') renders bronze-amber sealed coffer with balanced save/restore and CVD contrast >= 4.5:1
    const recEmblem = createRecordingCanvas();
    drawRoomMarker(recEmblem.ctx, 'vault', 16, 16, 24);
    expect(recEmblem.drawCalls()).toBeGreaterThanOrEqual(2);
    expect(recEmblem.saveDepth()).toBe(0);
    expect(recEmblem.saveCount()).toBe(recEmblem.restoreCount());
    expect(recEmblem.nonFinite).toEqual([]);
    expect(contrastRatio(PALETTE.amberPrimary, PALETTE.bgElevated)).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        simulateCvdHex(PALETTE.amberPrimary, 'protanopia'),
        simulateCvdHex(PALETTE.bgElevated, 'protanopia'),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        simulateCvdHex(PALETTE.amberPrimary, 'deuteranopia'),
        simulateCvdHex(PALETTE.bgElevated, 'deuteranopia'),
      ),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("[P2-2] treats unowned 'boss'-rarity relics as high-tier under hasUnownedHighTierRelic in projectVaultPrompt (matching collectVaultRelicCandidates)", () => {
    const run = createRun(20261130, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
      vaultMode: true,
    });
    const vault = run.dungeon.vaults![0]!;
    const allBaseRelicsHeld = CONTENT_PACK.relics.map((r) => ({
      id: r.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    }));
    const pendingOnVault: RunState = {
      ...run,
      relics: allBaseRelicsHeld,
      pendingVaultId: vault.id,
      dungeon: {
        ...run.dungeon,
        playerPos: { ...vault.pos },
      },
    };
    const bossRelicTemplate = CONTENT_PACK.relics[0]!;
    const customBossPack = {
      ...CONTENT_PACK,
      relics: [
        ...CONTENT_PACK.relics,
        {
          ...bossRelicTemplate,
          id: 'custom_boss_vault_relic',
          name: '镇渊玄印',
          rarity: 'boss' as const,
        },
      ],
    };

    const vmBoss = projectRunStateToViewModel(pendingOnVault, { content: customBossPack });
    expect(vmBoss.pendingVault?.hasUnownedHighTierRelic).toBe(true);
    expect(vmBoss.pendingVault?.hasUnownedCommonRelic).toBe(false);

    const afterBossPlunder = step(
      pendingOnVault,
      { type: 'choose_vault', choice: 'plunder' },
      customBossPack,
    );
    const bossPlunderEv = afterBossPlunder.lastEvents.find((e) => e.type === 'vault_resolved');
    expect(bossPlunderEv?.type === 'vault_resolved' ? bossPlunderEv.relicId : undefined).toBe(
      'custom_boss_vault_relic',
    );
  });
});

// =============================================================================
// 4. ExploreScene Vault Wiring, ?vault=1, Landmark Rendering & Atomic Swap
// =============================================================================

describe('R45-A Item 4: ExploreScene Vault Wiring, ?vault=1, Landmark & Atomic Starter Swap', () => {
  it('enables vaultMode by default on browser entry, disables on ?legacy=1 / ?vault=0, and wires vault modal end-to-end', () => {
    // Director sign-off (2026-12-01): Default browser URL enables all 6 mature modes including vaultMode,
    // while ?legacy=1 and ?vault=0 cleanly omit vaultMode.
    // 1a. Default ?new=1&seed=3 enables vaultMode
    activeEnv = installFakeEnv({ search: '?new=1&seed=3' });
    const defaultScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
    };
    defaultScene.create();
    try {
      expect(defaultScene.runState?.vaultMode).toBe(true);
    } finally {
      defaultScene.dispose();
    }
    activeEnv.restore();

    // 1b. ?legacy=1 and ?vault=0 omit vaultMode cleanly
    for (const offSearch of ['?legacy=1&new=1&seed=3', '?new=1&seed=3&vault=0'] as const) {
      activeEnv = installFakeEnv({ search: offSearch });
      const offScene = new ExploreScene({
        uiContainer: activeEnv.host as unknown as HTMLElement,
      }) as unknown as {
        create(): void;
        dispose(): void;
        runState: RunState | null;
      };
      offScene.create();
      try {
        expect('vaultMode' in offScene.runState!).toBe(false);
      } finally {
        offScene.dispose();
      }
      activeEnv.restore();
    }

    // 2. Opt-in ?legacy=1&vault=1 enables vaultMode and opens vaultOfferModal upon stepping onto the vault
    activeEnv = installFakeEnv({ search: '?legacy=1&new=1&seed=20261130&vault=1' });
    const vaultScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      heldMoveDirs: Direction[];
      playerGlideFrom: { x: number; y: number } | null;
      playerGlideTo: { x: number; y: number } | null;
      playerWallBump: unknown;
      shrineBurst: unknown;
      encounterGlides: Map<string, unknown>;
      onKeyDown(ev: KeyboardEvent): void;
      onKeyUp(ev: KeyboardEvent): void;
    };
    vaultScene.create();
    try {
      expect(vaultScene.runState?.vaultMode).toBe(true);
      expect(vaultScene.runState?.dungeon.vaults?.length).toBeGreaterThanOrEqual(1);

      const { positioned, dir } = positionAdjacentToVault(vaultScene.runState!);
      vaultScene.runState = positioned;
      vaultScene.heldMoveDirs = [dir];
      vaultScene.playerWallBump = { dir, elapsedSec: 0.01 };
      vaultScene.shrineBurst = { x: 1, y: 1, elapsedSec: 0.01 };
      vaultScene.encounterGlides.set('enc_stale', {
        from: { x: 1, y: 1 },
        to: { x: 2, y: 1 },
        elapsedSec: 0,
      });
      vaultScene.onKeyDown(makeKey(DIR_TO_KEY[dir]));

      expect(vaultScene.runState?.pendingVaultId).toBeDefined();
      // [P2-3] Stepping onto a vault suppresses player glide and cleans held movement / encounter glides / transient FX
      expect(vaultScene.playerGlideFrom).toBeNull();
      expect(vaultScene.playerGlideTo).toBeNull();
      expect(vaultScene.heldMoveDirs).toEqual([]);
      expect(vaultScene.encounterGlides.size).toBe(0);
      expect(vaultScene.playerWallBump).toBeNull();
      expect(vaultScene.shrineBurst).toBeNull();

      vaultScene.onKeyUp(makeKey(DIR_TO_KEY[dir]));

      expect(vaultScene.currentVm.pendingVault).not.toBeNull();
      const backdrop = activeEnv.host.findByClass('nc-vault-backdrop')!;
      expect(backdrop).not.toBeNull();
      expect(backdrop.hidden).toBe(false);

      // Pressing [2] chooses skim -> resolves vault & closes modal!
      const res = activeEnv.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
      expect(res.defaultPrevented).toBe(true);
      expect(vaultScene.runState?.pendingVaultId).toBeUndefined();
      expect(vaultScene.runState?.dungeon.vaults?.every((v) => v.opened)).toBe(true);
      expect(backdrop.hidden).toBe(true);
    } finally {
      vaultScene.dispose();
    }
  });

  it('drawVaultLandmark renders crisp unopened sealed coffer (>=3.5:1 across Normal/Protanopia/Deuteranopia) and opened plinth (>=3.0:1) with balanced save/restore', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261130&vault=1' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      drawVaultLandmark(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { tileSize: number; originX: number; originY: number },
        animTime: number,
      ): void;
    };
    scene.create();
    try {
      const dungeon = scene.runState!.dungeon;
      const vault = dungeon.vaults![0]!;
      const vis = [...dungeon.visible];
      const exp = [...dungeon.explored];
      vis[vault.pos.y * dungeon.width + vault.pos.x] = true;
      exp[vault.pos.y * dungeon.width + vault.pos.x] = true;

      const unopenedFloor: DungeonFloor = { ...dungeon, visible: vis, explored: exp };
      const recUnopened = createRecordingCanvas();
      scene.drawVaultLandmark(
        recUnopened.ctx,
        unopenedFloor,
        { tileSize: 48, originX: 0, originY: 0 },
        0.5,
      );
      expect(recUnopened.drawCalls()).toBeGreaterThanOrEqual(4);
      expect(recUnopened.saveDepth()).toBe(0);
      expect(recUnopened.saveCount()).toBe(recUnopened.restoreCount());
      expect(recUnopened.nonFinite).toEqual([]);

      const openedFloor: DungeonFloor = {
        ...unopenedFloor,
        vaults: dungeon.vaults!.map((v) => ({ ...v, opened: true })),
      };
      const recOpened = createRecordingCanvas();
      scene.drawVaultLandmark(
        recOpened.ctx,
        openedFloor,
        { tileSize: 48, originX: 0, originY: 0 },
        0.5,
      );
      expect(recOpened.drawCalls()).toBeGreaterThanOrEqual(2);
      expect(recOpened.saveDepth()).toBe(0);
      expect(recOpened.saveCount()).toBe(recOpened.restoreCount());
      expect(recOpened.nonFinite).toEqual([]);

      // CVD contrast verification: unopened bronze/jade accents >= 3.5:1, opened plinth >= 3.0:1 vs floor (#192238)
      const floorBg = PALETTE.bgPanel;
      for (const fg of [PALETTE.amberBright, PALETTE.jadeBright]) {
        expect(contrastRatio(fg, floorBg)).toBeGreaterThanOrEqual(3.5);
        expect(
          contrastRatio(simulateCvdHex(fg, 'protanopia'), simulateCvdHex(floorBg, 'protanopia')),
        ).toBeGreaterThanOrEqual(3.5);
        expect(
          contrastRatio(simulateCvdHex(fg, 'deuteranopia'), simulateCvdHex(floorBg, 'deuteranopia')),
        ).toBeGreaterThanOrEqual(3.5);
      }
      for (const fg of [PALETTE.textMuted, PALETTE.elEarth]) {
        expect(contrastRatio(fg, floorBg)).toBeGreaterThanOrEqual(3.0);
        expect(
          contrastRatio(simulateCvdHex(fg, 'protanopia'), simulateCvdHex(floorBg, 'protanopia')),
        ).toBeGreaterThanOrEqual(3.0);
        expect(
          contrastRatio(simulateCvdHex(fg, 'deuteranopia'), simulateCvdHex(floorBg, 'deuteranopia')),
        ).toBeGreaterThanOrEqual(3.0);
      }
    } finally {
      scene.dispose();
    }
  });

  it('handleBaseCampSwapStarter performs a single atomic hub update + persist + confirm cue + refreshViewModel and rejects locked swaps without dropping removeSpeciesId', () => {
    activeEnv = installFakeEnv({ search: '?new=1' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      baseCampOpen: boolean;
      metaProgress: MetaProgress | null;
      audio: { playCue: (cue: string, opts?: unknown) => void };
      persistHubMetaIfAllowed: (meta: MetaProgress) => void;
      refreshViewModel: () => void;
      handleBaseCampSwapStarter: (removeSpeciesId: string, addSpeciesId: string) => void;
    };
    scene.create();
    try {
      const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
      const entries = { ...baseMeta.codex.entries };
      for (const id of ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_salt', 'seal_stele']) {
        entries[id] = { speciesId: id, seenCount: 2, pactedCount: 1, discoveredAffixes: [] };
      }
      scene.metaProgress = {
        ...baseMeta,
        codex: {
          ...baseMeta.codex,
          entries,
          pactedSpeciesCount: 5,
        },
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      };
      scene.baseCampOpen = true;

      const persistSpy = vi.spyOn(scene, 'persistHubMetaIfAllowed');
      const refreshSpy = vi.spyOn(scene, 'refreshViewModel');
      const audioSpy = vi.spyOn(scene.audio, 'playCue');

      scene.handleBaseCampSwapStarter('ember_candle', 'seal_stele');
      expect(scene.metaProgress?.selectedStarterIds).toEqual([
        'echo_eave',
        'corrode_moss',
        'seal_stele',
      ]);
      expect(persistSpy).toHaveBeenCalledTimes(1);
      expect(refreshSpy).toHaveBeenCalledTimes(1);
      expect(audioSpy).toHaveBeenCalledTimes(1);
      expect(audioSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });

      // Attempting to swap in a locked/unknown species must fail atomically WITHOUT removing `seal_stele`!
      persistSpy.mockClear();
      refreshSpy.mockClear();
      audioSpy.mockClear();
      scene.handleBaseCampSwapStarter('seal_stele', 'locked_nonexistent_species');
      expect(scene.metaProgress?.selectedStarterIds).toEqual([
        'echo_eave',
        'corrode_moss',
        'seal_stele',
      ]);
      expect(persistSpy).not.toHaveBeenCalled();
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(audioSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 5. R45-A Redlines Audit
// =============================================================================

describe('R45-A Redlines Audit', () => {
  it('enforces zero forbidden terms, zero pure white/black hex, zero Math.random, zero shadowBlur, zero raw stars/warning glyphs across all owned files', () => {
    const ownedFiles = [
      'src/render/battleEntrance.ts',
      'src/render/coords.ts',
      'src/render/emblems.ts',
      'src/render/tiles.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/scenes/ExploreScene.ts',
    ];
    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Pure white/black hex in ${rel}`).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      expect(src, `Math random in ${rel}`).not.toContain('Math.' + 'random');
      expect(src, `shadow blur in ${rel}`).not.toContain('shadow' + 'Blur');
      expect(src, `Western star in ${rel}`).not.toContain('★');
    }
    for (const rel of [
      'src/render/battleEntrance.ts',
      'src/render/coords.ts',
      'src/render/emblems.ts',
      'src/render/tiles.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/viewModel.ts',
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(src, `Warning emoji in ${rel}`).not.toContain('⚠');
    }
    const vaultModalSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/ui/vaultOfferModal.ts'),
      'utf8',
    );
    expect(vaultModalSrc).not.toContain('JSON.stringify');
    expect(vaultModalSrc).not.toContain('轻探取稳');
    const liveAdapterSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/ui/liveAdapter.ts'),
      'utf8',
    );
    expect(liveAdapterSrc).not.toContain('轻探取稳');
  });
});
