import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const drawOrderLog: string[] = [];
interface RecordedStatusAuraCall {
  readonly layer: string | undefined;
  readonly x: number;
  readonly y: number;
  readonly plinthX: number;
  readonly plinthY: number;
  readonly size: number;
  readonly isFront: boolean;
  readonly shield: number;
  readonly maxHp: number;
  readonly weakness: number;
  readonly statusesCount: number;
  readonly hasClanTelemetry: boolean;
  readonly reducedMotion: boolean;
  readonly reducedStimulus: boolean | undefined;
  readonly ctxGlobalAlpha: number;
}
const recordedStatusAuraCalls: RecordedStatusAuraCall[] = [];
const capturedStatusAuraInputs: Array<{
  readonly layer?: string;
  readonly statuses?: unknown;
  readonly clanTelemetry?: unknown;
}> = [];
const recordedBossReducedFlags: Array<{
  readonly fn: 'hud' | 'entrance';
  readonly reducedMotion: boolean;
}> = [];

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

vi.mock('../src/render/statusAura', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/statusAura')>();
  return {
    ...actual,
    drawUnitStatusAuras: vi.fn((ctx: CanvasRenderingContext2D, input: Parameters<typeof actual.drawUnitStatusAuras>[1]) => {
      drawOrderLog.push(`aura:${input.layer ?? 'all'}`);
      capturedStatusAuraInputs.push(input);
      recordedStatusAuraCalls.push({
        layer: input.layer,
        x: input.x,
        y: input.y,
        plinthX: input.plinthX,
        plinthY: input.plinthY,
        size: input.size,
        isFront: input.isFront,
        shield: input.shield,
        maxHp: input.maxHp,
        weakness: input.weakness,
        statusesCount: input.statuses?.length ?? 0,
        hasClanTelemetry: input.clanTelemetry !== undefined,
        reducedMotion: input.reducedMotion,
        reducedStimulus: input.reducedStimulus,
        ctxGlobalAlpha: ctx.globalAlpha,
      });
      actual.drawUnitStatusAuras(ctx, input);
    }),
  };
});

vi.mock('../src/render/bossStage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/bossStage')>();
  return {
    ...actual,
    drawBossHudBar: vi.fn((...args: Parameters<typeof actual.drawBossHudBar>) => {
      drawOrderLog.push('boss-hud');
      recordedBossReducedFlags.push({ fn: 'hud', reducedMotion: args[3] });
      actual.drawBossHudBar(...args);
    }),
    drawBossEntranceWarning: vi.fn((...args: Parameters<typeof actual.drawBossEntranceWarning>) => {
      recordedBossReducedFlags.push({ fn: 'entrance', reducedMotion: args[3] });
      actual.drawBossEntranceWarning(...args);
    }),
  };
});

vi.mock('../src/render/creatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/creatures')>();
  return {
    ...actual,
    drawCreature: vi.fn((...args: Parameters<typeof actual.drawCreature>) => {
      drawOrderLog.push(`creature:${args[1].speciesId}`);
      actual.drawCreature(...args);
    }),
  };
});

import type { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { buildSkillVfxCatalog, type SkillVfxProfile } from '../src/render/fxSkillCatalog';
import { PALETTE, type ElementId } from '../src/render/palette';
import type { BossStageDirector } from '../src/render/bossStage';
import type { DungeonRenderView } from '../src/render/tiles';
import type { BattleVfxDirector, VfxTriggerContext } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  type DungeonFloor,
  type EncounterTier,
  type RunState,
  type SimEvent,
  type TrapKind,
} from '../src/sim/index';
import type { BattleEventView, BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

interface RecordedCanvasOp {
  readonly kind: 'stroke' | 'fill' | 'arc' | 'moveTo' | 'lineTo' | 'translate';
  readonly strokeStyle: string;
  readonly fillStyle: string;
  readonly lineWidth: number;
  readonly args: readonly number[];
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedCanvasOp[];
  readonly saveDepth: () => number;
  readonly nonFinite: string[];
}

function createCanvasRecorder(): CanvasRecorder {
  const ops: RecordedCanvasOp[] = [];
  const nonFinite: string[] = [];
  let depth = 0;
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let globalAlpha = 1;
  const alphaStack: number[] = [];

  const check = (label: string, nums: readonly number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFinite.push(`${label}:${String(n)}`);
      }
    }
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = typeof v === 'string' ? v : '<grad>';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = typeof v === 'string' ? v : '<grad>';
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      check('lineWidth', [v]);
      lineWidth = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      check('globalAlpha', [v]);
      globalAlpha = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    lineDashOffset: 0,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      depth += 1;
      alphaStack.push(globalAlpha);
    },
    restore() {
      depth -= 1;
      const prev = alphaStack.pop();
      if (prev !== undefined) {
        globalAlpha = prev;
      }
    },
    setTransform() {},
    resetTransform() {},
    translate(x: number, y: number) {
      check('translate', [x, y]);
      ops.push({ kind: 'translate', strokeStyle, fillStyle, lineWidth, args: [x, y] });
    },
    scale(x: number, y: number) {
      check('scale', [x, y]);
    },
    rotate(a: number) {
      check('rotate', [a]);
    },
    setLineDash() {},
    getLineDash() {
      return [];
    },
    clearRect(x: number, y: number, w: number, h: number) {
      check('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', [x, y, w, h]);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', [x, y, w, h]);
    },
    drawImage() {},
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      check('moveTo', [x, y]);
      ops.push({ kind: 'moveTo', strokeStyle, fillStyle, lineWidth, args: [x, y] });
    },
    lineTo(x: number, y: number) {
      check('lineTo', [x, y]);
      ops.push({ kind: 'lineTo', strokeStyle, fillStyle, lineWidth, args: [x, y] });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      check('quadraticCurveTo', [cpx, cpy, x, y]);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      check('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      check('arc', [x, y, r, s, e]);
      ops.push({ kind: 'arc', strokeStyle, fillStyle, lineWidth, args: [x, y, r, s, e] });
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      check('ellipse', [x, y, rx, ry, rot, s, e]);
    },
    rect(x: number, y: number, w: number, h: number) {
      check('rect', [x, y, w, h]);
    },
    roundRect(x: number, y: number, w: number, h: number) {
      check('roundRect', [x, y, w, h]);
    },
    clip() {},
    fill() {
      ops.push({ kind: 'fill', strokeStyle, fillStyle, lineWidth, args: [] });
    },
    stroke() {
      ops.push({ kind: 'stroke', strokeStyle, fillStyle, lineWidth, args: [] });
    },
    fillText(_text: string, x: number, y: number) {
      check('fillText', [x, y]);
    },
    strokeText(_text: string, x: number, y: number) {
      check('strokeText', [x, y]);
    },
    measureText(text: string) {
      return { width: text.length * 8 };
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
    ops,
    saveDepth: () => depth,
    nonFinite,
  };
}

class FakeDomElement {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeDomElement[] = [];
  public parentNode: FakeDomElement | null = null;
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

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public appendChild(child: FakeDomElement): FakeDomElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }
  public replaceChildren(...nodes: FakeDomElement[]): void {
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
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
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public focus(): void {}
  public querySelector(): FakeDomElement | null {
    return null;
  }
  public getContext(): CanvasRenderingContext2D {
    return createCanvasRecorder().ctx;
  }
}

interface PositionedUnitEntry {
  readonly unit: UnitView;
  readonly slotIndex: number;
  readonly pos: Point2D;
  readonly size: number;
  readonly isFront: boolean;
}

interface SceneInternals {
  create(): void;
  dispose(): void;
  update(time: number, delta: number): void;
  redrawStage(): void;
  runState: RunState | null;
  currentVm: UiViewModel;
  stageDungeonView: DungeonRenderView;
  vfx: BattleVfxDirector;
  bossStageDirector: BossStageDirector;
  audio: NightcodexAudio;
  elapsedSec: number;
  frameAccumSec: number;
  stageDirty: boolean;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  playerGlideFrom: Point2D | null;
  playerGlideTo: Point2D | null;
  playerGlideElapsedSec: number;
  playerGlideDurationSec: number;
  playerGlideLinear: boolean;
  playerWallBump: { dx: number; dy: number; elapsedSec: number; durationSec: number } | null;
  pendingBossCeremonies: Array<{ remainingSec: number; run: () => void }>;
  scheduleBossCeremony(delayMs: number, run: () => void): void;
  getAnimTimeSec(): number;
  getCurrentPlayerVisualPos(fallback: { readonly x: number; readonly y: number }): Point2D;
  teardownResources(disposeAudio: boolean): void;
  encounterGlides: Map<
    string,
    {
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      elapsedSec: number;
      durationSec: number;
      readonly linear: boolean;
    }
  >;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  boundOutroConvergeRemainingSec: number;
  battleOutroHideFoePlate: boolean;
  boundOutroUnitIds: Set<string>;
  foeTrailHpByUid: Map<string, number>;
  foeTrailToneByUid: Map<string, 'corrode' | 'hit'>;
  hasActiveFoeTrail: boolean;
  shrineBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  trapBurst: { x: number; y: number; kind: TrapKind; elapsedSec: number; durationSec: number } | null;
  tideSurgeBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  altarBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  getEncounterVisualPos(encounterId: string, fallback: { readonly x: number; readonly y: number }): Point2D;
  drawUnitClanTelemetryRibbon(ctx: CanvasRenderingContext2D, entry: PositionedUnitEntry): void;
  drawEnemyStatusPlate(
    ctx: CanvasRenderingContext2D,
    foe: UnitView,
    intent: unknown,
    enrageStacks: number,
    effectiveHostility: number,
    isSelectedTarget: boolean,
  ): void;
  clearBattleOutroState(): void;
  refreshViewModel(): void;
  updatePresentationState(
    input: unknown,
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
  renderExploreStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
    entranceOpts?: {
      readonly dungeonView: DungeonRenderView;
      readonly cameraOverride: Point2D;
      readonly spritesOverride: readonly unknown[];
    },
  ): void;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
  ): void;
  drawBattleUnitWithPedestal(
    ctx: CanvasRenderingContext2D,
    entry: PositionedUnitEntry,
    entrance?: unknown,
  ): void;
  drawBackFoeMiniPlate(
    ctx: CanvasRenderingContext2D,
    foe: UnitView,
    pos: Point2D,
    intent: unknown,
    isSelectedTarget: boolean,
    isFrontCleared?: boolean,
    backSnipe?: boolean | readonly string[],
  ): void;
  drawTargetLockReticle(ctx: CanvasRenderingContext2D, entry: PositionedUnitEntry): void;
  drawBackAllyHoverReticle(ctx: CanvasRenderingContext2D, entry: PositionedUnitEntry): void;
  drawBackSnipeIndicator(ctx: CanvasRenderingContext2D, entry: PositionedUnitEntry): void;
  drawEncounterFloorRing(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    tileSize: number,
    tier: EncounterTier,
    chasing: boolean,
  ): void;
  drawSanctuaryHearths(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: { tileSize: number; originX: number; originY: number },
    animTime: number,
  ): void;
  drawVaultLandmark(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: { tileSize: number; originX: number; originY: number },
    animTime: number,
  ): void;
  drawTrapLandmark(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: { tileSize: number; originX: number; originY: number },
    animTime: number,
  ): void;
  drawAltarLandmark(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: { tileSize: number; originX: number; originY: number },
    animTime: number,
  ): void;
  stageCtx: CanvasRenderingContext2D | null;
  stageTexture: { refresh(): void } | null;
  battleEntrance: {
    start(opts: unknown): void;
    getSnapshot(): unknown;
    drawOverlay(ctx: CanvasRenderingContext2D, w: number, h: number): void;
  };
  dispatch(input: unknown): void;
  launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
}

const DOM_KEYS = [
  'window',
  'document',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

let activeRestoreEnv: (() => void) | null = null;

function installEnv(options?: { readonly osReducedMotion?: boolean }): FakeDomElement {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of DOM_KEYS) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (idx: number) => [...store.keys()][idx] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
  const host = new FakeDomElement('div');
  const fakeDoc = {
    activeElement: null,
    visibilityState: 'visible',
    body: new FakeDomElement('body'),
    createElement: (tag: string) => new FakeDomElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    location: { search: '?new=1&seed=20261201' },
    localStorage: storage,
    matchMedia: (q: string) => ({
      matches: Boolean(options?.osReducedMotion) && q.includes('prefers-reduced-motion: reduce'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  const setG = (k: string, v: unknown): void => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setG('Node', FakeDomElement);
  setG('Element', FakeDomElement);
  setG('HTMLElement', FakeDomElement);
  setG('HTMLButtonElement', FakeDomElement);
  setG('HTMLCanvasElement', FakeDomElement);
  setG('document', fakeDoc);
  setG('window', fakeWin);
  setG('localStorage', storage);

  activeRestoreEnv = () => {
    for (const k of DOM_KEYS) {
      const desc = saved.get(k);
      if (desc === undefined) {
        Reflect.deleteProperty(globalThis, k);
      } else {
        Object.defineProperty(globalThis, k, desc);
      }
    }
  };
  return host;
}

function makeUnit(overrides?: Partial<UnitView>): UnitView {
  return {
    instanceId: 'u_ally_0',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 80,
    maxHp: 100,
    shield: 24,
    weakness: 2,
    hostility: 0,
    charge: 0,
    maxCharge: null,
    spd: 12,
    affixes: [],
    statuses: [
      { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' },
      { id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 2, tone: 'debuff' },
    ],
    clanTelemetry: {
      corrodeStacks: 2,
      corrodeDefShred: 4,
      corrodeEotDamage: 6,
      sealStacks: 3,
      sealSlow: 2,
      echoStacks: 1,
      pendingEcho: 12,
      emberStacks: 2,
      emberBonusPct: 16,
    },
    ...overrides,
  };
}

function makeBattleView(overrides?: Partial<BattleView>): BattleView {
  const ally = makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal' });
  const foeFront = makeUnit({
    instanceId: 'f0',
    speciesId: 'corrode_moss',
    name: '腐苔兽',
    clan: 'corrode',
    element: 'wood',
    side: 'foe',
    row: 'front',
    isActive: true,
  });
  const foeBack = makeUnit({
    instanceId: 'f1',
    speciesId: 'ember_candle',
    name: '残烛兽',
    clan: 'ember',
    element: 'fire',
    side: 'foe',
    row: 'back',
    isActive: false,
  });
  return {
    turn: 1,
    isBoss: false,
    allies: [ally],
    foes: [foeFront, foeBack],
    activeSkills: [],
    binding: {
      targetInstanceId: 'f0',
      targetSpeciesId: 'corrode_moss',
      targetName: '腐苔兽',
      chancePct: 68,
      breakdown: {
        basePct: 50,
        weaknessBonusPct: 18,
        sameClanCount: 0,
        sameClanBonusPct: 0,
        hostilityPenaltyPct: 0,
      },
      bondConditionLabel: null,
      conditionMet: false,
    },
    recentEvents: [],
    ...overrides,
  };
}

function createBootedScene(options?: { readonly osReducedMotion?: boolean }): SceneInternals {
  const host = installEnv(options);
  const scene = new ExploreScene({
    uiContainer: host as unknown as HTMLElement,
  }) as unknown as SceneInternals;
  scene.create();
  return scene;
}

afterEach(() => {
  drawOrderLog.length = 0;
  recordedStatusAuraCalls.length = 0;
  capturedStatusAuraInputs.length = 0;
  recordedBossReducedFlags.length = 0;
  vi.restoreAllMocks();
  activeRestoreEnv?.();
  activeRestoreEnv = null;
});

describe('ExploreScene FX/Audio/StatusAura Wiring & Audit Fixes (P1-3.1, P2-1.2, P2-5.2)', () => {
  // ---------------------------------------------------------------------------
  // 1. fxSkillCatalog Real Skill Lookup
  // ---------------------------------------------------------------------------
  it('resolves real CONTENT_PACK skills via fxSkillCatalog and forwards element, skillTier, isAoe, and isDetonate into vfx.trigger', () => {
    const catalog = buildSkillVfxCatalog(CONTENT_PACK.skills);
    const profiles = [...catalog.values()];
    const detonateSkill = profiles.find((p) => p.isDetonate);
    const aoeSkill = profiles.find((p) => p.isAoe && !p.isDetonate) ?? profiles.find((p) => p.isAoe);
    const lightSkill = profiles.find((p) => p.tier === 'light' && !p.isAoe && !p.isDetonate);
    expect(detonateSkill).toBeDefined();
    expect(aoeSkill).toBeDefined();
    expect(lightSkill).toBeDefined();

    const scene = createBootedScene();
    try {
      const triggerSpy = vi.spyOn(scene.vfx, 'trigger');
      const runBase = createRun(77, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      // Give caster a different innate element ('earth') than the fire/water/wood skills to confirm skill element wins
      const pickElementMismatch = (p: SkillVfxProfile): ElementId =>
        p.element === 'earth' ? 'metal' : 'earth';

      const testSkills: readonly SkillVfxProfile[] = [lightSkill!, aoeSkill!, detonateSkill!];
      const battleEvents: BattleEventView[] = testSkills.map((sk, idx) => ({
        id: `sim_10_${idx}`,
        kind: idx === 2 ? 'crit' : 'hit',
        sourceId: 'a0',
        targetId: 'f0',
        value: 24 + idx * 10,
        effectiveness: idx === 1 ? 'advantage' : 'neutral',
        label: `${24 + idx * 10}`,
      }));

      const lastEvents: RunState['lastEvents'] = testSkills.map((sk, idx) => ({
        type: 'attack_resolved',
        actorUid: 'a0',
        targetUid: 'f0',
        skillId: sk.skillId,
        damage: 24 + idx * 10,
        relation: idx === 1 ? 'advantage' : 'neutral',
        isCrit: idx === 2,
        blockedByShield: 0,
      }));

      const battle = makeBattleView({
        allies: [makeUnit({ instanceId: 'a0', side: 'ally', element: pickElementMismatch(detonateSkill!) })],
        recentEvents: battleEvents,
      });
      const state: RunState = { ...runBase, tick: 10, phase: 'battle', lastEvents };
      const vm: UiViewModel = { ...scene.currentVm, phase: 'battle', battle };

      scene.triggerFeedbackForStep(state, vm, battle);

      expect(triggerSpy).toHaveBeenCalledTimes(3);
      for (let i = 0; i < testSkills.length; i += 1) {
        const expected = testSkills[i]!;
        const ctxArg = triggerSpy.mock.calls[i]?.[1] as VfxTriggerContext | undefined;
        expect(ctxArg?.element, `skill[${i}] ${expected.skillId} element`).toBe(expected.element);
        expect(ctxArg?.skillTier, `skill[${i}] ${expected.skillId} tier`).toBe(expected.tier);
        expect(ctxArg?.isAoe, `skill[${i}] ${expected.skillId} isAoe`).toBe(expected.isAoe);
        expect(ctxArg?.isDetonate, `skill[${i}] ${expected.skillId} isDetonate`).toBe(expected.isDetonate);
      }
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 2. Two-Pass drawUnitStatusAuras (underlay + overlay) [P2-1.2]
  // ---------------------------------------------------------------------------
  it('[P2-1.2] draws drawUnitStatusAuras in underlay before drawCreatureScratch and overlay after, forwards reducedMotion/reducedStimulus & renderAlpha, and deletes legacy drawUnitClanPresenceAura', () => {
    const scene = createBootedScene({ osReducedMotion: true });
    try {
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);

      const unit = makeUnit({
        instanceId: 'foe_aura_1',
        speciesId: 'corrode_moss',
        clan: 'corrode',
        element: 'wood',
        side: 'foe',
        shield: 30,
        maxHp: 120,
        weakness: 3,
      });
      const entry: PositionedUnitEntry = {
        unit,
        slotIndex: 0,
        pos: BATTLE_STAGE_SLOTS.foeFront,
        size: 128,
        isFront: true,
      };

      // Simulate partial alpha (e.g., mid fade) to confirm globalAlpha forwarding
      vi.spyOn(scene.vfx, 'getUnitTransformInto').mockImplementation((_id, out) => {
        out.offsetX = 6;
        out.offsetY = -4;
        out.scaleX = 1;
        out.scaleY = 1;
        out.hitFlash = 0;
        out.alpha = 0.72;
        out.isFainting = false;
        return out;
      });

      const rec = createCanvasRecorder();
      drawOrderLog.length = 0;
      recordedStatusAuraCalls.length = 0;

      scene.drawBattleUnitWithPedestal(rec.ctx, entry, null);

      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(drawOrderLog).toEqual(['aura:underlay', 'creature:corrode_moss', 'aura:overlay']);
      expect(recordedStatusAuraCalls).toHaveLength(2);

      const [underlay, overlay] = recordedStatusAuraCalls;
      expect(underlay?.layer).toBe('underlay');
      expect(overlay?.layer).toBe('overlay');
      for (const call of [underlay!, overlay!]) {
        expect(call.x).toBe(entry.pos.x + 6);
        expect(call.y).toBe(entry.pos.y - 4);
        expect(call.plinthX).toBe(entry.pos.x);
        expect(call.plinthY).toBeCloseTo(entry.pos.y + entry.size * 0.37, 5);
        expect(call.size).toBe(128);
        expect(call.isFront).toBe(true);
        expect(call.shield).toBe(30);
        expect(call.maxHp).toBe(120);
        expect(call.weakness).toBe(3);
        expect(call.statusesCount).toBe(2);
        expect(call.hasClanTelemetry).toBe(true);
        expect(call.reducedMotion).toBe(false);
        expect(call.reducedStimulus).toBe(true);
        expect(call.ctxGlobalAlpha).toBeCloseTo(0.72, 4);
      }

      // Dissolved boundOutroUnitIds after converge phase MUST skip both creature and status auras
      vi.spyOn(scene.vfx, 'getUnitTransformInto').mockImplementation((_id, out) => {
        out.offsetX = 0;
        out.offsetY = 0;
        out.scaleX = 1;
        out.scaleY = 1;
        out.hitFlash = 0;
        out.alpha = 1;
        out.isFainting = false;
        return out;
      });
      scene.boundOutroUnitIds.add(unit.instanceId);
      scene.boundOutroConvergeRemainingSec = 0;
      drawOrderLog.length = 0;
      recordedStatusAuraCalls.length = 0;
      scene.drawBattleUnitWithPedestal(rec.ctx, entry, null);
      expect(drawOrderLog).toEqual([]);
      expect(recordedStatusAuraCalls).toEqual([]);

      // Static check: legacy drawUnitClanPresenceAura is deleted from ExploreScene.ts
      const src = fs.readFileSync(
        path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
        'utf8',
      );
      expect(src).not.toContain('drawUnitClanPresenceAura');
      expect(src).not.toContain('shadowBlur');
      expect(src).not.toContain('Math.random');
      expect(findForbiddenTerm(src)).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 3. Mutually Exclusive playElementalCombatSfx + Boss Audio Coordination
  // ---------------------------------------------------------------------------
  it('routes elemental hit/crit exclusively to playElementalCombatSfx (zero fallback to playBattleEvent even when returning false), routes non-hits to playBattleEvent, upgrades boss_ultimate_unleashed, and deduplicates boss_charge_interrupted shield-break', () => {
    const scene = createBootedScene();
    try {
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx').mockReturnValue(false);
      const battleEvSfxSpy = vi.spyOn(scene.audio, 'playBattleEvent').mockReturnValue(true);
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);

      const runBase = createRun(88, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const battle = makeBattleView({
        recentEvents: [
          {
            id: 'e_hit',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 22,
            effectiveness: 'advantage',
            label: '22',
          },
          {
            id: 'e_crit',
            kind: 'crit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 35,
            effectiveness: 'disadvantage',
            label: '35',
          },
          {
            id: 'e_brk',
            kind: 'shield_break',
            sourceId: 'a0',
            targetId: 'f0',
            value: 0,
            effectiveness: null,
            label: '破盾',
          },
          {
            id: 'e_heal',
            kind: 'heal',
            sourceId: 'a0',
            targetId: 'a0',
            value: 16,
            effectiveness: null,
            label: '+16',
          },
          {
            id: 'e_unknown_elem_hit',
            kind: 'hit',
            sourceId: 'missing_src',
            targetId: 'missing_dst',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
        ],
      });

      const stateWithBossInterruptAndUlt: RunState = {
        ...runBase,
        phase: 'battle',
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'f0',
            ultimateId: 'abyss_deluge',
            reason: 'shield_break',
            selfDamage: 18,
            weaknessApplied: 1,
            vulnerableApplied: 2,
          },
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'f0',
            ultimateId: 'abyss_deluge',
            element: 'water',
            totalDamage: 64,
            targetsHit: 2,
          },
        ],
      };
      const vm: UiViewModel = { ...scene.currentVm, phase: 'battle', battle };

      scene.triggerFeedbackForStep(stateWithBossInterruptAndUlt, vm, battle);

      // 1) Elemental hit + elemental crit + boss_ultimate_unleashed => 3 playElementalCombatSfx calls
      expect(elemSfxSpy).toHaveBeenCalledTimes(3);
      expect(elemSfxSpy).toHaveBeenNthCalledWith(1, {
        element: 'metal',
        tier: 'light',
        relation: 'advantage',
        isCrit: false,
      });
      expect(elemSfxSpy).toHaveBeenNthCalledWith(2, {
        element: 'wood',
        tier: 'heavy',
        relation: 'disadvantage',
        isCrit: true,
        delaySec: 0.2,
      });
      expect(elemSfxSpy).toHaveBeenNthCalledWith(3, {
        element: 'water',
        tier: 'ultimate',
        isAoe: true,
        delaySec: 0.2,
      });

      // 2) Mutually exclusive: even though playElementalCombatSfx returned false, e_hit & e_crit did NOT call playBattleEvent!
      //    Only shield_break, heal, and e_unknown_elem_hit (missing element) called playBattleEvent.
      const battleEvKinds = battleEvSfxSpy.mock.calls.map(([ev]) => ev.kind);
      expect(battleEvKinds).toEqual(['shield_break', 'heal', 'hit']);
      expect(battleEvSfxSpy.mock.calls[2]?.[0]).toMatchObject({ id: 'e_unknown_elem_hit' });

      // 3) boss_ultimate_unleashed did NOT play legacy 'hit-heavy';
      //    boss_charge_interrupted did NOT fire duplicate 'shield-break' because recentEvents already had shield_break!
      expect(cueSpy.mock.calls.some(([c]) => c === 'hit-heavy')).toBe(false);
      expect(cueSpy.mock.calls.some(([c]) => c === 'shield-break')).toBe(false);

      // 4) When recentEvents has NO shield_break, boss_charge_interrupted DOES play 'shield-break' once
      cueSpy.mockClear();
      const noShieldBreakBattle = makeBattleView({ recentEvents: [] });
      const interruptOnlyState: RunState = {
        ...runBase,
        phase: 'battle',
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'f0',
            ultimateId: 'abyss_deluge',
            reason: 'shield_break',
            selfDamage: 12,
            weaknessApplied: 1,
            vulnerableApplied: 1,
          },
        ],
      };
      scene.triggerFeedbackForStep(
        interruptOnlyState,
        { ...scene.currentVm, phase: 'battle', battle: noShieldBreakBattle },
        noShieldBreakBattle,
      );
      expect(cueSpy.mock.calls.filter(([c]) => c === 'shield-break')).toHaveLength(1);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 4. Staged 2-Phase Bind + Delayed Dissolve + Enhanced triggerUnitDefeat + clearBattleOutroState (P2-5.2)
  // ---------------------------------------------------------------------------
  it('stages 2-phase bind converge delay (440ms full / 160ms reduced), preserves target & back-foe plate during converge, forwards element+isBoss to triggerUnitDefeat, and clears all 8 outro/trail fields on expiry [P2-5.2]', () => {
    const scene = createBootedScene();
    try {
      const runBase = createRun(99, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // --- Part A: Staged 2-phase bind delay (full motion: 440ms / 0.44s) ---
      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      const audioBattleSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const bindBattle = makeBattleView({
        recentEvents: [
          {
            id: 'bind_0',
            kind: 'bind_attempt',
            sourceId: null,
            targetId: 'f1',
            value: 72,
            effectiveness: null,
            label: '结契',
          },
          {
            id: 'bind_1',
            kind: 'bind_success',
            sourceId: null,
            targetId: null,
            value: 72,
            effectiveness: null,
            label: '结契成功 · 入谱',
          },
        ],
      });
      const prevBattleState: RunState = { ...runBase, phase: 'battle' };
      const postPactState: RunState = {
        ...runBase,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'pact_attempted',
            speciesId: 'ember_candle',
            targetUid: 'f1',
            chanceBp: 7200,
          },
          {
            type: 'pact_resolved',
            speciesId: 'ember_candle',
            succeeded: true,
            chanceBp: 7200,
            enraged: false,
          },
        ],
      };

      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 1 },
        prevBattleState,
        postPactState,
        bindBattle,
      );

      expect(scene.boundOutroUnitIds.has('f1')).toBe(true);
      expect(scene.boundOutroConvergeRemainingSec).toBeCloseTo(0.44, 4);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(1.18, 4);

      // While boundOutroConvergeRemainingSec > 0, target unit AND back-foe mini plate MUST remain visible!
      const backPlateSpy = vi.spyOn(scene, 'drawBackFoeMiniPlate');
      const recConverge = createCanvasRecorder();
      drawOrderLog.length = 0;
      scene.renderBattleStage(recConverge.ctx, scene.battleOutroView!, VIEWPORT.width, VIEWPORT.height, true);
      expect(drawOrderLog).toContain('creature:ember_candle');
      expect(backPlateSpy).toHaveBeenCalledTimes(1);

      // Advance past 0.44s converge phase (still inside 1.18s outro): target & back-foe mini plate hide!
      scene.update(1000, 50);
      for (let i = 0; i < 10; i += 1) {
        scene.update(1050 + i * 50, 50);
      }
      expect(scene.boundOutroConvergeRemainingSec).toBe(0);
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0);

      backPlateSpy.mockClear();
      drawOrderLog.length = 0;
      const recDissolved = createCanvasRecorder();
      scene.renderBattleStage(recDissolved.ctx, scene.battleOutroView!, VIEWPORT.width, VIEWPORT.height, true);
      expect(drawOrderLog).not.toContain('creature:ember_candle');
      expect(backPlateSpy).not.toHaveBeenCalled();

      // Verify triggerFeedbackForStep adds 440ms / 0.44s to bind_success after bind_attempt
      vfxTriggerSpy.mockClear();
      audioBattleSpy.mockClear();
      scene.triggerFeedbackForStep(
        postPactState,
        { ...scene.currentVm, phase: 'explore', battle: null },
        bindBattle,
      );
      const bindAttemptCall = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_attempt');
      const bindSuccessCall = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success');
      expect(bindAttemptCall?.[1]?.delayMs).toBeUndefined();
      expect(bindSuccessCall?.[1]?.delayMs).toBe(440);
      const bindSuccessAudioCall = audioBattleSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success');
      expect(bindSuccessAudioCall?.[2]).toBeCloseTo(0.44, 4);

      // Reduced motion: 160ms / 0.16s for bind_fail_rage after bind_attempt, and 0.62s pact outro
      scene.reducedMotion = true;
      scene.reducedStimulus = true;
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 1 },
        prevBattleState,
        postPactState,
        bindBattle,
      );
      expect(scene.boundOutroConvergeRemainingSec).toBeCloseTo(0.16, 4);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.62, 4);

      vfxTriggerSpy.mockClear();
      audioBattleSpy.mockClear();
      const bindFailBattle = makeBattleView({
        recentEvents: [
          {
            id: 'bf_0',
            kind: 'bind_attempt',
            sourceId: null,
            targetId: 'f0',
            value: 35,
            effectiveness: null,
            label: '结契',
          },
          {
            id: 'bf_1',
            kind: 'bind_fail_rage',
            sourceId: null,
            targetId: null,
            value: 35,
            effectiveness: null,
            label: '结契失败 · 激怒',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: bindFailBattle },
        bindFailBattle,
      );
      const bindFailVfx = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_fail_rage');
      const bindFailAudio = audioBattleSpy.mock.calls.find(([ev]) => ev.kind === 'bind_fail_rage');
      expect(bindFailVfx?.[1]?.delayMs).toBe(160);
      expect(bindFailAudio?.[2]).toBeCloseTo(0.16, 4);

      // --- Part B: Enhanced triggerUnitDefeat receives { element, isBoss } ---
      scene.reducedMotion = false;
      scene.reducedStimulus = false;
      const defeatSpy = vi.spyOn(scene.vfx, 'triggerUnitDefeat');
      const bossBattle = makeBattleView({
        isBoss: true,
        foes: [
          makeUnit({
            instanceId: 'boss_f0',
            speciesId: 'seal_stele',
            element: 'earth',
            side: 'foe',
            row: 'front',
            isBoss: true,
            hp: 0,
          }),
          makeUnit({
            instanceId: 'add_f1',
            speciesId: 'corrode_moss',
            element: 'wood',
            side: 'foe',
            row: 'back',
            isBoss: false,
            hp: 0,
          }),
        ],
      });
      const defeatState: RunState = {
        ...runBase,
        phase: 'battle',
        lastEvents: [
          { type: 'unit_fainted', uid: 'boss_f0', side: 'enemy' },
          { type: 'unit_fainted', uid: 'add_f1', side: 'enemy' },
        ],
      };
      scene.triggerFeedbackForStep(
        defeatState,
        { ...scene.currentVm, phase: 'battle', battle: bossBattle },
        bossBattle,
      );
      expect(defeatSpy).toHaveBeenCalledTimes(2);
      expect(defeatSpy.mock.calls[0]?.[0]).toBe('boss_f0');
      expect(defeatSpy.mock.calls[0]?.[3]).toEqual({ element: 'earth', isBoss: true });
      expect(defeatSpy.mock.calls[1]?.[0]).toBe('add_f1');
      expect(defeatSpy.mock.calls[1]?.[3]).toEqual({ element: 'wood', isBoss: false });

      // --- Part C: [P2-5.2] clearBattleOutroState wipes ALL 8 outro & trail fields on outro expiry ---
      scene.battleOutroView = bindBattle;
      scene.battleOutroRemainingSec = 0.04;
      scene.boundOutroConvergeRemainingSec = 0.02;
      scene.battleOutroHideFoePlate = true;
      scene.boundOutroUnitIds.add('f0');
      scene.foeTrailHpByUid.set('f0', 48);
      scene.foeTrailToneByUid.set('f0', 'corrode');
      scene.hasActiveFoeTrail = true;

      scene.update(5000, 50); // expires battleOutroRemainingSec -> 0

      expect(scene.battleOutroView).toBeNull();
      expect(scene.battleOutroRemainingSec).toBe(0);
      expect(scene.boundOutroConvergeRemainingSec).toBe(0);
      expect(scene.battleOutroHideFoePlate).toBe(false);
      expect(scene.boundOutroUnitIds.size).toBe(0);
      expect(scene.foeTrailHpByUid.size).toBe(0);
      expect(scene.foeTrailToneByUid.size).toBe(0);
      expect(scene.hasActiveFoeTrail).toBe(false);

      // Verify unified clearBattleOutroState also wipes all 8 fields on dispatch() interruption & launchHubRun()
      const seedAll8 = (): void => {
        scene.battleOutroView = bindBattle;
        scene.battleOutroRemainingSec = 0.5;
        scene.boundOutroConvergeRemainingSec = 0.2;
        scene.battleOutroHideFoePlate = true;
        scene.boundOutroUnitIds.add('f1');
        scene.foeTrailHpByUid.set('f1', 30);
        scene.foeTrailToneByUid.set('f1', 'hit');
        scene.hasActiveFoeTrail = true;
      };
      const assertAll8Cleared = (): void => {
        expect(scene.battleOutroView).toBeNull();
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(scene.boundOutroConvergeRemainingSec).toBe(0);
        expect(scene.battleOutroHideFoePlate).toBe(false);
        expect(scene.boundOutroUnitIds.size).toBe(0);
        expect(scene.foeTrailHpByUid.size).toBe(0);
        expect(scene.foeTrailToneByUid.size).toBe(0);
        expect(scene.hasActiveFoeTrail).toBe(false);
      };
      seedAll8();
      scene.dispatch({ type: 'wait' });
      assertAll8Cleared();

      seedAll8();
      scene.launchHubRun({ ensureMeta: false, seedOverride: 20261202 });
      assertAll8Cleared();
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 5. floor_descended -> triggerLevelUp + playLevelUpCue + explore vfx.draw + vfxWasActive dirty flush
  // ---------------------------------------------------------------------------
  it('triggers triggerLevelUp + playLevelUpCue on floor_descended, renders vfx in renderExploreStage when active (skipping entrance zoom), and flushes stageDirty when VFX finishes under reducedMotion', () => {
    const scene = createBootedScene();
    try {
      const levelUpVfxSpy = vi.spyOn(scene.vfx, 'triggerLevelUp');
      const levelUpAudioSpy = vi.spyOn(scene.audio, 'playLevelUpCue');
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const vfxDrawSpy = vi.spyOn(scene.vfx, 'draw');

      const baseRun = scene.runState!;
      const leveledState: RunState = {
        ...baseRun,
        floor: 2,
        party: {
          ...baseRun.party,
          members: baseRun.party.members.map((m, idx) =>
            idx === 0 ? { ...m, level: 4 } : m,
          ),
        },
        lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
      };

      // 1) Normal floor descent
      scene.triggerFeedbackForStep(leveledState, scene.currentVm, null);
      expect(levelUpVfxSpy).toHaveBeenCalledTimes(1);
      expect(levelUpVfxSpy.mock.calls[0]?.[0]).toBe(4);
      expect(levelUpVfxSpy.mock.calls[0]?.[3]).toBe(0);
      const anchor = levelUpVfxSpy.mock.calls[0]?.[1];
      expect(anchor).toBeDefined();
      expect(Number.isFinite(anchor!.x)).toBe(true);
      expect(Number.isFinite(anchor!.y)).toBe(true);
      expect(levelUpAudioSpy).toHaveBeenCalledWith(0);
      expect(cueSpy.mock.calls.some(([c]) => c === 'ui-click')).toBe(false);
      expect(cueSpy.mock.calls.some(([c]) => c === 'boss-gong')).toBe(false);

      // 2) renderExploreStage draws VFX when active and entranceOpts is omitted
      expect(scene.vfx.getActiveEffectCount()).toBeGreaterThan(0);
      const recExplore = createCanvasRecorder();
      vfxDrawSpy.mockClear();
      scene.renderExploreStage(recExplore.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(vfxDrawSpy).toHaveBeenCalledWith(recExplore.ctx, VIEWPORT.width, VIEWPORT.height, 'all');
      expect(recExplore.saveDepth()).toBe(0);
      expect(recExplore.nonFinite).toEqual([]);

      // 3) renderExploreStage SKIPS vfx.draw during battle entrance zoom (entranceOpts !== undefined)
      vfxDrawSpy.mockClear();
      scene.renderExploreStage(recExplore.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height, {
        dungeonView: scene.stageDungeonView,
        cameraOverride: { x: 2, y: 2 },
        spritesOverride: [],
      });
      expect(vfxDrawSpy).not.toHaveBeenCalled();

      // 4) Boss floor descent plays boss-gong + delayed playLevelUpCue(0.42) [P1-4.3] & delayed triggerLevelUp(..., 420) [P2-3]
      levelUpVfxSpy.mockClear();
      levelUpAudioSpy.mockClear();
      cueSpy.mockClear();
      const bossFloorState: RunState = {
        ...leveledState,
        floor: 3,
        lastEvents: [{ type: 'floor_descended', floor: 3, isBossFloor: true }],
      };
      scene.triggerFeedbackForStep(bossFloorState, scene.currentVm, null);
      expect(levelUpVfxSpy).toHaveBeenCalledTimes(1);
      expect(levelUpVfxSpy.mock.calls[0]?.[3]).toBe(420);
      expect(cueSpy).toHaveBeenCalledWith('boss-gong');
      expect(levelUpAudioSpy).toHaveBeenCalledWith(0.42);

      // 5) Under reducedMotion: true, vfxWasActive -> !vfxNowActive marks stageDirty & triggers clean clear redraw
      scene.reducedMotion = true;
      scene.reducedStimulus = true;
      scene.vfx.setReducedMotion(true);
      scene.vfx.setReducedStimulus(true);
      scene.vfx.clear();
      scene.vfx.triggerLevelUp(5, { x: 640, y: 360 });
      expect(scene.vfx.getActiveEffectCount()).toBeGreaterThan(0);

      scene.stageDirty = false;
      const redrawSpy = vi.spyOn(scene, 'redrawStage');
      // Advance right up to just before expiry (level_up duration is 1150ms -> 22 steps of 50ms = 1100ms)
      for (let i = 0; i < 22; i += 1) {
        scene.update(1000 + i * 50, 50);
      }
      expect(scene.vfx.getActiveEffectCount()).toBeGreaterThan(0);
      redrawSpy.mockClear();
      scene.stageDirty = false;
      // Final step crosses 1150ms -> vfxWasActive=true, vfxNowActive=false -> stageDirty=true -> redrawStage()!
      scene.update(2200, 50);
      expect(scene.vfx.getActiveEffectCount()).toBe(0);
      expect(scene.vfx.getActiveParticleCount()).toBe(0);
      expect(redrawSpy).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 6. [P1-3.1] Gate Battle Reticles, Roamer Ring, and Explore Bursts on reducedStimulus
  // ---------------------------------------------------------------------------
  it('[P1-3.1] freezes pulsing geometry for battle reticles, chasing roamer rings, and explore bursts under reducedStimulus (with reducedMotion=false) while keeping full motion animated', () => {
    const entry: PositionedUnitEntry = {
      unit: makeUnit({ instanceId: 'f0', side: 'foe' }),
      slotIndex: 0,
      pos: BATTLE_STAGE_SLOTS.foeFront,
      size: 128,
      isFront: true,
    };

    // Helper to record ops for a given draw callback at two distinct elapsedSec values
    const snapshotAtTimes = (
      scene: SceneInternals,
      drawFn: (ctx: CanvasRenderingContext2D) => void,
    ): { readonly t1: readonly RecordedCanvasOp[]; readonly t2: readonly RecordedCanvasOp[] } => {
      scene.elapsedSec = 0.08;
      const r1 = createCanvasRecorder();
      drawFn(r1.ctx);
      expect(r1.saveDepth()).toBe(0);
      expect(r1.nonFinite).toEqual([]);

      scene.elapsedSec = 0.43;
      const r2 = createCanvasRecorder();
      drawFn(r2.ctx);
      expect(r2.saveDepth()).toBe(0);
      expect(r2.nonFinite).toEqual([]);

      return { t1: r1.ops, t2: r2.ops };
    };

    // 1) Full motion (reducedMotion=false, reducedStimulus=false) MUST pulse across elapsedSec (non-vacuous!)
    const fullScene = createBootedScene({ osReducedMotion: false });
    try {
      expect(fullScene.reducedMotion).toBe(false);
      expect(fullScene.reducedStimulus).toBe(false);

      const lockFull = snapshotAtTimes(fullScene, (ctx) => fullScene.drawTargetLockReticle(ctx, entry));
      expect(lockFull.t1).not.toEqual(lockFull.t2);

      const hoverFull = snapshotAtTimes(fullScene, (ctx) => fullScene.drawBackAllyHoverReticle(ctx, entry));
      expect(hoverFull.t1).not.toEqual(hoverFull.t2);

      const snipeFull = snapshotAtTimes(fullScene, (ctx) => fullScene.drawBackSnipeIndicator(ctx, entry));
      expect(snipeFull.t1).not.toEqual(snipeFull.t2);

      const ringFull = snapshotAtTimes(fullScene, (ctx) =>
        fullScene.drawEncounterFloorRing(ctx, 400, 320, 52, 'common', true),
      );
      expect(ringFull.t1).not.toEqual(ringFull.t2);
    } finally {
      fullScene.dispose();
    }

    // 2) OS reducedStimulus=true with reducedMotion=false MUST keep static non-pulsing geometry
    const stimScene = createBootedScene({ osReducedMotion: true });
    try {
      expect(stimScene.reducedMotion).toBe(false);
      expect(stimScene.reducedStimulus).toBe(true);

      const lockCalm = snapshotAtTimes(stimScene, (ctx) => stimScene.drawTargetLockReticle(ctx, entry));
      expect(lockCalm.t1).toEqual(lockCalm.t2);

      const hoverCalm = snapshotAtTimes(stimScene, (ctx) => stimScene.drawBackAllyHoverReticle(ctx, entry));
      expect(hoverCalm.t1).toEqual(hoverCalm.t2);

      const snipeCalm = snapshotAtTimes(stimScene, (ctx) => stimScene.drawBackSnipeIndicator(ctx, entry));
      expect(snipeCalm.t1).toEqual(snipeCalm.t2);

      const ringCalm = snapshotAtTimes(stimScene, (ctx) =>
        stimScene.drawEncounterFloorRing(ctx, 400, 320, 52, 'common', true),
      );
      expect(ringCalm.t1).toEqual(ringCalm.t2);

      // 3) Explore bursts (shrineBurst, trapBurst, tideSurgeBurst) use shortened calm duration (0.24s) & static rings under reducedStimulus
      const baseRun = stimScene.runState!;
      const pPos = baseRun.dungeon.playerPos;
      const shrineState: RunState = {
        ...baseRun,
        phase: 'explore',
        lastEvents: [{ type: 'shrine_claimed', shrineId: 's1', pos: pPos }],
      };
      stimScene.updatePresentationState({ type: 'interact' }, baseRun, shrineState, null);
      expect(stimScene.shrineBurst).not.toBeNull();
      expect(stimScene.shrineBurst!.durationSec).toBeLessThanOrEqual(0.25);

      const trapState: RunState = {
        ...baseRun,
        phase: 'explore',
        lastEvents: [
          {
            type: 'trap_triggered',
            trapId: 't1',
            kind: 'spike_plate',
            pos: pPos,
            actorUid: 'a0',
            damage: 6,
            chargeGained: 0,
            hostilityDelta: 0,
          },
          {
            type: 'corrode_tide_surge',
            pos: pPos,
            actorUid: 'a0',
            damage: 4,
            floorTurn: 3,
          },
        ],
      };
      stimScene.triggerFeedbackForStep(trapState, stimScene.currentVm, null);
      expect(stimScene.trapBurst).not.toBeNull();
      expect(stimScene.trapBurst!.durationSec).toBeLessThanOrEqual(0.25);
      expect(stimScene.tideSurgeBurst).not.toBeNull();
      expect(stimScene.tideSurgeBurst!.durationSec).toBeLessThanOrEqual(0.25);

      // Rendering explore stage with bursts at elapsedSec=0.02 vs elapsedSec=0.18 produces IDENTICAL burst ring geometry under reducedStimulus
      const renderBurstArcs = (elapsed: number): readonly RecordedCanvasOp[] => {
        stimScene.shrineBurst = { x: pPos.x, y: pPos.y, elapsedSec: elapsed, durationSec: 0.24 };
        stimScene.trapBurst = { x: pPos.x, y: pPos.y, kind: 'spike_plate', elapsedSec: elapsed, durationSec: 0.24 };
        stimScene.tideSurgeBurst = { x: pPos.x, y: pPos.y, elapsedSec: elapsed, durationSec: 0.24 };
        stimScene.elapsedSec = 0.5;
        const r = createCanvasRecorder();
        stimScene.renderExploreStage(r.ctx, stimScene.currentVm, VIEWPORT.width, VIEWPORT.height);
        expect(r.saveDepth()).toBe(0);
        expect(r.nonFinite).toEqual([]);
        return r.ops.filter((op) => op.kind === 'arc');
      };
      expect(renderBurstArcs(0.02)).toEqual(renderBurstArcs(0.18));
    } finally {
      stimScene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 7. [P1-1] Failed Pact + Slower Enraged Counter-Attack Ordering & Audio Horizon Clamp
  // ---------------------------------------------------------------------------
  it('[P1-1] delays enraged enemy counter-attacks past bind_fail_rage, schedules lethal unit_fainted >= enemyHitDelayMs + 35, and clamps multi-hit audioDelaySec <= 0.85', () => {
    const scene = createBootedScene();
    try {
      const runBase = createRun(101, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      const defeatSpy = vi.spyOn(scene.vfx, 'triggerUnitDefeat');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const battleAudioSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const cueSpy = vi.spyOn(scene.audio, 'playCue');

      // Full motion: bind_attempt -> bind_fail_rage (440ms) -> 6 enraged enemy light hits -> ally unit_fainted
      const enragedMultiHits: BattleEventView[] = Array.from({ length: 6 }, (_, idx) => ({
        id: `rage_hit_${idx}`,
        kind: 'hit' as const,
        sourceId: 'f0',
        targetId: 'a0',
        value: 10,
        effectiveness: 'neutral' as const,
        label: '10',
      }));
      const failRageBattle = makeBattleView({
        recentEvents: [
          {
            id: 'p1_ba',
            kind: 'bind_attempt',
            sourceId: null,
            targetId: 'f0',
            value: 30,
            effectiveness: null,
            label: '结契',
          },
          {
            id: 'p1_bf',
            kind: 'bind_fail_rage',
            sourceId: null,
            targetId: null,
            value: 30,
            effectiveness: null,
            label: '结契失败 · 激怒',
          },
          ...enragedMultiHits,
        ],
      });
      const failRageState: RunState = {
        ...runBase,
        phase: 'battle',
        lastEvents: [{ type: 'unit_fainted', uid: 'a0', side: 'player' }],
      };

      scene.triggerFeedbackForStep(
        failRageState,
        { ...scene.currentVm, phase: 'battle', battle: failRageBattle },
        failRageBattle,
      );

      const bindFailCall = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_fail_rage');
      const bindFailDelayMs = bindFailCall?.[1]?.delayMs ?? 0;
      expect(bindFailDelayMs).toBe(440);

      const hitCalls = vfxTriggerSpy.mock.calls.filter(([ev]) => ev.kind === 'hit');
      expect(hitCalls).toHaveLength(6);
      for (const hitCall of hitCalls) {
        const hitDelayMs = hitCall[1]?.delayMs ?? 0;
        expect(hitDelayMs).toBeGreaterThan(bindFailDelayMs);
        expect(hitDelayMs).toBeGreaterThanOrEqual(600);
      }
      const enemyHitDelayMs = hitCalls[0]?.[1]?.delayMs ?? 0;

      const allyDefeatCall = defeatSpy.mock.calls.find(([uid]) => uid === 'a0');
      expect(allyDefeatCall).toBeDefined();
      const defeatDelayMs = allyDefeatCall?.[2] ?? 0;
      expect(defeatDelayMs).toBeGreaterThanOrEqual(enemyHitDelayMs + 35);
      expect(defeatDelayMs).toBeLessThanOrEqual(800);

      // Elemental multi-hit burst keeps exact beat alignment (0.60s, zero 55ms * idx desync) [P1-4.2],
      // while all scheduled delays strictly stay <= 0.85s
      expect(elemSfxSpy).toHaveBeenCalledTimes(6);
      for (const [params] of elemSfxSpy.mock.calls) {
        expect(params.delaySec).toBeCloseTo(0.6, 4);
        expect(params.delaySec!).toBeLessThanOrEqual(0.85);
      }
      for (const call of battleAudioSpy.mock.calls) {
        const delaySec = call[2];
        if (delaySec !== undefined) {
          expect(delaySec).toBeLessThanOrEqual(0.85);
        }
      }

      // Non-elemental hit-light burst (echo_discharge idx 5 raw = 0.60 + 0.275 = 0.875) MUST clamp to <= 0.85s
      battleAudioSpy.mockClear();
      const nonElemBurstBattle = makeBattleView({
        recentEvents: [
          {
            id: 'p1_ne_ba',
            kind: 'bind_attempt',
            sourceId: null,
            targetId: 'f0',
            value: 30,
            effectiveness: null,
            label: '结契',
          },
          {
            id: 'p1_ne_bf',
            kind: 'bind_fail_rage',
            sourceId: null,
            targetId: null,
            value: 30,
            effectiveness: null,
            label: '结契失败 · 激怒',
          },
          ...Array.from({ length: 6 }, (_, idx) => ({
            id: `p1_ne_echo_${idx}`,
            kind: 'echo_discharge' as const,
            sourceId: 'f0',
            targetId: 'a0',
            value: 10,
            effectiveness: null,
            label: '10',
          })),
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nonElemBurstBattle },
        nonElemBurstBattle,
      );
      const nonElemEchoAudioCalls = battleAudioSpy.mock.calls.filter(
        ([ev]) => ev.kind === 'echo_discharge',
      );
      expect(nonElemEchoAudioCalls).toHaveLength(6);
      expect(nonElemEchoAudioCalls[5]?.[2]).toBeCloseTo(0.85, 4);
      for (const call of nonElemEchoAudioCalls) {
        expect(call[2] ?? 0).toBeLessThanOrEqual(0.85);
      }
      const defeatCueCall = cueSpy.mock.calls.find(([cue]) => cue === 'unit-defeat');
      const defeatAudioDelay = (defeatCueCall?.[1] as { delaySec?: number } | undefined)?.delaySec ?? 0;
      expect(defeatAudioDelay).toBeGreaterThanOrEqual((enemyHitDelayMs + 35) / 1000);
      expect(defeatAudioDelay).toBeLessThanOrEqual(0.85);

      // Reduced motion: bind_fail_rage at 160ms, enraged hit >= 260ms, unit_fainted >= enemyHitDelayMs + 35
      scene.reducedMotion = true;
      scene.reducedStimulus = true;
      vfxTriggerSpy.mockClear();
      defeatSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      cueSpy.mockClear();

      const reducedBattle = makeBattleView({
        recentEvents: [
          {
            id: 'p1r_ba',
            kind: 'bind_attempt',
            sourceId: null,
            targetId: 'f0',
            value: 30,
            effectiveness: null,
            label: '结契',
          },
          {
            id: 'p1r_bf',
            kind: 'bind_fail_rage',
            sourceId: null,
            targetId: null,
            value: 30,
            effectiveness: null,
            label: '结契失败 · 激怒',
          },
          {
            id: 'p1r_hit',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 18,
            effectiveness: 'neutral',
            label: '18',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        failRageState,
        { ...scene.currentVm, phase: 'battle', battle: reducedBattle },
        reducedBattle,
      );

      const reducedFailDelay = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_fail_rage')?.[1]?.delayMs ?? 0;
      const reducedHitDelay = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'hit')?.[1]?.delayMs ?? 0;
      const reducedDefeatDelay = defeatSpy.mock.calls.find(([uid]) => uid === 'a0')?.[2] ?? 0;
      expect(reducedFailDelay).toBe(160);
      expect(reducedHitDelay).toBeGreaterThan(reducedFailDelay);
      expect(reducedHitDelay).toBeGreaterThanOrEqual(260);
      expect(reducedDefeatDelay).toBeGreaterThanOrEqual(reducedHitDelay + 35);
      for (const [params] of elemSfxSpy.mock.calls) {
        if (params.delaySec !== undefined) {
          expect(params.delaySec).toBeLessThanOrEqual(0.85);
        }
      }
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 8. [P1-2] Multi-Beat attempt_pact (exchangeBeat >= 1) Lockstep & Zero Ghost Pop-Back
  // ---------------------------------------------------------------------------
  it('[P1-2] locks bind_attempt at 0ms and bind_success at 440ms (160ms reduced) even when exchangeBeat >= 1, keeping audio <= 0.85s with zero ghost pop-back', () => {
    const scene = createBootedScene();
    try {
      const runBase = createRun(102, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const battleAudioSpy = vi.spyOn(scene.audio, 'playBattleEvent');

      const prevBattle = makeBattleView();
      const prevBattleState: RunState = { ...runBase, phase: 'battle' };
      // 3 alternating fast foe attacks drive exchangeBeat to 2 (baseMotionDelayMs = 400ms) before pact
      const postPactState: RunState = {
        ...runBase,
        tick: 12,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'f0',
            targetUid: 'a0',
            skillId: 'basic_strike',
            damage: 8,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: 'f1',
            targetUid: 'a0',
            skillId: 'basic_strike',
            damage: 9,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: 'f0',
            targetUid: 'a0',
            skillId: 'basic_strike',
            damage: 7,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'pact_attempted',
            speciesId: 'ember_candle',
            targetUid: 'f1',
            chanceBp: 7600,
          },
          {
            type: 'pact_resolved',
            speciesId: 'ember_candle',
            succeeded: true,
            chanceBp: 7600,
            enraged: false,
          },
        ],
      };

      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 1 },
        prevBattleState,
        postPactState,
        prevBattle,
      );
      expect(scene.boundOutroConvergeRemainingSec).toBeCloseTo(0.44, 4);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(1.18, 4);

      scene.triggerFeedbackForStep(
        postPactState,
        { ...scene.currentVm, phase: 'explore', battle: null },
        prevBattle,
      );

      const bindAttemptVfx = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_attempt');
      const bindSuccessVfx = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success');
      expect(bindAttemptVfx?.[1]?.delayMs).toBeUndefined();
      expect(bindSuccessVfx?.[1]?.delayMs).toBe(440);

      const bindAttemptAudio = battleAudioSpy.mock.calls.find(([ev]) => ev.kind === 'bind_attempt');
      const bindSuccessAudio = battleAudioSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success');
      expect(bindAttemptAudio?.[2]).toBeUndefined();
      expect(bindSuccessAudio?.[2]).toBeCloseTo(0.44, 4);

      for (const call of battleAudioSpy.mock.calls) {
        if (call[2] !== undefined) expect(call[2]).toBeLessThanOrEqual(0.85);
      }
      for (const [params] of elemSfxSpy.mock.calls) {
        if (params.delaySec !== undefined) expect(params.delaySec).toBeLessThanOrEqual(0.85);
      }

      // Lockstep anti-ghost-pop-back check:
      // At t = 500ms (just past 440ms converge), bind_dissolve MUST already be running (alpha < 0.99),
      // never vanished early waiting for an 800ms delayed bind_success.
      for (let i = 0; i < 10; i += 1) {
        scene.update(1000 + i * 50, 50);
      }
      expect(scene.boundOutroConvergeRemainingSec).toBe(0);
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0);
      expect(scene.vfx.getUnitTransform('f1').alpha).toBeLessThan(0.99);

      // Advance past dissolve completion (t = 950ms, still inside 1.18s outro): f1 stays cleanly hidden (zero pop-back)
      for (let i = 0; i < 9; i += 1) {
        scene.update(1500 + i * 50, 50);
      }
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0);
      drawOrderLog.length = 0;
      const recPostDissolve = createCanvasRecorder();
      scene.renderBattleStage(recPostDissolve.ctx, scene.battleOutroView!, VIEWPORT.width, VIEWPORT.height, true);
      expect(drawOrderLog).not.toContain('creature:ember_candle');

      // Reduced motion with exchangeBeat >= 1: bind_attempt=0ms, bind_success=160ms matching boundOutroConvergeRemainingSec=0.16s
      scene.reducedMotion = true;
      scene.reducedStimulus = true;
      vfxTriggerSpy.mockClear();
      battleAudioSpy.mockClear();
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 1 },
        prevBattleState,
        postPactState,
        prevBattle,
      );
      expect(scene.boundOutroConvergeRemainingSec).toBeCloseTo(0.16, 4);
      scene.triggerFeedbackForStep(
        postPactState,
        { ...scene.currentVm, phase: 'explore', battle: null },
        prevBattle,
      );
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_attempt')?.[1]?.delayMs).toBeUndefined();
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success')?.[1]?.delayMs).toBe(160);
      expect(battleAudioSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success')?.[2]).toBeCloseTo(0.16, 4);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 9. [P1-3] Guard boundOutroConvergeRemainingSec When bind_attempt Is Absent
  // ---------------------------------------------------------------------------
  it('[P1-3] sets boundOutroConvergeRemainingSec to 0 and hides back-foe mini plate & status auras immediately when pactSucceeded has no preceding bind_attempt', () => {
    const scene = createBootedScene();
    try {
      const runBase = createRun(103, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const prevBattle = makeBattleView({
        binding: {
          targetInstanceId: 'f1',
          targetSpeciesId: 'ember_candle',
          targetName: '残烛兽',
          chancePct: 80,
          breakdown: {
            basePct: 50,
            weaknessBonusPct: 30,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 0,
          },
          bondConditionLabel: null,
          conditionMet: false,
        },
      });
      const prevBattleState: RunState = { ...runBase, phase: 'battle' };
      const postReplacePactState: RunState = {
        ...runBase,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: 'ember_candle',
            succeeded: true,
            chanceBp: 8000,
            enraged: false,
          },
        ],
      };

      // Full motion: no bind_attempt -> convergeSec === 0, proportional outro === 0.82s
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 1 },
        prevBattleState,
        postReplacePactState,
        prevBattle,
      );
      expect(scene.boundOutroUnitIds.has('f1')).toBe(true);
      expect(scene.boundOutroConvergeRemainingSec).toBe(0);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.82, 4);

      // Back-foe mini plate hides immediately on first outro frame
      const backPlateSpy = vi.spyOn(scene, 'drawBackFoeMiniPlate');
      const rec = createCanvasRecorder();
      drawOrderLog.length = 0;
      scene.renderBattleStage(rec.ctx, scene.battleOutroView!, VIEWPORT.width, VIEWPORT.height, true);
      expect(backPlateSpy).not.toHaveBeenCalled();
      expect(drawOrderLog).not.toContain('creature:ember_candle');

      // Status auras for bound target also hide immediately even mid-dissolve (alpha < 0.99)
      const backFoe = prevBattle.foes[1]!;
      vi.spyOn(scene.vfx, 'getUnitTransformInto').mockImplementation((_id, out) => {
        out.offsetX = 0;
        out.offsetY = 0;
        out.scaleX = 0.8;
        out.scaleY = 0.8;
        out.hitFlash = 0;
        out.alpha = 0.65;
        out.isFainting = false;
        return out;
      });
      recordedStatusAuraCalls.length = 0;
      scene.drawBattleUnitWithPedestal(
        rec.ctx,
        {
          unit: backFoe,
          slotIndex: 1,
          pos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          size: 96,
          isFront: false,
        },
        null,
      );
      expect(recordedStatusAuraCalls).toHaveLength(0);

      // Proportional outro under reducedStimulus (0.64s) and reducedMotion (0.46s)
      scene.reducedMotion = false;
      scene.reducedStimulus = true;
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 1 },
        prevBattleState,
        postReplacePactState,
        prevBattle,
      );
      expect(scene.boundOutroConvergeRemainingSec).toBe(0);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.64, 4);

      scene.reducedMotion = true;
      scene.reducedStimulus = true;
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 1 },
        prevBattleState,
        postReplacePactState,
        prevBattle,
      );
      expect(scene.boundOutroConvergeRemainingSec).toBe(0);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.46, 4);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 10. [P1-4] Preserve Active Explore-Stage level_up VFX Across Explore Steps
  // ---------------------------------------------------------------------------
  it('[P1-4] preserves active floor_descended level_up VFX across subsequent explore move/wait steps while still clearing VFX when exiting battle or interrupting outro', () => {
    const scene = createBootedScene();
    try {
      const baseExplore = scene.runState!;
      const descendedState: RunState = {
        ...baseExplore,
        floor: 2,
        lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
      };

      scene.updatePresentationState({ type: 'interact' }, baseExplore, descendedState, null);
      scene.triggerFeedbackForStep(descendedState, scene.currentVm, null);
      const countAfterDescend = scene.vfx.getActiveEffectCount();
      expect(countAfterDescend).toBeGreaterThan(0);

      // Subsequent explore -> explore step MUST NOT wipe active level_up VFX
      const afterWaitState: RunState = {
        ...descendedState,
        tick: descendedState.tick + 1,
        lastEvents: [],
      };
      scene.updatePresentationState({ type: 'wait' }, descendedState, afterWaitState, null);
      expect(scene.vfx.getActiveEffectCount()).toBe(countAfterDescend);

      // Real dispatch({ type: 'wait' }) in explore phase also preserves active level_up VFX
      scene.dispatch({ type: 'wait' });
      expect(scene.vfx.getActiveEffectCount()).toBeGreaterThan(0);

      // Safety invariant: exiting battle (e.g. flee) STILL clears VFX
      const prevBattleState: RunState = { ...afterWaitState, phase: 'battle' };
      const fledExploreState: RunState = {
        ...afterWaitState,
        phase: 'explore',
        battle: null,
        lastEvents: [{ type: 'fled', succeeded: true, hostilityDelta: 0 }],
      };
      scene.updatePresentationState(
        { type: 'flee' },
        prevBattleState,
        fledExploreState,
        makeBattleView(),
      );
      expect(scene.vfx.getActiveEffectCount()).toBe(0);

      // Safety invariant: interrupting an active battle outro STILL clears VFX
      scene.vfx.triggerLevelUp(3, { x: 640, y: 360 });
      scene.battleOutroView = makeBattleView();
      scene.battleOutroRemainingSec = 0.5;
      scene.updatePresentationState({ type: 'wait' }, fledExploreState, afterWaitState, null);
      expect(scene.battleOutroView).toBeNull();
      expect(scene.vfx.getActiveEffectCount()).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 11. [P2-1 & P2-2] Scratch Status-Aura Ref Release & Calm Pulse Gating on Remaining 5 Sites
  // ---------------------------------------------------------------------------
  it('[P2-1 & P2-2] immediately clears SCRATCH_STATUS_AURA_* object refs in finally and gates sanctuary/vault/trap/boss pulses on reducedStimulus', () => {
    const stimScene = createBootedScene({ osReducedMotion: true });
    const fullScene = createBootedScene({ osReducedMotion: false });
    try {
      expect(stimScene.reducedMotion).toBe(false);
      expect(stimScene.reducedStimulus).toBe(true);
      expect(fullScene.reducedMotion).toBe(false);
      expect(fullScene.reducedStimulus).toBe(false);

      // [P2-1] SCRATCH_STATUS_AURA_UNDERLAY & OVERLAY release statuses & clanTelemetry immediately in finally
      const unit = makeUnit({ instanceId: 'aura_ref_check', side: 'foe', hp: 80 });
      capturedStatusAuraInputs.length = 0;
      const auraRec = createCanvasRecorder();
      stimScene.drawBattleUnitWithPedestal(
        auraRec.ctx,
        {
          unit,
          slotIndex: 0,
          pos: BATTLE_STAGE_SLOTS.foeFront,
          size: 128,
          isFront: true,
        },
        null,
      );
      expect(capturedStatusAuraInputs).toHaveLength(2);
      for (const scratchRef of capturedStatusAuraInputs) {
        expect(scratchRef.statuses).toBeUndefined();
        expect(scratchRef.clanTelemetry).toBeUndefined();
      }

      // [P2-2a] Sanctuary, Vault, and Trap landmarks freeze pulse under reducedStimulus=true (reducedMotion=false)
      const baseDungeon = stimScene.runState!.dungeon;
      const landmarkPos = { x: 1, y: 1 };
      const visIdx = landmarkPos.y * baseDungeon.width + landmarkPos.x;
      const visible = [...baseDungeon.visible];
      const explored = [...baseDungeon.explored];
      visible[visIdx] = true;
      explored[visIdx] = true;
      const testDungeon: DungeonFloor = {
        ...baseDungeon,
        visible,
        explored,
        sanctuaries: [{ id: 'sanc_1', pos: landmarkPos, used: false }],
        vaults: [{ id: 'vault_1', pos: landmarkPos, opened: false, alertRadius: 3 }],
        traps: [{ id: 'trap_1', kind: 'ember_vent', pos: landmarkPos, triggered: false, disarmed: false, visible: true }],
      };
      const metrics = { tileSize: 48, originX: 100, originY: 100 };

      const snapLandmark = (
        scene: SceneInternals,
        fn: (ctx: CanvasRenderingContext2D, t: number) => void,
      ): { readonly t1: readonly RecordedCanvasOp[]; readonly t2: readonly RecordedCanvasOp[] } => {
        const r1 = createCanvasRecorder();
        fn(r1.ctx, 0.08);
        const r2 = createCanvasRecorder();
        fn(r2.ctx, 0.53);
        return { t1: r1.ops, t2: r2.ops };
      };

      // Non-vacuous: full motion pulses across animTime
      const fullSanc = snapLandmark(fullScene, (ctx, t) => fullScene.drawSanctuaryHearths(ctx, testDungeon, metrics, t));
      const fullVault = snapLandmark(fullScene, (ctx, t) => fullScene.drawVaultLandmark(ctx, testDungeon, metrics, t));
      const fullTrap = snapLandmark(fullScene, (ctx, t) => fullScene.drawTrapLandmark(ctx, testDungeon, metrics, t));
      expect(fullSanc.t1).not.toEqual(fullSanc.t2);
      expect(fullVault.t1).not.toEqual(fullVault.t2);
      expect(fullTrap.t1).not.toEqual(fullTrap.t2);

      // Calm (reducedStimulus=true, reducedMotion=false): zero pulsing across animTime
      const stimSanc = snapLandmark(stimScene, (ctx, t) => stimScene.drawSanctuaryHearths(ctx, testDungeon, metrics, t));
      const stimVault = snapLandmark(stimScene, (ctx, t) => stimScene.drawVaultLandmark(ctx, testDungeon, metrics, t));
      const stimTrap = snapLandmark(stimScene, (ctx, t) => stimScene.drawTrapLandmark(ctx, testDungeon, metrics, t));
      expect(stimSanc.t1).toEqual(stimSanc.t2);
      expect(stimVault.t1).toEqual(stimVault.t2);
      expect(stimTrap.t1).toEqual(stimTrap.t2);

      // [P2-2b] drawBossHudBar & drawBossEntranceWarning receive calm=true under reducedStimulus=true (reducedMotion=false)
      const bossBattle = makeBattleView({
        isBoss: true,
        bossStage: {
          archetypeId: 'f3_abyss',
          bossName: '渊蚀兽',
          bossTitle: '渊蚀守坛',
          clan: 'corrode',
          element: 'water',
          hp: 96,
          maxHp: 140,
          shield: 20,
          phase: 1,
          maxPhases: 2,
          phaseTitle: '渊潮凝盾',
          phaseThresholdsBp: [5000],
          weakness: 1,
          enrageStacks: 0,
          effectiveHostility: 10,
          charge: {
            ultimateId: 'abyss_deluge',
            ultimateName: '渊潮覆坛',
            element: 'water',
            remainingTurns: 1,
            interruptLabel: '打断：击破护盾',
            targetSummary: '全阵',
            estimatedPower: 26,
          },
          intentSummary: null,
        },
      });
      recordedBossReducedFlags.length = 0;
      const stageRec = createCanvasRecorder();
      stimScene.stageCtx = stageRec.ctx;
      stimScene.stageTexture = { refresh: () => {} };
      stimScene.currentVm = { ...stimScene.currentVm, phase: 'battle', battle: bossBattle };
      vi.spyOn(stimScene.battleEntrance, 'getSnapshot').mockReturnValue({
        active: true,
        phase: 'arrive',
        mode: 'normal',
        bannerAlpha: 0.9,
        allySlideX: 0,
        allyBackSlideX: 0,
        foeSlideX: 0,
        foeBackSlideX: 0,
        unitAlpha: 1,
        plateOffsetY: 0,
        plateAlpha: 1,
        hudAlpha: 1,
        zoom: 1,
        focusWorldPos: { x: 1, y: 1 },
        enemyWorldPos: { x: 1, y: 1 },
        totalMs: 1000,
      });
      stimScene.redrawStage();
      expect(recordedBossReducedFlags.find((r) => r.fn === 'hud')?.reducedMotion).toBe(true);
      expect(recordedBossReducedFlags.find((r) => r.fn === 'entrance')?.reducedMotion).toBe(true);
    } finally {
      stimScene.dispose();
      fullScene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 12. [P1-1.1] Clear Explore-Stage level_up VFX on explore -> battle Entry
  // ---------------------------------------------------------------------------
  it('[P1-1.1] clears active explore-stage level_up VFX on explore -> battle transition BEFORE battleEntrance.start', () => {
    const scene = createBootedScene();
    try {
      const baseExplore = scene.runState!;
      // Trigger explore-stage floor_descended level_up VFX
      scene.vfx.triggerLevelUp(3, { x: 640, y: 360 });
      expect(scene.vfx.getActiveEffectCount()).toBeGreaterThan(0);

      const callOrder: string[] = [];
      const origClear = scene.vfx.clear.bind(scene.vfx);
      vi.spyOn(scene.vfx, 'clear').mockImplementation((releaseCaches?: boolean) => {
        callOrder.push('vfx.clear');
        origClear(releaseCaches);
      });
      const origStart = scene.battleEntrance.start.bind(scene.battleEntrance);
      vi.spyOn(scene.battleEntrance, 'start').mockImplementation((opts: unknown) => {
        callOrder.push('battleEntrance.start');
        origStart(opts);
      });

      const nextBattleState: RunState = {
        ...baseExplore,
        tick: baseExplore.tick + 1,
        phase: 'battle',
        battle: {
          encounterId: baseExplore.dungeon.encounters[0]?.id ?? 'enc_1',
          turn: 1,
          awaitingAction: 'player',
          enemies: [baseExplore.party.members[0]!],
          enemyIntents: [],
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          skillCooldowns: {},
          pactTargetUid: baseExplore.party.members[0]!.uid,
          pactAttempts: 0,
          maxPactAttempts: 2,
          enemyEnrageStacks: 0,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 5000,
            breakdown: { baseBp: 5000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
            bondCondition: null,
            conditionMet: true,
          },
          isBoss: false,
        },
        lastEvents: [],
      };

      scene.updatePresentationState({ type: 'move', dir: 'right' }, baseExplore, nextBattleState, null);

      expect(scene.vfx.getActiveEffectCount()).toBe(0);
      expect(scene.vfx.getActiveParticleCount()).toBe(0);
      expect(callOrder).toEqual(['vfx.clear', 'battleEntrance.start']);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 13. [P1-1.2] Boss HUD Bar Ordering Above/Below Overlay VFX & No Orphan Front-Foe Ribbon
  // ---------------------------------------------------------------------------
  it('[P1-1.2] suppresses orphan front-foe clan telemetry ribbon when showBossHudBar is active, restores it for promoted living adds, and draws drawBossHudBar BEFORE vfx.draw(overlay)', () => {
    const scene = createBootedScene();
    try {
      const bossUnit = makeUnit({
        instanceId: 'boss_f0',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 96,
        maxHp: 140,
      });
      const addUnit = makeUnit({
        instanceId: 'add_f1',
        speciesId: 'corrode_moss',
        name: '腐苔兽',
        clan: 'corrode',
        element: 'wood',
        side: 'foe',
        row: 'back',
        isActive: false,
        isBoss: false,
        hp: 45,
        maxHp: 60,
      });
      const bossBattle = makeBattleView({
        isBoss: true,
        foes: [bossUnit, addUnit],
        bossStage: {
          archetypeId: 'f3_abyss',
          bossName: '渊蚀兽',
          bossTitle: '渊蚀守坛',
          clan: 'corrode',
          element: 'water',
          hp: 96,
          maxHp: 140,
          shield: 20,
          phase: 1,
          maxPhases: 2,
          phaseTitle: '渊潮凝盾',
          phaseThresholdsBp: [5000],
          weakness: 1,
          enrageStacks: 0,
          effectiveHostility: 10,
          charge: null,
          intentSummary: null,
        },
      });

      const ribbonSides: string[] = [];
      const origRibbon = scene.drawUnitClanTelemetryRibbon.bind(scene);
      vi.spyOn(scene, 'drawUnitClanTelemetryRibbon').mockImplementation((ctx, entry) => {
        ribbonSides.push(`${entry.unit.side}:${entry.unit.instanceId}`);
        origRibbon(ctx, entry);
      });

      const origVfxDraw = scene.vfx.draw.bind(scene.vfx);
      vi.spyOn(scene.vfx, 'draw').mockImplementation((ctx, w, h, layer) => {
        drawOrderLog.push(`vfx:${layer ?? 'all'}`);
        origVfxDraw(ctx, w, h, layer);
      });

      // 1) Active bossStage (showBossHudBar === true): front-ally ribbon renders, front-foe ribbon suppressed, drawBossHudBar BEFORE vfx:overlay
      drawOrderLog.length = 0;
      const recBoss = createCanvasRecorder();
      scene.renderBattleStage(recBoss.ctx, bossBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(recBoss.saveDepth()).toBe(0);
      expect(recBoss.nonFinite).toEqual([]);
      expect(ribbonSides).toEqual(['ally:a0']);
      const bossHudIdx = drawOrderLog.indexOf('boss-hud');
      const vfxOverlayIdx = drawOrderLog.indexOf('vfx:overlay');
      expect(bossHudIdx).toBeGreaterThan(-1);
      expect(vfxOverlayIdx).toBeGreaterThan(-1);
      expect(bossHudIdx).toBeLessThan(vfxOverlayIdx);

      // 2) Non-vacuous: Dead boss (bossStage.hp === 0) + promoted living add -> showBossHudBar === false -> front-foe ribbon DOES render
      ribbonSides.length = 0;
      drawOrderLog.length = 0;
      const promotedAddBattle = makeBattleView({
        isBoss: true,
        foes: [{ ...bossUnit, hp: 0, isActive: false }, { ...addUnit, row: 'front', isActive: true }],
        bossStage: { ...bossBattle.bossStage!, hp: 0, shield: 0 },
      });
      const recPromoted = createCanvasRecorder();
      scene.renderBattleStage(recPromoted.ctx, promotedAddBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(recPromoted.saveDepth()).toBe(0);
      expect(ribbonSides).toEqual(['ally:a0', 'foe:add_f1']);
      expect(drawOrderLog).not.toContain('boss-hud');
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 14. [P0-3.1] ±6px Combined Dual-Shake Clamp & OS reducedStimulus Wall-Bump / HP Trail Restraint
  // ---------------------------------------------------------------------------
  it('[P0-3.1] clamps combined vfx + bossStageDirector camera shake to [-6, 6] and suppresses playerWallBump & foeTrailHpByUid under reducedStimulus', () => {
    const fullScene = createBootedScene({ osReducedMotion: false });
    const stimScene = createBootedScene({ osReducedMotion: true });
    try {
      // 1) Combined dual-shake clamp in renderBattleStage (6+6 -> 6, -9+-4 -> -6)
      const battle = makeBattleView();
      vi.spyOn(fullScene.vfx, 'getCameraOffsetInto').mockImplementation((out) => {
        out.x = 6;
        out.y = -6;
        return out;
      });
      vi.spyOn(fullScene.bossStageDirector, 'getShakeOffset').mockReturnValue({ x: 6, y: -6 });
      const recMax = createCanvasRecorder();
      fullScene.renderBattleStage(recMax.ctx, battle, VIEWPORT.width, VIEWPORT.height, false);
      expect(recMax.saveDepth()).toBe(0);
      const firstTranslateMax = recMax.ops.find((op) => op.kind === 'translate');
      expect(firstTranslateMax?.args).toEqual([6, -6]);

      vi.spyOn(fullScene.vfx, 'getCameraOffsetInto').mockImplementation((out) => {
        out.x = -8;
        out.y = 7;
        return out;
      });
      vi.spyOn(fullScene.bossStageDirector, 'getShakeOffset').mockReturnValue({ x: -5, y: 6 });
      const recNeg = createCanvasRecorder();
      fullScene.renderBattleStage(recNeg.ctx, battle, VIEWPORT.width, VIEWPORT.height, false);
      const firstTranslateNeg = recNeg.ops.find((op) => op.kind === 'translate');
      expect(firstTranslateNeg?.args).toEqual([-6, 6]);

      // 2) Non-vacuous full motion: move_blocked creates playerWallBump & battle step seeds foeTrailHpByUid
      const fullBase = fullScene.runState!;
      const blockedFullState: RunState = {
        ...fullBase,
        phase: 'explore',
        lastEvents: [{ type: 'move_blocked', dir: 'right', pos: fullBase.dungeon.playerPos }],
      };
      fullScene.updatePresentationState({ type: 'move', dir: 'right' }, fullBase, blockedFullState, null);
      expect(fullScene.playerWallBump).not.toBeNull();

      const fullBattleState: RunState = {
        ...fullBase,
        phase: 'battle',
        battle: {
          encounterId: 'enc_trail',
          turn: 1,
          awaitingAction: 'player',
          enemies: [{ ...fullBase.party.members[0]!, uid: 'f0', hp: 50, maxHp: 100 }],
          enemyIntents: [],
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          skillCooldowns: {},
          pactTargetUid: 'f0',
          pactAttempts: 0,
          maxPactAttempts: 2,
          enemyEnrageStacks: 0,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 5000,
            breakdown: { baseBp: 5000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
            bondCondition: null,
            conditionMet: true,
          },
          isBoss: false,
        },
        lastEvents: [],
      };
      fullScene.updatePresentationState({ type: 'use_skill', skillIndex: 0 }, fullBattleState, fullBattleState, battle);
      expect(fullScene.foeTrailHpByUid.get('f0')).toBe(80);
      expect(fullScene.hasActiveFoeTrail).toBe(true);

      // 3) OS reducedStimulus=true (reducedMotion=false): suppresses playerWallBump & foeTrailHpByUid
      expect(stimScene.reducedMotion).toBe(false);
      expect(stimScene.reducedStimulus).toBe(true);
      const stimBase = stimScene.runState!;
      const blockedStimState: RunState = {
        ...stimBase,
        phase: 'explore',
        lastEvents: [{ type: 'move_blocked', dir: 'right', pos: stimBase.dungeon.playerPos }],
      };
      stimScene.updatePresentationState({ type: 'move', dir: 'right' }, stimBase, blockedStimState, null);
      expect(stimScene.playerWallBump).toBeNull();

      // Even if manually seeded, update() immediately clears playerWallBump under reducedStimulus
      stimScene.playerWallBump = { dx: 1, dy: 0, elapsedSec: 0.04, durationSec: 0.115 };
      stimScene.update(100, 16);
      expect(stimScene.playerWallBump).toBeNull();

      // Battle damage under reducedStimulus MUST NOT seed foeTrailHpByUid or set hasActiveFoeTrail
      stimScene.updatePresentationState({ type: 'use_skill', skillIndex: 0 }, fullBattleState, fullBattleState, battle);
      expect(stimScene.foeTrailHpByUid.size).toBe(0);
      expect(stimScene.hasActiveFoeTrail).toBe(false);

      // Even if manually seeded, drawEnemyStatusPlate renders zero trailing bar delta under reducedStimulus
      const foeHalfHp = makeUnit({ instanceId: 'f0', side: 'foe', hp: 40, maxHp: 100, shield: 0, clanTelemetry: undefined });
      stimScene.foeTrailHpByUid.set('f0', 95);
      const recNoTrail = createCanvasRecorder();
      stimScene.drawEnemyStatusPlate(recNoTrail.ctx, foeHalfHp, null, 0, 0, false);
      stimScene.foeTrailHpByUid.clear();
      const recClean = createCanvasRecorder();
      stimScene.drawEnemyStatusPlate(recClean.ctx, foeHalfHp, null, 0, 0, false);
      expect(recNoTrail.ops).toEqual(recClean.ops);
    } finally {
      fullScene.dispose();
      stimScene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 15. [P1-4.1] Zero Double-Trigger on boss_ultimate_unleashed Child Hits & Beat-Aligned Boss Cues
  // ---------------------------------------------------------------------------
  it('[P1-4.1] skips duplicate elemental SFX on boss_ultimate_unleashed child attack_resolved hits (preserving VFX) and beat-aligns boss_phase_changed, boss_charge_interrupted, boss_summoned, and boss_defeated cues', () => {
    const scene = createBootedScene();
    try {
      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const battleEvSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const cueSpy = vi.spyOn(scene.audio, 'playCue');

      const runBase = createRun(111, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // Part A: Beat 0 ally hit + Beat 1 boss ultimate (2 child attack_resolved hits + boss_ultimate_unleashed)
      const ultLastEvents: RunState['lastEvents'] = [
        {
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: 'f0',
          skillId: 'basic_strike',
          damage: 14,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a0',
          skillId: 'abyss_deluge',
          damage: 28,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a1',
          skillId: 'abyss_deluge',
          damage: 18,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'f0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 46,
          targetsHit: 2,
        },
      ];
      const ultBattle = makeBattleView({
        isBoss: true,
        recentEvents: [
          { id: 'sim_20_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'sim_20_1', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 28, effectiveness: 'neutral', label: '28' },
          { id: 'sim_20_2', kind: 'hit', sourceId: 'f0', targetId: 'a1', value: 18, effectiveness: 'neutral', label: '18' },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 20, phase: 'battle', lastEvents: ultLastEvents },
        { ...scene.currentVm, phase: 'battle', battle: ultBattle },
        ultBattle,
      );

      // VFX fires on all 3 hits (ally + 2 boss ultimate child hits)
      expect(vfxTriggerSpy).toHaveBeenCalledTimes(3);
      // Elemental SFX fires ONLY twice: ally beat-0 hit + single tier-'ultimate' boss_ultimate_unleashed at 0.2s
      expect(elemSfxSpy).toHaveBeenCalledTimes(2);
      expect(elemSfxSpy).toHaveBeenNthCalledWith(1, {
        element: 'metal',
        tier: 'light',
        relation: 'neutral',
        isCrit: false,
      });
      expect(elemSfxSpy).toHaveBeenNthCalledWith(2, {
        element: 'water',
        tier: 'ultimate',
        isAoe: true,
        delaySec: 0.2,
      });
      expect(battleEvSpy).not.toHaveBeenCalled();

      // Part B: Beat-1 delayed hit on boss ('f0') aligns boss_phase_changed, boss_charge_interrupted, boss_summoned, and boss_defeated
      cueSpy.mockClear();
      const delayedBossBattle = makeBattleView({
        isBoss: true,
        recentEvents: [
          // Beat 0: boss acts first
          { id: 'b0_foe', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
          // Beat 1 (motionDelayMs = 200): ally counter-hits boss -> lastHitDelayMsByUid['f0'] = 200
          { id: 'b1_ally', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 25, effectiveness: 'advantage', label: '25' },
        ],
      });
      const delayedBossState: RunState = {
        ...runBase,
        tick: 21,
        phase: 'battle',
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: 'f0',
            archetypeId: 'f3_abyss',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 18,
            spdDelta: 1,
          },
          {
            type: 'boss_charge_interrupted',
            bossUid: 'f0',
            ultimateId: 'abyss_deluge',
            reason: 'shield_break',
            selfDamage: 12,
            weaknessApplied: 1,
            vulnerableApplied: 1,
          },
          {
            type: 'boss_summoned',
            bossUid: 'f0',
            summonedUid: 'f1',
            speciesId: 'corrode_moss',
            row: 'back',
            scaleBp: 7200,
          },
          { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
          {
            type: 'boss_defeated',
            bossUid: 'f0',
            archetypeId: 'f3_abyss',
            floor: 3,
            finalPhase: 2,
            outcome: 'slain',
            partyHealAmount: 24,
            relicRewardGranted: false,
          },
        ],
      };
      scene.triggerFeedbackForStep(
        delayedBossState,
        { ...scene.currentVm, phase: 'battle', battle: delayedBossBattle },
        delayedBossBattle,
      );

      expect(cueSpy).toHaveBeenCalledWith('boss-gong', { delaySec: 0.2 });
      expect(cueSpy).toHaveBeenCalledWith('shield-break', { element: 'wood', delaySec: 0.2 });
      expect(cueSpy).toHaveBeenCalledWith('unit-swap', { element: 'wood', delaySec: 0.2 });
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime', { delaySec: 0.235 });
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 16. [P1-4.2] Zero 55ms * idx A/V Desync on Elemental hit-light Bursts
  // ---------------------------------------------------------------------------
  it('[P1-4.2] eliminates hitLightBatchIdx * 0.055 stagger on 4-hit elemental bursts while preserving stagger for non-elemental hit-light cues', () => {
    const scene = createBootedScene();
    try {
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const battleEvSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const runBase = createRun(112, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // Beat 0: 4-hit elemental burst from 'a0' (metal), followed by Beat 1: 4-hit elemental burst from 'f0' (wood)
      const burstBattle = makeBattleView({
        recentEvents: [
          ...Array.from({ length: 4 }, (_, i) => ({
            id: `el_b0_${i}`,
            kind: 'hit' as const,
            sourceId: 'a0',
            targetId: 'f0',
            value: 10,
            effectiveness: 'neutral' as const,
            label: '10',
          })),
          ...Array.from({ length: 4 }, (_, i) => ({
            id: `el_b1_${i}`,
            kind: 'hit' as const,
            sourceId: 'f0',
            targetId: 'a0',
            value: 10,
            effectiveness: 'neutral' as const,
            label: '10',
          })),
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: burstBattle },
        burstBattle,
      );

      expect(elemSfxSpy).toHaveBeenCalledTimes(8);
      for (let i = 0; i < 4; i += 1) {
        expect(elemSfxSpy.mock.calls[i]?.[0]?.delaySec).toBeUndefined();
      }
      for (let i = 4; i < 8; i += 1) {
        expect(elemSfxSpy.mock.calls[i]?.[0]?.delaySec).toBeCloseTo(0.2, 5);
      }

      // Non-elemental hit-light (echo_discharge) still gets 0, 0.055, 0.11 intra-beat stagger
      battleEvSpy.mockClear();
      const echoBattle = makeBattleView({
        recentEvents: Array.from({ length: 3 }, (_, i) => ({
          id: `echo_b0_${i}`,
          kind: 'echo_discharge' as const,
          sourceId: 'a0',
          targetId: 'f0',
          value: 8,
          effectiveness: null,
          label: '8',
        })),
      });
      scene.triggerFeedbackForStep(
        { ...runBase, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: echoBattle },
        echoBattle,
      );
      expect(battleEvSpy).toHaveBeenCalledTimes(3);
      expect(battleEvSpy.mock.calls[0]?.[2]).toBeUndefined();
      expect(battleEvSpy.mock.calls[1]?.[2]).toBeCloseTo(0.055, 5);
      expect(battleEvSpy.mock.calls[2]?.[2]).toBeCloseTo(0.11, 5);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 17. [P1-4.4] Per-(kind, exchangeBeat) weakness-add Dedupe Never Mutes corrode_tick
  // ---------------------------------------------------------------------------
  it('[P1-4.4] deduplicates weakness-add per (kind, exchangeBeat) so Beat 0 weakness_add never silences corrode_tick or Beat 1 weakness_add', () => {
    const scene = createBootedScene();
    try {
      const battleEvSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const runBase = createRun(113, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const dotBattle = makeBattleView({
        recentEvents: [
          { id: 'w0_a', kind: 'weakness_add', sourceId: 'a0', targetId: 'f0', value: 1, effectiveness: null, label: '虚弱+1' },
          { id: 'w0_dup', kind: 'weakness_add', sourceId: 'a0', targetId: 'f1', value: 1, effectiveness: null, label: '虚弱+1' },
          { id: 'c0_a', kind: 'corrode_tick', sourceId: null, targetId: 'f0', value: 6, effectiveness: null, label: '-6' },
          { id: 'c0_dup', kind: 'corrode_tick', sourceId: null, targetId: 'f1', value: 4, effectiveness: null, label: '-4' },
          // Advance exchangeBeat from 0 -> 1
          { id: 'b0_hit', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'b1_hit', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'w1_a', kind: 'weakness_add', sourceId: 'f0', targetId: 'a0', value: 1, effectiveness: null, label: '虚弱+1' },
          { id: 'c1_a', kind: 'corrode_tick', sourceId: null, targetId: 'a0', value: 5, effectiveness: null, label: '-5' },
        ],
      });

      scene.triggerFeedbackForStep(
        { ...runBase, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: dotBattle },
        dotBattle,
      );

      const playedIds = battleEvSpy.mock.calls.map(([ev]) => (ev as BattleEventView).id);
      expect(playedIds).toEqual(['w0_a', 'c0_a', 'w1_a', 'c1_a']);
      expect(battleEvSpy.mock.calls[0]?.[2]).toBeUndefined();
      expect(battleEvSpy.mock.calls[1]?.[2]).toBeUndefined();
      expect(battleEvSpy.mock.calls[2]?.[2]).toBeCloseTo(0.2, 5);
      expect(battleEvSpy.mock.calls[3]?.[2]).toBeCloseTo(0.2, 5);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 18. [P1-5.1] Reusable Scratch Containers in triggerFeedbackForStep + Zero-Alloc getEncounterVisualPos + Dead Cache Removal
  // ---------------------------------------------------------------------------
  it('[P1-5.1] reuses cleared scratch containers in triggerFeedbackForStep, keeps getEncounterVisualPos zero-alloc, and removes dead measureFontTextCached', () => {
    const scene = createBootedScene();
    try {
      // 1) getEncounterVisualPos interpolates identically and reuses the same scratch Point2D instance across calls
      scene.encounterGlides.set('enc_roam_1', {
        fromX: 2,
        fromY: 3,
        toX: 3,
        toY: 3,
        elapsedSec: 0.07,
        durationSec: 0.14,
        linear: true,
      });
      const p1 = scene.getEncounterVisualPos('enc_roam_1', { x: 3, y: 3 });
      expect(p1.x).toBeCloseTo(2.5, 5);
      expect(p1.y).toBeCloseTo(3, 5);

      scene.encounterGlides.get('enc_roam_1')!.elapsedSec = 0.105;
      const p2 = scene.getEncounterVisualPos('enc_roam_1', { x: 3, y: 3 });
      expect(p2.x).toBeCloseTo(2.75, 5);
      expect(p2).toBe(p1); // same reusable scratch Point2D object (0 per-frame allocations!)

      // 2) Static source guards: buildUnitMaps closure, spread array, and dead measureFontTextCached are eliminated
      const src = fs.readFileSync(
        path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
        'utf8',
      );
      expect(src).not.toContain('const buildUnitMaps');
      expect(src).not.toContain('[...prevMaps.elem, ...nextMaps.elem]');
      expect(src).not.toContain('measureFontTextCached');
      expect(src).not.toContain('fontTextWidthCacheByCtx');
      expect(src).toContain('this.clearFeedbackScratch()');
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 19. [P1-4.1-R2] boss_defeated (outcome === 'pacted') delays unlock-chime to bind_success
  // ---------------------------------------------------------------------------
  it('[P1-4.1-R2] aligns boss_defeated (outcome: pacted) unlock-chime with bind_success delay (0.44s full / 0.16s reduced)', () => {
    for (const reducedMotion of [false, true]) {
      const scene = createBootedScene();
      scene.reducedMotion = reducedMotion;
      try {
        const cueSpy = vi.spyOn(scene.audio, 'playCue');
        const battleEvSpy = vi.spyOn(scene.audio, 'playBattleEvent');
        const runBase = createRun(121, {
          starterParty: [{ speciesId: 'echo_eave' }],
          content: CONTENT_PACK,
        });
        const bossBattle = makeBattleView({
          foes: [
            makeUnit({
              instanceId: 'f0',
              speciesId: 'corrode_abyss',
              name: '渊蚀兽',
              element: 'water',
              clan: 'corrode',
              side: 'foe',
              row: 'front',
              hp: 0,
              maxHp: 140,
              shield: 0,
              spd: 12,
              isBoss: true,
              isActive: true,
              statuses: [],
            }),
          ],
          recentEvents: [
            {
              id: 'sim_30_0',
              kind: 'bind_attempt',
              sourceId: null,
              targetId: 'f0',
              value: null,
              effectiveness: null,
              label: '结契',
            },
            {
              id: 'sim_30_1',
              kind: 'bind_success',
              sourceId: null,
              targetId: null,
              value: null,
              effectiveness: null,
              label: '结契成功',
            },
          ],
        });

        const simEvents: SimEvent[] = [
          {
            type: 'pact_attempted',
            speciesId: 'corrode_abyss',
            targetUid: 'f0',
            chanceBp: 8000,
          },
          {
            type: 'pact_resolved',
            speciesId: 'corrode_abyss',
            succeeded: true,
            chanceBp: 8000,
            enraged: false,
          },
          {
            type: 'boss_defeated',
            bossUid: 'f0',
            archetypeId: 'f3_abyss',
            floor: 3,
            finalPhase: 2,
            outcome: 'pacted',
            partyHealAmount: 20,
            relicRewardGranted: true,
            relicId: 'relic_jade_peg',
          },
        ];

        scene.battleOutroView = bossBattle;
        scene.triggerFeedbackForStep(
          { ...runBase, phase: 'explore', lastEvents: simEvents },
          { ...scene.currentVm, phase: 'explore', battle: null },
          bossBattle,
        );

        const expectedDelay = reducedMotion ? 0.16 : 0.44;
        const bindSuccessCall = battleEvSpy.mock.calls.find(
          ([ev]) => (ev as BattleEventView).kind === 'bind_success',
        );
        expect(bindSuccessCall?.[2]).toBeCloseTo(expectedDelay, 5);

        const unlockCall = cueSpy.mock.calls.find(([cue]) => cue === 'unlock-chime');
        expect(unlockCall).toBeDefined();
        expect((unlockCall?.[1] as { delaySec?: number } | undefined)?.delaySec).toBeCloseTo(
          expectedDelay,
          5,
        );
      } finally {
        scene.dispose();
      }
    }
  });

  // ---------------------------------------------------------------------------
  // 20. [P1-4.1-R2 + P2-R2] boss_ultimate_unleashed post-failed-pact & pre-ult counter & reducedMotion audio alignment
  // ---------------------------------------------------------------------------
  it('[P1-4.1-R2] aligns post-failed-pact boss_ultimate_unleashed (0.60s full / 0.26s reduced audio), pre-ult counter override, and Beat-1 reducedMotion audio', () => {
    // (a) Full mode: failed pact -> boss ultimate child hit lands at 600ms; both visual & SFX must land at 600ms
    const fullScene = createBootedScene();
    fullScene.reducedMotion = false;
    try {
      const ultSfxSpy = vi.spyOn(fullScene.audio, 'playElementalCombatSfx');
      const ultVisSpy = vi.spyOn(fullScene.bossStageDirector, 'triggerUltimateUnleashed');
      const runBase = createRun(122, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const failedPactUltEvents: SimEvent[] = [
        {
          type: 'pact_attempted',
          speciesId: 'corrode_abyss',
          targetUid: 'f0',
          chanceBp: 4000,
        },
        {
          type: 'pact_resolved',
          speciesId: 'corrode_abyss',
          succeeded: false,
          chanceBp: 4000,
          enraged: true,
        },
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a0',
          skillId: 'abyss_deluge',
          damage: 32,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'f0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 32,
          targetsHit: 1,
        },
      ];
      const battleView = makeBattleView({
        recentEvents: [
          {
            id: 'sim_31_0',
            kind: 'bind_attempt',
            sourceId: null,
            targetId: 'f0',
            value: null,
            effectiveness: null,
            label: '结契',
          },
          {
            id: 'sim_31_1',
            kind: 'bind_fail_rage',
            sourceId: null,
            targetId: 'f0',
            value: 1,
            effectiveness: null,
            label: '结契失败',
          },
          {
            id: 'sim_31_2',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 32,
            effectiveness: 'neutral',
            label: '32',
          },
        ],
      });

      fullScene.triggerFeedbackForStep(
        { ...runBase, tick: 31, phase: 'battle', lastEvents: failedPactUltEvents },
        { ...fullScene.currentVm, phase: 'battle', battle: battleView },
        battleView,
      );

      expect(ultVisSpy).toHaveBeenCalledTimes(1);
      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBe(600);
      expect(ultSfxSpy).toHaveBeenCalledTimes(1);
      expect(ultSfxSpy.mock.calls[0]?.[0]?.tier).toBe('ultimate');
      expect(ultSfxSpy.mock.calls[0]?.[0]?.delaySec).toBeCloseTo(0.6, 5);
    } finally {
      fullScene.dispose();
    }

    // (b) Pre-ult Beat-0 boss passive hit before Beat-2 boss ultimate MUST NOT lock ult delay at 0ms
    const counterScene = createBootedScene();
    counterScene.reducedMotion = false;
    try {
      const ultSfxSpy = vi.spyOn(counterScene.audio, 'playElementalCombatSfx');
      const ultVisSpy = vi.spyOn(counterScene.bossStageDirector, 'triggerUltimateUnleashed');
      const runBase = createRun(123, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const simEvents: SimEvent[] = [
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a0',
          skillId: 'corrode_seep',
          damage: 5,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: 'f0',
          skillId: 'echo_bell',
          damage: 14,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a0',
          skillId: 'abyss_deluge',
          damage: 34,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'f0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 34,
          targetsHit: 1,
        },
      ];
      const battleView = makeBattleView({
        recentEvents: [
          { id: 'sim_32_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 5, effectiveness: 'neutral', label: '5' },
          { id: 'sim_32_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'sim_32_2', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 34, effectiveness: 'neutral', label: '34' },
        ],
      });

      counterScene.triggerFeedbackForStep(
        { ...runBase, tick: 32, phase: 'battle', lastEvents: simEvents },
        { ...counterScene.currentVm, phase: 'battle', battle: battleView },
        battleView,
      );

      expect(ultVisSpy).toHaveBeenCalledTimes(1);
      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBe(400);
      const ultSfxCall = ultSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate');
      expect(ultSfxCall?.[0]?.delaySec).toBeCloseTo(0.4, 5);
    } finally {
      counterScene.dispose();
    }

    // (c) reducedMotion: true -> Beat-1 ultimate banner stays 0ms (delayMs omitted), while SFX aligns to Beat-1 0.20s
    const rmScene = createBootedScene();
    rmScene.reducedMotion = true;
    try {
      const ultSfxSpy = vi.spyOn(rmScene.audio, 'playElementalCombatSfx');
      const ultVisSpy = vi.spyOn(rmScene.bossStageDirector, 'triggerUltimateUnleashed');
      const runBase = createRun(124, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const simEvents: SimEvent[] = [
        {
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: 'f0',
          skillId: 'echo_bell',
          damage: 14,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a0',
          skillId: 'abyss_deluge',
          damage: 34,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'f0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 34,
          targetsHit: 1,
        },
      ];
      const battleView = makeBattleView({
        recentEvents: [
          { id: 'sim_33_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'sim_33_1', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 34, effectiveness: 'neutral', label: '34' },
        ],
      });

      rmScene.triggerFeedbackForStep(
        { ...runBase, tick: 33, phase: 'battle', lastEvents: simEvents },
        { ...rmScene.currentVm, phase: 'battle', battle: battleView },
        battleView,
      );

      expect(ultVisSpy).toHaveBeenCalledTimes(1);
      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBeUndefined();
      // Only Beat-0 ally hit + Beat-1 ultimate SFX (child hit deduplicated!)
      expect(ultSfxSpy).toHaveBeenCalledTimes(2);
      const ultSfxCall = ultSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate');
      expect(ultSfxCall?.[0]?.delaySec).toBeCloseTo(0.2, 5);
    } finally {
      rmScene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 21. [P2-R2] boss_charge_started delays boss-gong to Beat 1+ maxStepMotionDelayMs
  // ---------------------------------------------------------------------------
  it('[P2-R2] delays boss_charge_started boss-gong to Beat 1+ combat motion delay (0.20s) instead of 0s', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const runBase = createRun(125, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const simEvents: SimEvent[] = [
        {
          type: 'boss_charge_started',
          bossUid: 'f0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          shieldGained: 24,
          interruptKinds: ['shield_break'],
        },
      ];
      const battleView = makeBattleView({
        recentEvents: [
          { id: 'b0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'b1', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 12, effectiveness: 'neutral', label: '12' },
        ],
      });

      scene.triggerFeedbackForStep(
        { ...runBase, phase: 'battle', lastEvents: simEvents },
        { ...scene.currentVm, phase: 'battle', battle: battleView },
        battleView,
      );

      const gongCall = cueSpy.mock.calls.find(([cue]) => cue === 'boss-gong');
      expect(gongCall).toBeDefined();
      expect((gongCall?.[1] as { delaySec?: number } | undefined)?.delaySec).toBeCloseTo(0.2, 5);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 22. [P1-2] OS prefers-reduced-motion: reduce (reducedMotion=false, reducedStimulus=true) freezes idle animTime & 24fps idle redraws
  // ---------------------------------------------------------------------------
  it('[P1-2] freezes getAnimTimeSec() at 0 and suppresses 24fps idle stage redraws under OS reducedStimulus while keeping spatial walk glides and normal battleEntrance active', () => {
    // (a) Default full mode (reducedMotion=false, reducedStimulus=false): advances animTime & performs idle redraws
    const fullScene = createBootedScene({ osReducedMotion: false });
    try {
      expect(fullScene.reducedMotion).toBe(false);
      expect(fullScene.reducedStimulus).toBe(false);
      fullScene.stageDirty = false;
      fullScene.frameAccumSec = 0;
      const fullRedrawSpy = vi.spyOn(fullScene, 'redrawStage');
      for (let i = 1; i <= 10; i += 1) {
        fullScene.update(i * 30, 30);
      }
      expect(fullScene.getAnimTimeSec()).toBeGreaterThan(0);
      expect(fullRedrawSpy).toHaveBeenCalled();
    } finally {
      fullScene.dispose();
    }

    // (b) OS prefers-reduced-motion: reduce (reducedMotion=false, reducedStimulus=true)
    const osScene = createBootedScene({ osReducedMotion: true });
    try {
      expect(osScene.reducedMotion).toBe(false);
      expect(osScene.reducedStimulus).toBe(true);
      osScene.stageDirty = false;
      osScene.frameAccumSec = 0;
      const osRedrawSpy = vi.spyOn(osScene, 'redrawStage');
      for (let i = 1; i <= 10; i += 1) {
        osScene.update(i * 30, 30);
      }
      // Sinusoidal idle time frozen at 0 and zero idle redraws when no active VFX or step glides
      expect(osScene.elapsedSec).toBeGreaterThan(0);
      expect(osScene.getAnimTimeSec()).toBe(0);
      expect(osRedrawSpy).not.toHaveBeenCalled();

      // Active spatial walk glide STILL redraws smoothly even under reducedStimulus
      osScene.playerGlideFrom = { x: 2, y: 2 };
      osScene.playerGlideTo = { x: 3, y: 2 };
      osScene.playerGlideElapsedSec = 0;
      osScene.playerGlideDurationSec = 0.14;
      osScene.frameAccumSec = 0;
      osScene.update(1000, 30);
      expect(osRedrawSpy).toHaveBeenCalled();

      // battleEntrance.start stays strictly on this.reducedMotion (NOT reducedStimulus)
      const src = fs.readFileSync(
        path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
        'utf8',
      );
      const startIdx = src.indexOf('this.battleEntrance.start({');
      expect(startIdx).toBeGreaterThan(-1);
      const startSlice = src.slice(startIdx, startIdx + 240);
      expect(startSlice).toContain('reducedMotion: this.reducedMotion,');
      expect(startSlice).not.toContain('reducedStimulus');
    } finally {
      osScene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 23. [P1-3] Delayed Boss stage visual ceremonies align to combat/bind beats with bounded zero-leak lifecycle cleanup
  // ---------------------------------------------------------------------------
  it('[P1-3] delays boss_phase_changed, boss_charge_interrupted, boss_summoned, and boss_defeated visual ceremonies to match audio/bind beats, runs Beat-0 synchronously, enforces bounded cap, and cleans up on battle lifecycle transitions', () => {
    const scene = createBootedScene();
    try {
      const runBase = createRun(131, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // (a) Beat-0 (delayMs === 0) fires synchronously immediately
      const phaseSpy = vi.spyOn(scene.bossStageDirector, 'triggerPhaseChange');
      const interruptSpy = vi.spyOn(scene.bossStageDirector, 'triggerChargeInterrupt');
      const summonSpy = vi.spyOn(scene.bossStageDirector, 'triggerSummonArrival');
      const defeatSpy = vi.spyOn(scene.bossStageDirector, 'triggerBossDefeated');

      const beat0Battle = makeBattleView({ isBoss: true, recentEvents: [] });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 40,
          phase: 'battle',
          lastEvents: [
            {
              type: 'boss_phase_changed',
              bossUid: 'f0',
              archetypeId: 'f3_abyss',
              fromPhase: 1,
              toPhase: 2,
              shieldGained: 18,
              spdDelta: 1,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: beat0Battle },
        beat0Battle,
      );
      expect(phaseSpy).toHaveBeenCalledTimes(1);
      expect(scene.bossStageDirector.isActive()).toBe(true);
      expect(scene.pendingBossCeremonies.length).toBe(0);

      // (b) Beat-1 delayed hit on boss ('f0', 200ms) -> phase/interrupt/summon fire at 200ms, boss_defeated (slain) fires at 235ms
      scene.bossStageDirector.reset();
      phaseSpy.mockClear();
      interruptSpy.mockClear();
      summonSpy.mockClear();
      defeatSpy.mockClear();

      const delayedBossBattle = makeBattleView({
        isBoss: true,
        recentEvents: [
          { id: 'd_b0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'd_b1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 28, effectiveness: 'advantage', label: '28' },
        ],
      });
      const delayedBossEvents: SimEvent[] = [
        {
          type: 'boss_phase_changed',
          bossUid: 'f0',
          archetypeId: 'f3_abyss',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 18,
          spdDelta: 1,
        },
        {
          type: 'boss_charge_interrupted',
          bossUid: 'f0',
          ultimateId: 'abyss_deluge',
          reason: 'shield_break',
          selfDamage: 12,
          weaknessApplied: 1,
          vulnerableApplied: 1,
        },
        {
          type: 'boss_summoned',
          bossUid: 'f0',
          summonedUid: 'f1',
          speciesId: 'corrode_moss',
          row: 'back',
          scaleBp: 7200,
        },
        { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
        {
          type: 'boss_defeated',
          bossUid: 'f0',
          archetypeId: 'f3_abyss',
          floor: 3,
          finalPhase: 2,
          outcome: 'slain',
          partyHealAmount: 24,
          relicRewardGranted: false,
        },
      ];
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 41, phase: 'battle', lastEvents: delayedBossEvents },
        { ...scene.currentVm, phase: 'battle', battle: delayedBossBattle },
        delayedBossBattle,
      );

      // At t = 0ms: none of the 4 delayed ceremonies have fired yet
      expect(phaseSpy).not.toHaveBeenCalled();
      expect(interruptSpy).not.toHaveBeenCalled();
      expect(summonSpy).not.toHaveBeenCalled();
      expect(defeatSpy).not.toHaveBeenCalled();
      expect(scene.bossStageDirector.isActive()).toBe(false);
      expect(scene.pendingBossCeremonies.length).toBe(4);

      // Advance 150ms (3x50ms): still queued; update() keeps redrawing on static victory phase too
      scene.currentVm = { ...scene.currentVm, phase: 'victory', battle: null };
      scene.stageDirty = false;
      scene.frameAccumSec = 0;
      const redrawSpy = vi.spyOn(scene, 'redrawStage');
      scene.update(1050, 50);
      scene.update(1100, 50);
      scene.update(1150, 50);
      expect(redrawSpy).toHaveBeenCalled();
      expect(phaseSpy).not.toHaveBeenCalled();
      expect(interruptSpy).not.toHaveBeenCalled();
      expect(summonSpy).not.toHaveBeenCalled();
      expect(defeatSpy).not.toHaveBeenCalled();

      // Advance +50ms -> t = 200ms: phase, interrupt, summon fire; boss_defeated (235ms) waits 35ms more
      scene.update(1200, 50);
      expect(phaseSpy).toHaveBeenCalledTimes(1);
      expect(interruptSpy).toHaveBeenCalledTimes(1);
      expect(summonSpy).toHaveBeenCalledTimes(1);
      expect(defeatSpy).not.toHaveBeenCalled();
      expect(scene.pendingBossCeremonies.length).toBe(1);

      // Advance +50ms -> t = 250ms: boss_defeated fires cleanly
      scene.update(1250, 50);
      expect(defeatSpy).toHaveBeenCalledTimes(1);
      expect(scene.pendingBossCeremonies.length).toBe(0);
      expect(scene.bossStageDirector.isActive()).toBe(true);
      redrawSpy.mockRestore();

      // (c) Pacted boss_defeated during 1.18s battle outro: fires at 440ms (NOT wiped prematurely before outro expires)
      scene.bossStageDirector.reset();
      defeatSpy.mockClear();
      const pactBattle = makeBattleView({
        isBoss: true,
        recentEvents: [
          { id: 'p_0', kind: 'bind_attempt', sourceId: null, targetId: 'f0', value: null, effectiveness: null, label: '结契' },
          { id: 'p_1', kind: 'bind_success', sourceId: null, targetId: null, value: null, effectiveness: null, label: '结契成功' },
        ],
      });
      const pactEvents: SimEvent[] = [
        { type: 'pact_attempted', speciesId: 'corrode_abyss', targetUid: 'f0', chanceBp: 8000 },
        { type: 'pact_resolved', speciesId: 'corrode_abyss', succeeded: true, chanceBp: 8000, enraged: false },
        {
          type: 'boss_defeated',
          bossUid: 'f0',
          archetypeId: 'f3_abyss',
          floor: 3,
          finalPhase: 2,
          outcome: 'pacted',
          partyHealAmount: 20,
          relicRewardGranted: false,
        },
      ];
      const prevBattleRun: RunState = { ...runBase, tick: 42, phase: 'battle', battle: null };
      const postPactRun: RunState = { ...runBase, tick: 43, phase: 'explore', battle: null, lastEvents: pactEvents };
      scene.updatePresentationState({ type: 'attempt_pact' }, prevBattleRun, postPactRun, pactBattle);
      scene.triggerFeedbackForStep(
        postPactRun,
        { ...scene.currentVm, phase: 'explore', battle: null },
        pactBattle,
      );
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.8);
      expect(defeatSpy).not.toHaveBeenCalled();
      expect(scene.pendingBossCeremonies.length).toBe(1);

      // Advance 400ms (8x50ms): still waiting for 440ms bind_success beat
      for (let i = 1; i <= 8; i += 1) {
        scene.update(2000 + i * 50, 50);
      }
      expect(defeatSpy).not.toHaveBeenCalled();
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0);

      // Advance +50ms -> t = 450ms: fires right on bind_success beat
      scene.update(2450, 50);
      expect(defeatSpy).toHaveBeenCalledTimes(1);
      expect(scene.pendingBossCeremonies.length).toBe(0);

      // (d) Bounded cap MAX_PENDING_BOSS_CEREMONIES = 8 (evicts oldest)
      const firedTags: number[] = [];
      for (let i = 0; i < 10; i += 1) {
        const tag = i;
        scene.scheduleBossCeremony(200, () => {
          firedTags.push(tag);
        });
      }
      expect(scene.pendingBossCeremonies.length).toBe(8);
      for (let i = 1; i <= 5; i += 1) {
        scene.update(3000 + i * 50, 50);
      }
      expect(firedTags).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);

      // (e) Lifecycle cleanup: flee, new battle start, explore->explore preservation, outro expiry, launchHubRun, dispose
      // 1. explore->explore move WITHOUT active outro must NOT wipe pending boss_defeated
      scene.clearBattleOutroState();
      scene.scheduleBossCeremony(300, () => {});
      scene.updatePresentationState(
        { type: 'move', dir: 'right' },
        { ...runBase, tick: 50, phase: 'explore', battle: null, lastEvents: [] },
        { ...runBase, tick: 51, phase: 'explore', battle: null, lastEvents: [] },
        null,
      );
      expect(scene.pendingBossCeremonies.length).toBe(1);

      // 2. Fleeing battle (battle -> explore with fled) clears pending ceremonies
      scene.updatePresentationState(
        { type: 'flee' },
        { ...runBase, tick: 52, phase: 'battle', battle: null, lastEvents: [] },
        { ...runBase, tick: 53, phase: 'explore', battle: null, lastEvents: [{ type: 'fled', succeeded: true, hostilityDelta: 0 }] },
        beat0Battle,
      );
      expect(scene.pendingBossCeremonies.length).toBe(0);

      // 3. Entering a new battle (explore -> battle) clears pending ceremonies
      scene.scheduleBossCeremony(300, () => {});
      scene.updatePresentationState(
        { type: 'move', dir: 'right' },
        { ...runBase, tick: 54, phase: 'explore', battle: null, lastEvents: [] },
        { ...runBase, tick: 55, phase: 'battle', battle: null, lastEvents: [] },
        null,
      );
      expect(scene.pendingBossCeremonies.length).toBe(0);

      // 4. Outro expiry in update() clears stale pending ceremonies
      scene.battleOutroView = beat0Battle;
      scene.battleOutroRemainingSec = 0.04;
      scene.scheduleBossCeremony(500, () => {});
      scene.update(4000, 50);
      expect(scene.pendingBossCeremonies.length).toBe(0);

      // 5. launchHubRun() clears pending ceremonies
      scene.scheduleBossCeremony(300, () => {});
      scene.launchHubRun({ ensureMeta: false, seedOverride: 20261209 });
      expect(scene.pendingBossCeremonies.length).toBe(0);

      // 6. teardownResources() / dispose() clears pending ceremonies
      scene.scheduleBossCeremony(300, () => {});
      scene.teardownResources(false);
      expect(scene.pendingBossCeremonies.length).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 24. [P1-4a] Promoted back-foe swap glide carries front-foe defeat delayMs
  // ---------------------------------------------------------------------------
  it('[P1-4a] forwards defeated front-foe defeatDelayMs into promoted back-foe vfx.triggerUnitSwap while omitting delayMs when no front foe fainted', () => {
    const scene = createBootedScene();
    try {
      const swapSpy = vi.spyOn(scene.vfx, 'triggerUnitSwap');
      const runBase = createRun(132, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const prevFoeFront = makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 18, isActive: true });
      const prevFoeBack = makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 60, isActive: false });
      const prevBattle = makeBattleView({ foes: [prevFoeFront, prevFoeBack] });

      // (a) Beat-1 lethal hit on f0 (motionDelayMs = 200 -> defeatDelayMs = 235): f1 promotes with delayMs: 235
      const nextFoeDead = { ...prevFoeFront, hp: 0, row: 'back' as const, isActive: false };
      const nextFoePromoted = { ...prevFoeBack, row: 'front' as const, isActive: true };
      const nextBattleBeat1 = makeBattleView({
        foes: [nextFoePromoted, nextFoeDead],
        recentEvents: [
          { id: 'p14_b0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 8, effectiveness: 'neutral', label: '8' },
          { id: 'p14_b1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 24, effectiveness: 'advantage', label: '24' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 60,
          phase: 'battle',
          lastEvents: [{ type: 'unit_fainted', uid: 'f0', side: 'enemy' }],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextBattleBeat1 },
        prevBattle,
      );
      expect(swapSpy).toHaveBeenCalledWith(
        'f1',
        'in',
        expect.objectContaining({
          fromPos: expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
          toPos: expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
          delayMs: 235,
        }),
      );

      // (b) Beat-0 lethal hit on f0 (motionDelayMs = 0): f1 promotes immediately (delayMs omitted, preserving locked [R6-Bug3])
      swapSpy.mockClear();
      const nextBattleBeat0 = makeBattleView({
        foes: [nextFoePromoted, nextFoeDead],
        recentEvents: [
          { id: 'p14_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 24, effectiveness: 'advantage', label: '24' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 61,
          phase: 'battle',
          lastEvents: [{ type: 'unit_fainted', uid: 'f0', side: 'enemy' }],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextBattleBeat0 },
        prevBattle,
      );
      expect(swapSpy).toHaveBeenCalledTimes(1);
      expect(swapSpy.mock.calls[0]?.[2]?.delayMs).toBeUndefined();

      // (c) No unit_fainted (voluntary swap on a non-lethal step): delayMs is omitted
      swapSpy.mockClear();
      const nextBattleVoluntary = makeBattleView({
        foes: [nextFoePromoted, { ...prevFoeFront, row: 'back', isActive: false }],
        recentEvents: [
          { id: 'p14_vol', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 5, effectiveness: 'neutral', label: '5' },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 62, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nextBattleVoluntary },
        prevBattle,
      );
      expect(swapSpy).toHaveBeenCalledTimes(1);
      expect(swapSpy.mock.calls[0]?.[2]?.delayMs).toBeUndefined();
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 25. [P2-4] Zero per-frame allocations in getCurrentPlayerVisualPos & drawUnitClanTelemetryRibbon
  // ---------------------------------------------------------------------------
  it('[P2-4] reuses a single scratch Point2D in getCurrentPlayerVisualPos without aliasing playerGlideFrom, and eliminates per-frame pushCue closure in drawUnitClanTelemetryRibbon', () => {
    const scene = createBootedScene();
    try {
      // 1) Stationary & gliding calls return the exact same scratch Point2D instance (0 per-frame allocations)
      const fallback = { x: 4, y: 5 };
      const pIdle = scene.getCurrentPlayerVisualPos(fallback);
      expect(pIdle).toEqual({ x: 4, y: 5 });

      scene.playerGlideFrom = { x: 4, y: 5 };
      scene.playerGlideTo = { x: 5, y: 5 };
      scene.playerGlideElapsedSec = 0.07;
      scene.playerGlideDurationSec = 0.14;
      scene.playerGlideLinear = true;
      const pMid = scene.getCurrentPlayerVisualPos(fallback);
      expect(pMid).toBe(pIdle);
      expect(pMid.x).toBeCloseTo(4.5, 5);
      expect(pMid.y).toBeCloseTo(5, 5);

      // Eased mode matches quintic ease-out 1 - (1 - t)^5 at t = 0.5 -> 1 - 1/32 = 0.96875
      scene.playerGlideLinear = false;
      const pEased = scene.getCurrentPlayerVisualPos(fallback);
      expect(pEased).toBe(pIdle);
      expect(pEased.x).toBeCloseTo(4 + (1 - Math.pow(0.5, 5)), 5);

      // 2) Step chaining in updatePresentationState MUST NOT alias playerGlideFrom to the scratch Point2D!
      const runBase = createRun(133, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const prevStepState: RunState = {
        ...runBase,
        phase: 'explore',
        dungeon: { ...runBase.dungeon, playerPos: { x: 5, y: 5 } },
      };
      const nextStepState: RunState = {
        ...runBase,
        tick: runBase.tick + 1,
        phase: 'explore',
        dungeon: { ...runBase.dungeon, playerPos: { x: 6, y: 5 } },
      };
      scene.playerGlideFrom = { x: 4, y: 5 };
      scene.playerGlideTo = { x: 5, y: 5 };
      scene.playerGlideElapsedSec = 0.07;
      scene.playerGlideDurationSec = 0.14;
      scene.playerGlideLinear = true;
      scene.updatePresentationState({ type: 'move', dir: 'right' }, prevStepState, nextStepState, null);
      expect(scene.playerGlideFrom).not.toBeNull();
      const chainedFromX = scene.playerGlideFrom!.x;
      expect(chainedFromX).toBeCloseTo(4.5, 5);

      // Calling getCurrentPlayerVisualPos on a later frame MUST NOT mutate scene.playerGlideFrom!
      scene.playerGlideElapsedSec = 0.1;
      const afterFrame = scene.getCurrentPlayerVisualPos({ x: 6, y: 5 });
      expect(afterFrame).not.toBe(scene.playerGlideFrom);
      expect(scene.playerGlideFrom!.x).toBeCloseTo(chainedFromX, 5);

      // 3) drawUnitClanTelemetryRibbon renders cues + overflow badge cleanly without allocating a per-frame pushCue closure
      const rec = createCanvasRecorder();
      scene.drawUnitClanTelemetryRibbon(rec.ctx, {
        unit: makeUnit({ side: 'foe', row: 'front' }),
        slotIndex: 0,
        pos: BATTLE_STAGE_SLOTS.foeFront,
        size: 136,
        isFront: true,
      });
      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.ops.length).toBeGreaterThan(0);

      const src = fs.readFileSync(
        path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
        'utf8',
      );
      const ribbonStart = src.indexOf('private drawUnitClanTelemetryRibbon(');
      const ribbonEnd = src.indexOf('private releaseCachedTextMetricsForCtx(', ribbonStart);
      expect(ribbonStart).toBeGreaterThan(-1);
      expect(ribbonEnd).toBeGreaterThan(ribbonStart);
      const ribbonSlice = src.slice(ribbonStart, ribbonEnd);
      expect(ribbonSlice).not.toContain('const pushCue =');
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 26. [P2-5] foeTrailHpByUid & foeTrailToneByUid cleanup symmetry
  // ---------------------------------------------------------------------------
  it('[P2-5] clears both foeTrailHpByUid and foeTrailToneByUid symmetrically in non-battle updatePresentationState (preserving active battleOutroView trails) and directly in teardownResources', () => {
    const scene = createBootedScene();
    try {
      const runBase = createRun(134, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // (a) Non-battle explore -> explore with battleOutroView === null clears BOTH maps symmetrically
      scene.battleOutroView = null;
      scene.foeTrailHpByUid.set('stale_f0', 42);
      scene.foeTrailToneByUid.set('stale_f0', 'corrode');
      scene.hasActiveFoeTrail = true;

      scene.updatePresentationState(
        { type: 'move', dir: 'right' },
        { ...runBase, tick: 70, phase: 'explore', battle: null, lastEvents: [] },
        { ...runBase, tick: 71, phase: 'explore', battle: null, lastEvents: [] },
        null,
      );
      expect(scene.foeTrailHpByUid.size).toBe(0);
      expect(scene.foeTrailToneByUid.size).toBe(0);
      expect(scene.hasActiveFoeTrail).toBe(false);

      // (b) Entering battle outro on lethal strike: stale non-fainted foe trails are cleared while fainted foe trails are seeded cleanly
      const foeDead = makeUnit({ instanceId: 'f_dead', side: 'foe', row: 'front', hp: 20 });
      const foeAlive = makeUnit({ instanceId: 'f_other', side: 'foe', row: 'back', hp: 50 });
      const outroPrevBattle = makeBattleView({ foes: [foeDead, foeAlive] });
      scene.battleOutroView = null;
      scene.foeTrailHpByUid.set('stale_old_uid', 99);
      scene.foeTrailToneByUid.set('stale_old_uid', 'corrode');
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0 },
        { ...runBase, tick: 72, phase: 'battle', battle: null, lastEvents: [] },
        {
          ...runBase,
          tick: 73,
          phase: 'explore',
          battle: null,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f_dead',
              skillId: 'echo_bell',
              damage: 25,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            { type: 'unit_fainted', uid: 'f_dead', side: 'enemy' },
          ],
        },
        outroPrevBattle,
      );
      expect(scene.battleOutroView).not.toBeNull();
      expect(scene.foeTrailHpByUid.has('stale_old_uid')).toBe(false);
      expect(scene.foeTrailHpByUid.get('f_dead')).toBe(20);
      expect(scene.foeTrailToneByUid.get('f_dead')).toBe('hit');

      // (c) Static & runtime symmetry in teardownResources (preserving mono12WidthCache.clear & dispatch boundOutroUnitIds.clear)
      scene.foeTrailHpByUid.set('teardown_f0', 33);
      scene.foeTrailToneByUid.set('teardown_f0', 'corrode');
      scene.teardownResources(false);
      expect(scene.foeTrailHpByUid.size).toBe(0);
      expect(scene.foeTrailToneByUid.size).toBe(0);

      const src = fs.readFileSync(
        path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
        'utf8',
      );
      const teardownStart = src.indexOf('private teardownResources(');
      expect(teardownStart).toBeGreaterThan(-1);
      const teardownSlice = src.slice(teardownStart);
      expect(teardownSlice).toContain('this.foeTrailHpByUid.clear();');
      expect(teardownSlice).toContain('this.foeTrailToneByUid.clear();');
      expect(teardownSlice).toContain('this.mono12WidthCache.clear();');

      const dispatchStart = src.indexOf('private dispatch(');
      const dispatchSlice = src.slice(dispatchStart, dispatchStart + 600);
      expect(dispatchSlice).toContain('this.boundOutroUnitIds.clear();');
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 27. [R7] Shield-Absorb & Shield-Pierce VFX + Audio live wiring
  // ---------------------------------------------------------------------------
  it('[R7] forwards shieldAbsorbed on unbroken shielded hits, suppresses on shield_broken, and forwards piercesShield only against shielded targets', () => {
    const scene = createBootedScene();
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const sfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const catalog = buildSkillVfxCatalog(CONTENT_PACK.skills);
      const pierceSkill = [...catalog.values()].find((p) => p.piercesShield);
      expect(pierceSkill, 'CONTENT_PACK must contain at least one shield-piercing skill').toBeDefined();

      const runBase = createRun(140, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // (a) Unbroken shield absorb: blockedByShield = 9, NO shield_broken -> forwards shieldAbsorbed to VFX & Audio
      const shieldedPrev = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 50, shield: 18 })],
      });
      const shieldedNext = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 50, shield: 9 })],
        recentEvents: [
          { id: 'sim_70_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 0, effectiveness: 'neutral', label: '盾 -9' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 70,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: 'echo_bell',
              damage: 0,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 9,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: shieldedNext },
        shieldedPrev,
      );
      expect(vfxSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'sim_70_0' }),
        expect.objectContaining({ shieldAbsorbed: 9 }),
      );
      expect(sfxSpy).toHaveBeenCalledWith(
        expect.objectContaining({ shieldAbsorbed: true }),
      );

      // (b) Same-step shield_broken suppresses shieldAbsorbed so shield_absorb never clutters shield_break
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const brokenNext = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 44, shield: 0 })],
        recentEvents: [
          { id: 'sim_71_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_71_1', kind: 'shield_break', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 71,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: 'echo_bell',
              damage: 6,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 9,
            },
            { type: 'shield_broken', targetUid: 'f0' },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: brokenNext },
        shieldedPrev,
      );
      const hitCallB = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_71_0');
      expect(hitCallB?.[1]?.shieldAbsorbed).toBeUndefined();
      expect(sfxSpy.mock.calls[0]?.[0]?.shieldAbsorbed).toBeUndefined();

      // (c) Shield-piercing skill against shielded target (shield: 14, blockedByShield: 0) -> forwards piercesShield: true
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const pierceNext = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 32, shield: 18 })],
        recentEvents: [
          { id: 'sim_72_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 18, effectiveness: 'neutral', label: '18' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 72,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: pierceSkill!.skillId,
              damage: 18,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: pierceNext },
        shieldedPrev,
      );
      expect(vfxSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'sim_72_0' }),
        expect.objectContaining({ piercesShield: true }),
      );
      expect(sfxSpy).toHaveBeenCalledWith(
        expect.objectContaining({ piercesShield: true }),
      );

      // (d) Same shield-piercing skill against unshielded target (shield: 0) -> omits piercesShield
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const unshieldedPrev = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 50, shield: 0 })],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 73,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: pierceSkill!.skillId,
              damage: 18,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: unshieldedPrev },
        unshieldedPrev,
      );
      expect(vfxSpy.mock.calls[0]?.[1]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls[0]?.[0]?.piercesShield).toBeUndefined();

      // (e) [P1-1] Turn-0 on_enter pierce when prevBattleView === null (e.g. echo_spark_in against shielded front foe)
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const turn0Next = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 46, shield: 12 })],
        recentEvents: [
          { id: 'sim_74_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 4, effectiveness: 'neutral', label: '4' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 74,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: pierceSkill!.skillId,
              damage: 4,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: turn0Next },
        null,
      );
      expect(vfxSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'sim_74_0' }),
        expect.objectContaining({ piercesShield: true }),
      );
      expect(sfxSpy).toHaveBeenCalledWith(
        expect.objectContaining({ piercesShield: true }),
      );

      // (f) [P1-1] Beat-0 shield gain (prevShield=0 -> nextShield=22) + Beat-1 f3_kiln Boss Ult pierce
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const kilnChargePrev = makeBattleView({
        isBoss: true,
        allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', hp: 80, shield: 0 })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isBoss: true, hp: 160, shield: 16, element: 'fire' })],
        bossStage: {
          archetypeId: 'f3_kiln',
          bossName: '灰炉烬主',
          bossTitle: '焚炉古灵',
          clan: 'ember',
          element: 'fire',
          hp: 160,
          maxHp: 220,
          shield: 16,
          phase: 2,
          maxPhases: 2,
          phaseTitle: '炽窑怒燃',
          phaseThresholdsBp: [5000],
          weakness: 0,
          enrageStacks: 0,
          effectiveHostility: 40,
          statuses: [],
          charge: {
            ultimateId: 'kiln_inferno',
            ultimateName: '焚窑天火',
            element: 'fire',
            remainingTurns: 1,
            interruptLabel: '水克/虚弱>=2',
            targetSummary: '我方全体',
            pierceShield: true,
          },
          intentSummary: '焚窑天火',
        },
      });
      const kilnUltNext = makeBattleView({
        isBoss: true,
        allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', hp: 46, shield: 22 })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isBoss: true, hp: 160, shield: 16, element: 'fire' })],
        recentEvents: [
          { id: 'sim_75_1', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 34, effectiveness: 'neutral', label: '34' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 75,
          phase: 'battle',
          lastEvents: [
            { type: 'status_applied', targetUid: 'f0', statusId: 'seal', stacks: 2 },
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'kiln_inferno',
              damage: 34,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'boss_ultimate_unleashed',
              bossUid: 'f0',
              ultimateId: 'kiln_inferno',
              element: 'fire',
              totalDamage: 34,
              targetsHit: 1,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: kilnUltNext },
        kilnChargePrev,
      );
      expect(vfxSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'sim_75_1' }),
        expect.objectContaining({ piercesShield: true }),
      );
      expect(sfxSpy).toHaveBeenCalledWith(
        expect.objectContaining({ element: 'fire', tier: 'ultimate', piercesShield: true }),
      );

      // (g) [P1-1] Beat-0 shield_broken on ally + Beat-1 f3_kiln Boss Ult -> now unshielded (nextShield=0) -> NO false pierce
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const prevShieldedAlly = makeBattleView({
        ...kilnChargePrev,
        allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', hp: 80, shield: 8 })],
      });
      const postBrokenAlly = makeBattleView({
        isBoss: true,
        allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', hp: 40, shield: 0 })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isBoss: true, hp: 160, shield: 16, element: 'fire' })],
        recentEvents: [
          { id: 'sim_76_0', kind: 'hit', sourceId: 'f1', targetId: 'a0', value: 2, effectiveness: 'neutral', label: '2' },
          { id: 'sim_76_1', kind: 'shield_break', sourceId: 'f1', targetId: 'a0', value: null, effectiveness: null, label: '破盾' },
          { id: 'sim_76_2', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 38, effectiveness: 'neutral', label: '38' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 76,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'f1',
              targetUid: 'a0',
              skillId: 'echo_bell',
              damage: 2,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 8,
            },
            { type: 'shield_broken', targetUid: 'a0' },
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'kiln_inferno',
              damage: 38,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'boss_ultimate_unleashed',
              bossUid: 'f0',
              ultimateId: 'kiln_inferno',
              element: 'fire',
              totalDamage: 38,
              targetsHit: 1,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: postBrokenAlly },
        prevShieldedAlly,
      );
      const ultHitCallG = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_76_2');
      expect(ultHitCallG?.[1]?.piercesShield).toBeUndefined();
      const ultSfxCallG = sfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate');
      expect(ultSfxCallG?.[0]?.piercesShield).toBeUndefined();

      // (h) [P1-2] Beat-0 unbroken absorb (10) + Beat-1 break (5 + adjacent shield_broken) -> Beat-0 keeps shieldAbsorbed, Beat-1 suppresses
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const multiBeatPrev = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 50, shield: 15 })],
      });
      const multiBeatNext = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 46, shield: 0 })],
        recentEvents: [
          { id: 'sim_77_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 0, effectiveness: 'neutral', label: '盾 -10' },
          { id: 'sim_77_1', kind: 'hit', sourceId: 'a1', targetId: 'f0', value: 4, effectiveness: 'neutral', label: '4' },
          { id: 'sim_77_2', kind: 'shield_break', sourceId: 'a1', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 77,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: 'echo_bell',
              damage: 0,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 10,
            },
            {
              type: 'attack_resolved',
              actorUid: 'a1',
              targetUid: 'f0',
              skillId: 'echo_bell',
              damage: 4,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 5,
            },
            { type: 'shield_broken', targetUid: 'f0' },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: multiBeatNext },
        multiBeatPrev,
      );
      const hitCallH0 = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_77_0');
      const hitCallH1 = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_77_1');
      expect(hitCallH0?.[1]?.shieldAbsorbed).toBe(10);
      expect(hitCallH1?.[1]?.shieldAbsorbed).toBeUndefined();
      expect(sfxSpy.mock.calls[0]?.[0]?.shieldAbsorbed).toBe(true);
      expect(sfxSpy.mock.calls[1]?.[0]?.shieldAbsorbed).toBeUndefined();

      // (i) [P2-1] attack_missed with shield-piercing skill against shielded target -> omits piercesShield
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const missNext = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 50, shield: 18 })],
        recentEvents: [
          { id: 'sim_78_0', kind: 'miss', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '未命中' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 78,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_missed',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: pierceSkill!.skillId,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: missNext },
        shieldedPrev,
      );
      expect(vfxSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'sim_78_0' }),
        expect.not.objectContaining({ piercesShield: true }),
      );

      // (j) [P1-1 guard] Beat-0 simIdx===0 pierce against unshielded target that gains shield only later (on_turn_end) -> omits piercesShield
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const lateShieldNext = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 32, shield: 10 })],
        recentEvents: [
          { id: 'sim_79_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 18, effectiveness: 'neutral', label: '18' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 79,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: pierceSkill!.skillId,
              damage: 18,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: lateShieldNext },
        unshieldedPrev,
      );
      expect(vfxSpy.mock.calls[0]?.[1]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls[0]?.[0]?.piercesShield).toBeUndefined();

      // (k) [Audit R4 P1-1] ember_furnace (HP-cost recoil at lastEvents[0] + pierce hit at lastEvents[1]) vs 0-shield Boss that gains +25 shield on boss_phase_changed -> NO false pierce
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const zeroShieldBossPrev = makeBattleView({
        isBoss: true,
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isBoss: true, hp: 160, shield: 0, element: 'earth' })],
      });
      const postPhaseBossNext = makeBattleView({
        isBoss: true,
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isBoss: true, hp: 100, shield: 25, element: 'fire' })],
        recentEvents: [
          { id: 'sim_80_0', kind: 'ember_recoil', sourceId: null, targetId: 'a0', value: 8, effectiveness: null, label: '燃血 8' },
          { id: 'sim_80_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 30, effectiveness: 'neutral', label: '30' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 80,
          phase: 'battle',
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: 'a0',
              statusId: 'ember_recoil',
              damage: 8,
              blockedByShield: 0,
              remainingHp: 72,
              stacks: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: 'ember_furnace',
              damage: 30,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'boss_phase_changed',
              bossUid: 'f0',
              archetypeId: 'f3_kiln',
              fromPhase: 1,
              toPhase: 2,
              shieldGained: 25,
              spdDelta: 1,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: postPhaseBossNext },
        zeroShieldBossPrev,
      );
      const hitCallK = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_80_1');
      expect(hitCallK?.[1]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls[0]?.[0]?.piercesShield).toBeUndefined();

      // (l) [Audit R4 P1-1] Beat-0 Boss hit + Beat-1 uni_cinder_thrust vs 0-shield Boss + EOT boss_charge_started (+25 shield) -> NO false pierce;
      //     AND Beat-0 non-boss foe non-shield hit + Beat-1 uni_cinder_thrust + EOT seal_rebound (+10 shield) -> NO false pierce
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const beat1ChargeNext = makeBattleView({
        isBoss: true,
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isBoss: true, hp: 136, shield: 25, element: 'earth' })],
        recentEvents: [
          { id: 'sim_81_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 12, effectiveness: 'neutral', label: '12' },
          { id: 'sim_81_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 24, effectiveness: 'neutral', label: '24' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 81,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'echo_bell',
              damage: 12,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: 'uni_cinder_thrust',
              damage: 24,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'boss_charge_started',
              bossUid: 'f0',
              ultimateId: 'kiln_inferno',
              element: 'earth',
              remainingTurns: 2,
              shieldGained: 25,
              interruptKinds: ['counter_element'],
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: beat1ChargeNext },
        zeroShieldBossPrev,
      );
      const hitCallL1 = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_81_1');
      expect(hitCallL1?.[1]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls[1]?.[0]?.piercesShield).toBeUndefined();

      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const eotPassiveNext = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 26, shield: 10 })],
        recentEvents: [
          { id: 'sim_82_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'sim_82_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 24, effectiveness: 'neutral', label: '24' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 82,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'echo_bell',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: 'uni_cinder_thrust',
              damage: 24,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            { type: 'status_applied', targetUid: 'a0', statusId: 'seal', stacks: 1 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: eotPassiveNext },
        unshieldedPrev,
      );
      const hitCallL2 = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_82_1');
      expect(hitCallL2?.[1]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls[1]?.[0]?.piercesShield).toBeUndefined();

      // (m) [Audit R4 P1-1] Mixed pierce + non-piercing detonate_status skill (seal_cinnabar): Effect 1 gets piercesShield, Effect 2 follow-up detonate hit MUST omit piercesShield
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const cinnabarNext = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 10, shield: 18 })],
        recentEvents: [
          { id: 'sim_83_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'sim_83_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 26, effectiveness: 'neutral', label: '26' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 83,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: 'seal_cinnabar',
              damage: 14,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: 'seal_cinnabar',
              damage: 26,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: cinnabarNext },
        shieldedPrev,
      );
      const hitCallM0 = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_83_0');
      const hitCallM1 = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_83_1');
      expect(hitCallM0?.[1]?.piercesShield).toBe(true);
      expect(hitCallM1?.[1]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls[0]?.[0]?.piercesShield).toBe(true);
      expect(sfxSpy.mock.calls[1]?.[0]?.piercesShield).toBeUndefined();

      // (n) [Audit R4 P2 symmetry] Non-piercing f3_abyss Boss Ult (abyss_deluge) hitting surviving ally shield forwards shieldAbsorbed: true to ultimate SFX
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const abyssShieldPrev = makeBattleView({
        isBoss: true,
        allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', hp: 80, shield: 30 })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isBoss: true, hp: 160, shield: 0, element: 'water' })],
      });
      const abyssShieldNext = makeBattleView({
        isBoss: true,
        allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', hp: 80, shield: 18 })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isBoss: true, hp: 160, shield: 0, element: 'water' })],
        recentEvents: [
          { id: 'sim_84_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 0, effectiveness: 'neutral', label: '盾 -12' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 84,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'abyss_deluge',
              damage: 0,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 12,
            },
            {
              type: 'boss_ultimate_unleashed',
              bossUid: 'f0',
              ultimateId: 'abyss_deluge',
              element: 'water',
              totalDamage: 0,
              targetsHit: 1,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: abyssShieldNext },
        abyssShieldPrev,
      );
      expect(sfxSpy).toHaveBeenCalledWith(
        expect.objectContaining({ element: 'water', tier: 'ultimate', shieldAbsorbed: true }),
      );
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 28. [Audit R3b] boss_element_shifted ceremony delay, altarBurst/drawAltarLandmark reducedStimulus, and rapid-turn pendingBossCeremonies clear
  // ---------------------------------------------------------------------------
  it('[Audit R3b] delays Beat-1 boss_element_shifted via scheduleBossCeremony, calms altarBurst & drawAltarLandmark under OS reducedStimulus, and clears stale pendingBossCeremonies on rapid next battle turn', () => {
    // (a) Beat-1 boss_element_shifted waits for 200ms beat before triggering visual ceremony (Beat-0 stays synchronous)
    const bossScene = createBootedScene();
    try {
      const shiftSpy = vi.spyOn(bossScene.bossStageDirector, 'triggerElementShift');
      const cueSpy = vi.spyOn(bossScene.audio, 'playCue');
      const runBase = createRun(141, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const beat1Battle = makeBattleView({
        isBoss: true,
        recentEvents: [
          { id: 'r3b_b0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'r3b_b1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 26, effectiveness: 'advantage', label: '26' },
        ],
      });
      const shiftEvents: SimEvent[] = [
        {
          type: 'boss_element_shifted',
          bossUid: 'f0',
          fromElement: 'earth',
          toElement: 'fire',
          phase: 2,
        },
      ];
      bossScene.triggerFeedbackForStep(
        { ...runBase, tick: 80, phase: 'battle', lastEvents: shiftEvents },
        { ...bossScene.currentVm, phase: 'battle', battle: beat1Battle },
        beat1Battle,
      );
      expect(shiftSpy).not.toHaveBeenCalled();
      expect(cueSpy).toHaveBeenCalledWith('boss-gong', { delaySec: 0.2 });

      // Still queued at 100ms (2x50ms clamped steps), fires cleanly after crossing 200ms (3 more 50ms steps)
      bossScene.update(1050, 50);
      bossScene.update(1100, 50);
      expect(shiftSpy).not.toHaveBeenCalled();
      bossScene.update(1150, 50);
      bossScene.update(1200, 50);
      bossScene.update(1250, 50);
      expect(shiftSpy).toHaveBeenCalledTimes(1);

      // (c) Rapid next battle turn clears stale queued pendingBossCeremonies alongside vfx.beginTurnStep()
      shiftSpy.mockClear();
      bossScene.triggerFeedbackForStep(
        { ...runBase, tick: 81, phase: 'battle', lastEvents: shiftEvents },
        { ...bossScene.currentVm, phase: 'battle', battle: beat1Battle },
        beat1Battle,
      );
      expect(shiftSpy).not.toHaveBeenCalled();
      // Player rapidly dispatches Turn N+1 with renderable events (no boss_element_shifted) before 200ms elapses
      const nextTurnBattle = makeBattleView({
        isBoss: true,
        recentEvents: [
          { id: 'r3b_n1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 12, effectiveness: 'neutral', label: '12' },
        ],
      });
      bossScene.triggerFeedbackForStep(
        { ...runBase, tick: 82, phase: 'battle', lastEvents: [] },
        { ...bossScene.currentVm, phase: 'battle', battle: nextTurnBattle },
        beat1Battle,
      );
      for (let stepIdx = 0; stepIdx < 6; stepIdx += 1) {
        bossScene.update(1300 + stepIdx * 50, 50);
      }
      expect(shiftSpy).not.toHaveBeenCalled();
    } finally {
      bossScene.dispose();
    }

    // (b) OS reducedStimulus (reducedMotion=false, reducedStimulus=true) calms altarBurst (0.24s + static radii) & drawAltarLandmark
    const rsScene = createBootedScene({ osReducedMotion: true });
    try {
      expect(rsScene.reducedMotion).toBe(false);
      expect(rsScene.reducedStimulus).toBe(true);
      const baseRun = rsScene.runState!;
      const altarPos = baseRun.dungeon.playerPos;
      const altarFloor: DungeonFloor = {
        ...baseRun.dungeon,
        altars: [{ id: 'altar_rs_1', pos: altarPos, kind: 'vitality_pact', used: false, hpCostPct: 20 }],
      };
      const altarRun: RunState = {
        ...baseRun,
        phase: 'explore',
        altarMode: true,
        dungeon: altarFloor,
        lastEvents: [
          {
            type: 'altar_resolved',
            altarId: 'altar_rs_1',
            kind: 'vitality_pact',
            choice: 'offer',
            hpSacrificed: 8,
            effect: 'vitality_boost',
          },
        ],
      };
      rsScene.triggerFeedbackForStep(altarRun, rsScene.currentVm, null);
      expect(rsScene.altarBurst).not.toBeNull();
      expect(rsScene.altarBurst!.durationSec).toBeCloseTo(0.24, 5);

      // Render altarBurst at elapsedSec = 0.02 vs 0.16 -> static calm ring radii under OS reducedStimulus
      const recA = createCanvasRecorder();
      rsScene.altarBurst!.elapsedSec = 0.02;
      rsScene.renderExploreStage(recA.ctx, rsScene.currentVm, VIEWPORT.width, VIEWPORT.height);
      const arcsA = recA.ops.filter((op) => op.kind === 'arc').map((op) => op.args[2] ?? 0);

      const recB = createCanvasRecorder();
      rsScene.altarBurst!.elapsedSec = 0.16;
      rsScene.renderExploreStage(recB.ctx, rsScene.currentVm, VIEWPORT.width, VIEWPORT.height);
      const arcsB = recB.ops.filter((op) => op.kind === 'arc').map((op) => op.args[2] ?? 0);

      expect(arcsA.length).toBeGreaterThan(0);
      expect(arcsA).toEqual(arcsB);

      // drawAltarLandmark freezes pulse across distinct animTime values under OS reducedStimulus
      const metrics = { tileSize: 48, originX: 120, originY: 120 };
      const lmA = createCanvasRecorder();
      const lmB = createCanvasRecorder();
      rsScene.drawAltarLandmark(lmA.ctx, altarFloor, metrics, 0.1);
      rsScene.drawAltarLandmark(lmB.ctx, altarFloor, metrics, 1.3);
      expect(lmA.ops).toEqual(lmB.ops);
    } finally {
      rsScene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 29. [Audit R4 P1-3 & P2-7] Post-pact heal deferral past bind_success & openBaseCampFromSettlement cleanup
  // ---------------------------------------------------------------------------
  it('[Audit R4 P1-3 & P2-7] delays post-pact heal_resolved events past bind_success convergence and resets bossStage/ceremonies/vfx on openBaseCampFromSettlement', () => {
    // (a) Post-pact heal_resolved events must NOT fire at t=0ms during the 440ms (160ms reduced) bind convergence ritual
    for (const reducedMotion of [false, true]) {
      const scene = createBootedScene();
      scene.reducedMotion = reducedMotion;
      try {
        const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
        const audioSpy = vi.spyOn(scene.audio, 'playBattleEvent');
        const runBase = createRun(145, {
          starterParty: [{ speciesId: 'echo_eave' }],
          content: CONTENT_PACK,
        });
        const pactBattle = makeBattleView({
          recentEvents: [
            { id: 'sim_90_0', kind: 'bind_attempt', sourceId: null, targetId: 'f0', value: 75, effectiveness: null, label: '结契 75%' },
            { id: 'sim_90_1', kind: 'bind_success', sourceId: null, targetId: 'f0', value: 75, effectiveness: null, label: '结契成功' },
            { id: 'sim_90_2', kind: 'heal', sourceId: null, targetId: 'a0', value: 14, effectiveness: null, label: '+14' },
            { id: 'sim_90_3', kind: 'heal', sourceId: null, targetId: 'a1', value: 12, effectiveness: null, label: '+12' },
          ],
        });
        scene.triggerFeedbackForStep(
          {
            ...runBase,
            tick: 90,
            phase: 'explore',
            lastEvents: [
              { type: 'pact_attempted', speciesId: 'echo_eave', targetUid: 'f0', chanceBp: 7500 },
              { type: 'pact_resolved', speciesId: 'echo_eave', succeeded: true, chanceBp: 7500, enraged: false },
            ],
          },
          { ...scene.currentVm, phase: 'explore', battle: pactBattle },
          pactBattle,
        );

        const minExpectedDelayMs = reducedMotion ? 240 : 560;
        const healVfxCalls = vfxSpy.mock.calls.filter(([ev]) => ev.kind === 'heal');
        expect(healVfxCalls.length).toBe(2);
        for (const [, ctxArg] of healVfxCalls) {
          expect(ctxArg?.delayMs ?? 0).toBeGreaterThanOrEqual(minExpectedDelayMs);
        }
        const healAudioCalls = audioSpy.mock.calls.filter(([ev]) => ev.kind === 'heal');
        expect(healAudioCalls.length).toBe(2);
        for (const [, , delaySec] of healAudioCalls) {
          expect(delaySec ?? 0).toBeGreaterThanOrEqual(minExpectedDelayMs / 1000 - 1e-6);
        }
      } finally {
        scene.dispose();
      }
    }

    // (b) openBaseCampFromSettlement() immediately clears active bossStageDirector, pendingBossCeremonies, battleOutroState, and vfx
    const campScene = createBootedScene();
    try {
      const campInternals = campScene as unknown as {
        pendingBossCeremonies: Array<{ remainingSec: number; run: () => void }>;
        battleOutroRemainingSec: number;
        openBaseCampFromSettlement: () => void;
      };
      campScene.bossStageDirector.triggerBossDefeated({
        isFinalBoss: true,
        outcome: 'slain',
        bossName: '镇渊首领',
        rewardSummary: '凯旋',
      });
      campScene.vfx.triggerLevelUp(5, { x: 430, y: 312 });
      campInternals.pendingBossCeremonies.push({ remainingSec: 0.4, run: () => undefined });
      campInternals.battleOutroRemainingSec = 1.1;

      expect(campScene.bossStageDirector.isActive()).toBe(true);
      expect(campScene.vfx.isActive()).toBe(true);
      expect(campInternals.pendingBossCeremonies.length).toBe(1);

      campInternals.openBaseCampFromSettlement();

      expect(campScene.bossStageDirector.isActive()).toBe(false);
      expect(campScene.vfx.isActive()).toBe(false);
      expect(campInternals.pendingBossCeremonies.length).toBe(0);
      expect(campInternals.battleOutroRemainingSec).toBe(0);
    } finally {
      campScene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 30. [Audit R5 #2, #3, #4a, #4b, #5, #7] SHIELD_GRANTING_SKILL_IDS detonate-shield,
  //     echo_seven_chords, Elite Trial entrance & audio/toast, f3_fume choreography, external flash
  // ---------------------------------------------------------------------------
  it('[Audit R5 #2/#3/#4/#5/#7] fixes detonate-to-shield pierce & echo_seven_chords, Elite Trial entrance/audio/toast, f3_fume Beat-1 clear_adds & Phase 1->2 unleash, and Beat-0 boss flash coordination', () => {
    const scene = createBootedScene();
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const sfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const runBase = createRun(150, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // (#2a) Fast defender casts seal_aegis (detonate_status bonusEffect:'shield') -> gains shield -> slower corrode_prick (pierceShield:true) MUST forward piercesShield:true
      const prevNoShield = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 60, shield: 0 })],
      });
      const nextWithDetonateShield = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 46, shield: 20 })],
        recentEvents: [
          { id: 'sim_100_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'sim_100_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'neutral', label: '14' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 100,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'seal_aegis',
              damage: 14,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: 'corrode_prick',
              damage: 14,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextWithDetonateShield },
        prevNoShield,
      );
      const prickVfx = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_100_1');
      expect(prickVfx?.[1]?.piercesShield).toBe(true);
      expect(sfxSpy.mock.calls[1]?.[0]?.piercesShield).toBe(true);

      // (#2b) Batch 7A echo_seven_chords (hits:2 pierceShield:true + 3rd non-piercing detonate_status hit): hits 1 & 2 pierce, hit 3 omits piercesShield
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const shieldedPrev = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 60, shield: 18 })],
      });
      const sevenChordsNext = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 30, shield: 18 })],
        recentEvents: [
          { id: 'sim_101_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 8, effectiveness: 'neutral', label: '8' },
          { id: 'sim_101_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 8, effectiveness: 'neutral', label: '8' },
          { id: 'sim_101_2', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'neutral', label: '14' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 101,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_seven_chords', damage: 8, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_seven_chords', damage: 8, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_seven_chords', damage: 14, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: sevenChordsNext },
        shieldedPrev,
      );
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_101_0')?.[1]?.piercesShield).toBe(true);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_101_1')?.[1]?.piercesShield).toBe(true);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_101_2')?.[1]?.piercesShield).toBeUndefined();

      // (#3) Accepting Elite Trial aims battleEntrance at trial.pos (NOT distant fogged wild encounter) and uses battle.enemies[0] name
      const startSpy = vi.spyOn(scene.battleEntrance, 'start');
      const trialPos = { x: 4, y: 4 };
      const distantFogPos = { x: 11, y: 11 };
      const hiddenVisible = new Array<boolean>(runBase.dungeon.visible.length).fill(false);
      hiddenVisible[trialPos.y * runBase.dungeon.width + trialPos.x] = true;
      const prevExploreWithTrial: RunState = {
        ...runBase,
        phase: 'explore',
        eliteTrialMode: true,
        dungeon: {
          ...runBase.dungeon,
          playerPos: trialPos,
          visible: hiddenVisible,
          encounters: [
            {
              id: 'enc_far_fog',
              pos: distantFogPos,
              speciesId: 'seal_stele',
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 4,
              resolved: false,
            },
          ],
          eliteTrials: [
            {
              id: 'elite_trial_f1_0',
              pos: trialPos,
              kind: 'echo_duel',
              rewardKind: 'rare_relic',
              resolved: false,
            },
          ],
        },
      };
      const nextTrialBattle: RunState = {
        ...prevExploreWithTrial,
        tick: runBase.tick + 1,
        phase: 'battle',
        battle: {
          encounterId: 'elite_trial_f1_0',
          eliteTrialId: 'elite_trial_f1_0',
          turn: 1,
          isBoss: false,
          awaitingAction: 'player',
          enemies: [
            {
              ...runBase.party.members[0]!,
              uid: 'trial_e0',
              speciesId: 'ember_kiln',
              row: 'front',
            },
          ],
          enemyIntents: [],
          enemyEnrageStacks: 0,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: 'trial_e0',
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 2000,
            breakdown: { baseBp: 2000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
            bondCondition: null,
            conditionMet: true,
          },
        },
        lastEvents: [],
      };
      scene.updatePresentationState(
        { type: 'choose_elite_trial', choice: 'accept' },
        prevExploreWithTrial,
        nextTrialBattle,
        null,
      );
      expect(startSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          enemyWorldPos: trialPos,
          enemyName: CONTENT_PACK.species.find((s) => s.id === 'ember_kiln')?.name,
        }),
      );
      const leakedSprites = (
        scene as unknown as { battleEntranceExploreSprites: Array<{ id: string }> }
      ).battleEntranceExploreSprites;
      expect(leakedSprites.some((s) => s.id === 'enc_far_fog')).toBe(false);
      startSpy.mockRestore();
      (scene.battleEntrance as unknown as { reset(): void }).reset();

      // (#4a) f3_fume Beat-1 clear_adds interrupt + backlash phase/summon wait >= 200ms (no t=0ms premature fire)
      const intSpy = vi.spyOn(scene.bossStageDirector, 'triggerChargeInterrupt');
      const phaseSpy = vi.spyOn(scene.bossStageDirector, 'triggerPhaseChange');
      const sumSpy = vi.spyOn(scene.bossStageDirector, 'triggerSummonArrival');
      cueSpy.mockClear();
      const fumeClearAddsBattle = makeBattleView({
        isBoss: true,
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isBoss: true, hp: 90, shield: 10, element: 'wood' }),
          makeUnit({ instanceId: 'f_add2', side: 'foe', row: 'back', hp: 35, shield: 0, element: 'water' }),
        ],
        recentEvents: [
          { id: 'sim_102_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 12, effectiveness: 'neutral', label: '12' },
          { id: 'sim_102_1', kind: 'hit', sourceId: 'a0', targetId: 'f_add1', value: 30, effectiveness: 'advantage', label: '30' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 102,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'echo_bell', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f_add1', skillId: 'echo_bell', damage: 30, relation: 'advantage', isCrit: false, blockedByShield: 0 },
            { type: 'unit_fainted', uid: 'f_add1', side: 'enemy' },
            { type: 'boss_charge_interrupted', bossUid: 'f0', ultimateId: 'fume_blight', reason: 'clear_adds', selfDamage: 16, weaknessApplied: 2, vulnerableApplied: 1 },
            { type: 'boss_phase_changed', bossUid: 'f0', archetypeId: 'f3_fume', fromPhase: 1, toPhase: 2, shieldGained: 18, spdDelta: 1 },
            { type: 'boss_summoned', bossUid: 'f0', summonedUid: 'f_add2', speciesId: 'corrode_moss', row: 'back', scaleBp: 7200 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: fumeClearAddsBattle },
        fumeClearAddsBattle,
      );
      expect(intSpy).not.toHaveBeenCalled();
      expect(phaseSpy).not.toHaveBeenCalled();
      expect(sumSpy).not.toHaveBeenCalled();
      const sbCue = cueSpy.mock.calls.find(([c]) => c === 'shield-break');
      const bgCue = cueSpy.mock.calls.find(([c]) => c === 'boss-gong');
      const swCue = cueSpy.mock.calls.find(([c]) => c === 'unit-swap');
      expect((sbCue?.[1] as { delaySec?: number } | undefined)?.delaySec ?? 0).toBeGreaterThanOrEqual(0.2);
      expect((bgCue?.[1] as { delaySec?: number } | undefined)?.delaySec ?? 0).toBeGreaterThanOrEqual(0.2);
      expect((swCue?.[1] as { delaySec?: number } | undefined)?.delaySec ?? 0).toBeGreaterThanOrEqual(0.2);
      intSpy.mockRestore();
      phaseSpy.mockRestore();
      sumSpy.mockRestore();

      // (#4b) Same-turn f3_fume Phase 1 unleash BEFORE Phase 1->2 transition keeps '赤瘴狙阵' & targetRow:'back'
      // AND (#5) Beat-0 boss unleash calls vfx.recordExternalFlash(0) to keep Beat-1 player crit <3Hz
      const ultSpy = vi.spyOn(scene.bossStageDirector, 'triggerUltimateUnleashed');
      const extFlashSpy = vi.spyOn(scene.vfx, 'recordExternalFlash');
      const fumeP1Prev = makeBattleView({
        isBoss: true,
        bossStage: {
          archetypeId: 'f3_fume',
          bossName: '瘴蚀兽',
          bossTitle: '赤瘴荆坛',
          clan: 'corrode',
          element: 'wood',
          hp: 115,
          maxHp: 220,
          shield: 0,
          phase: 1,
          maxPhases: 2,
          phaseTitle: '赤瘴初涌',
          phaseThresholdsBp: [5000],
          weakness: 0,
          enrageStacks: 0,
          effectiveHostility: 40,
          statuses: [],
          charge: {
            ultimateId: 'fume_blight',
            ultimateName: '赤瘴狙阵',
            element: 'wood',
            remainingTurns: 1,
            interruptLabel: '清护卫/虚弱>=2',
            targetSummary: '我方后排',
            targetRow: 'back',
          },
          intentSummary: '赤瘴狙阵',
        },
      });
      const fumeP1UltNext = makeBattleView({
        isBoss: true,
        recentEvents: [
          { id: 'sim_103_0', kind: 'hit', sourceId: 'f0', targetId: 'a1', value: 26, effectiveness: 'neutral', label: '26' },
          { id: 'sim_103_2', kind: 'crit', sourceId: 'a0', targetId: 'f0', value: 38, effectiveness: 'advantage', label: '38' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 103,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a1', skillId: 'fume_blight', damage: 26, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'boss_ultimate_unleashed', bossUid: 'f0', ultimateId: 'fume_blight', element: 'wood', totalDamage: 26, targetsHit: 1 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_bell', damage: 38, relation: 'advantage', isCrit: true, blockedByShield: 0 },
            { type: 'boss_phase_changed', bossUid: 'f0', archetypeId: 'f3_fume', fromPhase: 1, toPhase: 2, shieldGained: 18, spdDelta: 1 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: fumeP1UltNext },
        fumeP1Prev,
      );
      expect(ultSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          ultimateName: '赤瘴狙阵',
          targetRow: 'back',
        }),
      );
      expect(extFlashSpy).toHaveBeenCalledWith(0);
      ultSpy.mockRestore();
      extFlashSpy.mockRestore();

      // (#7) elite_trial_entered & elite_trial_resolved emit audio cues and direct relicId populates relicToast
      cueSpy.mockClear();
      const firstRelic = CONTENT_PACK.relics[0]!;
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          eliteTrialMode: true,
          tick: 104,
          phase: 'explore',
          lastEvents: [
            { type: 'elite_trial_entered', eliteTrialId: 'et_1', kind: 'echo_duel', rewardKind: 'rare_relic', pos: { x: 3, y: 3 } },
          ],
        },
        { ...scene.currentVm, phase: 'explore', battle: null },
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });

      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          eliteTrialMode: true,
          tick: 105,
          phase: 'explore',
          lastEvents: [
            { type: 'elite_trial_resolved', eliteTrialId: 'et_1', kind: 'echo_duel', rewardKind: 'rare_relic', choice: 'leave' },
          ],
        },
        { ...scene.currentVm, phase: 'explore', battle: null },
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      cueSpy.mockClear();
      const prevNoRelic = { ...runBase, phase: 'explore' as const, relics: [] };
      const nextTrialRelic: RunState = {
        ...runBase,
        eliteTrialMode: true,
        tick: 106,
        phase: 'explore',
        relics: [{ id: firstRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
        lastEvents: [
          {
            type: 'elite_trial_resolved',
            eliteTrialId: 'et_1',
            kind: 'echo_duel',
            rewardKind: 'rare_relic',
            choice: 'accept',
            relicId: firstRelic.id,
          },
        ],
      };
      scene.updatePresentationState({ type: 'wait' }, prevNoRelic, nextTrialRelic, null);
      scene.triggerFeedbackForStep(nextTrialRelic, { ...scene.currentVm, phase: 'explore', battle: null }, null);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      expect((scene as unknown as { relicToast: { id: string } | null }).relicToast?.id).toBe(firstRelic.id);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 31. [Audit R6 1.1, 1.2, 4.1] syncEliteTrialOverlay tier>0 + .nc-relic-panel
  //     bounds fallback, post-hit shield gain false-pierce guard, and
  //     elite_trial_resolved unlock-chime audio delay synchronization
  // ---------------------------------------------------------------------------
  it('[Audit R6 1.1] syncEliteTrialOverlay checks tier > 0 and resolveBattleRelicSynergyHudBounds falls back to expanded .nc-relic-panel', () => {
    const scene = createBootedScene();
    try {
      const access = scene as unknown as {
        syncEliteTrialOverlay(): void;
        resolveBattleRelicSynergyHudBounds(): { x: number; y: number; width: number; height: number } | null;
        synergyHudCompatEl: FakeDomElement | null;
        uiContainer: FakeDomElement | null;
        game: { canvas: { getBoundingClientRect: () => DOMRect } | null };
      };
      const baseRun = createRun(161, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        relicSynergyMode: true,
      });
      scene.runState = baseRun;

      // (1.1a) Approaching 1-piece badge (tier: 0) MUST keep compat attr 'empty'; active tier >= 1 sets 'active'
      scene.currentVm = {
        ...scene.currentVm,
        relicSynergies: [
          {
            tag: 'corrode',
            label: '蚀印',
            count: 1,
            tier: 0,
            nextThreshold: 2,
            pillLabel: '蚀印 1/2',
            activeBonusSummary: '',
            nextBonusSummary: '2件：腐蚀+1',
            tooltip: '蚀印 1/2',
          },
        ],
      };
      access.syncEliteTrialOverlay();
      expect(access.synergyHudCompatEl?.getAttribute('data-relic-synergy-hud')).toBe('empty');

      scene.currentVm = {
        ...scene.currentVm,
        relicSynergies: [
          {
            tag: 'corrode',
            label: '蚀印',
            count: 2,
            tier: 1,
            nextThreshold: 3,
            pillLabel: '蚀印 2/3',
            activeBonusSummary: '2件：腐蚀+1',
            nextBonusSummary: '3件：腐蚀+2',
            tooltip: '蚀印 2/3',
          },
        ],
      };
      access.syncEliteTrialOverlay();
      expect(access.synergyHudCompatEl?.getAttribute('data-relic-synergy-hud')).toBe('active');

      // (1.1b) When hidden 0x0 .nc-relic-synergy-hud stub returns 0x0, fall back to expanded .nc-relic-panel (y < 572)
      const makeRect = (left: number, top: number, width: number, height: number): DOMRect =>
        ({
          x: left,
          y: top,
          left,
          top,
          right: left + width,
          bottom: top + height,
          width,
          height,
          toJSON: () => ({}),
        }) as DOMRect;

      let hudRect = makeRect(0, 0, 0, 0);
      let panelRect = makeRect(740, 530, 528, 178);
      const fakeHudEl = new FakeDomElement('div');
      fakeHudEl.setAttribute('data-relic-synergy-hud', 'active');
      (fakeHudEl as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => hudRect;
      const fakePanelEl = new FakeDomElement('section');
      (fakePanelEl as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => panelRect;
      const fakeContainer = new FakeDomElement('div');
      fakeContainer.querySelector = ((sel: string) => {
        if (sel === '.nc-relic-synergy-hud') return fakeHudEl;
        if (sel === '.nc-relic-panel') return fakePanelEl;
        return null;
      }) as unknown as () => FakeDomElement | null;
      access.uiContainer = fakeContainer;
      access.game.canvas = { getBoundingClientRect: () => makeRect(0, 0, 1280, 720) };

      const expandedRect = access.resolveBattleRelicSynergyHudBounds();
      expect(expandedRect).toEqual({ x: 740, y: 530, width: 528, height: 178 });

      // Explore-stage triggerFeedbackForStep forwards bottom-dock expanded .nc-relic-panel rect (y >= 400)
      const setBoundsSpy = vi.spyOn(scene.vfx, 'setRelicSynergyHudBounds');
      scene.triggerFeedbackForStep(
        { ...baseRun, phase: 'explore', lastEvents: [] },
        { ...scene.currentVm, phase: 'explore', battle: null },
        null,
      );
      expect(setBoundsSpy).toHaveBeenLastCalledWith({ x: 740, y: 530, width: 528, height: 178 });

      // Compact .nc-relic-panel staying below 572px floor (y = 598) returns null
      panelRect = makeRect(960, 598, 308, 110);
      expect(access.resolveBattleRelicSynergyHudBounds()).toBeNull();

      // Legacy non-zero top-right .nc-relic-synergy-hud still takes priority in battle, but stays null in explore
      hudRect = makeRect(924, 62, 340, 170);
      panelRect = makeRect(740, 530, 528, 178);
      expect(access.resolveBattleRelicSynergyHudBounds()).toEqual({ x: 924, y: 62, width: 340, height: 170 });

      setBoundsSpy.mockClear();
      scene.triggerFeedbackForStep(
        { ...baseRun, phase: 'explore', lastEvents: [] },
        { ...scene.currentVm, phase: 'explore', battle: null },
        null,
      );
      expect(setBoundsSpy).toHaveBeenLastCalledWith(null);

      setBoundsSpy.mockClear();
      const sampleBattle = makeBattleView({});
      scene.triggerFeedbackForStep(
        { ...baseRun, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: sampleBattle },
        sampleBattle,
      );
      expect(setBoundsSpy).toHaveBeenLastCalledWith({ x: 924, y: 62, width: 340, height: 170 });
      setBoundsSpy.mockRestore();
    } finally {
      scene.dispose();
    }
  });

  it('[Audit R6 1.2] suppresses false shield_pierce VFX and SFX when unshielded target gains shield later in the same turn', () => {
    const scene = createBootedScene();
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const sfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = createRun(162, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
      });

      const makeKilnPrev = (ally0Shield: number, ally1Shield = 0): BattleView =>
        makeBattleView({
          isBoss: true,
          allies: [
            makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', hp: 80, shield: ally0Shield }),
            makeUnit({ instanceId: 'a1', side: 'ally', row: 'back', hp: 70, shield: ally1Shield }),
          ],
          foes: [
            makeUnit({
              instanceId: 'f0',
              side: 'foe',
              row: 'front',
              isBoss: true,
              hp: 160,
              shield: 16,
              element: 'fire',
            }),
          ],
          bossStage: {
            archetypeId: 'f3_kiln',
            bossName: '灰炉烬主',
            bossTitle: '焚炉古灵',
            clan: 'ember',
            element: 'fire',
            hp: 160,
            maxHp: 220,
            shield: 16,
            phase: 2,
            maxPhases: 2,
            phaseTitle: '炽窑怒燃',
            phaseThresholdsBp: [5000],
            weakness: 0,
            enrageStacks: 0,
            effectiveHostility: 40,
            statuses: [],
            charge: {
              ultimateId: 'kiln_inferno',
              ultimateName: '焚窑天火',
              element: 'fire',
              remainingTurns: 1,
              interruptLabel: '水克/虚弱>=2',
              targetSummary: '我方全体',
              pierceShield: true,
            },
            intentSummary: '焚窑天火',
          },
        });

      // Case 1A: f3_kiln Beat-0 kiln_inferno hits unshielded a0 (prevShield=0) -> Beat-1 a0 casts uni_frost_quill (nextShield=6)
      const kilnFrostNext = makeBattleView({
        isBoss: true,
        allies: [
          makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', hp: 46, shield: 6 }),
          makeUnit({ instanceId: 'a1', side: 'ally', row: 'back', hp: 70, shield: 0 }),
        ],
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isBoss: true, hp: 148, shield: 16, element: 'fire' }),
        ],
        recentEvents: [
          { id: 'sim_200_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 34, effectiveness: 'neutral', label: '34' },
          { id: 'sim_200_2', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 12, effectiveness: 'neutral', label: '12' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 200,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'kiln_inferno', damage: 34, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'boss_ultimate_unleashed', bossUid: 'f0', ultimateId: 'kiln_inferno', element: 'fire', totalDamage: 34, targetsHit: 1 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'uni_frost_quill', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'status_applied', targetUid: 'f0', statusId: 'seal', stacks: 1 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: kilnFrostNext },
        makeKilnPrev(0, 0),
      );
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_200_0')?.[1]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate')?.[0]?.piercesShield).toBeUndefined();

      // Case 1B: f3_kiln Beat-0 AOE kiln_inferno hits unshielded a0 & a1 with real intra-cast
      // status_applied(a0, vulnerable, 2) between a0 and a1 -> Beat-1 a0 casts seal_scroll (nextShield=11 on both)
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const kilnScrollNext = makeBattleView({
        isBoss: true,
        allies: [
          makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', hp: 55, shield: 11 }),
          makeUnit({ instanceId: 'a1', side: 'ally', row: 'back', hp: 45, shield: 11 }),
        ],
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isBoss: true, hp: 160, shield: 16, element: 'fire' }),
        ],
        recentEvents: [
          { id: 'sim_201_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 34, effectiveness: 'neutral', label: '34' },
          { id: 'sim_201_2', kind: 'hit', sourceId: 'f0', targetId: 'a1', value: 34, effectiveness: 'neutral', label: '34' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 201,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'kiln_inferno', damage: 34, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'status_applied', targetUid: 'a0', statusId: 'vulnerable', stacks: 2 },
            { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a1', skillId: 'kiln_inferno', damage: 34, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'status_applied', targetUid: 'a1', statusId: 'vulnerable', stacks: 2 },
            { type: 'boss_ultimate_unleashed', bossUid: 'f0', ultimateId: 'kiln_inferno', element: 'fire', totalDamage: 68, targetsHit: 2 },
            { type: 'heal_resolved', actorUid: 'a0', targetUid: 'a0', amount: 9, resultingHp: 55 },
            { type: 'heal_resolved', actorUid: 'a0', targetUid: 'a1', amount: 9, resultingHp: 45 },
            { type: 'status_applied', targetUid: 'f0', statusId: 'seal', stacks: 1 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: kilnScrollNext },
        makeKilnPrev(0, 0),
      );
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_201_0')?.[1]?.piercesShield).toBeUndefined();
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_201_2')?.[1]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate')?.[0]?.piercesShield).toBeUndefined();

      // Case 1C [R6-1.2-R2]: Beat-0 AoE pierce corrode_pin_rain with intra-cast unit_fainted(f0) between f0 and f1
      // + Beat-1 f1 casts seal_bulwark (nextShield=22 > 0) -> f1 VFX & SFX MUST omit piercesShield: true
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const pinRainPrev = makeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 10, shield: 0, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 60, shield: 0, isActive: false }),
        ],
      });
      const pinRainNext = makeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 0, shield: 0, isActive: false }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'front', hp: 47, shield: 22, isActive: true }),
        ],
        recentEvents: [
          { id: 'sim_205_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 13, effectiveness: 'neutral', label: '13' },
          { id: 'sim_205_2', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 13, effectiveness: 'neutral', label: '13' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 205,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'corrode_pin_rain', damage: 13, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'corrode_pin_rain', damage: 13, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'status_applied', targetUid: 'f1', statusId: 'corrode', stacks: 2 },
            { type: 'status_applied', targetUid: 'a0', statusId: 'seal', stacks: 2 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: pinRainNext },
        pinRainPrev,
      );
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_205_0')?.[1]?.piercesShield).toBeUndefined();
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_205_2')?.[1]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls[0]?.[0]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls[1]?.[0]?.piercesShield).toBeUndefined();

      // Guard against false negatives for Case 1C: if f1 cast seal_bulwark BEFORE Beat-0/1 corrode_pin_rain
      // (status_applied prior to same-cast start), f1 STILL pierces active shield!
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const pinRainAfterBulwarkNext = makeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 0, shield: 0, isActive: false }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'front', hp: 47, shield: 22, isActive: true }),
        ],
        recentEvents: [
          { id: 'sim_206_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 13, effectiveness: 'neutral', label: '13' },
          { id: 'sim_206_3', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 13, effectiveness: 'neutral', label: '13' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 206,
          phase: 'battle',
          lastEvents: [
            { type: 'status_applied', targetUid: 'a0', statusId: 'seal', stacks: 2 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'corrode_pin_rain', damage: 13, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'corrode_pin_rain', damage: 13, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: pinRainAfterBulwarkNext },
        pinRainPrev,
      );
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_206_3')?.[1]?.piercesShield).toBe(true);
      expect(sfxSpy.mock.calls[1]?.[0]?.piercesShield).toBe(true);

      // Case 2: Multi-hit pierce (corrode_smudge Hits 1 & 2) vs unshielded f0 (prevShield=0) -> Beat-1 f0 casts uni_frost_quill (nextShield=6)
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const unshieldedFoePrev = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 60, shield: 0 })],
      });
      const smudgeLaterShieldNext = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 50, shield: 6 })],
        recentEvents: [
          { id: 'sim_202_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 5, effectiveness: 'neutral', label: '5' },
          { id: 'sim_202_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 5, effectiveness: 'neutral', label: '5' },
          { id: 'sim_202_2', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 12, effectiveness: 'neutral', label: '12' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 202,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'corrode_smudge', damage: 5, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'corrode_smudge', damage: 5, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'uni_frost_quill', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: smudgeLaterShieldNext },
        unshieldedFoePrev,
      );
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_202_0')?.[1]?.piercesShield).toBeUndefined();
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_202_1')?.[1]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls[0]?.[0]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls[1]?.[0]?.piercesShield).toBeUndefined();

      // Case 2B: Multi-foe Beat-0 f1 attack + Beat-1 a0 pierce vs unshielded f0 + Beat-2 f0 casts uni_frost_quill -> NO false pierce
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const twoFoePrev = makeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 60, shield: 0 }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 50, shield: 0 }),
        ],
      });
      const twoFoeNext = makeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 46, shield: 6 }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 50, shield: 0 }),
        ],
        recentEvents: [
          { id: 'sim_203_0', kind: 'hit', sourceId: 'f1', targetId: 'a0', value: 8, effectiveness: 'neutral', label: '8' },
          { id: 'sim_203_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'sim_203_2', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 12, effectiveness: 'neutral', label: '12' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 203,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'f1', targetUid: 'a0', skillId: 'echo_bell', damage: 8, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'corrode_prick', damage: 14, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'uni_frost_quill', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: twoFoeNext },
        twoFoePrev,
      );
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_203_1')?.[1]?.piercesShield).toBeUndefined();
      expect(sfxSpy.mock.calls[1]?.[0]?.piercesShield).toBeUndefined();

      // Guard against false negatives: target WITH pre-existing shield (prevShield=12) + Beat-1 uni_frost_quill STILL pierces
      vfxSpy.mockClear();
      sfxSpy.mockClear();
      const shieldedFoePrev = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 60, shield: 12 })],
      });
      const shieldedFoeNext = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 46, shield: 18 })],
        recentEvents: [
          { id: 'sim_204_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'sim_204_1', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 12, effectiveness: 'neutral', label: '12' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 204,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'corrode_prick', damage: 14, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'uni_frost_quill', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: shieldedFoeNext },
        shieldedFoePrev,
      );
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_204_0')?.[1]?.piercesShield).toBe(true);
      expect(sfxSpy.mock.calls[0]?.[0]?.piercesShield).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('[Audit R6 4.1] delays elite_trial_resolved unlock-chime to align with pact bind-success (440ms/160ms) or Beat-1 unit-defeat (235ms) while preserving 0ms explore calls', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const runBase = createRun(163, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        eliteTrialMode: true,
      });
      const firstRelic = CONTENT_PACK.relics[0]!;
      const prevBattle = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 22, shield: 0 })],
      });

      // (4.1a) Pact victory (high_bond_sigil) — full motion: bind_attempt + bind_success (440ms) -> unlock-chime at delaySec: 0.44
      scene.reducedMotion = false;
      scene.battleOutroView = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 22, shield: 0 })],
        recentEvents: [
          { id: 'sim_210_0', kind: 'bind_attempt', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '试契' },
          { id: 'sim_210_1', kind: 'bind_success', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '结契成功' },
        ],
      });
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 210,
          phase: 'explore',
          lastEvents: [
            { type: 'pact_attempted', speciesId: 'corrode_moss', targetUid: 'f0', chanceBp: 8000 },
            { type: 'pact_resolved', speciesId: 'corrode_moss', succeeded: true, chanceBp: 8000, enraged: false },
            {
              type: 'elite_trial_resolved',
              eliteTrialId: 'et_bond_1',
              kind: 'echo_duel',
              rewardKind: 'high_bond_sigil',
              choice: 'accept',
              hostilityDelta: -15,
            },
          ],
        },
        { ...scene.currentVm, phase: 'explore', battle: null },
        prevBattle,
      );
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime', { delaySec: 0.44 });

      // (4.1b) Pact victory (high_bond_sigil) — reduced motion: bind_success (160ms) -> unlock-chime at delaySec: 0.16
      scene.reducedMotion = true;
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 211,
          phase: 'explore',
          lastEvents: [
            { type: 'pact_attempted', speciesId: 'corrode_moss', targetUid: 'f0', chanceBp: 8000 },
            { type: 'pact_resolved', speciesId: 'corrode_moss', succeeded: true, chanceBp: 8000, enraged: false },
            {
              type: 'elite_trial_resolved',
              eliteTrialId: 'et_bond_2',
              kind: 'echo_duel',
              rewardKind: 'high_bond_sigil',
              choice: 'accept',
              hostilityDelta: -15,
            },
          ],
        },
        { ...scene.currentVm, phase: 'explore', battle: null },
        prevBattle,
      );
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime', { delaySec: 0.16 });

      // (4.1c) Beat-1 slay victory (direct relicId): enemy Beat-0 strike + player Beat-1 kill + unit_fainted (235ms) -> unlock-chime at delaySec: 0.235
      scene.reducedMotion = false;
      scene.battleOutroView = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 0, shield: 0 })],
        recentEvents: [
          { id: 'sim_212_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'sim_212_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 28, effectiveness: 'advantage', label: '28' },
        ],
      });
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 212,
          phase: 'explore',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'echo_bell', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_bell', damage: 28, relation: 'advantage', isCrit: false, blockedByShield: 0 },
            { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
            {
              type: 'elite_trial_resolved',
              eliteTrialId: 'et_slay_1',
              kind: 'iron_gauntlet',
              rewardKind: 'rare_relic',
              choice: 'accept',
              relicId: firstRelic.id,
            },
          ],
        },
        { ...scene.currentVm, phase: 'explore', battle: null },
        prevBattle,
      );
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime', { delaySec: 0.235 });

      // (4.1d) Immediate 0ms explore resolution preserves bare playCue('unlock-chime') call
      scene.battleOutroView = null;
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 213,
          phase: 'explore',
          lastEvents: [
            {
              type: 'elite_trial_resolved',
              eliteTrialId: 'et_instant_1',
              kind: 'echo_duel',
              rewardKind: 'rare_relic',
              choice: 'accept',
              relicId: firstRelic.id,
            },
          ],
        },
        { ...scene.currentVm, phase: 'explore', battle: null },
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      const instantCall = cueSpy.mock.calls.find(([c]) => c === 'unlock-chime');
      expect(instantCall).toHaveLength(1);
    } finally {
      scene.dispose();
    }
  });
});
