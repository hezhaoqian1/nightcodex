import { afterEach, describe, expect, it, vi } from 'vitest';

interface RegisteredInputListener {
  readonly event: string;
  readonly fn: (...args: unknown[]) => void;
}

const mockCanvasStyle = { cursor: '' };
const registeredInputListeners: RegisteredInputListener[] = [];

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
        on: (event: string, fn: (...args: unknown[]) => void) => {
          registeredInputListeners.push({ event, fn });
        },
        off: (event: string, fn: (...args: unknown[]) => void) => {
          const idx = registeredInputListeners.findIndex((l) => l.event === event && l.fn === fn);
          if (idx >= 0) registeredInputListeners.splice(idx, 1);
        },
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: { style: mockCanvasStyle } };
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
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
const BATTLE_BACK_SPRITE_SIZE = 84;
import { PALETTE, contrastRatio } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  computeBackAllyKeyBadgeBottomY,
  hitTestBattleBackAllySlot,
  type BattleBackAllyHitTarget,
} from '../src/scenes/sceneHelpers';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Recording Canvas2D Harness
// =============================================================================

class FakeEl {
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
  public isConnected = true;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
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

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }
  public get textContent(): string {
    return this.children.map((c) => c.textContent).join('');
  }
  public set textContent(_v: string) {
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
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public contains(other: unknown): boolean {
    return other === this || this.children.some((c) => c.contains(other));
  }
  public closest(): null {
    return null;
  }
  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public getContext(): CanvasRenderingContext2D {
    return createStageSpy().ctx;
  }
}

interface StrokeRecord {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly dash: readonly number[];
}

interface StageSpy {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: StrokeRecord[];
  readonly emptyDashRefs: Array<readonly number[]>;
  readonly getSaveDepth: () => number;
  readonly getMeasureCount: () => number;
  readonly resetMeasureCount: () => void;
}

function createStageSpy(): StageSpy {
  const strokes: StrokeRecord[] = [];
  const emptyDashRefs: Array<readonly number[]> = [];
  let saveDepth = 0;
  let measureCount = 0;
  let currentStroke = '#000000';
  let currentLineWidth = 1;
  let currentDash: readonly number[] = [];
  const stack: Array<{ stroke: string; lw: number; dash: readonly number[] }> = [];

  const ctx = {
    font: '600 12px monospace',
    fillStyle: '#000000',
    get strokeStyle() {
      return currentStroke;
    },
    set strokeStyle(v: string) {
      currentStroke = v;
    },
    get lineWidth() {
      return currentLineWidth;
    },
    set lineWidth(v: number) {
      currentLineWidth = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      saveDepth += 1;
      stack.push({ stroke: currentStroke, lw: currentLineWidth, dash: currentDash });
    },
    restore() {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev) {
        currentStroke = prev.stroke;
        currentLineWidth = prev.lw;
        currentDash = prev.dash;
      }
    },
    translate() {},
    scale() {},
    rotate() {},
    setTransform() {},
    resetTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    drawImage() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {
      strokes.push({
        strokeStyle: currentStroke,
        lineWidth: currentLineWidth,
        dash: currentDash,
      });
    },
    fillText() {},
    strokeText() {},
    setLineDash(arr: readonly number[]) {
      currentDash = arr;
      if (arr.length === 0) {
        emptyDashRefs.push(arr);
      }
    },
    measureText(text: string) {
      measureCount += 1;
      return { width: text.length * 8 };
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    strokes,
    emptyDashRefs,
    getSaveDepth: () => saveDepth,
    getMeasureCount: () => measureCount,
    resetMeasureCount: () => {
      measureCount = 0;
    },
  };
}

const DOM_KEYS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

let restoreDom: (() => void) | null = null;

function installFakeDom(): FakeEl {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const fakeDoc = {
    activeElement: null,
    body: new FakeEl('body'),
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeEl(tag),
    addEventListener() {},
    removeEventListener() {},
  };
  const fakeWin = {
    location: { search: '' },
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  const setG = (k: string, v: unknown) => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setG('Node', FakeEl);
  setG('Element', FakeEl);
  setG('HTMLElement', FakeEl);
  setG('HTMLButtonElement', FakeEl);
  setG('HTMLCanvasElement', FakeEl);
  setG('document', fakeDoc);
  setG('window', fakeWin);
  restoreDom = () => {
    for (const [k, d] of saved.entries()) {
      if (d === undefined) Reflect.deleteProperty(globalThis, k);
      else Object.defineProperty(globalThis, k, d);
    }
  };
  return new FakeEl('div');
}

function enterLiveBattle(seed = 20261128): RunState {
  let run = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });
  const d = run.dungeon;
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
    run = step(run, { type: 'move', dir: mv }, CONTENT_PACK);
    if (run.phase === 'battle') break;
  }
  if (run.phase !== 'battle' || run.battle === null) {
    throw new Error('Failed to enter live battle');
  }
  return run;
}

interface ExploreSceneHoverTestAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  hoveredBackAllyPartyIndex: number | null;
  stageDirty: boolean;
  battleOutroRemainingSec: number;
  backAllyHitTargetsScratch: unknown[];
  codexModal: { open: (codex: UiViewModel['codex']) => void; close: () => void } | null;
  handleStagePointerMove: (pointer: { x: number; y: number }) => void;
  handleStagePointerOut: () => void;
  handleStagePointerDown: (pointer: { x: number; y: number }) => void;
  handleWindowBlur: () => void;
  renderBattleStage: (
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    reducedMotion: boolean,
  ) => void;
  teardownResources: (disposeAudio: boolean) => void;
}

afterEach(() => {
  mockCanvasStyle.cursor = '';
  registeredInputListeners.length = 0;
  restoreDom?.();
  restoreDom = null;
});

// =============================================================================
// Tests
// =============================================================================

describe('R27 Battle Back-Row Ally Pedestal Hover Reticle & Direct Click-to-Switch', () => {
  it('hitTestBattleBackAllySlot hits sprite body, pedestal plinth, and [1]/[2]/[3] key badge while ignoring fainted allies and non-finite coords', () => {
    const backSize = BATTLE_BACK_SPRITE_SIZE;
    const slot0 = BATTLE_STAGE_SLOTS.allyBackSlots[0];
    const slot1 = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const badgeBottom0 = computeBackAllyKeyBadgeBottomY(slot0.y, backSize);
    const badgeBottom1 = computeBackAllyKeyBadgeBottomY(slot1.y, backSize);

    expect(badgeBottom0).toBeLessThanOrEqual(410);
    expect(badgeBottom1).toBeLessThanOrEqual(410);

    const targets: readonly BattleBackAllyHitTarget[] = [
      { partyIndex: 1, pos: slot0, size: backSize, alive: true, badgeBottomY: badgeBottom0 },
      { partyIndex: 2, pos: slot1, size: backSize, alive: true, badgeBottomY: badgeBottom1 },
    ];

    // Sprite body hits
    expect(hitTestBattleBackAllySlot(slot0.x, slot0.y, targets)).toBe(1);
    expect(hitTestBattleBackAllySlot(slot1.x, slot1.y, targets)).toBe(2);

    // Key-cap badge hits directly underneath pedestal
    expect(hitTestBattleBackAllySlot(slot0.x, badgeBottom0 - 4, targets)).toBe(1);
    expect(hitTestBattleBackAllySlot(slot1.x, badgeBottom1 - 4, targets)).toBe(2);

    // Outside & non-finite coords return null
    expect(hitTestBattleBackAllySlot(600, 300, targets)).toBeNull();
    expect(hitTestBattleBackAllySlot(Number.NaN, slot0.y, targets)).toBeNull();
    expect(hitTestBattleBackAllySlot(slot0.x, Number.POSITIVE_INFINITY, targets)).toBeNull();

    // Fainted ally is strictly ignored
    const faintedTargets: readonly BattleBackAllyHitTarget[] = [
      { partyIndex: 1, pos: slot0, size: backSize, alive: false, badgeBottomY: badgeBottom0 },
      { partyIndex: 2, pos: slot1, size: backSize, alive: true, badgeBottomY: badgeBottom1 },
    ];
    expect(hitTestBattleBackAllySlot(slot0.x, slot0.y, faintedTargets)).toBeNull();
    expect(hitTestBattleBackAllySlot(slot0.x, badgeBottom0 - 4, faintedTargets)).toBeNull();
    expect(hitTestBattleBackAllySlot(slot1.x, slot1.y, faintedTargets)).toBe(2);
  });

  it('draws amber hover reticle & highlighted 1.8px badge on pointermove, toggles pointer cursor, clears on pointerout/blur, and uses zero repeat measureText or inline [] dash allocs', () => {
    const uiHost = installFakeDom();
    const scene = new ExploreScene({ uiContainer: uiHost as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as ExploreSceneHoverTestAccess;

    try {
      const battleRun = enterLiveBattle(20261128);
      const battleVm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
      access.runState = battleRun;
      access.currentVm = battleVm;
      access.stageDirty = false;

      const slot0 = BATTLE_STAGE_SLOTS.allyBackSlots[0];
      const badgeBottom0 = computeBackAllyKeyBadgeBottomY(slot0.y, BATTLE_BACK_SPRITE_SIZE);

      // Move pointer onto back-row ally [2] key badge -> activates hover & pointer cursor
      access.handleStagePointerMove({ x: slot0.x, y: badgeBottom0 - 5 });
      expect(access.hoveredBackAllyPartyIndex).toBe(1);
      expect(mockCanvasStyle.cursor).toBe('pointer');
      expect(access.stageDirty).toBe(true);

      // Render battle stage with hover active: balanced save/restore, bright amber 1.8px badge border, dashed amber diamond, zero repeat measureText
      const spy = createStageSpy();
      access.renderBattleStage(spy.ctx, battleVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(spy.getSaveDepth()).toBe(0);
      expect(
        spy.strokes.some(
          (s) => s.strokeStyle === PALETTE.amberBright && Math.abs(s.lineWidth - 1.8) < 0.01,
        ),
        'Hovered back-row ally badge must stroke with 1.8px PALETTE.amberBright',
      ).toBe(true);
      expect(
        spy.strokes.some((s) => s.dash.length > 0 && s.lineWidth === 1.5),
        'Hovered back-row ally must draw dashed plinth diamond accent',
      ).toBe(true);
      // Contrast check: amberBright (#F2C57C) on #0E1422 badge fill >= 10:1 AAA
      expect(contrastRatio(PALETTE.amberBright, PALETTE.inkDeep)).toBeGreaterThanOrEqual(10);

      // Frames 2..5 on same ctx: ZERO additional measureText calls & zero per-frame inline [] dash allocs
      spy.resetMeasureCount();
      const uniqueBefore = new Set(spy.emptyDashRefs);
      for (let f = 0; f < 4; f += 1) {
        access.renderBattleStage(spy.ctx, battleVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
        expect(spy.getSaveDepth()).toBe(0);
      }
      expect(spy.getMeasureCount()).toBe(0);
      expect(spy.emptyDashRefs.length).toBeGreaterThanOrEqual(10);
      expect(new Set(spy.emptyDashRefs).size).toBe(uniqueBefore.size);

      // Pointer out clears hover & cursor
      access.handleStagePointerOut();
      expect(access.hoveredBackAllyPartyIndex).toBeNull();
      expect(mockCanvasStyle.cursor).toBe('');

      // Re-hover then window blur clears hover & cursor
      access.handleStagePointerMove({ x: slot0.x, y: slot0.y });
      expect(access.hoveredBackAllyPartyIndex).toBe(1);
      access.handleWindowBlur();
      expect(access.hoveredBackAllyPartyIndex).toBeNull();
      expect(mockCanvasStyle.cursor).toBe('');
    } finally {
      scene.dispose();
    }
  });

  it('dispatches switch_active when clicking a living back-row ally pedestal or badge, ignores fainted allies and modal/outro locks, and cleans up all pointer listeners on teardown', () => {
    const uiHost = installFakeDom();
    const scene = new ExploreScene({ uiContainer: uiHost as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as ExploreSceneHoverTestAccess;

    try {
      const battleRun = enterLiveBattle(20261128);
      const battleVm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
      access.runState = battleRun;
      access.currentVm = battleVm;

      expect(access.runState.party.activeIndex).toBe(0);
      const slot0 = BATTLE_STAGE_SLOTS.allyBackSlots[0];
      const badgeBottom0 = computeBackAllyKeyBadgeBottomY(slot0.y, BATTLE_BACK_SPRITE_SIZE);

      // 1. Blocked while battle outro is active
      access.battleOutroRemainingSec = 0.5;
      access.handleStagePointerDown({ x: slot0.x, y: slot0.y });
      expect(access.runState.party.activeIndex).toBe(0);
      access.battleOutroRemainingSec = 0;

      // 2. Blocked while Codex modal is open
      access.codexModal?.open(access.currentVm.codex);
      access.handleStagePointerDown({ x: slot0.x, y: slot0.y });
      expect(access.runState.party.activeIndex).toBe(0);
      access.codexModal?.close();

      // 3. Direct click on [2] badge switches active lead from 0 -> 1 in live RunState!
      access.handleStagePointerDown({ x: slot0.x, y: badgeBottom0 - 5 });
      expect(access.runState.party.activeIndex).toBe(1);
      expect(access.hoveredBackAllyPartyIndex).toBeNull();

      // 4. Clicking a fainted back-row ally must NOT switch active lead
      const faintedRun: RunState = {
        ...access.runState,
        party: {
          ...access.runState.party,
          members: access.runState.party.members.map((m, idx) =>
            idx === 2 ? { ...m, hp: 0 } : m,
          ),
        },
      };
      access.runState = faintedRun;
      access.currentVm = projectRunStateToViewModel(faintedRun, { content: CONTENT_PACK });
      const slot1 = BATTLE_STAGE_SLOTS.allyBackSlots[1];
      access.handleStagePointerMove({ x: slot1.x, y: slot1.y });
      expect(access.hoveredBackAllyPartyIndex).toBeNull();
      expect(mockCanvasStyle.cursor).toBe('');
      access.handleStagePointerDown({ x: slot1.x, y: slot1.y });
      expect(access.runState.party.activeIndex).toBe(1);

      // 5. Teardown unregisters pointermove/pointerout/gameout & resets hover/scratch
      expect(registeredInputListeners.some((l) => l.event === 'pointermove')).toBe(true);
      expect(registeredInputListeners.some((l) => l.event === 'pointerout')).toBe(true);
      expect(registeredInputListeners.some((l) => l.event === 'gameout')).toBe(true);

      access.teardownResources(true);
      expect(registeredInputListeners.some((l) => l.event === 'pointermove')).toBe(false);
      expect(registeredInputListeners.some((l) => l.event === 'pointerout')).toBe(false);
      expect(registeredInputListeners.some((l) => l.event === 'gameout')).toBe(false);
      expect(access.hoveredBackAllyPartyIndex).toBeNull();
      expect(mockCanvasStyle.cursor).toBe('');
      expect(access.backAllyHitTargetsScratch.length).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});
