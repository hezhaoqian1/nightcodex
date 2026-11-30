import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { PALETTE } from '../src/render/palette';
import {
  createRun,
  type DungeonFloor,
  type TileKind,
  type TrapNode,
  type VaultNode,
} from '../src/sim/index';
import { computeFloorTelemetry } from '../src/ui/floorTelemetry';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type {
  DungeonView,
  FloorTelemetryView,
  MinimapCellView,
  RoomMarker,
  SettlementView,
  UiViewModel,
} from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM & Canvas Spy Harness
// =============================================================================

interface RecordedFillPath {
  readonly fillStyle: string;
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly segments: number;
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: string;
}

interface CanvasSpy {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillRects: RecordedRect[];
  readonly fillPaths: RecordedFillPath[];
  readonly strokes: RecordedStroke[];
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly maxShadowBlur: () => number;
  readonly nonFiniteCount: () => number;
  reset(): void;
}

function createCanvasSpy(): CanvasSpy {
  let fillStyle = '';
  let strokeStyle = '';
  let lineWidth = 1;
  let shadowBlur = 0;
  let maxShadowBlurVal = 0;
  let saveCalls = 0;
  let restoreCalls = 0;
  let nonFiniteHits = 0;
  let currentSegments = 0;

  const fillRects: RecordedRect[] = [];
  const fillPaths: RecordedFillPath[] = [];
  const strokes: RecordedStroke[] = [];

  const checkFinite = (...nums: number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) nonFiniteHits += 1;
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
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = Number(v);
      checkFinite(lineWidth);
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = Number(v);
      if (shadowBlur > maxShadowBlurVal) maxShadowBlurVal = shadowBlur;
    },
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    setLineDash() {},
    getLineDash: () => [],
    save() {
      saveCalls += 1;
    },
    restore() {
      restoreCalls += 1;
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      checkFinite(a, b, c, d, e, f);
    },
    translate(x: number, y: number) {
      checkFinite(x, y);
    },
    scale(x: number, y: number) {
      checkFinite(x, y);
    },
    rotate(a: number) {
      checkFinite(a);
    },
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
      fillRects.push({ x, y, w, h, fillStyle });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
      strokes.push({ strokeStyle, lineWidth, segments: 4 });
    },
    beginPath() {
      currentSegments = 0;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite(x, y);
    },
    lineTo(x: number, y: number) {
      checkFinite(x, y);
      currentSegments += 1;
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkFinite(x, y, r, s, e);
      currentSegments += 1;
    },
    ellipse(x: number, y: number, rx: number, ry: number) {
      checkFinite(x, y, rx, ry);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite(cpx, cpy, x, y);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite(cp1x, cp1y, cp2x, cp2y, x, y);
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    clip() {},
    fill() {
      fillPaths.push({ fillStyle });
    },
    stroke() {
      strokes.push({ strokeStyle, lineWidth, segments: currentSegments });
    },
    fillText() {},
    strokeText() {},
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fillRects,
    fillPaths,
    strokes,
    saveCount: () => saveCalls,
    restoreCount: () => restoreCalls,
    maxShadowBlur: () => maxShadowBlurVal,
    nonFiniteCount: () => nonFiniteHits,
    reset() {
      fillRects.length = 0;
      fillPaths.length = 0;
      strokes.length = 0;
      saveCalls = 0;
      restoreCalls = 0;
      maxShadowBlurVal = 0;
      nonFiniteHits = 0;
      currentSegments = 0;
    },
  };
}

interface ListenerRecord {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = 0;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerRecord[] = [];
  public canvasSpy: CanvasSpy | null = null;
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, true);
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, false);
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
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._text = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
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

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {}
  public blur(): void {}
  public closest(): FakeElement | null {
    return null;
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || kind !== '2d') return null;
    if (this.canvasSpy === null) this.canvasSpy = createCanvasSpy();
    return this.canvasSpy.ctx;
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

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly windowObj: {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
  };
  readonly windowListeners: ListenerRecord[];
  dispatchWindowResize(): void;
  restore(): void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

function installFakeDom(initialDpr = 1): InstalledDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const windowListeners: ListenerRecord[] = [];
  const docListeners: ListenerRecord[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      const cap = Boolean(capture);
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: initialDpr,
    matchMedia: () => ({ matches: false }),
    addEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeButtonElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: windowObj, configurable: true, writable: true });

  return {
    host: new FakeElement('div'),
    windowObj,
    windowListeners,
    dispatchWindowResize(): void {
      for (const entry of [...windowListeners]) {
        if (entry.type === 'resize') entry.listener({ type: 'resize' });
      }
    },
    restore() {
      for (const key of DOM_KEYS) {
        const desc = prev.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

let activeDom: InstalledDom | null = null;
afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Synthetic Dungeon Builders
// =============================================================================

function buildSyntheticFloor(overrides?: {
  readonly exploredCoords?: readonly (readonly [number, number])[];
  readonly visibleCoords?: readonly (readonly [number, number])[];
  readonly vaults?: readonly VaultNode[];
  readonly traps?: readonly TrapNode[];
}): DungeonFloor {
  const width = 6;
  const height = 6;
  const total = width * height;
  const tiles: TileKind[] = Array.from({ length: total }, (_, idx) => {
    const x = idx % width;
    const y = Math.floor(idx / width);
    if (x === 0 || y === 0 || x === width - 1 || y === height - 1) return 'wall';
    if (x === 4 && y === 4) return 'stairs_down';
    return 'floor';
  });
  const explored = new Array<boolean>(total).fill(false);
  for (const [x, y] of overrides?.exploredCoords ?? [[1, 1]]) {
    explored[y * width + x] = true;
  }
  const visible = new Array<boolean>(total).fill(false);
  for (const [x, y] of overrides?.visibleCoords ?? []) {
    visible[y * width + x] = true;
  }

  return {
    width,
    height,
    floorIndex: 2,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: [{ id: 0, x: 1, y: 1, width: 4, height: 4, center: { x: 2, y: 2 }, kind: 'spawn' }],
    playerPos: { x: 1, y: 1 },
    stairsPos: { x: 4, y: 4 },
    encounters: [],
    shrines: [],
    sanctuaries: [],
    ...(overrides?.vaults !== undefined ? { vaults: overrides.vaults } : {}),
    ...(overrides?.traps !== undefined ? { traps: overrides.traps } : {}),
    visionRadius: 5,
    visible,
    explored,
  };
}

function buildMinimapDungeon(options?: {
  readonly floor?: number;
  readonly specials?: readonly {
    readonly x: number;
    readonly y: number;
    readonly fog: MinimapCellView['fog'];
    readonly marker: RoomMarker;
  }[];
  readonly floorTelemetry?: FloorTelemetryView;
}): DungeonView {
  const width = 16;
  const height = 16;
  const cells: MinimapCellView[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inVisRoom = x >= 2 && x <= 5 && y >= 2 && y <= 4;
      const inExpRoom = x >= 9 && x <= 12 && y >= 8 && y <= 10;
      let fog: MinimapCellView['fog'] = 'hidden';
      let walkable = false;
      let marker: RoomMarker = 'none';

      if (inVisRoom) {
        fog = 'visible';
        walkable = true;
      } else if (inExpRoom) {
        fog = 'explored';
        walkable = true;
      }

      const sp = options?.specials?.find((s) => s.x === x && s.y === y);
      if (sp) {
        fog = sp.fog;
        walkable = true;
        marker = sp.marker;
      }

      cells.push({ x, y, walkable, fog, marker, hasLantern: false });
    }
  }

  return {
    floor: options?.floor ?? 2,
    maxFloor: 5,
    floorTitle: '残灯回廊',
    width,
    height,
    playerX: 3,
    playerY: 3,
    turn: 4,
    exploredPct: 30,
    ...(options?.floorTelemetry !== undefined ? { floorTelemetry: options.floorTelemetry } : {}),
    cells,
  };
}

// =============================================================================
// 1. Anti-Spoiler Vault & Trap Counts in Floor Telemetry
// =============================================================================

describe('R47-A Item 1: Anti-spoiler discoveredUnopenedVaults & discoveredActiveTraps in computeFloorTelemetry', () => {
  it('never leaks unexplored vaults, opened vaults, unexplored traps, concealed (visible=false) traps, triggered traps, or disarmed traps, and omits optional keys when count is 0', () => {
    const floor = buildSyntheticFloor({
      exploredCoords: [
        [1, 1],
        [2, 1], // opened vault -> excluded
        [3, 1], // concealed trap (visible=false) -> excluded!
        [1, 2], // triggered trap -> excluded
        [2, 2], // disarmed trap -> excluded
      ],
      visibleCoords: [
        [4, 1], // visible without explored -> strict anti-spoiler excludes
        [4, 2], // visible without explored -> strict anti-spoiler excludes
      ],
      vaults: [
        { id: 'v_unexplored', pos: { x: 4, y: 1 }, opened: false, alertRadius: 6 },
        { id: 'v_opened', pos: { x: 2, y: 1 }, opened: true, alertRadius: 6 },
      ],
      traps: [
        { id: 't_unexplored', pos: { x: 4, y: 2 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
        { id: 't_concealed', pos: { x: 3, y: 1 }, kind: 'ember_vent', triggered: false, disarmed: false, visible: false },
        { id: 't_triggered', pos: { x: 1, y: 2 }, kind: 'spike_plate', triggered: true, disarmed: false, visible: true },
        { id: 't_disarmed', pos: { x: 2, y: 2 }, kind: 'corrode_snare', triggered: false, disarmed: true, visible: true },
      ],
    });

    const telemetry = computeFloorTelemetry(floor);
    expect(telemetry.discoveredUnopenedVaults).toBeUndefined();
    expect(telemetry.discoveredActiveTraps).toBeUndefined();
    // Exact object parity with legacy tests when neither vaults nor traps are discovered
    expect(Object.prototype.hasOwnProperty.call(telemetry, 'discoveredUnopenedVaults')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(telemetry, 'discoveredActiveTraps')).toBe(false);
    expect(telemetry).toEqual({
      exploredPct: 31, // 5 / 16 walkable tiles explored -> Math.floor(500 / 16) = 31
      remainingRoamers: 0,
      discoveredUnclaimedRelics: 0,
      discoveredUnclaimedSanctuaries: 0,
      stairsStatus: 'undiscovered',
      stairsLabel: '石阶·未寻',
    });
  });

  it('accurately counts explored unopened vaults and explored visible active traps, and omits keys again once opened/triggered/disarmed', () => {
    const floor = buildSyntheticFloor({
      exploredCoords: [
        [1, 1],
        [2, 1], // vault 1 (unopened)
        [3, 1], // vault 2 (unopened)
        [1, 2], // trap 1 (active + visible)
        [2, 2], // trap 2 (active + visible)
        [3, 2], // trap 3 (concealed visible=false -> ignored)
      ],
      vaults: [
        { id: 'v1', pos: { x: 2, y: 1 }, opened: false, alertRadius: 6 },
        { id: 'v2', pos: { x: 3, y: 1 }, opened: false, alertRadius: 6 },
        { id: 'v3_hidden', pos: { x: 4, y: 3 }, opened: false, alertRadius: 6 },
      ],
      traps: [
        { id: 't1', pos: { x: 1, y: 2 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
        { id: 't2', pos: { x: 2, y: 2 }, kind: 'corrode_snare', triggered: false, disarmed: false, visible: true },
        { id: 't3_concealed', pos: { x: 3, y: 2 }, kind: 'ember_vent', triggered: false, disarmed: false, visible: false },
        { id: 't4_hidden', pos: { x: 4, y: 1 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
      ],
    });

    const t1 = computeFloorTelemetry(floor);
    expect(t1.discoveredUnopenedVaults).toBe(2);
    expect(t1.discoveredActiveTraps).toBe(2);

    // Open one vault & trigger one trap -> counts drop to 1 & 1
    const t2 = computeFloorTelemetry({
      ...floor,
      vaults: floor.vaults!.map((v) => (v.id === 'v1' ? { ...v, opened: true } : v)),
      traps: floor.traps!.map((t) => (t.id === 't1' ? { ...t, triggered: true } : t)),
    });
    expect(t2.discoveredUnopenedVaults).toBe(1);
    expect(t2.discoveredActiveTraps).toBe(1);

    // Open remaining discovered vault & disarm remaining discovered trap -> optional keys omitted
    const t3 = computeFloorTelemetry({
      ...floor,
      vaults: floor.vaults!.map((v) => (v.id === 'v1' || v.id === 'v2' ? { ...v, opened: true } : v)),
      traps: floor.traps!.map((t) =>
        t.id === 't1' ? { ...t, triggered: true } : t.id === 't2' ? { ...t, disarmed: true } : t,
      ),
    });
    expect(t3.discoveredUnopenedVaults).toBeUndefined();
    expect(t3.discoveredActiveTraps).toBeUndefined();
    expect('discoveredUnopenedVaults' in t3).toBe(false);
    expect('discoveredActiveTraps' in t3).toBe(false);
  });

  it('defensively ignores null entries, fractional/NaN/out-of-bounds positions, and wires liveAdapter with vaultMode & trapMode', () => {
    const badFloor = buildSyntheticFloor({
      exploredCoords: [[1, 1], [2, 2]],
      vaults: [
        null as unknown as VaultNode,
        { id: 'v_nan', pos: { x: Number.NaN, y: 1 }, opened: false, alertRadius: 5 },
        { id: 'v_frac', pos: { x: 1.5, y: 1.5 }, opened: false, alertRadius: 5 },
        { id: 'v_oob', pos: { x: 99, y: -1 }, opened: false, alertRadius: 5 },
      ],
      traps: [
        undefined as unknown as TrapNode,
        { id: 't_nan', pos: { x: 1, y: Number.NaN }, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
        { id: 't_frac', pos: { x: 2.2, y: 2.8 }, kind: 'ember_vent', triggered: false, disarmed: false, visible: true },
        { id: 't_oob', pos: { x: -2, y: 2 }, kind: 'corrode_snare', triggered: false, disarmed: false, visible: true },
      ],
    });
    const safe = computeFloorTelemetry(badFloor);
    expect(safe.discoveredUnopenedVaults).toBeUndefined();
    expect(safe.discoveredActiveTraps).toBeUndefined();

    // Live simulation with vaultMode + trapMode enabled -> revealing tiles reflects in projectRunStateToViewModel
    const run = createRun(20261201, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      vaultMode: true,
      trapMode: true,
    });
    const firstVault = run.dungeon.vaults?.[0];
    const firstTrap = run.dungeon.traps?.[0];
    expect(firstVault).toBeDefined();
    expect(firstTrap).toBeDefined();

    if (firstVault && firstTrap) {
      // Mask both vault and trap tiles as unexplored -> must not leak
      const hiddenExplored = [...run.dungeon.explored];
      hiddenExplored[firstVault.pos.y * run.dungeon.width + firstVault.pos.x] = false;
      for (const tr of run.dungeon.traps ?? []) {
        hiddenExplored[tr.pos.y * run.dungeon.width + tr.pos.x] = false;
      }
      const hiddenVm = projectRunStateToViewModel(
        { ...run, dungeon: { ...run.dungeon, explored: hiddenExplored } },
        { content: CONTENT_PACK },
      );
      expect(hiddenVm.dungeon.floorTelemetry?.discoveredUnopenedVaults).toBeUndefined();
      expect(hiddenVm.dungeon.floorTelemetry?.discoveredActiveTraps).toBeUndefined();

      // Reveal vault & trap tiles -> counts appear cleanly in floorTelemetry
      const revealedExplored = [...hiddenExplored];
      revealedExplored[firstVault.pos.y * run.dungeon.width + firstVault.pos.x] = true;
      revealedExplored[firstTrap.pos.y * run.dungeon.width + firstTrap.pos.x] = true;
      const revealedVm = projectRunStateToViewModel(
        {
          ...run,
          dungeon: {
            ...run.dungeon,
            explored: revealedExplored,
            traps: (run.dungeon.traps ?? []).map((t) =>
              t.id === firstTrap.id ? { ...t, visible: true, triggered: false, disarmed: false } : t,
            ),
          },
        },
        { content: CONTENT_PACK },
      );
      expect(revealedVm.dungeon.floorTelemetry?.discoveredUnopenedVaults).toBe(1);
      expect(revealedVm.dungeon.floorTelemetry?.discoveredActiveTraps).toBe(1);
    }
  });
});

// =============================================================================
// 2. Fog-Safe Minimap 'trap' Legend, HiDPI Redraw & Telemetry Chips
// =============================================================================

describe('R47-A Item 2: Fog-safe 机关 minimap legend, HiDPI icon redraw & 宝库/机关 telemetry chips', () => {
  it('hides 机关 legend under fog=hidden (zero Step-0 leak), reveals on fog=explored/visible, draws crisp trap marker on legend & minimap with DPR resize support, and hides again once cleared', () => {
    activeDom = installFakeDom(1);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    const allLegendItems = activeDom.host.findAllByClass('nc-legend-item');
    const trapLegendItem = allLegendItems.find((el) => el.dataset.legendMarker === 'trap');
    const vaultLegendItem = allLegendItems.find((el) => el.dataset.legendMarker === 'vault');
    expect(trapLegendItem, '机关 legend item must exist in minimap legend DOM').toBeDefined();
    expect(trapLegendItem!.textContent).toBe('机关');
    expect(trapLegendItem!.hidden).toBe(true);

    // Verify 机关 legend canvas drew drawRoomMarker(ctx, 'trap', ...) in dangerCoral with balanced save/restore
    const trapLegendCanvas = trapLegendItem!.findByClass('nc-legend-canvas')!;
    expect(trapLegendCanvas.width).toBe(12);
    expect(trapLegendCanvas.canvasSpy).not.toBeNull();
    expect(trapLegendCanvas.canvasSpy!.fillPaths.some((p) => p.fillStyle === PALETTE.dangerCoral)).toBe(true);
    expect(trapLegendCanvas.canvasSpy!.strokes.some((s) => s.strokeStyle === PALETTE.dangerCoral)).toBe(true);
    expect(trapLegendCanvas.canvasSpy!.saveCount()).toBe(trapLegendCanvas.canvasSpy!.restoreCount());
    expect(trapLegendCanvas.canvasSpy!.maxShadowBlur()).toBe(0);
    expect(trapLegendCanvas.canvasSpy!.nonFiniteCount()).toBe(0);

    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;

    // 1. Step 0: trap cell exists on floor but fog='hidden' -> MUST stay hidden & NOT draw dangerCoral trap on minimap
    hud.update(
      {
        ...baseVm,
        dungeon: buildMinimapDungeon({
          specials: [{ x: 14, y: 14, fog: 'hidden', marker: 'trap' }],
        }),
      },
      { isPreview: false },
    );
    const mmSpy = minimapCanvas.canvasSpy!;
    expect(mmSpy).not.toBeNull();
    expect(trapLegendItem!.hidden, 'hidden trap must NEVER leak 机关 legend on Step 0').toBe(true);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(6);
    expect(mmSpy.fillPaths.some((p) => p.fillStyle === PALETTE.dangerCoral)).toBe(false);

    // 2. Trap discovered (fog='explored') -> 机关 legend reveals (7 visible items) & minimap draws trap glyph
    mmSpy.reset();
    hud.update(
      {
        ...baseVm,
        dungeon: buildMinimapDungeon({
          specials: [{ x: 10, y: 9, fog: 'explored', marker: 'trap' }],
        }),
      },
      { isPreview: false },
    );
    expect(trapLegendItem!.hidden).toBe(false);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(7);
    expect(mmSpy.fillPaths.some((p) => p.fillStyle === PALETTE.dangerCoral)).toBe(true);
    expect(mmSpy.strokes.some((s) => s.strokeStyle === PALETTE.dangerCoral)).toBe(true);
    expect(mmSpy.saveCount()).toBe(mmSpy.restoreCount());
    expect(mmSpy.maxShadowBlur()).toBe(0);
    expect(mmSpy.nonFiniteCount()).toBe(0);

    // 3. Both vault & trap discovered (fog='visible') -> BOTH 宝库 & 机关 legend items visible (8 items)
    // Also verify zero Uint8Array allocations during minimap repaint!
    const OrigUint8Array = globalThis.Uint8Array;
    let uint8Allocs = 0;
    Object.defineProperty(globalThis, 'Uint8Array', {
      value: new Proxy(OrigUint8Array, {
        construct(target, args, newTarget) {
          uint8Allocs += 1;
          return Reflect.construct(target, args, newTarget);
        },
      }),
      configurable: true,
      writable: true,
    });
    try {
      mmSpy.reset();
      hud.update(
        {
          ...baseVm,
          dungeon: buildMinimapDungeon({
            specials: [
              { x: 4, y: 3, fog: 'visible', marker: 'trap' },
              { x: 5, y: 4, fog: 'visible', marker: 'vault' },
            ],
          }),
        },
        { isPreview: false },
      );
      expect(uint8Allocs, 'minimap trap/vault repaint must allocate 0 Uint8Arrays').toBe(0);
    } finally {
      Object.defineProperty(globalThis, 'Uint8Array', {
        value: OrigUint8Array,
        configurable: true,
        writable: true,
      });
    }
    expect(trapLegendItem!.hidden).toBe(false);
    expect(vaultLegendItem!.hidden).toBe(false);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(8);
    expect(mmSpy.saveCount()).toBe(mmSpy.restoreCount());

    // 4. DPR resize 1 -> 2 -> 1 redraws 机关 legend canvas cleanly
    activeDom.windowObj.devicePixelRatio = 2;
    activeDom.dispatchWindowResize();
    expect(trapLegendCanvas.width).toBe(24);
    expect(trapLegendCanvas.height).toBe(24);
    expect(trapLegendCanvas.canvasSpy!.saveCount()).toBe(trapLegendCanvas.canvasSpy!.restoreCount());

    activeDom.windowObj.devicePixelRatio = 1;
    activeDom.dispatchWindowResize();
    expect(trapLegendCanvas.width).toBe(12);
    expect(trapLegendCanvas.height).toBe(12);

    // 5. Trap triggered/disarmed (marker='none') -> 机关 legend hides again cleanly
    mmSpy.reset();
    hud.update(
      {
        ...baseVm,
        dungeon: buildMinimapDungeon({
          specials: [{ x: 4, y: 3, fog: 'visible', marker: 'none' }],
        }),
      },
      { isPreview: false },
    );
    expect(trapLegendItem!.hidden).toBe(true);
    expect(vaultLegendItem!.hidden).toBe(true);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(6);
    expect(mmSpy.fillPaths.some((p) => p.fillStyle === PALETTE.dangerCoral)).toBe(false);

    hud.destroy();
    expect(trapLegendCanvas.width).toBe(0);
    expect(trapLegendCanvas.height).toBe(0);
  });

  it('displays conditional 宝库 and 机关 chips in .nc-floor-telemetry, updates memoization signature & ARIA/title summaries, and clamps malformed counts safely', () => {
    activeDom = installFakeDom(1);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    const makeVm = (floorTelemetry: FloorTelemetryView): UiViewModel => ({
      ...baseVm,
      phase: 'explore',
      battle: null,
      dungeon: buildMinimapDungeon({ floorTelemetry }),
    });

    const telemetryEl = activeDom.host.findByClass('nc-floor-telemetry')!;

    // 1. Zero/omitted vaults & traps -> neither chip shown, ARIA/title never leaks vault/trap words
    hud.update(
      makeVm({
        exploredPct: 25,
        remainingRoamers: 4,
        discoveredUnclaimedRelics: 0,
        discoveredUnclaimedSanctuaries: 0,
        stairsStatus: 'undiscovered',
        stairsLabel: '石阶·未寻',
      }),
      { isPreview: false },
    );
    expect(telemetryEl.children.map((c) => c.textContent)).toEqual(['探索25%', '异兽4', '石阶·未寻']);
    expect(telemetryEl.getAttribute('aria-label')).toContain('已探明');
    expect(telemetryEl.getAttribute('aria-label')).not.toContain('宝库');
    expect(telemetryEl.getAttribute('aria-label')).not.toContain('机关');

    // 2. Discover 1 vault + 2 traps alongside 1 relic + 1 sanctuary -> chips render cleanly & ARIA/title update
    hud.update(
      makeVm({
        exploredPct: 60,
        remainingRoamers: 2,
        discoveredUnclaimedRelics: 1,
        discoveredUnclaimedSanctuaries: 1,
        discoveredUnopenedVaults: 1,
        discoveredActiveTraps: 2,
        stairsStatus: 'locked_boss',
        stairsLabel: '石阶·镇守锁',
      }),
      { isPreview: false },
    );
    expect(telemetryEl.children.map((c) => c.textContent)).toEqual([
      '探索60%',
      '异兽2',
      '遗物1',
      '憩息1',
      '宝库1',
      '机关2',
      '石阶·镇守锁',
    ]);
    const vaultChip = telemetryEl.children.find((c) => c.dataset.telemetryKind === 'vault')!;
    const trapChip = telemetryEl.children.find((c) => c.dataset.telemetryKind === 'trap')!;
    expect(vaultChip.className).toContain('nc-floor-chip--vault');
    expect(vaultChip.className).toContain('nc-num');
    expect(vaultChip.title).toContain('宝库');
    expect(trapChip.className).toContain('nc-floor-chip--trap');
    expect(trapChip.className).toContain('nc-num');
    expect(trapChip.title).toContain('机关');
    expect(telemetryEl.getAttribute('aria-label')).toContain('宝库');
    expect(telemetryEl.getAttribute('aria-label')).toContain('机关');
    expect(telemetryEl.title).toContain('宝库');
    expect(telemetryEl.title).toContain('机关');

    // 3. Memoization: identical clone must NOT rewrite DOM
    const replaceSpy = vi.spyOn(telemetryEl, 'replaceChildren');
    hud.update(
      makeVm({
        exploredPct: 60,
        remainingRoamers: 2,
        discoveredUnclaimedRelics: 1,
        discoveredUnclaimedSanctuaries: 1,
        discoveredUnopenedVaults: 1,
        discoveredActiveTraps: 2,
        stairsStatus: 'locked_boss',
        stairsLabel: '石阶·镇守锁',
      }),
      { isPreview: false },
    );
    expect(replaceSpy).not.toHaveBeenCalled();

    // 4. Changing ONLY discoveredActiveTraps (2 -> 1) invalidates signature and updates chip
    hud.update(
      makeVm({
        exploredPct: 60,
        remainingRoamers: 2,
        discoveredUnclaimedRelics: 1,
        discoveredUnclaimedSanctuaries: 1,
        discoveredUnopenedVaults: 1,
        discoveredActiveTraps: 1,
        stairsStatus: 'locked_boss',
        stairsLabel: '石阶·镇守锁',
      }),
      { isPreview: false },
    );
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(telemetryEl.children.map((c) => c.textContent)).toContain('机关1');

    // 5. Changing ONLY discoveredUnopenedVaults (1 -> 0) invalidates signature and removes vault chip
    hud.update(
      makeVm({
        exploredPct: 60,
        remainingRoamers: 2,
        discoveredUnclaimedRelics: 1,
        discoveredUnclaimedSanctuaries: 1,
        discoveredUnopenedVaults: 0,
        discoveredActiveTraps: 1,
        stairsStatus: 'locked_boss',
        stairsLabel: '石阶·镇守锁',
      }),
      { isPreview: false },
    );
    expect(replaceSpy).toHaveBeenCalledTimes(2);
    expect(telemetryEl.children.map((c) => c.textContent)).not.toContain('宝库0');
    expect(telemetryEl.children.find((c) => c.dataset.telemetryKind === 'vault')).toBeUndefined();

    // 6. Malformed negative / NaN values clamp cleanly to 0 (chips omitted)
    hud.update(
      makeVm({
        exploredPct: 60,
        remainingRoamers: 2,
        discoveredUnclaimedRelics: 0,
        discoveredUnclaimedSanctuaries: 0,
        discoveredUnopenedVaults: Number.NaN,
        discoveredActiveTraps: -3,
        stairsStatus: 'unlocked',
        stairsLabel: '石阶·已启',
      }),
      { isPreview: false },
    );
    expect(telemetryEl.children.map((c) => c.textContent)).toEqual(['探索60%', '异兽2', '石阶·已启']);

    hud.destroy();
  });
});

// =============================================================================
// 3. R46 Non-Blocking P2 Cleanup: Settlement totalCodexDelta Clamp
// =============================================================================

describe('R47-A Item 3: SettlementOverlay totalCodexDelta strictly equals max(0, boundCount - prevBoundCount)', () => {
  it('never renders contradictory arithmetic like 5/48 → 5/48（+2） when previousCodexBoundCount === boundCount alongside newlyBoundCount > 0', () => {
    activeDom = installFakeDom(1);
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onReturnToBaseCamp: vi.fn(),
    });

    const baseSettlement: SettlementView = {
      outcome: 'defeat',
      floorReached: 2,
      maxFloor: 5,
      turnsElapsed: 42,
      battlesWon: 4,
      pactsSucceeded: 2,
      pactsAttempted: 3,
      relicsCollected: 2,
      codexBoundCount: 5,
      previousCodexBoundCount: 5,
      codexTotalSpecies: 48,
      nextRunBonusPct: 1.0,
      nextRunBonusLabel: '+1.0%',
      runBonusDeltaLabel: null,
      newlyBoundSpecies: ['苔蚀兽', '磬鸣兽'],
      newlyBoundBeasts: [
        { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
        { speciesId: 'echo_chime', name: '磬鸣兽', clan: 'echo', element: 'earth' },
      ],
    };

    // Case 1: previousCodexBoundCount === boundCount (5 -> 5) with newlyBoundCount = 2 -> delta MUST be 0!
    overlay.update(baseSettlement, codex, false, { reducedMotion: true });
    const metricSubs = activeDom.host.findAllByClass('nc-settlement-metric-sub');
    const powerSub = metricSubs[2]!;
    const growthItems = activeDom.host.findAllByClass('nc-settlement-growth-item');

    expect(powerSub.textContent).toBe('兽谱 5/48（10%）· 尚缺 43 种');
    expect(powerSub.textContent).not.toContain('5/48 → 5/48');
    expect(powerSub.textContent).not.toContain('（+2）');
    expect(growthItems[0]?.textContent).toBe('兽谱进度永久保留：5/48 种，重开直接继承');
    expect(growthItems[0]?.textContent).not.toContain('5/48 → 5/48');

    // Case 2: previousCodexBoundCount = 4, boundCount = 5 with newlyBoundCount = 2 -> delta MUST be +1 (4 + 1 === 5), never +2!
    overlay.update(
      { ...baseSettlement, previousCodexBoundCount: 4, codexBoundCount: 5 },
      codex,
      false,
      { reducedMotion: true },
    );
    const growthItems2 = activeDom.host.findAllByClass('nc-settlement-growth-item');
    expect(powerSub.textContent).toBe('兽谱 4/48 → 5/48（+1）');
    expect(growthItems2[0]?.textContent).toBe('兽谱进度永久继承：4/48 → 5/48（本局新增 +1 种）');

    // Case 3: Omitted previousCodexBoundCount with boundCount = 5, newlyBoundCount = 2 -> derives prev = 3, delta = +2 (3 + 2 === 5)
    const { previousCodexBoundCount: _omitted, ...withoutPrev } = baseSettlement;
    overlay.update(withoutPrev, codex, false, { reducedMotion: true });
    expect(powerSub.textContent).toBe('兽谱 3/48 → 5/48（+2）');

    // Case 4: Omitted previousCodexBoundCount with boundCount = 1, newlyBoundCount = 2 -> prev clamps to 0, delta = +1 (0 + 1 === 1)
    overlay.update({ ...withoutPrev, codexBoundCount: 1 }, codex, false, { reducedMotion: true });
    expect(powerSub.textContent).toBe('兽谱 0/48 → 1/48（+1）');

    overlay.destroy();
  });
});

// =============================================================================
// 4. Static Hygiene Audit Across R47-A Owned Files
// =============================================================================

describe('R47-A Owned UI Files Hygiene', () => {
  it('keeps all owned files free of forbidden terms, pure white/black hex, Math.random, and shadowBlur', () => {
    const ownedFiles = [
      'src/ui/viewModel.ts',
      'src/ui/floorTelemetry.ts',
      'src/ui/hud.ts',
      'src/ui/settlementOverlay.ts',
    ];
    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(findForbiddenTerm(src), `${rel} forbidden term check`).toBeNull();
      expect(src, `${rel} must not contain pure #FFFFFF/#000000`).not.toMatch(
        /#(?:FFFFFF|ffffff|000000)\b/,
      );
      expect(src, `${rel} must not call Math.random`).not.toContain('Math.random');
      expect(src, `${rel} must not use shadowBlur`).not.toContain('shadowBlur');
    }
  });

  it('defines high-contrast CSS accents for .nc-floor-chip--vault and .nc-floor-chip--trap in styles.css', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    expect(css).toContain('.nc-floor-chip--vault');
    expect(css).toContain('.nc-floor-chip--trap');
    const trapRuleMatch = /\.nc-floor-chip--trap\s*\{([^}]+)\}/.exec(css);
    expect(trapRuleMatch).not.toBeNull();
    expect(trapRuleMatch?.[1] ?? '').toContain('border-style: dashed');
    expect(trapRuleMatch?.[1] ?? '').toContain('var(--nc-danger-coral)');
  });
});
