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
import type { RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { contrastRatio, PALETTE } from '../src/render/palette';
import type { DungeonRenderView } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type DungeonFloor,
  type RunState,
  type TrapKind,
  type TrapNode,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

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

  public getContext(): CanvasRenderingContext2D {
    return createRecordingCanvas().ctx;
  }
}

interface CanvasRecord {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillStyles: string[];
  readonly strokeStyles: string[];
  readonly nonFinite: string[];
  readonly shadowBlurs: number[];
  readonly ops: string[];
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
  let shadowBlurVal = 0;
  const fillStyles: string[] = [];
  const strokeStyles: string[] = [];
  const nonFinite: string[] = [];
  const shadowBlurs: number[] = [];
  const ops: string[] = [];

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
    get shadowBlur() {
      return shadowBlurVal;
    },
    set shadowBlur(v: number) {
      shadowBlurVal = v;
      shadowBlurs.push(v);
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
      ops.push('fillRect');
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', [x, y, w, h]);
      draws += 1;
      strokeStyles.push(strokeStyle);
      ops.push('strokeRect');
    },
    drawImage() {
      draws += 1;
      ops.push('drawImage');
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
      ops.push('arc');
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      check('ellipse', [x, y, rx, ry, rot, s, e]);
      ops.push('ellipse');
    },
    rect(x: number, y: number, w: number, h: number) {
      check('rect', [x, y, w, h]);
      ops.push('rect');
    },
    clip() {},
    fill() {
      draws += 1;
      fillStyles.push(fillStyle);
      ops.push('fill');
    },
    stroke() {
      draws += 1;
      strokeStyles.push(strokeStyle);
      ops.push('stroke');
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
    shadowBlurs,
    ops,
    saveDepth: () => depth,
    saveCount: () => saves,
    restoreCount: () => restores,
    drawCalls: () => draws,
  };
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly storage: Map<string, string>;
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

function installFakeEnv(options?: {
  readonly search?: string;
  readonly reducedMotion?: boolean;
}): InstalledEnv {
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
    addEventListener: () => {},
    removeEventListener: () => {},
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
    storage,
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

function descendToFloor(initial: RunState, targetFloor: number): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const onUnlockedStairs: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    state = step(onUnlockedStairs, { type: 'descend' }, CONTENT_PACK);
  }
  return state;
}

function findRunWithTrapKind(targetFloor: number, requiredKind: TrapKind): RunState {
  for (let seed = 20261130; seed < 20261230; seed += 1) {
    const initial = createRun(seed, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: Math.max(5, targetFloor),
      trapMode: true,
    });
    const atFloor = descendToFloor(initial, targetFloor);
    const traps = atFloor.dungeon.traps ?? [];
    if (traps.some((t) => !t.triggered && !t.disarmed && t.kind === requiredKind)) {
      return atFloor;
    }
  }
  throw new Error(`Failed to find floor ${targetFloor} with trap kind ${requiredKind}`);
}

function positionAdjacentToTrap(
  state: RunState,
  kind?: TrapKind,
): { readonly positioned: RunState; readonly dir: Direction; readonly trap: TrapNode } {
  const traps = state.dungeon.traps ?? [];
  const trap =
    kind !== undefined
      ? traps.find((t) => !t.triggered && !t.disarmed && t.kind === kind)
      : traps.find((t) => !t.triggered && !t.disarmed);
  if (!trap) throw new Error('Expected an active trap');

  const offsets: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  const { width, height, tiles } = state.dungeon;
  for (const cand of offsets) {
    const px = trap.pos.x + cand.dx;
    const py = trap.pos.y + cand.dy;
    if (px < 0 || px >= width || py < 0 || py >= height) continue;
    const tile = tiles[py * width + px];
    if (tile === undefined || tile === 'wall') continue;
    if (traps.some((t) => !t.triggered && !t.disarmed && t.pos.x === px && t.pos.y === py)) {
      continue;
    }
    const vis = [...state.dungeon.visible];
    const exp = [...state.dungeon.explored];
    vis[py * width + px] = true;
    exp[py * width + px] = true;
    vis[trap.pos.y * width + trap.pos.x] = true;
    exp[trap.pos.y * width + trap.pos.x] = true;
    return {
      positioned: {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          visible: vis,
          explored: exp,
          encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          shrines: state.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
        },
      },
      dir: cand.dir,
      trap,
    };
  }
  throw new Error('Expected a walkable tile adjacent to trap');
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
  const toByte = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}
function compositeHexOverBg(fgHex: string, bgHex: string, alpha: number): string {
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
  const encoded =
    clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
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
// 1. LiveAdapter Flat Zero-Alloc Trap Projection & Canonical Whispers
// =============================================================================

describe('R47-B Item 1: LiveAdapter Trap Projection & Canonical trap_triggered Whispers', () => {
  it('projects active visible traps as RoomMarker "trap", omits triggered/disarmed/invisible traps, lets visible encounters override without fog leaks, and keeps zero coordinate strings', () => {
    const baseRun = findRunWithTrapKind(1, 'spike_plate');
    const activeTrap = baseRun.dungeon.traps!.find((t) => !t.triggered && !t.disarmed)!;
    const width = baseRun.dungeon.width;
    const height = baseRun.dungeon.height;

    // Pick 4 distinct walkable tiles for active, triggered, disarmed, invisible + 1 overlap test
    const walkablePositions: Array<{ x: number; y: number }> = [];
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const idx = y * width + x;
        if (
          baseRun.dungeon.tiles[idx] === 'corridor' ||
          baseRun.dungeon.tiles[idx] === 'floor'
        ) {
          if (
            (x !== baseRun.dungeon.stairsPos.x || y !== baseRun.dungeon.stairsPos.y) &&
            !baseRun.dungeon.shrines.some((s) => s.pos.x === x && s.pos.y === y)
          ) {
            walkablePositions.push({ x, y });
          }
        }
        if (walkablePositions.length >= 6) break;
      }
      if (walkablePositions.length >= 6) break;
    }
    expect(walkablePositions.length).toBeGreaterThanOrEqual(6);
    const [pActive, pTriggered, pDisarmed, pInvisible, pVisibleEncOverlap, pFogEncOverlap] =
      walkablePositions as [
        { x: number; y: number },
        { x: number; y: number },
        { x: number; y: number },
        { x: number; y: number },
        { x: number; y: number },
        { x: number; y: number },
      ];

    const vis = new Array<boolean>(width * height).fill(true);
    const exp = new Array<boolean>(width * height).fill(true);
    // Keep pFogEncOverlap explored-but-not-visible to verify FOV privacy
    vis[pFogEncOverlap.y * width + pFogEncOverlap.x] = false;

    const syntheticTraps: readonly TrapNode[] = [
      { ...activeTrap, id: 'trap_active', pos: pActive, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
      { ...activeTrap, id: 'trap_triggered', pos: pTriggered, kind: 'ember_vent', triggered: true, disarmed: false, visible: true },
      { ...activeTrap, id: 'trap_disarmed', pos: pDisarmed, kind: 'corrode_snare', triggered: false, disarmed: true, visible: true },
      { ...activeTrap, id: 'trap_invisible', pos: pInvisible, kind: 'spike_plate', triggered: false, disarmed: false, visible: false },
      { ...activeTrap, id: 'trap_vis_enc', pos: pVisibleEncOverlap, kind: 'ember_vent', triggered: false, disarmed: false, visible: true },
      { ...activeTrap, id: 'trap_fog_enc', pos: pFogEncOverlap, kind: 'corrode_snare', triggered: false, disarmed: false, visible: true },
    ];

    const state: RunState = {
      ...baseRun,
      dungeon: {
        ...baseRun.dungeon,
        visible: vis,
        explored: exp,
        shrines: [],
        traps: syntheticTraps,
        encounters: [
          {
            id: 'enc_on_visible_trap',
            speciesId: 'corrode_moss',
            pos: pVisibleEncOverlap,
            tier: 'common',
            aiState: 'chasing',
            aggroRadius: 4,
            resolved: false,
          },
          {
            id: 'enc_on_fog_trap',
            speciesId: 'seal_stele',
            pos: pFogEncOverlap,
            tier: 'boss',
            aiState: 'idle',
            aggroRadius: 4,
            resolved: false,
          },
        ],
      },
    };

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const markerAt = (p: { x: number; y: number }): RoomMarker | undefined =>
      vm.dungeon.cells.find((c) => c.x === p.x && c.y === p.y)?.marker;

    expect(markerAt(pActive)).toBe('trap');
    expect(markerAt(pTriggered)).toBe('none');
    expect(markerAt(pDisarmed)).toBe('none');
    expect(markerAt(pInvisible)).toBe('none');
    // Visible encounter renders on top of trap
    expect(markerAt(pVisibleEncOverlap)).toBe('encounter');
    // Hidden boss in fog MUST NOT leak over explored trap
    expect(markerAt(pFogEncOverlap)).toBe('trap');

    // Malformed traps array / null elements never throw
    const malformedState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        traps: [null, undefined, { id: 'bad', pos: null }, { id: 'oob', pos: { x: -1, y: 999 } }],
      },
    } as unknown as RunState;
    expect(() => projectRunStateToViewModel(malformedState, { content: CONTENT_PACK })).not.toThrow();

    // Source-level zero-allocation invariant inside projectDungeon
    const adapterSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/liveAdapter.ts'), 'utf8');
    const fnStart = adapterSrc.indexOf('function projectDungeon(');
    const fnEnd = adapterSrc.indexOf('\nfunction ', fnStart + 1);
    const projectDungeonSrc = adapterSrc.slice(fnStart, fnEnd);
    expect(projectDungeonSrc).not.toContain('new Map<string');
    expect(projectDungeonSrc).not.toContain('new Set<string');
    expect(projectDungeonSrc).not.toMatch(/`\$\{[^}]+\},\$\{[^}]+\}`/);
  });

  it('formats all 3 TrapKind events, 1-HP survival floor, missing actor fallback & headline priority cleanly without forbidden terms', () => {
    // 1. spike_plate (断刃石板) via real sim step
    const f1Spike = findRunWithTrapKind(1, 'spike_plate');
    const adjSpike = positionAdjacentToTrap(f1Spike, 'spike_plate');
    const afterSpike = step(adjSpike.positioned, { type: 'move', dir: adjSpike.dir }, CONTENT_PACK);
    const vmSpike = projectRunStateToViewModel(afterSpike, { content: CONTENT_PACK });
    expect(vmSpike.latestEventLine).toContain('踏中断刃石板');
    expect(vmSpike.latestEventLine).toContain('檐鸣兽');
    expect(vmSpike.latestEventLine).toContain('损血 -6');
    expect(vmSpike.latestEventLine).not.toContain('充能');
    expect(vmSpike.latestEventLine).not.toContain('本层敌意');
    expect(findForbiddenTerm(vmSpike.latestEventLine ?? '')).toBeNull();
    expect(vmSpike.latestEventLine ?? '').not.toContain('⚠');

    // 2. ember_vent (余烬风口) with +1 charge
    const f3Ember = findRunWithTrapKind(3, 'ember_vent');
    const adjEmber = positionAdjacentToTrap(f3Ember, 'ember_vent');
    const emberReady: RunState = {
      ...adjEmber.positioned,
      party: {
        ...adjEmber.positioned.party,
        members: adjEmber.positioned.party.members.map((m, i) =>
          i === 0 ? { ...m, hp: m.maxHp, charge: 1 } : m,
        ),
      },
    };
    const afterEmber = step(emberReady, { type: 'move', dir: adjEmber.dir }, CONTENT_PACK);
    const vmEmber = projectRunStateToViewModel(afterEmber, { content: CONTENT_PACK });
    expect(vmEmber.latestEventLine).toContain('踏中余烬风口');
    expect(vmEmber.latestEventLine).toContain('檐鸣兽损血 -5');
    expect(vmEmber.latestEventLine).toContain('充能 +1');
    expect(vmEmber.latestEventLine).not.toContain('本层敌意');
    expect(findForbiddenTerm(vmEmber.latestEventLine ?? '')).toBeNull();

    // 3. corrode_snare (蚀雾机关) with +hostility
    const f2Corrode = findRunWithTrapKind(2, 'corrode_snare');
    const adjCorrode = positionAdjacentToTrap(f2Corrode, 'corrode_snare');
    const afterCorrode = step(
      { ...adjCorrode.positioned, floorHostility: 10 },
      { type: 'move', dir: adjCorrode.dir },
      CONTENT_PACK,
    );
    const vmCorrode = projectRunStateToViewModel(afterCorrode, { content: CONTENT_PACK });
    expect(vmCorrode.latestEventLine).toContain('踏中蚀雾机关');
    expect(vmCorrode.latestEventLine).toContain('檐鸣兽损血 -4');
    expect(vmCorrode.latestEventLine).toContain('本层敌意 +5');
    expect(vmCorrode.latestEventLine).not.toContain('充能');
    expect(findForbiddenTerm(vmCorrode.latestEventLine ?? '')).toBeNull();

    // 4. 1-HP non-lethal survival floor -> "1 血保底未损" + ember charge still displayed
    const oneHpEmber: RunState = {
      ...adjEmber.positioned,
      party: {
        ...adjEmber.positioned.party,
        members: adjEmber.positioned.party.members.map((m, i) =>
          i === 0 ? { ...m, hp: 1, charge: 1 } : m,
        ),
      },
    };
    const afterOneHp = step(oneHpEmber, { type: 'move', dir: adjEmber.dir }, CONTENT_PACK);
    const vmOneHp = projectRunStateToViewModel(afterOneHp, { content: CONTENT_PACK });
    expect(vmOneHp.latestEventLine).toContain('踏中余烬风口');
    expect(vmOneHp.latestEventLine).toContain('檐鸣兽');
    expect(vmOneHp.latestEventLine).toContain('1 血保底未损');
    expect(vmOneHp.latestEventLine).toContain('充能 +1');
    expect(findForbiddenTerm(vmOneHp.latestEventLine ?? '')).toBeNull();

    // 5. Headline priority over trailing non-headline events ('moved' / 'encounter_moved') & missing actorUid fallback ('主战')
    const headlineState: RunState = {
      ...afterSpike,
      tick: 12,
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 'trap_f1_0',
          kind: 'ember_vent',
          pos: adjSpike.trap.pos,
          actorUid: null,
          damage: 3,
          chargeGained: 1,
          hostilityDelta: 0,
        },
        {
          type: 'moved',
          dir: adjSpike.dir,
          from: adjSpike.positioned.dungeon.playerPos,
          to: adjSpike.trap.pos,
          floor: 1,
        },
      ],
    };
    const vmHeadline = projectRunStateToViewModel(headlineState, { content: CONTENT_PACK });
    expect(vmHeadline.latestEventLine).toBe('#12 踏中余烬风口 · 主战损血 -3 · 充能 +1');

    // 6. Bench member actorUid resolves exact bench species display name (e.g. 苔蚀兽)
    const benchMember = afterSpike.party.members[1]!;
    const benchTrapState: RunState = {
      ...afterSpike,
      tick: 15,
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 'trap_f1_1',
          kind: 'spike_plate',
          pos: adjSpike.trap.pos,
          actorUid: benchMember.uid,
          damage: 6,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    const vmBench = projectRunStateToViewModel(benchTrapState, { content: CONTENT_PACK });
    expect(vmBench.latestEventLine).toBe('#15 踏中断刃石板 · 苔蚀兽损血 -6');
  });
});

// =============================================================================
// 2. ExploreScene ?trap=1 Opt-In, Zero Drift, Restart Preservation, SFX & Burst
// =============================================================================

describe('R47-B Item 2: ExploreScene ?trap=1 Opt-In, Restart, Stage Stripping, SFX & trapBurst', () => {
  it('enables trapMode by default on browser entry, disables on ?legacy=1 / ?trap=0 (zero hash drift), and preserves trapMode across restart', () => {
    // Director sign-off (2026-12-01): Browser default URL now enables all 7 mature modes
    // (shrineChoiceMode, sanctuaryMode, vaultMode, trapMode, floorThemeMode, dedupeFloorEncounters, battleRewardMode),
    // while ?legacy=1 restores the zero-drift original baseline (all 7 omitted) and ?trap=0 opts out.
    // 1a. Default ?new=1&seed=3 enables all 7 mature modes including trapMode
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
      expect(defaultScene.runState?.trapMode).toBe(true);
      expect(Array.isArray(defaultScene.runState?.dungeon.traps)).toBe(true);
      const expectedDefaultBaseline = createRun(3, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: defaultScene.runState!.maxFloors,
        content: CONTENT_PACK,
        rollStarterAffixes: true,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        floorThemeMode: true,
        dedupeFloorEncounters: true,
        battleRewardMode: true,
        relicSynergyMode: true,
        eliteTrialMode: true,
        altarMode: true,
        secretRoomMode: true,
      });
      expect(stateHash(defaultScene.runState!)).toBe(stateHash(expectedDefaultBaseline));
    } finally {
      defaultScene.dispose();
    }
    activeEnv.restore();

    // 1b. ?legacy=1&new=1&seed=3 restores zero-drift legacy baseline with trapMode strictly omitted
    activeEnv = installFakeEnv({ search: '?legacy=1&new=1&seed=3' });
    const legacyScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
    };
    legacyScene.create();
    try {
      expect('trapMode' in legacyScene.runState!).toBe(false);
      expect('traps' in legacyScene.runState!.dungeon).toBe(false);
      const expectedLegacy = createRun(3, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: legacyScene.runState!.maxFloors,
        content: CONTENT_PACK,
        rollStarterAffixes: true,
      });
      expect(stateHash(legacyScene.runState!)).toBe(stateHash(expectedLegacy));
    } finally {
      legacyScene.dispose();
    }
    activeEnv.restore();

    // 2. ?trap=0 keeps trapMode omitted
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261130&trap=0' });
    const offScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
    };
    offScene.create();
    try {
      expect('trapMode' in offScene.runState!).toBe(false);
      expect('traps' in offScene.runState!.dungeon).toBe(false);
    } finally {
      offScene.dispose();
    }
    activeEnv.restore();

    // 3. Opt-in ?legacy=1&trap=1 enables trapMode, strips 'trap' from stageDungeonView while keeping minimap marker, and preserves trapMode across restart
    activeEnv = installFakeEnv({ search: '?legacy=1&new=1&seed=20261130&trap=1' });
    const trapScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      stageDungeonView: DungeonRenderView;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    trapScene.create();
    try {
      expect(trapScene.runState?.trapMode).toBe(true);
      expect(trapScene.runState?.dungeon.traps?.length).toBeGreaterThanOrEqual(1);

      const firstTrap = trapScene.runState!.dungeon.traps![0]!;
      const vmTrapCell = trapScene.currentVm.dungeon.cells.find(
        (c) => c.x === firstTrap.pos.x && c.y === firstTrap.pos.y,
      );
      const stageTrapCell = trapScene.stageDungeonView.cells.find(
        (c) => c.x === firstTrap.pos.x && c.y === firstTrap.pos.y,
      );
      expect(vmTrapCell?.marker).toBe('trap');
      expect(stageTrapCell?.marker).toBe('none');

      // Restart via launchHubRun preserves trapMode: true
      trapScene.launchHubRun({ ensureMeta: false, seedOverride: 20261131 });
      expect(trapScene.runState?.trapMode).toBe(true);
      expect(trapScene.runState?.dungeon.traps?.length).toBeGreaterThanOrEqual(1);
    } finally {
      trapScene.dispose();
    }
    activeEnv.restore();

    // 4. Resumed trapMode run (even on ?legacy=1 URL without ?trap=1) still preserves trapMode on restart!
    activeEnv = installFakeEnv({ search: '?legacy=1&new=1&seed=3' });
    const resumedTrapScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    resumedTrapScene.create();
    try {
      resumedTrapScene.runState = findRunWithTrapKind(1, 'spike_plate');
      resumedTrapScene.launchHubRun({ ensureMeta: false, seedOverride: 20261132 });
      expect(resumedTrapScene.runState?.trapMode).toBe(true);
      expect(Array.isArray(resumedTrapScene.runState?.dungeon.traps)).toBe(true);
    } finally {
      resumedTrapScene.dispose();
    }
  });

  it('triggers differentiated SFX + trapBurst on trap_triggered, renders burst (full & static reduced motion), decays in update(), and clears on floor descent/battle/dispose', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261130&trap=1' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      audio: { playCue: (cue: string, opts?: unknown) => boolean };
      trapBurst: { x: number; y: number; kind: TrapKind; elapsedSec: number; durationSec?: number } | null;
      onKeyDown(ev: KeyboardEvent): void;
      onKeyUp(ev: KeyboardEvent): void;
      update(time: number, delta: number): void;
      toggleMotionMode(): void;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
      drawTrapLandmark(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { tileSize: number; originX: number; originY: number },
        animTime: number,
      ): void;
    };
    scene.create();
    try {
      const audioSpy = vi.spyOn(scene.audio, 'playCue');
      const trapLandmarkSpy = vi.spyOn(scene, 'drawTrapLandmark');

      const cases: readonly {
        readonly floor: number;
        readonly kind: TrapKind;
        readonly expectedCue: string;
        readonly expectedElement: string;
      }[] = [
        { floor: 1, kind: 'spike_plate', expectedCue: 'hit-light', expectedElement: 'metal' },
        { floor: 3, kind: 'ember_vent', expectedCue: 'hit-light', expectedElement: 'fire' },
        { floor: 2, kind: 'corrode_snare', expectedCue: 'weakness-add', expectedElement: 'wood' },
      ];

      for (const c of cases) {
        audioSpy.mockClear();
        trapLandmarkSpy.mockClear();
        const run = findRunWithTrapKind(c.floor, c.kind);
        const { positioned, dir, trap } = positionAdjacentToTrap(run, c.kind);
        scene.runState = positioned;

        scene.onKeyDown(makeKey(DIR_TO_KEY[dir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[dir]));

        expect(audioSpy).toHaveBeenCalledWith(c.expectedCue, { element: c.expectedElement });
        expect(scene.trapBurst).not.toBeNull();
        expect(scene.trapBurst?.x).toBe(trap.pos.x);
        expect(scene.trapBurst?.y).toBe(trap.pos.y);
        expect(scene.trapBurst?.kind).toBe(c.kind);
        expect(scene.trapBurst?.elapsedSec).toBe(0);

        // Renders trap landmark + burst inside renderExploreStage cleanly
        const rec = createRecordingCanvas();
        scene.renderExploreStage(rec.ctx, scene.currentVm, 1280, 720);
        expect(trapLandmarkSpy).toHaveBeenCalledTimes(1);
        expect(rec.saveDepth()).toBe(0);
        expect(rec.saveCount()).toBe(rec.restoreCount());
        expect(rec.nonFinite).toEqual([]);
        expect(rec.shadowBlurs).toEqual([]);

        // Decays cleanly in update() until null
        for (let i = 0; i < 20; i += 1) {
          scene.update(1000 + i * 30, 30);
        }
        expect(scene.trapBurst).toBeNull();
      }

      // Reduced motion: still sets subtle static trapBurst, renders with zero non-finite coords, and decays cleanly
      scene.toggleMotionMode();
      const emberRun = findRunWithTrapKind(3, 'ember_vent');
      const adjEmber = positionAdjacentToTrap(emberRun, 'ember_vent');
      scene.runState = adjEmber.positioned;
      scene.onKeyDown(makeKey(DIR_TO_KEY[adjEmber.dir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[adjEmber.dir]));
      expect(scene.trapBurst).not.toBeNull();
      const recReduced = createRecordingCanvas();
      scene.renderExploreStage(recReduced.ctx, scene.currentVm, 1280, 720);
      expect(recReduced.saveDepth()).toBe(0);
      expect(recReduced.nonFinite).toEqual([]);
      for (let i = 0; i < 15; i += 1) {
        scene.update(2000 + i * 30, 30);
      }
      expect(scene.trapBurst).toBeNull();

      // Floor descent clears active trapBurst immediately
      scene.toggleMotionMode(); // back to full motion
      const f1Run = findRunWithTrapKind(1, 'spike_plate');
      const adjF1 = positionAdjacentToTrap(f1Run, 'spike_plate');
      scene.runState = adjF1.positioned;
      scene.onKeyDown(makeKey(DIR_TO_KEY[adjF1.dir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[adjF1.dir]));
      expect(scene.trapBurst).not.toBeNull();
      scene.runState = {
        ...scene.runState!,
        dungeon: {
          ...scene.runState!.dungeon,
          playerPos: { ...scene.runState!.dungeon.stairsPos },
          stairsUnlocked: true,
        },
      };
      scene.onKeyDown(makeKey('KeyE'));
      scene.onKeyUp(makeKey('KeyE'));
      expect(scene.runState?.floor).toBe(2);
      expect(scene.trapBurst).toBeNull();

      // Entering battle clears active trapBurst immediately
      const f2Run = findRunWithTrapKind(2, 'corrode_snare');
      const adjF2 = positionAdjacentToTrap(f2Run, 'corrode_snare');
      scene.runState = adjF2.positioned;
      scene.onKeyDown(makeKey(DIR_TO_KEY[adjF2.dir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[adjF2.dir]));
      expect(scene.trapBurst).not.toBeNull();
      const enc0 = f2Run.dungeon.encounters[0]!;
      const pPos = scene.runState!.dungeon.playerPos;
      // Place an unresolved encounter on the tile we just stepped from and step back into it
      const battleDir: Direction =
        adjF2.dir === 'right'
          ? 'left'
          : adjF2.dir === 'left'
            ? 'right'
            : adjF2.dir === 'down'
              ? 'up'
              : 'down';
      const foePos = adjF2.positioned.dungeon.playerPos;
      scene.runState = {
        ...scene.runState!,
        dungeon: {
          ...scene.runState!.dungeon,
          playerPos: pPos,
          encounters: [{ ...enc0, pos: foePos, resolved: false, aiState: 'idle' }],
        },
      };
      scene.onKeyDown(makeKey(DIR_TO_KEY[battleDir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[battleDir]));
      expect(scene.runState?.phase).toBe('battle');
      expect(scene.trapBurst).toBeNull();

      // Seed active trapBurst right before dispose() to confirm dispose clears it
      scene.trapBurst = { x: 2, y: 2, kind: 'spike_plate', elapsedSec: 0.05, durationSec: 0.42 };
      expect(scene.trapBurst).not.toBeNull();
    } finally {
      scene.dispose();
    }
    expect(scene.trapBurst).toBeNull();
  });
});

// =============================================================================
// 3. Differentiated drawTrapLandmark Geometry, Fog Gating & 1F-5F CVD Contrast
// =============================================================================

describe('R47-B Item 3: drawTrapLandmark Differentiated Rendering, Fog Gating & 1F-5F WCAG CVD Contrast', () => {
  it('renders all 3 active trap kinds + spent plates cleanly with balanced save/restore, zero shadowBlur/pure white-black, fog gating, and deterministic ember breathing', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261130&trap=1' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      toggleMotionMode(): void;
      drawTrapLandmark(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { tileSize: number; originX: number; originY: number },
        animTime: number,
      ): void;
    };
    scene.create();
    try {
      const baseDungeon = scene.runState!.dungeon;
      const mkFloor = (traps: readonly TrapNode[], visible: boolean, explored: boolean): DungeonFloor => {
        const vis = new Array<boolean>(baseDungeon.width * baseDungeon.height).fill(false);
        const exp = new Array<boolean>(baseDungeon.width * baseDungeon.height).fill(false);
        for (const t of traps) {
          const idx = t.pos.y * baseDungeon.width + t.pos.x;
          vis[idx] = visible;
          exp[idx] = explored;
        }
        return { ...baseDungeon, visible: vis, explored: exp, traps };
      };
      const metrics = { tileSize: 48, originX: 0, originY: 0 };

      // Hidden (!visible && !explored) and invisible (trap.visible === false) draw 0 calls
      const hiddenRec = createRecordingCanvas();
      scene.drawTrapLandmark(
        hiddenRec.ctx,
        mkFloor(
          [{ id: 't_hid', pos: { x: 2, y: 2 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: true }],
          false,
          false,
        ),
        metrics,
        0.5,
      );
      expect(hiddenRec.drawCalls()).toBe(0);
      expect(hiddenRec.saveDepth()).toBe(0);

      const invisibleRec = createRecordingCanvas();
      scene.drawTrapLandmark(
        invisibleRec.ctx,
        mkFloor(
          [{ id: 't_inv', pos: { x: 2, y: 2 }, kind: 'ember_vent', triggered: false, disarmed: false, visible: false }],
          true,
          true,
        ),
        metrics,
        0.5,
      );
      expect(invisibleRec.drawCalls()).toBe(0);
      expect(invisibleRec.saveDepth()).toBe(0);

      // Active spike_plate, ember_vent, corrode_snare + spent (triggered & disarmed)
      const recordsByKind: Record<string, CanvasRecord> = {};
      const samples: readonly { readonly key: string; readonly trap: TrapNode; readonly minDraws: number }[] = [
        {
          key: 'spike_plate',
          trap: { id: 't1', pos: { x: 2, y: 2 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
          minDraws: 4,
        },
        {
          key: 'ember_vent',
          trap: { id: 't2', pos: { x: 3, y: 2 }, kind: 'ember_vent', triggered: false, disarmed: false, visible: true },
          minDraws: 5,
        },
        {
          key: 'corrode_snare',
          trap: { id: 't3', pos: { x: 4, y: 2 }, kind: 'corrode_snare', triggered: false, disarmed: false, visible: true },
          minDraws: 4,
        },
        {
          key: 'spent_triggered',
          trap: { id: 't4', pos: { x: 5, y: 2 }, kind: 'spike_plate', triggered: true, disarmed: false, visible: true },
          minDraws: 3,
        },
        {
          key: 'spent_disarmed',
          trap: { id: 't5', pos: { x: 6, y: 2 }, kind: 'corrode_snare', triggered: false, disarmed: true, visible: true },
          minDraws: 3,
        },
      ];

      for (const s of samples) {
        const rec = createRecordingCanvas();
        scene.drawTrapLandmark(rec.ctx, mkFloor([s.trap], true, true), metrics, 0.5);
        expect(rec.drawCalls(), `${s.key} draw calls`).toBeGreaterThanOrEqual(s.minDraws);
        expect(rec.saveDepth(), `${s.key} save depth`).toBe(0);
        expect(rec.saveCount(), `${s.key} balanced save/restore`).toBe(rec.restoreCount());
        expect(rec.nonFinite, `${s.key} finite coords`).toEqual([]);
        expect(rec.shadowBlurs, `${s.key} zero shadowBlur`).toEqual([]);
        for (const style of [...rec.fillStyles, ...rec.strokeStyles]) {
          expect(style, `${s.key} no pure white/black`).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
        }
        recordsByKind[s.key] = rec;

        // Also renders cleanly under explored-but-not-visible fog memory
        const recExp = createRecordingCanvas();
        scene.drawTrapLandmark(recExp.ctx, mkFloor([s.trap], false, true), metrics, 0.5);
        expect(recExp.drawCalls(), `${s.key} explored draw calls`).toBeGreaterThanOrEqual(s.minDraws - 1);
        expect(recExp.saveDepth(), `${s.key} explored save depth`).toBe(0);
        expect(recExp.saveCount(), `${s.key} explored balanced save/restore`).toBe(recExp.restoreCount());
        expect(recExp.nonFinite, `${s.key} explored finite coords`).toEqual([]);
        expect(recExp.shadowBlurs, `${s.key} explored zero shadowBlur`).toEqual([]);
      }

      // Differentiated palettes: each active kind uses its own canonical accent tokens
      expect(
        recordsByKind['spike_plate']!.fillStyles.some((s) => s.includes(PALETTE.dangerCoral)) ||
          recordsByKind['spike_plate']!.strokeStyles.some((s) => s.includes(PALETTE.dangerCoral)),
      ).toBe(true);
      expect(
        recordsByKind['ember_vent']!.fillStyles.some((s) => s.includes(PALETTE.amberPrimary) || s.includes(PALETTE.amberBright)),
      ).toBe(true);
      expect(
        recordsByKind['corrode_snare']!.strokeStyles.some((s) => s.includes(PALETTE.jadeBright)) &&
          (recordsByKind['corrode_snare']!.fillStyles.some((s) => s.includes(PALETTE.weaknessViolet)) ||
            recordsByKind['corrode_snare']!.strokeStyles.some((s) => s.includes(PALETTE.weaknessViolet))),
      ).toBe(true);
      expect(
        recordsByKind['spent_triggered']!.strokeStyles.some((s) => s.includes(PALETTE.borderStrong)),
      ).toBe(true);

      // Ember vent breathing glow is deterministic in full motion and static under reducedMotion
      const emberFloor = mkFloor(
        [{ id: 't_e', pos: { x: 3, y: 2 }, kind: 'ember_vent', triggered: false, disarmed: false, visible: true }],
        true,
        true,
      );
      const recFullT0 = createRecordingCanvas();
      const recFullT1 = createRecordingCanvas();
      scene.drawTrapLandmark(recFullT0.ctx, emberFloor, metrics, 0.0);
      scene.drawTrapLandmark(recFullT1.ctx, emberFloor, metrics, 0.5);
      expect(recFullT0.fillStyles).not.toEqual(recFullT1.fillStyles);

      scene.toggleMotionMode();
      const recRedT0 = createRecordingCanvas();
      const recRedT1 = createRecordingCanvas();
      scene.drawTrapLandmark(recRedT0.ctx, emberFloor, metrics, 0.0);
      scene.drawTrapLandmark(recRedT1.ctx, emberFloor, metrics, 0.5);
      expect(recRedT0.fillStyles).toEqual(recRedT1.fillStyles);
      expect(recRedT0.strokeStyles).toEqual(recRedT1.strokeStyles);
    } finally {
      scene.dispose();
    }
  });

  it('meets WCAG AA contrast (>= 3.5:1 active, >= 3.0:1 spent) across Normal, Protanopia & Deuteranopia against ALL 5 floor surfaces (1F-5F floorBase & floorWash)', () => {
    const floorNumbers: readonly FloorNumber[] = [1, 2, 3, 4, 5];
    const activeAccents = [
      PALETTE.dangerCoral,
      PALETTE.textPrimary,
      PALETTE.amberPrimary,
      PALETTE.amberBright,
      PALETTE.jadeBright,
      PALETTE.weaknessViolet,
    ] as const;

    for (const floorNum of floorNumbers) {
      const palette = FLOOR_THEMES[floorNum].palette;
      const surfaces = [palette.floorBase, palette.floorWash] as const;

      for (const bg of surfaces) {
        // Active trap accents (both visible solid & explored 0.86 alpha) >= 3.5:1
        for (const fg of activeAccents) {
          for (const alpha of [1.0, 0.86] as const) {
            const comp = alpha === 1.0 ? fg : compositeHexOverBg(fg, bg, alpha);
            expect(
              contrastRatio(comp, bg),
              `Normal F${floorNum} ${fg}@${alpha} vs ${bg}`,
            ).toBeGreaterThanOrEqual(3.5);
            expect(
              contrastRatio(simulateCvdHex(comp, 'protanopia'), simulateCvdHex(bg, 'protanopia')),
              `Protanopia F${floorNum} ${fg}@${alpha} vs ${bg}`,
            ).toBeGreaterThanOrEqual(3.5);
            expect(
              contrastRatio(simulateCvdHex(comp, 'deuteranopia'), simulateCvdHex(bg, 'deuteranopia')),
              `Deuteranopia F${floorNum} ${fg}@${alpha} vs ${bg}`,
            ).toBeGreaterThanOrEqual(3.5);
          }
        }

        // Spent plate borderStrong (both visible solid & explored 0.88 alpha) >= 3.0:1
        for (const alpha of [1.0, 0.88] as const) {
          const comp = alpha === 1.0 ? PALETTE.borderStrong : compositeHexOverBg(PALETTE.borderStrong, bg, alpha);
          expect(
            contrastRatio(comp, bg),
            `Normal F${floorNum} spent borderStrong@${alpha} vs ${bg}`,
          ).toBeGreaterThanOrEqual(3.0);
          expect(
            contrastRatio(simulateCvdHex(comp, 'protanopia'), simulateCvdHex(bg, 'protanopia')),
            `Protanopia F${floorNum} spent borderStrong@${alpha} vs ${bg}`,
          ).toBeGreaterThanOrEqual(3.0);
          expect(
            contrastRatio(simulateCvdHex(comp, 'deuteranopia'), simulateCvdHex(bg, 'deuteranopia')),
            `Deuteranopia F${floorNum} spent borderStrong@${alpha} vs ${bg}`,
          ).toBeGreaterThanOrEqual(3.0);
        }
      }
    }
  });

  it('[R47-R2 P1] draws player token strictly AFTER drawTrapLandmark/drawVaultLandmark when resting (no glide/adjacent foe) on a triggered trap or vault tile', () => {
    activeEnv = installFakeEnv({ search: '?trap=1&vault=1&new=1&seed=3' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      playerGlideFrom: { x: number; y: number } | null;
      playerGlideTo: { x: number; y: number } | null;
      playerWallBump: unknown;
      shrineBurst: unknown;
      trapBurst: unknown;
      refreshViewModel(): void;
      drawTrapLandmark(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { tileSize: number; originX: number; originY: number },
        animTime: number,
      ): void;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
    };
    scene.create();
    try {
      const baseState = scene.runState!;
      const pPos = baseState.dungeon.playerPos;
      const pIdx = pPos.y * baseState.dungeon.width + pPos.x;
      const vis = [...baseState.dungeon.visible];
      const exp = [...baseState.dungeon.explored];
      vis[pIdx] = true;
      exp[pIdx] = true;

      // Case 1: Resting on a triggered trap tile with zero encounters and zero glide/burst
      scene.runState = {
        ...baseState,
        dungeon: {
          ...baseState.dungeon,
          visible: vis,
          explored: exp,
          encounters: [],
          shrines: [],
          sanctuaries: [],
          vaults: [],
          traps: [
            {
              id: 't_under_player',
              pos: { x: pPos.x, y: pPos.y },
              kind: 'spike_plate',
              triggered: true,
              disarmed: false,
              visible: true,
            },
          ],
        },
      };
      scene.playerGlideFrom = null;
      scene.playerGlideTo = null;
      scene.playerWallBump = null;
      scene.shrineBurst = null;
      scene.trapBurst = null;
      scene.refreshViewModel();

      const rec = createRecordingCanvas();
      let drawsAtTrapEnd = -1;
      const origDrawTrap = scene.drawTrapLandmark.bind(scene);
      scene.drawTrapLandmark = (ctx, dungeon, metrics, animTime) => {
        origDrawTrap(ctx, dungeon, metrics, animTime);
        drawsAtTrapEnd = rec.drawCalls();
      };

      scene.renderExploreStage(rec.ctx, scene.currentVm, 1280, 720);
      expect(drawsAtTrapEnd).toBeGreaterThan(0);
      // Player token MUST be drawn in Pass C AFTER drawTrapLandmark (not buried underneath!)
      expect(rec.drawCalls()).toBeGreaterThan(drawsAtTrapEnd);
      expect(rec.saveDepth()).toBe(0);

      // Case 2: Resting on a vault tile also draws player token strictly AFTER Pass A0 landmarks
      scene.runState = {
        ...baseState,
        dungeon: {
          ...baseState.dungeon,
          visible: vis,
          explored: exp,
          encounters: [],
          shrines: [],
          sanctuaries: [],
          traps: [],
          vaults: [
            {
              id: 'v_under_player',
              pos: { x: pPos.x, y: pPos.y },
              opened: true,
              alertRadius: 9,
            },
          ],
        },
      };
      scene.refreshViewModel();
      const recVault = createRecordingCanvas();
      let drawsAtVaultEnd = -1;
      scene.drawTrapLandmark = (ctx, dungeon, metrics, animTime) => {
        origDrawTrap(ctx, dungeon, metrics, animTime);
        drawsAtVaultEnd = recVault.drawCalls();
      };
      scene.renderExploreStage(recVault.ctx, scene.currentVm, 1280, 720);
      expect(drawsAtVaultEnd).toBeGreaterThan(0);
      expect(recVault.drawCalls()).toBeGreaterThan(drawsAtVaultEnd);
      expect(recVault.saveDepth()).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. Static Redline Audit Across Owned Files
// =============================================================================

describe('R47-B Item 4: Static Redline Audit', () => {
  it('enforces zero forbidden terms, zero Math.random, zero pure white/black hex, zero shadowBlur & zero raw stars across owned files', () => {
    const ownedFiles = ['src/ui/liveAdapter.ts', 'src/scenes/ExploreScene.ts'] as const;
    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Math.random in ${rel}`).not.toContain('Math.' + 'random');
      expect(src, `Pure white/black hex in ${rel}`).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      expect(src, `shadowBlur in ${rel}`).not.toContain('shadow' + 'Blur');
      expect(src, `Western star in ${rel}`).not.toContain('★');
    }

    const liveAdapterSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/ui/liveAdapter.ts'),
      'utf8',
    );
    expect(liveAdapterSrc).not.toContain('⚠');
  });
});
