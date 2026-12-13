import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawCourtyardLanternMotesOverlay,
  type DungeonRenderCell,
} from '../src/render/tiles';

type HostileGlobalAlphaMode =
  | 'readonly-getter'
  | 'throwing-getter-and-setter'
  | 'throwing-setter-only';

interface RecordedArcGeom {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface RecordedRectGeom {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedFillOp {
  readonly style: string;
  readonly alpha: number;
  readonly arcs: readonly RecordedArcGeom[];
}

interface RecordedClipOp {
  readonly rects: readonly RecordedRectGeom[];
}

interface PerfStubOptions {
  readonly initialAlpha?: number;
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly hostileMode?: HostileGlobalAlphaMode;
  readonly throwOnFillIndex?: number;
}

interface PerfRecordingCtx {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: RecordedFillOp[];
  readonly clips: RecordedClipOp[];
  readonly fillStyleWrites: string[];
  readonly counts: {
    save: number;
    restore: number;
    rect: number;
    clip: number;
    fill: number;
  };
  readonly getSaveDepth: () => number;
  readonly getSetterThrowsAfterDrawError: () => number;
}

function createPerfRecordingCtx(options: PerfStubOptions = {}): PerfRecordingCtx {
  const initialAlpha = options.initialAlpha ?? 1;
  const nonSnapshotting = options.nonSnapshottingSaveRestore ?? false;
  const hostileMode = options.hostileMode;
  const throwOnFillIndex = options.throwOnFillIndex;

  const fills: RecordedFillOp[] = [];
  const clips: RecordedClipOp[] = [];
  const fillStyleWrites: string[] = [];
  const counts = {
    save: 0,
    restore: 0,
    rect: 0,
    clip: 0,
    fill: 0,
  };

  interface Snapshot {
    fillStyle: unknown;
    globalAlpha: number;
  }

  let saveDepth = 0;
  let globalAlpha = initialAlpha;
  let fillStyle: unknown = '#0B0F1A';
  let drawErrorThrown = false;
  let setterThrowsAfterDrawError = 0;
  let fillCallCounter = 0;
  let pendingArcs: RecordedArcGeom[] = [];
  let pendingRects: RecordedRectGeom[] = [];
  const stack: Snapshot[] = [];

  const toStyleLabel = (v: unknown): string => (typeof v === 'string' ? v : String(v));

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
      fillStyleWrites.push(toStyleLabel(v));
    },
    strokeStyle: '#0B0F1A',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalCompositeOperation: 'source-over',
    save(): void {
      saveDepth += 1;
      counts.save += 1;
      if (!nonSnapshotting) {
        stack.push({ fillStyle, globalAlpha });
      }
    },
    restore(): void {
      saveDepth -= 1;
      counts.restore += 1;
      if (!nonSnapshotting) {
        const snap = stack.pop();
        if (snap !== undefined) {
          fillStyle = snap.fillStyle;
          globalAlpha = snap.globalAlpha;
        }
      }
    },
    beginPath(): void {
      pendingArcs = [];
      pendingRects = [];
    },
    closePath(): void {},
    moveTo(): void {},
    lineTo(): void {},
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      pendingArcs.push({ x, y, r, startAngle, endAngle });
    },
    rect(x: number, y: number, w: number, h: number): void {
      counts.rect += 1;
      pendingRects.push({ x, y, w, h });
    },
    clip(): void {
      counts.clip += 1;
      clips.push({ rects: pendingRects.slice() });
    },
    fill(): void {
      const idx = fillCallCounter;
      fillCallCounter += 1;
      if (throwOnFillIndex !== undefined && idx === throwOnFillIndex) {
        drawErrorThrown = true;
        throw new Error(`simulated perf fill failure at #${idx}`);
      }
      counts.fill += 1;
      fills.push({
        style: toStyleLabel(fillStyle),
        alpha: globalAlpha,
        arcs: pendingArcs.slice(),
      });
    },
    stroke(): void {},
    fillRect(): void {},
    strokeRect(): void {},
    clearRect(): void {},
    translate(): void {},
    scale(): void {},
    rotate(): void {},
    setLineDash(): void {},
  };

  if (hostileMode === 'readonly-getter') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
    });
  } else if (hostileMode === 'throwing-getter-and-setter') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error('simulated globalAlpha get failure');
      },
      set: () => {
        if (drawErrorThrown) {
          setterThrowsAfterDrawError += 1;
        }
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else if (hostileMode === 'throwing-setter-only') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
      set: () => {
        if (drawErrorThrown) {
          setterThrowsAfterDrawError += 1;
        }
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => globalAlpha,
      set: (v: number) => {
        globalAlpha = v;
      },
    });
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    fills,
    clips,
    fillStyleWrites,
    counts,
    getSaveDepth: () => saveDepth,
    getSetterThrowsAfterDrawError: () => setterThrowsAfterDrawError,
  };
}

function makeCell(
  x: number,
  y: number,
  opts: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
  } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: opts.walkable ?? true,
    fog: opts.fog ?? 'visible',
    marker: opts.marker ?? 'none',
    hasLantern: opts.hasLantern ?? false,
  };
}

function expandRectsToTileKeys(
  rects: readonly RecordedRectGeom[],
  originX: number,
  originY: number,
  tileSize: number,
): Set<string> {
  const keys = new Set<string>();
  for (const r of rects) {
    const cols = Math.round(r.w / tileSize);
    expect(cols).toBeGreaterThanOrEqual(1);
    expect(r.w).toBeCloseTo(cols * tileSize, 4);
    expect(r.h).toBeCloseTo(tileSize, 4);
    const rawGx0 = (r.x - originX) / tileSize;
    const rawGy = (r.y - originY) / tileSize;
    const gx0 = Math.round(rawGx0);
    const gy = Math.round(rawGy);
    expect(rawGx0).toBeCloseTo(gx0, 4);
    expect(rawGy).toBeCloseTo(gy, 4);
    for (let dx = 0; dx < cols; dx += 1) {
      const key = `${gx0 + dx},${gy}`;
      expect(keys.has(key), `duplicate tile coverage at (${key})`).toBe(false);
      keys.add(key);
    }
  }
  return keys;
}

function rectUnionCoversPoint(
  rects: readonly RecordedRectGeom[],
  px: number,
  py: number,
): boolean {
  for (const r of rects) {
    if (px >= r.x - 1e-6 && px <= r.x + r.w + 1e-6 && py >= r.y - 1e-6 && py <= r.y + r.h + 1e-6) {
      return true;
    }
  }
  return false;
}

afterEach(() => {
  disposeTileCaches();
});

describe('[R106-3][P2] 1F drawCourtyardLanternMotesOverlay clip-rect culling, horizontal run-merge & two-pass fillStyle batching', () => {
  it('1. culls 20x10 room clip rects strictly to active emitter envelopes, merges horizontal runs across sorted/unsorted/duplicated inputs, and never leaks into walls/fog', () => {
    const theme1 = FLOOR_THEMES[1];
    const tileSize = 48;
    const originX = 16;
    const originY = 24;
    const vpW = 1280;
    const vpH = 720;

    // 1a. Large 20x10 room (200 visible walkable tiles) with 1 focal lantern at (5, 5):
    //     Loop 4 fills the remaining 7 slots with sparse even-parity courtyard plinth anchors (8 total),
    //     yet horizontal run-merging still compresses 200 tiles down to <= 24 rects (< 200 / 8).
    const room200Single: DungeonRenderCell[] = [];
    const visibleRoomKeys = new Set<string>();
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 20; x += 1) {
        room200Single.push(makeCell(x, y, { hasLantern: x === 5 && y === 5 }));
        visibleRoomKeys.add(`${x},${y}`);
      }
    }

    const singleRec = createPerfRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      singleRec.ctx,
      room200Single,
      originX,
      originY,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      vpW,
      vpH,
    );
    expect(singleRec.getSaveDepth()).toBe(0);
    expect(singleRec.counts.clip).toBe(1);
    expect(singleRec.counts.rect).toBeLessThanOrEqual(24);
    expect(singleRec.counts.rect).toBeLessThan(room200Single.length / 8);

    // Every emitted mote's ±r bounding box corners must be fully covered by the merged clip rects
    expect(singleRec.fills.length).toBeGreaterThanOrEqual(32);
    const singleRects = singleRec.clips[0]?.rects ?? [];
    const singleCoveredKeys = expandRectsToTileKeys(singleRects, originX, originY, tileSize);
    for (const key of singleCoveredKeys) {
      expect(visibleRoomKeys.has(key), `unexpected clip tile ${key}`).toBe(true);
    }
    for (const f of singleRec.fills) {
      const a = f.arcs[0];
      expect(a).toBeDefined();
      if (a !== undefined) {
        for (const [cx, cy] of [
          [a.x - a.r, a.y - a.r],
          [a.x + a.r, a.y - a.r],
          [a.x - a.r, a.y + a.r],
          [a.x + a.r, a.y + a.r],
        ] as const) {
          expect(rectUnionCoversPoint(singleRects, cx, cy)).toBe(true);
        }
      }
    }

    // 1a-bis + 1b. Exact single-emitter 3x3 envelope culling (13, 2 has 0 plinth anchors in all 8 neighbors
    //              and surrounding distant odd-parity plain floor tiles across a 20x10 span) merges into
    //              EXACTLY 3 rects, and unsorted + duplicated input produces the EXACT same 3 rects.
    const isolatedSingleRoom: DungeonRenderCell[] = [];
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 20; x += 1) {
        const in3x3 = Math.abs(x - 13) <= 1 && Math.abs(y - 2) <= 1;
        if (in3x3 || ((x + y) & 1) === 1) {
          isolatedSingleRoom.push(makeCell(x, y, { hasLantern: x === 13 && y === 2 }));
        }
      }
    }
    const isoSingleRec = createPerfRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      isoSingleRec.ctx,
      isolatedSingleRoom,
      originX,
      originY,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      vpW,
      vpH,
    );
    expect(isoSingleRec.getSaveDepth()).toBe(0);
    expect(isoSingleRec.counts.clip).toBe(1);
    expect(isoSingleRec.counts.rect).toBe(3);
    expect(isoSingleRec.clips[0]?.rects).toEqual([
      { x: originX + 12 * tileSize, y: originY + 1 * tileSize, w: 3 * tileSize, h: tileSize },
      { x: originX + 12 * tileSize, y: originY + 2 * tileSize, w: 3 * tileSize, h: tileSize },
      { x: originX + 12 * tileSize, y: originY + 3 * tileSize, w: 3 * tileSize, h: tileSize },
    ]);

    const shuffledWithDups: DungeonRenderCell[] = [];
    for (let i = isolatedSingleRoom.length - 1; i >= 0; i -= 1) {
      const idx = (i * 37 + 13) % isolatedSingleRoom.length;
      const cell = isolatedSingleRoom[idx];
      if (cell !== undefined) {
        shuffledWithDups.push(cell);
      }
    }
    // Inject explicit duplicate cells around the emitter
    shuffledWithDups.push(
      makeCell(13, 2, { hasLantern: true }),
      makeCell(12, 2),
      makeCell(14, 2),
      makeCell(12, 1),
    );
    const shuffledRec = createPerfRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      shuffledRec.ctx,
      shuffledWithDups,
      originX,
      originY,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      vpW,
      vpH,
    );
    expect(shuffledRec.counts.clip).toBe(1);
    expect(shuffledRec.clips[0]?.rects).toEqual(isoSingleRec.clips[0]?.rects);

    // 1c. Large 20x10 room (200 tiles) with 8 disjoint emitters:
    //     At most 3 merged rows per emitter (<= 24 rects total, far below 200),
    //     every covered tile strictly belongs to visibleRoomKeys, and every mote ±r box is covered.
    const eightEmitterCoords = new Set([
      '2,2',
      '7,2',
      '12,2',
      '17,2',
      '2,7',
      '7,7',
      '12,7',
      '17,7',
    ]);
    const room200Eight: DungeonRenderCell[] = [];
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 20; x += 1) {
        room200Eight.push(makeCell(x, y, { hasLantern: eightEmitterCoords.has(`${x},${y}`) }));
      }
    }
    const eightRec = createPerfRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      eightRec.ctx,
      room200Eight,
      originX,
      originY,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      vpW,
      vpH,
    );
    expect(eightRec.getSaveDepth()).toBe(0);
    expect(eightRec.counts.clip).toBe(1);
    expect(eightRec.counts.rect).toBeLessThanOrEqual(24);
    expect(eightRec.counts.rect).toBeLessThan(room200Eight.length / 8);

    const eightRects = eightRec.clips[0]?.rects ?? [];
    const coveredEightKeys = expandRectsToTileKeys(eightRects, originX, originY, tileSize);
    expect(coveredEightKeys.size).toBe(72); // 8 disjoint emitters * 3x3 envelope
    for (const key of coveredEightKeys) {
      expect(visibleRoomKeys.has(key), `unexpected clip tile ${key}`).toBe(true);
    }
    for (const f of eightRec.fills) {
      const a = f.arcs[0];
      expect(a).toBeDefined();
      if (a !== undefined) {
        expect(rectUnionCoversPoint(eightRects, a.x - a.r, a.y - a.r)).toBe(true);
        expect(rectUnionCoversPoint(eightRects, a.x + a.r, a.y + a.r)).toBe(true);
      }
    }

    // 1c-bis. Reversed/shuffled 8-emitter room (72 filtered clip tiles > 64, exercising O(n log n) heapsort path)
    //         produces the exact same 24 horizontally merged clip rects as row-major sorted input
    const reversedEight = room200Eight.slice().reverse();
    const reversedEightRec = createPerfRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      reversedEightRec.ctx,
      reversedEight,
      originX,
      originY,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      vpW,
      vpH,
    );
    expect(reversedEightRec.counts.clip).toBe(1);
    expect(reversedEightRec.counts.rect).toBe(eightRec.counts.rect);
    expect(reversedEightRec.clips[0]?.rects).toEqual(eightRects);

    // 1d. Wall/fog gap inside an emitter's 3x3 envelope splits the horizontal run (never bridges across walls/fog)
    const gapCells: readonly DungeonRenderCell[] = [
      makeCell(4, 4),
      makeCell(5, 4, { walkable: false, fog: 'visible' }), // wall gap on top row
      makeCell(6, 4),
      makeCell(4, 5),
      makeCell(5, 5, { hasLantern: true }),
      makeCell(6, 5),
      makeCell(4, 6),
      makeCell(5, 6, { walkable: true, fog: 'explored' }), // explored fog gap on bottom row
      makeCell(6, 6),
    ];
    const gapRec = createPerfRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      gapRec.ctx,
      gapCells,
      originX,
      originY,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      vpW,
      vpH,
    );
    expect(gapRec.clips[0]?.rects).toEqual([
      { x: originX + 4 * tileSize, y: originY + 4 * tileSize, w: tileSize, h: tileSize },
      { x: originX + 6 * tileSize, y: originY + 4 * tileSize, w: tileSize, h: tileSize },
      { x: originX + 4 * tileSize, y: originY + 5 * tileSize, w: 3 * tileSize, h: tileSize },
      { x: originX + 4 * tileSize, y: originY + 6 * tileSize, w: tileSize, h: tileSize },
      { x: originX + 6 * tileSize, y: originY + 6 * tileSize, w: tileSize, h: tileSize },
    ]);
  });

  it('2. batches 8 emitters x 3 motes into two passes with strictly <= 2 fillStyle writes per frame (halos first, cores second)', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const tileSize = 48;
    const expectedMoteR = Math.max(0.85, (1.45 * tileSize) / TILE_METRICS.size);
    const expectedHaloR = expectedMoteR * 2.2;

    const eightCells: DungeonRenderCell[] = [];
    for (let i = 0; i < 8; i += 1) {
      eightCells.push(makeCell(i * 2 + 1, 2, { hasLantern: true }));
    }

    for (const t of [0, 0.72, 1.4, 2.8] as const) {
      const rec = createPerfRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        rec.ctx,
        eightCells,
        0,
        0,
        tileSize,
        theme1,
        t,
        undefined,
        undefined,
        1200,
        400,
      );

      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.save).toBe(rec.counts.restore);

      // At 8 emitters * 2..3 visible motes -> 16..24 halos + 16..24 cores = 32..48 fills
      expect(rec.fills.length, `t=${t}: must emit >= 32 fills across 8 emitters`).toBeGreaterThanOrEqual(32);
      expect(rec.fills.length, `t=${t}: at most 48 fills across 8 emitters`).toBeLessThanOrEqual(48);

      // Strict R106-3 perf contract: at most 2 ctx.fillStyle setter writes per frame!
      expect(
        rec.fillStyleWrites.length,
        `t=${t}: fillStyle setter writes must be <= 2 (was ${rec.fillStyleWrites.length})`,
      ).toBeLessThanOrEqual(2);
      expect(rec.fillStyleWrites).toEqual([p1.lanternCorePrimary, p1.lanternCoreBright]);

      // Pass A (all outer halos) strictly precedes Pass B (all inner bright cores)
      const half = rec.fills.length / 2;
      expect(Number.isInteger(half)).toBe(true);
      for (let i = 0; i < half; i += 1) {
        const halo = rec.fills[i];
        const core = rec.fills[i + half];
        expect(halo?.style).toBe(p1.lanternCorePrimary);
        expect(core?.style).toBe(p1.lanternCoreBright);
        expect(halo?.arcs[0]?.r).toBeCloseTo(expectedHaloR, 5);
        expect(core?.arcs[0]?.r).toBeCloseTo(expectedMoteR, 5);
        // Same mote index in Pass A & Pass B shares exact (x, y) coordinates
        expect(core?.arcs[0]?.x).toBeCloseTo(halo?.arcs[0]?.x ?? Number.NaN, 6);
        expect(core?.arcs[0]?.y).toBeCloseTo(halo?.arcs[0]?.y ?? Number.NaN, 6);
      }
    }
  });

  it('3. culls off-screen clip tiles, guards extreme finite overflow & clipRectCount===0 early-out, and clears scratch buffers across hostile globalAlpha and mid-draw throws', () => {
    const theme1 = FLOOR_THEMES[1];
    const tileSize = 48;

    // 3a. Off-screen neighbor tiles around edge emitter (0, 0) are excluded by viewport [0, vpW] x [0, vpH]
    const edgeCells: readonly DungeonRenderCell[] = [
      makeCell(-1, -1),
      makeCell(0, -1),
      makeCell(1, -1),
      makeCell(-1, 0),
      makeCell(0, 0, { hasLantern: true }),
      makeCell(1, 0),
      makeCell(-1, 1),
      makeCell(0, 1),
      makeCell(1, 1),
    ];
    const edgeRec = createPerfRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      edgeRec.ctx,
      edgeCells,
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      320,
      240,
    );
    expect(edgeRec.counts.clip).toBe(1);
    expect(edgeRec.clips[0]?.rects).toEqual([
      { x: 0, y: 0, w: 2 * tileSize, h: tileSize },
      { x: 0, y: tileSize, w: 2 * tileSize, h: tileSize },
    ]);
    expect(edgeRec.fillStyleWrites.length).toBeLessThanOrEqual(2);

    // 3b. Completely off-screen tile inside emitter cullMargin (y = -1.51 -> ry+tileSize = -24.48 <= 0)
    //     produces 0 viewport-intersecting clip rects and returns early before ctx.save()/clip()
    const offscreenWithinMarginRec = createPerfRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      offscreenWithinMarginRec.ctx,
      [makeCell(2, -1.51, { hasLantern: true })],
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      320,
      240,
    );
    expect(offscreenWithinMarginRec.counts.save).toBe(0);
    expect(offscreenWithinMarginRec.counts.clip).toBe(0);
    expect(offscreenWithinMarginRec.counts.rect).toBe(0);
    expect(offscreenWithinMarginRec.fills).toHaveLength(0);
    expect(offscreenWithinMarginRec.fillStyleWrites).toHaveLength(0);

    // 3c. Extreme finite overflow guards: never emit Infinity/NaN rects or leave save imbalanced
    const nearMaxOriginRec = createPerfRecordingCtx();
    expect(() =>
      drawCourtyardLanternMotesOverlay(
        nearMaxOriginRec.ctx,
        [makeCell(0, 0, { hasLantern: true }), makeCell(1, 0)],
        Number.MAX_VALUE - 1.5e307,
        0,
        1e307,
        theme1,
        0.72,
      ),
    ).not.toThrow();
    expect(nearMaxOriginRec.getSaveDepth()).toBe(0);
    for (const c of nearMaxOriginRec.clips) {
      for (const r of c.rects) {
        expect(Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.w) && Number.isFinite(r.h)).toBe(true);
        expect(Number.isFinite(r.x + r.w) && Number.isFinite(r.y + r.h)).toBe(true);
      }
    }

    // 3d. Single-read TOCTOU immunity on single cell + clipRectCount === 0 early-out (off-screen apron emitter
    //     with zero on-screen walkable clip rects) skips save/clip/fills cleanly
    let reads = 0;
    const disappearingCell: DungeonRenderCell = {
      x: 2,
      y: 2,
      get walkable(): boolean {
        reads += 1;
        return reads <= 1;
      },
      fog: 'visible',
      marker: 'sanctuary',
      hasLantern: true,
    };
    const singleSnapRec = createPerfRecordingCtx();
    drawCourtyardLanternMotesOverlay(singleSnapRec.ctx, [disappearingCell], 0, 0, tileSize, theme1, 0.72);
    expect(reads).toBe(1);
    expect(singleSnapRec.getSaveDepth()).toBe(0);

    const zeroClipRec = createPerfRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      zeroClipRec.ctx,
      [makeCell(10, 2, { hasLantern: true })],
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      10 * tileSize,
      480,
    );
    expect(zeroClipRec.counts.save).toBe(0);
    expect(zeroClipRec.counts.clip).toBe(0);
    expect(zeroClipRec.fills).toHaveLength(0);
    expect(zeroClipRec.getSaveDepth()).toBe(0);

    // 3e. All 3 hostile globalAlpha modes remain resilient and keep fillStyle writes <= 2
    const sampleCells: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { hasLantern: true }),
      makeCell(3, 2),
      makeCell(5, 2, { marker: 'sanctuary' }),
    ];
    for (const mode of ['readonly-getter', 'throwing-getter-and-setter', 'throwing-setter-only'] as const) {
      const hRec = createPerfRecordingCtx({
        initialAlpha: 0.8,
        nonSnapshottingSaveRestore: true,
        hostileMode: mode,
      });
      expect(() =>
        drawCourtyardLanternMotesOverlay(hRec.ctx, sampleCells, 0, 0, tileSize, theme1, 0.72, undefined, undefined, 640, 480),
      ).not.toThrow();
      expect(hRec.getSaveDepth()).toBe(0);
      expect(hRec.counts.save).toBe(hRec.counts.restore);
      expect(hRec.fillStyleWrites.length).toBeLessThanOrEqual(2);
      expect(hRec.fills.length).toBeGreaterThanOrEqual(8);
    }

    // 3f. Mid-draw throw during Pass A (fill #1) and Pass B (fill #6) unwinds alpha/save & clears SCRATCH_COURTYARD_MOTE_DRAWS
    for (const failIdx of [1, 6] as const) {
      const callerAlpha = 0.75;
      const throwRec = createPerfRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
        hostileMode: 'throwing-setter-only',
        throwOnFillIndex: failIdx,
      });
      expect(() =>
        drawCourtyardLanternMotesOverlay(
          throwRec.ctx,
          sampleCells,
          0,
          0,
          tileSize,
          theme1,
          0.72,
          undefined,
          undefined,
          640,
          480,
        ),
      ).toThrow(`simulated perf fill failure at #${failIdx}`);
      expect(throwRec.getSetterThrowsAfterDrawError()).toBeGreaterThan(0);
      expect(throwRec.counts.save).toBe(throwRec.counts.restore);
      expect(throwRec.getSaveDepth()).toBe(0);

      // Immediate follow-up call on a completely different tile (9, 9) must contain ZERO leaked draws from the aborted call
      const followRec = createPerfRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        followRec.ctx,
        [makeCell(9, 9, { marker: 'vault' })],
        0,
        0,
        tileSize,
        theme1,
        0.72,
        undefined,
        undefined,
        800,
        600,
      );
      expect(followRec.getSaveDepth()).toBe(0);
      expect(followRec.fillStyleWrites.length).toBeLessThanOrEqual(2);
      expect(followRec.fills.length).toBeGreaterThanOrEqual(4);
      expect(followRec.fills.length).toBeLessThanOrEqual(6);
      const tilesDrawn = new Set(
        followRec.fills.map((f) => {
          const a = f.arcs[0];
          return a !== undefined ? `${Math.floor(a.x / tileSize)},${Math.floor(a.y / tileSize)}` : 'none';
        }),
      );
      expect(tilesDrawn).toEqual(new Set(['9,9']));
    }
  });

  it('4. [Red Team R2 regressions] blocks cross-gap IEEE-754 ULP run-merges, snapshots stateful cell.x/y getters once, and preserves negative-subpixel/12px/1e308 clip invariants', () => {
    const theme1 = FLOOR_THEMES[1];

    // 4a. P2 #1 Counterexample A: |cx| > MAX_SAFE_INTEGER (2^53+2 vs 2^53+4, ts=64).
    //     In IEEE-754, (2^53+2) + 1 === 2^53+4, so a naive cx === runStartX + runCount merges across a 64px wall/fog gap!
    {
      const ts = 64;
      const xA = 9007199254740994; // 2^53 + 2
      const xB = 9007199254740996; // 2^53 + 4 (2 tiles east -> 64px wall gap between them)
      const originX = -(xA * ts);
      const originY = 0;
      const rec = createPerfRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        rec.ctx,
        [makeCell(xA, 0, { hasLantern: true }), makeCell(xB, 0, { hasLantern: true })],
        originX,
        originY,
        ts,
        theme1,
        0.5,
        undefined,
        undefined,
        320,
        240,
      );
      expect(rec.clips).toHaveLength(1);
      const rects = rec.clips[0]?.rects ?? [];
      expect(rects).toHaveLength(2);
      expect(rects[0]).toEqual({ x: 0, y: 0, w: 64, h: 64 });
      expect(rects[1]).toEqual({ x: 128, y: 0, w: 64, h: 64 });
      // Wall/fog gap [64, 128] MUST NOT be covered by clip rects
      expect(rectUnionCoversPoint(rects, 96, 32)).toBe(false);
    }

    // 4b. P2 #1 Counterexample B: safe integers (MAX_SAFE_INTEGER vs 2^53) with non-power-of-two ts=48.
    //     cell.x * 48 lands in [2^57, 2^58) where ULP = 64px, so rxB - rxA = 64px != 48px -> MUST NOT merge!
    {
      const ts = 48;
      const x0 = Number.MAX_SAFE_INTEGER; // 2^53 - 1
      const x1 = x0 + 1; // 2^53
      const originX = -(x0 * ts);
      const originY = 0;
      const rec = createPerfRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        rec.ctx,
        [makeCell(x0, 0, { hasLantern: true }), makeCell(x1, 0, { hasLantern: true })],
        originX,
        originY,
        ts,
        theme1,
        0.5,
        undefined,
        undefined,
        320,
        240,
      );
      expect(rec.clips).toHaveLength(1);
      const rects = rec.clips[0]?.rects ?? [];
      expect(rects).toHaveLength(2);
      expect(rects[0]).toEqual({ x: 0, y: 0, w: 48, h: 48 });
      expect(rects[1]).toEqual({ x: 64, y: 0, w: 48, h: 48 });
      expect(rectUnionCoversPoint(rects, 56, 24)).toBe(false);
    }

    // 4c. P2 #2 TOCTOU: stateful cell.x getter returning 2 then NaN (or 2 then 3) must be snapshotted once in Step 4
    //     so sortCourtyardClipCells never receives NaN and adjacent tiles never mis-merge across a gap.
    {
      const ts = 48;
      let readsNan = 0;
      const nanFlipCell: DungeonRenderCell = {
        get x() {
          readsNan += 1;
          // Step 1a reads once (returns 2), Step 4 should read ONCE (returns 2 -> if it read twice, 3rd read would return NaN!)
          return readsNan <= 2 ? 2 : Number.NaN;
        },
        y: 2,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: true,
      };
      const recNan = createPerfRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        recNan.ctx,
        [makeCell(3, 2), nanFlipCell, makeCell(1, 2)],
        0,
        0,
        ts,
        theme1,
        0.5,
        undefined,
        undefined,
        640,
        480,
      );
      // All three contiguous cells (1,2), (2,2), (3,2) should sort cleanly and merge into 1 rect [48, 96, 144, 48]
      // Standalone multi-cell dedup snapshots cell.x strictly ONCE into SCRATCH_COURTYARD_DEDUP_XY ([WORLD-AUD-35.4]).
      expect(readsNan).toBe(1);
      expect(recNan.clips).toHaveLength(1);
      expect(recNan.clips[0]?.rects ?? []).toEqual([{ x: 48, y: 96, w: 144, h: 48 }]);

      let readsShift = 0;
      const shiftFlipCell: DungeonRenderCell = {
        get x() {
          readsShift += 1;
          // Loop 4 reads once (returns 2 -> non-anchor (2,4) skipped), Step 4 reads ONCE (returns 2 -> any 2nd read in either pass returns 3)
          return readsShift <= 2 ? 2 : 3;
        },
        y: 4,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const recShift = createPerfRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        recShift.ctx,
        [makeCell(4, 4, { hasLantern: true }), shiftFlipCell, makeCell(3, 4, { hasLantern: false })],
        0,
        0,
        ts,
        theme1,
        0.5,
        undefined,
        undefined,
        640,
        480,
      );
      expect(readsShift).toBe(1);
      expect(recShift.clips).toHaveLength(1);
      const shiftedKeys = expandRectsToTileKeys(recShift.clips[0]?.rects ?? [], 0, 0, ts);
      expect(shiftedKeys).toEqual(new Set(['3,4', '4,4']));

      // Also test shiftFlipCell INSIDE the emitter's envelope (x=2 with lantern at (3,4), plus (4,4)):
      let readsShiftIn = 0;
      const shiftInEnvelopeCell: DungeonRenderCell = {
        get x() {
          readsShiftIn += 1;
          return readsShiftIn <= 2 ? 2 : 3;
        },
        y: 4,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const recShiftIn = createPerfRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        recShiftIn.ctx,
        [makeCell(4, 4), shiftInEnvelopeCell, makeCell(3, 4, { hasLantern: true })],
        0,
        0,
        ts,
        theme1,
        0.5,
        undefined,
        undefined,
        640,
        480,
      );
      expect(readsShiftIn).toBe(1);
      expect(recShiftIn.clips).toHaveLength(1);
      expect(recShiftIn.clips[0]?.rects ?? []).toEqual([{ x: 96, y: 192, w: 144, h: 48 }]);
    }

    // 4d. Negative + subpixel originX/originY run-merging fidelity
    //     Use (14, 14) (zero plinth anchors in all 8 neighbors) surrounded by odd-parity plain floor tiles
    //     so the isolated 3x3 envelope (13..15, 13..15) merges strictly into 3 negative-subpixel-origin rows.
    {
      const ts = 48;
      const originX = -528.35;
      const originY = -528.75;
      const cells: DungeonRenderCell[] = [];
      for (let y = 12; y <= 16; y += 1) {
        for (let x = 11; x <= 17; x += 1) {
          const in3x3 = Math.abs(x - 14) <= 1 && Math.abs(y - 14) <= 1;
          if (in3x3 || ((x + y) & 1) === 1) {
            cells.push(makeCell(x, y, { hasLantern: x === 14 && y === 14 }));
          }
        }
      }
      const rec = createPerfRecordingCtx();
      drawCourtyardLanternMotesOverlay(rec.ctx, cells, originX, originY, ts, theme1, 0.42, undefined, undefined, 640, 480);
      expect(rec.clips).toHaveLength(1);
      const rects = rec.clips[0]?.rects ?? [];
      expect(rects.length).toBe(3); // 3 rows of 3x3 envelope (13..15, 13..15)
      const keys = expandRectsToTileKeys(rects, originX, originY, ts);
      expect(keys).toEqual(new Set(['13,13', '14,13', '15,13', '13,14', '14,14', '15,14', '13,15', '14,15', '15,15']));
    }

    // 4e. Small tileSize = 12 where halo actually reaches ~0.41px into adjacent walkable tiles
    //     (verifies 3x3 envelope inclusion of walkable neighbors AND zero bleed into omitted wall gap)
    {
      const ts = 12;
      const cells: DungeonRenderCell[] = [
        // Row y=1: walkable (1,1), (2,1) — omit (3,1) as wall!
        makeCell(1, 1),
        makeCell(2, 1),
        // Row y=2: walkable (1,2), emitter (2,2), wall omitted at (3,2)
        makeCell(1, 2),
        makeCell(2, 2, { hasLantern: true }),
        // Row y=3: walkable (1,3), (2,3), (3,3)
        makeCell(1, 3),
        makeCell(2, 3),
        makeCell(3, 3),
      ];
      const rec = createPerfRecordingCtx();
      drawCourtyardLanternMotesOverlay(rec.ctx, cells, 0, 0, ts, theme1, 0.35, undefined, undefined, 200, 200);
      expect(rec.clips).toHaveLength(1);
      const rects = rec.clips[0]?.rects ?? [];
      expect(rects.length).toBe(3);
      const keys = expandRectsToTileKeys(rects, 0, 0, ts);
      expect(keys).toEqual(new Set(['1,1', '2,1', '1,2', '2,2', '1,3', '2,3', '3,3']));
      // Wall cells (3,1) and (3,2) MUST NOT be clipped in
      expect(rectUnionCoversPoint(rects, 3.5 * ts, 1.5 * ts)).toBe(false);
      expect(rectUnionCoversPoint(rects, 3.5 * ts, 2.5 * ts)).toBe(false);
      // Center of emitter (2,2) + left neighbor edge (1.99*ts) MUST be covered
      expect(rectUnionCoversPoint(rects, 2.5 * ts, 2.5 * ts)).toBe(true);
      expect(rectUnionCoversPoint(rects, 1.99 * ts, 2.5 * ts)).toBe(true);
    }

    // 4f. Extreme tileSize where nextW = 2 * tileSize overflows to Infinity -> MUST NOT merge!
    {
      const ts = 1e308;
      const rec = createPerfRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        rec.ctx,
        [makeCell(-1, 0, { hasLantern: true }), makeCell(0, 0, { hasLantern: true })],
        0,
        0,
        ts,
        theme1,
        0.5,
      );
      for (const r of rec.clips[0]?.rects ?? []) {
        expect(Number.isFinite(r.x)).toBe(true);
        expect(Number.isFinite(r.y)).toBe(true);
        expect(Number.isFinite(r.w)).toBe(true);
        expect(Number.isFinite(r.h)).toBe(true);
      }
      // ts = 9e307: rx(-1) = -9e307, rx(0) = 0, rxEnd(0) = 9e307, reach = 0.44*ts + 5.2 (finite),
      // nextW = 2 * 9e307 = 1.8e308 === Infinity -> MUST emit 2 separate finite rects without merging!
      const tsOverflowMerge = 9e307;
      const recOverflow = createPerfRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        recOverflow.ctx,
        [makeCell(-1, 0, { hasLantern: true }), makeCell(0, 0, { hasLantern: true })],
        0,
        0,
        tsOverflowMerge,
        theme1,
        0.5,
      );
      expect(recOverflow.clips).toHaveLength(1);
      const overflowRects = recOverflow.clips[0]?.rects ?? [];
      expect(overflowRects).toHaveLength(2);
      expect(overflowRects[0]).toEqual({ x: -tsOverflowMerge, y: 0, w: tsOverflowMerge, h: tsOverflowMerge });
      expect(overflowRects[1]).toEqual({ x: 0, y: 0, w: tsOverflowMerge, h: tsOverflowMerge });
    }
  });
});
