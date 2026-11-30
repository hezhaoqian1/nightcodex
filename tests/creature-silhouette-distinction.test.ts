import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { disposeCreatureCaches, drawCreature, type CreatureRenderSpec } from '../src/render/creatures';
import type { ClanId } from '../src/render/palette';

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

interface GeometryMeasurement {
  readonly opCounts: {
    readonly moveTo: number;
    readonly lineTo: number;
    readonly arc: number;
    readonly ellipse: number;
    readonly quadraticCurveTo: number;
    readonly bezierCurveTo: number;
    readonly fill: number;
    readonly stroke: number;
  };
  /** Path primitive-count sequence (colors & transforms stripped). */
  readonly pathTopology: readonly number[];
  /** Structural Canvas2D signature combining op counts and path topology. */
  readonly structuralSignature: string;
  /** Coarse primitive family signature (arc/quad/bezier counts + unique path lengths). */
  readonly primitiveFamily: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly width: number;
  readonly height: number;
  readonly aspectRatio: number;
  /** Normalized max radial extent in 8 45-degree angular sectors around (cx, cy). */
  readonly radialSectors: readonly number[];
  readonly saveDepth: number;
  readonly minSaveDepth: number;
  readonly nonFiniteCalls: readonly string[];
  readonly domainViolations: readonly string[];
  readonly pureWhiteDetected: boolean;
  readonly shadowBlurUsed: boolean;
  readonly gradientsCreated: number;
}

function isPureWhite(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isPureWhite(s.color));
  }
  const c = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    c === '#fff' ||
    c === '#ffff' ||
    c === '#ffffff' ||
    c === 'white' ||
    c === 'rgb(255,255,255)' ||
    c.startsWith('rgba(255,255,255,')
  );
}

function measureCreatureGeometry(
  spec: CreatureRenderSpec,
  size: number,
  timeSec = 0,
): GeometryMeasurement {
  const cx = size / 2;
  const cy = size / 2;
  const normR = size * 0.44;

  const opCounts = {
    moveTo: 0,
    lineTo: 0,
    arc: 0,
    ellipse: 0,
    quadraticCurveTo: 0,
    bezierCurveTo: 0,
    fill: 0,
    stroke: 0,
  };

  let curPathOps = 0;
  let curPathPoints: Array<readonly [number, number]> = [];
  let curPathIsEllipseOnly = false;
  let lastLocalX = 0;
  let lastLocalY = 0;
  const pathTopology: number[] = [];
  const committedPoints: Array<readonly [number, number]> = [];

  let m: Matrix2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let fillStyle: PaintStyle = '#000000';
  let strokeStyle: PaintStyle = '#000000';
  let globalAlpha = 1;
  let lineWidth = 1;
  let shadowBlur = 0;
  let shadowBlurUsed = false;
  let pureWhiteDetected = false;
  let gradientsCreated = 0;
  let depth = 0;
  let minDepth = 0;
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  const stack: Array<{
    m: Matrix2D;
    fillStyle: PaintStyle;
    strokeStyle: PaintStyle;
    globalAlpha: number;
    lineWidth: number;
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

  const pushPathPoint = (lx: number, ly: number): void => {
    curPathPoints.push(toWorld(lx, ly));
  };

  const commitPoints = (isGlowFill: boolean): void => {
    if (curPathIsEllipseOnly || isGlowFill) return;
    for (const pt of curPathPoints) {
      committedPoints.push(pt);
    }
  };

  const makeGrad = (kind: 'linear' | 'radial', coords: readonly number[]): MockGradient => {
    checkFinite(`${kind}Gradient`, coords);
    if (kind === 'radial' && ((coords[2] ?? 0) < 0 || (coords[5] ?? 0) < 0)) {
      domainViolations.push(`negative radialGradient radius: ${coords.join(',')}`);
    }
    gradientsCreated += 1;
    const stops: Array<{ readonly offset: number; readonly color: string }> = [];
    return {
      kind,
      stops,
      addColorStop(offset: number, color: string) {
        checkFinite('addColorStop', [offset]);
        if (offset < 0 || offset > 1) {
          domainViolations.push(`gradient stop out of range: ${offset}`);
        }
        if (isPureWhite(color)) pureWhiteDetected = true;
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
      if (isPureWhite(v)) pureWhiteDetected = true;
    },
    get strokeStyle(): PaintStyle {
      return strokeStyle;
    },
    set strokeStyle(v: PaintStyle) {
      strokeStyle = v;
      if (isPureWhite(v)) pureWhiteDetected = true;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) domainViolations.push(`globalAlpha out of range: ${v}`);
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) domainViolations.push(`lineWidth non-positive: ${v}`);
      lineWidth = v;
    },
    get shadowBlur(): number {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      if (v > 0) shadowBlurUsed = true;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalCompositeOperation: 'source-over',
    save(): void {
      depth += 1;
      stack.push({ m: { ...m }, fillStyle, strokeStyle, globalAlpha, lineWidth, shadowBlur });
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
      curPathIsEllipseOnly = false;
    },
    closePath(): void {
      // no-op
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      opCounts.moveTo += 1;
      curPathOps += 1;
      lastLocalX = x;
      lastLocalY = y;
      pushPathPoint(x, y);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      opCounts.lineTo += 1;
      curPathOps += 1;
      lastLocalX = x;
      lastLocalY = y;
      pushPathPoint(x, y);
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
          mt * mt * mt * x0 +
            3 * mt * mt * t * cp1x +
            3 * mt * t * t * cp2x +
            t * t * t * x,
          mt * mt * mt * y0 +
            3 * mt * mt * t * cp1y +
            3 * mt * t * t * cp2y +
            t * t * t * y,
        );
      }
      lastLocalX = x;
      lastLocalY = y;
    },
    arc(x: number, y: number, r: number, sa: number, ea: number, ccw = false): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      if (r < 0) domainViolations.push(`negative arc radius: ${r}`);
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
      if (rx < 0 || ry < 0) domainViolations.push(`negative ellipse radius: ${rx},${ry}`);
      opCounts.ellipse += 1;
      if (curPathOps === 0) curPathIsEllipseOnly = true;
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
      if (isPureWhite(fillStyle)) pureWhiteDetected = true;
      const isRadialGlow =
        typeof fillStyle !== 'string' &&
        fillStyle.kind === 'radial' &&
        fillStyle.stops.some((s) => s.color.endsWith('0.000)'));
      commitPoints(isRadialGlow);
    },
    stroke(): void {
      opCounts.stroke += 1;
      if (isPureWhite(strokeStyle)) pureWhiteDetected = true;
      commitPoints(false);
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

  const width = Number.isFinite(minX) ? maxX - minX : 0;
  const height = Number.isFinite(minY) ? maxY - minY : 0;
  const aspectRatio = height > 0 ? width / height : 0;

  const structuralSignature = [
    `m:${opCounts.moveTo}`,
    `l:${opCounts.lineTo}`,
    `a:${opCounts.arc}`,
    `q:${opCounts.quadraticCurveTo}`,
    `b:${opCounts.bezierCurveTo}`,
    `p:${pathTopology.join('.')}`,
  ].join('|');

  const primitiveFamily = [
    `a:${opCounts.arc}`,
    `q:${opCounts.quadraticCurveTo}`,
    `b:${opCounts.bezierCurveTo}`,
    `k:${[...new Set(pathTopology)].sort((a, b) => a - b).join(',')}`,
  ].join('|');

  return {
    opCounts,
    pathTopology,
    structuralSignature,
    primitiveFamily,
    minX,
    maxX,
    minY,
    maxY,
    width,
    height,
    aspectRatio,
    radialSectors: sectors,
    saveDepth: depth,
    minSaveDepth: minDepth,
    nonFiniteCalls,
    domainViolations,
    pureWhiteDetected,
    shadowBlurUsed,
    gradientsCreated,
  };
}

function radialProfileDistance(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  }
  return n > 0 ? sum / n : 0;
}

describe('Procedural creature within-clan silhouette & geometric distinction', () => {
  const CLANS: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];

  it('gives echo_eave (檐鸣兽) and echo_knell (钟鸣兽) unmistakable macro silhouette & structural divergence (Battle 1 regression)', () => {
    for (const size of [64, 96, 120]) {
      const eaveFull = measureCreatureGeometry(
        { speciesId: 'echo_eave', clan: 'echo', element: 'metal' },
        size,
        0,
      );
      const knellFull = measureCreatureGeometry(
        { speciesId: 'echo_knell', clan: 'echo', element: 'metal' },
        size,
        0,
      );
      const eaveSil = measureCreatureGeometry(
        { speciesId: 'echo_eave', clan: 'echo', element: 'metal', undiscovered: true },
        size,
        0,
      );
      const knellSil = measureCreatureGeometry(
        { speciesId: 'echo_knell', clan: 'echo', element: 'metal', undiscovered: true },
        size,
        0,
      );

      // Must NOT share identical primitive families or structural signatures
      expect(eaveFull.structuralSignature).not.toBe(knellFull.structuralSignature);
      expect(eaveSil.structuralSignature).not.toBe(knellSil.structuralSignature);
      expect(eaveSil.primitiveFamily).not.toBe(knellSil.primitiveFamily);

      // Must have distinct macro proportional profiles (not two identical 1.000 circles!)
      const arDiff = Math.abs(eaveSil.aspectRatio - knellSil.aspectRatio);
      expect(
        arDiff,
        `echo_eave (ar=${eaveSil.aspectRatio.toFixed(3)}) vs echo_knell (ar=${knellSil.aspectRatio.toFixed(3)}) at ${size}px must diverge in outer silhouette aspect ratio`,
      ).toBeGreaterThanOrEqual(0.12);

      // Must diverge measurably across their 8-sector outer radial silhouette envelopes
      const radialDiff = radialProfileDistance(eaveSil.radialSectors, knellSil.radialSectors);
      expect(
        radialDiff,
        `echo_eave vs echo_knell 8-sector radial silhouette distance (${radialDiff.toFixed(3)}) at ${size}px is too small`,
      ).toBeGreaterThanOrEqual(0.08);
    }
  });

  it('produces pairwise-unique structural Canvas2D signatures within EVERY clan in both full and pure-silhouette (undiscovered) modes even with fixed element', () => {
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(48);

    let totalClanSpecies = 0;
    for (const clan of CLANS) {
      const speciesList = CONTENT_PACK.species.filter((sp) => sp.clan === clan);
      expect(speciesList.length).toBeGreaterThanOrEqual(12);
      totalClanSpecies += speciesList.length;

      for (const size of [64, 96, 120]) {
        const fullSigs = new Map<string, string[]>();
        const silSigs = new Map<string, string[]>();

        for (const sp of speciesList) {
          // Hold element fixed to 'metal' so element color/emblem cannot disguise identical silhouettes
          const fullM = measureCreatureGeometry(
            { speciesId: sp.id, clan, element: 'metal' },
            size,
            0,
          );
          const silM = measureCreatureGeometry(
            { speciesId: sp.id, clan, element: 'metal', undiscovered: true },
            size,
            0,
          );

          fullSigs.set(fullM.structuralSignature, [
            ...(fullSigs.get(fullM.structuralSignature) ?? []),
            sp.id,
          ]);
          silSigs.set(silM.structuralSignature, [
            ...(silSigs.get(silM.structuralSignature) ?? []),
            sp.id,
          ]);
        }

        const fullCollisions = [...fullSigs.values()].filter((ids) => ids.length > 1);
        const silCollisions = [...silSigs.values()].filter((ids) => ids.length > 1);
        expect(
          fullCollisions,
          `${clan} at ${size}px has full structural signature collisions`,
        ).toEqual([]);
        expect(
          silCollisions,
          `${clan} at ${size}px has undiscovered silhouette signature collisions`,
        ).toEqual([]);
        expect(fullSigs.size).toBe(speciesList.length);
        expect(silSigs.size).toBe(speciesList.length);
      }
    }
    expect(totalClanSpecies).toBe(CONTENT_PACK.species.length);
  });

  it('widens macro sub-silhouette variety (outer primitive families, aspect-ratio spread, and radial envelope divergence) across all 4 clans', () => {
    for (const clan of CLANS) {
      const speciesList = CONTENT_PACK.species.filter((sp) => sp.clan === clan);
      const silMeasurements = speciesList.map((sp) =>
        measureCreatureGeometry(
          { speciesId: sp.id, clan, element: 'metal', undiscovered: true },
          96,
          0,
        ),
      );

      // Multiple distinct outer silhouette primitive families (not all sharing one hull template!)
      const families = new Set(silMeasurements.map((m) => m.primitiveFamily));
      expect(
        families.size,
        `${clan} must exhibit >= 6 distinct silhouette primitive families across its 12 species`,
      ).toBeGreaterThanOrEqual(6);

      // Distinct outer aspect-ratio spread across sub-forms within each clan
      const ars = silMeasurements.map((m) => m.aspectRatio);
      const arSpread = Math.max(...ars) - Math.min(...ars);
      expect(
        arSpread,
        `${clan} silhouette aspect-ratio spread (${arSpread.toFixed(3)}) is too narrow`,
      ).toBeGreaterThanOrEqual(0.14);

      // Mean pairwise 8-sector radial silhouette divergence across all 66 same-clan pairs
      let pairDistSum = 0;
      let pairCount = 0;
      for (let i = 0; i < silMeasurements.length; i += 1) {
        for (let j = i + 1; j < silMeasurements.length; j += 1) {
          pairDistSum += radialProfileDistance(
            silMeasurements[i]!.radialSectors,
            silMeasurements[j]!.radialSectors,
          );
          pairCount += 1;
        }
      }
      const meanRadialDist = pairDistSum / pairCount;
      expect(
        meanRadialDist,
        `${clan} mean pairwise 8-sector radial silhouette distance (${meanRadialDist.toFixed(3)}) is too low`,
      ).toBeGreaterThanOrEqual(0.055);
    }
  });

  it('preserves all 48-species Canvas2D invariants, bounds, macro-clan hallmarks, and echo flash arc coverage at 32/64/96/120', () => {
    for (const sp of CONTENT_PACK.species) {
      for (const size of [32, 64, 96, 120]) {
        for (const variant of [
          { undiscovered: false, isBoss: false, hitFlash: 0, facing: 'right' as const },
          { undiscovered: true, isBoss: false, hitFlash: 0, facing: 'left' as const },
          { undiscovered: false, isBoss: true, hitFlash: 0.85, facing: 'left' as const },
        ]) {
          const m = measureCreatureGeometry(
            {
              speciesId: sp.id,
              clan: sp.clan,
              element: sp.element,
              ...variant,
            },
            size,
            0.75,
          );

          expect(m.saveDepth, `${sp.id} @${size}px unbalanced save/restore`).toBe(0);
          expect(m.minSaveDepth, `${sp.id} @${size}px underflowed save/restore`).toBe(0);
          expect(m.nonFiniteCalls, `${sp.id} @${size}px non-finite Canvas2D args`).toEqual([]);
          expect(m.domainViolations, `${sp.id} @${size}px Canvas2D domain violations`).toEqual([]);
          expect(m.pureWhiteDetected, `${sp.id} @${size}px pure #FFFFFF forbidden`).toBe(false);
          expect(m.shadowBlurUsed, `${sp.id} @${size}px shadowBlur forbidden`).toBe(false);

          // Stay comfortably within sprite frame (no out-of-box clipping)
          const halfBox = size * 0.54;
          const cx = size / 2;
          const cy = size / 2;
          expect(m.minX, `${sp.id} @${size}px clipped left`).toBeGreaterThanOrEqual(cx - halfBox);
          expect(m.maxX, `${sp.id} @${size}px clipped right`).toBeLessThanOrEqual(cx + halfBox);
          expect(m.minY, `${sp.id} @${size}px clipped top`).toBeGreaterThanOrEqual(cy - halfBox);
          expect(m.maxY, `${sp.id} @${size}px clipped bottom`).toBeLessThanOrEqual(cy + halfBox);
        }

        // Echo macro-identity check: circular lunar chime & wave arcs preserved across all 12 echo species
        if (sp.clan === 'echo') {
          const base = measureCreatureGeometry(
            { speciesId: sp.id, clan: 'echo', element: sp.element },
            size,
            0.5,
          );
          const flashed = measureCreatureGeometry(
            { speciesId: sp.id, clan: 'echo', element: sp.element, hitFlash: 0.8 },
            size,
            0.5,
          );
          expect(base.opCounts.arc, `${sp.id} @${size}px must preserve lunar chime arcs`).toBeGreaterThanOrEqual(3);
          expect(
            flashed.opCounts.arc,
            `${sp.id} @${size}px vector flash must cover lunar ring & wave arcs`,
          ).toBeGreaterThanOrEqual(base.opCounts.arc + 2);
        }
      }
    }

    // All 4 clans remain unmistakably distinct even at 32x32 with shared seed
    const tinyClanSigs = new Set<string>();
    for (const clan of CLANS) {
      const m = measureCreatureGeometry(
        { speciesId: 'macro_clan_32_check', clan, element: 'metal' },
        32,
        0,
      );
      tinyClanSigs.add(m.structuralSignature);
    }
    expect(tinyClanSigs.size).toBe(4);
  });

  it('keeps gradient caching stable across animated frames for all 4 clans and enforces clean source hygiene', () => {
    disposeCreatureCaches();
    let gradCount = 0;
    const sharedCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save() {},
      restore() {},
      translate() {},
      scale() {},
      rotate() {},
      setLineDash() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      fill() {},
      stroke() {},
      createLinearGradient() {
        gradCount += 1;
        return { addColorStop() {} };
      },
      createRadialGradient() {
        gradCount += 1;
        return { addColorStop() {} };
      },
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    } as unknown as CanvasRenderingContext2D;

    const reps: readonly CreatureRenderSpec[] = [
      { speciesId: 'corrode_moss', clan: 'corrode', element: 'wood' },
      { speciesId: 'seal_stele', clan: 'seal', element: 'earth' },
      { speciesId: 'echo_eave', clan: 'echo', element: 'metal' },
      { speciesId: 'echo_knell', clan: 'echo', element: 'metal' },
      { speciesId: 'ember_candle', clan: 'ember', element: 'fire' },
    ];

    for (const sp of reps) {
      drawCreature(sharedCtx, sp, 64, 64, 128, 0);
    }
    const afterFrame0 = gradCount;
    expect(afterFrame0).toBeGreaterThan(0);

    for (let f = 1; f <= 8; f += 1) {
      for (const sp of reps) {
        drawCreature(sharedCtx, sp, 64, 64, 128, f * 0.17);
      }
    }
    expect(gradCount, 'Animated frames must reuse cached CanvasGradients with zero churn').toBe(
      afterFrame0,
    );
    disposeCreatureCaches();

    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/creatures.ts'), 'utf8');
    expect(src).not.toMatch(/Math\.random\s*\(/);
    expect(src).not.toMatch(/shadowBlur/);
    expect(src).not.toMatch(/#(?:fff|ffffff)\b/i);
    expect(src).not.toMatch(/setLineDash\s*\(\s*\[/);
  });
});
