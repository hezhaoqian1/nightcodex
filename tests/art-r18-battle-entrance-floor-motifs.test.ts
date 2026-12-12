import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  BattleEntranceDirector,
  getBattleEntranceFloorTheme,
  type BattleEntranceFloor,
  type BattleEntranceStartOptions,
} from '../src/render/battleEntrance';
import { VIEWPORT } from '../src/render/coords';
import { PALETTE, withAlpha } from '../src/render/palette';

interface Bounds2D {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface GeomRecorderOptions {
  readonly omitArc?: boolean;
  readonly throwOnArcCall?: boolean;
  readonly initialAlpha?: number;
  readonly recordGeom?: boolean;
  readonly measureTextImpl?: (text: string, font: string) => { readonly width: number };
}

function parseFontPx(font: string): number | null {
  const match = /(?:^|\s)(-?\d+(?:\.\d+)?)px(?:\s|\/|$)/i.exec(font);
  if (!match || match[1] === undefined) {
    return null;
  }
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

interface GeometryOnlyRecorder {
  readonly ctx: CanvasRenderingContext2D;
  /** Color-stripped, style-stripped geometric command stream (pure shape/path topology). */
  readonly geomOps: string[];
  readonly fillStyles: unknown[];
  readonly strokeStyles: unknown[];
  readonly nonFinite: string[];
  readonly domainErrors: string[];
  readonly shadowBlurs: number[];
  readonly getArcCalls: () => number;
  readonly getFillCount: () => number;
  readonly getStrokeCount: () => number;
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly getLinearGradientCalls: () => number;
  readonly getOverallBounds: () => Bounds2D;
  readonly getStrokeExpandedBounds: () => Bounds2D;
}

function q(n: number): string {
  return (Math.round(n * 10) / 10).toFixed(1);
}

/**
 * Tracks Canvas2D path geometry, world-space bounds (including arc extremes and stroke half-width),
 * and produces a color/style-stripped geometric signature for CVD / monochrome silhouette proofs.
 */
function createGeometryOnlyRecorder(opts: GeomRecorderOptions = {}): GeometryOnlyRecorder {
  const recordGeom = opts.recordGeom !== false;
  const geomOps: string[] = [];
  const fillStyles: unknown[] = [];
  const strokeStyles: unknown[] = [];
  const nonFinite: string[] = [];
  const domainErrors: string[] = [];
  const shadowBlurs: number[] = [];

  let saveDepth = 0;
  let minSaveDepth = 0;
  let arcCalls = 0;
  let fillCount = 0;
  let strokeCount = 0;
  let linearGradientCalls = 0;

  let fillStyle: unknown = PALETTE.inkDeep;
  let strokeStyle: unknown = PALETTE.inkDeep;
  let globalAlpha = opts.initialAlpha ?? 1;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let font = '700 14px sans-serif';
  let shadowBlur = 0;

  // Affine state (translation + scale + rotation for bounds tracking)
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let rot = 0;

  let pathCmds: string[] = [];
  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;
  let pathHasVerts = false;

  let overallMinX = Number.POSITIVE_INFINITY;
  let overallMaxX = Number.NEGATIVE_INFINITY;
  let overallMinY = Number.POSITIVE_INFINITY;
  let overallMaxY = Number.NEGATIVE_INFINITY;

  let strokeMinX = Number.POSITIVE_INFINITY;
  let strokeMaxX = Number.NEGATIVE_INFINITY;
  let strokeMinY = Number.POSITIVE_INFINITY;
  let strokeMaxY = Number.NEGATIVE_INFINITY;

  const stack: Array<{
    fillStyle: unknown;
    strokeStyle: unknown;
    globalAlpha: number;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
    font: string;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    rot: number;
  }> = [];

  const checkFinite = (label: string, nums: readonly number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFinite.push(`${label}:${String(n)}`);
      }
    }
  };

  const toWorld = (x: number, y: number): [number, number] => {
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const rx = (x * cos - y * sin) * sx + tx;
    const ry = (x * sin + y * cos) * sy + ty;
    return [rx, ry];
  };

  const recordPoint = (x: number, y: number): void => {
    const [wx, wy] = toWorld(x, y);
    if (wx < pathMinX) pathMinX = wx;
    if (wx > pathMaxX) pathMaxX = wx;
    if (wy < pathMinY) pathMinY = wy;
    if (wy > pathMaxY) pathMaxY = wy;
    pathHasVerts = true;
  };

  const commitBounds = (padX: number, padY: number): void => {
    if (!pathHasVerts) return;
    if (pathMinX < overallMinX) overallMinX = pathMinX;
    if (pathMaxX > overallMaxX) overallMaxX = pathMaxX;
    if (pathMinY < overallMinY) overallMinY = pathMinY;
    if (pathMaxY > overallMaxY) overallMaxY = pathMaxY;

    const sMinX = pathMinX - padX;
    const sMaxX = pathMaxX + padX;
    const sMinY = pathMinY - padY;
    const sMaxY = pathMaxY + padY;
    if (sMinX < strokeMinX) strokeMinX = sMinX;
    if (sMaxX > strokeMaxX) strokeMaxX = sMaxX;
    if (sMinY < strokeMinY) strokeMinY = sMinY;
    if (sMaxY > strokeMaxY) strokeMaxY = sMaxY;
  };

  const defaultGrad = {
    addColorStop(offset: number, _color: string): void {
      checkFinite('addColorStop', [offset]);
      if (offset < 0 || offset > 1) {
        domainErrors.push(`addColorStop:${offset}`);
      }
    },
  };

  const raw: Record<string, unknown> = {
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
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) domainErrors.push(`globalAlpha:${v}`);
      globalAlpha = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) domainErrors.push(`lineWidth:${v}`);
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      if (v <= 0) domainErrors.push(`miterLimit:${v}`);
      miterLimit = v;
    },
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      shadowBlurs.push(v);
    },
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        font,
        tx,
        ty,
        sx,
        sy,
        rot,
      });
    },
    restore() {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
      const top = stack.pop();
      if (top) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        globalAlpha = top.globalAlpha;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        miterLimit = top.miterLimit;
        font = top.font;
        tx = top.tx;
        ty = top.ty;
        sx = top.sx;
        sy = top.sy;
        rot = top.rot;
      }
    },
    translate(x: number, y: number) {
      checkFinite('translate', [x, y]);
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      tx += (x * cos - y * sin) * sx;
      ty += (x * sin + y * cos) * sy;
    },
    scale(x: number, y: number) {
      checkFinite('scale', [x, y]);
      sx *= x;
      sy *= y;
    },
    rotate(a: number) {
      checkFinite('rotate', [a]);
      rot += a;
    },
    setLineDash(segs: readonly number[]) {
      checkFinite('setLineDash', segs);
    },
    beginPath() {
      pathCmds = [];
      pathMinX = Number.POSITIVE_INFINITY;
      pathMaxX = Number.NEGATIVE_INFINITY;
      pathMinY = Number.POSITIVE_INFINITY;
      pathMaxY = Number.NEGATIVE_INFINITY;
      pathHasVerts = false;
    },
    closePath() {
      pathCmds.push('Z');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      recordPoint(x, y);
      if (recordGeom) {
        const [wx, wy] = toWorld(x, y);
        pathCmds.push(`M(${q(wx)},${q(wy)})`);
      }
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      recordPoint(x, y);
      if (recordGeom) {
        const [wx, wy] = toWorld(x, y);
        pathCmds.push(`L(${q(wx)},${q(wy)})`);
      }
    },
    fill() {
      fillCount += 1;
      fillStyles.push(fillStyle);
      commitBounds(0, 0);
      if (recordGeom) {
        geomOps.push(`FILL:${pathCmds.join('|')}`);
      }
    },
    stroke() {
      strokeCount += 1;
      strokeStyles.push(strokeStyle);
      commitBounds(lineWidth * 0.5 * Math.abs(sx), lineWidth * 0.5 * Math.abs(sy));
      if (recordGeom) {
        geomOps.push(`STROKE:${pathCmds.join('|')}`);
      }
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      fillStyles.push(fillStyle);
      if (recordGeom) {
        geomOps.push(`RECT(${q(x)},${q(y)},${q(w)},${q(h)})`);
      }
    },
    fillText(_text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('fillText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
    },
    strokeText(_text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('strokeText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
    },
    measureText(text: string) {
      if (opts.measureTextImpl) {
        return opts.measureTextImpl(text, font);
      }
      const px = parseFontPx(font) ?? VIEWPORT.minFontPx;
      return { width: text.length * px * 0.65 };
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      linearGradientCalls += 1;
      return defaultGrad;
    },
  };

  if (!opts.omitArc) {
    raw.arc = (
      x: number,
      y: number,
      radius: number,
      startAngle: number,
      endAngle: number,
      ccw?: boolean,
    ) => {
      arcCalls += 1;
      checkFinite('arc', [x, y, radius, startAngle, endAngle]);
      if (radius < 0) domainErrors.push(`arc:${radius}`);
      if (opts.throwOnArcCall) {
        throw new Error('hostile arc call boom');
      }
      // Sample arc endpoints + intermediate angles for accurate bounding box
      let delta = endAngle - startAngle;
      if (ccw === true) {
        if (delta >= 0) delta -= Math.PI * 2;
      } else if (delta <= 0) {
        delta += Math.PI * 2;
      }
      const samples = 12;
      for (let i = 0; i <= samples; i += 1) {
        const a = startAngle + (delta * i) / samples;
        recordPoint(x + Math.cos(a) * radius, y + Math.sin(a) * radius);
      }
      if (recordGeom) {
        const [wx, wy] = toWorld(x, y);
        pathCmds.push(
          `A(${q(wx)},${q(wy)},${q(radius * Math.abs(sx))},${q(startAngle)},${q(endAngle)},${ccw === true ? 1 : 0})`,
        );
      }
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    geomOps,
    fillStyles,
    strokeStyles,
    nonFinite,
    domainErrors,
    shadowBlurs,
    getArcCalls: () => arcCalls,
    getFillCount: () => fillCount,
    getStrokeCount: () => strokeCount,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getLinearGradientCalls: () => linearGradientCalls,
    getOverallBounds: () => ({
      minX: overallMinX,
      maxX: overallMaxX,
      minY: overallMinY,
      maxY: overallMaxY,
    }),
    getStrokeExpandedBounds: () => ({
      minX: strokeMinX,
      maxX: strokeMaxX,
      minY: strokeMinY,
      maxY: strokeMaxY,
    }),
  };
}

function makeStartOptions(
  overrides: Partial<BattleEntranceStartOptions> = {},
): BattleEntranceStartOptions {
  return {
    isBoss: false,
    reducedMotion: false,
    enemyWorldPos: { x: 10, y: 6 },
    playerWorldPos: { x: 5, y: 5 },
    enemyName: '渊蚀灵',
    seed: 20261218,
    ...overrides,
  };
}

describe('Stage 7 R18 — 1F–5F Ceremonial Architectural Motifs & Boss Seal Heraldry', () => {
  it('renders 10/10 pairwise geometrically distinct 1F–5F silhouettes on drawArriveBanner (colors stripped) for BOTH Normal and Boss on desktop 1280x720 and mobile 360x640', () => {
    const floors: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];

    for (const isBoss of [false, true]) {
      for (const [vpW, vpH] of [
        [VIEWPORT.width, VIEWPORT.height],
        [360, 640],
      ] as const) {
        const sigByFloor = new Map<BattleEntranceFloor, string>();
        let floor4ArcCalls = 0;
        let floor5ArcCalls = 0;

        for (const floor of floors) {
          const dir = new BattleEntranceDirector();
          dir.start(
            makeStartOptions({
              isBoss,
              floor,
              enemyName: '镇守尊灵',
              roundLabel: isBoss ? '镇守遭遇 · 第 1 回合' : '第 1 回合',
              seed: 20261218,
            }),
          );
          // Advance into settled arrive banner (scale = 1.0, bannerAlpha = 1.0)
          dir.update(isBoss ? 1.1 : 0.72);
          expect(dir.getSnapshot().phase).toBe('arrive');
          expect(dir.getSnapshot().bannerAlpha).toBeCloseTo(1, 3);

          const rec = createGeometryOnlyRecorder();
          dir.drawOverlay(rec.ctx, vpW, vpH);
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMinSaveDepth()).toBe(0);
          expect(rec.nonFinite).toEqual([]);
          expect(rec.domainErrors).toEqual([]);
          expect(rec.shadowBlurs).toEqual([]);

          if (floor === 4) {
            floor4ArcCalls = rec.getArcCalls();
          }
          if (floor === 5) {
            floor5ArcCalls = rec.getArcCalls();
          }

          sigByFloor.set(floor, rec.geomOps.join('\n'));
        }

        // Verify ALL 10 unordered pairs (i < j) among 1F..5F have distinct pure path geometry
        let distinctPairs = 0;
        for (let i = 0; i < floors.length; i += 1) {
          for (let j = i + 1; j < floors.length; j += 1) {
            const fA = floors[i]!;
            const fB = floors[j]!;
            expect(
              sigByFloor.get(fA),
              `isBoss=${String(isBoss)} ${vpW}x${vpH}: F${fA} vs F${fB} must differ in pure geometry (monochrome/CVD)`,
            ).not.toBe(sigByFloor.get(fB));
            distinctPairs += 1;
          }
        }
        expect(distinctPairs).toBe(10);
        // Canonical FLOOR_THEMES alignment:
        // 4F 蚀渊暗渠 (aqueduct_grate) uses sluice-grate louver geometry (0 arcs),
        // while 5F 幽鸣钟廊 (bell_arc) uses resonant bell crescent arcs via arc().
        expect(
          floor4ArcCalls,
          `isBoss=${String(isBoss)} ${vpW}x${vpH}: 4F aqueduct grate must use sluice-grate bars, not bell arcs`,
        ).toBe(0);
        expect(
          floor5ArcCalls,
          `isBoss=${String(isBoss)} ${vpW}x${vpH}: 5F bell gallery must draw resonant crescent arcs via arc()`,
        ).toBeGreaterThan(0);
      }
    }

    // Even on compact 320x640 studless Boss arrive (flankLen <= 8), all 5 floor Bosses remain
    // pairwise geometrically distinct via their floor-specific Boss crown architectural tips!
    const compactBossCrownSigs = new Map<BattleEntranceFloor, string>();
    for (const floor of floors) {
      const dir = new BattleEntranceDirector();
      dir.start(
        makeStartOptions({
          isBoss: true,
          floor,
          enemyName: '',
          seed: 20261218,
        }),
      );
      dir.update(0.9); // peak arrival scale ~1.12 -> availFlank <= 0 -> flankLen <= 8
      const rec = createGeometryOnlyRecorder();
      dir.drawOverlay(rec.ctx, 320, 640);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      compactBossCrownSigs.set(floor, rec.geomOps.join('\n'));
    }
    expect(
      new Set(compactBossCrownSigs.values()).size,
      'Compact studless Boss arrive banners remain 5/5 distinct purely by crown tip geometry',
    ).toBe(5);
  });

  it('[B-2][B-3] renders ALL 5 floor flank motifs (including 5F bell-gallery crescent arcs) consistently on narrow 360x640 Boss banners (availSpan in [8, 13]) without silent disappearance', () => {
    const floors: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];
    // Realistic 26px Boss title width yielding tabletW = 258 -> halfW = 129, availFlank = 21,
    // innerX = 139, outerX = 160, xStart = 147.5, xLimit = 159 -> availSpan = 11.5 (inside [8, 13]).
    const narrowMeasure = (_text: string, f: string): { readonly width: number } => ({
      width: f.includes('26px') ? 174 : 72,
    });
    const narrowBaselineDir = new BattleEntranceDirector();
    narrowBaselineDir.start(
      makeStartOptions({ isBoss: true, floor: undefined, enemyName: '镇守尊灵', seed: 20261218 }),
    );
    narrowBaselineDir.update(1.1);
    const narrowBaseRec = createGeometryOnlyRecorder({ measureTextImpl: narrowMeasure });
    narrowBaselineDir.drawOverlay(narrowBaseRec.ctx, 360, 640);
    const narrowBaseOpCount = narrowBaseRec.geomOps.length;

    const narrowBossSigs = new Map<BattleEntranceFloor, string>();
    for (const floor of floors) {
      const dir = new BattleEntranceDirector();
      dir.start(
        makeStartOptions({ isBoss: true, floor, enemyName: '镇守尊灵', seed: 20261218 }),
      );
      dir.update(1.1);
      const rec = createGeometryOnlyRecorder({ measureTextImpl: narrowMeasure });
      dir.drawOverlay(rec.ctx, 360, 640);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.domainErrors).toEqual([]);
      const sb = rec.getStrokeExpandedBounds();
      expect(sb.minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding - 0.5);
      expect(sb.maxX).toBeLessThanOrEqual(360 - VIEWPORT.safePadding + 0.5);
      // Every floor must draw flank motif ops beyond baseline + crown
      expect(
        rec.geomOps.length,
        `narrow 360x640 Boss (availSpan=11.5) F${floor} must emit flank + crown geometry`,
      ).toBeGreaterThan(narrowBaseOpCount + 6);
      if (floor === 5) {
        // 1 crown arc + 4 flank crescent arcs + 4 flank chime dot arcs = 9 arcs (crown alone is only 1!)
        expect(
          rec.getArcCalls(),
          'narrow 360x640 Boss (availSpan=11.5) F5 must render flank crescent arcs (not silently skip)',
        ).toBeGreaterThanOrEqual(5);
      }
      narrowBossSigs.set(floor, rec.geomOps.join('\n'));
    }
    expect(
      new Set(narrowBossSigs.values()).size,
      'narrow 360x640 Boss (availSpan=11.5) must remain 5/5 monochrome-distinct across 1F..5F',
    ).toBe(5);
  });

  it('distinguishes Boss vs Normal purely by geometry on BOTH drawArriveBanner (top crown crest) and drawExploreAlert (outer corner-bracket diamond crest + floor cardinal notches)', () => {
    const floorCases: ReadonlyArray<BattleEntranceFloor | undefined> = [undefined, 1, 2, 3, 4, 5];

    for (const floor of floorCases) {
      for (const [vpW, vpH] of [
        [VIEWPORT.width, VIEWPORT.height],
        [360, 640],
      ] as const) {
        // 1. Arrive banner: identical text & seed, settled scale = 1.0
        const normalDir = new BattleEntranceDirector();
        normalDir.start(
          makeStartOptions({
            isBoss: false,
            floor,
            roundLabel: '第 1 回合',
            enemyName: '测试灵',
            seed: 20261218,
          }),
        );
        normalDir.update(0.72);
        const normalRec = createGeometryOnlyRecorder();
        normalDir.drawOverlay(normalRec.ctx, vpW, vpH);

        const bossDir = new BattleEntranceDirector();
        bossDir.start(
          makeStartOptions({
            isBoss: true,
            floor,
            roundLabel: '第 1 回合',
            enemyName: '测试灵',
            seed: 20261218,
          }),
        );
        bossDir.update(1.1);
        const bossRec = createGeometryOnlyRecorder();
        bossDir.drawOverlay(bossRec.ctx, vpW, vpH);

        const normalBounds = normalRec.getOverallBounds();
        const bossBounds = bossRec.getOverallBounds();

        // Boss crown finial rises strictly above Normal tablet's upper edge (-halfH) while respecting safePad!
        expect(
          bossBounds.minY,
          `floor=${String(floor)} ${vpW}x${vpH}: Boss crown must extend strictly above Normal upper edge`,
        ).toBeLessThan(normalBounds.minY - 8);
        expect(
          bossRec.getStrokeExpandedBounds().minY,
          `floor=${String(floor)} ${vpW}x${vpH}: Boss crown must stay inside safePad`,
        ).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
        expect(bossRec.geomOps.join('\n')).not.toBe(normalRec.geomOps.join('\n'));
      }

      // 2. Explore alert: Boss has concentric outer corner-bracket diamond crest vs Normal
      const alertNormDir = new BattleEntranceDirector();
      alertNormDir.start(makeStartOptions({ isBoss: false, floor, seed: 20261218 }));
      alertNormDir.update(0.1);
      const alertNormRec = createGeometryOnlyRecorder();
      alertNormDir.drawExploreAlert(alertNormRec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);

      const alertBossDir = new BattleEntranceDirector();
      alertBossDir.start(makeStartOptions({ isBoss: true, floor, seed: 20261218 }));
      alertBossDir.update(0.17);
      const alertBossRec = createGeometryOnlyRecorder();
      alertBossDir.drawExploreAlert(alertBossRec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);

      expect(alertBossRec.geomOps.join('\n')).not.toBe(alertNormRec.geomOps.join('\n'));
      // Boss alert must emit outer corner-bracket diamond crest strokes beyond the legacy 3 boss strokes (outer diamond, mid diamond, prongs)
      // Legacy boss alert had 8 strokes (1 pulse + 3 boss + 2 body/inner + 2 ticks); corner-bracket adds >= 1 more stroke (+1 more when floor !== null)
      expect(
        alertBossRec.getStrokeCount(),
        `floor=${String(floor)}: Boss alert emits extra concentric corner-bracket diamond crest`,
      ).toBeGreaterThanOrEqual(floor !== undefined ? 10 : 9);
    }

    // Also verify all 5 floor Bosses have 10/10 pairwise distinct color-stripped geometry in drawExploreAlert
    const bossAlertGeomSigs = new Map<BattleEntranceFloor, string>();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const dir = new BattleEntranceDirector();
      dir.start(makeStartOptions({ isBoss: true, floor, seed: 20261218 }));
      dir.update(0.17);
      const rec = createGeometryOnlyRecorder();
      dir.drawExploreAlert(rec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);
      bossAlertGeomSigs.set(floor, rec.geomOps.join('\n'));
    }
    expect(
      new Set(bossAlertGeomSigs.values()).size,
      'All 5 floor Bosses must have distinct cardinal notch geometry on drawExploreAlert',
    ).toBe(5);
  });

  it('keeps ALL alert, banner, flank motif, and Boss crown coordinates finite and strictly clamped inside [0, width] x [0, height] and safePad across 360x640, 800x600, 1024x640, 1280x720, and 100x100', () => {
    const viewports: ReadonlyArray<readonly [number, number]> = [
      [360, 640],
      [800, 600],
      [1024, 640],
      [1280, 720],
      [100, 100],
      [800, 140],
      [800, 175],
    ];
    const floors: ReadonlyArray<BattleEntranceFloor | undefined> = [undefined, 1, 2, 3, 4, 5];

    for (const [w, h] of viewports) {
      for (const reducedMotion of [false, true]) {
        for (const isBoss of [false, true]) {
          for (const floor of floors) {
            const dir = new BattleEntranceDirector();
            dir.start(
              makeStartOptions({
                isBoss,
                reducedMotion,
                floor,
                enemyName: isBoss ? '镇碑兽尊' : '苔蚀幼傀',
                seed: 20261218,
              }),
            );

            // Alert phase: test both center and tight corner coordinates
            dir.update(reducedMotion ? 0.06 : isBoss ? 0.14 : 0.08);
            expect(dir.getSnapshot().phase).toBe('alert');
            for (const [ex, ey] of [
              [w * 0.5, h * 0.5],
              [2, 2],
              [w - 2, h - 2],
            ] as const) {
              const alertRec = createGeometryOnlyRecorder();
              dir.drawExploreAlert(alertRec.ctx, ex, ey, 48, w, h);
              expect(alertRec.getSaveDepth()).toBe(0);
              expect(alertRec.getMinSaveDepth()).toBe(0);
              expect(alertRec.nonFinite).toEqual([]);
              expect(alertRec.domainErrors).toEqual([]);
              expect(alertRec.shadowBlurs).toEqual([]);

              const sb = alertRec.getStrokeExpandedBounds();
              expect(sb.minX, `alert ${w}x${h} B=${isBoss} R=${reducedMotion} F=${floor} minX`).toBeGreaterThanOrEqual(0);
              expect(sb.maxX, `alert ${w}x${h} B=${isBoss} R=${reducedMotion} F=${floor} maxX`).toBeLessThanOrEqual(w);
              expect(sb.minY, `alert ${w}x${h} B=${isBoss} R=${reducedMotion} F=${floor} minY`).toBeGreaterThanOrEqual(0);
              expect(sb.maxY, `alert ${w}x${h} B=${isBoss} R=${reducedMotion} F=${floor} maxY`).toBeLessThanOrEqual(h);
              expect(sb.minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding - 0.5);
              expect(sb.maxX).toBeLessThanOrEqual(w - VIEWPORT.safePadding + 0.5);
              expect(sb.minY).toBeGreaterThanOrEqual(VIEWPORT.safePadding - 0.5);
              expect(sb.maxY).toBeLessThanOrEqual(h - VIEWPORT.safePadding + 0.5);
            }

            // Arrive phase: test both peak scale and settled scale
            const peakSec = reducedMotion ? 0.42 : isBoss ? 0.91 : 0.59;
            const settledSec = reducedMotion ? 0.52 : isBoss ? 1.12 : 0.72;
            for (const targetSec of [peakSec, settledSec]) {
              const bDir = new BattleEntranceDirector();
              bDir.start(
                makeStartOptions({
                  isBoss,
                  reducedMotion,
                  floor,
                  enemyName: isBoss ? '镇碑兽尊' : '苔蚀幼傀',
                  seed: 20261218,
                }),
              );
              bDir.update(targetSec);
              expect(bDir.getSnapshot().phase).toBe('arrive');

              const banRec = createGeometryOnlyRecorder();
              bDir.drawOverlay(banRec.ctx, w, h);
              expect(banRec.getSaveDepth()).toBe(0);
              expect(banRec.getMinSaveDepth()).toBe(0);
              expect(banRec.nonFinite).toEqual([]);
              expect(banRec.domainErrors).toEqual([]);
              expect(banRec.shadowBlurs).toEqual([]);

              const sb = banRec.getStrokeExpandedBounds();
              expect(sb.minX, `banner ${w}x${h} t=${targetSec} B=${isBoss} R=${reducedMotion} F=${floor} minX`).toBeGreaterThanOrEqual(0);
              expect(sb.maxX, `banner ${w}x${h} t=${targetSec} B=${isBoss} R=${reducedMotion} F=${floor} maxX`).toBeLessThanOrEqual(w);
              expect(sb.minY, `banner ${w}x${h} t=${targetSec} B=${isBoss} R=${reducedMotion} F=${floor} minY`).toBeGreaterThanOrEqual(0);
              expect(sb.maxY, `banner ${w}x${h} t=${targetSec} B=${isBoss} R=${reducedMotion} F=${floor} maxY`).toBeLessThanOrEqual(h);
              expect(sb.minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding - 0.5);
              expect(sb.maxX).toBeLessThanOrEqual(w - VIEWPORT.safePadding + 0.5);
              expect(sb.minY).toBeGreaterThanOrEqual(VIEWPORT.safePadding - 0.5);
              expect(sb.maxY).toBeLessThanOrEqual(h - VIEWPORT.safePadding + 0.5);
            }
          }
        }
      }
    }
  });

  it('enforces all hard redlines (zero shadowBlur even in comments, zero Math.random, zero #000/#FFF, zero inline setLineDash) and zero Map.set / rgba string churn across animated frames', async () => {
    const rawSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/render/battleEntrance.ts'),
      'utf8',
    );
    // Even comments must never contain shadowBlur or mislabeled non-canonical floor names
    expect(rawSrc).not.toMatch(/shadowBlur/i);
    expect(rawSrc).not.toContain('烬渊古殿');
    expect(rawSrc).not.toContain('苔石初庭');
    expect(rawSrc).toContain('4F 蚀渊暗渠');
    expect(rawSrc).toContain('5F 幽鸣钟廊');

    const codeOnly = rawSrc
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    expect(codeOnly).not.toContain('Math.random');
    expect(codeOnly).not.toMatch(/#(?:000000|ffffff|000|fff)\b/i);
    expect(codeOnly).not.toMatch(/setLineDash\s*\(\s*\[/);

    const runtimeStart = codeOnly.indexOf('function getCachedBannerBgGradient(');
    expect(runtimeStart).toBeGreaterThan(0);
    expect(codeOnly.slice(runtimeStart)).not.toMatch(/\bwithAlpha\s*\(/);

    // Runtime zero-churn verification across 300+ frames after prewarm()
    vi.resetModules();
    const freshMod = await import('../src/render/battleEntrance');
    const FreshDirector = freshMod.BattleEntranceDirector;
    const rec = createGeometryOnlyRecorder({ recordGeom: false });
    const warmDir = new FreshDirector();
    warmDir.prewarm(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec.getLinearGradientCalls()).toBe(2);

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');
    const seenRgbaPass1 = new Set<string>();
    const seenRgbaPass2 = new Set<string>();

    try {
      const dir = new FreshDirector();
      let frames = 0;
      for (let pass = 0; pass < 2; pass += 1) {
        const targetSet = pass === 0 ? seenRgbaPass1 : seenRgbaPass2;
        for (const isBoss of [false, true]) {
          for (const floor of [undefined, 1, 2, 3, 4, 5] as const) {
            dir.start(
              makeStartOptions({
                isBoss,
                floor,
                seed: 7000 + pass * 1000 + (floor ?? 0) + (isBoss ? 100 : 0),
              }),
            );
            for (let f = 0; f < 45 && dir.isActive(); f += 1) {
              dir.update(0.031 + pass * 0.005);
              const fBefore = rec.fillStyles.length;
              const sBefore = rec.strokeStyles.length;
              dir.drawExploreAlert(rec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);
              dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
              for (let k = fBefore; k < rec.fillStyles.length; k += 1) {
                const s = rec.fillStyles[k];
                if (typeof s === 'string' && s.startsWith('rgba(')) targetSet.add(s);
              }
              for (let k = sBefore; k < rec.strokeStyles.length; k += 1) {
                const s = rec.strokeStyles[k];
                if (typeof s === 'string' && s.startsWith('rgba(')) targetSet.add(s);
              }
              if (rec.fillStyles.length + rec.strokeStyles.length > fBefore + sBefore) {
                frames += 1;
              }
            }
          }
        }
      }

      expect(frames).toBeGreaterThanOrEqual(400);
      expect(rec.getLinearGradientCalls()).toBe(2);
      expect(mapSetSpy).not.toHaveBeenCalled();
      expect(mapDeleteSpy).not.toHaveBeenCalled();
      expect(toFixedSpy).not.toHaveBeenCalled();
      // Pass 2 (different timestamps/seeds) must emit ZERO new rgba(...) strings beyond Pass 1's static precomputed set
      for (const s of seenRgbaPass2) {
        expect(seenRgbaPass1.has(s), `Dynamic rgba string churn detected: ${s}`).toBe(true);
      }
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getMinSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.domainErrors).toEqual([]);
    } finally {
      mapSetSpy.mockRestore();
      mapDeleteSpy.mockRestore();
      toFixedSpy.mockRestore();
    }
  });

  it('degrades cleanly with zero throw and saveDepth === 0 under hostile throwing ctx getters/setters (globalAlpha, lineCap, lineJoin, miterLimit, font, textAlign, textBaseline, setLineDash, arc)', () => {
    type HostileProp =
      | 'globalAlpha'
      | 'lineCap'
      | 'lineJoin'
      | 'miterLimit'
      | 'font'
      | 'textAlign'
      | 'textBaseline'
      | 'setLineDash'
      | 'arc';
    const writeTrappedProps = new Set<HostileProp>([
      'globalAlpha',
      'lineCap',
      'lineJoin',
      'miterLimit',
      'font',
      'textAlign',
      'textBaseline',
    ]);
    const readTrappedProps = new Set<HostileProp>(['globalAlpha', 'setLineDash', 'arc']);
    const cases: ReadonlyArray<{ readonly label: string; readonly props: readonly HostileProp[] }> = [
      { label: 'globalAlpha', props: ['globalAlpha'] },
      { label: 'lineCap', props: ['lineCap'] },
      { label: 'lineJoin', props: ['lineJoin'] },
      { label: 'miterLimit', props: ['miterLimit'] },
      { label: 'font', props: ['font'] },
      { label: 'textAlign', props: ['textAlign'] },
      { label: 'textBaseline', props: ['textBaseline'] },
      { label: 'setLineDash', props: ['setLineDash'] },
      { label: 'arc (throwing getter)', props: ['arc'] },
      {
        label: 'all 9 hostile properties combined',
        props: [
          'globalAlpha',
          'lineCap',
          'lineJoin',
          'miterLimit',
          'font',
          'textAlign',
          'textBaseline',
          'setLineDash',
          'arc',
        ],
      },
    ];
    const modes = ['throwGet', 'throwSet', 'throwBoth'] as const;

    for (const c of cases) {
      for (const mode of modes) {
        const rec = createGeometryOnlyRecorder();
        const getHits: Partial<Record<HostileProp, number>> = {};
        const setHits: Partial<Record<HostileProp, number>> = {};

        for (const prop of c.props) {
          let backing: unknown = (rec.ctx as unknown as Record<string, unknown>)[prop];
          getHits[prop] = 0;
          setHits[prop] = 0;
          delete (rec.ctx as unknown as Record<string, unknown>)[prop];
          Object.defineProperty(rec.ctx, prop, {
            get() {
              getHits[prop] = (getHits[prop] ?? 0) + 1;
              if (mode === 'throwGet' || mode === 'throwBoth') {
                throw new Error(`hostile ${prop} getter (${mode})`);
              }
              return backing;
            },
            set(v: unknown) {
              setHits[prop] = (setHits[prop] ?? 0) + 1;
              if (mode === 'throwSet' || mode === 'throwBoth') {
                throw new Error(`hostile ${prop} setter (${mode})`);
              }
              backing = v;
            },
            configurable: true,
          });
        }

        const dir = new BattleEntranceDirector();
        expect(
          () => dir.prewarm(rec.ctx, VIEWPORT.width, VIEWPORT.height),
          `${c.label} (${mode}): prewarm`,
        ).not.toThrow();

        for (const isBoss of [false, true]) {
          for (const floor of [undefined, 1, 2, 3, 4, 5] as const) {
            dir.start(makeStartOptions({ isBoss, floor, enemyName: '渊蚀兽' }));
            dir.update(isBoss ? 0.14 : 0.08);
            expect(
              () => dir.drawExploreAlert(rec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height),
              `${c.label} (${mode}): alert B=${isBoss} F=${floor}`,
            ).not.toThrow();

            dir.update(isBoss ? 0.47 : 0.3);
            expect(
              () => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height),
              `${c.label} (${mode}): wipe B=${isBoss} F=${floor}`,
            ).not.toThrow();

            dir.update(isBoss ? 0.49 : 0.32);
            expect(
              () => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height),
              `${c.label} (${mode}): arrive B=${isBoss} F=${floor}`,
            ).not.toThrow();
          }
        }

        expect(rec.getSaveDepth(), `${c.label} (${mode}): saveDepth`).toBe(0);
        expect(rec.getMinSaveDepth(), `${c.label} (${mode}): minSaveDepth`).toBe(0);
        expect(rec.nonFinite, `${c.label} (${mode}): nonFinite`).toEqual([]);
        expect(rec.domainErrors, `${c.label} (${mode}): domainErrors`).toEqual([]);
        expect(rec.getFillCount(), `${c.label} (${mode}): painted fills`).toBeGreaterThan(20);
        expect(rec.getStrokeCount(), `${c.label} (${mode}): painted strokes`).toBeGreaterThan(20);

        for (const prop of c.props) {
          if (writeTrappedProps.has(prop) && (mode === 'throwSet' || mode === 'throwBoth')) {
            expect(
              setHits[prop] ?? 0,
              `${c.label} (${mode}): ${prop} setter trap must actually fire`,
            ).toBeGreaterThan(0);
          }
          if (readTrappedProps.has(prop) && (mode === 'throwGet' || mode === 'throwBoth')) {
            expect(
              getHits[prop] ?? 0,
              `${c.label} (${mode}): ${prop} getter trap must actually fire`,
            ).toBeGreaterThan(0);
          }
        }
      }
    }

    // [B-3] Non-vacuous ctx.arc fallback verification on 5F 幽鸣钟廊 (omitArc & throwOnArcCall):
    // must emit actual polyline L(...) fallback segments and stay strictly distinct from floor=undefined & 1F..4F!
    const countLineToVerts = (ops: readonly string[]): number =>
      ops.reduce((acc, op) => acc + (op.match(/L\(/g)?.length ?? 0), 0);

    for (const opts of [{ throwOnArcCall: true }, { omitArc: true }] as const) {
      const modeLabel = 'throwOnArcCall' in opts ? 'throwOnArcCall' : 'omitArc';
      for (const isBoss of [false, true]) {
        // Capture 5F fallback geometry
        const f5Dir = new BattleEntranceDirector();
        f5Dir.start(
          makeStartOptions({
            isBoss,
            floor: 5,
            roundLabel: isBoss ? '镇守遭遇 · 第 1 回合' : '第 1 回合',
            enemyName: '钟廊回响',
            seed: 20261218,
          }),
        );
        f5Dir.update(isBoss ? 0.14 : 0.08);
        const f5AlertRec = createGeometryOnlyRecorder(opts);
        expect(() =>
          f5Dir.drawExploreAlert(f5AlertRec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height),
        ).not.toThrow();
        f5Dir.update(isBoss ? 0.96 : 0.64);
        const f5BannerRec = createGeometryOnlyRecorder(opts);
        expect(() =>
          f5Dir.drawOverlay(f5BannerRec.ctx, VIEWPORT.width, VIEWPORT.height),
        ).not.toThrow();

        expect(f5AlertRec.getSaveDepth()).toBe(0);
        expect(f5BannerRec.getSaveDepth()).toBe(0);
        expect(f5AlertRec.nonFinite).toEqual([]);
        expect(f5BannerRec.nonFinite).toEqual([]);
        expect(f5AlertRec.domainErrors).toEqual([]);
        expect(f5BannerRec.domainErrors).toEqual([]);

        const f5BannerSig = f5BannerRec.geomOps.join('\n');
        const f5LineToCount = countLineToVerts(f5BannerRec.geomOps);

        // Compare against floor: undefined baseline (with same mode) -> polyline fallback MUST add >= 28 L() segments
        // (2 outer arcs * 8 + 2 inner arcs * 6 + 4 chime dots * 6 = 52 L() segments on flank alone!)
        const baseDir = new BattleEntranceDirector();
        baseDir.start(
          makeStartOptions({
            isBoss,
            floor: undefined,
            roundLabel: isBoss ? '镇守遭遇 · 第 1 回合' : '第 1 回合',
            enemyName: '钟廊回响',
            seed: 20261218,
          }),
        );
        baseDir.update(isBoss ? 1.1 : 0.72);
        const baseRec = createGeometryOnlyRecorder(opts);
        baseDir.drawOverlay(baseRec.ctx, VIEWPORT.width, VIEWPORT.height);
        expect(
          f5LineToCount - countLineToVerts(baseRec.geomOps),
          `${modeLabel} isBoss=${String(isBoss)}: 5F traceArcSafe polyline fallback must emit >= 40 L(...) segments`,
        ).toBeGreaterThanOrEqual(40);
        expect(f5BannerSig).not.toBe(baseRec.geomOps.join('\n'));

        // Also assert Boss 5F explore alert fallback emits >= 12 L(...) vertices beyond floor: undefined
        if (isBoss) {
          const baseAlertDir = new BattleEntranceDirector();
          baseAlertDir.start(
            makeStartOptions({ isBoss: true, floor: undefined, enemyName: '钟廊回响', seed: 20261218 }),
          );
          baseAlertDir.update(0.14);
          const baseAlertRec = createGeometryOnlyRecorder(opts);
          baseAlertDir.drawExploreAlert(baseAlertRec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);
          expect(
            countLineToVerts(f5AlertRec.geomOps) - countLineToVerts(baseAlertRec.geomOps),
            `${modeLabel} Boss 5F alert polyline fallback must emit >= 12 L(...) segments`,
          ).toBeGreaterThanOrEqual(12);
          expect(f5AlertRec.geomOps.join('\n')).not.toBe(baseAlertRec.geomOps.join('\n'));
        }

        // Verify 5F polyline fallback geometry remains strictly distinct from 1F..4F
        for (const otherFloor of [1, 2, 3, 4] as const) {
          const otherDir = new BattleEntranceDirector();
          otherDir.start(
            makeStartOptions({
              isBoss,
              floor: otherFloor,
              roundLabel: isBoss ? '镇守遭遇 · 第 1 回合' : '第 1 回合',
              enemyName: '钟廊回响',
              seed: 20261218,
            }),
          );
          otherDir.update(isBoss ? 1.1 : 0.72);
          const otherRec = createGeometryOnlyRecorder(opts);
          otherDir.drawOverlay(otherRec.ctx, VIEWPORT.width, VIEWPORT.height);
          expect(
            f5BannerSig,
            `${modeLabel} isBoss=${String(isBoss)}: 5F polyline fallback must differ from F${otherFloor}`,
          ).not.toBe(otherRec.geomOps.join('\n'));
        }
      }
    }
  });

  it('preserves clean baseline geometry when floor is omitted (undefined) for both Normal and Boss', () => {
    // 1. Normal without floor: zero extra floor flanking motifs, exact baseline fill/stroke counts
    const normDir = new BattleEntranceDirector();
    normDir.start(makeStartOptions({ isBoss: false, floor: undefined, enemyName: '苔蚀幼傀' }));
    normDir.update(0.72);
    const normRec = createGeometryOnlyRecorder();
    normDir.drawOverlay(normRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(normRec.getFillCount()).toBe(4);
    expect(normRec.getStrokeCount()).toBe(7);
    expect(normRec.getArcCalls()).toBe(0);
    expect(normRec.getSaveDepth()).toBe(0);

    // 2. Boss without floor: preserves legacy exact 4 fills + 7 strokes (last stroke = BANNER_DIVIDER_BOSS)
    //    and zero floor-crest inlay fills
    const bossDir = new BattleEntranceDirector();
    bossDir.start(makeStartOptions({ isBoss: true, floor: undefined, enemyName: '镇碑兽尊' }));
    bossDir.update(1.1);
    const bossRec = createGeometryOnlyRecorder();
    bossDir.drawOverlay(bossRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(bossRec.getFillCount()).toBe(4);
    expect(bossRec.getStrokeCount()).toBe(7);
    expect(bossRec.strokeStyles[6]).toBe(withAlpha(PALETTE.dangerCoral, 0.55));
    for (const f of [1, 2, 3, 4, 5] as const) {
      expect(bossRec.fillStyles).not.toContain(getBattleEntranceFloorTheme(f).bannerSecondaryRim);
    }
    expect(bossRec.getSaveDepth()).toBe(0);
  });
});
