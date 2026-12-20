import { describe, expect, it, vi } from 'vitest';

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
import { VIEWPORT } from '../src/render/coords';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  drawExploreRoamerScoutPill,
  type RoamerScoutPillRectCacheEntry,
} from '../src/scenes/exploreSceneHelpers';
import {
  computeRoamerScoutPillRect,
  type NearbyRoamerScoutView,
  type StageBoxRect,
} from '../src/scenes/sceneHelpers';
import { createRun, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

function rectsIntersect(a: StageBoxRect, b: StageBoxRect, padX = 0, padY = 0): boolean {
  return (
    a.x < b.x + b.width + padX &&
    a.x + a.width > b.x - padX &&
    a.y < b.y + b.height + padY &&
    a.y + a.height > b.y - padY
  );
}

function createMockCanvasCtx(
  onRoundedRect?: (x: number, y: number, w: number, h: number) => void,
  onFillText?: (text: string, x: number, y: number) => void,
): CanvasRenderingContext2D {
  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;
  const recordPt = (x: number, y: number): void => {
    if (Number.isFinite(x)) {
      if (x < pathMinX) pathMinX = x;
      if (x > pathMaxX) pathMaxX = x;
    }
    if (Number.isFinite(y)) {
      if (y < pathMinY) pathMinY = y;
      if (y > pathMaxY) pathMaxY = y;
    }
  };
  const noop = (): void => {};
  return {
    font: '12px monospace',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setLineDash: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: () => {
      pathMinX = Number.POSITIVE_INFINITY;
      pathMinY = Number.POSITIVE_INFINITY;
      pathMaxX = Number.NEGATIVE_INFINITY;
      pathMaxY = Number.NEGATIVE_INFINITY;
    },
    closePath: noop,
    moveTo: (x: number, y: number) => recordPt(x, y),
    lineTo: (x: number, y: number) => recordPt(x, y),
    quadraticCurveTo: (_cx: number, _cy: number, x: number, y: number) => recordPt(x, y),
    arc: noop,
    ellipse: noop,
    fill: () => {
      if (
        onRoundedRect !== undefined &&
        Number.isFinite(pathMinX) &&
        Number.isFinite(pathMinY) &&
        pathMaxX > pathMinX &&
        pathMaxY > pathMinY
      ) {
        onRoundedRect(pathMinX, pathMinY, pathMaxX - pathMinX, pathMaxY - pathMinY);
      }
    },
    stroke: noop,
    strokeText: noop,
    fillText: (text: string, x: number, y: number) => {
      onFillText?.(text, x, y);
    },
    measureText: (text: string) => ({ width: text.length * 7 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
  } as unknown as CanvasRenderingContext2D;
}

describe('[QA-Vis-ExploreRoamerPillOverlap] Multi-roamer scout pill vs chaser status pill anti-overlap', () => {
  it('reproduces QA R100 1F screenshot collision (x=599..871, y=292..316 vs chaser x=554..629, y=281..303) and eliminates overlap with >= 4px vertical gap', () => {
    const northChaserStatusPill: StageBoxRect = {
      x: 554,
      y: 281,
      width: 75,
      height: 22,
    };
    const baseInput = {
      roamerPos: { x: 10, y: 7 },
      playerPos: { x: 8, y: 7 },
      roamerCenterX: 735,
      roamerCenterY: 353,
      tileSize: 52,
      hasStatusPill: true,
      pillWidth: 272,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      hasTopBanner: false,
      hasRelicToast: false,
      hasBottomPromptPill: false,
    };

    // Baseline without avoidRects lands directly on top of northChaserStatusPill
    const baseline = computeRoamerScoutPillRect(baseInput);
    expect(rectsIntersect(baseline, northChaserStatusPill)).toBe(true);

    // With avoidRects, scout pill clears northChaserStatusPill with >= 4px vertical separation
    // AND must NOT slam onto the scouted roamer's own sprite rect [709..761, 327..379]
    const roamerSpriteRect: StageBoxRect = {
      x: baseInput.roamerCenterX - baseInput.tileSize * 0.5,
      y: baseInput.roamerCenterY - baseInput.tileSize * 0.5,
      width: baseInput.tileSize,
      height: baseInput.tileSize,
    };
    const avoided = computeRoamerScoutPillRect({
      ...baseInput,
      avoidRects: [northChaserStatusPill],
      avoidRectCount: 1,
    });
    expect(rectsIntersect(avoided, northChaserStatusPill, 0, 3)).toBe(false);
    expect(rectsIntersect(avoided, roamerSpriteRect)).toBe(false);
    expect(avoided.y).toBe(253);
    expect(avoided.y).toBeGreaterThanOrEqual(96);
    expect(avoided.y + avoided.height).toBeLessThanOrEqual(VIEWPORT.height - 166);
    if (avoided.y < 410) {
      expect(avoided.x + avoided.width).toBeLessThanOrEqual(VIEWPORT.width - 254);
    }
  });

  it('escapes a 3-roamer stacked chaser pill cluster with zero overlap and preserves HUD/minimap/toast/prompt exclusions', () => {
    const stack: readonly StageBoxRect[] = [
      { x: 540, y: 260, width: 80, height: 20 },
      { x: 560, y: 283, width: 80, height: 20 },
      { x: 550, y: 306, width: 80, height: 20 },
    ];
    const rect = computeRoamerScoutPillRect({
      roamerPos: { x: 9, y: 7 },
      playerPos: { x: 7, y: 7 },
      roamerCenterX: 640,
      roamerCenterY: 350,
      tileSize: 52,
      hasStatusPill: true,
      pillWidth: 240,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      hasTopBanner: true,
      hasRelicToast: true,
      hasBottomPromptPill: true,
      avoidRects: stack,
      avoidRectCount: stack.length,
    });
    for (const pill of stack) {
      expect(rectsIntersect(rect, pill, 0, 3)).toBe(false);
    }
    const stackRoamerSprite: StageBoxRect = {
      x: 640 - 26,
      y: 350 - 26,
      width: 52,
      height: 52,
    };
    expect(rectsIntersect(rect, stackRoamerSprite)).toBe(false);
    expect(rect.y).toBe(232);
    // Must stay clear of relic toast (x: 414..866, y: 56..206) and bottom prompt (x: 420..860, y: 471..501)
    const toastRect: StageBoxRect = {
      x: VIEWPORT.width * 0.5 - 226,
      y: 56,
      width: 452,
      height: 150,
    };
    const promptRect: StageBoxRect = {
      x: VIEWPORT.width * 0.5 - 220,
      y: 471,
      width: 440,
      height: 30,
    };
    expect(rectsIntersect(rect, toastRect, 0, 3)).toBe(false);
    expect(rectsIntersect(rect, promptRect, 0, 3)).toBe(false);
    expect(rect.y).toBeGreaterThanOrEqual(124);
    expect(rect.y + rect.height).toBeLessThanOrEqual(VIEWPORT.height - 166);
    if (rect.y < 410) {
      expect(rect.x + rect.width).toBeLessThanOrEqual(VIEWPORT.width - 254);
    }
  });

  it('keeps byte-for-byte identical placement when avoidRects are omitted, empty, or disjoint', () => {
    const input = {
      roamerPos: { x: 6, y: 6 },
      playerPos: { x: 5, y: 6 },
      roamerCenterX: 460,
      roamerCenterY: 320,
      tileSize: 52,
      hasStatusPill: true,
      pillWidth: 220,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
    };
    const baseline = computeRoamerScoutPillRect(input);
    const withEmpty = computeRoamerScoutPillRect({
      ...input,
      avoidRects: [],
      avoidRectCount: 0,
    });
    const withDisjoint = computeRoamerScoutPillRect({
      ...input,
      avoidRects: [{ x: 40, y: 500, width: 80, height: 20 }],
      avoidRectCount: 1,
    });
    expect(withEmpty).toEqual(baseline);
    expect(withDisjoint).toEqual(baseline);
  });

  it('bounds sparse avoidRects to <= 16 own indices and never throws on hostile Proxy getters or NaN coordinates', () => {
    const collidingPill: StageBoxRect = { x: 554, y: 281, width: 75, height: 22 };
    const backing: StageBoxRect[] = [];
    backing.length = 10_000;
    backing[135] = collidingPill;

    let numericGetCount = 0;
    let totalNumericAccesses = 0;
    let touched135 = false;
    const sparseProxy = new Proxy(backing, {
      get(target, prop, receiver): unknown {
        if (typeof prop === 'string' && /^(0|[1-9]\d*)$/.test(prop)) {
          numericGetCount += 1;
          totalNumericAccesses += 1;
          if (Number(prop) === 135) touched135 = true;
        }
        return Reflect.get(target, prop, receiver);
      },
      has(target, prop): boolean {
        if (typeof prop === 'string' && /^(0|[1-9]\d*)$/.test(prop)) {
          totalNumericAccesses += 1;
          if (Number(prop) === 135) touched135 = true;
        }
        return Reflect.has(target, prop);
      },
      getOwnPropertyDescriptor(target, prop): PropertyDescriptor | undefined {
        if (typeof prop === 'string' && /^(0|[1-9]\d*)$/.test(prop)) {
          totalNumericAccesses += 1;
          if (Number(prop) === 135) touched135 = true;
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });

    const baseInput = {
      roamerPos: { x: 10, y: 7 },
      playerPos: { x: 8, y: 7 },
      roamerCenterX: 735,
      roamerCenterY: 353,
      tileSize: 52,
      hasStatusPill: true,
      pillWidth: 272,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
    };

    expect(() => {
      computeRoamerScoutPillRect({
        ...baseInput,
        avoidRects: sparseProxy as readonly StageBoxRect[],
      });
    }).not.toThrow();
    expect(numericGetCount).toBe(0);
    expect(totalNumericAccesses).toBeLessThanOrEqual(16);
    expect(touched135).toBe(false);

    const throwingLenProxy = new Proxy([collidingPill], {
      get(target, prop, receiver): unknown {
        if (prop === 'length') {
          throw new Error('hostile-avoid-rects-len');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const hostileEntry = {} as StageBoxRect;
    Object.defineProperty(hostileEntry, 'x', {
      enumerable: true,
      get: () => {
        throw new Error('hostile-rect-x');
      },
    });
    expect(() => {
      const res = computeRoamerScoutPillRect({
        ...baseInput,
        avoidRects: throwingLenProxy as readonly StageBoxRect[],
      });
      expect(res.width).toBe(272);
    }).not.toThrow();
    expect(() => {
      const res = computeRoamerScoutPillRect({
        ...baseInput,
        avoidRects: [
          hostileEntry,
          { x: Number.NaN, y: Number.POSITIVE_INFINITY, width: -10, height: 0 },
          collidingPill,
        ],
        avoidRectCount: 3,
      });
      expect(rectsIntersect(res, collidingPill, 0, 3)).toBe(false);
    }).not.toThrow();
  });

  it('invalidates drawExploreRoamerScoutPill cache when a neighboring chaser pill moves into its rect, and reuses cache on identical frames', () => {
    const ctx = createMockCanvasCtx();
    const scout: NearbyRoamerScoutView = {
      encounterId: 'enc_b',
      speciesId: 'ember_candle',
      pos: { x: 10, y: 7 },
      distance: 2,
      tier: 'common',
      isBoss: false,
      isChasing: true,
      discovered: false,
      displayName: '未知异兽',
      element: 'fire',
      elementLabel: '火行',
      matchup: 'disadvantage',
      tone: 'danger',
      counterSlotNumber: 1,
      matchupTag: '遭克 · 按[1]换克制',
      label: '未知异兽 · 火行 · 遭克 · 按[1]换克制',
    };
    const playerPos = { x: 8, y: 7 };
    const farPill: StageBoxRect = { x: 120, y: 120, width: 75, height: 22 };
    const collidingPill: StageBoxRect = { x: 554, y: 281, width: 75, height: 22 };

    // Frame 1: neighboring pill is far away -> baseline placement
    let cache: RoamerScoutPillRectCacheEntry | null = drawExploreRoamerScoutPill(
      ctx,
      scout,
      236,
      playerPos,
      735,
      353,
      52,
      VIEWPORT.width,
      VIEWPORT.height,
      false,
      false,
      false,
      false,
      null,
      [farPill],
      1,
    );
    expect(cache).not.toBeNull();
    const rectFrame1 = cache!.rect;
    expect(rectsIntersect(rectFrame1, collidingPill)).toBe(true);

    // Frame 2: exact same inputs -> cache hit returns identical rect object reference
    cache = drawExploreRoamerScoutPill(
      ctx,
      scout,
      236,
      playerPos,
      735,
      353,
      52,
      VIEWPORT.width,
      VIEWPORT.height,
      false,
      false,
      false,
      false,
      cache,
      [farPill],
      1,
    );
    expect(cache!.rect).toBe(rectFrame1);

    // Frame 3: neighboring chaser pill moves into colliding position while scout & player stay put -> cache MUST recompute & clear collision!
    cache = drawExploreRoamerScoutPill(
      ctx,
      scout,
      236,
      playerPos,
      735,
      353,
      52,
      VIEWPORT.width,
      VIEWPORT.height,
      false,
      false,
      false,
      false,
      cache,
      [collidingPill],
      1,
    );
    expect(rectsIntersect(cache!.rect, collidingPill, 0, 3)).toBe(false);
  });

  it('end-to-end ExploreScene.renderExploreStage separates scout pill from neighboring chaser status pills on a multi-roamer surround', () => {
    const baseRun = createRun(20261220, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const px = 8;
    const py = 7;
    const tiles = Array.from({ length: 17 * 13 }, (_, idx) => {
      const x = idx % 17;
      const y = Math.floor(idx / 17);
      return x === 0 || y === 0 || x === 16 || y === 12 ? ('wall' as const) : ('floor' as const);
    });
    const visible = Array.from({ length: 17 * 13 }, () => true);
    const encNorth = {
      id: 'enc_north_chaser',
      speciesId: 'ember_candle',
      tier: 'common' as const,
      pos: { x: px + 1, y: py - 2 },
      resolved: false,
      aiState: 'chasing' as const,
      aggroRadius: 4,
    };
    const encEast = {
      id: 'enc_east_scout',
      speciesId: 'ember_candle',
      tier: 'common' as const,
      pos: { x: px + 2, y: py },
      resolved: false,
      aiState: 'chasing' as const,
      aggroRadius: 4,
    };
    const encSouthEast = {
      id: 'enc_se_chaser',
      speciesId: 'seal_ward',
      tier: 'common' as const,
      pos: { x: px, y: py - 2 },
      resolved: false,
      aiState: 'chasing' as const,
      aggroRadius: 4,
    };
    const run: RunState = {
      ...baseRun,
      phase: 'explore',
      dungeon: {
        ...baseRun.dungeon,
        width: 17,
        height: 13,
        tiles,
        explored: visible,
        visible,
        playerPos: { x: px, y: py },
        encounters: [encNorth, encEast, encSouthEast],
      },
    };
    const vm: UiViewModel = projectRunStateToViewModel(run, { content: CONTENT_PACK });

    const drawnStatusRects: StageBoxRect[] = [];
    let lastDrawnRoundedRect: StageBoxRect | null = null;
    const ctx = createMockCanvasCtx(
      (x, y, width, height) => {
        lastDrawnRoundedRect = { x, y, width, height };
      },
      (text) => {
        if (text.startsWith('追击') && lastDrawnRoundedRect !== null) {
          drawnStatusRects.push(lastDrawnRoundedRect);
        }
      },
    );

    const scene = new ExploreScene() as unknown as {
      runState: RunState | null;
      content: typeof CONTENT_PACK;
      currentVm: UiViewModel | null;
      stageDungeonView: {
        width: number;
        height: number;
        tiles: readonly string[];
        explored: readonly boolean[];
        visible: readonly boolean[];
      };
      cachedRoamerScoutPillRect: RoamerScoutPillRectCacheEntry | null;
      renderExploreStage: (
        context: CanvasRenderingContext2D,
        viewModel: UiViewModel,
        width: number,
        height: number,
      ) => void;
    };
    scene.runState = run;
    scene.content = CONTENT_PACK;
    scene.currentVm = vm;
    scene.stageDungeonView = {
      width: 17,
      height: 13,
      tiles,
      explored: visible,
      visible,
    };
    scene.renderExploreStage(ctx, vm, VIEWPORT.width, VIEWPORT.height);

    expect(drawnStatusRects.length).toBeGreaterThanOrEqual(2);
    expect(scene.cachedRoamerScoutPillRect).not.toBeNull();
    const scoutRect = scene.cachedRoamerScoutPillRect!.rect;
    for (const statusRect of drawnStatusRects) {
      expect(rectsIntersect(scoutRect, statusRect, 0, 3)).toBe(false);
    }
    // Also verify scout pill does not cover the scouted roamer's own sprite rect
    // or any visible chaser's outer chase ring (+16px clearance) or the player tile
    const scoutEntry = scene.cachedRoamerScoutPillRect!;
    const e2eTileSize = scoutEntry.tileSize;
    const e2eRingClearR = Math.ceil(e2eTileSize * 0.485) + 16;
    const e2eRoamerSprite: StageBoxRect = {
      x: scoutEntry.roamerCenterX - e2eTileSize * 0.5,
      y: scoutEntry.roamerCenterY - e2eTileSize * 0.5,
      width: e2eTileSize,
      height: e2eTileSize,
    };
    expect(rectsIntersect(scoutRect, e2eRoamerSprite)).toBe(false);
    for (const enc of [encNorth, encEast, encSouthEast]) {
      const ecx = scoutEntry.roamerCenterX + (enc.pos.x - scoutEntry.roamerX) * e2eTileSize;
      const ecy = scoutEntry.roamerCenterY + (enc.pos.y - scoutEntry.roamerY) * e2eTileSize;
      const ringClearRect: StageBoxRect = {
        x: ecx - e2eRingClearR,
        y: ecy - e2eRingClearR,
        width: e2eRingClearR * 2,
        height: e2eRingClearR * 2,
      };
      expect(rectsIntersect(scoutRect, ringClearRect)).toBe(false);
    }
    const playerStageCx = scoutEntry.roamerCenterX + (px - scoutEntry.roamerX) * e2eTileSize;
    const playerStageCy = scoutEntry.roamerCenterY + (py - scoutEntry.roamerY) * e2eTileSize;
    expect(
      rectsIntersect(scoutRect, {
        x: playerStageCx - e2eTileSize * 0.5,
        y: playerStageCy - e2eTileSize * 0.5,
        width: e2eTileSize,
        height: e2eTileSize,
      }),
    ).toBe(false);
  });

  it('[F1] preserves single-roamer playerDirectlySouth top-HUD placement without covering sprite, and handles compact 1024x640 + NaN coords', () => {
    // 1. Single chasing roamer directly north of player near top HUD (cy=170 -> sprite [144..196], own status pill [120..140])
    const ownStatusPill: StageBoxRect = { x: 600, y: 120, width: 80, height: 20 };
    const spriteRect: StageBoxRect = { x: 640 - 26, y: 170 - 26, width: 52, height: 52 };
    const singleNearTop = computeRoamerScoutPillRect({
      roamerPos: { x: 8, y: 3 },
      playerPos: { x: 8, y: 4 },
      roamerCenterX: 640,
      roamerCenterY: 170,
      tileSize: 52,
      hasStatusPill: true,
      pillWidth: 240,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      hasTopBanner: false,
      avoidRects: [ownStatusPill],
      avoidRectCount: 1,
    });
    expect(singleNearTop.y).toBe(96);
    expect(rectsIntersect(singleNearTop, ownStatusPill)).toBe(false);
    expect(rectsIntersect(singleNearTop, spriteRect)).toBe(false);

    // 2. Compact 1024x640 with toast + prompt + avoidRect clears HUD/minimap/sprite/avoidRect
    const compactPill: StageBoxRect = { x: 460, y: 270, width: 80, height: 20 };
    const compactSprite: StageBoxRect = { x: 512 - 26, y: 330 - 26, width: 52, height: 52 };
    const compactRect = computeRoamerScoutPillRect({
      roamerPos: { x: 8, y: 6 },
      playerPos: { x: 6, y: 6 },
      roamerCenterX: 512,
      roamerCenterY: 330,
      tileSize: 52,
      hasStatusPill: true,
      pillWidth: 220,
      pillHeight: 24,
      viewportWidth: 1024,
      viewportHeight: 640,
      hasTopBanner: true,
      hasRelicToast: true,
      hasBottomPromptPill: true,
      avoidRects: [compactPill],
      avoidRectCount: 1,
    });
    expect(rectsIntersect(compactRect, compactPill, 0, 3)).toBe(false);
    expect(rectsIntersect(compactRect, compactSprite)).toBe(false);
    if (compactRect.y < 410) {
      expect(compactRect.x + compactRect.width).toBeLessThanOrEqual(1024 - 254);
    }

    // 3. NaN roamerCenterX / roamerCenterY degrades cleanly to finite clamped rect (never NaN)
    const nanRect = computeRoamerScoutPillRect({
      roamerPos: { x: 5, y: 5 },
      playerPos: { x: 5, y: 6 },
      roamerCenterX: Number.NaN,
      roamerCenterY: Number.POSITIVE_INFINITY,
      tileSize: Number.NaN,
      hasStatusPill: true,
      pillWidth: 200,
      pillHeight: 24,
    });
    expect(Number.isFinite(nanRect.x)).toBe(true);
    expect(Number.isFinite(nanRect.y)).toBe(true);
    expect(Number.isFinite(nanRect.width)).toBe(true);
    expect(Number.isFinite(nanRect.height)).toBe(true);
  });

  it('[F2] keeps computeRoamerScoutPillRect free of per-call inner closures and { hard, padded } heap objects', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/sceneHelpers.ts'),
      'utf8',
    );
    const fnStart = src.indexOf('export function computeRoamerScoutPillRect(');
    expect(fnStart).toBeGreaterThan(0);
    const fnBody = src.slice(fnStart);
    expect(fnBody).not.toContain('=>');
    expect(fnBody).not.toContain('return { hard, padded }');
    expect(fnBody).not.toContain('.map(');
    expect(fnBody).not.toContain('.filter(');
    expect(fnBody).not.toContain('.sort(');
  });

  it('[F5] guards drawExploreRoamerScoutPill against re-entrant getters, exercises statusBadgeCount===1, and survives throwing ctx.font on >=2 chasers', () => {
    // 1. Re-entrant scout.pos.y getter invoking an inner drawExploreRoamerScoutPill must not corrupt outer rect or avoidCoords
    const ctx = createMockCanvasCtx();
    const outerAvoid: StageBoxRect = { x: 554, y: 281, width: 75, height: 22 };
    const innerAvoid: StageBoxRect = { x: 100, y: 100, width: 50, height: 20 };
    const innerScout: NearbyRoamerScoutView = {
      encounterId: 'enc_inner',
      speciesId: 'seal_ward',
      pos: { x: 3, y: 3 },
      distance: 2,
      tier: 'common',
      isBoss: false,
      isChasing: true,
      discovered: false,
      displayName: '未知异兽',
      element: 'earth',
      elementLabel: '土行',
      matchup: 'neutral',
      tone: 'neutral',
      counterSlotNumber: null,
      matchupTag: '五行平势',
      label: '未知异兽 · 土行 · 五行平势',
    };
    let didReenter = false;
    const outerPos = { x: 10 } as { x: number; y: number };
    Object.defineProperty(outerPos, 'y', {
      enumerable: true,
      get: () => {
        if (!didReenter) {
          didReenter = true;
          drawExploreRoamerScoutPill(
            ctx,
            innerScout,
            180,
            { x: 2, y: 3 },
            200,
            200,
            52,
            VIEWPORT.width,
            VIEWPORT.height,
            false,
            false,
            false,
            false,
            null,
            [innerAvoid],
            1,
          );
        }
        return 7;
      },
    });
    const outerScout: NearbyRoamerScoutView = {
      encounterId: 'enc_outer',
      speciesId: 'ember_candle',
      pos: outerPos,
      distance: 2,
      tier: 'common',
      isBoss: false,
      isChasing: true,
      discovered: false,
      displayName: '未知异兽',
      element: 'fire',
      elementLabel: '火行',
      matchup: 'disadvantage',
      tone: 'danger',
      counterSlotNumber: 1,
      matchupTag: '遭克 · 按[1]换克制',
      label: '未知异兽 · 火行 · 遭克 · 按[1]换克制',
    };
    const outerCache = drawExploreRoamerScoutPill(
      ctx,
      outerScout,
      236,
      { x: 8, y: 7 },
      735,
      353,
      52,
      VIEWPORT.width,
      VIEWPORT.height,
      false,
      false,
      false,
      false,
      null,
      [outerAvoid],
      1,
    );
    expect(didReenter).toBe(true);
    expect(outerCache).not.toBeNull();
    expect(outerCache!.rect.y).toBe(253);
    expect(rectsIntersect(outerCache!.rect, outerAvoid, 0, 3)).toBe(false);
    expect(outerCache!.avoidCoords.slice(0, 4)).toEqual([554, 281, 75, 22]);

    // 2. ExploreScene.renderExploreStage: statusBadgeCount === 1 branch AND throwing ctx.font on >= 2 chasers
    const baseRun = createRun(20261220, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const px = 8;
    const py = 7;
    const tiles = Array.from({ length: 17 * 13 }, (_, idx) => {
      const x = idx % 17;
      const y = Math.floor(idx / 17);
      return x === 0 || y === 0 || x === 16 || y === 12 ? ('wall' as const) : ('floor' as const);
    });
    const visible = Array.from({ length: 17 * 13 }, () => true);

    const makeScene = (run: RunState, vm: UiViewModel) => {
      const scene = new ExploreScene() as unknown as {
        runState: RunState | null;
        content: typeof CONTENT_PACK;
        currentVm: UiViewModel | null;
        stageDungeonView: {
          width: number;
          height: number;
          tiles: readonly string[];
          explored: readonly boolean[];
          visible: readonly boolean[];
        };
        cachedRoamerScoutPillRect: RoamerScoutPillRectCacheEntry | null;
        renderExploreStage: (
          context: CanvasRenderingContext2D,
          viewModel: UiViewModel,
          width: number,
          height: number,
        ) => void;
      };
      scene.runState = run;
      scene.content = CONTENT_PACK;
      scene.currentVm = vm;
      scene.stageDungeonView = { width: 17, height: 13, tiles, explored: visible, visible };
      return scene;
    };

    // 2a. statusBadgeCount === 1 (1 chasing roamer + 1 nearby non-chasing scout)
    const runSingleChaser: RunState = {
      ...baseRun,
      phase: 'explore',
      dungeon: {
        ...baseRun.dungeon,
        width: 17,
        height: 13,
        tiles,
        explored: visible,
        visible,
        playerPos: { x: px, y: py },
        encounters: [
          {
            id: 'enc_single_chaser',
            speciesId: 'ember_candle',
            tier: 'common',
            pos: { x: px + 1, y: py - 2 },
            resolved: false,
            aiState: 'chasing',
            aggroRadius: 4,
          },
          {
            id: 'enc_idle_scout',
            speciesId: 'ember_candle',
            tier: 'common',
            pos: { x: px + 2, y: py },
            resolved: false,
            aiState: 'idle',
            aggroRadius: 4,
          },
        ],
      },
    };
    const vmSingle = projectRunStateToViewModel(runSingleChaser, { content: CONTENT_PACK });
    const drawnSingleStatus: StageBoxRect[] = [];
    let lastRectSingle: StageBoxRect | null = null;
    const singleCtx = createMockCanvasCtx(
      (x, y, width, height) => {
        lastRectSingle = { x, y, width, height };
      },
      (text) => {
        if (text.startsWith('追击') && lastRectSingle !== null) {
          drawnSingleStatus.push(lastRectSingle);
        }
      },
    );
    const sceneSingle = makeScene(runSingleChaser, vmSingle);
    sceneSingle.renderExploreStage(singleCtx, vmSingle, VIEWPORT.width, VIEWPORT.height);
    expect(drawnSingleStatus.length).toBe(1);
    expect(sceneSingle.cachedRoamerScoutPillRect).not.toBeNull();
    expect(rectsIntersect(sceneSingle.cachedRoamerScoutPillRect!.rect, drawnSingleStatus[0]!, 0, 3)).toBe(false);

    // 2b. Throwing ctx.font setter on >= 2 chasers must NOT throw
    const runTwoChasers: RunState = {
      ...baseRun,
      phase: 'explore',
      dungeon: {
        ...baseRun.dungeon,
        width: 17,
        height: 13,
        tiles,
        explored: visible,
        visible,
        playerPos: { x: px, y: py },
        encounters: [
          {
            id: 'enc_font_c1',
            speciesId: 'ember_candle',
            tier: 'common',
            pos: { x: px + 1, y: py - 2 },
            resolved: false,
            aiState: 'chasing',
            aggroRadius: 4,
          },
          {
            id: 'enc_font_c2',
            speciesId: 'seal_ward',
            tier: 'common',
            pos: { x: px + 2, y: py },
            resolved: false,
            aiState: 'chasing',
            aggroRadius: 4,
          },
        ],
      },
    };
    const vmTwo = projectRunStateToViewModel(runTwoChasers, { content: CONTENT_PACK });
    const throwingFontCtx = createMockCanvasCtx();
    Object.defineProperty(throwingFontCtx, 'font', {
      enumerable: true,
      configurable: true,
      get: () => '12px monospace',
      set: () => {
        throw new Error('readonly-ctx-font');
      },
    });
    const sceneTwo = makeScene(runTwoChasers, vmTwo);
    expect(() => {
      sceneTwo.renderExploreStage(throwingFontCtx, vmTwo, VIEWPORT.width, VIEWPORT.height);
    }).not.toThrow();
  });

  it('[QA-Vis-ExploreScoutPillRoamerRingClip] avoids upper roamer r=23px outer chase ring with >= +16px clearance while keeping 0px2 overlap with labels, player, and HUD', () => {
    // Reproduces QA R105 1F screenshot: tileSize=48, upper chaser at (591, 263) with outer chase
    // ring r=23px (x=[568..614], y=[240..286]) and status pill at y=291..311 (x=554..629).
    // Previously, shifting the scout pill above the status pill landed at x=[600..872], y=[263..287],
    // grazing the upper roamer's outer chase ring along x=[600..614], y=[263..286].
    const tileSize = 48;
    const outerChaseRingR = 23;
    const ringClearancePad = 16;
    const upperRoamerCx = 591;
    const upperRoamerCy = 263;
    const upperStatusPill: StageBoxRect = { x: 554, y: 291, width: 75, height: 20 };
    const scoutedRoamerCx = 736;
    const scoutedRoamerCy = 359;
    const playerTileRect: StageBoxRect = {
      x: 640 - tileSize * 0.5,
      y: 359 - tileSize * 0.5,
      width: tileSize,
      height: tileSize,
    };

    const rect = computeRoamerScoutPillRect({
      roamerPos: { x: 10, y: 7 },
      playerPos: { x: 8, y: 7 },
      roamerCenterX: scoutedRoamerCx,
      roamerCenterY: scoutedRoamerCy,
      tileSize,
      hasStatusPill: true,
      pillWidth: 272,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      hasTopBanner: false,
      hasRelicToast: false,
      hasBottomPromptPill: false,
      avoidRects: [upperStatusPill],
      avoidRectCount: 1,
    });

    // Must clear upper roamer r=23px outer chase ring with >= +16px clearance (box radius >= 39px)
    const upperRingClearRect: StageBoxRect = {
      x: upperRoamerCx - (outerChaseRingR + ringClearancePad),
      y: upperRoamerCy - (outerChaseRingR + ringClearancePad),
      width: (outerChaseRingR + ringClearancePad) * 2,
      height: (outerChaseRingR + ringClearancePad) * 2,
    };
    expect(rectsIntersect(rect, upperRingClearRect)).toBe(false);

    // Exact circle-to-AABB clearance from upper roamer outer chase ring (r=23px) >= 16px
    const closestX = Math.max(rect.x, Math.min(upperRoamerCx, rect.x + rect.width));
    const closestY = Math.max(rect.y, Math.min(upperRoamerCy, rect.y + rect.height));
    const distFromRingEdge = Math.hypot(closestX - upperRoamerCx, closestY - upperRoamerCy) - outerChaseRingR;
    expect(distFromRingEdge).toBeGreaterThanOrEqual(ringClearancePad);

    // Must also clear scouted roamer's own r=23px outer chase ring with >= +16px clearance
    const scoutRingClearRect: StageBoxRect = {
      x: scoutedRoamerCx - (outerChaseRingR + ringClearancePad),
      y: scoutedRoamerCy - (outerChaseRingR + ringClearancePad),
      width: (outerChaseRingR + ringClearancePad) * 2,
      height: (outerChaseRingR + ringClearancePad) * 2,
    };
    expect(rectsIntersect(rect, scoutRingClearRect)).toBe(false);

    // Zero overlap with status pill, player tile, top/bottom HUD, and right minimap
    expect(rectsIntersect(rect, upperStatusPill, 0, 3)).toBe(false);
    expect(rectsIntersect(rect, playerTileRect)).toBe(false);
    expect(rect.y).toBeGreaterThanOrEqual(96);
    expect(rect.y + rect.height).toBeLessThanOrEqual(VIEWPORT.height - 166);
    if (rect.y < 410) {
      expect(rect.x + rect.width).toBeLessThanOrEqual(VIEWPORT.width - 254);
    }

    // Cramped near-minimap case: right shift is blocked by minimap, so pill escapes cleanly above ring+16
    const nearMinimapUpperPill: StageBoxRect = { x: 752, y: 291, width: 75, height: 20 };
    const nearMinimapUpperCx = 752 + 75 * 0.5;
    const nearMinimapUpperCy = 291 - 4 - tileSize * 0.5;
    const crampedRect = computeRoamerScoutPillRect({
      roamerPos: { x: 13, y: 7 },
      playerPos: { x: 11, y: 7 },
      roamerCenterX: 900,
      roamerCenterY: 359,
      tileSize,
      hasStatusPill: true,
      pillWidth: 272,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      avoidRects: [nearMinimapUpperPill],
      avoidRectCount: 1,
    });
    const crampedUpperRingClearRect: StageBoxRect = {
      x: nearMinimapUpperCx - (outerChaseRingR + ringClearancePad),
      y: nearMinimapUpperCy - (outerChaseRingR + ringClearancePad),
      width: (outerChaseRingR + ringClearancePad) * 2,
      height: (outerChaseRingR + ringClearancePad) * 2,
    };
    expect(rectsIntersect(crampedRect, crampedUpperRingClearRect)).toBe(false);
    expect(rectsIntersect(crampedRect, nearMinimapUpperPill, 0, 3)).toBe(false);
    if (crampedRect.y < 410) {
      expect(crampedRect.x + crampedRect.width).toBeLessThanOrEqual(VIEWPORT.width - 254);
    }
  });

  it('closes 5870b8e0 R1 [F4]: handles flipped-above neighbor chaser, same-column north chaser when playerDirectlySouth, non-roamer avoidRects without phantom rings, and player tile protection at all bearings', () => {
    const tileSize = 48;
    const ringR = Math.ceil(tileSize * 0.5);
    const ringClearHalf = ringR + 16;

    // 1. Flipped-above neighbor chaser: player=(8,7), scout=(9,7) at (688,359), neighbor=(7,6) at (592,311)
    // Neighbor is 1 tile north of player -> its status pill flips ABOVE sprite to y = 311 - 24 - 20 - 4 = 263
    const flippedNeighborPill: StageBoxRect = { x: 554.5, y: 263, width: 75, height: 20 };
    const flippedNeighborSprite: StageBoxRect = {
      x: 592 - ringR,
      y: 311 - ringR,
      width: ringR * 2,
      height: ringR * 2,
    };
    const flippedNeighborRingClear: StageBoxRect = {
      x: 592 - ringClearHalf,
      y: 311 - ringClearHalf,
      width: ringClearHalf * 2,
      height: ringClearHalf * 2,
    };
    const rect1 = computeRoamerScoutPillRect({
      roamerPos: { x: 9, y: 7 },
      playerPos: { x: 8, y: 7 },
      roamerCenterX: 688,
      roamerCenterY: 359,
      tileSize,
      hasStatusPill: true,
      pillWidth: 272,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      avoidRects: [flippedNeighborPill],
      avoidRectCount: 1,
    });
    expect(rectsIntersect(rect1, flippedNeighborSprite)).toBe(false);
    expect(rectsIntersect(rect1, flippedNeighborRingClear)).toBe(false);
    expect(rectsIntersect(rect1, flippedNeighborPill, 0, 3)).toBe(false);

    // 2. Same-column north chaser when playerDirectlySouth: player=(8,7), scout=(8,6) at (640,311), upper=(8,4) at (640,215)
    // Upper chaser's below-pill is at y = 215 + 24 + 4 = 243 (must NOT be misclassified as scout's own above-pill at y = 263)
    const northChaserPill: StageBoxRect = { x: 602.5, y: 243, width: 75, height: 20 };
    const northChaserSprite: StageBoxRect = {
      x: 640 - ringR,
      y: 215 - ringR,
      width: ringR * 2,
      height: ringR * 2,
    };
    const northChaserRingClear: StageBoxRect = {
      x: 640 - ringClearHalf,
      y: 215 - ringClearHalf,
      width: ringClearHalf * 2,
      height: ringClearHalf * 2,
    };
    const rect2 = computeRoamerScoutPillRect({
      roamerPos: { x: 8, y: 6 },
      playerPos: { x: 8, y: 7 },
      roamerCenterX: 640,
      roamerCenterY: 311,
      tileSize,
      hasStatusPill: true,
      pillWidth: 272,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      avoidRects: [northChaserPill],
      avoidRectCount: 1,
    });
    expect(rectsIntersect(rect2, northChaserSprite)).toBe(false);
    expect(rectsIntersect(rect2, northChaserRingClear)).toBe(false);
    expect(rectsIntersect(rect2, northChaserPill, 0, 3)).toBe(false);

    // 3. Non-roamer avoidRect (e.g. 48x48 player tile) disjoint from baseline MUST NOT create phantom ring or displace pill
    const baselineNoAvoid = computeRoamerScoutPillRect({
      roamerPos: { x: 10, y: 7 },
      playerPos: { x: 8, y: 7 },
      roamerCenterX: 736,
      roamerCenterY: 359,
      tileSize,
      hasStatusPill: true,
      pillWidth: 272,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
    });
    const rect3 = computeRoamerScoutPillRect({
      roamerPos: { x: 10, y: 7 },
      playerPos: { x: 8, y: 7 },
      roamerCenterX: 736,
      roamerCenterY: 359,
      tileSize,
      hasStatusPill: true,
      pillWidth: 272,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      avoidRects: [{ x: 616, y: 335, width: 48, height: 48 }],
      avoidRectCount: 1,
    });
    expect(rect3).toEqual(baselineNoAvoid);

    // 4. Player tile protected at non-south bearing: player=(10,5) at (640,359), scout=(10,7) at (640,455), neighbor=(7,5) at (496,359)
    const neighborWestPill: StageBoxRect = { x: 458.5, y: 387, width: 75, height: 20 };
    const playerTileRect: StageBoxRect = {
      x: 640 - ringR,
      y: 359 - ringR,
      width: ringR * 2,
      height: ringR * 2,
    };
    const rect4 = computeRoamerScoutPillRect({
      roamerPos: { x: 10, y: 7 },
      playerPos: { x: 10, y: 5 },
      roamerCenterX: 640,
      roamerCenterY: 455,
      tileSize,
      hasStatusPill: true,
      pillWidth: 272,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      avoidRects: [neighborWestPill],
      avoidRectCount: 1,
    });
    expect(rectsIntersect(rect4, playerTileRect)).toBe(false);
    expect(rectsIntersect(rect4, neighborWestPill, 0, 3)).toBe(false);
  });
});
