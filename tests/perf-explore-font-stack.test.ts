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
import { VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RunState } from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

interface RecordedTextOp {
  readonly op: 'fillText' | 'strokeText' | 'measureText';
  readonly text: string;
  readonly font: string;
}

interface FontRecorder {
  readonly ctx: CanvasRenderingContext2D;
  fontReadCount: number;
  fontWriteCount: number;
  readonly textOps: RecordedTextOp[];
  throwOnFillTextMatch: string | null;
  setExternalFontRaw(font: string): void;
  getSaveDepth(): number;
  reset(): void;
}

function canonicalizeBlinkFont(raw: string): string {
  return raw.replace(/"([A-Za-z0-9_-]+)"/g, '$1');
}

function hashTextOps(ops: readonly RecordedTextOp[]): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < ops.length; i += 1) {
    const entry = ops[i]!;
    const line = `${entry.op}|${entry.text}|${entry.font}\n`;
    for (let j = 0; j < line.length; j += 1) {
      h ^= line.charCodeAt(j);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  }
  return `${ops.length}:${h.toString(16).padStart(8, '0')}`;
}

function createFontRecorder(initialFont = '10px sans-serif'): FontRecorder {
  let saveDepth = 0;
  let currentFont = canonicalizeBlinkFont(initialFont);
  let currentAlpha = 1;
  let currentFill: string | CanvasGradient | CanvasPattern = PALETTE.inkDeep;
  let currentStroke: string | CanvasGradient | CanvasPattern = PALETTE.inkDeep;
  let currentLineWidth = 1;
  let currentTextAlign: CanvasTextAlign = 'start';
  let currentTextBaseline: CanvasTextBaseline = 'alphabetic';
  let currentLineJoin: CanvasLineJoin = 'miter';
  let currentLineCap: CanvasLineCap = 'butt';
  let currentMiterLimit = 10;
  const stack: Array<{
    font: string; alpha: number;
    fill: string | CanvasGradient | CanvasPattern; stroke: string | CanvasGradient | CanvasPattern;
    lineWidth: number; textAlign: CanvasTextAlign; textBaseline: CanvasTextBaseline;
    lineJoin: CanvasLineJoin; lineCap: CanvasLineCap; miterLimit: number;
  }> = [];

  const rec: FontRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    fontReadCount: 0,
    fontWriteCount: 0,
    textOps: [],
    throwOnFillTextMatch: null,
    setExternalFontRaw: (font: string) => { currentFont = canonicalizeBlinkFont(font); },
    getSaveDepth: () => saveDepth,
    reset: () => { rec.fontReadCount = 0; rec.fontWriteCount = 0; rec.textOps.length = 0; },
  };

  const noopGrad = { addColorStop: () => {} } as unknown as CanvasGradient;
  const ctxObj: Record<string, unknown> = {
    save: () => {
      saveDepth += 1;
      stack.push({
        font: currentFont, alpha: currentAlpha, fill: currentFill, stroke: currentStroke,
        lineWidth: currentLineWidth, textAlign: currentTextAlign, textBaseline: currentTextBaseline,
        lineJoin: currentLineJoin, lineCap: currentLineCap, miterLimit: currentMiterLimit,
      });
    },
    restore: () => {
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        currentFont = top.font; currentAlpha = top.alpha; currentFill = top.fill;
        currentStroke = top.stroke; currentLineWidth = top.lineWidth; currentTextAlign = top.textAlign;
        currentTextBaseline = top.textBaseline; currentLineJoin = top.lineJoin;
        currentLineCap = top.lineCap; currentMiterLimit = top.miterLimit;
      }
    },
    setTransform: () => {}, translate: () => {}, scale: () => {}, rotate: () => {}, transform: () => {},
    clearRect: () => {}, fillRect: () => {}, strokeRect: () => {}, beginPath: () => {}, closePath: () => {},
    moveTo: () => {}, lineTo: () => {}, arc: () => {}, ellipse: () => {}, rect: () => {},
    quadraticCurveTo: () => {}, bezierCurveTo: () => {}, fill: () => {}, stroke: () => {}, clip: () => {},
    drawImage: () => {}, setLineDash: () => {}, getLineDash: () => [],
    createLinearGradient: () => noopGrad, createRadialGradient: () => noopGrad,
    measureText: (text: string) => {
      rec.textOps.push({ op: 'measureText', text, font: currentFont });
      return { width: text.length * 7.2 };
    },
    fillText: (text: string) => {
      if (rec.throwOnFillTextMatch !== null && text.includes(rec.throwOnFillTextMatch)) {
        throw new Error('simulated mid-frame fillText failure');
      }
      rec.textOps.push({ op: 'fillText', text, font: currentFont });
    },
    strokeText: (text: string) => { rec.textOps.push({ op: 'strokeText', text, font: currentFont }); },
  };

  Object.defineProperties(ctxObj, {
    font: {
      get: () => { rec.fontReadCount += 1; return currentFont; },
      set: (val: string) => { rec.fontWriteCount += 1; currentFont = canonicalizeBlinkFont(String(val)); },
      enumerable: true,
    },
    globalAlpha: { get: () => currentAlpha, set: (v: number) => { currentAlpha = v; } },
    fillStyle: { get: () => currentFill, set: (v: string | CanvasGradient | CanvasPattern) => { currentFill = v; } },
    strokeStyle: { get: () => currentStroke, set: (v: string | CanvasGradient | CanvasPattern) => { currentStroke = v; } },
    lineWidth: { get: () => currentLineWidth, set: (v: number) => { currentLineWidth = v; } },
    textAlign: { get: () => currentTextAlign, set: (v: CanvasTextAlign) => { currentTextAlign = v; } },
    textBaseline: { get: () => currentTextBaseline, set: (v: CanvasTextBaseline) => { currentTextBaseline = v; } },
    lineJoin: { get: () => currentLineJoin, set: (v: CanvasLineJoin) => { currentLineJoin = v; } },
    lineCap: { get: () => currentLineCap, set: (v: CanvasLineCap) => { currentLineCap = v; } },
    miterLimit: { get: () => currentMiterLimit, set: (v: number) => { currentMiterLimit = v; } },
  });

  (rec as { ctx: CanvasRenderingContext2D }).ctx = ctxObj as unknown as CanvasRenderingContext2D;
  return rec;
}

interface SceneFontAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  stageFontTrackCtx?: CanvasRenderingContext2D | null;
  stageFontTrackedCanonical?: string | null;
  stageFontStack?: Array<string | null>;
  stageFontStackDepth?: number;
  secretRevealBurst?: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  vfx: {
    draw(ctx: CanvasRenderingContext2D, width: number, height: number, layer?: 'all' | 'world' | 'overlay'): void;
    getActiveEffectCount(): number;
  };
  drawStageFrame(ctx: CanvasRenderingContext2D, vm: UiViewModel, w: number, h: number): void;
  drawStageFrameBody(ctx: CanvasRenderingContext2D, vm: UiViewModel, w: number, h: number): void;
  saveStageCtxFont(ctx: CanvasRenderingContext2D): void;
  restoreStageCtxFont(ctx: CanvasRenderingContext2D): void;
  invalidateTrackedStageFont(): void;
  drawFixedTurnOrderRail(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    primaryFoe: unknown,
    isWarmup?: boolean,
  ): void;
  setCtxFont(ctx: CanvasRenderingContext2D, font: string): void;
  refreshViewModel(): void;
  dispose(): void;
}

const FONT_MONO_12 = '600 12px "JetBrains Mono", "Cascadia Mono", "Consolas", ui-monospace, monospace';
const FONT_MONO_12_BOLD = '700 12px "JetBrains Mono", "Cascadia Mono", "Consolas", ui-monospace, monospace';
const FONT_SANS_12_BOLD = '700 12px "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';

function buildExploreState(onSanctuary = false): RunState {
  const base = createRun(2025, {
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
  let px = d.stairsPos.x;
  let py = d.stairsPos.y;
  if (onSanctuary) {
    for (let y = 1; y < d.height - 1; y += 1) {
      for (let x = 1; x < d.width - 1; x += 1) {
        if (d.tiles[y * d.width + x] !== 'wall' && (x !== d.stairsPos.x || y !== d.stairsPos.y)) {
          px = x; py = y; break;
        }
      }
      if (px !== d.stairsPos.x || py !== d.stairsPos.y) break;
    }
  }
  const nearSpots: Array<{ x: number; y: number }> = [];
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const nx = px + dx; const ny = py + dy;
      if (nx > 0 && nx < d.width - 1 && ny > 0 && ny < d.height - 1 && d.tiles[ny * d.width + nx] !== 'wall') {
        nearSpots.push({ x: nx, y: ny });
      }
    }
  }
  const p0 = nearSpots[0] ?? { x: px, y: py };
  const p1 = nearSpots[1] ?? p0;
  const p2 = nearSpots[2] ?? p1;
  return {
    ...base,
    dungeon: {
      ...d,
      playerPos: { x: px, y: py },
      stairsUnlocked: true,
      visible,
      explored,
      sanctuaries: onSanctuary ? [{ id: 'sanc_1', pos: { x: px, y: py }, used: false }] : d.sanctuaries,
      encounters: [
        { id: 'enc_chase_1', speciesId: 'corrode_moss', tier: 'common', pos: p0, resolved: false, aiState: 'chasing', aggroRadius: 4 },
        { id: 'enc_chase_2', speciesId: 'ember_candle', tier: 'elite', pos: p1, resolved: false, aiState: 'chasing', aggroRadius: 4 },
        { id: 'enc_boss_1', speciesId: 'seal_stele', tier: 'boss', pos: p2, resolved: false, aiState: 'idle', aggroRadius: 4 },
      ],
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
  const bossBattle: BattleView = { ...baseBattle, isBoss: true, bossStage };
  return { ...battleVm, battle: bossBattle };
}

const scenesToDispose: ExploreScene[] = [];
afterEach(() => {
  while (scenesToDispose.length > 0) scenesToDispose.pop()?.dispose();
  vi.restoreAllMocks();
});

function createScene(): SceneFontAccess {
  const scene = new ExploreScene({});
  scenesToDispose.push(scene);
  return scene as unknown as SceneFontAccess;
}

describe('ExploreScene font-stack optimization: parity, >=70% getter read reduction & safety', () => {
  it('cuts ctx.font getter reads by >=70% on steady-state battle, boss, and explore drawStageFrame renders while preserving 100% exact effective ctx.font on every fillText/strokeText/measureText', () => {
    const access = createScene();
    const rec = createFontRecorder(FONT_MONO_12);
    const battleVm = createPreviewViewModelSource('battle').getSnapshot();
    const bossVm = buildBossVm(battleVm);
    const settlementVm = createPreviewViewModelSource('settlement').getSnapshot();
    const exploreState = buildExploreState(false);
    const sanctuaryState = buildExploreState(true);

    // 100% exact parity against live-read reference scene (untracked baseline path) across ALL cold + warm modes
    const refAccess = createScene();
    (refAccess as unknown as Record<string, unknown>).stageFontStack = null;
    const refRec = createFontRecorder(FONT_MONO_12);
    const runAllModes = (
      target: SceneFontAccess,
      recorder: FontRecorder,
    ): {
      cold: Record<string, RecordedTextOp[]>;
      warm: Record<string, RecordedTextOp[]>;
      reads: Record<string, number>;
      battleWrites: number;
    } => {
      const cold: Record<string, RecordedTextOp[]> = {};
      const warm: Record<string, RecordedTextOp[]> = {};
      const reads: Record<string, number> = {};
      target.currentVm = battleVm;
      recorder.reset();
      target.drawStageFrame(recorder.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
      cold.battle = [...recorder.textOps];

      recorder.reset();
      target.drawStageFrame(recorder.ctx, bossVm, VIEWPORT.width, VIEWPORT.height);
      cold.boss = [...recorder.textOps];

      recorder.reset();
      target.drawStageFrame(recorder.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
      cold.settlement = [...recorder.textOps];

      target.runState = exploreState;
      target.refreshViewModel();
      recorder.reset();
      target.drawStageFrame(recorder.ctx, target.currentVm, VIEWPORT.width, VIEWPORT.height);
      cold.explore = [...recorder.textOps];

      target.runState = sanctuaryState;
      target.refreshViewModel();
      recorder.reset();
      target.drawStageFrame(recorder.ctx, target.currentVm, VIEWPORT.width, VIEWPORT.height);
      cold.sanctuary = [...recorder.textOps];

      target.currentVm = battleVm;
      recorder.reset();
      target.drawStageFrame(recorder.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
      reads.battle = recorder.fontReadCount;
      const battleWrites = recorder.fontWriteCount;
      warm.battle = [...recorder.textOps];

      recorder.reset();
      target.drawStageFrame(recorder.ctx, bossVm, VIEWPORT.width, VIEWPORT.height);
      reads.boss = recorder.fontReadCount;
      warm.boss = [...recorder.textOps];

      recorder.reset();
      target.drawStageFrame(recorder.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
      reads.settlement = recorder.fontReadCount;
      warm.settlement = [...recorder.textOps];

      target.runState = exploreState;
      target.refreshViewModel();
      recorder.reset();
      target.drawStageFrame(recorder.ctx, target.currentVm, VIEWPORT.width, VIEWPORT.height);
      reads.explore = recorder.fontReadCount;
      warm.explore = [...recorder.textOps];

      target.runState = sanctuaryState;
      target.refreshViewModel();
      recorder.reset();
      target.drawStageFrame(recorder.ctx, target.currentVm, VIEWPORT.width, VIEWPORT.height);
      reads.sanctuary = recorder.fontReadCount;
      warm.sanctuary = [...recorder.textOps];

      return { cold, warm, reads, battleWrites };
    };

    const opt = runAllModes(access, rec);
    const ref = runAllModes(refAccess, refRec);

    for (const key of ['battle', 'boss', 'settlement', 'explore', 'sanctuary'] as const) {
      expect(opt.cold[key]).toEqual(ref.cold[key]);
      expect(opt.warm[key]).toEqual(ref.warm[key]);
    }
    expect(hashTextOps(opt.cold.battle!)).toBe('47:e1db4148');
    expect(hashTextOps(opt.cold.boss!)).toBe('53:06ae8655');
    expect(hashTextOps(opt.cold.settlement!)).toBe('9:6465a44e');
    expect(hashTextOps(opt.warm.battle!)).toBe('37:829dfc18');
    expect(hashTextOps(opt.warm.boss!)).toBe('44:c25b1e27');
    expect(hashTextOps(opt.warm.settlement!)).toBe('8:afd0adf5');
    expect(opt.battleWrites).toBeLessThanOrEqual(6);
    expect(rec.getSaveDepth()).toBe(0);

    const battleOps = opt.warm.battle!;
    const bossOps = opt.warm.boss!;
    const settlementOps = opt.warm.settlement!;
    const exploreOps = opt.warm.explore!;
    const sanctuaryOps = opt.warm.sanctuary!;
    const battleReads = opt.reads.battle!;
    const bossReads = opt.reads.boss!;
    const exploreReads = opt.reads.explore!;
    const sanctuaryReads = opt.reads.sanctuary!;
    const settlementReads = opt.reads.settlement!;

    // External font mutation between frames MUST produce 100% identical effective ctx.font on EVERY text op
    rec.setExternalFontRaw('24px serif');
    access.currentVm = battleVm;
    rec.reset();
    access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.textOps).toEqual(battleOps);

    rec.setExternalFontRaw('24px serif');
    rec.reset();
    access.drawStageFrame(rec.ctx, bossVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.textOps).toEqual(bossOps);

    rec.setExternalFontRaw('24px serif');
    rec.reset();
    access.drawStageFrame(rec.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.textOps).toEqual(settlementOps);

    rec.setExternalFontRaw('24px serif');
    access.runState = exploreState;
    access.refreshViewModel();
    rec.reset();
    access.drawStageFrame(rec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.textOps).toEqual(exploreOps);

    rec.setExternalFontRaw('24px serif');
    access.runState = sanctuaryState;
    access.refreshViewModel();
    rec.reset();
    access.drawStageFrame(rec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.textOps).toEqual(sanctuaryOps);

    // Adversarial sub-renderer font leak without save/restore crossing the battle-camera restore() boundary
    // MUST NOT poison stageFontTrackedCanonical and MUST preserve 100% exact drawFixedTurnOrderRail font parity
    const origVfxDraw = access.vfx.draw.bind(access.vfx);
    const origDrawRail = access.drawFixedTurnOrderRail.bind(access);
    let leakedWorldFont = '26px serif';
    let railEntryTrackedFont: string | null | undefined = undefined;
    let railOpsSlice: RecordedTextOp[] = [];
    vi.spyOn(access.vfx, 'draw').mockImplementation((ctx, w, h, layer) => {
      origVfxDraw(ctx, w, h, layer);
      if (layer === 'world' || layer === 'all') rec.setExternalFontRaw(leakedWorldFont);
    });
    vi.spyOn(access, 'drawFixedTurnOrderRail').mockImplementation((ctx, battle, primaryFoe, isWarmup) => {
      railEntryTrackedFont = access.stageFontTrackedCanonical;
      const startIdx = rec.textOps.length;
      origDrawRail(ctx, battle, primaryFoe, isWarmup);
      railOpsSlice = rec.textOps.slice(startIdx);
    });

    // Capture exact expected drawFixedTurnOrderRail text ops from clean reference path
    const expectedBattleRailOps = battleOps.slice(battleOps.findIndex((op) => op.text === '我' || op.text === '敌'));
    expect(expectedBattleRailOps.length).toBeGreaterThan(0);

    // Case 1: vfx.draw('world') leaks '26px serif' across battle-camera restore() (restoring pre-frame '24px serif')
    leakedWorldFont = '26px serif';
    rec.setExternalFontRaw('24px serif');
    access.currentVm = battleVm;
    rec.reset();
    access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    expect(railEntryTrackedFont).not.toBe('26px serif');
    if (railEntryTrackedFont !== undefined) {
      expect(
        railEntryTrackedFont === null || railEntryTrackedFont === canonicalizeBlinkFont('24px serif'),
      ).toBe(true);
    }
    expect(railOpsSlice).toEqual(expectedBattleRailOps);
    expect(railOpsSlice.some((op) => (op.text === '我' || op.text === '敌') && op.font === canonicalizeBlinkFont(FONT_SANS_12_BOLD))).toBe(true);
    expect(railOpsSlice.some((op) => op.text === '›' && op.font === canonicalizeBlinkFont(FONT_MONO_12))).toBe(true);
    expect(rec.textOps).toEqual(battleOps);
    expect(rec.getSaveDepth()).toBe(0);

    // Case 2: vfx.draw('world') leaks FONT_SANS_12_BOLD (exact first warm font of drawFixedTurnOrderRail) while
    // pre-frame ctx.font is '24px serif'; an untracked outer camera restore() would skip setCtxFont and render in '24px serif'
    leakedWorldFont = FONT_SANS_12_BOLD;
    rec.setExternalFontRaw('24px serif');
    rec.reset();
    access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    expect(railEntryTrackedFont).not.toBe(canonicalizeBlinkFont(FONT_SANS_12_BOLD));
    expect(railOpsSlice).toEqual(expectedBattleRailOps);
    expect(rec.textOps).toEqual(battleOps);
    expect(rec.getSaveDepth()).toBe(0);

    // Case 3: Boss stage (drawFixedTurnOrderRail + drawBossHudBar block) under both adversarial world VFX leaks
    for (const leakFont of ['26px serif', FONT_SANS_12_BOLD]) {
      leakedWorldFont = leakFont;
      rec.setExternalFontRaw('24px serif');
      rec.reset();
      access.drawStageFrame(rec.ctx, bossVm, VIEWPORT.width, VIEWPORT.height);
      expect(railEntryTrackedFont).not.toBe(canonicalizeBlinkFont(leakFont));
      expect(rec.textOps).toEqual(bossOps);
      expect(rec.getSaveDepth()).toBe(0);
    }

    // Case 4: Explore stage with active secretRevealBurst shake save/restore boundary + explore VFX leak
    vi.spyOn(access.vfx, 'getActiveEffectCount').mockReturnValue(1);
    access.secretRevealBurst = { x: 1, y: 1, elapsedSec: 0.05, durationSec: 0.5 };
    rec.setExternalFontRaw('24px serif');
    access.runState = exploreState;
    access.refreshViewModel();
    rec.reset();
    access.drawStageFrame(rec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
    expect(rec.textOps).toEqual(exploreOps);
    expect(rec.getSaveDepth()).toBe(0);
    access.secretRevealBurst = null;

    // >=70% reduction vs untracked live-read baseline (battle 12 -> 2, boss 8 -> 2, explore 5 -> 1, sanctuary 4 -> 1)
    expect(ref.reads.battle!).toBeGreaterThanOrEqual(12);
    expect(ref.reads.boss!).toBeGreaterThanOrEqual(8);
    expect(ref.reads.explore!).toBeGreaterThanOrEqual(5);
    expect(ref.reads.sanctuary!).toBeGreaterThanOrEqual(4);
    expect(battleReads).toBeLessThanOrEqual(Math.floor(ref.reads.battle! * 0.3));
    expect(bossReads).toBeLessThanOrEqual(Math.floor(ref.reads.boss! * 0.3));
    expect(exploreReads).toBeLessThanOrEqual(Math.floor(ref.reads.explore! * 0.3));
    expect(sanctuaryReads).toBeLessThanOrEqual(Math.floor(ref.reads.sanctuary! * 0.3));
    expect(battleReads).toBeLessThanOrEqual(2);
    expect(bossReads).toBeLessThanOrEqual(2);
    expect(exploreReads).toBeLessThanOrEqual(1);
    expect(sanctuaryReads).toBeLessThanOrEqual(1);
    expect(settlementReads).toBeLessThanOrEqual(1);
  });

  it('preserves standalone setCtxFont external mutation detection and unwinds cleanly when drawStageFrame throws mid-frame', () => {
    const access = createScene();
    const rec = createFontRecorder(FONT_MONO_12);
    const battleVm = createPreviewViewModelSource('battle').getSnapshot();

    access.setCtxFont(rec.ctx, FONT_MONO_12);
    access.setCtxFont(rec.ctx, FONT_MONO_12_BOLD);
    rec.setExternalFontRaw('18px serif');
    rec.reset();
    access.setCtxFont(rec.ctx, FONT_MONO_12_BOLD);
    expect(rec.fontReadCount).toBe(1);
    expect(rec.fontWriteCount).toBe(1);
    expect(rec.ctx.font).toBe(canonicalizeBlinkFont(FONT_MONO_12_BOLD));

    access.currentVm = battleVm;
    rec.throwOnFillTextMatch = '气血';
    expect(() => access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height)).toThrow(
      'simulated mid-frame fillText failure',
    );
    rec.throwOnFillTextMatch = null;
    expect(access.stageFontTrackCtx ?? null).toBeNull();
    expect(access.stageFontStackDepth ?? 0).toBe(0);

    rec.setExternalFontRaw('22px serif');
    rec.reset();
    access.setCtxFont(rec.ctx, FONT_MONO_12);
    expect(rec.fontReadCount).toBe(1);
    expect(rec.fontWriteCount).toBe(1);
    expect(rec.ctx.font).toBe(canonicalizeBlinkFont(FONT_MONO_12));
  });

  it('[Audit-F1] isolates outer stageFontStack slots and invalidates stale prevFont across same-ctx re-entrant drawStageFrame calls', () => {
    const access = createScene();
    const rec = createFontRecorder(FONT_MONO_12);
    const battleVm = createPreviewViewModelSource('battle').getSnapshot();
    const settlementVm = createPreviewViewModelSource('settlement').getSnapshot();

    // Warm canonical font map once
    access.setCtxFont(rec.ctx, FONT_MONO_12);
    access.setCtxFont(rec.ctx, FONT_MONO_12_BOLD);

    // Case 1: Same-ctx re-entrant drawStageFrame mutates ctx.font without an outer ctx.save/restore.
    // Outer frame resumes and re-requests FONT_MONO_12 -> MUST NOT short-circuit on stale prevFont!
    let innerTriggered = false;
    let outerFontAfterReentry = '';
    const origBody = access.drawStageFrameBody.bind(access);
    vi.spyOn(access, 'drawStageFrameBody').mockImplementation((ctx, vm, w, h) => {
      if (!innerTriggered) {
        innerTriggered = true;
        access.setCtxFont(ctx, FONT_MONO_12);
        access.drawStageFrame(ctx, settlementVm, w, h);
        access.setCtxFont(ctx, FONT_MONO_12);
        outerFontAfterReentry = ctx.font;
        return;
      }
      // Inner frame mutates ctx.font directly (like vfx/overlay) without save/restore
      rec.setExternalFontRaw('700 18px serif');
      access.invalidateTrackedStageFont();
      void origBody;
    });
    access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    expect(innerTriggered).toBe(true);
    expect(outerFontAfterReentry).toBe(canonicalizeBlinkFont(FONT_MONO_12));
    vi.restoreAllMocks();

    // Case 2A: Cross-ctx re-entry — outer frame saves deferred null slot at stack[0] on rec.ctx,
    // re-entrant inner drawStageFrame on rec2.ctx calls setCtxFont and invalidateTrackedStageFont ->
    // MUST NOT overwrite outer stack[0]!
    const rec2 = createFontRecorder(FONT_MONO_12);
    let outerSlotAfterCrossSet: string | null | undefined = 'unset';
    let outerSlotAfterCrossInvalidate: string | null | undefined = 'unset';
    let case2Phase = 0;
    vi.spyOn(access, 'drawStageFrameBody').mockImplementation((ctx, vm, w, h) => {
      if (case2Phase === 0) {
        case2Phase = 1;
        access.saveStageCtxFont(ctx);
        expect(access.stageFontStack?.[0]).toBeNull();
        access.drawStageFrame(rec2.ctx, settlementVm, w, h);
        outerSlotAfterCrossSet = access.stageFontStack?.[0];
        case2Phase = 2;
        access.drawStageFrame(rec2.ctx, settlementVm, w, h);
        outerSlotAfterCrossInvalidate = access.stageFontStack?.[0];
        access.restoreStageCtxFont(ctx);
        return;
      }
      if (case2Phase === 1) {
        access.setCtxFont(ctx, FONT_MONO_12_BOLD);
        return;
      }
      access.invalidateTrackedStageFont();
    });
    rec.setExternalFontRaw('20px serif');
    access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    expect(outerSlotAfterCrossSet).toBeNull();
    expect(outerSlotAfterCrossInvalidate).toBeNull();
    expect(access.stageFontStackDepth ?? 0).toBe(0);
    expect(rec.getSaveDepth()).toBe(0);
    vi.restoreAllMocks();

    // Case 2B: Same-ctx re-entry inside deferred outer save — inner mutates ctx.font to FONT_MONO_12_BOLD
    // without save/restore; outer calls setCtxFont(FONT_MONO_12) then restoreStageCtxFont() (restoring real '20px serif'),
    // then calls setCtxFont(FONT_MONO_12_BOLD) -> MUST NOT skip based on backfilled inner font!
    let case2bPhase = 0;
    let outerFontAfterRestore = '';
    vi.spyOn(access, 'drawStageFrameBody').mockImplementation((ctx, vm, w, h) => {
      if (case2bPhase === 0) {
        case2bPhase = 1;
        access.saveStageCtxFont(ctx);
        access.drawStageFrame(ctx, settlementVm, w, h);
        // Inner left ctx.font = FONT_MONO_12_BOLD; outer sets FONT_MONO_12 then restores ('20px serif')
        access.setCtxFont(ctx, FONT_MONO_12);
        access.restoreStageCtxFont(ctx);
        access.setCtxFont(ctx, FONT_MONO_12_BOLD);
        outerFontAfterRestore = ctx.font;
        return;
      }
      access.setCtxFont(ctx, FONT_MONO_12_BOLD);
    });
    rec.setExternalFontRaw('20px serif');
    access.drawStageFrame(rec.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    expect(outerFontAfterRestore).toBe(canonicalizeBlinkFont(FONT_MONO_12_BOLD));
    expect(access.stageFontStackDepth ?? 0).toBe(0);
    expect(rec.getSaveDepth()).toBe(0);
  });

  it('enforces zero static redlines across ExploreScene.ts and perf-explore-font-stack.test.ts', () => {
    const anyRe = new RegExp(':\\s*an' + 'y\\b|\\bas\\s+an' + 'y\\b|<an' + 'y>');
    const files = [
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      path.resolve(__dirname, './perf-explore-font-stack.test.ts'),
    ];
    for (const filePath of files) {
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
