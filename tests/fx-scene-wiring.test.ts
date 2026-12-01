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
import type { DungeonRenderView } from '../src/render/tiles';
import type { BattleVfxDirector, VfxTriggerContext } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type DungeonFloor, type EncounterTier, type RunState, type TrapKind } from '../src/sim/index';
import type { BattleEventView, BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

interface RecordedCanvasOp {
  readonly kind: 'stroke' | 'fill' | 'arc' | 'moveTo' | 'lineTo';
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
  audio: NightcodexAudio;
  elapsedSec: number;
  stageDirty: boolean;
  reducedMotion: boolean;
  reducedStimulus: boolean;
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
  stageCtx: CanvasRenderingContext2D | null;
  stageTexture: { refresh(): void } | null;
  battleEntrance: { getSnapshot(): unknown; drawOverlay(ctx: CanvasRenderingContext2D, w: number, h: number): void };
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
      vi.spyOn(scene.vfx, 'getUnitTransform').mockReturnValue({
        offsetX: 6,
        offsetY: -4,
        scaleX: 1,
        scaleY: 1,
        hitFlash: 0,
        alpha: 0.72,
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
      vi.spyOn(scene.vfx, 'getUnitTransform').mockReturnValue({
        offsetX: 0,
        offsetY: 0,
        scaleX: 1,
        scaleY: 1,
        hitFlash: 0,
        alpha: 1,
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

      // 4) Boss floor descent plays boss-gong + delayed playLevelUpCue(0.18)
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
      expect(cueSpy).toHaveBeenCalledWith('boss-gong');
      expect(levelUpAudioSpy).toHaveBeenCalledWith(0.18);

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

      // Multi-hit hit-light audio delays (idx 5 raw = 0.60 + 0.275 = 0.875) MUST clamp to <= 0.85s
      expect(elemSfxSpy).toHaveBeenCalledTimes(6);
      for (const [params] of elemSfxSpy.mock.calls) {
        if (params.delaySec !== undefined) {
          expect(params.delaySec).toBeLessThanOrEqual(0.85);
        }
      }
      expect(elemSfxSpy.mock.calls[5]?.[0]?.delaySec).toBeCloseTo(0.85, 4);
      for (const call of battleAudioSpy.mock.calls) {
        const delaySec = call[2];
        if (delaySec !== undefined) {
          expect(delaySec).toBeLessThanOrEqual(0.85);
        }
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
      vi.spyOn(scene.vfx, 'getUnitTransform').mockReturnValue({
        offsetX: 0,
        offsetY: 0,
        scaleX: 0.8,
        scaleY: 0.8,
        hitFlash: 0,
        alpha: 0.65,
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
});
