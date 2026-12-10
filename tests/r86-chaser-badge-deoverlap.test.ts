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

import { HUD_BANDS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { DungeonRenderView } from '../src/render/tiles';
import {
  deoverlapChaserStatusBadges,
  ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN,
  ENCOUNTER_STATUS_PILL_HEIGHT,
  ENCOUNTER_STATUS_PILL_TOP_SAFE_Y,
  ENCOUNTER_STATUS_PILL_VERTICAL_GAP,
  ExploreScene,
  type ChaserStatusBadgeRect,
} from '../src/scenes/ExploreScene';
import { computeEncounterStatusPillY } from '../src/scenes/sceneHelpers';
import type { EncounterTier, Point } from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

interface StageEncounterSpriteView {
  readonly id: string;
  readonly speciesId: string;
  readonly pos: Point;
  readonly tier: EncounterTier;
  readonly chasing: boolean;
}

interface ExploreSceneTestAccess {
  stageDungeonView: DungeonRenderView;
  encounterStatusBadgeScratch: Array<{
    id: string;
    label: string;
    chasing: boolean;
    cx: number;
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
  renderExploreStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
    entranceOpts?: {
      readonly dungeonView?: DungeonRenderView;
      readonly cameraOverride: Point2D;
      readonly spritesOverride: readonly StageEncounterSpriteView[];
    },
  ): void;
  drawEncounterStatusPill(
    ctx: CanvasRenderingContext2D,
    cx: number,
    topY: number,
    label: string,
    chasing: boolean,
    viewportWidth: number,
    viewportHeight?: number,
  ): void;
  dispose(): void;
}

interface DrawnBadgeRect {
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const PILL_HEIGHT = ENCOUNTER_STATUS_PILL_HEIGHT;
const CHAR_WIDTH_PX = 9;

function createRecordingCanvasCtx(opts?: {
  readonly stubbedMeasureMode?:
    | 'normal'
    | 'missing'
    | 'nullResult'
    | 'nanWidth'
    | 'negativeWidth'
    | 'throwing';
}): {
  readonly ctx: CanvasRenderingContext2D;
  readonly drawnBadges: DrawnBadgeRect[];
  getMeasureCount(): number;
  getSaveDepth(): number;
  resetMeasureCount(): void;
  clearRecorded(): void;
} {
  const noop = () => {};
  const grad = { addColorStop: noop };
  const drawnBadges: DrawnBadgeRect[] = [];
  let measureCount = 0;
  let saveDepth = 0;
  const mode = opts?.stubbedMeasureMode ?? 'normal';

  const base: Record<string, unknown> = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '12px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: () => {
      saveDepth += 1;
    },
    restore: () => {
      saveDepth -= 1;
    },
    setTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setLineDash: noop,
    getLineDash: () => [],
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    strokeText: noop,
    fillText: (text: string, x: number, y: number) => {
      if (text.startsWith('追击') || text.startsWith('镇守')) {
        const textWidth =
          mode === 'normal' ? Math.ceil(text.length * CHAR_WIDTH_PX) : Math.ceil(text.length * 10);
        const pillW = textWidth + 16;
        const pillX = Math.round(x - pillW * 0.5);
        const pillY = Math.round(y - 0.5 - PILL_HEIGHT * 0.5);
        drawnBadges.push({ label: text, x: pillX, y: pillY, width: pillW, height: PILL_HEIGHT });
      }
    },
    drawImage: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
  };

  if (mode === 'normal') {
    base.measureText = (text: string) => {
      measureCount += 1;
      return { width: text.length * CHAR_WIDTH_PX };
    };
  } else if (mode === 'nullResult') {
    base.measureText = () => {
      measureCount += 1;
      return null;
    };
  } else if (mode === 'nanWidth') {
    base.measureText = () => {
      measureCount += 1;
      return { width: Number.NaN };
    };
  } else if (mode === 'negativeWidth') {
    base.measureText = () => {
      measureCount += 1;
      return { width: -48 };
    };
  } else if (mode === 'throwing') {
    base.measureText = () => {
      measureCount += 1;
      throw new Error('stubbed measureText failure');
    };
  }

  return {
    ctx: base as unknown as CanvasRenderingContext2D,
    drawnBadges,
    getMeasureCount: () => measureCount,
    getSaveDepth: () => saveDepth,
    resetMeasureCount: () => {
      measureCount = 0;
    },
    clearRecorded: () => {
      drawnBadges.length = 0;
    },
  };
}

function rectsOverlap(
  a: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  b: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

function makeSimpleDungeonView(width: number, height: number): DungeonRenderView {
  const cells: Array<{
    readonly x: number;
    readonly y: number;
    readonly kind: 'floor';
    readonly walkable: true;
    readonly fog: 'visible';
    readonly marker: 'none';
    readonly hasLantern: boolean;
  }> = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      cells.push({
        x,
        y,
        kind: 'floor',
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      });
    }
  }
  return {
    width,
    height,
    playerX: Math.floor(width / 2),
    playerY: Math.floor(height / 2),
    cells,
  };
}

function makeExploreVmWithPlayer(playerX: number, playerY: number): UiViewModel {
  const base = createPreviewViewModelSource('dungeon').getSnapshot();
  return {
    ...base,
    dungeon: {
      ...base.dungeon,
      playerX,
      playerY,
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('[R75-Play-7] ExploreScene multi-chaser canvas badge vertical de-overlap', () => {
  it('(a) de-overlaps 2 closely spaced chasing encounters vertically with 0px intersection in renderExploreStage', () => {
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    const rec = createRecordingCanvasCtx();
    const dungeonView = makeSimpleDungeonView(17, 13);
    const playerPos: Point = { x: 8, y: 7 };
    const vm = makeExploreVmWithPlayer(playerPos.x, playerPos.y);

    const sprites: readonly StageEncounterSpriteView[] = [
      { id: 'chaser_a', speciesId: 'corrode_moss', pos: { x: 8, y: 6 }, tier: 'common', chasing: true },
      { id: 'chaser_b', speciesId: 'seal_stele', pos: { x: 9, y: 6 }, tier: 'common', chasing: true },
    ];

    try {
      scene.renderExploreStage(rec.ctx, vm, VIEWPORT.width, VIEWPORT.height, {
        dungeonView,
        cameraOverride: playerPos,
        spritesOverride: sprites,
      });

      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.drawnBadges).toHaveLength(2);
      const [badgeA, badgeB] = rec.drawnBadges;
      expect(rectsOverlap(badgeA!, badgeB!)).toBe(false);
      expect(badgeA!.y).toBeGreaterThanOrEqual(HUD_BANDS.stageRect.y);
      expect(badgeB!.y).toBeGreaterThanOrEqual(HUD_BANDS.stageRect.y);
      // Separated vertically by at least pillHeight + verticalGap
      expect(Math.abs(badgeA!.y - badgeB!.y)).toBeGreaterThanOrEqual(
        ENCOUNTER_STATUS_PILL_HEIGHT + ENCOUNTER_STATUS_PILL_VERTICAL_GAP,
      );
    } finally {
      scene.dispose();
    }
  });

  it('(a)+(c) de-overlaps 3 closely spaced chasers on the same row and clamps strictly within top HUD safe bound', () => {
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    const rec = createRecordingCanvasCtx();
    const dungeonView = makeSimpleDungeonView(17, 13);
    const playerPos: Point = { x: 8, y: 6 };
    const vm = makeExploreVmWithPlayer(playerPos.x, playerPos.y);

    // 3 closely spaced encounters near top of viewport so desired pillTopY hits topHudSafeY = 60
    const sprites: readonly StageEncounterSpriteView[] = [
      { id: 'chaser_1', speciesId: 'corrode_moss', pos: { x: 7, y: 1 }, tier: 'common', chasing: true },
      { id: 'chaser_2', speciesId: 'seal_stele', pos: { x: 8, y: 1 }, tier: 'common', chasing: true },
      { id: 'chaser_3', speciesId: 'ember_candle', pos: { x: 9, y: 1 }, tier: 'boss', chasing: false },
    ];

    try {
      scene.renderExploreStage(rec.ctx, vm, VIEWPORT.width, VIEWPORT.height, {
        dungeonView,
        cameraOverride: { x: 8, y: 5 },
        spritesOverride: sprites,
      });

      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.drawnBadges).toHaveLength(3);
      const maxTopY = VIEWPORT.height - ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN;
      for (let i = 0; i < rec.drawnBadges.length; i += 1) {
        const b = rec.drawnBadges[i]!;
        expect(b.y).toBeGreaterThanOrEqual(ENCOUNTER_STATUS_PILL_TOP_SAFE_Y);
        expect(b.y).toBeLessThanOrEqual(maxTopY);
        for (let j = i + 1; j < rec.drawnBadges.length; j += 1) {
          expect(rectsOverlap(b, rec.drawnBadges[j]!)).toBe(false);
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('(b) keeps single-chaser and non-overlapping multi-chaser badge coordinates 100% unchanged (0-px drift)', () => {
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    const rec = createRecordingCanvasCtx();
    const dungeonView = makeSimpleDungeonView(17, 13);
    const playerPos: Point = { x: 8, y: 7 };
    const vm = makeExploreVmWithPlayer(playerPos.x, playerPos.y);
    const encPos: Point = { x: 8, y: 6 };

    const soloSprites: readonly StageEncounterSpriteView[] = [
      { id: 'solo_chaser', speciesId: 'corrode_moss', pos: encPos, tier: 'common', chasing: true },
    ];

    try {
      scene.renderExploreStage(rec.ctx, vm, VIEWPORT.width, VIEWPORT.height, {
        dungeonView,
        cameraOverride: playerPos,
        spritesOverride: soloSprites,
      });

      expect(rec.drawnBadges).toHaveLength(1);
      const soloBadge = rec.drawnBadges[0]!;
      expect(soloBadge.label).toBe('追击 · 距1');
      const soloX = soloBadge.x;
      const soloY = soloBadge.y;

      // Adding a far-away non-overlapping chaser must leave solo chaser at EXACT same (x, y)
      rec.clearRecorded();
      const nonOverlappingSprites: readonly StageEncounterSpriteView[] = [
        { id: 'solo_chaser', speciesId: 'corrode_moss', pos: encPos, tier: 'common', chasing: true },
        { id: 'far_chaser', speciesId: 'seal_stele', pos: { x: 14, y: 6 }, tier: 'common', chasing: true },
      ];
      scene.renderExploreStage(rec.ctx, vm, VIEWPORT.width, VIEWPORT.height, {
        dungeonView,
        cameraOverride: playerPos,
        spritesOverride: nonOverlappingSprites,
      });

      expect(rec.drawnBadges).toHaveLength(2);
      const soloAgain = rec.drawnBadges.find((b) => b.label === '追击 · 距1');
      expect(soloAgain).toBeDefined();
      expect(soloAgain!.x).toBe(soloX);
      expect(soloAgain!.y).toBe(soloY);
      expect(computeEncounterStatusPillY(encPos, playerPos, 300, 48, 20)).toBe(300 - 24 - 20 - 4);
    } finally {
      scene.dispose();
    }
  });

  it('(d) is deterministic across repeated frames/permutations and reuses zero-GC scratch buffer + text width cache', () => {
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    const rec = createRecordingCanvasCtx();
    const dungeonView = makeSimpleDungeonView(17, 13);
    const playerPos: Point = { x: 8, y: 7 };
    const vm = makeExploreVmWithPlayer(playerPos.x, playerPos.y);

    const encA: StageEncounterSpriteView = {
      id: 'enc_a',
      speciesId: 'corrode_moss',
      pos: { x: 8, y: 6 },
      tier: 'common',
      chasing: true,
    };
    const encB: StageEncounterSpriteView = {
      id: 'enc_b',
      speciesId: 'seal_stele',
      pos: { x: 9, y: 6 },
      tier: 'common',
      chasing: true,
    };
    const encC: StageEncounterSpriteView = {
      id: 'enc_c',
      speciesId: 'ember_candle',
      pos: { x: 8, y: 5 },
      tier: 'boss',
      chasing: false,
    };

    try {
      const scratchArrRef = scene.encounterStatusBadgeScratch;
      const slot0Ref = scratchArrRef[0];
      const slot1Ref = scratchArrRef[1];
      const slot2Ref = scratchArrRef[2];

      // Frame 1: order [A, B, C]
      scene.renderExploreStage(rec.ctx, vm, VIEWPORT.width, VIEWPORT.height, {
        dungeonView,
        cameraOverride: playerPos,
        spritesOverride: [encA, encB, encC],
      });
      const frame1ByLabel = new Map(rec.drawnBadges.map((b) => [b.label, `${b.x},${b.y}`]));
      expect(rec.drawnBadges).toHaveLength(3);
      expect(rec.getMeasureCount()).toBeGreaterThan(0);

      // Frame 2: reversed sprite input order [C, B, A] -> identical coordinates + ZERO ctx.measureText calls!
      rec.clearRecorded();
      rec.resetMeasureCount();
      scene.renderExploreStage(rec.ctx, vm, VIEWPORT.width, VIEWPORT.height, {
        dungeonView,
        cameraOverride: playerPos,
        spritesOverride: [encC, encB, encA],
      });
      expect(rec.getMeasureCount()).toBe(0);
      expect(rec.drawnBadges).toHaveLength(3);
      for (const b of rec.drawnBadges) {
        expect(`${b.x},${b.y}`).toBe(frame1ByLabel.get(b.label));
      }

      // Scratch buffer array & slot object identities reused with zero GC churn, and transient strings cleared
      expect(scene.encounterStatusBadgeScratch).toBe(scratchArrRef);
      expect(scene.encounterStatusBadgeScratch[0]).toBe(slot0Ref);
      expect(scene.encounterStatusBadgeScratch[1]).toBe(slot1Ref);
      expect(scene.encounterStatusBadgeScratch[2]).toBe(slot2Ref);
      expect(slot0Ref!.id).toBe('');
      expect(slot0Ref!.label).toBe('');
    } finally {
      scene.dispose();
    }
  });

  it('(e) degrades gracefully on minimal/stubbed Canvas2D ctx (including throwing & negative measureText) and malformed/NaN coordinates', () => {
    for (const stubbedMeasureMode of [
      'missing',
      'nullResult',
      'nanWidth',
      'negativeWidth',
      'throwing',
    ] as const) {
      const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
      const rec = createRecordingCanvasCtx({ stubbedMeasureMode });
      const dungeonView = makeSimpleDungeonView(17, 13);
      const playerPos: Point = { x: 8, y: 7 };
      const vm = makeExploreVmWithPlayer(playerPos.x, playerPos.y);

      const sprites: readonly StageEncounterSpriteView[] = [
        { id: 'c1', speciesId: 'corrode_moss', pos: { x: 8, y: 6 }, tier: 'common', chasing: true },
        { id: 'c2', speciesId: 'seal_stele', pos: { x: 9, y: 6 }, tier: 'common', chasing: true },
        { id: 'bad_nan', speciesId: 'ember_candle', pos: { x: Number.NaN, y: Number.NaN }, tier: 'boss', chasing: true },
      ];

      try {
        // 1. Minimal/stubbed ctx + 2 valid closely spaced chasers + 1 NaN-coord sprite on compact viewport
        expect(() =>
          scene.renderExploreStage(rec.ctx, vm, 320, 260, {
            dungeonView,
            cameraOverride: playerPos,
            spritesOverride: sprites,
          }),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        // Valid 2 sprites rendered cleanly without NaN coords, positive fallback width, and without overlapping
        expect(rec.drawnBadges).toHaveLength(2);
        const [a, b] = rec.drawnBadges;
        expect(Number.isFinite(a!.x) && Number.isFinite(a!.y)).toBe(true);
        expect(Number.isFinite(b!.x) && Number.isFinite(b!.y)).toBe(true);
        expect(a!.width).toBeGreaterThan(16);
        expect(b!.width).toBeGreaterThan(16);
        expect(a!.y).toBeGreaterThanOrEqual(ENCOUNTER_STATUS_PILL_TOP_SAFE_Y);
        expect(b!.y).toBeGreaterThanOrEqual(ENCOUNTER_STATUS_PILL_TOP_SAFE_Y);
        expect(rectsOverlap(a!, b!)).toBe(false);

        // Repeat render on same ctx must stay non-throwing with positive fallback widths & non-overlapping badges
        // (5b1f1c88 P2-1 R1 intentionally does not cache transient fault fallback widths so later healthy measureText recovers)
        rec.clearRecorded();
        rec.resetMeasureCount();
        expect(() =>
          scene.renderExploreStage(rec.ctx, vm, 320, 260, {
            dungeonView,
            cameraOverride: playerPos,
            spritesOverride: sprites,
          }),
        ).not.toThrow();
        if (stubbedMeasureMode === 'missing') {
          expect(rec.getMeasureCount()).toBe(0);
        }
        expect(rec.drawnBadges).toHaveLength(2);
        expect(rec.drawnBadges[0]!.width).toBeGreaterThan(16);
        expect(rec.drawnBadges[1]!.width).toBeGreaterThan(16);
        expect(rectsOverlap(rec.drawnBadges[0]!, rec.drawnBadges[1]!)).toBe(false);

        // 2. Degenerate 0 x NaN viewport bounds degrade gracefully without throwing or leaking save depth
        rec.clearRecorded();
        expect(() =>
          scene.renderExploreStage(rec.ctx, vm, 0, Number.NaN, {
            dungeonView,
            cameraOverride: playerPos,
            spritesOverride: sprites,
          }),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);

        // 3. Direct call with NaN cx/topY/viewport bounds does not throw and clamps safely
        expect(() =>
          scene.drawEncounterStatusPill(
            rec.ctx,
            Number.NaN,
            Number.NaN,
            '追击 · 距1',
            true,
            Number.NaN,
            Number.NaN,
          ),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
      } finally {
        scene.dispose();
      }
    }
  });
});

describe('[R75-Play-7] deoverlapChaserStatusBadges pure zero-GC helper unit tests', () => {
  it('separates 2, 3, and 5 co-located colliding badges vertically with 0px intersection inside safe bounds', () => {
    for (const n of [2, 3, 5]) {
      const badges: ChaserStatusBadgeRect[] = [];
      for (let i = 0; i < n; i += 1) {
        badges.push({ id: `enc_${i}`, x: 500 + i * 8, y: 300, width: 80, height: 20 });
      }
      const processed = deoverlapChaserStatusBadges(badges, n, 60, 566, 3);
      expect(processed).toBe(n);

      for (let i = 0; i < n; i += 1) {
        const a = badges[i]!;
        expect(a.y).toBeGreaterThanOrEqual(60);
        expect(a.y).toBeLessThanOrEqual(566);
        for (let j = i + 1; j < n; j += 1) {
          expect(rectsOverlap(a, badges[j]!)).toBe(false);
        }
      }
    }
  });

  it('preserves exact (x, y) (0px drift) for single, horizontally disjoint, and vertically touching badges', () => {
    const solo: ChaserStatusBadgeRect[] = [{ id: 'solo', x: 320, y: 244, width: 76, height: 20 }];
    expect(deoverlapChaserStatusBadges(solo, 1, 60, 566, 3)).toBe(1);
    expect(solo[0]!.x).toBe(320);
    expect(solo[0]!.y).toBe(244);

    // Horizontally touching (300+80 === 380) and vertically touching (200+20 === 220) are disjoint -> 0px drift
    const disjoint: ChaserStatusBadgeRect[] = [
      { id: 'a', x: 300, y: 200, width: 80, height: 20 },
      { id: 'b', x: 380, y: 200, width: 80, height: 20 },
      { id: 'c', x: 300, y: 220, width: 80, height: 20 },
    ];
    expect(deoverlapChaserStatusBadges(disjoint, 3, 60, 566, 3)).toBe(3);
    expect(disjoint.map((b) => [b.x, b.y])).toEqual([
      [300, 200],
      [380, 200],
      [300, 220],
    ]);
  });

  it('clamps clusters pinned at topHudSafeY (pushing downward) and pinned at maxTopY (pushing upward) with 0px overlap', () => {
    // Pinned above topHudSafeY = 96 -> must clamp >= 96 and cascade downward cleanly
    const topCluster: ChaserStatusBadgeRect[] = [
      { id: 't1', x: 400, y: 20, width: 80, height: 20 },
      { id: 't2', x: 410, y: 40, width: 80, height: 20 },
      { id: 't3', x: 420, y: 96, width: 80, height: 20 },
    ];
    deoverlapChaserStatusBadges(topCluster, 3, 96, 566, 3);
    expect(topCluster.map((b) => b.y)).toEqual([96, 119, 142]);
    for (let i = 0; i < topCluster.length; i += 1) {
      expect(topCluster[i]!.y).toBeGreaterThanOrEqual(96);
      for (let j = i + 1; j < topCluster.length; j += 1) {
        expect(rectsOverlap(topCluster[i]!, topCluster[j]!)).toBe(false);
      }
    }

    // Pinned below maxTopY = 566 -> must clamp <= 566 and cascade upward cleanly
    const bottomCluster: ChaserStatusBadgeRect[] = [
      { id: 'b1', x: 400, y: 640, width: 80, height: 20 },
      { id: 'b2', x: 410, y: 610, width: 80, height: 20 },
      { id: 'b3', x: 420, y: 566, width: 80, height: 20 },
    ];
    deoverlapChaserStatusBadges(bottomCluster, 3, 60, 566, 3);
    expect(bottomCluster.map((b) => b.y)).toEqual([566, 543, 520]);
    for (let i = 0; i < bottomCluster.length; i += 1) {
      expect(bottomCluster[i]!.y).toBeGreaterThanOrEqual(60);
      expect(bottomCluster[i]!.y).toBeLessThanOrEqual(566);
      for (let j = i + 1; j < bottomCluster.length; j += 1) {
        expect(rectsOverlap(bottomCluster[i]!, bottomCluster[j]!)).toBe(false);
      }
    }
  });

  it('is strictly deterministic across input permutations and idempotent on repeated calls', () => {
    const makeSample = (): ChaserStatusBadgeRect[] => [
      { id: 'enc_alpha', x: 520, y: 260, width: 80, height: 20 },
      { id: 'enc_beta', x: 520, y: 260, width: 80, height: 20 },
      { id: 'enc_gamma', x: 540, y: 268, width: 80, height: 20 },
    ];

    const perm1 = makeSample();
    const perm2 = [makeSample()[2]!, makeSample()[0]!, makeSample()[1]!];
    const perm3 = [makeSample()[1]!, makeSample()[2]!, makeSample()[0]!];

    deoverlapChaserStatusBadges(perm1, 3, 60, 566, 3);
    deoverlapChaserStatusBadges(perm2, 3, 60, 566, 3);
    deoverlapChaserStatusBadges(perm3, 3, 60, 566, 3);

    const byId = (arr: readonly ChaserStatusBadgeRect[]): Record<string, number> =>
      Object.fromEntries(arr.map((b) => [b.id, b.y]));

    expect(byId(perm2)).toEqual(byId(perm1));
    expect(byId(perm3)).toEqual(byId(perm1));

    // Idempotent: calling again on already resolved rects produces 0px drift
    const snapshotBefore = byId(perm1);
    deoverlapChaserStatusBadges(perm1, 3, 60, 566, 3);
    expect(byId(perm1)).toEqual(snapshotBefore);
  });

  it('handles empty, null/undefined, negative counts, and NaN/Infinity/malformed entries safely without leaking NaN', () => {
    expect(deoverlapChaserStatusBadges(null)).toBe(0);
    expect(deoverlapChaserStatusBadges(undefined)).toBe(0);
    expect(deoverlapChaserStatusBadges([], 0)).toBe(0);
    expect(deoverlapChaserStatusBadges([], -5)).toBe(0);
    expect(deoverlapChaserStatusBadges([], Number.NaN)).toBe(0);

    const mixed: Array<ChaserStatusBadgeRect | null | undefined> = [
      null,
      { id: 'nan_all', x: Number.NaN, y: Number.NaN, width: Number.NaN, height: Number.NaN },
      undefined,
      { id: 'inf_bad', x: Number.POSITIVE_INFINITY, y: Number.NEGATIVE_INFINITY, width: -10, height: 0 },
      { id: 'good_1', x: 300, y: 200, width: 80, height: 20 },
      { id: 'good_2', x: 310, y: 200, width: 80, height: 20 },
    ];

    const processed = deoverlapChaserStatusBadges(
      mixed,
      mixed.length,
      Number.NaN,
      Number.NaN,
      Number.NaN,
    );
    expect(processed).toBe(4);
    for (const slot of mixed) {
      if (slot == null) continue;
      expect(Number.isFinite(slot.x)).toBe(true);
      expect(Number.isFinite(slot.y)).toBe(true);
      expect(Number.isFinite(slot.width)).toBe(true);
      expect(Number.isFinite(slot.height)).toBe(true);
      expect(slot.y).toBeGreaterThanOrEqual(ENCOUNTER_STATUS_PILL_TOP_SAFE_Y);
    }
    expect(rectsOverlap(mixed[4]!, mixed[5]!)).toBe(false);
  });

  it('[P2-2] compacts tight vertical bands ([77, 77] in [60, 96] and [67, 79, 105] in [60, 106]) and enforces strict fractional bounds with 0px overlap', () => {
    // 1. 2 badges at y=77 inside tight [60, 96] band (320x250 compact viewport), plus unrelated far badge untouched
    const pairTight: ChaserStatusBadgeRect[] = [
      { id: 'p1', x: 100, y: 77, width: 80, height: 20 },
      { id: 'p2', x: 120, y: 77, width: 80, height: 20 },
      { id: 'far', x: 260, y: 77, width: 40, height: 20 },
    ];
    deoverlapChaserStatusBadges(pairTight, 3, 60, 96, 3);
    expect(pairTight[0]!.y).toBeGreaterThanOrEqual(60);
    expect(pairTight[0]!.y).toBeLessThanOrEqual(96);
    expect(pairTight[1]!.y).toBeGreaterThanOrEqual(60);
    expect(pairTight[1]!.y).toBeLessThanOrEqual(96);
    expect(rectsOverlap(pairTight[0]!, pairTight[1]!)).toBe(false);
    // Unrelated horizontally disjoint badge keeps exact original y (0px drift)
    expect(pairTight[2]!.y).toBe(77);

    // 2. 3 badges at [67, 79, 105] inside tight [60, 106] band (320x260 compact viewport) -> [60, 83, 106]
    const tripleTight: ChaserStatusBadgeRect[] = [
      { id: 't1', x: 100, y: 67, width: 80, height: 20 },
      { id: 't2', x: 110, y: 79, width: 80, height: 20 },
      { id: 't3', x: 120, y: 105, width: 80, height: 20 },
    ];
    deoverlapChaserStatusBadges(tripleTight, 3, 60, 106, 3);
    expect(tripleTight.map((b) => b.y)).toEqual([60, 83, 106]);
    for (let i = 0; i < tripleTight.length; i += 1) {
      expect(tripleTight[i]!.y).toBeGreaterThanOrEqual(60);
      expect(tripleTight[i]!.y).toBeLessThanOrEqual(106);
      for (let j = i + 1; j < tripleTight.length; j += 1) {
        expect(rectsOverlap(tripleTight[i]!, tripleTight[j]!)).toBe(false);
      }
    }

    // Permutation determinism under tight compaction fallback
    const triplePerm: ChaserStatusBadgeRect[] = [
      { id: 't3', x: 120, y: 105, width: 80, height: 20 },
      { id: 't1', x: 100, y: 67, width: 80, height: 20 },
      { id: 't2', x: 110, y: 79, width: 80, height: 20 },
    ];
    deoverlapChaserStatusBadges(triplePerm, 3, 60, 106, 3);
    expect(Object.fromEntries(triplePerm.map((b) => [b.id, b.y]))).toEqual({
      t1: 60,
      t2: 83,
      t3: 106,
    });

    // 3. Fractional bounds strictly enforced via ceil(minY) / floor(maxY)
    const fractional: ChaserStatusBadgeRect[] = [
      { id: 'f1', x: 100, y: 50, width: 80, height: 20 },
      { id: 'f2', x: 110, y: 120, width: 80, height: 20 },
    ];
    deoverlapChaserStatusBadges(fractional, 2, 60.4, 106.8, 3);
    expect(fractional[0]!.y).toBe(61);
    expect(fractional[0]!.y).toBeGreaterThanOrEqual(60.4);
    expect(fractional[1]!.y).toBe(106);
    expect(fractional[1]!.y).toBeLessThanOrEqual(106.8);
    expect(rectsOverlap(fractional[0]!, fractional[1]!)).toBe(false);
  });

  it('static guard: deoverlapChaserStatusBadges uses zero per-frame array/object allocations and preserves ExploreScene protected anchors', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const fnStart = src.indexOf('export function deoverlapChaserStatusBadges(');
    expect(fnStart).toBeGreaterThan(0);
    const fnEnd = src.indexOf('\ninterface PositionedBattleUnit', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = src.slice(fnStart, fnEnd);

    expect(fnBody).not.toContain('.map(');
    expect(fnBody).not.toContain('.filter(');
    expect(fnBody).not.toContain('.sort(');
    expect(fnBody).not.toContain('new Array(');

    // Protected anchors check
    expect(src).toContain('boundOutroUnitIds.clear()');
    expect(src).toContain('railSpriteCache.clear()');
    expect(src).toContain('launchHubRun');
    expect(src).not.toContain('secretRoomMode === false');
  });

  it('[R89-2b][P1] guards drawEncounterStatusPill and renderExploreStage on Canvas2D stubs missing save/restore or required draw methods, and unwinds saveDepth on mid-draw throws', () => {
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    const dungeonView = makeSimpleDungeonView(17, 13);
    const playerPos: Point = { x: 8, y: 7 };
    const vm = makeExploreVmWithPlayer(playerPos.x, playerPos.y);
    const twoChasers: readonly StageEncounterSpriteView[] = [
      { id: 'c1', speciesId: 'corrode_moss', pos: { x: 8, y: 6 }, tier: 'common', chasing: true },
      { id: 'c2', speciesId: 'seal_stele', pos: { x: 9, y: 6 }, tier: 'common', chasing: true },
    ];
    const oneChaser: readonly StageEncounterSpriteView[] = [twoChasers[0]!];

    try {
      // 1. Minimal stub with draw methods (no save, no restore, no strokeText, no quadraticCurveTo, no measureText)
      const drawnLabels: Array<{ text: string; x: number; y: number }> = [];
      const noop = () => {};
      const noSaveRestoreCtx = {
        font: '12px monospace',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        textAlign: 'left',
        textBaseline: 'alphabetic',
        beginPath: noop,
        moveTo: noop,
        lineTo: noop,
        closePath: noop,
        fill: noop,
        stroke: noop,
        fillText: (text: string, x: number, y: number) => {
          drawnLabels.push({ text, x, y });
        },
      } as unknown as CanvasRenderingContext2D;

      expect(() =>
        scene.drawEncounterStatusPill(
          noSaveRestoreCtx,
          240,
          140,
          '追击 · 距1',
          true,
          VIEWPORT.width,
          VIEWPORT.height,
        ),
      ).not.toThrow();
      expect(drawnLabels).toHaveLength(1);
      expect(drawnLabels[0]!.text).toBe('追击 · 距1');

      // Single-chaser & multi-chaser renderExploreStage on stub missing save/restore must not throw and must render de-overlapped pills
      drawnLabels.length = 0;
      expect(() =>
        scene.renderExploreStage(noSaveRestoreCtx, vm, VIEWPORT.width, VIEWPORT.height, {
          dungeonView,
          cameraOverride: playerPos,
          spritesOverride: oneChaser,
        }),
      ).not.toThrow();
      expect(drawnLabels).toHaveLength(1);

      drawnLabels.length = 0;
      expect(() =>
        scene.renderExploreStage(noSaveRestoreCtx, vm, VIEWPORT.width, VIEWPORT.height, {
          dungeonView,
          cameraOverride: playerPos,
          spritesOverride: twoChasers,
        }),
      ).not.toThrow();
      expect(drawnLabels).toHaveLength(2);
      expect(Math.abs(drawnLabels[0]!.y - drawnLabels[1]!.y)).toBeGreaterThanOrEqual(
        ENCOUNTER_STATUS_PILL_HEIGHT + ENCOUNTER_STATUS_PILL_VERTICAL_GAP,
      );

      // 2. Asymmetric stubs: save-only or restore-only must never call imbalanced save/restore
      let orphanSaveCalls = 0;
      const saveOnlyCtx = {
        ...noSaveRestoreCtx,
        save: () => {
          orphanSaveCalls += 1;
        },
      } as unknown as CanvasRenderingContext2D;
      expect(() =>
        scene.drawEncounterStatusPill(saveOnlyCtx, 240, 140, '追击 · 距2', true, VIEWPORT.width),
      ).not.toThrow();
      expect(() =>
        scene.renderExploreStage(saveOnlyCtx, vm, VIEWPORT.width, VIEWPORT.height, {
          dungeonView,
          cameraOverride: playerPos,
          spritesOverride: twoChasers,
        }),
      ).not.toThrow();
      expect(orphanSaveCalls).toBe(0);

      let orphanRestoreCalls = 0;
      const restoreOnlyCtx = {
        ...noSaveRestoreCtx,
        restore: () => {
          orphanRestoreCalls += 1;
        },
      } as unknown as CanvasRenderingContext2D;
      expect(() =>
        scene.drawEncounterStatusPill(restoreOnlyCtx, 240, 140, '镇守 · 距2', false, VIEWPORT.width),
      ).not.toThrow();
      expect(() =>
        scene.renderExploreStage(restoreOnlyCtx, vm, VIEWPORT.width, VIEWPORT.height, {
          dungeonView,
          cameraOverride: playerPos,
          spritesOverride: twoChasers,
        }),
      ).not.toThrow();
      expect(orphanRestoreCalls).toBe(0);

      // 3. Partial / null / empty stubs missing required draw methods return cleanly without throwing or leaking save()
      let missingDrawSaveCalls = 0;
      let missingDrawRestoreCalls = 0;
      const saveRestoreOnlyCtx = {
        save: () => {
          missingDrawSaveCalls += 1;
        },
        restore: () => {
          missingDrawRestoreCalls += 1;
        },
      } as unknown as CanvasRenderingContext2D;
      const missingFillTextCtx = {
        save: () => {
          missingDrawSaveCalls += 1;
        },
        restore: () => {
          missingDrawRestoreCalls += 1;
        },
        beginPath: noop,
        moveTo: noop,
        lineTo: noop,
        closePath: noop,
        fill: noop,
        stroke: noop,
      } as unknown as CanvasRenderingContext2D;
      for (const badCtx of [
        null,
        undefined,
        {},
        saveRestoreOnlyCtx,
        missingFillTextCtx,
      ] as unknown as CanvasRenderingContext2D[]) {
        expect(() =>
          scene.drawEncounterStatusPill(badCtx, 240, 140, '追击 · 距1', true, VIEWPORT.width),
        ).not.toThrow();
        expect(() =>
          scene.renderExploreStage(badCtx, vm, VIEWPORT.width, VIEWPORT.height, {
            dungeonView,
            cameraOverride: playerPos,
            spritesOverride: twoChasers,
          }),
        ).not.toThrow();
      }
      expect(missingDrawSaveCalls - missingDrawRestoreCalls).toBe(0);

      // 4. Mid-draw throw (stroke / fillText) unwinds saveDepth === 0; save() throwing never calls restore()
      let depth = 0;
      const throwingFillTextCtx = {
        ...noSaveRestoreCtx,
        save: () => {
          depth += 1;
        },
        restore: () => {
          depth -= 1;
        },
        fillText: () => {
          throw new Error('mid-draw fillText boom');
        },
      } as unknown as CanvasRenderingContext2D;
      expect(() =>
        scene.drawEncounterStatusPill(throwingFillTextCtx, 240, 140, '追击 · 距1', true, VIEWPORT.width),
      ).toThrow('mid-draw fillText boom');
      expect(depth).toBe(0);

      let restoreAfterSaveThrow = 0;
      const throwingSaveCtx = {
        ...noSaveRestoreCtx,
        save: () => {
          throw new Error('save boom');
        },
        restore: () => {
          restoreAfterSaveThrow += 1;
        },
      } as unknown as CanvasRenderingContext2D;
      expect(() =>
        scene.drawEncounterStatusPill(throwingSaveCtx, 240, 140, '追击 · 距1', true, VIEWPORT.width),
      ).toThrow('save boom');
      expect(restoreAfterSaveThrow).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('[R89-5][P2] preserves distinct valid placements of previously placed badges when an unfit cluster overflows tight [60, 100] band', () => {
    // 1. 4 overlapping height=20 badges inside tight [60, 100] (capacity = 3 at gap=0: [60, 80, 100])
    const unfitFourGap3: ChaserStatusBadgeRect[] = [
      { id: 'b0', x: 100, y: 60, width: 80, height: 20 },
      { id: 'b1', x: 100, y: 75, width: 80, height: 20 },
      { id: 'b2', x: 100, y: 90, width: 80, height: 20 },
      { id: 'b3', x: 100, y: 100, width: 80, height: 20 },
    ];
    expect(deoverlapChaserStatusBadges(unfitFourGap3, 4, 60, 100, 3)).toBe(4);
    // Previously placed b0, b1, b2 must keep their exact distinct non-overlapping [60, 80, 100] positions (NEVER collapsed to y=60!)
    expect(unfitFourGap3.slice(0, 3).map((b) => b.y)).toEqual([60, 80, 100]);
    expect(rectsOverlap(unfitFourGap3[0]!, unfitFourGap3[1]!)).toBe(false);
    expect(rectsOverlap(unfitFourGap3[1]!, unfitFourGap3[2]!)).toBe(false);
    expect(rectsOverlap(unfitFourGap3[0]!, unfitFourGap3[2]!)).toBe(false);
    // Unplaceable b3 stays finite and clamped within [60, 100]
    expect(Number.isFinite(unfitFourGap3[3]!.y)).toBe(true);
    expect(unfitFourGap3[3]!.y).toBeGreaterThanOrEqual(60);
    expect(unfitFourGap3[3]!.y).toBeLessThanOrEqual(100);

    // 2. Same unfit 4-badge cluster with gap=0 directly (exits on Pass 0)
    const unfitFourGap0: ChaserStatusBadgeRect[] = [
      { id: 'b0', x: 100, y: 60, width: 80, height: 20 },
      { id: 'b1', x: 100, y: 75, width: 80, height: 20 },
      { id: 'b2', x: 100, y: 90, width: 80, height: 20 },
      { id: 'b3', x: 100, y: 100, width: 80, height: 20 },
    ];
    expect(deoverlapChaserStatusBadges(unfitFourGap0, 4, 60, 100, 0)).toBe(4);
    expect(unfitFourGap0.slice(0, 3).map((b) => b.y)).toEqual([60, 80, 100]);
    expect(unfitFourGap0[3]!.y).toBeGreaterThanOrEqual(60);
    expect(unfitFourGap0[3]!.y).toBeLessThanOrEqual(100);

    // 3. 5-badge overflow in [60, 100] + unrelated horizontally disjoint badge (must stay at 0px drift)
    const unfitFivePlusFar: ChaserStatusBadgeRect[] = [
      { id: 'b0', x: 100, y: 60, width: 80, height: 20 },
      { id: 'b1', x: 100, y: 65, width: 80, height: 20 },
      { id: 'b2', x: 100, y: 70, width: 80, height: 20 },
      { id: 'b3', x: 100, y: 85, width: 80, height: 20 },
      { id: 'b4', x: 100, y: 100, width: 80, height: 20 },
      { id: 'far', x: 260, y: 78, width: 40, height: 20 },
    ];
    expect(deoverlapChaserStatusBadges(unfitFivePlusFar, 6, 60, 100, 3)).toBe(6);
    // b0..b2 compact cleanly to {b0=60, b2=80, b1=100}; subsequent unfit b3 & b4 must preserve those 3 distinct non-overlapping placements
    expect(unfitFivePlusFar.slice(0, 3).map((b) => b.y)).toEqual([60, 100, 80]);
    expect(rectsOverlap(unfitFivePlusFar[0]!, unfitFivePlusFar[1]!)).toBe(false);
    expect(rectsOverlap(unfitFivePlusFar[1]!, unfitFivePlusFar[2]!)).toBe(false);
    expect(rectsOverlap(unfitFivePlusFar[0]!, unfitFivePlusFar[2]!)).toBe(false);
    expect(unfitFivePlusFar[5]!.y).toBe(78);
    for (const slot of unfitFivePlusFar) {
      expect(Number.isFinite(slot.y)).toBe(true);
      expect(slot.y).toBeGreaterThanOrEqual(60);
      expect(slot.y).toBeLessThanOrEqual(100);
    }

    // 4. Unfit 3-badge cluster in [60, 90] (capacity = 2: [60, 83]) must preserve 0px overlap between b0 and b1
    const unfitThree: ChaserStatusBadgeRect[] = [
      { id: 't0', x: 100, y: 60, width: 80, height: 20 },
      { id: 't1', x: 100, y: 70, width: 80, height: 20 },
      { id: 't2', x: 100, y: 90, width: 80, height: 20 },
    ];
    expect(deoverlapChaserStatusBadges(unfitThree, 3, 60, 90, 3)).toBe(3);
    expect(unfitThree[0]!.y).toBe(60);
    expect(unfitThree[1]!.y).toBe(83);
    expect(rectsOverlap(unfitThree[0]!, unfitThree[1]!)).toBe(false);
    expect(unfitThree[2]!.y).toBeGreaterThanOrEqual(60);
    expect(unfitThree[2]!.y).toBeLessThanOrEqual(90);

    // 5. Permutation determinism under unfit overflow
    const perm: ChaserStatusBadgeRect[] = [
      { id: 'b3', x: 100, y: 100, width: 80, height: 20 },
      { id: 'b1', x: 100, y: 75, width: 80, height: 20 },
      { id: 'b0', x: 100, y: 60, width: 80, height: 20 },
      { id: 'b2', x: 100, y: 90, width: 80, height: 20 },
    ];
    deoverlapChaserStatusBadges(perm, 4, 60, 100, 3);
    expect(Object.fromEntries(perm.map((b) => [b.id, b.y]))).toEqual(
      Object.fromEntries(unfitFourGap3.map((b) => [b.id, b.y])),
    );
  });
});
