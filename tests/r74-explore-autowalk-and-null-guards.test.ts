import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserTexturesState = {
  exists: false,
  nextCtx: null as CanvasRenderingContext2D | null,
};

interface MockInputListener {
  readonly event: string;
  readonly fn: (...args: unknown[]) => void;
}

const mockInputListeners: MockInputListener[] = [];
const mockCanvasStyle: { cursor: string } = { cursor: '' };
const mockCanvasObj = {
  style: mockCanvasStyle,
  parentElement: null as unknown,
  getBoundingClientRect: () => ({
    left: 0,
    top: 0,
    width: 1280,
    height: 720,
    right: 1280,
    bottom: 720,
  }),
};

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => phaserTexturesState.exists,
        remove: () => {
          phaserTexturesState.exists = false;
        },
        createCanvas: () => {
          phaserTexturesState.exists = true;
          return {
            getContext: () => phaserTexturesState.nextCtx,
            refresh: () => {},
          };
        },
      };
      public readonly add = {
        image: () => ({ destroy: () => {} }),
      };
      public readonly input = {
        on: (event: string, fn: (...args: unknown[]) => void) => {
          mockInputListeners.push({ event, fn });
        },
        off: (event: string, fn: (...args: unknown[]) => void) => {
          for (let i = mockInputListeners.length - 1; i >= 0; i -= 1) {
            const entry = mockInputListeners[i];
            if (entry && entry.event === event && entry.fn === fn) {
              mockInputListeners.splice(i, 1);
            }
          }
        },
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: mockCanvasObj };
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
import { VIEWPORT } from '../src/render/coords';
import { disposeTileCaches, type DungeonRenderView } from '../src/render/tiles';
import { ExploreScene, type ExploreAutoWalkCorrodeTideLike } from '../src/scenes/ExploreScene';
import { updateFloorVisibility } from '../src/sim/dungeon';
import {
  createRun,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Input,
  type Point,
  type Room,
  type RunState,
  type TileKind,
} from '../src/sim/index';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokeCount: () => number;
  readonly fillCount: () => number;
  readonly arcCount: () => number;
  readonly reset: () => void;
}

function createCanvasSpyCtx(): SpyCtxHandle {
  let strokes = 0;
  let fills = 0;
  let arcs = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let lineDash: number[] = [];

  const noop = () => {};
  const grad = { addColorStop: noop };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    setTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setLineDash: (segs: number[]) => {
      lineDash = Array.isArray(segs) ? [...segs] : [];
    },
    getLineDash: () => [...lineDash],
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    rect: noop,
    roundRect: noop,
    arc: () => {
      arcs += 1;
    },
    ellipse: noop,
    clip: noop,
    fill: () => {
      fills += 1;
    },
    stroke: () => {
      strokes += 1;
    },
    fillRect: () => {
      fills += 1;
    },
    strokeRect: () => {
      strokes += 1;
    },
    clearRect: noop,
    fillText: noop,
    strokeText: noop,
    measureText: (t: string) => ({ width: t.length * 7 }),
    drawImage: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    strokeCount: () => strokes,
    fillCount: () => fills,
    arcCount: () => arcs,
    reset: () => {
      strokes = 0;
      fills = 0;
      arcs = 0;
    },
  };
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
  private canvasSpy: SpyCtxHandle | null = null;
  private _textContent = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) if (t) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) if (t) this.classList.toggle(t, false);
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
  public focus(): void {}
  public blur(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }

  public getContext(): CanvasRenderingContext2D {
    if (this.canvasSpy === null) {
      this.canvasSpy = createCanvasSpyCtx();
    }
    return this.canvasSpy.ctx;
  }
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

let activeEnv: InstalledEnv | null = null;

function installFakeEnv(options?: { readonly search?: string }): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  phaserTexturesState.exists = false;
  phaserTexturesState.nextCtx = null;
  mockInputListeners.length = 0;
  mockCanvasStyle.cursor = '';

  const host = new FakeElement('div');
  const storage = new Map<string, string>();
  const storageApi = {
    get length() {
      return storage.size;
    },
    key: (i: number) => [...storage.keys()][i] ?? null,
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => {
      storage.clear();
    },
  } as Storage;

  const doc = {
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    body: host,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: options?.search ?? '?new=1&seed=7401' },
    localStorage: storageApi,
    matchMedia: () => ({
      matches: false,
      media: '',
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
      phaserTexturesState.exists = false;
      phaserTexturesState.nextCtx = null;
      mockInputListeners.length = 0;
      mockCanvasStyle.cursor = '';
      disposeTileCaches();
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

function computeTileCenterInViewport(
  view: DungeonRenderView,
  tileX: number,
  tileY: number,
): { readonly x: number; readonly y: number } {
  const rawTileSize = Math.floor(
    Math.min((VIEWPORT.width * 0.72) / view.width, (VIEWPORT.height * 0.76) / view.height),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const originX = Math.round(VIEWPORT.width * 0.5 - (view.playerX + 0.5) * tileSize);
  const originY = Math.round(VIEWPORT.height * 0.5 - (view.playerY + 0.5) * tileSize);
  return {
    x: originX + (tileX + 0.5) * tileSize,
    y: originY + (tileY + 0.5) * tileSize,
  };
}

function buildControlledRunState(options?: {
  readonly width?: number;
  readonly height?: number;
  readonly floor?: number;
  readonly playerPos?: Point;
  readonly encounters?: readonly EncounterNode[];
  readonly useDefaultVisionRadius?: boolean;
}): RunState {
  const base = createRun(7401, {
    content: CONTENT_PACK,
    starterParty: [{ speciesId: CONTENT_PACK.species[0]!.id }],
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    trapMode: true,
  });
  const width = options?.width ?? 11;
  const height = options?.height ?? 7;
  const tiles: TileKind[] = new Array(width * height).fill('wall');
  for (let y = 1; y <= height - 2; y += 1) {
    for (let x = 1; x <= width - 2; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  const stairsPos = { x: width - 2, y: height - 2 };
  tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';
  const playerPos = options?.playerPos ?? { x: 1, y: 3 };
  const room: Room = {
    id: 0,
    x: 1,
    y: 1,
    width: width - 2,
    height: height - 2,
    center: { x: Math.floor(width / 2), y: Math.floor(height / 2) },
    kind: 'spawn',
  };
  const floor: DungeonFloor = {
    width,
    height,
    floorIndex: options?.floor ?? 1,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: [room],
    playerPos,
    stairsPos,
    encounters: options?.encounters ?? [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: [],
    visionRadius: options?.useDefaultVisionRadius ? base.dungeon.visionRadius : 12,
    visible: new Array(width * height).fill(false),
    explored: new Array(width * height).fill(true),
  };
  const litFloor = updateFloorVisibility(floor);
  return {
    ...base,
    floor: options?.floor ?? 1,
    phase: 'explore',
    dungeon: litFloor,
  };
}

interface ExploreSceneR74Access {
  create(): void;
  dispose(): void;
  update(time: number, delta: number): void;
  refreshViewModel(): void;
  redrawStage(): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  canInteractWithExploreStage(): boolean;
  canInteractWithBattleStage(): boolean;
  hasActiveExploreAutoWalk(): boolean;
  clearExploreAutoWalkPath(markDirty?: boolean): void;
  tryStartExploreAutoWalkFromStageClick(stageX: number, stageY: number): Direction | null;
  isExploreAutoWalkNextStepBlockedByHazard(
    dungeon: DungeonFloor,
    nextX: number,
    nextY: number,
    isFinalStep: boolean,
    corrodeTide?: ExploreAutoWalkCorrodeTideLike | null,
    floorThemeTurn?: number,
  ): boolean;
  persistProgressAfterStep(prevState: RunState, nextState: RunState, input: Input): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
  scheduleDebouncedRunSave(): void;
  handleStagePointerDown(pointer: {
    x: number;
    y: number;
    button?: number;
    rightButtonDown?: () => boolean;
    event?: { target?: unknown };
  }): void;
  runState: RunState | null;
  currentVm: UiViewModel | null | undefined;
  metaProgress: { readonly unlockedRelicIds: readonly string[]; readonly bestFloor: number } | null;
  stageDungeonView: DungeonRenderView;
  stageDirty: boolean;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  persistRun: boolean;
  persistMeta: boolean;
  runSaveDirty: boolean;
  pendingRunSaveTimer: ReturnType<typeof setTimeout> | null;
  lastRunRelicsCollected: number;
  relicToast: { readonly id: string; readonly totalRelics: number } | null;
  playerGlideFrom: Point | null;
  playerGlideTo: Point | null;
  heldMoveDirs: Array<{ readonly code: string; readonly dir: Direction }>;
  heldMoveCooldownSec: number;
  exploreAutoWalkHead: number;
  exploreAutoWalkLen: number;
  exploreAutoWalkAllowedSurgeTurn: number | null;
  exploreAutoWalkDestEncounterId: string | null;
  hasActiveFoeTrail: boolean;
  foeTrailHpByUid: Map<string, number>;
  foeTrailToneByUid: Map<string, 'hit' | 'corrode'>;
  battleOutroView: BattleView | null;
}

function mountHeadlessScene(options?: { readonly search?: string }): {
  readonly scene: ExploreSceneR74Access;
  readonly spyCtx: SpyCtxHandle;
  readonly env: InstalledEnv;
} {
  activeEnv = installFakeEnv(options);
  const spyCtx = createCanvasSpyCtx();
  phaserTexturesState.nextCtx = spyCtx.ctx;
  const scene = new ExploreScene({
    uiContainer: activeEnv.host as unknown as HTMLElement,
  }) as unknown as ExploreSceneR74Access;
  scene.create();
  return { scene, spyCtx, env: activeEnv };
}

afterEach(() => {
  vi.useRealTimers();
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// [R74-1][P1] 4F corrode_tide cross-cycle surge boolean -> exact allowedSurgeTurn
// =============================================================================
describe('[R74-1][P1] 4F corrode_tide exact allowedSurgeTurn prevents unexpected/future-cycle surge entry', () => {
  it('halts safely before an unexpected surge on a multi-step walk initiated during an earlier warning cycle (period=4, 4 steps -> calm/warning arrival shifted into surge)', () => {
    const { scene } = mountHeadlessScene();
    try {
      const base = buildControlledRunState({
        width: 11,
        height: 7,
        floor: 4,
        playerPos: { x: 1, y: 3 },
      });
      const mask = new Array<boolean>(11 * 7).fill(false);
      mask[3 * 11 + 5] = true; // (5, 3) is 4 steps away -> arrives turn 6 (warning, safe)
      const startHp = base.party.members[0]!.hp;

      scene.runState = {
        ...base,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 2, // period 4: turn 2 is warning, arrival turn 6 is warning (safe)
          corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: mask },
        },
      };
      scene.refreshViewModel();

      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });

      // Arrival turn 6 does not surge -> allowedSurgeTurn must remain null
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);
      expect(scene.exploreAutoWalkAllowedSurgeTurn).toBeNull();

      // Advance to (4, 3) at turn 5, then shift turn to 6 so landing on (5, 3) surges at turn 7
      let t = 0;
      for (let i = 0; i < 20 && scene.runState?.dungeon.playerPos.x !== 4; i += 1) {
        t += 50;
        scene.update(t, 50);
      }
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 3 });
      scene.runState = {
        ...scene.runState!,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 6,
          corrodeTide: { period: 4, turn: 6, phase: 'warning', floodedMask: mask },
        },
      };
      for (let i = 0; i < 12; i += 1) {
        t += 50;
        scene.update(t, 50);
      }

      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 3 });
      expect(scene.runState?.party.members[0]!.hp).toBe(startHp);
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.exploreAutoWalkAllowedSurgeTurn).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('records exact arrival-turn allowedSurgeTurn and blocks a shifted next-cycle surge with period=2 (2 steps from turn=1 -> arrives turn=3 surge, blocks shifted turn=5)', () => {
    const { scene } = mountHeadlessScene();
    try {
      const base = buildControlledRunState({
        width: 11,
        height: 7,
        floor: 4,
        playerPos: { x: 1, y: 3 },
      });
      const mask = new Array<boolean>(11 * 7).fill(false);
      mask[3 * 11 + 3] = true; // (3, 3) is 2 steps away
      const startHp = base.party.members[0]!.hp;

      scene.runState = {
        ...base,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 1, // period 2: turn 1 surge -> step0 turn 2 warning -> step1 turn 3 SURGE
          corrodeTide: { period: 2, turn: 1, phase: 'surge', floodedMask: mask },
        },
      };
      scene.refreshViewModel();

      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 3, 3);
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });

      const recordedAllowedTurn = scene.exploreAutoWalkAllowedSurgeTurn;
      expect(recordedAllowedTurn).toBe(3);

      // Shift to next cycle turn=4 (next arrival would be turn=5 FUTURE surge != 3) -> MUST HALT at (2, 3)!
      scene.runState = {
        ...scene.runState!,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 4,
          corrodeTide: { period: 2, turn: 4, phase: 'warning', floodedMask: mask },
        },
      };
      for (let i = 0; i < 15; i += 1) {
        scene.update(50 * (i + 1), 50);
      }

      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.runState?.party.members[0]!.hp).toBe(startHp);
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.exploreAutoWalkAllowedSurgeTurn).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('allows exact matching allowedSurgeTurn, resets on clearExploreAutoWalkPath, and stays stub-safe on Object.create(ExploreScene.prototype)', () => {
    const { scene } = mountHeadlessScene();
    try {
      const base = buildControlledRunState({
        width: 9,
        height: 7,
        floor: 4,
        playerPos: { x: 1, y: 3 },
      });
      const mask = new Array<boolean>(9 * 7).fill(false);
      mask[3 * 9 + 3] = true; // 2 steps away

      scene.runState = {
        ...base,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 1, // period 4: 2 steps -> arrives turn 3 SURGE (exact arrival match!)
          corrodeTide: { period: 4, turn: 1, phase: 'calm', floodedMask: mask },
        },
      };
      scene.refreshViewModel();

      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 3, 3);
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });

      // Allowed exact arrival turn is 3 (turn 1 + 2 steps = 3, reached from turn 2 -> 3)
      expect(scene.exploreAutoWalkAllowedSurgeTurn).toBe(3);
      expect(
        scene.isExploreAutoWalkNextStepBlockedByHazard(
          scene.runState!.dungeon,
          3,
          3,
          true,
          { period: 4, turn: 2, phase: 'warning', floodedMask: mask },
          2,
        ),
      ).toBe(false);
      // Next cycle turn 6 -> 7 must be blocked
      expect(
        scene.isExploreAutoWalkNextStepBlockedByHazard(
          scene.runState!.dungeon,
          3,
          3,
          true,
          { period: 4, turn: 6, phase: 'warning', floodedMask: mask },
          6,
        ),
      ).toBe(true);

      // Clearing path resets allowedSurgeTurn to null so even turn 2 -> 3 is blocked
      scene.clearExploreAutoWalkPath();
      expect(scene.exploreAutoWalkAllowedSurgeTurn).toBeNull();
      expect(
        scene.isExploreAutoWalkNextStepBlockedByHazard(
          scene.runState!.dungeon,
          3,
          3,
          true,
          { period: 4, turn: 2, phase: 'warning', floodedMask: mask },
          2,
        ),
      ).toBe(true);

      // Stub safety on Object.create(ExploreScene.prototype)
      const bareStub = Object.create(ExploreScene.prototype) as ExploreSceneR74Access;
      expect(
        bareStub.isExploreAutoWalkNextStepBlockedByHazard(
          scene.runState!.dungeon,
          3,
          3,
          true,
          { period: 4, turn: 2, phase: 'warning', floodedMask: mask },
          2,
        ),
      ).toBe(true);
      bareStub.exploreAutoWalkAllowedSurgeTurn = Number.NaN;
      expect(
        bareStub.isExploreAutoWalkNextStepBlockedByHazard(
          scene.runState!.dungeon,
          3,
          3,
          true,
          { period: 4, turn: 2, phase: 'warning', floodedMask: mask },
          2,
        ),
      ).toBe(true);
      bareStub.clearExploreAutoWalkPath();
      expect(bareStub.exploreAutoWalkAllowedSurgeTurn).toBeNull();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// [R74-2][P1] isFinalStep deferred-save flush on no-op final step
// =============================================================================
describe('[R74-2][P1] isFinalStep preserves deferred-save flush when final step is a no-op', () => {
  it('reschedules and flushes deferred run save when the final auto-walk step resolves as a no-op', () => {
    vi.useFakeTimers();
    const { scene, env } = mountHeadlessScene();
    try {
      scene.persistRun = true;
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        useDefaultVisionRadius: true,
      });
      scene.refreshViewModel();
      env.storage.clear();
      scene.runSaveDirty = false;
      scene.pendingRunSaveTimer = null;

      // Click (4, 3) (3 steps: (2,3), (3,3), (4,3))
      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 3);
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);
      expect(scene.runSaveDirty).toBe(true);

      // Step 1 advances to (3, 3) (MAX_DELTA_SEC = 50ms per update tick)
      let t = 0;
      for (let i = 0; i < 10 && scene.runState?.dungeon.playerPos.x === 2; i += 1) {
        t += 50;
        scene.update(t, 50);
      }
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 3, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);
      expect(scene.exploreAutoWalkHead).toBe(2);
      expect(scene.exploreAutoWalkLen).toBe(3);

      // Let the debounced timer fire while auto-walk is STILL active:
      // scheduleDebouncedRunSave's callback bails early (leaving runSaveDirty=true, pendingRunSaveTimer=null)
      vi.advanceTimersByTime(400);
      expect(scene.runSaveDirty).toBe(true);
      expect(scene.pendingRunSaveTimer).toBeNull();
      expect(env.storage.has('nightcodex.run.v1')).toBe(false);

      // Simulate the final step resolving as a no-op (move_blocked / action_ignored -> persistProgressAfterStep returns early)
      const origDispatch = scene.dispatch.bind(scene);
      let finalDispatchCalled = false;
      scene.dispatch = (input: Input, _isRepeat?: boolean, _glideCarryoverSec?: number) => {
        finalDispatchCalled = true;
        const prev = scene.runState!;
        const noOpState: RunState = {
          ...prev,
          lastEvents: [{ type: 'action_ignored', inputType: input.type, reason: 'blocked' }],
        };
        scene.persistProgressAfterStep(prev, noOpState, input);
      };

      // Trigger the final step via update()
      for (let i = 0; i < 10 && !finalDispatchCalled; i += 1) {
        t += 50;
        scene.update(t, 50);
      }
      scene.dispatch = origDispatch;

      expect(finalDispatchCalled).toBe(true);
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      // CRITICAL: clearExploreAutoWalkPath MUST have seen hadActive=true and rescheduled the deferred save!
      expect(scene.pendingRunSaveTimer).not.toBeNull();

      // Advance debounce timer -> deferred save flushes cleanly to localStorage!
      vi.advanceTimersByTime(400);
      expect(scene.runSaveDirty).toBe(false);
      expect(env.storage.has('nightcodex.run.v1')).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('still writes exactly once (no double save) on a normal non-no-op final step', () => {
    vi.useFakeTimers();
    const { scene, env } = mountHeadlessScene();
    try {
      scene.persistRun = true;
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        useDefaultVisionRadius: true,
      });
      scene.refreshViewModel();
      env.storage.clear();
      scene.runSaveDirty = false;
      scene.pendingRunSaveTimer = null;

      let setItemCalls = 0;
      const origSetItem = globalThis.localStorage.setItem;
      globalThis.localStorage.setItem = (k: string, v: string) => {
        if (k === 'nightcodex.run.v1') setItemCalls += 1;
        origSetItem(k, v);
      };

      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 3, 3);
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      // Advance through final step (50ms clamped ticks)
      for (let i = 0; i < 10 && scene.hasActiveExploreAutoWalk(); i += 1) {
        scene.update(50 * (i + 1), 50);
      }
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 3, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(setItemCalls).toBe(0);

      vi.advanceTimersByTime(400);
      expect(setItemCalls).toBe(1);
      expect(scene.runSaveDirty).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// [R74-5][P1] Null/sparse guards across ExploreScene hot & transition methods
// =============================================================================
describe('[R74-5][P1] Null/sparse guards in ExploreScene methods', () => {
  it('guards canInteractWithExploreStage and canInteractWithBattleStage against null/undefined currentVm, runState, and bare prototype stubs', () => {
    const { scene } = mountHeadlessScene();
    try {
      scene.currentVm = null;
      expect(() => scene.canInteractWithExploreStage()).not.toThrow();
      expect(scene.canInteractWithExploreStage()).toBe(false);
      expect(() => scene.canInteractWithBattleStage()).not.toThrow();
      expect(scene.canInteractWithBattleStage()).toBe(false);

      scene.currentVm = undefined;
      expect(() => scene.canInteractWithExploreStage()).not.toThrow();
      expect(scene.canInteractWithExploreStage()).toBe(false);
      expect(() => scene.canInteractWithBattleStage()).not.toThrow();
      expect(scene.canInteractWithBattleStage()).toBe(false);

      const bareStub = Object.create(ExploreScene.prototype) as ExploreSceneR74Access;
      expect(() => bareStub.canInteractWithExploreStage()).not.toThrow();
      expect(bareStub.canInteractWithExploreStage()).toBe(false);
      expect(() => bareStub.canInteractWithBattleStage()).not.toThrow();
      expect(bareStub.canInteractWithBattleStage()).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('guards update() against null/undefined currentVm and null/undefined/non-array/[null]/sparse vm.battle.foes', () => {
    const { scene } = mountHeadlessScene();
    try {
      // 1. currentVm = null / undefined with stageDirty = true
      scene.currentVm = null;
      scene.stageDirty = true;
      expect(() => scene.update(16, 16)).not.toThrow();

      scene.currentVm = undefined;
      scene.stageDirty = true;
      expect(() => scene.update(32, 16)).not.toThrow();

      // 2. Malformed battle.foes during active foe trail easing
      scene.refreshViewModel();
      const baseVm = scene.currentVm!;
      const sparseFoes = new Array(2);
      sparseFoes[1] = {
        instanceId: 'foe_live',
        speciesId: CONTENT_PACK.species[0]!.id,
        name: 'Foe',
        clan: 'ember',
        element: 'fire',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: false,
        hp: 5,
        maxHp: 20,
        shield: 0,
        weakness: 0,
        hostility: 0,
        charge: 0,
        maxCharge: null,
        statuses: [],
        affixes: [],
      };
      const malformedFoeShapes: unknown[] = [null, undefined, 'bad', [null], sparseFoes];
      for (const foesShape of malformedFoeShapes) {
        scene.hasActiveFoeTrail = true;
        scene.foeTrailHpByUid.clear();
        scene.foeTrailHpByUid.set('foe_live', 20);
        scene.foeTrailToneByUid.set('foe_live', 'hit');
        scene.currentVm = {
          ...baseVm,
          phase: 'battle',
          battle: {
            turn: 1,
            isBoss: false,
            allies: [],
            foes: foesShape as BattleView['foes'],
            activeSkills: [],
            pactAttemptsLeft: 1,
            maxPactAttempts: 1,
            canPact: false,
            binding: null,
            recentEvents: [],
          } as unknown as BattleView,
        };
        expect(() => scene.update(64, 16)).not.toThrow();
      }
      // Sparse foes entry at index 1 still eased down from 20 toward 5 without throwing
      expect(scene.foeTrailHpByUid.get('foe_live')).toBeLessThan(20);
    } finally {
      scene.dispose();
    }
  });

  it('guards persistProgressAfterStep against null/undefined/non-array/[null]/sparse state.relics on both active and terminal steps', () => {
    const { scene } = mountHeadlessScene();
    try {
      scene.persistRun = true;
      scene.persistMeta = true;
      const base = buildControlledRunState({ playerPos: { x: 1, y: 3 } });
      const sparseRelics = new Array(2);
      sparseRelics[1] = CONTENT_PACK.relics[0];
      const malformedRelicShapes: unknown[] = [null, undefined, 'bad', [null], sparseRelics];

      // Non-terminal explore steps (exercises hasNewRelics path!)
      for (const relicsShape of malformedRelicShapes) {
        const nextExplore = {
          ...base,
          tick: base.tick + 1,
          relics: relicsShape,
          lastEvents: [],
        } as unknown as RunState;
        expect(() =>
          scene.persistProgressAfterStep(base, nextExplore, { type: 'move', dir: 'right' }),
        ).not.toThrow();
      }

      // Terminal steps (exercises lastRunRelicsCollected & settlement!)
      for (const relicsShape of malformedRelicShapes) {
        const terminalState = {
          ...base,
          phase: 'victory' as const,
          tick: base.tick + 2,
          relics: relicsShape,
          lastEvents: [{ type: 'phase_changed', from: 'explore', to: 'victory' }],
        } as unknown as RunState;
        expect(() =>
          scene.persistProgressAfterStep(base, terminalState, { type: 'move', dir: 'right' }),
        ).not.toThrow();
      }
      // Sparse array containing 1 valid relic at index 1 reports 1 collected relic
      expect(scene.lastRunRelicsCollected).toBe(1);

      const nullRelicTerminal = {
        ...base,
        phase: 'gameover' as const,
        tick: base.tick + 3,
        relics: [null],
        lastEvents: [{ type: 'phase_changed', from: 'explore', to: 'gameover' }],
      } as unknown as RunState;
      expect(() =>
        scene.persistProgressAfterStep(base, nullRelicTerminal, { type: 'move', dir: 'right' }),
      ).not.toThrow();
      expect(scene.lastRunRelicsCollected).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('guards updatePresentationState against null/undefined/non-array/[null]/sparse battle.enemies, prevBattleView.foes, and state.relics', () => {
    const { scene } = mountHeadlessScene();
    try {
      scene.persistRun = true;
      scene.persistMeta = true;
      const base = buildControlledRunState({ playerPos: { x: 1, y: 3 } });
      const sparseArr = new Array(2);
      const badShapes: unknown[] = [null, undefined, 'not-an-array', [null], sparseArr];

      // 1. pact_condition_not_met + fresh battle start + explore->battle entrance with malformed battle.enemies
      for (const enemiesShape of badShapes) {
        const battleState = {
          ...base,
          phase: 'battle' as const,
          battle: {
            encounterId: 'enc_bad',
            isBoss: false,
            turn: 1,
            enemies: enemiesShape,
            pactTargetUid: 'missing_uid',
            pactAttempts: 0,
            maxPactAttempts: 2,
          },
          lastEvents: [
            {
              type: 'action_ignored',
              inputType: 'attempt_pact',
              reason: 'pact_condition_not_met',
            },
          ],
        } as unknown as RunState;

        expect(() =>
          scene.updatePresentationState(
            { type: 'attempt_pact', targetIndex: 0 },
            base,
            battleState,
            null,
          ),
        ).not.toThrow();
      }

      // 2. Active battle step + battle outro with malformed prevBattleView.foes / prevBattleView.allies
      for (const foesShape of badShapes) {
        const malformedPrevBattleView = {
          turn: 1,
          isBoss: false,
          allies: foesShape,
          foes: foesShape,
          activeSkills: [],
          pactAttemptsLeft: 1,
          maxPactAttempts: 1,
          canPact: false,
          binding: null,
          recentEvents: [],
        } as unknown as BattleView;

        const nextBattleState = {
          ...base,
          phase: 'battle' as const,
          battle: {
            encounterId: 'enc_bad_2',
            isBoss: false,
            turn: 2,
            enemies: foesShape,
            pactTargetUid: null,
            pactAttempts: 0,
            maxPactAttempts: 2,
          },
          lastEvents: [],
        } as unknown as RunState;
        expect(() =>
          scene.updatePresentationState(
            { type: 'use_skill', skillIndex: 0 },
            nextBattleState,
            nextBattleState,
            malformedPrevBattleView,
          ),
        ).not.toThrow();

        // Outro path (battle -> explore with unit_fainted)
        const nextExploreOutro = {
          ...base,
          phase: 'explore' as const,
          battle: null,
          lastEvents: [{ type: 'unit_fainted', uid: 'foe_1', side: 'enemy' }],
        } as unknown as RunState;
        expect(() =>
          scene.updatePresentationState(
            { type: 'use_skill', skillIndex: 0 },
            nextBattleState,
            nextExploreOutro,
            malformedPrevBattleView,
          ),
        ).not.toThrow();
      }

      // 3. Relic grant toast path with malformed prevState.relics / nextState.relics
      for (const relicsShape of badShapes) {
        scene.relicToast = null;
        const prevMalformed = { ...base, relics: relicsShape } as unknown as RunState;
        const nextMalformed = {
          ...base,
          relics: relicsShape,
          lastEvents: [{ type: 'shrine_claimed', shrineId: 's1', choice: 'relic' }],
        } as unknown as RunState;
        expect(() =>
          scene.updatePresentationState(
            { type: 'move', dir: 'right' },
            prevMalformed,
            nextMalformed,
            null,
          ),
        ).not.toThrow();
      }

      // [null] relic must NOT trigger a bogus relic toast when prevState.relics was []
      scene.relicToast = null;
      const bogusNullRelicState = {
        ...base,
        relics: [null],
        lastEvents: [{ type: 'shrine_claimed', shrineId: 's1', choice: 'relic' }],
      } as unknown as RunState;
      expect(() =>
        scene.updatePresentationState(
          { type: 'move', dir: 'right' },
          base,
          bogusNullRelicState,
          null,
        ),
      ).not.toThrow();
      expect(scene.relicToast).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('[P1-1] guards triggerFeedbackForStep against lastEvents: null and [null, ...] (boss_charge_interrupted/boss_defeated), malformed enemies/foes/relics, and null party.members', () => {
    const { scene } = mountHeadlessScene();
    try {
      const base = buildControlledRunState({ playerPos: { x: 1, y: 3 } });
      scene.refreshViewModel();
      const baseVm = scene.currentVm!;

      // 1. state.lastEvents = null & undefined must not throw
      for (const badEvents of [null, undefined]) {
        const st = { ...base, lastEvents: badEvents } as unknown as RunState;
        expect(() => scene.triggerFeedbackForStep(st, baseVm, null)).not.toThrow();
      }

      // 2. state.lastEvents = [null, boss_charge_interrupted, boss_defeated] + malformed enemies/foes/relics + null party.members
      //    Include a hit recentEvent targeting boss_1 so scratchLastHitDelayMsByUid is populated (exercising L13275 state.party.members)
      const hitRecentEv = {
        id: 't1-e0',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'boss_1',
        amount: 8,
        label: '-8',
        element: 'fire',
      };
      const malformedBattleVm = {
        ...baseVm,
        phase: 'battle' as const,
        battle: {
          turn: 2,
          isBoss: true,
          allies: [],
          foes: [null],
          activeSkills: [],
          pactAttemptsLeft: 1,
          maxPactAttempts: 1,
          canPact: false,
          binding: null,
          recentEvents: [hitRecentEv],
        } as unknown as BattleView,
      } as unknown as UiViewModel;
      const malformedPrevBattle = {
        turn: 1,
        isBoss: true,
        allies: [],
        foes: [null],
        activeSkills: [],
        pactAttemptsLeft: 1,
        maxPactAttempts: 1,
        canPact: false,
        binding: null,
        recentEvents: [],
      } as unknown as BattleView;

      const bossEventsWithNull = [
        null,
        {
          type: 'boss_charge_interrupted',
          bossUid: 'boss_1',
          ultimateId: 'kiln_inferno',
          selfDamage: 6,
          vulnerableApplied: true,
          interruptKind: 'break',
        },
        {
          type: 'boss_defeated',
          bossUid: 'boss_1',
          archetypeId: 'f3_brazier',
          finalPhase: 2,
          outcome: 'slain',
          partyHealAmount: 10,
          relicRewardGranted: true,
        },
        {
          type: 'floor_descended',
          floor: 4,
          isBossFloor: false,
        },
      ];

      const bossState = {
        ...base,
        phase: 'battle' as const,
        party: { ...base.party, members: null },
        battle: {
          encounterId: 'boss_enc',
          isBoss: true,
          turn: 2,
          enemies: [null],
          pactTargetUid: null,
          pactAttempts: 0,
          maxPactAttempts: 1,
        },
        relics: null,
        lastEvents: bossEventsWithNull,
      } as unknown as RunState;

      expect(() =>
        scene.triggerFeedbackForStep(bossState, malformedBattleVm, malformedPrevBattle),
      ).not.toThrow();

      // Also verify with non-array enemies/foes/[null] relics
      const bossStateNullEnemies = {
        ...bossState,
        battle: { ...bossState.battle, enemies: null },
        relics: [null],
      } as unknown as RunState;
      const vmNullFoes = {
        ...malformedBattleVm,
        battle: { ...malformedBattleVm.battle!, foes: null },
      } as unknown as UiViewModel;
      expect(() =>
        scene.triggerFeedbackForStep(bossStateNullEnemies, vmNullFoes, {
          ...malformedPrevBattle,
          foes: null,
        } as unknown as BattleView),
      ).not.toThrow();
    } finally {
      scene.dispose();
    }
  });

  it('[P1-1/P2-1] guards persistProgressAfterStep and updatePresentationState against lastEvents: null/[null], undefined battle/prevBattleView, and null party.members', () => {
    const { scene } = mountHeadlessScene();
    try {
      const base = buildControlledRunState({ playerPos: { x: 1, y: 3 } });

      // 1. persistProgressAfterStep + updatePresentationState with lastEvents: null and [null]
      for (const badEvents of [null, [null]]) {
        const nextSt = { ...base, tick: base.tick + 1, lastEvents: badEvents } as unknown as RunState;
        expect(() =>
          scene.persistProgressAfterStep(base, nextSt, { type: 'move', dir: 'right' }),
        ).not.toThrow();
        expect(() =>
          scene.updatePresentationState({ type: 'move', dir: 'right' }, base, nextSt, null),
        ).not.toThrow();
      }

      // 2. explore -> battle with nextState.battle = undefined (must check != null, not !== null)
      const undefinedBattleNext = {
        ...base,
        phase: 'battle' as const,
        battle: undefined,
        lastEvents: [],
      } as unknown as RunState;
      expect(() =>
        scene.updatePresentationState({ type: 'move', dir: 'right' }, base, undefinedBattleNext, null),
      ).not.toThrow();

      // 3. battle -> explore with prevBattleView = undefined & unit_fainted (must check != null, not !== null)
      const prevBattleState = {
        ...base,
        phase: 'battle' as const,
        battle: {
          encounterId: 'enc_u',
          isBoss: false,
          turn: 1,
          enemies: [],
          pactTargetUid: null,
          pactAttempts: 0,
          maxPactAttempts: 1,
        },
      } as unknown as RunState;
      const exploreAfterFaint = {
        ...base,
        phase: 'explore' as const,
        battle: null,
        lastEvents: [{ type: 'unit_fainted', uid: 'foe_u', side: 'enemy' }],
      } as unknown as RunState;
      expect(() =>
        scene.updatePresentationState(
          { type: 'use_skill', skillIndex: 0 },
          prevBattleState,
          exploreAfterFaint,
          undefined as unknown as BattleView | null,
        ),
      ).not.toThrow();

      // 4. pact_resolved succeeded with null party.members on both prevState and nextState
      const prevNullParty = {
        ...prevBattleState,
        party: { ...base.party, members: null },
      } as unknown as RunState;
      const nextPactNullParty = {
        ...base,
        phase: 'explore' as const,
        battle: null,
        party: { ...base.party, members: null },
        lastEvents: [
          {
            type: 'pact_resolved',
            succeeded: true,
            speciesId: CONTENT_PACK.species[0]!.id,
            chanceBp: 10000,
          },
        ],
      } as unknown as RunState;
      expect(() =>
        scene.updatePresentationState(
          { type: 'attempt_pact', targetIndex: 0 },
          prevNullParty,
          nextPactNullParty,
          null,
        ),
      ).not.toThrow();
    } finally {
      scene.dispose();
    }
  });

  it('[P2-1] persists valid relic from sparse [, validRelic] into metaProgress.unlockedRelicIds while rejecting [null, { id: "" }] and [{ id: "" }] without perpetual meta writes', () => {
    const { scene, env } = mountHeadlessScene();
    try {
      const validRelic = CONTENT_PACK.relics[0]!;
      const base = buildControlledRunState({ floor: 1, playerPos: { x: 1, y: 3 } });
      scene.persistRun = false;
      scene.persistMeta = true;
      scene.metaProgress = {
        ...(scene.metaProgress as unknown as Record<string, unknown>),
        unlockedRelicIds: [],
        bestFloor: 1,
      } as unknown as ExploreSceneR74Access['metaProgress'];
      env.storage.clear();

      // 1. Sparse [, validRelic] must persist validRelic.id into metaProgress.unlockedRelicIds
      const sparseRelics = new Array(2);
      sparseRelics[1] = validRelic;
      const nextSparse = {
        ...base,
        tick: base.tick + 1,
        relics: sparseRelics,
        lastEvents: [],
      } as unknown as RunState;

      scene.persistProgressAfterStep(base, nextSparse, { type: 'move', dir: 'right' });
      expect(scene.metaProgress?.unlockedRelicIds).toContain(validRelic.id);
      expect(env.storage.has('nightcodex.meta.v1')).toBe(true);

      // 2. [null, { id: '' }] and [{ id: '' }] must NOT trigger perpetual meta saves
      let metaWriteCount = 0;
      const origSetItem = globalThis.localStorage.setItem;
      globalThis.localStorage.setItem = (k: string, v: string) => {
        if (k === 'nightcodex.meta.v1') metaWriteCount += 1;
        origSetItem(k, v);
      };

      const emptyIdShapes: unknown[] = [
        [null, { id: '' }],
        [{ id: '' }],
        [{ id: '   ' }],
      ];
      for (const relicsShape of emptyIdShapes) {
        const st = {
          ...base,
          tick: base.tick + 2,
          relics: relicsShape,
          lastEvents: [],
        } as unknown as RunState;
        scene.persistProgressAfterStep(base, st, { type: 'move', dir: 'right' });
        scene.persistProgressAfterStep(base, st, { type: 'move', dir: 'right' });
      }

      expect(metaWriteCount).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// [R74-12][P2] destEncounterId tracking + WASD-hold click redundant redraw
// =============================================================================
describe('[R74-12][P2] destEncounterId mismatch guard & WASD-hold click no redundant redraw', () => {
  it('halts safely 1 tile short when a different roaming encounter swaps onto the originally-clicked encounter tile', () => {
    const { scene } = mountHeadlessScene();
    try {
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        encounters: [
          {
            id: 'enc_orig',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 4, y: 3 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
      });
      scene.refreshViewModel();

      // Click visible enc_orig at (4, 3): step 0 moves to (2, 3)
      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 3);
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);
      const recordedDestEncId = scene.exploreAutoWalkDestEncounterId;

      // Mid-walk: enc_orig moves away and a DIFFERENT elite roamer swaps onto (4, 3)!
      scene.runState = {
        ...scene.runState!,
        dungeon: {
          ...scene.runState!.dungeon,
          encounters: [
            {
              id: 'enc_orig',
              speciesId: CONTENT_PACK.species[0]!.id,
              pos: { x: 7, y: 5 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 0,
              resolved: false,
            },
            {
              id: 'enc_ambush_elite',
              speciesId: CONTENT_PACK.species[1]?.id ?? CONTENT_PACK.species[0]!.id,
              pos: { x: 4, y: 3 },
              tier: 'elite',
              aiState: 'idle',
              aggroRadius: 0,
              resolved: false,
            },
          ],
        },
      };

      for (let i = 0; i < 16; i += 1) {
        scene.update(50 * (i + 1), 50);
      }

      // Must advance safely to (3, 3) and HALT 1 tile short instead of walking into enc_ambush_elite!
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 3, y: 3 });
      expect(scene.runState?.phase).toBe('explore');
      expect(recordedDestEncId).toBe('enc_orig');
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.exploreAutoWalkDestEncounterId).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('still engages the originally-clicked encounter when its ID matches, and resets destEncounterId on clear / stub', () => {
    const { scene } = mountHeadlessScene();
    try {
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        encounters: [
          {
            id: 'enc_expected',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 4, y: 3 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
      });
      scene.refreshViewModel();

      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 3);
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreAutoWalkDestEncounterId).toBe('enc_expected');

      for (let i = 0; i < 16 && scene.runState?.phase === 'explore'; i += 1) {
        scene.update(50 * (i + 1), 50);
      }
      expect(scene.runState?.phase).toBe('battle');
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.exploreAutoWalkDestEncounterId).toBeNull();

      const bareStub = Object.create(ExploreScene.prototype) as ExploreSceneR74Access;
      expect(
        bareStub.isExploreAutoWalkNextStepBlockedByHazard(
          scene.runState!.dungeon,
          4,
          3,
          true,
        ),
      ).toBe(true);
      bareStub.clearExploreAutoWalkPath();
      expect(bareStub.exploreAutoWalkDestEncounterId).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('suppresses auto-walk without emitting a redundant 1-frame breadcrumb/cancel redraw when clicking while holding WASD/arrow keys', () => {
    const { scene } = mountHeadlessScene();
    try {
      scene.reducedMotion = true;
      scene.runState = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 1, y: 3 },
      });
      scene.refreshViewModel();

      // Player is actively holding KeyD (moving right)
      scene.heldMoveDirs = [{ code: 'KeyD', dir: 'right' }];
      scene.heldMoveCooldownSec = 10; // freeze held-key cadence so we isolate click redraws
      scene.stageDirty = false;

      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 6, 3);

      // 1. Direct tryStartExploreAutoWalkFromStageClick must bail immediately without dirtying stage
      const directDir = scene.tryStartExploreAutoWalkFromStageClick(destPt.x, destPt.y);
      expect(directDir).toBeNull();
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.stageDirty).toBe(false);

      // 2. Full pointer-down click while holding WASD must NOT arm a 1-frame auto-walk path
      //    or force a follow-up breadcrumb-clear redraw on the next update() tick
      const redrawSpy = vi.spyOn(scene, 'redrawStage');
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);

      // Clear step glide to isolate any auto-walk cancellation dirty mark on the next frame
      scene.playerGlideFrom = null;
      scene.playerGlideTo = null;
      scene.stageDirty = false;
      redrawSpy.mockClear();

      scene.update(16, 16);
      expect(scene.stageDirty).toBe(false);
      expect(redrawSpy).toHaveBeenCalledTimes(0);
    } finally {
      scene.dispose();
    }
  });
});
