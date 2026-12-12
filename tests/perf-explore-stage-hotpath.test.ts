import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = { on: () => {}, off: () => {}, keyboard: { on: () => {}, off: () => {} } };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly scale = { on: () => {}, off: () => {} };
      public readonly game = { canvas: null, loop: { running: false } };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
    Scale: { Events: { RESIZE: 'resize' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import type { BossStageHudView } from '../src/render/bossStage';
import { VIEWPORT, type Point2D } from '../src/render/coords';
import * as paletteMod from '../src/render/palette';
import { PALETTE } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type DungeonFloor, type RunState } from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, EnemyIntentView, UiViewModel, UnitView } from '../src/ui/viewModel';

interface CanvasStateSnapshot {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  alpha: number;
  comp: GlobalCompositeOperation;
  fill: string;
  stroke: string;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  miterLimit: number;
  dash: string;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  clipCount: number;
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  measureTextCalls: number;
  nonFiniteCount: number;
  saveCount: number;
  getSaveDepth(): number;
  reset(): void;
}

function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  const rounded = Math.round(v * 1000) / 1000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function fmtStyle(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v !== null && typeof v === 'object' && '__gradTag' in v) {
    return String((v as { readonly __gradTag: string }).__gradTag);
  }
  return String(v);
}

function hashOps(ops: readonly string[]): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < ops.length; i += 1) {
    const line = ops[i]!;
    for (let j = 0; j < line.length; j += 1) {
      h ^= line.charCodeAt(j);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= 10;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${ops.length}:${h.toString(16).padStart(8, '0')}`;
}

function createCanvasRecorder(): CanvasRecorder {
  let saveDepth = 0;
  const state: CanvasStateSnapshot = {
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    e: 0,
    f: 0,
    alpha: 1,
    comp: 'source-over',
    fill: PALETTE.inkDeep,
    stroke: PALETTE.inkDeep,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    dash: '',
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    clipCount: 0,
  };
  const stack: CanvasStateSnapshot[] = [];
  let pathBuf = '';
  let currentDash: number[] = [];

  const rec: CanvasRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    ops: [],
    measureTextCalls: 0,
    nonFiniteCount: 0,
    saveCount: 0,
    getSaveDepth: () => saveDepth,
    reset: () => {
      rec.ops.length = 0;
      rec.measureTextCalls = 0;
      rec.nonFiniteCount = 0;
      rec.saveCount = 0;
      pathBuf = '';
    },
  };

  const checkNums = (...nums: number[]): void => {
    for (let i = 0; i < nums.length; i += 1) {
      if (!Number.isFinite(nums[i]!)) {
        rec.nonFiniteCount += 1;
      }
    }
  };

  const stateTag = (): string =>
    `m=${fmtNum(state.a)},${fmtNum(state.b)},${fmtNum(state.c)},${fmtNum(state.d)},${fmtNum(state.e)},${fmtNum(state.f)}|a=${fmtNum(state.alpha)}|g=${state.comp}|c=${state.clipCount}`;

  const strokeTag = (): string =>
    `s=${state.stroke}|lw=${fmtNum(state.lineWidth)}|lc=${state.lineCap}|lj=${state.lineJoin}|ml=${fmtNum(state.miterLimit)}|d=${state.dash}`;

  const textTag = (): string =>
    `f=${state.font}|ta=${state.textAlign}|tb=${state.textBaseline}`;

  const makeGrad = (kind: string, coords: number[]): CanvasGradient => {
    checkNums(...coords);
    const stops: string[] = [];
    const grad = {
      get __gradTag(): string {
        return `${kind}(${coords.map(fmtNum).join(',')})[${stops.join(';')}]`;
      },
      addColorStop(offset: number, color: string): void {
        checkNums(offset);
        stops.push(`${fmtNum(offset)}:${color}`);
      },
    };
    return grad as unknown as CanvasGradient;
  };

  const ctxObj: Record<string, unknown> = {
    save: () => {
      saveDepth += 1;
      rec.saveCount += 1;
      stack.push({ ...state });
    },
    restore: () => {
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        Object.assign(state, top);
      }
    },
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      checkNums(a, b, c, d, e, f);
      state.a = a;
      state.b = b;
      state.c = c;
      state.d = d;
      state.e = e;
      state.f = f;
    },
    resetTransform: () => {
      state.a = 1;
      state.b = 0;
      state.c = 0;
      state.d = 1;
      state.e = 0;
      state.f = 0;
    },
    translate: (x: number, y: number) => {
      checkNums(x, y);
      state.e += state.a * x + state.c * y;
      state.f += state.b * x + state.d * y;
    },
    scale: (x: number, y: number) => {
      checkNums(x, y);
      state.a *= x;
      state.b *= x;
      state.c *= y;
      state.d *= y;
    },
    rotate: (rad: number) => {
      checkNums(rad);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const { a, b, c, d } = state;
      state.a = a * cos + c * sin;
      state.b = b * cos + d * sin;
      state.c = -a * sin + c * cos;
      state.d = -b * sin + d * cos;
    },
    transform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      checkNums(a, b, c, d, e, f);
      const sa = state.a;
      const sb = state.b;
      const sc = state.c;
      const sd = state.d;
      state.a = sa * a + sc * b;
      state.b = sb * a + sd * b;
      state.c = sa * c + sc * d;
      state.d = sb * c + sd * d;
      state.e += sa * e + sc * f;
      state.f += sb * e + sd * f;
    },
    getTransform: () => ({ a: state.a, b: state.b, c: state.c, d: state.d, e: state.e, f: state.f }),
    setLineDash: (segments: number[]) => {
      for (let i = 0; i < segments.length; i += 1) {
        checkNums(segments[i]!);
      }
      currentDash = segments.slice();
      state.dash = segments.map(fmtNum).join(',');
    },
    getLineDash: () => currentDash.slice(),
    beginPath: () => {
      pathBuf = '';
    },
    closePath: () => {
      pathBuf += 'Z;';
    },
    moveTo: (x: number, y: number) => {
      checkNums(x, y);
      pathBuf += `M${fmtNum(x)},${fmtNum(y)};`;
    },
    lineTo: (x: number, y: number) => {
      checkNums(x, y);
      pathBuf += `L${fmtNum(x)},${fmtNum(y)};`;
    },
    quadraticCurveTo: (cpx: number, cpy: number, x: number, y: number) => {
      checkNums(cpx, cpy, x, y);
      pathBuf += `Q${fmtNum(cpx)},${fmtNum(cpy)},${fmtNum(x)},${fmtNum(y)};`;
    },
    bezierCurveTo: (cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) => {
      checkNums(cp1x, cp1y, cp2x, cp2y, x, y);
      pathBuf += `C${fmtNum(cp1x)},${fmtNum(cp1y)},${fmtNum(cp2x)},${fmtNum(cp2y)},${fmtNum(x)},${fmtNum(y)};`;
    },
    arc: (x: number, y: number, r: number, sa: number, ea: number, ccw?: boolean) => {
      checkNums(x, y, r, sa, ea);
      pathBuf += `A${fmtNum(x)},${fmtNum(y)},${fmtNum(r)},${fmtNum(sa)},${fmtNum(ea)},${ccw ? 1 : 0};`;
    },
    ellipse: (x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number, ccw?: boolean) => {
      checkNums(x, y, rx, ry, rot, sa, ea);
      pathBuf += `E${fmtNum(x)},${fmtNum(y)},${fmtNum(rx)},${fmtNum(ry)},${fmtNum(rot)},${fmtNum(sa)},${fmtNum(ea)},${ccw ? 1 : 0};`;
    },
    rect: (x: number, y: number, w: number, h: number) => {
      checkNums(x, y, w, h);
      pathBuf += `R${fmtNum(x)},${fmtNum(y)},${fmtNum(w)},${fmtNum(h)};`;
    },
    clip: () => {
      state.clipCount += 1;
      rec.ops.push(`clip|${stateTag()}|p=${pathBuf}`);
    },
    clearRect: (x: number, y: number, w: number, h: number) => {
      checkNums(x, y, w, h);
      rec.ops.push(`clearRect|${stateTag()}|${fmtNum(x)},${fmtNum(y)},${fmtNum(w)},${fmtNum(h)}`);
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      checkNums(x, y, w, h);
      rec.ops.push(`fillRect|${stateTag()}|fi=${state.fill}|${fmtNum(x)},${fmtNum(y)},${fmtNum(w)},${fmtNum(h)}`);
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      checkNums(x, y, w, h);
      rec.ops.push(`strokeRect|${stateTag()}|${strokeTag()}|${fmtNum(x)},${fmtNum(y)},${fmtNum(w)},${fmtNum(h)}`);
    },
    fill: () => {
      rec.ops.push(`fill|${stateTag()}|fi=${state.fill}|p=${pathBuf}`);
    },
    stroke: () => {
      rec.ops.push(`stroke|${stateTag()}|${strokeTag()}|p=${pathBuf}`);
    },
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      checkNums(x, y);
      if (maxWidth !== undefined) checkNums(maxWidth);
      rec.ops.push(
        `fillText|${stateTag()}|fi=${state.fill}|${textTag()}|${text}|${fmtNum(x)},${fmtNum(y)}${maxWidth !== undefined ? `,${fmtNum(maxWidth)}` : ''}`,
      );
    },
    strokeText: (text: string, x: number, y: number, maxWidth?: number) => {
      checkNums(x, y);
      if (maxWidth !== undefined) checkNums(maxWidth);
      rec.ops.push(
        `strokeText|${stateTag()}|${strokeTag()}|${textTag()}|${text}|${fmtNum(x)},${fmtNum(y)}${maxWidth !== undefined ? `,${fmtNum(maxWidth)}` : ''}`,
      );
    },
    drawImage: (_src: unknown, ...coords: number[]) => {
      checkNums(...coords);
      rec.ops.push(`drawImage|${stateTag()}|${coords.map(fmtNum).join(',')}`);
    },
    measureText: (text: string) => {
      rec.measureTextCalls += 1;
      return { width: text.length * 7.2 };
    },
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) =>
      makeGrad('lg', [x0, y0, x1, y1]),
    createRadialGradient: (x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) =>
      makeGrad('rg', [x0, y0, r0, x1, y1, r1]),
  };

  Object.defineProperties(ctxObj, {
    font: {
      get: () => state.font,
      set: (val: string) => {
        state.font = String(val);
      },
      enumerable: true,
    },
    globalAlpha: {
      get: () => state.alpha,
      set: (v: number) => {
        checkNums(v);
        state.alpha = v;
      },
    },
    globalCompositeOperation: {
      get: () => state.comp,
      set: (v: GlobalCompositeOperation) => {
        state.comp = v;
      },
    },
    fillStyle: {
      get: () => state.fill,
      set: (v: unknown) => {
        state.fill = fmtStyle(v);
      },
    },
    strokeStyle: {
      get: () => state.stroke,
      set: (v: unknown) => {
        state.stroke = fmtStyle(v);
      },
    },
    lineWidth: {
      get: () => state.lineWidth,
      set: (v: number) => {
        checkNums(v);
        state.lineWidth = v;
      },
    },
    textAlign: {
      get: () => state.textAlign,
      set: (v: CanvasTextAlign) => {
        state.textAlign = v;
      },
    },
    textBaseline: {
      get: () => state.textBaseline,
      set: (v: CanvasTextBaseline) => {
        state.textBaseline = v;
      },
    },
    lineJoin: {
      get: () => state.lineJoin,
      set: (v: CanvasLineJoin) => {
        state.lineJoin = v;
      },
    },
    lineCap: {
      get: () => state.lineCap,
      set: (v: CanvasLineCap) => {
        state.lineCap = v;
      },
    },
    miterLimit: {
      get: () => state.miterLimit,
      set: (v: number) => {
        checkNums(v);
        state.miterLimit = v;
      },
    },
  });

  (rec as { ctx: CanvasRenderingContext2D }).ctx = ctxObj as unknown as CanvasRenderingContext2D;
  return rec;
}

interface StageViewportMetrics {
  readonly tileSize: number;
  readonly originX: number;
  readonly originY: number;
}

interface SceneHotpathAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  elapsedSec: number;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  usingDirectGameCanvas: boolean;
  stageCtx: CanvasRenderingContext2D | null;
  hoveredBackAllyPartyIndex: number | null;
  chasingTrails: Map<string, Array<{ x: number; y: number }>>;
  pactedEncounterIds: Set<string>;
  exploreAutoWalkHead: number;
  exploreAutoWalkLen: number;
  exploreAutoWalkStepX: Int16Array;
  exploreAutoWalkStepY: Int16Array;
  exploreHoverActive: boolean;
  exploreHoverTileX: number;
  exploreHoverTileY: number;
  exploreHoverKind: 'safe' | 'interact' | 'hazard';
  exploreHoverPathLen: number;
  exploreHoverStepX: Int16Array;
  exploreHoverStepY: Int16Array;
  stageTextWidthCtx: CanvasRenderingContext2D | null;
  stageTextWidthCache: Map<string, Map<string, number>>;
  stageTextWidthCount: number;
  backFoeMiniLayoutCtx: CanvasRenderingContext2D | null;
  backFoeMiniLayoutCache: Map<string, unknown>;
  backFoeMiniFastCache: WeakMap<UnitView, unknown>;
  backFoeDeadPlateCache: WeakMap<UnitView, unknown>;
  drawStageFrame(ctx: CanvasRenderingContext2D, vm: UiViewModel, w: number, h: number): void;
  drawEnemyStatusPlate(
    ctx: CanvasRenderingContext2D,
    foe: UnitView,
    intent: EnemyIntentView | null,
    enrageStacks: number,
    effectiveHostility: number,
    isSelectedTarget: boolean,
    baseFloorHostility?: number,
  ): void;
  drawBackFoeMiniPlate(
    ctx: CanvasRenderingContext2D,
    foe: UnitView,
    pos: Point2D,
    intent: EnemyIntentView | null,
    isSelectedTarget: boolean,
    isFrontCleared?: boolean,
    backSnipe?: boolean | readonly string[],
    hostility?: number | null,
    isWarmup?: boolean,
  ): void;
  drawFixedTurnOrderRail(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    primaryFoe: UnitView | null,
    isWarmup?: boolean,
  ): void;
  drawSanctuaryHearths(ctx: CanvasRenderingContext2D, dungeon: DungeonFloor, metrics: StageViewportMetrics, animTime: number): void;
  drawVaultLandmark(ctx: CanvasRenderingContext2D, dungeon: DungeonFloor, metrics: StageViewportMetrics, animTime: number): void;
  drawEliteTrialLandmark(ctx: CanvasRenderingContext2D, dungeon: DungeonFloor, metrics: StageViewportMetrics, animTime: number): void;
  drawAltarLandmark(ctx: CanvasRenderingContext2D, dungeon: DungeonFloor, metrics: StageViewportMetrics, animTime: number): void;
  drawTrapLandmark(ctx: CanvasRenderingContext2D, dungeon: DungeonFloor, metrics: StageViewportMetrics, animTime: number): void;
  drawResolvedRemnants(ctx: CanvasRenderingContext2D, dungeon: DungeonFloor, metrics: StageViewportMetrics): void;
  drawChasingTrails(ctx: CanvasRenderingContext2D, dungeon: DungeonFloor, metrics: StageViewportMetrics): void;
  drawEncounterFloorRing(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    tileSize: number,
    tier: 'common' | 'elite' | 'boss',
    chasing: boolean,
  ): void;
  handleDirectCanvasContextRestored(): void;
  refreshViewModel(): void;
  dispose(): void;
}

function buildRichExploreState(mode: 'autowalk' | 'hover' | 'altar' | 'sanctuary'): RunState {
  const base = createRun(2026, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });
  const d = base.dungeon;
  const visible = d.visible.slice();
  const explored = d.explored.slice();
  for (let i = 0; i < visible.length; i += 1) {
    visible[i] = true;
    explored[i] = true;
  }

  const walkable: Array<{ x: number; y: number }> = [];
  for (let y = 1; y < d.height - 1; y += 1) {
    for (let x = 1; x < d.width - 1; x += 1) {
      if (d.tiles[y * d.width + x] !== 'wall' && (x !== d.stairsPos.x || y !== d.stairsPos.y)) {
        walkable.push({ x, y });
      }
    }
  }
  const pick = (idx: number): { x: number; y: number } => walkable[idx % walkable.length] ?? d.stairsPos;
  const playerPos = pick(0);
  const altarPos = mode === 'altar' ? playerPos : pick(3);
  const sancPos = mode === 'sanctuary' ? playerPos : pick(4);

  return {
    ...base,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    dungeon: {
      ...d,
      playerPos,
      stairsUnlocked: false,
      visible,
      explored,
      sanctuaries: [
        { id: 'sanc_unused', pos: sancPos, used: false },
        { id: 'sanc_spent', pos: pick(5), used: true },
      ],
      vaults: [
        { id: 'vault_open', pos: pick(6), opened: true, alertRadius: 4 },
        { id: 'vault_closed', pos: pick(7), opened: false, alertRadius: 4 },
      ],
      altars: [
        { id: 'altar_unused', pos: altarPos, kind: 'vitality_pact', used: false, hpCostPct: 20 },
        { id: 'altar_spent', pos: pick(8), kind: 'charge_pact', used: true, hpCostPct: 20 },
      ],
      eliteTrials: [
        { id: 'trial_active', pos: pick(9), kind: 'iron_gauntlet', rewardKind: 'rare_relic', resolved: false },
        { id: 'trial_done', pos: pick(10), kind: 'ember_crucible', rewardKind: 'high_bond_sigil', resolved: true },
      ],
      traps: [
        { id: 'trap_spike', kind: 'spike_plate', pos: pick(11), visible: true, triggered: false, disarmed: false },
        { id: 'trap_ember', kind: 'ember_vent', pos: pick(12), visible: true, triggered: false, disarmed: false },
        { id: 'trap_snare', kind: 'corrode_snare', pos: pick(13), visible: true, triggered: false, disarmed: false },
        { id: 'trap_spent', kind: 'spike_plate', pos: pick(14), visible: true, triggered: true, disarmed: false },
      ],
      encounters: [
        { id: 'enc_chase_1', speciesId: 'corrode_moss', tier: 'common', pos: pick(1), resolved: false, aiState: 'chasing', aggroRadius: 4 },
        { id: 'enc_elite_1', speciesId: 'ember_candle', tier: 'elite', pos: pick(2), resolved: false, aiState: 'idle', aggroRadius: 4 },
        { id: 'enc_boss_1', speciesId: 'seal_stele', tier: 'boss', pos: pick(15), resolved: false, aiState: 'idle', aggroRadius: 4 },
        { id: 'enc_pacted', speciesId: 'echo_eave', tier: 'common', pos: pick(16), resolved: true, aiState: 'idle', aggroRadius: 4 },
        { id: 'enc_defeated', speciesId: 'corrode_moss', tier: 'common', pos: pick(17), resolved: true, aiState: 'idle', aggroRadius: 4 },
      ],
    },
  };
}

function buildRichBattleVm(): UiViewModel {
  const baseVm = createPreviewViewModelSource('battle').getSnapshot();
  const baseBattle = baseVm.battle!;
  const richAllies: UnitView[] = baseBattle.allies.map((u, idx) =>
    idx === 0
      ? {
          ...u,
          shield: 14,
          clanTelemetry: {
            corrodeStacks: 1,
            corrodeDefShred: 2,
            corrodeEotDamage: 4,
            sealStacks: 3,
            sealSlow: 2,
            echoStacks: 1,
            pendingEcho: 8,
            emberStacks: 2,
            emberBonusPct: 16,
          },
        }
      : u,
  );
  const richFoes: UnitView[] = baseBattle.foes.map((u, idx) =>
    idx === 0
      ? {
          ...u,
          shield: 18,
          weakness: 2,
          statuses: [
            { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' },
            { id: 'seal', shortLabel: '印', stacks: 3, duration: 2, tone: 'seal' },
            { id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 2, tone: 'debuff' },
          ],
          clanTelemetry: {
            corrodeStacks: 2,
            corrodeDefShred: 4,
            corrodeEotDamage: 8,
            sealStacks: 0,
            sealSlow: 0,
            echoStacks: 0,
            pendingEcho: 0,
            emberStacks: 1,
            emberBonusPct: 8,
          },
        }
      : {
          ...u,
          shield: 6,
          weakness: 1,
          statuses: [{ id: 'ember', shortLabel: '烬', stacks: 1, duration: 2, tone: 'ember' }],
        },
  );
  return {
    ...baseVm,
    battle: {
      ...baseBattle,
      allies: richAllies,
      foes: richFoes,
    },
  };
}

function buildBossVm(battleVm: UiViewModel): UiViewModel {
  const baseBattle = battleVm.battle!;
  const bossStage: BossStageHudView = {
    archetypeId: 'f5_warden_brazier',
    bossName: '炉烬兽',
    bossTitle: '镇渊古炉',
    clan: 'ember',
    element: 'metal',
    hp: 120,
    maxHp: 200,
    shield: 12,
    phase: 1,
    maxPhases: 3,
    phaseTitle: '古炉初燃',
    phaseThresholdsBp: [6500, 3000],
    weakness: 1,
    enrageStacks: 0,
    effectiveHostility: 30,
    statuses: [],
    charge: null,
    intentSummary: null,
  };
  return { ...battleVm, battle: { ...baseBattle, isBoss: true, bossStage } };
}

const scenesToDispose: ExploreScene[] = [];
afterEach(() => {
  while (scenesToDispose.length > 0) scenesToDispose.pop()?.dispose();
  vi.restoreAllMocks();
});

function createScene(): SceneHotpathAccess {
  const scene = new ExploreScene({});
  scenesToDispose.push(scene);
  return scene as unknown as SceneHotpathAccess;
}

describe('ExploreScene stage hotpath: Canvas2D parity, withAlpha/measureText budgets, context-restore cache governance & static redlines', () => {
  it('preserves 100% exact Canvas2D command-stream parity with saveDepth === 0 and 0 non-finite ops across battle, boss, explore (encounters/altar/sanctuary/autowalk/hover), and settlement frames', () => {
    const access = createScene();
    const rec = createCanvasRecorder();
    access.elapsedSec = 1.25;

    const battleVm = buildRichBattleVm();
    const bossVm = buildBossVm(battleVm);
    const settlementVm = createPreviewViewModelSource('settlement').getSnapshot();

    const hashes: Record<string, string> = {};

    // 1. Battle (warm)
    access.currentVm = battleVm;
    access.hoveredBackAllyPartyIndex = 1;
    access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    rec.reset();
    access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.nonFiniteCount).toBe(0);
    hashes.battle = hashOps(rec.ops);

    // 2. Boss (warm)
    access.currentVm = bossVm;
    access.drawStageFrame(rec.ctx, bossVm, VIEWPORT.width, VIEWPORT.height);
    rec.reset();
    access.drawStageFrame(rec.ctx, bossVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.nonFiniteCount).toBe(0);
    hashes.boss = hashOps(rec.ops);

    // 3. Explore (autowalk + encounters + landmarks + chasing trails + remnants)
    const exploreAutowalk = buildRichExploreState('autowalk');
    access.runState = exploreAutowalk;
    access.pactedEncounterIds.add('enc_pacted');
    const chaseEnc = exploreAutowalk.dungeon.encounters[0]!;
    access.chasingTrails.set(chaseEnc.id, [
      { x: chaseEnc.pos.x, y: chaseEnc.pos.y },
      { x: exploreAutowalk.dungeon.playerPos.x, y: exploreAutowalk.dungeon.playerPos.y },
    ]);
    access.exploreAutoWalkHead = 0;
    access.exploreAutoWalkLen = 2;
    access.exploreAutoWalkStepX[0] = exploreAutowalk.dungeon.playerPos.x;
    access.exploreAutoWalkStepY[0] = exploreAutowalk.dungeon.playerPos.y;
    access.exploreAutoWalkStepX[1] = chaseEnc.pos.x;
    access.exploreAutoWalkStepY[1] = chaseEnc.pos.y;
    access.refreshViewModel();
    access.drawStageFrame(rec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
    rec.reset();
    access.drawStageFrame(rec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.nonFiniteCount).toBe(0);
    hashes.exploreAutowalk = hashOps(rec.ops);

    // 4. Explore (hover path preview + altar prompt)
    access.exploreAutoWalkHead = 0;
    access.exploreAutoWalkLen = 0;
    const exploreAltar = buildRichExploreState('altar');
    access.runState = exploreAltar;
    access.exploreHoverActive = true;
    access.exploreHoverTileX = exploreAltar.dungeon.playerPos.x;
    access.exploreHoverTileY = exploreAltar.dungeon.playerPos.y;
    access.exploreHoverKind = 'interact';
    access.exploreHoverPathLen = 2;
    access.exploreHoverStepX[0] = exploreAltar.dungeon.playerPos.x;
    access.exploreHoverStepY[0] = exploreAltar.dungeon.playerPos.y;
    access.exploreHoverStepX[1] = exploreAltar.dungeon.stairsPos.x;
    access.exploreHoverStepY[1] = exploreAltar.dungeon.stairsPos.y;
    access.refreshViewModel();
    access.drawStageFrame(rec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
    rec.reset();
    access.drawStageFrame(rec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.nonFiniteCount).toBe(0);
    hashes.exploreAltarHover = hashOps(rec.ops);

    // 5. Explore (sanctuary prompt)
    access.exploreHoverActive = false;
    const exploreSanctuary = buildRichExploreState('sanctuary');
    access.runState = exploreSanctuary;
    access.refreshViewModel();
    access.drawStageFrame(rec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
    rec.reset();
    access.drawStageFrame(rec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.nonFiniteCount).toBe(0);
    hashes.exploreSanctuary = hashOps(rec.ops);

    // 6. Settlement (warm)
    access.runState = null;
    access.currentVm = settlementVm;
    access.drawStageFrame(rec.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
    rec.reset();
    access.drawStageFrame(rec.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.nonFiniteCount).toBe(0);
    hashes.settlement = hashOps(rec.ops);

    // Locked 100% exact Canvas2D command-stream hashes synced after #60 (ffe61623) Pass-3 2D clip-span coalescing
    // (independently verified: 0 non-clip op diffs across all 24,582 ops; only the 2 Pass-3 walkable/wall clip paths coalesced).
    expect(hashes).toEqual({
      battle: '2074:7730e7dc',
      boss: '2059:5a376573',
      exploreAutowalk: '5161:ccde8ed7',
      exploreAltarHover: '5159:ea0eab23',
      exploreSanctuary: '5159:15dbccac',
      settlement: '4970:365a4b4e',
    });
  });

  it('slashes per-frame withAlpha() and keeps steady-state warm measureText() === 0 across battle, boss, explore, and settlement hot paths', () => {
    const access = createScene();
    const rec = createCanvasRecorder();
    access.elapsedSec = 1.25;

    const battleVm = buildRichBattleVm();
    const bossVm = buildBossVm(battleVm);
    const settlementVm = createPreviewViewModelSource('settlement').getSnapshot();
    const exploreState = buildRichExploreState('sanctuary');

    const foeFront = battleVm.battle!.foes[0]!;
    const foeBack = battleVm.battle!.foes[1]!;
    const leadIntent = battleVm.battle!.enemyIntents?.[0] ?? null;
    const backIntent = battleVm.battle!.enemyIntents?.[1] ?? null;
    const metrics: StageViewportMetrics = { tileSize: 48, originX: 40, originY: 40 };

    // Warm all paths once (including exact direct-helper call arguments)
    access.currentVm = battleVm;
    access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    access.drawEnemyStatusPlate(rec.ctx, foeFront, leadIntent, 0, 12, true, 4);
    access.drawBackFoeMiniPlate(rec.ctx, foeBack, { x: 960, y: 240 }, backIntent, false, false, ['J'], null, false);
    access.drawFixedTurnOrderRail(rec.ctx, battleVm.battle!, foeFront, false);
    access.currentVm = bossVm;
    access.drawStageFrame(rec.ctx, bossVm, VIEWPORT.width, VIEWPORT.height);
    access.runState = exploreState;
    access.pactedEncounterIds.add('enc_pacted');
    const chaseEnc = exploreState.dungeon.encounters[0]!;
    access.chasingTrails.set(chaseEnc.id, [
      { x: chaseEnc.pos.x, y: chaseEnc.pos.y },
      { x: exploreState.dungeon.playerPos.x, y: exploreState.dungeon.playerPos.y },
    ]);
    access.refreshViewModel();
    access.drawStageFrame(rec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
    access.runState = null;
    access.currentVm = settlementVm;
    access.drawStageFrame(rec.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);

    const withAlphaSpy = vi.spyOn(paletteMod, 'withAlpha');

    // 1. Direct ExploreScene hot battle plate + rail sub-renderers
    // (RED-BEFORE: 9 withAlpha -> GREEN-AFTER: 0 in statusPlate+rail, <=2 in backFoeMiniPlate locked by r64-audit-fixes)
    withAlphaSpy.mockClear();
    rec.reset();
    access.drawEnemyStatusPlate(rec.ctx, foeFront, leadIntent, 0, 12, true, 4);
    access.drawFixedTurnOrderRail(rec.ctx, battleVm.battle!, foeFront, false);
    const primaryPlateAndRailWithAlpha = withAlphaSpy.mock.calls.length;
    withAlphaSpy.mockClear();
    access.drawBackFoeMiniPlate(rec.ctx, foeBack, { x: 960, y: 240 }, backIntent, false, false, ['J'], null, false);
    const backFoeMiniPlateWithAlpha = withAlphaSpy.mock.calls.length;
    const battlePlateMeasureText = rec.measureTextCalls;

    // 2. Direct ExploreScene explore landmark/trail/ring helpers (calm mode: RED-BEFORE 44 withAlpha -> GREEN-AFTER 0)
    access.reducedMotion = true;
    withAlphaSpy.mockClear();
    rec.reset();
    access.drawSanctuaryHearths(rec.ctx, exploreState.dungeon, metrics, 1.25);
    access.drawVaultLandmark(rec.ctx, exploreState.dungeon, metrics, 1.25);
    access.drawEliteTrialLandmark(rec.ctx, exploreState.dungeon, metrics, 1.25);
    access.drawAltarLandmark(rec.ctx, exploreState.dungeon, metrics, 1.25);
    access.drawTrapLandmark(rec.ctx, exploreState.dungeon, metrics, 1.25);
    access.drawResolvedRemnants(rec.ctx, exploreState.dungeon, metrics);
    access.drawChasingTrails(rec.ctx, exploreState.dungeon, metrics);
    access.drawEncounterFloorRing(rec.ctx, 200, 200, 48, 'common', true);
    access.drawEncounterFloorRing(rec.ctx, 260, 200, 48, 'boss', false);
    access.drawEncounterFloorRing(rec.ctx, 320, 200, 48, 'elite', false);
    access.drawEncounterFloorRing(rec.ctx, 380, 200, 48, 'common', false);
    const exploreHelpersCalmWithAlpha = withAlphaSpy.mock.calls.length;

    // 3. Direct ExploreScene explore helpers in full animated motion (RED-BEFORE 44 -> GREEN-AFTER <= 13 animated-pulse only)
    access.reducedMotion = false;
    withAlphaSpy.mockClear();
    rec.reset();
    access.drawSanctuaryHearths(rec.ctx, exploreState.dungeon, metrics, 1.25);
    access.drawVaultLandmark(rec.ctx, exploreState.dungeon, metrics, 1.25);
    access.drawEliteTrialLandmark(rec.ctx, exploreState.dungeon, metrics, 1.25);
    access.drawAltarLandmark(rec.ctx, exploreState.dungeon, metrics, 1.25);
    access.drawTrapLandmark(rec.ctx, exploreState.dungeon, metrics, 1.25);
    access.drawResolvedRemnants(rec.ctx, exploreState.dungeon, metrics);
    access.drawChasingTrails(rec.ctx, exploreState.dungeon, metrics);
    access.drawEncounterFloorRing(rec.ctx, 200, 200, 48, 'common', true);
    access.drawEncounterFloorRing(rec.ctx, 260, 200, 48, 'boss', false);
    access.drawEncounterFloorRing(rec.ctx, 320, 200, 48, 'elite', false);
    access.drawEncounterFloorRing(rec.ctx, 380, 200, 48, 'common', false);
    const exploreHelpersAnimatedWithAlpha = withAlphaSpy.mock.calls.length;

    // 4. Full warm drawStageFrame across Battle, Boss, Explore, Settlement (full motion)
    access.currentVm = battleVm;
    withAlphaSpy.mockClear();
    rec.reset();
    access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    const warmBattleWithAlpha = withAlphaSpy.mock.calls.length;
    const warmBattleMeasureText = rec.measureTextCalls;

    access.currentVm = bossVm;
    withAlphaSpy.mockClear();
    rec.reset();
    access.drawStageFrame(rec.ctx, bossVm, VIEWPORT.width, VIEWPORT.height);
    const warmBossWithAlpha = withAlphaSpy.mock.calls.length;
    const warmBossMeasureText = rec.measureTextCalls;

    access.runState = exploreState;
    access.refreshViewModel();
    withAlphaSpy.mockClear();
    rec.reset();
    access.drawStageFrame(rec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
    const warmExploreWithAlpha = withAlphaSpy.mock.calls.length;
    const warmExploreMeasureText = rec.measureTextCalls;

    access.runState = null;
    access.currentVm = settlementVm;
    withAlphaSpy.mockClear();
    rec.reset();
    access.drawStageFrame(rec.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
    const warmSettlementWithAlpha = withAlphaSpy.mock.calls.length;
    const warmSettlementMeasureText = rec.measureTextCalls;

    // Strict RED-BEFORE -> GREEN-AFTER budgets:
    // Primary battle plate & rail must execute ZERO withAlpha(); backFoeMiniPlate keeps only the 2 borderStrong dividers locked by r64-audit-fixes; steady-state measureText() === 0
    expect(primaryPlateAndRailWithAlpha).toBe(0);
    expect(backFoeMiniPlateWithAlpha).toBeLessThanOrEqual(2);
    expect(battlePlateMeasureText).toBe(0);
    // ExploreScene landmark/trail/ring helpers: 0 in calm mode (down from 44), <= 13 in full animated motion (down from 44)
    expect(exploreHelpersCalmWithAlpha).toBe(0);
    expect(exploreHelpersAnimatedWithAlpha).toBeLessThanOrEqual(13);
    // Full warm drawStageFrame withAlpha counts must stay strictly below baseline
    // (RED-BEFORE: battle=3746, boss=3739, explore=3711, settlement=3671; +2 in battle for r64-audit-fixes back-foe dividers)
    expect(warmBattleWithAlpha).toBeLessThanOrEqual(3712);
    expect(warmBossWithAlpha).toBeLessThanOrEqual(3712);
    expect(warmExploreWithAlpha).toBeLessThanOrEqual(3685);
    expect(warmSettlementWithAlpha).toBeLessThanOrEqual(3667);
    // Steady-state warm measureText() across battle, boss, explore, settlement must stay 0
    expect(warmBattleMeasureText).toBe(0);
    expect(warmBossMeasureText).toBe(0);
    expect(warmExploreMeasureText).toBe(0);
    expect(warmSettlementMeasureText).toBe(0);
  });

  it('clears text-width and back-foe layout caches on handleDirectCanvasContextRestored() and dispose()', () => {
    const access = createScene();
    const rec = createCanvasRecorder();
    const battleVm = buildRichBattleVm();

    access.usingDirectGameCanvas = true;
    access.stageCtx = rec.ctx;
    access.currentVm = battleVm;
    access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);

    expect(access.stageTextWidthCache.size).toBeGreaterThan(0);
    expect(access.stageTextWidthCount).toBeGreaterThan(0);
    expect(access.stageTextWidthCtx).toBe(rec.ctx);
    expect(access.backFoeMiniLayoutCache.size).toBeGreaterThan(0);
    expect(access.backFoeMiniLayoutCtx).toBe(rec.ctx);

    // Context restore must flush all cached canvas text metrics & layout entries so post-restore font metrics re-measure cleanly
    access.handleDirectCanvasContextRestored();
    expect(access.stageTextWidthCache.size).toBe(0);
    expect(access.stageTextWidthCount).toBe(0);
    expect(access.stageTextWidthCtx).toBeNull();
    expect(access.backFoeMiniLayoutCache.size).toBe(0);
    expect(access.backFoeMiniLayoutCtx).toBeNull();

    // Next frame after restore re-populates cache and stays bounded
    rec.reset();
    access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.measureTextCalls).toBeGreaterThan(0);
    expect(access.stageTextWidthCount).toBeGreaterThan(0);
    expect(access.stageTextWidthCount).toBeLessThanOrEqual(256);

    // dispose() clears all caches
    access.dispose();
    expect(access.stageTextWidthCache.size).toBe(0);
    expect(access.stageTextWidthCount).toBe(0);
    expect(access.stageTextWidthCtx).toBeNull();
    expect(access.backFoeMiniLayoutCache.size).toBe(0);
    expect(access.backFoeMiniLayoutCtx).toBeNull();
  });

  it('enforces static redlines and locked syncEliteTrialOverlay contract', () => {
    const anyRe = new RegExp(':\\s*an' + 'y\\b|\\bas\\s+an' + 'y\\b|<an' + 'y>');
    const explorePath = path.resolve(__dirname, '../src/scenes/ExploreScene.ts');
    const testPath = path.resolve(__dirname, './perf-explore-stage-hotpath.test.ts');
    const exploreSrc = fs.readFileSync(explorePath, 'utf8');

    expect(exploreSrc).toContain('this.eliteTrialModal?.update(');

    for (const filePath of [explorePath, testPath]) {
      const src = fs.readFileSync(filePath, 'utf8');
      expect(src).not.toContain('Math.' + 'random');
      expect(src).not.toMatch(/shadowBlur\s*=/);
      expect(src).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      expect(src).not.toContain('@ts-' + 'ignore');
      expect(src).not.toContain('@ts-' + 'expect-error');
      expect(src).not.toContain('eslint-' + 'disable');
      expect(src).not.toMatch(anyRe);
      expect(findForbiddenTerm(src)).toBeNull();
    }
  });
});
