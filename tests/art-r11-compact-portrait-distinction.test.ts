import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { SPRITE_NORMALIZED } from '../src/render/coords';
import {
  MAX_CREATURE_CACHE_BYTES,
  disposeCreatureCaches,
  drawCreature,
  getCreatureCacheStats,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import {
  CLAN_COLORS,
  ELEMENT_COLORS,
  PALETTE,
  contrastRatio,
  type ClanId,
  type ElementId,
} from '../src/render/palette';

interface Matrix2D {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

interface MockGradient {
  readonly kind: 'linear' | 'radial';
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
  addColorStop(offset: number, color: string): void;
}

type PaintStyle = string | MockGradient;

interface CompactPortraitCapture {
  readonly opCounts: {
    readonly moveTo: number;
    readonly lineTo: number;
    readonly arc: number;
    readonly quadraticCurveTo: number;
    readonly bezierCurveTo: number;
    readonly fill: number;
    readonly stroke: number;
  };
  readonly pathTopology: readonly number[];
  readonly structuralSignature: string;
  readonly quantizedGeometrySignature: string;
  readonly paintColors: readonly string[];
  readonly strokeEvents: ReadonlyArray<{
    readonly style: PaintStyle;
    readonly lineCap: string;
    readonly lineJoin: string;
  }>;
  readonly committedPoints: ReadonlyArray<readonly [number, number]>;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly radialSectors: readonly number[];
  readonly saveDepth: number;
  readonly minSaveDepth: number;
  readonly nonFiniteCalls: readonly string[];
  readonly forbiddenColorDetected: boolean;
  readonly shadowBlurUsed: boolean;
}

function isForbiddenPureHex(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isForbiddenPureHex(s.color));
  }
  const c = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    c === '#fff' ||
    c === '#ffffff' ||
    c === '#000' ||
    c === '#000000' ||
    c === 'white' ||
    c === 'black' ||
    c === 'rgb(255,255,255)' ||
    c === 'rgb(0,0,0)'
  );
}

function captureCompactPortrait(
  spec: CreatureRenderSpec,
  cx: number,
  cy: number,
  size: number,
  timeSec = 0,
): CompactPortraitCapture {
  const normR = size * SPRITE_NORMALIZED.radiusFactor;

  const opCounts = {
    moveTo: 0,
    lineTo: 0,
    arc: 0,
    quadraticCurveTo: 0,
    bezierCurveTo: 0,
    fill: 0,
    stroke: 0,
  };

  let curPathOps = 0;
  let curPathPoints: Array<readonly [number, number]> = [];
  let curTokens: string[] = [];
  let lastLocalX = 0;
  let lastLocalY = 0;
  const pathTopology: number[] = [];
  const quantizedTokens: string[] = [];
  const paintColors: string[] = [];
  const strokeEvents: Array<{
    readonly style: PaintStyle;
    readonly lineCap: string;
    readonly lineJoin: string;
  }> = [];
  const committedPoints: Array<readonly [number, number]> = [];

  let m: Matrix2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let fillStyle: PaintStyle = PALETTE.inkDeep;
  let strokeStyle: PaintStyle = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let shadowBlur = 0;
  let shadowBlurUsed = false;
  let forbiddenColorDetected = false;
  let depth = 0;
  let minDepth = 0;
  const nonFiniteCalls: string[] = [];

  const stack: Array<{
    m: Matrix2D;
    fillStyle: PaintStyle;
    strokeStyle: PaintStyle;
    globalAlpha: number;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    shadowBlur: number;
  }> = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const toWorld = (lx: number, ly: number): readonly [number, number] => [
    m.a * lx + m.c * ly + m.e,
    m.b * lx + m.d * ly + m.f,
  ];

  const qCoord = (wx: number, wy: number): string =>
    `${Math.round(((wx - cx) / normR) * 12)},${Math.round(((wy - cy) / normR) * 12)}`;

  const pushPathPoint = (lx: number, ly: number): void => {
    const pt = toWorld(lx, ly);
    curPathPoints.push(pt);
  };

  const collectPaintStyle = (style: PaintStyle): void => {
    if (isForbiddenPureHex(style)) {
      forbiddenColorDetected = true;
    }
    if (typeof style === 'string') {
      paintColors.push(style);
    } else {
      for (const stop of style.stops) {
        paintColors.push(stop.color);
      }
    }
  };

  const commitPath = (op: 'F' | 'S'): void => {
    for (const pt of curPathPoints) {
      committedPoints.push(pt);
    }
    quantizedTokens.push(`${op}(${curTokens.join(';')})`);
  };

  const makeGrad = (kind: 'linear' | 'radial', coords: readonly number[]): MockGradient => {
    checkFinite(`${kind}Gradient`, coords);
    const stops: Array<{ readonly offset: number; readonly color: string }> = [];
    return {
      kind,
      stops,
      addColorStop(offset: number, color: string) {
        checkFinite('addColorStop', [offset]);
        if (isForbiddenPureHex(color)) forbiddenColorDetected = true;
        stops.push({ offset, color });
      },
    };
  };

  const ctx = {
    get fillStyle(): PaintStyle {
      return fillStyle;
    },
    set fillStyle(v: PaintStyle) {
      fillStyle = v;
      if (isForbiddenPureHex(v)) forbiddenColorDetected = true;
    },
    get strokeStyle(): PaintStyle {
      return strokeStyle;
    },
    set strokeStyle(v: PaintStyle) {
      strokeStyle = v;
      if (isForbiddenPureHex(v)) forbiddenColorDetected = true;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      lineWidth = v;
    },
    get shadowBlur(): number {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      if (v > 0) shadowBlurUsed = true;
    },
    get lineCap(): string {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin(): string {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    miterLimit: 10,
    globalCompositeOperation: 'source-over',
    save(): void {
      depth += 1;
      stack.push({
        m: { ...m },
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        shadowBlur,
      });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        m = prev.m;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        globalAlpha = prev.globalAlpha;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        shadowBlur = prev.shadowBlur;
      }
    },
    translate(tx: number, ty: number): void {
      checkFinite('translate', [tx, ty]);
      m = {
        a: m.a,
        b: m.b,
        c: m.c,
        d: m.d,
        e: m.a * tx + m.c * ty + m.e,
        f: m.b * tx + m.d * ty + m.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      m = {
        a: m.a * sx,
        b: m.b * sx,
        c: m.c * sy,
        d: m.d * sy,
        e: m.e,
        f: m.f,
      };
    },
    rotate(rad: number): void {
      checkFinite('rotate', [rad]);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      m = {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: -m.a * sin + m.c * cos,
        d: -m.b * sin + m.d * cos,
        e: m.e,
        f: m.f,
      };
    },
    setLineDash(seg: readonly number[]): void {
      checkFinite('setLineDash', seg);
    },
    beginPath(): void {
      if (curPathOps > 0) {
        pathTopology.push(curPathOps);
      }
      curPathOps = 0;
      curPathPoints = [];
      curTokens = [];
    },
    closePath(): void {
      curTokens.push('Z');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      opCounts.moveTo += 1;
      curPathOps += 1;
      lastLocalX = x;
      lastLocalY = y;
      pushPathPoint(x, y);
      const pt = toWorld(x, y);
      curTokens.push(`M${qCoord(pt[0], pt[1])}`);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      opCounts.lineTo += 1;
      curPathOps += 1;
      lastLocalX = x;
      lastLocalY = y;
      pushPathPoint(x, y);
      const pt = toWorld(x, y);
      curTokens.push(`L${qCoord(pt[0], pt[1])}`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      opCounts.quadraticCurveTo += 1;
      curPathOps += 2;
      const x0 = lastLocalX;
      const y0 = lastLocalY;
      for (const t of [0.25, 0.5, 0.75, 1]) {
        const mt = 1 - t;
        pushPathPoint(
          mt * mt * x0 + 2 * mt * t * cpx + t * t * x,
          mt * mt * y0 + 2 * mt * t * cpy + t * t * y,
        );
      }
      const pt = toWorld(x, y);
      curTokens.push(`Q${qCoord(pt[0], pt[1])}`);
      lastLocalX = x;
      lastLocalY = y;
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      opCounts.bezierCurveTo += 1;
      curPathOps += 3;
      const x0 = lastLocalX;
      const y0 = lastLocalY;
      for (const t of [0.25, 0.5, 0.75, 1]) {
        const mt = 1 - t;
        pushPathPoint(
          mt * mt * mt * x0 + 3 * mt * mt * t * cp1x + 3 * mt * t * t * cp2x + t * t * t * x,
          mt * mt * mt * y0 + 3 * mt * mt * t * cp1y + 3 * mt * t * t * cp2y + t * t * t * y,
        );
      }
      const pt = toWorld(x, y);
      curTokens.push(`C${qCoord(pt[0], pt[1])}`);
      lastLocalX = x;
      lastLocalY = y;
    },
    arc(x: number, y: number, r: number, sa: number, ea: number, ccw = false): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      opCounts.arc += 1;
      curPathOps += 1;
      const sweep = ccw ? sa - ea : ea - sa;
      const effectiveSweep = Math.abs(sweep) < 1e-6 ? Math.PI * 2 : sweep;
      const steps = 16;
      for (let i = 0; i <= steps; i += 1) {
        const ang = ccw
          ? sa - (effectiveSweep * i) / steps
          : sa + (effectiveSweep * i) / steps;
        pushPathPoint(x + Math.cos(ang) * r, y + Math.sin(ang) * r);
      }
      const pt = toWorld(x, y);
      curTokens.push(`A${qCoord(pt[0], pt[1])}:${Math.round((r / normR) * 10)}`);
      lastLocalX = x + Math.cos(ea) * r;
      lastLocalY = y + Math.sin(ea) * r;
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ): void {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      curPathOps += 1;
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      curPathOps += 4;
      pushPathPoint(x, y);
      pushPathPoint(x + w, y);
      pushPathPoint(x + w, y + h);
      pushPathPoint(x, y + h);
    },
    fill(): void {
      opCounts.fill += 1;
      collectPaintStyle(fillStyle);
      commitPath('F');
    },
    stroke(): void {
      opCounts.stroke += 1;
      collectPaintStyle(strokeStyle);
      strokeEvents.push({ style: strokeStyle, lineCap, lineJoin });
      commitPath('S');
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      return makeGrad('linear', [x0, y0, x1, y1]);
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      return makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
    },
    getTransform: () => ({ ...m }),
  };

  drawCreature(ctx as unknown as CanvasRenderingContext2D, spec, cx, cy, size, timeSec);
  if (curPathOps > 0) {
    pathTopology.push(curPathOps);
  }

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const sectors = [0, 0, 0, 0, 0, 0, 0, 0];

  for (const [px, py] of committedPoints) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    const dx = px - cx;
    const dy = py - cy;
    const dist = Math.hypot(dx, dy) / normR;
    const ang = ((Math.atan2(dy, dx) + Math.PI * 2) % (Math.PI * 2));
    const idx = Math.min(7, Math.floor((ang / (Math.PI * 2)) * 8));
    if (dist > (sectors[idx] ?? 0)) {
      sectors[idx] = dist;
    }
  }

  const structuralSignature = [
    `m:${opCounts.moveTo}`,
    `l:${opCounts.lineTo}`,
    `a:${opCounts.arc}`,
    `q:${opCounts.quadraticCurveTo}`,
    `p:${pathTopology.join('.')}`,
  ].join('|');

  const quantizedGeometrySignature = `${structuralSignature}##${quantizedTokens.join('|')}`;

  return {
    opCounts,
    pathTopology,
    structuralSignature,
    quantizedGeometrySignature,
    paintColors,
    strokeEvents,
    committedPoints,
    minX,
    maxX,
    minY,
    maxY,
    radialSectors: sectors,
    saveDepth: depth,
    minSaveDepth: minDepth,
    nonFiniteCalls,
    forbiddenColorDetected,
    shadowBlurUsed,
  };
}

function radialDistance(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < 8; i += 1) {
    sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  }
  return sum / 8;
}

afterEach(() => {
  disposeCreatureCaches();
  vi.restoreAllMocks();
});

describe('R11 Compact Portrait Species Distinction (22px turn-order rail & 28px party card)', () => {
  const CLANS: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
  const ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

  it('distinguishes the R95 live-playtest trio (瘤蚀兽 / 瘴蚀兽 / 烟蚀兽) structurally, silhouette-wise, and elementally at 28px and 22px', () => {
    const gnarl = CONTENT_PACK.species.find((s) => s.id === 'corrode_gnarl');
    const fume = CONTENT_PACK.species.find((s) => s.id === 'corrode_fume');
    const soot = CONTENT_PACK.species.find((s) => s.id === 'corrode_soot');
    expect(gnarl?.name).toBe('瘤蚀兽');
    expect(fume?.name).toBe('瘴蚀兽');
    expect(soot?.name).toBe('烟蚀兽');

    const trio = [gnarl!, fume!, soot!] as const;

    for (const [cx, cy, size] of [
      [16, 16, 28],
      [11, 11, 22],
    ] as const) {
      const r = size * SPRITE_NORMALIZED.radiusFactor;
      const captures = trio.map((sp) =>
        captureCompactPortrait(
          { speciesId: sp.id, clan: sp.clan, element: sp.element, facing: 'right' },
          cx,
          cy,
          size,
          0,
        ),
      );
      const [cGnarl, cFume, cSoot] = captures as [
        CompactPortraitCapture,
        CompactPortraitCapture,
        CompactPortraitCapture,
      ];

      // 1) Pairwise distinct structural op signatures AND quantized geometry signatures
      expect(new Set(captures.map((c) => c.structuralSignature)).size).toBe(3);
      expect(new Set(captures.map((c) => c.quantizedGeometrySignature)).size).toBe(3);

      // 2) Bold flank appendage on 瘤蚀兽 (flankVariant=1 lower-rear tail shard) must render at 28px & 22px!
      const gnarlTailPoints = cGnarl.committedPoints.filter(
        ([px, py]) => px <= cx - 0.72 * r && py >= cy + 0.45 * r,
      );
      expect(
        gnarlTailPoints.length,
        `corrode_gnarl @${size}px must render its lower-rear tail shard flank`,
      ).toBeGreaterThanOrEqual(2);

      // 3) Visible elemental distinction: wood (#88C999) vs fire (#EB955B) with multiple crisp accents
      expect(cGnarl.paintColors.filter((c) => c === ELEMENT_COLORS.wood).length).toBeGreaterThanOrEqual(2);
      expect(cFume.paintColors.filter((c) => c === ELEMENT_COLORS.fire).length).toBeGreaterThanOrEqual(2);
      expect(cSoot.paintColors.filter((c) => c === ELEMENT_COLORS.fire).length).toBeGreaterThanOrEqual(2);

      // 4) Even same-clan + same-element pair (瘴蚀兽 vs 烟蚀兽, both corrode+fire) must diverge in radial silhouette!
      const fumeVsSootDist = radialDistance(cFume.radialSectors, cSoot.radialSectors);
      expect(
        fumeVsSootDist,
        `corrode_fume vs corrode_soot @${size}px radial silhouette divergence (${fumeVsSootDist.toFixed(3)}) must be unmistakable`,
      ).toBeGreaterThanOrEqual(0.055);
      const gnarlVsFumeDist = radialDistance(cGnarl.radialSectors, cFume.radialSectors);
      expect(
        gnarlVsFumeDist,
        `corrode_gnarl vs corrode_fume @${size}px radial silhouette divergence (${gnarlVsFumeDist.toFixed(3)}) must be unmistakable`,
      ).toBeGreaterThanOrEqual(0.055);
      const gnarlVsSootDist = radialDistance(cGnarl.radialSectors, cSoot.radialSectors);
      expect(
        gnarlVsSootDist,
        `corrode_gnarl vs corrode_soot @${size}px radial silhouette divergence (${gnarlVsSootDist.toFixed(3)}) must be unmistakable`,
      ).toBeGreaterThanOrEqual(0.055);

      // 5) Pure undiscovered silhouette mode ALSO separates all 3 at 28px & 22px
      const undiscSigs = trio.map(
        (sp) =>
          captureCompactPortrait(
            { speciesId: sp.id, clan: sp.clan, element: sp.element, undiscovered: true },
            cx,
            cy,
            size,
            0,
          ).structuralSignature,
      );
      expect(new Set(undiscSigs).size).toBe(3);
    }
  });

  it('produces 100% pairwise-unique compact 28px & 22px geometry across all 84 species in ALL 4 clans with zero clipping inside [cx - r, cx + r] x [cy - r, cy + r]', () => {
    expect(CONTENT_PACK.species.length).toBe(84);

    for (const [cx, cy, size] of [
      [16, 16, 28],
      [11, 11, 22],
    ] as const) {
      const r = size * SPRITE_NORMALIZED.radiusFactor;

      for (const clan of CLANS) {
        const clanSpecies = CONTENT_PACK.species.filter((sp) => sp.clan === clan);
        expect(clanSpecies.length).toBe(21);

        const fullGeoSigs = new Map<string, string[]>();
        const structuralSigs = new Set<string>();

        for (const sp of clanSpecies) {
          // Hold element fixed to 'metal' so element color alone cannot mask geometric collisions
          const cap = captureCompactPortrait(
            { speciesId: sp.id, clan, element: 'metal', facing: 'right' },
            cx,
            cy,
            size,
            0,
          );

          expect(cap.saveDepth, `${sp.id}@${size}px unbalanced save/restore`).toBe(0);
          expect(cap.minSaveDepth, `${sp.id}@${size}px underflowed save/restore`).toBe(0);
          expect(cap.nonFiniteCalls, `${sp.id}@${size}px non-finite Canvas2D args`).toEqual([]);
          expect(cap.forbiddenColorDetected, `${sp.id}@${size}px pure #000/#fff forbidden`).toBe(false);
          expect(cap.shadowBlurUsed, `${sp.id}@${size}px shadowBlur forbidden`).toBe(false);

          // Strict zero-clipping inside [cx - r, cx + r] x [cy - r, cy + r]
          expect(cap.minX, `${sp.id}@${size}px clipped left (${((cap.minX - cx) / r).toFixed(3)}r)`).toBeGreaterThanOrEqual(cx - r);
          expect(cap.maxX, `${sp.id}@${size}px clipped right (${((cap.maxX - cx) / r).toFixed(3)}r)`).toBeLessThanOrEqual(cx + r);
          expect(cap.minY, `${sp.id}@${size}px clipped top (${((cap.minY - cy) / r).toFixed(3)}r)`).toBeGreaterThanOrEqual(cy - r);
          expect(cap.maxY, `${sp.id}@${size}px clipped bottom (${((cap.maxY - cy) / r).toFixed(3)}r)`).toBeLessThanOrEqual(cy + r);

          structuralSigs.add(cap.structuralSignature);
          fullGeoSigs.set(cap.quantizedGeometrySignature, [
            ...(fullGeoSigs.get(cap.quantizedGeometrySignature) ?? []),
            sp.id,
          ]);
        }

        const collisions = [...fullGeoSigs.values()].filter((ids) => ids.length > 1);
        expect(
          collisions,
          `${clan} @${size}px must have 0 compact geometric collisions across all 21 species`,
        ).toEqual([]);
        expect(fullGeoSigs.size).toBe(clanSpecies.length);
        // Every clan must expose rich structural topology diversity across all 21 species (0 template collapses)
        expect(
          structuralSigs.size,
          `${clan} @${size}px structural signature diversity (${structuralSigs.size}/21) must reach full species separation`,
        ).toBe(clanSpecies.length);
      }
    }
  });

  it('unblocks previously skipped crownStyle & flankVariant geometry across all 4 clans at 28px and holds animated/boss bounds strictly inside [cx - r, cx + r] x [cy - r, cy + r]', () => {
    // Previously skipped crowns on isTiny: corrode crownStyle=2 (corrode_rust), echo crownStyle=0/1 (echo_bamboo, echo_well),
    // ember crownStyle=0/1/2 (ember_pine, ember_candle, ember_kiln)
    const crownReps: ReadonlyArray<{ readonly id: string; readonly clan: ClanId; readonly element: ElementId }> = [
      { id: 'corrode_rust', clan: 'corrode', element: 'metal' },
      { id: 'echo_bamboo', clan: 'echo', element: 'wood' },
      { id: 'echo_well', clan: 'echo', element: 'water' },
      { id: 'ember_pine', clan: 'ember', element: 'wood' },
      { id: 'ember_candle', clan: 'ember', element: 'fire' },
      { id: 'ember_kiln', clan: 'ember', element: 'earth' },
    ];
    const r28 = 28 * SPRITE_NORMALIZED.radiusFactor;
    for (const rep of crownReps) {
      const cap = captureCompactPortrait(
        { speciesId: rep.id, clan: rep.clan, element: rep.element },
        16,
        16,
        28,
        0,
      );
      expect(cap.saveDepth).toBe(0);
      expect(cap.paintColors).toContain(ELEMENT_COLORS[rep.element]);
      // Crown projects clearly into the upper crest region above -0.62*r without clipping -r
      expect(cap.minY, `${rep.id} @28px must render upper crown crest`).toBeLessThanOrEqual(16 - 0.62 * r28);
      expect(cap.minY, `${rep.id} @28px crown must not clip top`).toBeGreaterThanOrEqual(16 - r28);
    }

    // Animated ping-pong frames + boss mode across all 84 species at 22px & 28px stay strictly inside [cx - r, cx + r]
    for (const [cx, cy, size] of [
      [16, 16, 28],
      [11, 11, 22],
    ] as const) {
      const r = size * SPRITE_NORMALIZED.radiusFactor;
      for (let i = 0; i < CONTENT_PACK.species.length; i += 1) {
        const sp = CONTENT_PACK.species[i]!;
        const t = [0, 0.5, 1.0, 1.5][i % 4]!;
        const cap = captureCompactPortrait(
          {
            speciesId: sp.id,
            clan: sp.clan,
            element: sp.element,
            isBoss: i % 5 === 0,
            facing: i % 2 === 0 ? 'right' : 'left',
          },
          cx,
          cy,
          size,
          t,
        );
        expect(cap.saveDepth).toBe(0);
        expect(cap.minX, `${sp.id}@${size} t=${t} left clip`).toBeGreaterThanOrEqual(cx - r);
        expect(cap.maxX, `${sp.id}@${size} t=${t} right clip`).toBeLessThanOrEqual(cx + r);
        expect(cap.minY, `${sp.id}@${size} t=${t} top clip`).toBeGreaterThanOrEqual(cy - r);
        expect(cap.maxY, `${sp.id}@${size} t=${t} bottom clip`).toBeLessThanOrEqual(cy + r);
      }
    }
  });

  it('renders bold WuXing element colors & ink-backed core emblems across all 4 clans x 5 elements at 28px and 22px', () => {
    for (const size of [28, 22] as const) {
      const c = size === 28 ? 16 : 11;
      for (const clan of CLANS) {
        for (const element of ELEMENTS) {
          const cap = captureCompactPortrait(
            { speciesId: `elem_probe_${clan}_${element}`, clan, element },
            c,
            c,
            size,
            0,
          );
          const expectedHex = ELEMENT_COLORS[element];
          expect(
            cap.paintColors.includes(expectedHex),
            `${clan}/${element} @${size}px must emit bold WuXing pigment ${expectedHex}`,
          ).toBe(true);
          expect(
            cap.paintColors.includes(PALETTE.inkDeep),
            `${clan}/${element} @${size}px must use PALETTE.inkDeep contrast backing`,
          ).toBe(true);
          expect(cap.saveDepth).toBe(0);
        }
      }
    }
  });

  it('preserves undiscovered WCAG >= 3.0:1 rim contrast, vector hitFlash safety, OffscreenCanvas cache stability, and strict creatures.ts source redlines', () => {
    expect(contrastRatio(PALETTE.borderStrong, PALETTE.bgElevated)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(PALETTE.borderStrong, PALETTE.bgPanel)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(PALETTE.borderStrong, PALETTE.bgAbyss)).toBeGreaterThanOrEqual(3.0);

    // 1) Undiscovered & hitFlash across all 4 clans at 28px & 22px
    const sampleSpecs: readonly CreatureRenderSpec[] = [
      { speciesId: 'corrode_gnarl', clan: 'corrode', element: 'wood' },
      { speciesId: 'seal_stele', clan: 'seal', element: 'earth' },
      { speciesId: 'echo_flint', clan: 'echo', element: 'fire' },
      { speciesId: 'ember_candle', clan: 'ember', element: 'fire' },
    ];
    for (const size of [28, 22] as const) {
      const c = size === 28 ? 16 : 11;
      for (const base of sampleSpecs) {
        const normalBase = captureCompactPortrait(base, c, c, size, 0);

        const undisc = captureCompactPortrait({ ...base, undiscovered: true }, c, c, size, 0);
        expect(undisc.saveDepth).toBe(0);
        expect(undisc.paintColors).toContain(PALETTE.borderStrong);
        expect(undisc.paintColors).not.toContain(ELEMENT_COLORS[base.element]);
        expect(undisc.paintColors).not.toContain(CLAN_COLORS[base.clan]);
        expect(undisc.forbiddenColorDetected).toBe(false);
        expect(undisc.shadowBlurUsed).toBe(false);

        const flashed = captureCompactPortrait({ ...base, hitFlash: 0.8 }, c, c, size, 0);
        expect(flashed.saveDepth).toBe(0);
        expect(flashed.opCounts.fill + flashed.opCounts.stroke).toBeGreaterThan(
          normalBase.opCounts.fill + normalBase.opCounts.stroke,
        );
        expect(
          flashed.paintColors.some(
            (color) => color.includes('255, 246, 223') || color.toUpperCase() === '#FFF6DF',
          ),
          `${base.speciesId} @${size}px vector hitFlash must emit warm ivory flash tint`,
        ).toBe(true);
        expect(flashed.forbiddenColorDetected).toBe(false);
        expect(flashed.shadowBlurUsed).toBe(false);
      }
    }

    // 2) OffscreenCanvas LRU cache check at 28px: zero clipping, < 3.8 MB, zero steady-state Map.set churn
    const prevOffscreen = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    class CompactMockOffscreenCanvas {
      width: number;
      height: number;
      private _ctx: CanvasRenderingContext2D;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
        const noop = (): void => {};
        this._ctx = {
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          lineCap: 'butt',
          lineJoin: 'miter',
          miterLimit: 10,
          globalAlpha: 1,
          globalCompositeOperation: 'source-over',
          save: noop,
          restore: noop,
          translate: noop,
          scale: noop,
          rotate: noop,
          setLineDash: noop,
          beginPath: noop,
          closePath: noop,
          moveTo: noop,
          lineTo: noop,
          quadraticCurveTo: noop,
          bezierCurveTo: noop,
          arc: noop,
          ellipse: noop,
          rect: noop,
          fill: noop,
          stroke: noop,
          createLinearGradient: () => ({ addColorStop: noop }),
          createRadialGradient: () => ({ addColorStop: noop }),
        } as unknown as CanvasRenderingContext2D;
      }
      getContext(kind: string): OffscreenCanvasRenderingContext2D | null {
        return kind === '2d' ? (this._ctx as unknown as OffscreenCanvasRenderingContext2D) : null;
      }
    }
    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: CompactMockOffscreenCanvas,
    });
    try {
      let drawImageCount = 0;
      const noop = (): void => {};
      const destCtx = {
        save: noop,
        restore: noop,
        translate: noop,
        scale: noop,
        rotate: noop,
        beginPath: noop,
        moveTo: noop,
        lineTo: noop,
        closePath: noop,
        fill: noop,
        stroke: noop,
        arc: noop,
        drawImage: () => {
          drawImageCount += 1;
        },
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      } as unknown as CanvasRenderingContext2D;

      for (const sp of CONTENT_PACK.species) {
        drawCreature(
          destCtx,
          { speciesId: sp.id, clan: sp.clan, element: sp.element },
          16,
          16,
          28,
          0,
        );
      }
      const statsAfterWarm = getCreatureCacheStats();
      expect(statsAfterWarm.size).toBe(84);
      expect(statsAfterWarm.bytes).toBeLessThanOrEqual(MAX_CREATURE_CACHE_BYTES);
      expect(drawImageCount).toBe(84);

      const mapSetSpy = vi.spyOn(Map.prototype, 'set');
      for (const sp of CONTENT_PACK.species) {
        drawCreature(
          destCtx,
          { speciesId: sp.id, clan: sp.clan, element: sp.element },
          16,
          16,
          28,
          0,
        );
      }
      expect(mapSetSpy).toHaveBeenCalledTimes(0);
      expect(getCreatureCacheStats().hits).toBe(84);
    } finally {
      disposeCreatureCaches();
      if (prevOffscreen === undefined) {
        Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevOffscreen);
      }
    }

    // 3) Hard source redlines in src/render/creatures.ts
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/creatures.ts'), 'utf8');
    expect(src).not.toContain('=>');
    expect(src).not.toContain('shadow' + 'Blur');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toMatch(/#(?:000000|ffffff|000|fff)\b/i);
    expect(src).not.toMatch(/setLineDash\s*\(\s*\[/);
  });

  it('isolates drawCompactCoreEmblem Canvas2D lineCap/lineJoin state so seal apertureStyle=3 never leaks round joins into flanking tablets at 28px', () => {
    // seal_jade has clan='seal', element='wood', apertureStyle=3 (uses round lineCap/lineJoin on apex chevron)
    const cap = captureCompactPortrait(
      { speciesId: 'seal_jade', clan: 'seal', element: 'wood' },
      16,
      16,
      28,
      0,
    );
    expect(cap.saveDepth).toBe(0);

    const coreChevronIdx = cap.strokeEvents.findIndex(
      (ev) => ev.style === ELEMENT_COLORS.wood && ev.lineJoin === 'round' && ev.lineCap === 'round',
    );
    expect(
      coreChevronIdx,
      'seal_jade @28px must execute apertureStyle=3 round-join core chevron',
    ).toBeGreaterThanOrEqual(0);

    const downstreamTabletStrokes = cap.strokeEvents
      .slice(coreChevronIdx + 1)
      .filter((ev) => ev.style === CLAN_COLORS.seal);
    expect(
      downstreamTabletStrokes.length,
      'seal_jade @28px must stroke both flanking jade tablets after the core emblem',
    ).toBeGreaterThanOrEqual(2);
    for (const ev of downstreamTabletStrokes) {
      expect(ev.lineJoin, 'downstream flanking tablet stroke must retain miter lineJoin').toBe('miter');
      expect(ev.lineCap, 'downstream flanking tablet stroke must retain butt lineCap').toBe('butt');
    }
  });
});
