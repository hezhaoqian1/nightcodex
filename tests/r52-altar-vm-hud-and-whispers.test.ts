import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { PALETTE } from '../src/render/palette';
import {
  createRun,
  step,
  type AltarKind,
  type AltarNode,
  type ContentPack,
  type Direction,
  type Point,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  AltarOfferView,
  DungeonView,
  FloorTelemetryView,
  MinimapCellView,
  RoomMarker,
  UiViewModel,
} from '../src/ui/viewModel';

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    if (!Object.isFrozen(value)) {
      Object.freeze(value);
    }
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function descendToFloor(initial: RunState, targetFloor: number, content?: ContentPack): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const ready: RunState = deepFreeze({
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    });
    state = step(ready, { type: 'descend' }, content);
  }
  return state;
}

function stepOntoTile(
  state: RunState,
  target: Point,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const blockedEnc = new Set(
    encounters
      .filter((e) => !e.resolved)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  const activeTraps = new Set(
    (state.dungeon.traps ?? [])
      .filter((t) => !t.triggered && !t.disarmed)
      .map((t) => `${String(t.pos.x)},${String(t.pos.y)}`),
  );
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    const key = `${String(px)},${String(py)}`;
    if (tiles[py * width + px] === 'wall' || blockedEnc.has(key) || activeTraps.has(key)) {
      continue;
    }
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const pre: RunState = deepFreeze({
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    });
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (
      next.phase === 'battle' ||
      (next.dungeon.playerPos.x === target.x && next.dungeon.playerPos.y === target.y)
    ) {
      return next;
    }
  }
  throw new Error(
    `Could not step onto tile (${String(target.x)}, ${String(target.y)}) on floor ${String(state.floor)}`,
  );
}

function findSeedWithAltarKind(
  targetKind: AltarKind,
  options?: {
    readonly floor?: number;
    readonly extraLoadout?: Partial<Parameters<typeof createRun>[1]>;
    readonly startSeed?: number;
  },
): { readonly seed: number; readonly state: RunState; readonly altar: AltarNode } {
  const floor = options?.floor ?? 1;
  const startSeed = options?.startSeed ?? 2100;
  for (let seed = startSeed; seed < startSeed + 600; seed += 1) {
    const base = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: Math.max(5, floor),
      altarMode: true,
      ...(options?.extraLoadout ?? {}),
    });
    const atFloor = floor > 1 ? descendToFloor(base, floor, CONTENT_PACK) : base;
    const altar = atFloor.dungeon.altars?.find((a) => !a.used && a.kind === targetKind);
    if (altar !== undefined) {
      return { seed, state: atFloor, altar };
    }
  }
  throw new Error(`No seed found with altar kind "${targetKind}" on floor ${String(floor)}`);
}

// =============================================================================
// Headless DOM & Canvas Spy Harness for HUD Tests
// =============================================================================

interface RecordedFillPath {
  readonly fillStyle: string;
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
}

interface CanvasSpy {
  readonly ctx: CanvasRenderingContext2D;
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
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
      strokes.push({ strokeStyle, lineWidth });
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite(x, y);
    },
    lineTo(x: number, y: number) {
      checkFinite(x, y);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkFinite(x, y, r, s, e);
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
      strokes.push({ strokeStyle, lineWidth });
    },
    fillText() {},
    strokeText() {},
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fillPaths,
    strokes,
    saveCount: () => saveCalls,
    restoreCount: () => restoreCalls,
    maxShadowBlur: () => maxShadowBlurVal,
    nonFiniteCount: () => nonFiniteHits,
    reset() {
      fillPaths.length = 0;
      strokes.length = 0;
      saveCalls = 0;
      restoreCalls = 0;
      maxShadowBlurVal = 0;
      nonFiniteHits = 0;
    },
  };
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
  public replaceChildrenCalls = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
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
    this.replaceChildrenCalls += 1;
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

  public addEventListener(): void {}
  public removeEventListener(): void {}

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  public getContext(type: string): CanvasRenderingContext2D | null {
    if (type !== '2d') return null;
    if (this.canvasSpy === null) {
      this.canvasSpy = createCanvasSpy();
    }
    return this.canvasSpy.ctx;
  }

  public findByClass(token: string): FakeElement | null {
    if (this.classList.contains(token)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(token);
      if (hit) return hit;
    }
    return null;
  }

  public findAllByClass(token: string, out: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(token)) out.push(this);
    for (const c of this.children) c.findAllByClass(token, out);
    return out;
  }
}

interface FakeDomHandle {
  readonly host: FakeElement;
  readonly windowObj: {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
  };
  dispatchWindowResize(): void;
  restore(): void;
}

function installFakeDom(dpr = 1): FakeDomHandle {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtml = (globalThis as Record<string, unknown>).HTMLElement;

  const host = new FakeElement('div');
  const windowListeners = new Map<string, Set<() => void>>();
  const rafQueue: Array<() => void> = [];

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: dpr,
    matchMedia: () => ({ matches: false }),
    addEventListener(type: string, fn: () => void) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      windowListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(cb: () => void) {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame() {},
  };

  const docObj = {
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener() {},
    removeEventListener() {},
  };

  Object.defineProperty(globalThis, 'document', { value: docObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: windowObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });

  return {
    host,
    windowObj,
    dispatchWindowResize() {
      for (const fn of windowListeners.get('resize') ?? []) {
        fn();
      }
      while (rafQueue.length > 0) {
        const cb = rafQueue.shift();
        cb?.();
      }
    },
    restore() {
      Object.defineProperty(globalThis, 'document', {
        value: prevDoc,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'window', {
        value: prevWin,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'HTMLElement', {
        value: prevHtml,
        configurable: true,
        writable: true,
      });
    },
  };
}

let activeDom: FakeDomHandle | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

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
    floorTitle: '残碑回廊',
    width,
    height,
    playerX: 3,
    playerY: 3,
    turn: 5,
    exploredPct: 30,
    ...(options?.floorTelemetry !== undefined ? { floorTelemetry: options.floorTelemetry } : {}),
    cells,
  };
}

// =============================================================================
// 1. Minimap 'altar' Marker & Anti-Spoiler FloorTelemetryView.altarUnspent
// =============================================================================

describe('R52-B Item 1: Minimap altar marker, encounter precedence & anti-spoiler altarUnspent telemetry', () => {
  it('omits altarOffer and altarUnspent cleanly when altarMode is inactive (zero legacy snapshot drift)', () => {
    const legacyRun = createRun(52001, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const vm = projectRunStateToViewModel(legacyRun, { content: CONTENT_PACK });

    expect('altarOffer' in vm).toBe(false);
    expect(vm.altarOffer).toBeUndefined();
    expect(vm.dungeon.floorTelemetry).toBeDefined();
    expect('altarUnspent' in vm.dungeon.floorTelemetry!).toBe(false);
    expect(vm.dungeon.floorTelemetry?.altarUnspent).toBeUndefined();
    expect(vm.dungeon.cells.some((c) => c.marker === 'altar')).toBe(false);
  });

  it('never leaks hidden altars in fog, exposes explored/visible unused altars, preserves visible encounter/boss precedence, and clears once used', () => {
    const { state, altar } = findSeedWithAltarKind('vitality_pact', { startSeed: 2200 });
    const { width } = state.dungeon;
    const altarIdx = altar.pos.y * width + altar.pos.x;

    // 1. Hidden in fog (explored=false, visible=false) -> ZERO marker & ZERO altarUnspent leak
    const hiddenExplored = [...state.dungeon.explored];
    const hiddenVisible = [...state.dungeon.visible];
    hiddenExplored[altarIdx] = false;
    hiddenVisible[altarIdx] = false;
    const hiddenState: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        explored: hiddenExplored,
        visible: hiddenVisible,
      },
    };
    const hiddenVm = projectRunStateToViewModel(hiddenState, { content: CONTENT_PACK });
    expect(hiddenVm.dungeon.cells[altarIdx]?.fog).toBe('hidden');
    expect(hiddenVm.dungeon.cells[altarIdx]?.marker).toBe('none');
    expect('altarUnspent' in hiddenVm.dungeon.floorTelemetry!).toBe(false);

    // 2. Explored (explored=true, visible=false) -> marker='altar' & altarUnspent=1
    const exploredOnly = [...hiddenExplored];
    exploredOnly[altarIdx] = true;
    const exploredState: RunState = {
      ...hiddenState,
      dungeon: {
        ...hiddenState.dungeon,
        explored: exploredOnly,
      },
    };
    const exploredVm = projectRunStateToViewModel(exploredState, { content: CONTENT_PACK });
    expect(exploredVm.dungeon.cells[altarIdx]?.fog).toBe('explored');
    expect(exploredVm.dungeon.cells[altarIdx]?.marker).toBe('altar');
    expect(exploredVm.dungeon.floorTelemetry?.altarUnspent).toBe(1);

    // 3. Visible unresolved encounter/boss standing on altar tile ALWAYS takes precedence over 'altar'
    const visibleAtAltar = [...hiddenVisible];
    visibleAtAltar[altarIdx] = true;
    const encOnAltarState: RunState = {
      ...exploredState,
      dungeon: {
        ...exploredState.dungeon,
        visible: visibleAtAltar,
        encounters: [
          ...exploredState.dungeon.encounters,
          {
            id: 'enc_on_altar',
            pos: { ...altar.pos },
            speciesId: 'echo_eave',
            tier: 'common',
            resolved: false,
            aiState: 'chasing',
            aggroRadius: 6,
          },
        ],
      },
    };
    const encVm = projectRunStateToViewModel(encOnAltarState, { content: CONTENT_PACK });
    expect(encVm.dungeon.cells[altarIdx]?.marker).toBe('encounter');
    expect(encVm.dungeon.cells[altarIdx]?.chasing).toBe(true);

    const bossOnAltarState: RunState = {
      ...exploredState,
      dungeon: {
        ...exploredState.dungeon,
        visible: visibleAtAltar,
        encounters: [
          ...exploredState.dungeon.encounters,
          {
            id: 'boss_on_altar',
            pos: { ...altar.pos },
            speciesId: 'echo_eave',
            tier: 'boss',
            resolved: false,
            aiState: 'idle',
            aggroRadius: 7,
          },
        ],
      },
    };
    const bossVm = projectRunStateToViewModel(bossOnAltarState, { content: CONTENT_PACK });
    expect(bossVm.dungeon.cells[altarIdx]?.marker).toBe('boss');

    // 4. Used altar (used=true) -> marker clears to 'none' & altarUnspent omitted
    const usedState: RunState = {
      ...exploredState,
      dungeon: {
        ...exploredState.dungeon,
        altars: (exploredState.dungeon.altars ?? []).map((a) =>
          a.id === altar.id ? { ...a, used: true } : a,
        ),
      },
    };
    const usedVm = projectRunStateToViewModel(usedState, { content: CONTENT_PACK });
    expect(usedVm.dungeon.cells[altarIdx]?.marker).toBe('none');
    expect('altarUnspent' in usedVm.dungeon.floorTelemetry!).toBe(false);

    // 5. Defensive guard against malformed/null/out-of-bounds altar entries
    const badAltarState: RunState = {
      ...exploredState,
      dungeon: {
        ...exploredState.dungeon,
        altars: [
          null as unknown as AltarNode,
          {
            id: 'bad_nan',
            pos: { x: Number.NaN, y: 1 },
            kind: 'vitality_pact',
            used: false,
            hpCostPct: 20,
          },
          {
            id: 'bad_oob',
            pos: { x: 999, y: -1 },
            kind: 'charge_pact',
            used: false,
            hpCostPct: 20,
          },
        ],
      },
    };
    const badVm = projectRunStateToViewModel(badAltarState, { content: CONTENT_PACK });
    expect('altarUnspent' in badVm.dungeon.floorTelemetry!).toBe(false);
  });
});

// =============================================================================
// 2. AltarOfferView Sim-Matching Integer Math & All 3 AltarKinds
// =============================================================================

describe('R52-B Item 2: AltarOfferView exact sim-matching cost math & blessing copy across all 3 AltarKinds', () => {
  it('projects vitality_pact with exact per-member HP loss, fainted skipping, 1-HP clamp detection, and exact maxHp/heal totals matching live sim step', () => {
    const { state, altar } = findSeedWithAltarKind('vitality_pact', { startSeed: 3100 });
    const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);

    // 1. Clamped low-HP mixed party: member 0 healthy, member 1 low HP (clamped to 1 HP), member 2 fainted
    // Under [WORLD-AUD-CORE-1], partial sacrifice is blocked cleanly while still exposing exact clamp preview.
    const clampedPrepared: RunState = deepFreeze({
      ...entered,
      party: {
        ...entered.party,
        members: entered.party.members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 3 } : idx === 2 ? { ...m, hp: 0 } : m,
        ),
      },
    });
    const clampedVm = projectRunStateToViewModel(clampedPrepared, { content: CONTENT_PACK });
    expect(clampedVm.altarOffer).toBeDefined();
    const clampedOffer = clampedVm.altarOffer!;
    expect(clampedOffer.livingCount).toBe(2);
    expect(clampedOffer.memberPreviews).toHaveLength(2);
    expect(clampedOffer.anyClampedToOneHp).toBe(true);
    expect(clampedOffer.offerBlockedReason).toContain('无法献血立契');
    expect(clampedOffer.memberPreviews[1]?.currentHp).toBe(3);
    expect(clampedOffer.memberPreviews[1]?.hpLoss).toBe(2);
    expect(clampedOffer.memberPreviews[1]?.hpAfter).toBe(1);
    const rejectedClamped = step(
      clampedPrepared,
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    expect(rejectedClamped.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_altar', reason: 'insufficient_hp' },
    ]);

    // 2. Payable mixed party: member 0 healthy, member 1 at exact minimum boundary (desiredLoss + 1), member 2 fainted
    const m0 = entered.party.members[0]!;
    const m1 = entered.party.members[1]!;
    const expectedLoss0 = Math.max(1, Math.floor((m0.maxHp * altar.hpCostPct) / 100));
    const expectedLoss1 = Math.max(1, Math.floor((m1.maxHp * altar.hpCostPct) / 100));
    const prepared: RunState = deepFreeze({
      ...entered,
      party: {
        ...entered.party,
        members: entered.party.members.map((m, idx) =>
          idx === 1 ? { ...m, hp: expectedLoss1 + 1 } : idx === 2 ? { ...m, hp: 0 } : m,
        ),
      },
    });

    const vm = projectRunStateToViewModel(prepared, { content: CONTENT_PACK });
    expect(vm.altarOffer).toBeDefined();
    const offer = vm.altarOffer!;
    expect(offer.offerBlockedReason).toBeUndefined();

    const offered = step(prepared, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    const ev = offered.lastEvents[0];
    expect(ev?.type).toBe('altar_resolved');
    if (ev?.type !== 'altar_resolved') {
      throw new Error('Expected altar_resolved');
    }

    expect(offer.altarId).toBe(altar.id);
    expect(offer.floor).toBe(prepared.floor);
    expect(offer.kind).toBe('vitality_pact');
    expect(offer.hpCostPct).toBe(altar.hpCostPct);
    expect(offer.livingCount).toBe(2);
    expect(offer.memberPreviews).toHaveLength(2);
    expect(offer.totalHpSacrificed).toBe(ev.hpSacrificed);
    expect(offer.anyClampedToOneHp).toBe(false);

    // Check individual member preview math
    expect(offer.memberPreviews[0]?.currentHp).toBe(m0.hp);
    expect(offer.memberPreviews[0]?.maxHp).toBe(m0.maxHp);
    expect(offer.memberPreviews[0]?.hpLoss).toBe(expectedLoss0);
    expect(offer.memberPreviews[0]?.hpAfter).toBe(m0.hp - expectedLoss0);

    // Member 1 at desiredLoss + 1 -> pays exact desiredLoss, lands at 1 HP cleanly
    expect(offer.memberPreviews[1]?.currentHp).toBe(expectedLoss1 + 1);
    expect(offer.memberPreviews[1]?.hpLoss).toBe(expectedLoss1);
    expect(offer.memberPreviews[1]?.hpAfter).toBe(1);

    // Vitality headline & exact total maxHp + immediate heal detail
    const bonus0 = Math.max(4, Math.floor((m0.maxHp * 15) / 100));
    const bonus1 = Math.max(4, Math.floor((m1.maxHp * 15) / 100));
    const totalMaxHpGain = bonus0 + bonus1;
    const totalHealGain = Math.floor(bonus0 / 2) + Math.floor(bonus1 / 2);
    expect(totalMaxHpGain).toBe(ev.maxHpBonus);
    expect(offer.blessingHeadline).toBe('全队气血上限 +15%（保底 +4）· 攻击 +1');
    expect(offer.blessingDetail).toContain(`+${String(totalMaxHpGain)}`);
    expect(offer.blessingDetail).toContain(`+${String(totalHealGain)}`);
    expect(offer.fallbackNote).toBeNull();

    // Sole survivor at 1 HP -> 0 loss, hpAfter = 1, anyClampedToOneHp = true
    const oneHpState: RunState = deepFreeze({
      ...entered,
      party: {
        ...entered.party,
        members: entered.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 1 } : { ...m, hp: 0 },
        ),
      },
    });
    const oneHpVm = projectRunStateToViewModel(oneHpState, { content: CONTENT_PACK });
    expect(oneHpVm.altarOffer?.totalHpSacrificed).toBe(0);
    expect(oneHpVm.altarOffer?.anyClampedToOneHp).toBe(true);
    expect(oneHpVm.altarOffer?.memberPreviews[0]?.hpLoss).toBe(0);
    expect(oneHpVm.altarOffer?.memberPreviews[0]?.hpAfter).toBe(1);

    // Exact landing on 1 HP WITHOUT clamping (hp = desiredLoss + 1) -> anyClampedToOneHp = false
    const desiredLoss0 = Math.max(1, Math.floor((m0.maxHp * altar.hpCostPct) / 100));
    const exactOneState: RunState = deepFreeze({
      ...entered,
      party: {
        ...entered.party,
        members: entered.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: desiredLoss0 + 1 } : { ...m, hp: 0 },
        ),
      },
    });
    const exactOneVm = projectRunStateToViewModel(exactOneState, { content: CONTENT_PACK });
    expect(exactOneVm.altarOffer?.memberPreviews[0]?.hpAfter).toBe(1);
    expect(exactOneVm.altarOffer?.memberPreviews[0]?.hpLoss).toBe(desiredLoss0);
    expect(exactOneVm.altarOffer?.anyClampedToOneHp).toBe(false);

    // Post-offer clears altarOffer cleanly
    const afterVm = projectRunStateToViewModel(offered, { content: CONTENT_PACK });
    expect('altarOffer' in afterVm).toBe(false);
    expect(afterVm.altarOffer).toBeUndefined();
  });

  it('projects charge_pact accurately both with unowned relics and with exhausted relic pool fallbackNote', () => {
    const { state, altar } = findSeedWithAltarKind('charge_pact', { startSeed: 3500 });
    const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);

    // 1. Unowned relics exist
    const vmNormal = projectRunStateToViewModel(entered, { content: CONTENT_PACK });
    expect(vmNormal.altarOffer).toBeDefined();
    expect(vmNormal.altarOffer?.kind).toBe('charge_pact');
    expect(vmNormal.altarOffer?.blessingHeadline).toBe('全队满充能 · 启封 1 件高阶遗物');
    expect(vmNormal.altarOffer?.blessingDetail).toContain('存活成员充能回满');
    expect(vmNormal.altarOffer?.blessingDetail).toContain('遗物');
    expect(vmNormal.altarOffer?.fallbackNote).toBeNull();

    // Verify cost matches live sim offer
    const offeredNormal = step(entered, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    const evNormal = offeredNormal.lastEvents[0];
    expect(evNormal?.type).toBe('altar_resolved');
    if (evNormal?.type === 'altar_resolved') {
      expect(evNormal.effect).toBe('charge_and_relic');
      expect(vmNormal.altarOffer?.totalHpSacrificed).toBe(evNormal.hpSacrificed);
    }

    // 2. All relics already owned -> fallback to +2 atk + explicit fallbackNote
    const allOwnedState: RunState = deepFreeze({
      ...entered,
      relics: CONTENT_PACK.relics.map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      })),
    });
    const vmExhausted = projectRunStateToViewModel(allOwnedState, { content: CONTENT_PACK });
    expect(vmExhausted.altarOffer?.blessingHeadline).toBe('全队满充能 · 全队攻击 +2');
    expect(vmExhausted.altarOffer?.fallbackNote).toBe('遗物已全拥，改赐全队攻击 +2');
  });

  it('projects sight_pact with exact nextVision (capped at 10), hidden trap count, and unexplored special node count', () => {
    const { state, altar } = findSeedWithAltarKind('sight_pact', {
      floor: 2,
      extraLoadout: {
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        floorThemeMode: true,
      },
      startSeed: 4100,
    });
    const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);
    const width = entered.dungeon.width;

    // Mask traps as hidden (visible=false) & mask stairs + unused shrine as unexplored
    const hiddenTraps = (entered.dungeon.traps ?? []).map((t, idx) =>
      idx === 0
        ? { ...t, triggered: false, disarmed: false, visible: false }
        : { ...t, triggered: true, disarmed: false, visible: false },
    );
    const customExplored = [...entered.dungeon.explored];
    const stairsIdx = entered.dungeon.stairsPos.y * width + entered.dungeon.stairsPos.x;
    customExplored[stairsIdx] = false;
    const firstShrine = entered.dungeon.shrines.find((s) => !s.claimed);
    if (firstShrine !== undefined) {
      customExplored[firstShrine.pos.y * width + firstShrine.pos.x] = false;
    }

    const prepared: RunState = deepFreeze({
      ...entered,
      dungeon: {
        ...entered.dungeon,
        visionRadius: 5,
        traps: hiddenTraps,
        explored: customExplored,
      },
    });
    const vm = projectRunStateToViewModel(prepared, { content: CONTENT_PACK });
    expect(vm.altarOffer).toBeDefined();
    expect(vm.altarOffer?.kind).toBe('sight_pact');
    expect(vm.altarOffer?.blessingHeadline).toBe('本层视野 +2（5→7）· 全层节点显形');
    if (hiddenTraps.length > 0) {
      expect(vm.altarOffer?.blessingDetail).toContain('1');
      expect(vm.altarOffer?.blessingDetail).toContain('机关');
    }
    expect(vm.altarOffer?.blessingDetail).toContain('节点');
    expect(vm.altarOffer?.fallbackNote).toBeNull();

    // Vision radius near cap (9 -> 10 => +1) and at cap (10 -> 10 => 已达上限)
    const capState: RunState = deepFreeze({
      ...prepared,
      dungeon: {
        ...prepared.dungeon,
        visionRadius: 9,
      },
    });
    const capVm = projectRunStateToViewModel(capState, { content: CONTENT_PACK });
    expect(capVm.altarOffer?.blessingHeadline).toBe('本层视野 +1（9→10）· 全层节点显形');

    const atCapState: RunState = deepFreeze({
      ...prepared,
      dungeon: {
        ...prepared.dungeon,
        visionRadius: 10,
      },
    });
    const atCapVm = projectRunStateToViewModel(atCapState, { content: CONTENT_PACK });
    expect(atCapVm.altarOffer?.blessingHeadline).toBe('本层视野已达上限（10）· 全层节点显形');
  });

  it('invalidates createLiveViewModelSource cache cleanly across altar discovery, entry, leave, and offer', () => {
    const { state, altar } = findSeedWithAltarKind('vitality_pact', { startSeed: 4500 });
    let current = state;
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

    const snap0 = source.getSnapshot();
    expect(snap0.altarOffer).toBeUndefined();

    current = stepOntoTile(current, altar.pos, CONTENT_PACK);
    const snapEntered = source.getSnapshot();
    expect(snapEntered.altarOffer?.altarId).toBe(altar.id);
    expect(snapEntered.dungeon.floorTelemetry?.altarUnspent).toBe(1);

    current = step(current, { type: 'choose_altar', choice: 'leave' }, CONTENT_PACK);
    const snapLeft = source.getSnapshot();
    expect(snapLeft.altarOffer).toBeUndefined();
    expect(snapLeft.dungeon.floorTelemetry?.altarUnspent).toBe(1);

    current = step(current, { type: 'interact' }, CONTENT_PACK);
    const snapReopened = source.getSnapshot();
    expect(snapReopened.altarOffer?.altarId).toBe(altar.id);

    current = step(current, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    const snapOffered = source.getSnapshot();
    expect(snapOffered.altarOffer).toBeUndefined();
    expect(snapOffered.dungeon.floorTelemetry?.altarUnspent).toBeUndefined();
  });
});

// =============================================================================
// 3. Altar Whispers & Zero Forbidden Terms
// =============================================================================

describe('R52-B Item 3: Blood-Pact Altar whispers, headline priority & zero forbidden terms', () => {
  it('returns explore prompt whisper while pendingAltarId is active and formats altar_entered, all 5 altar_resolved effects, and altar_choice_pending', () => {
    const { state, altar } = findSeedWithAltarKind('vitality_pact', { startSeed: 5100 });
    const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);

    // 1. Active pendingAltarId explore prompt whisper
    const vmPending = projectRunStateToViewModel(entered, { content: CONTENT_PACK });
    expect(vmPending.latestEventLine).toBe('血契古坛 · [1]献血立契 / [2]暂离保留');

    // Helper: state without pendingAltarId so lastEvents whisper formatting is exercised directly
    const { pendingAltarId: _omit, ...baseNoPending } = entered;
    const whisperFor = (events: readonly SimEvent[]): string | null =>
      projectRunStateToViewModel(
        {
          ...baseNoPending,
          tick: 12,
          lastEvents: events,
        },
        { content: CONTENT_PACK },
      ).latestEventLine ?? null;

    // 2. altar_entered takes headline priority over trailing moved/waited events
    const enteredLine = whisperFor([
      {
        type: 'altar_entered',
        altarId: altar.id,
        kind: 'vitality_pact',
        pos: altar.pos,
        hpCostPct: altar.hpCostPct,
      },
      { type: 'waited', tick: 12 },
    ]);
    expect(enteredLine).toContain('#12 ');
    expect(enteredLine).toContain('血契古坛');
    expect(enteredLine).toContain('命脉血契');

    // 3. altar_resolved: left
    const leftLine = whisperFor([
      {
        type: 'altar_resolved',
        altarId: altar.id,
        kind: 'vitality_pact',
        choice: 'leave',
        hpSacrificed: 0,
        effect: 'left',
      },
      { type: 'waited', tick: 12 },
    ]);
    expect(leftLine).toContain('#12 ');
    expect(leftLine).toContain('暂离血契古坛');

    // 4. altar_resolved: vitality_boost
    const vitalityLine = whisperFor([
      {
        type: 'altar_resolved',
        altarId: altar.id,
        kind: 'vitality_pact',
        choice: 'offer',
        hpSacrificed: 14,
        effect: 'vitality_boost',
        maxHpBonus: 18,
        atkBonus: 3,
      },
    ]);
    expect(vitalityLine).toContain('命脉血契');
    expect(vitalityLine).toContain('14');
    expect(vitalityLine).toContain('+18');
    expect(vitalityLine).toContain('+3');

    // 5. altar_resolved: charge_and_relic (resolves relic name from ContentPack)
    const sampleRelic = CONTENT_PACK.relics[0]!;
    const relicLine = whisperFor([
      {
        type: 'altar_resolved',
        altarId: 'altar_f2_0',
        kind: 'charge_pact',
        choice: 'offer',
        hpSacrificed: 10,
        effect: 'charge_and_relic',
        relicId: sampleRelic.id,
      },
    ]);
    expect(relicLine).toContain('灵势血契');
    expect(relicLine).toContain(sampleRelic.name);

    // 6. altar_resolved: charge_and_atk
    const atkFallbackLine = whisperFor([
      {
        type: 'altar_resolved',
        altarId: 'altar_f2_0',
        kind: 'charge_pact',
        choice: 'offer',
        hpSacrificed: 0,
        effect: 'charge_and_atk',
        atkBonus: 6,
      },
    ]);
    expect(atkFallbackLine).toContain('灵势血契');
    expect(atkFallbackLine).toContain('+6');

    // 7. altar_resolved: sight_reveal
    const sightLine = whisperFor([
      {
        type: 'altar_resolved',
        altarId: 'altar_f3_0',
        kind: 'sight_pact',
        choice: 'offer',
        hpSacrificed: 12,
        effect: 'sight_reveal',
        visionRadius: 9,
        revealedTraps: 2,
        revealedNodes: 3,
      },
    ]);
    expect(sightLine).toContain('夜瞳血契');
    expect(sightLine).toContain('9');
    expect(sightLine).toContain('3');
    expect(sightLine).toContain('2');

    // 8. action_ignored: altar_choice_pending
    const blockedLine = whisperFor([
      { type: 'action_ignored', inputType: 'move', reason: 'altar_choice_pending' },
    ]);
    expect(blockedLine).toContain('血契古坛');
    expect(blockedLine).toContain('[1]');
    expect(blockedLine).toContain('[2]');

    // 9. Zero forbidden terms across all whisper strings and touched files
    for (const line of [
      vmPending.latestEventLine,
      enteredLine,
      leftLine,
      vitalityLine,
      relicLine,
      atkFallbackLine,
      sightLine,
      blockedLine,
    ]) {
      expect(line).toBeTruthy();
      expect(findForbiddenTerm(line!)).toBeNull();
    }

    for (const rel of [
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/hud.ts',
      'tests/r52-altar-vm-hud-and-whispers.test.ts',
    ]) {
      const text = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(findForbiddenTerm(text), `Forbidden term found in ${rel}`).toBeNull();
    }
  });
});

// =============================================================================
// 4. HUD Fog-Safe 血契 Legend, Dense Grid, Telemetry Chip & Blocking Modal
// =============================================================================

describe('R52-B Item 4: HUD fog-safe 血契 legend, dense 4-col toggle, .nc-floor-chip--altar & whisper suppression', () => {
  it('hides 血契 legend under fog=hidden, reveals on explored/visible with dense grid & weaknessViolet marker, handles DPR resize, and hides again once cleared', () => {
    activeDom = installFakeDom(1);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    const legendEl = activeDom.host.findByClass('nc-minimap-legend')!;
    const allLegendItems = activeDom.host.findAllByClass('nc-legend-item');
    const altarLegendItem = allLegendItems.find((el) => el.dataset.legendMarker === 'altar');
    expect(altarLegendItem, '血契 legend item must exist in minimap legend DOM').toBeDefined();
    expect(altarLegendItem!.textContent).toBe('血契');
    expect(altarLegendItem!.hidden).toBe(true);

    // Verify 血契 legend canvas drew drawRoomMarker(ctx, 'altar', ...) in weaknessViolet
    const altarLegendCanvas = altarLegendItem!.findByClass('nc-legend-canvas')!;
    expect(altarLegendCanvas.width).toBe(12);
    expect(altarLegendCanvas.canvasSpy).not.toBeNull();
    expect(
      altarLegendCanvas.canvasSpy!.fillPaths.some((p) => p.fillStyle === PALETTE.weaknessViolet),
    ).toBe(true);
    expect(
      altarLegendCanvas.canvasSpy!.strokes.some((s) => s.strokeStyle === PALETTE.weaknessViolet),
    ).toBe(true);
    expect(altarLegendCanvas.canvasSpy!.saveCount()).toBe(
      altarLegendCanvas.canvasSpy!.restoreCount(),
    );
    expect(altarLegendCanvas.canvasSpy!.maxShadowBlur()).toBe(0);
    expect(altarLegendCanvas.canvasSpy!.nonFiniteCount()).toBe(0);

    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;

    // 1. Hidden altar in fog -> legend stays hidden, dense OFF, zero weaknessViolet drawn
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: buildMinimapDungeon({
          specials: [{ x: 14, y: 14, fog: 'hidden', marker: 'altar' }],
        }),
      },
      { isPreview: false },
    );
    const mmSpy = minimapCanvas.canvasSpy!;
    expect(altarLegendItem!.hidden).toBe(true);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(6);
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(false);
    expect(mmSpy.fillPaths.some((p) => p.fillStyle === PALETTE.weaknessViolet)).toBe(false);

    // 2. Discovered (fog='explored') altar -> legend reveals (7 items), dense ON, draws weaknessViolet
    mmSpy.reset();
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: buildMinimapDungeon({
          specials: [{ x: 10, y: 9, fog: 'explored', marker: 'altar' }],
        }),
      },
      { isPreview: false },
    );
    expect(altarLegendItem!.hidden).toBe(false);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(7);
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(true);
    expect(mmSpy.fillPaths.some((p) => p.fillStyle === PALETTE.weaknessViolet)).toBe(true);
    expect(mmSpy.saveCount()).toBe(mmSpy.restoreCount());
    expect(mmSpy.nonFiniteCount()).toBe(0);

    // 3. DPR resize redraws 血契 legend canvas cleanly
    activeDom.windowObj.devicePixelRatio = 2;
    activeDom.dispatchWindowResize();
    expect(altarLegendCanvas.width).toBe(24);
    expect(altarLegendCanvas.height).toBe(24);

    activeDom.windowObj.devicePixelRatio = 1;
    activeDom.dispatchWindowResize();
    expect(altarLegendCanvas.width).toBe(12);
    expect(altarLegendCanvas.height).toBe(12);

    // 4. Altar consumed (marker='none') -> legend hides again (6 items), dense OFF
    mmSpy.reset();
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: buildMinimapDungeon({
          specials: [{ x: 10, y: 9, fog: 'explored', marker: 'none' }],
        }),
      },
      { isPreview: false },
    );
    expect(altarLegendItem!.hidden).toBe(true);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(6);
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(false);

    hud.destroy();
    expect(altarLegendCanvas.width).toBe(0);
    expect(altarLegendCanvas.height).toBe(0);
  });

  it('renders memoized conditional .nc-floor-chip--altar with crisp tooltip and suppresses whisperBar while altarOffer modal is open', () => {
    activeDom = installFakeDom(1);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const telemetryEl = activeDom.host.findByClass('nc-floor-telemetry')!;
    const whisperBar = activeDom.host.findByClass('nc-whisper-bar')!;

    const makeVm = (
      floorTelemetry: FloorTelemetryView,
      extra?: Partial<UiViewModel>,
    ): UiViewModel => ({
      ...baseVm,
      phase: 'explore',
      battle: null,
      dungeon: buildMinimapDungeon({ floorTelemetry }),
      ...extra,
    });

    // 1. No altarUnspent -> no .nc-floor-chip--altar, no 血契 leak in ARIA/title
    hud.update(
      makeVm({
        exploredPct: 30,
        remainingRoamers: 3,
        discoveredUnclaimedRelics: 0,
        discoveredUnclaimedSanctuaries: 0,
        stairsStatus: 'undiscovered',
        stairsLabel: '石阶·未寻',
      }),
      { isPreview: false },
    );
    expect(telemetryEl.findByClass('nc-floor-chip--altar')).toBeNull();
    expect(telemetryEl.getAttribute('aria-label') ?? '').not.toContain('血契');

    // 2. altarUnspent = 1 -> renders .nc-floor-chip--altar with exact tooltip
    const telemetry1: FloorTelemetryView = {
      exploredPct: 30,
      remainingRoamers: 3,
      discoveredUnclaimedRelics: 0,
      discoveredUnclaimedSanctuaries: 0,
      altarUnspent: 1,
      stairsStatus: 'undiscovered',
      stairsLabel: '石阶·未寻',
    };
    hud.update(makeVm(telemetry1), { isPreview: false });
    const altarChip = telemetryEl.findByClass('nc-floor-chip--altar');
    expect(altarChip).not.toBeNull();
    expect(altarChip!.textContent).toBe('血契1');
    expect(altarChip!.dataset.telemetryKind).toBe('altar');
    expect(altarChip!.title).toBe('已探明 1 座未启血契古坛 · 踏入可献血换契');
    expect(telemetryEl.getAttribute('aria-label') ?? '').toContain('未启血契 1 座');

    // 3. Memoization: same values in a new object skips redundant replaceChildren
    const callsBefore = telemetryEl.replaceChildrenCalls;
    hud.update(makeVm({ ...telemetry1 }), { isPreview: false });
    expect(telemetryEl.replaceChildrenCalls).toBe(callsBefore);

    // 4. Value changes 1 -> 2 updates chip cleanly
    hud.update(makeVm({ ...telemetry1, altarUnspent: 2 }), { isPreview: false });
    const altarChip2 = telemetryEl.findByClass('nc-floor-chip--altar');
    expect(altarChip2?.textContent).toBe('血契2');
    expect(altarChip2?.title).toBe('已探明 2 座未启血契古坛 · 踏入可献血换契');

    // 5. Malformed/0 altarUnspent hides chip cleanly
    hud.update(makeVm({ ...telemetry1, altarUnspent: Number.NaN }), { isPreview: false });
    expect(telemetryEl.findByClass('nc-floor-chip--altar')).toBeNull();

    // 6. Active altarOffer hides whisperBar so modal breathes cleanly, then restores when cleared
    const sampleOffer: AltarOfferView = {
      altarId: 'altar_f1_0',
      floor: 1,
      kind: 'vitality_pact',
      hpCostPct: 20,
      livingCount: 3,
      totalHpSacrificed: 18,
      anyClampedToOneHp: false,
      memberPreviews: [
        { name: '檐鸣兽', currentHp: 30, maxHp: 30, hpLoss: 6, hpAfter: 24 },
      ],
      blessingHeadline: '全队气血上限 +15%（保底 +4）· 攻击 +1',
      blessingDetail: '存活 3 兽永久上限合计 +15，即刻回血 +6，攻击各 +1（合计 +3）。',
      fallbackNote: null,
    };
    hud.update(
      makeVm(telemetry1, {
        latestEventLine: '血契古坛 · [1]献血立契 / [2]暂离保留',
        altarOffer: sampleOffer,
      }),
      { isPreview: false },
    );
    expect(whisperBar.hidden).toBe(true);

    hud.update(
      makeVm(telemetry1, {
        latestEventLine: '#15 暂离血契古坛 · 旁按 [E] 可再启',
        altarOffer: null,
      }),
      { isPreview: false },
    );
    expect(whisperBar.hidden).toBe(false);
    expect(whisperBar.textContent).toBe('#15 暂离血契古坛 · 旁按 [E] 可再启');

    hud.destroy();
  });
});
