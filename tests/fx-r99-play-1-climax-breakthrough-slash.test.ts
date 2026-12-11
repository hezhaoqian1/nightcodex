import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import { WARM_IVORY_GLOW } from '../src/render/vfxElements';
import type { BattleEventView } from '../src/ui/viewModel';

interface AffineMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface CanvasState {
  fillStyle: string;
  strokeStyle: string;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  blurRadius: number;
}

interface RecordedSeg {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldR: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly pathId: number;
  readonly style: string;
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly effectiveAlpha: number;
  readonly segs: readonly RecordedSeg[];
  readonly arcs: readonly RecordedArc[];
}

interface StageEffectMutable {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  sourceX: number;
  sourceY: number;
  angle: number;
  scale: number;
  color: string;
  secondaryColor: string;
  targetId: string | null;
  element?: ElementId | null;
  skillTier?: SkillVisualTier;
  isHeavy: boolean;
  isCrit?: boolean;
  isDetonate?: boolean;
  isDisadvantage?: boolean;
  isBackRow?: boolean;
  suppressCoreFlare?: boolean;
}

interface DirectorInternals {
  stageEffects: StageEffectMutable[];
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function isolateStrikeArcs(dir: BattleVfxDirector): StageEffectMutable[] {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === 'strike_arc');
  return internals.stageEffects;
}

function parseRgb(style: string): readonly [number, number, number] | null {
  const s = style.trim().toLowerCase();
  if (s.startsWith('#') && s.length === 7) {
    return [
      Number.parseInt(s.slice(1, 3), 16),
      Number.parseInt(s.slice(3, 5), 16),
      Number.parseInt(s.slice(5, 7), 16),
    ];
  }
  const m = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/.exec(s);
  if (m) {
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  return null;
}

function parseAlpha(style: string): number {
  const m = /^rgba\(\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*([0-9.]+)\s*\)$/.exec(
    style.trim().toLowerCase(),
  );
  return m ? Number(m[1]) : 1;
}

function isHexStyle(style: string, hex: string): boolean {
  const a = parseRgb(style);
  const b = parseRgb(hex);
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function createRecorder() {
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const allSegs: RecordedSeg[] = [];
  const allArcs: RecordedArc[] = [];
  const curveOps: string[] = [];
  const nonFiniteCalls: string[] = [];
  const blurWrites: number[] = [];
  const invalidLineWidths: number[] = [];

  let depth = 0;
  let minDepth = 0;
  let pathId = 0;
  let curX = 0;
  let curY = 0;
  let hasCur = false;
  let curSegs: RecordedSeg[] = [];
  let curArcs: RecordedArc[] = [];

  let m: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    blurRadius: 0,
  };
  const stack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: m.a * x + m.c * y + m.e,
    y: m.b * x + m.d * y + m.f,
  });

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) {
        nonFiniteCalls.push(`${label}[${i}]=${String(vals[i])}`);
      }
    }
  };

  const ctx = {
    get fillStyle(): string {
      return state.fillStyle;
    },
    set fillStyle(v: unknown) {
      state.fillStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get strokeStyle(): string {
      return state.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      state.strokeStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      state.globalAlpha = v;
    },
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (!Number.isFinite(v) || v <= 0) {
        invalidLineWidths.push(v);
      }
      state.lineWidth = v;
    },
    get lineCap(): string {
      return state.lineCap;
    },
    set lineCap(v: string) {
      state.lineCap = v;
    },
    get lineJoin(): string {
      return state.lineJoin;
    },
    set lineJoin(v: string) {
      state.lineJoin = v;
    },
    font: '14px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    miterLimit: 10,
    globalCompositeOperation: 'source-over',
    save(): void {
      depth += 1;
      stack.push({ state: { ...state }, mat: { ...m } });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        state = prev.state;
        m = prev.mat;
      }
    },
    translate(tx: number, ty: number): void {
      checkFinite('translate', [tx, ty]);
      m = { ...m, e: m.a * tx + m.c * ty + m.e, f: m.b * tx + m.d * ty + m.f };
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      m = { ...m, a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy };
    },
    rotate(ang: number): void {
      checkFinite('rotate', [ang]);
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      m = {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: m.c * cos - m.a * sin,
        d: m.d * cos - m.b * sin,
        e: m.e,
        f: m.f,
      };
    },
    beginPath(): void {
      pathId += 1;
      curSegs = [];
      curArcs = [];
      hasCur = false;
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      const p = toWorld(x, y);
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const p = toWorld(x, y);
      if (hasCur) {
        const seg: RecordedSeg = { x0: curX, y0: curY, x1: p.x, y1: p.y };
        curSegs.push(seg);
        allSegs.push(seg);
      }
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      curveOps.push('quadraticCurveTo');
      const p = toWorld(x, y);
      if (hasCur) {
        const seg: RecordedSeg = { x0: curX, y0: curY, x1: p.x, y1: p.y };
        curSegs.push(seg);
        allSegs.push(seg);
      }
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    bezierCurveTo(
      c1x: number,
      c1y: number,
      c2x: number,
      c2y: number,
      x: number,
      y: number,
    ): void {
      checkFinite('bezierCurveTo', [c1x, c1y, c2x, c2y, x, y]);
      curveOps.push('bezierCurveTo');
      const p = toWorld(x, y);
      if (hasCur) {
        const seg: RecordedSeg = { x0: curX, y0: curY, x1: p.x, y1: p.y };
        curSegs.push(seg);
        allSegs.push(seg);
      }
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      const c = toWorld(x, y);
      const sf = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      const rec: RecordedArc = { worldX: c.x, worldY: c.y, worldR: r * sf };
      curArcs.push(rec);
      allArcs.push(rec);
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
      curveOps.push('ellipse');
    },
    stroke(): void {
      const rec: RecordedPaint = {
        op: 'stroke',
        pathId,
        style: state.strokeStyle,
        lineWidth: state.lineWidth,
        lineCap: state.lineCap,
        effectiveAlpha: state.globalAlpha * parseAlpha(state.strokeStyle),
        segs: curSegs.slice(),
        arcs: curArcs.slice(),
      };
      paints.push(rec);
      strokes.push(rec);
    },
    fill(): void {
      const rec: RecordedPaint = {
        op: 'fill',
        pathId,
        style: state.fillStyle,
        lineWidth: state.lineWidth,
        lineCap: state.lineCap,
        effectiveAlpha: state.globalAlpha * parseAlpha(state.fillStyle),
        segs: curSegs.slice(),
        arcs: curArcs.slice(),
      };
      paints.push(rec);
      fills.push(rec);
    },
    rect(): void {},
    clip(): void {},
    setLineDash(): void {},
    clearRect(): void {},
    fillRect(): void {},
    strokeRect(): void {},
    drawImage(): void {},
    fillText(): void {},
    strokeText(): void {},
    measureText: (t: string) => ({ width: t.length * 10 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  } as unknown as CanvasRenderingContext2D;

  const blurProp = `${'shadow'}${'Blur'}`;
  Object.defineProperty(ctx, blurProp, {
    get(): number {
      return state.blurRadius;
    },
    set(v: number) {
      checkFinite(blurProp, [v]);
      state.blurRadius = v;
      if (v > 0) blurWrites.push(v);
    },
  });

  return {
    ctx,
    paints,
    fills,
    strokes,
    allSegs,
    allArcs,
    curveOps,
    nonFiniteCalls,
    blurWrites,
    invalidLineWidths,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

type Recorder = ReturnType<typeof createRecorder>;

function assertCleanCanvas(rec: Recorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save stack underflow`).toBe(0);
  expect(rec.nonFiniteCalls, `${label}: zero non-finite canvas args`).toEqual([]);
  expect(rec.blurWrites, `${label}: zero blur glow writes`).toEqual([]);
  expect(rec.invalidLineWidths, `${label}: strictly positive finite lineWidth`).toEqual([]);
  for (const p of rec.paints) {
    expect(isHexStyle(p.style, '#FFFFFF'), `${label}: zero pure white`).toBe(false);
    expect(isHexStyle(p.style, '#000000'), `${label}: zero pure black`).toBe(false);
  }
}

function collectBounds(rec: Recorder): {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
} {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const s of rec.allSegs) {
    if (s.x0 < minX) minX = s.x0;
    if (s.x1 < minX) minX = s.x1;
    if (s.x0 > maxX) maxX = s.x0;
    if (s.x1 > maxX) maxX = s.x1;
    if (s.y0 < minY) minY = s.y0;
    if (s.y1 < minY) minY = s.y1;
    if (s.y0 > maxY) maxY = s.y0;
    if (s.y1 > maxY) maxY = s.y1;
  }
  for (const a of rec.allArcs) {
    if (a.worldX - a.worldR < minX) minX = a.worldX - a.worldR;
    if (a.worldX + a.worldR > maxX) maxX = a.worldX + a.worldR;
    if (a.worldY - a.worldR < minY) minY = a.worldY - a.worldR;
    if (a.worldY + a.worldR > maxY) maxY = a.worldY + a.worldR;
  }
  return { minX, maxX, minY, maxY };
}

function makeHitEvent(
  id: string,
  overrides: Partial<BattleEventView> = {},
): BattleEventView {
  return {
    id,
    kind: 'hit',
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 56,
    effectiveness: 'advantage',
    label: '56 克▲',
    ...overrides,
  };
}

function triggerIsolatedStrike(opts: {
  readonly id: string;
  readonly eventOverrides?: Partial<BattleEventView>;
  readonly reducedMotion?: boolean;
  readonly reducedStimulus?: boolean;
  readonly sourcePos: Point2D;
  readonly targetPos: Point2D;
  readonly element?: ElementId;
  readonly skillTier?: SkillVisualTier;
  readonly isDetonate?: boolean;
  readonly multiHitIndex?: number;
  readonly multiHitTotal?: number;
}): { readonly dir: BattleVfxDirector; readonly fx: StageEffectMutable } {
  const dir = new BattleVfxDirector({
    reducedMotion: opts.reducedMotion ?? false,
    reducedStimulus: opts.reducedStimulus ?? false,
    maxParticles: 0,
  });
  dir.trigger(makeHitEvent(opts.id, opts.eventOverrides), {
    sourcePos: opts.sourcePos,
    targetPos: opts.targetPos,
    element: opts.element,
    skillTier: opts.skillTier,
    isDetonate: opts.isDetonate,
    multiHitIndex: opts.multiHitIndex,
    multiHitTotal: opts.multiHitTotal,
  });
  const strikes = isolateStrikeArcs(dir);
  expect(strikes, `${opts.id}: expected 1 isolated strike_arc`).toHaveLength(1);
  return { dir, fx: strikes[0]! };
}

describe('[R99-Play-1] Climax Breakthrough Slash on Live Combat Advantage Heavy & Ultimate/Detonate Hits', () => {
  it('triggers asymmetric 3-layer breakthrough slash + shorter cross fracture + 2 outward sparks on real-combat advantage heavy, ultimate, and detonate hits across front/back rows, both directions, and all elements (with 0 curves/arcs on metal)', () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly effectiveness: 'advantage' | 'neutral';
      readonly sourcePos: Point2D;
      readonly targetPos: Point2D;
      readonly element?: ElementId;
      readonly skillTier?: SkillVisualTier;
      readonly isDetonate?: boolean;
      readonly expectedDirSign: 1 | -1;
      readonly isBackRow: boolean;
    }> = [
      {
        label: 'front fire advantage heavy (left -> right)',
        effectiveness: 'advantage',
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        expectedDirSign: 1,
        isBackRow: false,
      },
      {
        label: 'front metal advantage heavy (left -> right, 0 curves/arcs)',
        effectiveness: 'advantage',
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'heavy',
        expectedDirSign: 1,
        isBackRow: false,
      },
      {
        label: 'front untyped advantage default-tier reversed (right -> left)',
        effectiveness: 'advantage',
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        expectedDirSign: -1,
        isBackRow: false,
      },
      {
        label: 'front earth neutral ultimate (left -> right)',
        effectiveness: 'neutral',
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'earth',
        skillTier: 'ultimate',
        expectedDirSign: 1,
        isBackRow: false,
      },
      {
        label: 'front water detonate finisher (left -> right)',
        effectiveness: 'neutral',
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        isDetonate: true,
        expectedDirSign: 1,
        isBackRow: false,
      },
      {
        label: 'front metal neutral ultimate (left -> right, 0 curves/arcs)',
        effectiveness: 'neutral',
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'ultimate',
        expectedDirSign: 1,
        isBackRow: false,
      },
      {
        label: 'back-row wood advantage heavy (left -> right)',
        effectiveness: 'advantage',
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'wood',
        skillTier: 'heavy',
        expectedDirSign: 1,
        isBackRow: true,
      },
      {
        label: 'back-row fire neutral ultimate reversed (right -> left)',
        effectiveness: 'neutral',
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        element: 'fire',
        skillTier: 'ultimate',
        expectedDirSign: -1,
        isBackRow: true,
      },
    ];

    for (const sc of cases) {
      const { dir, fx } = triggerIsolatedStrike({
        id: `r99_climax_${sc.label}`,
        eventOverrides: { kind: 'hit', effectiveness: sc.effectiveness },
        sourcePos: sc.sourcePos,
        targetPos: sc.targetPos,
        element: sc.element,
        skillTier: sc.skillTier,
        isDetonate: sc.isDetonate,
      });
      fx.ageMs = fx.durationMs * 0.15;
      fx.sourceX = Number.NaN;

      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, sc.label);

      // Metal zero-curve & zero-arc redline
      if (sc.element === 'metal') {
        expect(rec.allArcs, `${sc.label}: metal emits 0 arcs`).toHaveLength(0);
        expect(rec.curveOps, `${sc.label}: metal emits 0 curve/ellipse ops`).toHaveLength(0);
      }

      const outerRefR = sc.isBackRow ? 44 : 68;
      const localStrokes = rec.strokes.filter(
        (st) =>
          st.segs.length > 0 &&
          st.segs.every(
            (g) =>
              Math.abs(g.x0 - sc.targetPos.x) <= 140 && Math.abs(g.x1 - sc.targetPos.x) <= 140,
          ),
      );
      expect(localStrokes.length, `${sc.label}: local strokes must exist`).toBeGreaterThan(0);

      // 1. Asymmetric piercing breakthrough beyond outer impact ring along dirSign
      let maxExitDx = 0;
      let maxEntryDx = 0;
      for (const st of localStrokes) {
        for (const g of st.segs) {
          for (const px of [g.x0, g.x1]) {
            const signedDx = (px - sc.targetPos.x) * sc.expectedDirSign;
            if (signedDx > maxExitDx) maxExitDx = signedDx;
            if (-signedDx > maxEntryDx) maxEntryDx = -signedDx;
          }
        }
      }
      expect(
        maxExitDx,
        `${sc.label}: climax exit (${maxExitDx.toFixed(1)}px) must pierce past local ring (${outerRefR}px)`,
      ).toBeGreaterThan(outerRefR * (sc.isBackRow ? 1.08 : 1.38));
      expect(
        maxExitDx,
        `${sc.label}: exit (${maxExitDx.toFixed(1)}px) must exceed entry (${maxEntryDx.toFixed(1)}px) asymmetrically`,
      ).toBeGreaterThan(maxEntryDx * 1.18);

      // 2. 3-layer main piercing slash: inkDeep backing -> amberBright main blade -> restrained WARM_IVORY_GLOW core
      const minMainSpan = sc.isBackRow ? 72 : 145;
      const mainInkStroke = localStrokes.find(
        (st) =>
          st.segs.length === 1 &&
          isHexStyle(st.style, PALETTE.inkDeep) &&
          st.segs[0] !== undefined &&
          Math.abs(st.segs[0].x1 - st.segs[0].x0) >= minMainSpan,
      );
      expect(mainInkStroke, `${sc.label}: must emit PALETTE.inkDeep main piercing backing`).toBeDefined();

      const mainAmberStroke = localStrokes.find(
        (st) =>
          st.segs.length === 1 &&
          isHexStyle(st.style, PALETTE.amberBright) &&
          st.lineWidth < mainInkStroke!.lineWidth &&
          st.segs[0] !== undefined &&
          Math.abs(st.segs[0].x1 - st.segs[0].x0) >= minMainSpan,
      );
      expect(
        mainAmberStroke,
        `${sc.label}: must emit PALETTE.amberBright main blade narrower than inkDeep`,
      ).toBeDefined();

      const mainIvoryCore = localStrokes.find(
        (st) =>
          st.segs.length === 1 &&
          isHexStyle(st.style, WARM_IVORY_GLOW) &&
          st.lineWidth < mainAmberStroke!.lineWidth &&
          st.segs[0] !== undefined &&
          Math.abs(st.segs[0].x1 - st.segs[0].x0) >= minMainSpan * 0.72,
      );
      expect(
        mainIvoryCore,
        `${sc.label}: must emit restrained thin WARM_IVORY_GLOW core on main blade`,
      ).toBeDefined();

      // 3. Counter-diagonal secondary fracture short slash (secondaryColor)
      const crossSecondary = localStrokes.find(
        (st) =>
          st.segs.length === 1 &&
          isHexStyle(st.style, fx.secondaryColor) &&
          st.segs[0] !== undefined &&
          (st.segs[0].x0 - sc.targetPos.x) * (st.segs[0].x1 - sc.targetPos.x) < 0 &&
          (st.segs[0].y0 - sc.targetPos.y) * (st.segs[0].y1 - sc.targetPos.y) < 0 &&
          Math.abs(st.segs[0].x1 - st.segs[0].x0) >= (sc.isBackRow ? 42 : 85),
      );
      expect(
        crossSecondary,
        `${sc.label}: must emit counter-diagonal secondaryColor fracture slash`,
      ).toBeDefined();

      // 4. Strictly 2 outward back-side spark trails (inkDeep batch of 2 + amberBright batch of 2; never 3 like crit)
      const sparkInkBatch = localStrokes.find(
        (st) =>
          st.segs.length === 2 &&
          isHexStyle(st.style, PALETTE.inkDeep) &&
          st.segs.every((g) => (g.x0 - sc.targetPos.x) * sc.expectedDirSign > outerRefR * 0.72),
      );
      expect(
        sparkInkBatch,
        `${sc.label}: must emit strictly 2 outward back-side spark trails backed by PALETTE.inkDeep`,
      ).toBeDefined();

      const threeSparkBatch = localStrokes.find(
        (st) =>
          st.segs.length === 3 &&
          isHexStyle(st.style, PALETTE.inkDeep) &&
          st.segs.every((g) => (g.x0 - sc.targetPos.x) * sc.expectedDirSign > outerRefR * 0.72),
      );
      expect(
        threeSparkBatch,
        `${sc.label}: climax tier must NOT emit crit-exclusive 3-spark batch`,
      ).toBeUndefined();

      for (const g of sparkInkBatch!.segs) {
        const rEnd = Math.hypot(g.x1 - sc.targetPos.x, g.y1 - sc.targetPos.y);
        expect(rEnd, `${sc.label}: climax spark pierces past outer ring`).toBeGreaterThan(
          outerRefR * 1.18,
        );
        expect(rEnd, `${sc.label}: climax spark stays bounded below crit reach`).toBeLessThan(
          outerRefR * 1.52,
        );
      }

      const amberSparkBatch = localStrokes.find(
        (st) =>
          st.segs.length === 2 &&
          isHexStyle(st.style, PALETTE.amberBright) &&
          st.segs.every((g) => (g.x0 - sc.targetPos.x) * sc.expectedDirSign > outerRefR * 0.72),
      );
      expect(
        amberSparkBatch,
        `${sc.label}: must emit 2-spark PALETTE.amberBright highlight batch`,
      ).toBeDefined();
    }
  });

  it('strictly preserves visual hierarchy: climax tier < crit full tier in main slash reach, line widths, ivory core restraint, cross span, and spark count/reach', () => {
    const pairs = [
      {
        label: 'front untyped adv heavy vs crit',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        climaxOverrides: { kind: 'hit' as const, effectiveness: 'advantage' as const },
        skillTier: 'heavy' as const,
        isBackRow: false,
      },
      {
        label: 'front untyped neutral ultimate vs crit',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        climaxOverrides: { kind: 'hit' as const, effectiveness: 'neutral' as const },
        skillTier: 'ultimate' as const,
        isBackRow: false,
      },
      {
        label: 'back untyped adv heavy vs crit',
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        climaxOverrides: { kind: 'hit' as const, effectiveness: 'advantage' as const },
        skillTier: 'heavy' as const,
        isBackRow: true,
      },
    ] as const;

    for (const p of pairs) {
      const climax = triggerIsolatedStrike({
        id: `r99_hier_climax_${p.label}`,
        eventOverrides: p.climaxOverrides,
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: p.targetPos,
        skillTier: p.skillTier,
      });
      const crit = triggerIsolatedStrike({
        id: `r99_hier_crit_${p.label}`,
        eventOverrides: { kind: 'crit', effectiveness: 'advantage' },
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: p.targetPos,
        skillTier: p.skillTier,
      });

      climax.fx.ageMs = climax.fx.durationMs * 0.15;
      crit.fx.ageMs = crit.fx.durationMs * 0.15;
      climax.fx.sourceX = Number.NaN;
      crit.fx.sourceX = Number.NaN;

      const cRec = createRecorder();
      const kRec = createRecorder();
      climax.dir.draw(cRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      crit.dir.draw(kRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(cRec, `climax ${p.label}`);
      assertCleanCanvas(kRec, `crit ${p.label}`);

      const findMainByColor = (rec: Recorder, hex: string) => {
        const candidates = rec.strokes.filter(
          (st) => st.segs.length === 1 && isHexStyle(st.style, hex),
        );
        return candidates.reduce<RecordedPaint | undefined>((best, cur) => {
          const curSpan = Math.abs(cur.segs[0]!.x1 - cur.segs[0]!.x0);
          const bestSpan = best ? Math.abs(best.segs[0]!.x1 - best.segs[0]!.x0) : -1;
          return curSpan > bestSpan ? cur : best;
        }, undefined);
      };

      const cInk = findMainByColor(cRec, PALETTE.inkDeep)!;
      const kInk = findMainByColor(kRec, PALETTE.inkDeep)!;
      const cAmber = findMainByColor(cRec, PALETTE.amberBright)!;
      const kAmber = findMainByColor(kRec, PALETTE.amberBright)!;
      const cIvory = findMainByColor(cRec, WARM_IVORY_GLOW)!;
      const kIvory = findMainByColor(kRec, WARM_IVORY_GLOW)!;

      expect(cInk).toBeDefined();
      expect(kInk).toBeDefined();
      expect(cAmber).toBeDefined();
      expect(kAmber).toBeDefined();
      expect(cIvory).toBeDefined();
      expect(kIvory).toBeDefined();

      const cExit = Math.max(cInk.segs[0]!.x0, cInk.segs[0]!.x1) - p.targetPos.x;
      const kExit = Math.max(kInk.segs[0]!.x0, kInk.segs[0]!.x1) - p.targetPos.x;
      expect(cExit, `${p.label}: climax exit < crit exit`).toBeLessThan(kExit * 0.88);
      expect(cExit, `${p.label}: climax exit stays punchy >= 0.72x crit`).toBeGreaterThan(
        kExit * 0.72,
      );

      expect(cInk.lineWidth, `${p.label}: climax ink width < crit ink width`).toBeLessThan(
        kInk.lineWidth * 0.88,
      );
      expect(cAmber.lineWidth, `${p.label}: climax amber width < crit amber width`).toBeLessThan(
        kAmber.lineWidth * 0.88,
      );
      expect(cIvory.lineWidth, `${p.label}: climax ivory width < crit ivory width`).toBeLessThan(
        kIvory.lineWidth,
      );
      expect(
        cIvory.effectiveAlpha,
        `${p.label}: climax ivory core alpha more restrained than crit`,
      ).toBeLessThan(kIvory.effectiveAlpha);

      // Spark count hierarchy: climax = 2 vs crit = 3, and climax max spark radius < crit max spark radius
      const cSparkInk = cRec.strokes.find(
        (st) => st.segs.length === 2 && isHexStyle(st.style, PALETTE.inkDeep),
      )!;
      const kSparkInk = kRec.strokes.find(
        (st) => st.segs.length === 3 && isHexStyle(st.style, PALETTE.inkDeep),
      )!;
      expect(cSparkInk, `${p.label}: climax emits 2 sparks`).toBeDefined();
      expect(kSparkInk, `${p.label}: crit emits 3 sparks`).toBeDefined();
      const maxSparkR = (st: RecordedPaint) =>
        Math.max(
          ...st.segs.map((g) => Math.hypot(g.x1 - p.targetPos.x, g.y1 - p.targetPos.y)),
        );
      expect(
        maxSparkR(cSparkInk),
        `${p.label}: climax spark reach < crit spark reach`,
      ).toBeLessThan(maxSparkR(kSparkInk));
    }
  });

  it('strictly refuses to trigger breakthrough slash on neutral light/heavy, advantage light, and ALL disadvantage hits (including resisted ultimate/detonate)', () => {
    const blockedCases: ReadonlyArray<{
      readonly label: string;
      readonly effectiveness: 'neutral' | 'advantage' | 'disadvantage';
      readonly element?: ElementId;
      readonly skillTier?: SkillVisualTier;
      readonly isDetonate?: boolean;
      readonly targetPos: Point2D;
      readonly maxAllowedR: number;
    }> = [
      {
        label: 'neutral light fire (front)',
        effectiveness: 'neutral',
        element: 'fire',
        skillTier: 'light',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        maxAllowedR: 72,
      },
      {
        label: 'neutral default untyped (front)',
        effectiveness: 'neutral',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        maxAllowedR: 72,
      },
      {
        label: 'neutral heavy fire (front)',
        effectiveness: 'neutral',
        element: 'fire',
        skillTier: 'heavy',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        maxAllowedR: 72,
      },
      {
        label: 'neutral heavy metal (front)',
        effectiveness: 'neutral',
        element: 'metal',
        skillTier: 'heavy',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        maxAllowedR: 72,
      },
      {
        label: 'advantage light fire (front)',
        effectiveness: 'advantage',
        element: 'fire',
        skillTier: 'light',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        maxAllowedR: 72,
      },
      {
        label: 'advantage light untyped (front)',
        effectiveness: 'advantage',
        skillTier: 'light',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        maxAllowedR: 72,
      },
      {
        label: 'disadvantage light untyped (front)',
        effectiveness: 'disadvantage',
        skillTier: 'light',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        maxAllowedR: 72,
      },
      {
        label: 'disadvantage heavy fire (front)',
        effectiveness: 'disadvantage',
        element: 'fire',
        skillTier: 'heavy',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        maxAllowedR: 72,
      },
      {
        label: 'disadvantage ultimate fire (front)',
        effectiveness: 'disadvantage',
        element: 'fire',
        skillTier: 'ultimate',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        maxAllowedR: 72,
      },
      {
        label: 'disadvantage detonate metal (front)',
        effectiveness: 'disadvantage',
        element: 'metal',
        isDetonate: true,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        maxAllowedR: 72,
      },
      {
        label: 'disadvantage ultimate untyped (back)',
        effectiveness: 'disadvantage',
        skillTier: 'ultimate',
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        maxAllowedR: 48,
      },
      {
        label: 'advantage light wood (back)',
        effectiveness: 'advantage',
        element: 'wood',
        skillTier: 'light',
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        maxAllowedR: 48,
      },
    ];

    for (const bc of blockedCases) {
      const { dir, fx } = triggerIsolatedStrike({
        id: `r99_blocked_${bc.label}`,
        eventOverrides: { kind: 'hit', effectiveness: bc.effectiveness },
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: bc.targetPos,
        element: bc.element,
        skillTier: bc.skillTier,
        isDetonate: bc.isDetonate,
      });
      fx.ageMs = fx.durationMs * 0.15;
      fx.sourceX = Number.NaN;

      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, bc.label);

      // No segment should break past local containment into breakthrough territory
      for (const g of rec.allSegs) {
        const d0 = Math.hypot(g.x0 - bc.targetPos.x, g.y0 - bc.targetPos.y);
        const d1 = Math.hypot(g.x1 - bc.targetPos.x, g.y1 - bc.targetPos.y);
        expect(
          Math.max(d0, d1),
          `${bc.label}: must NOT break past local radius ${bc.maxAllowedR}px`,
        ).toBeLessThanOrEqual(bc.maxAllowedR + 1e-3);
      }

      // Must NOT emit 2-segment back-side spark batch
      const sparkBatch = rec.strokes.find(
        (st) =>
          st.segs.length === 2 &&
          isHexStyle(st.style, PALETTE.inkDeep) &&
          st.segs.every((g) => g.x0 - bc.targetPos.x > bc.maxAllowedR * 0.6),
      );
      expect(sparkBatch, `${bc.label}: must NOT emit outward climax sparks`).toBeUndefined();
    }
  });

  it('adds strictly 0 ctx.fill() calls so comfortFills === fullFills holds 100% across advantage heavy, ultimate, and detonate hits', () => {
    const scenarios: ReadonlyArray<{
      readonly label: string;
      readonly effectiveness: 'advantage' | 'neutral';
      readonly element?: ElementId;
      readonly skillTier?: SkillVisualTier;
      readonly isDetonate?: boolean;
      readonly targetPos: Point2D;
    }> = [
      {
        label: 'untyped adv heavy front',
        effectiveness: 'advantage',
        skillTier: 'heavy',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      },
      {
        label: 'fire adv heavy front',
        effectiveness: 'advantage',
        element: 'fire',
        skillTier: 'heavy',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      },
      {
        label: 'metal neutral ultimate front',
        effectiveness: 'neutral',
        element: 'metal',
        skillTier: 'ultimate',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      },
      {
        label: 'water detonate back',
        effectiveness: 'neutral',
        element: 'water',
        isDetonate: true,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      },
      {
        label: 'earth adv ultimate front',
        effectiveness: 'advantage',
        element: 'earth',
        skillTier: 'ultimate',
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      },
      {
        label: 'wood adv heavy back',
        effectiveness: 'advantage',
        element: 'wood',
        skillTier: 'heavy',
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      },
    ];

    for (const sc of scenarios) {
      // 1. Full particle pool + stage effects world draw: comfortFills === fullFills
      const fullVfx = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      const comfortVfx = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      const ev = makeHitEvent(`r99_fill_${sc.label}`, {
        kind: 'hit',
        effectiveness: sc.effectiveness,
      });
      const triggerCtx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: sc.targetPos,
        element: sc.element,
        skillTier: sc.skillTier,
        isDetonate: sc.isDetonate,
      };
      fullVfx.trigger(ev, triggerCtx);
      comfortVfx.trigger(ev, triggerCtx);

      for (const dt of [0, 0.016, 0.05]) {
        if (dt > 0) {
          fullVfx.update(dt);
          comfortVfx.update(dt);
        }
        const fullRec = createRecorder();
        const comfortRec = createRecorder();
        fullVfx.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        comfortVfx.draw(comfortRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(fullRec, `full ${sc.label} dt=${dt}`);
        assertCleanCanvas(comfortRec, `comfort ${sc.label} dt=${dt}`);

        expect(fullRec.fills.length, `${sc.label} dt=${dt}: full mode emits fills`).toBeGreaterThan(
          0,
        );
        expect(
          comfortRec.fills.length,
          `${sc.label} dt=${dt}: comfortFills must equal fullFills`,
        ).toBe(fullRec.fills.length);
      }

      // 2. Isolated strike_arc across the entire snap window: full mode adds pure-stroke climax layers (+7 strokes) with IDENTICAL fills
      const fullIso = triggerIsolatedStrike({
        id: `r99_iso_full_${sc.label}`,
        eventOverrides: { kind: 'hit', effectiveness: sc.effectiveness },
        reducedStimulus: false,
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: sc.targetPos,
        element: sc.element,
        skillTier: sc.skillTier,
        isDetonate: sc.isDetonate,
      });
      const rsIso = triggerIsolatedStrike({
        id: `r99_iso_rs_${sc.label}`,
        eventOverrides: { kind: 'hit', effectiveness: sc.effectiveness },
        reducedStimulus: true,
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: sc.targetPos,
        element: sc.element,
        skillTier: sc.skillTier,
        isDetonate: sc.isDetonate,
      });
      for (const frac of [0, 0.15, 0.35, 0.52]) {
        fullIso.fx.ageMs = fullIso.fx.durationMs * frac;
        rsIso.fx.ageMs = rsIso.fx.durationMs * frac;

        const fRec = createRecorder();
        const rRec = createRecorder();
        fullIso.dir.draw(fRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        rsIso.dir.draw(rRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(fRec.fills.length, `${sc.label} t=${frac} isolated strike_arc: 0 new fills`).toBe(
          rRec.fills.length,
        );
        expect(
          fRec.strokes.length,
          `${sc.label} t=${frac} isolated strike_arc: full mode adds climax breakthrough strokes`,
        ).toBeGreaterThanOrEqual(rRec.strokes.length + 6);
      }
    }
  });

  it('strictly disables climax breakthrough and emits 0 #FFF6DF under reducedMotion, reducedStimulus (steady & live-toggle & toggle-back), <3Hz suppressCoreFlare, and multi-hit follow-ups', () => {
    const assertNoBreakthroughOrIvory = (
      rec: Recorder,
      anchor: Point2D,
      maxR: number,
      label: string,
    ) => {
      assertCleanCanvas(rec, label);
      expect(
        rec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
        `${label}: strictly 0 #FFF6DF`,
      ).toHaveLength(0);
      for (const g of rec.allSegs) {
        const d0 = Math.hypot(g.x0 - anchor.x, g.y0 - anchor.y);
        const d1 = Math.hypot(g.x1 - anchor.x, g.y1 - anchor.y);
        expect(
          Math.max(d0, d1),
          `${label}: no segment breaks past ${maxR}px`,
        ).toBeLessThanOrEqual(maxR + 1e-3);
      }
    };

    // 1. reducedMotion: true on untyped advantage heavy & neutral ultimate
    for (const mode of [
      { label: 'rm adv heavy', effectiveness: 'advantage' as const, skillTier: 'heavy' as const },
      { label: 'rm neutral ult', effectiveness: 'neutral' as const, skillTier: 'ultimate' as const },
    ]) {
      const rmIso = triggerIsolatedStrike({
        id: `r99_gate_${mode.label}`,
        eventOverrides: { kind: 'hit', effectiveness: mode.effectiveness },
        reducedMotion: true,
        reducedStimulus: false,
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        skillTier: mode.skillTier,
      });
      rmIso.fx.ageMs = rmIso.fx.durationMs * 0.15;
      rmIso.fx.sourceX = Number.NaN;
      const rmRec = createRecorder();
      rmIso.dir.draw(rmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(rmRec.fills, `${mode.label}: 0 fills in reducedMotion`).toHaveLength(0);
      assertNoBreakthroughOrIvory(rmRec, BATTLE_STAGE_SLOTS.foeFront, 46, mode.label);
    }

    // 2. steady-state reducedStimulus: true vs live setReducedStimulus(true) — 0 #FFF6DF, 0 breakthrough, 1:1 parity
    const rsSteady = triggerIsolatedStrike({
      id: 'r99_gate_rs_steady',
      eventOverrides: { kind: 'hit', effectiveness: 'advantage' },
      reducedMotion: false,
      reducedStimulus: true,
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      skillTier: 'heavy',
    });
    const rsLive = triggerIsolatedStrike({
      id: 'r99_gate_rs_live',
      eventOverrides: { kind: 'hit', effectiveness: 'advantage' },
      reducedMotion: false,
      reducedStimulus: false,
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      skillTier: 'heavy',
    });
    rsLive.dir.setReducedStimulus(true);

    rsSteady.fx.ageMs = rsSteady.fx.durationMs * 0.15;
    rsLive.fx.ageMs = rsLive.fx.durationMs * 0.15;
    rsSteady.fx.sourceX = Number.NaN;
    rsLive.fx.sourceX = Number.NaN;

    const steadyRec = createRecorder();
    const liveRec = createRecorder();
    rsSteady.dir.draw(steadyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rsLive.dir.draw(liveRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    assertNoBreakthroughOrIvory(steadyRec, BATTLE_STAGE_SLOTS.foeFront, 46, 'steady reducedStimulus');
    assertNoBreakthroughOrIvory(liveRec, BATTLE_STAGE_SLOTS.foeFront, 46, 'live reducedStimulus');
    expect(liveRec.paints, 'live vs steady reducedStimulus exact 1:1 paint parity').toEqual(
      steadyRec.paints,
    );

    // 3. Live toggle back (false -> true -> false) stays suppressed (0 breakthrough, 0 #FFF6DF)
    rsLive.dir.setReducedStimulus(false);
    const tbRec = createRecorder();
    rsLive.dir.draw(tbRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(tbRec.fills).toHaveLength(0);
    assertNoBreakthroughOrIvory(tbRec, BATTLE_STAGE_SLOTS.foeFront, 46, 'toggle-back suppressed climax');

    // 4. <3Hz governor suppressCoreFlare === true (Beat 0 -> +200ms Beat 1 climax hit)
    const govDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: false,
      maxParticles: 0,
    });
    govDir.trigger(makeHitEvent('r99_gate_gov_b0', { targetId: 'foe_1', effectiveness: 'advantage' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      skillTier: 'heavy',
    });
    govDir.update(0.2);
    govDir.trigger(makeHitEvent('r99_gate_gov_b1', { targetId: 'foe_2', effectiveness: 'neutral' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      skillTier: 'ultimate',
    });
    const govFx = getInternals(govDir).stageEffects.find(
      (fx) => fx.kind === 'strike_arc' && fx.targetId === 'foe_2',
    )!;
    expect(govFx).toBeDefined();
    expect(govFx.suppressCoreFlare).toBe(true);
    getInternals(govDir).stageEffects = [govFx];
    govFx.ageMs = govFx.durationMs * 0.15;
    govFx.sourceX = Number.NaN;

    const govRec = createRecorder();
    govDir.draw(govRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(govRec.fills).toHaveLength(0);
    assertNoBreakthroughOrIvory(
      govRec,
      BATTLE_STAGE_SLOTS.foeBackSlots[0],
      34,
      '<3Hz governor suppressed climax',
    );

    // 5. Multi-hit follow-up (multiHitIndex = 1) has suppressCoreFlare === true -> 0 breakthrough
    const followUp = triggerIsolatedStrike({
      id: 'r99_gate_multihit_followup',
      eventOverrides: { kind: 'hit', effectiveness: 'advantage' },
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      skillTier: 'heavy',
      multiHitIndex: 1,
      multiHitTotal: 2,
    });
    expect(followUp.fx.suppressCoreFlare).toBe(true);
    followUp.fx.ageMs = followUp.fx.durationMs * 0.15;
    followUp.fx.sourceX = Number.NaN;
    const fuRec = createRecorder();
    followUp.dir.draw(fuRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertNoBreakthroughOrIvory(
      fuRec,
      BATTLE_STAGE_SLOTS.foeFront,
      46,
      'multi-hit follow-up suppressed climax',
    );
  });

  it('strictly enforces front-row (minY > 219, maxY < 382) and back-row (minY > 288, maxY < 384) HUD clearances & viewport horizontal caps at scale = 1.0, 1.5, 3.0, plus edge/exception safety', () => {
    const clearanceCases = [
      {
        label: 'foeFront canonical (y=312)',
        pos: BATTLE_STAGE_SLOTS.foeFront,
        isBackRow: false,
        minY: 219,
        maxY: 382,
        maxAbsDy: 56,
        maxAbsDx: 108,
      },
      {
        label: 'foeFront spec anchor (y=300)',
        pos: { x: 780, y: 300 },
        isBackRow: false,
        minY: 219,
        maxY: 382,
        maxAbsDy: 56,
        maxAbsDx: 108,
      },
      {
        label: 'foeBack[0] canonical (y=334)',
        pos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        isBackRow: true,
        minY: 288,
        maxY: 384,
        maxAbsDy: 35,
        maxAbsDx: 68,
      },
      {
        label: 'foeBack[0] spec anchor (y=336)',
        pos: { x: 966, y: 336 },
        isBackRow: true,
        minY: 288,
        maxY: 384,
        maxAbsDy: 35,
        maxAbsDx: 68,
      },
      {
        label: 'foeBack[1] right-edge (x=1156,y=334)',
        pos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        isBackRow: true,
        minY: 288,
        maxY: 384,
        maxAbsDy: 35,
        maxAbsDx: 68,
      },
      {
        label: 'allyBack[1] canonical (x=256,y=318)',
        pos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        isBackRow: true,
        minY: 270,
        maxY: 370,
        maxAbsDy: 35,
        maxAbsDx: 68,
      },
    ] as const;

    for (const sc of clearanceCases) {
      for (const scale of [1.0, 1.5, 3.0] as const) {
        for (const frac of [0, 0.15, 0.35, 0.52] as const) {
          for (const angle of [0, Math.PI] as const) {
            const { dir, fx } = triggerIsolatedStrike({
              id: `r99_hud_${sc.label}_${scale}_${frac}_${angle}`,
              eventOverrides: { kind: 'hit', effectiveness: 'advantage' },
              sourcePos:
                angle === 0 ? BATTLE_STAGE_SLOTS.allyFront : BATTLE_STAGE_SLOTS.foeBackSlots[1],
              targetPos: sc.pos,
              skillTier: 'heavy',
            });
            fx.isBackRow = sc.isBackRow;
            fx.scale = scale;
            fx.angle = angle;
            fx.ageMs = fx.durationMs * frac;
            fx.sourceX = Number.NaN;

            const rec = createRecorder();
            dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
            assertCleanCanvas(rec, `${sc.label} scale=${scale} t=${frac} ang=${angle}`);

            const b = collectBounds(rec);
            expect(b.minY, `${sc.label} scale=${scale} t=${frac}: minY > ${sc.minY}`).toBeGreaterThan(
              sc.minY,
            );
            expect(b.maxY, `${sc.label} scale=${scale} t=${frac}: maxY < ${sc.maxY}`).toBeLessThan(
              sc.maxY,
            );
            expect(b.minX, `${sc.label} scale=${scale}: clears left viewport padding`).toBeGreaterThanOrEqual(
              VIEWPORT.safePadding,
            );
            expect(
              b.maxX,
              `${sc.label} scale=${scale}: clears right viewport padding`,
            ).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);

            for (const g of rec.allSegs) {
              const dy0 = Math.abs(g.y0 - sc.pos.y);
              const dy1 = Math.abs(g.y1 - sc.pos.y);
              const dx0 = Math.abs(g.x0 - sc.pos.x);
              const dx1 = Math.abs(g.x1 - sc.pos.x);
              expect(
                Math.max(dy0, dy1),
                `${sc.label} scale=${scale} t=${frac}: |dy| <= ${sc.maxAbsDy}`,
              ).toBeLessThanOrEqual(sc.maxAbsDy + 1e-4);
              expect(
                Math.max(dx0, dx1),
                `${sc.label} scale=${scale} t=${frac}: |dx| <= ${sc.maxAbsDx}`,
              ).toBeLessThanOrEqual(sc.maxAbsDx + 1e-4);
            }
          }
        }
      }
    }

    // Non-finite angle falls back safely to dirSign = +1 with 0 NaN
    for (const badAngle of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const { dir, fx } = triggerIsolatedStrike({
        id: `r99_edge_ang_${String(badAngle)}`,
        eventOverrides: { kind: 'hit', effectiveness: 'advantage' },
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
      });
      fx.angle = badAngle;
      fx.ageMs = fx.durationMs * 0.15;
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, `badAngle=${String(badAngle)}`);
      const b = collectBounds(rec);
      expect(b.maxX - BATTLE_STAGE_SLOTS.foeFront.x).toBeGreaterThan(80);
    }

    // Degenerate scale / ageMs / durationMs emit 0 NaN and keep save stack balanced
    for (const patch of [
      { scale: 0 },
      { scale: -1 },
      { scale: Number.NaN },
      { ageMs: Number.NaN },
      { durationMs: 0 },
    ]) {
      const { dir, fx } = triggerIsolatedStrike({
        id: `r99_edge_deg_${JSON.stringify(patch)}`,
        eventOverrides: { kind: 'hit', effectiveness: 'neutral' },
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'ultimate',
      });
      Object.assign(fx, patch);
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, `degenerate ${JSON.stringify(patch)}`);
    }

    // Smooth dissipation past snap window (t = 0.65) removes climax breakthrough cleanly
    const { dir, fx } = triggerIsolatedStrike({
      id: 'r99_edge_late_decay',
      eventOverrides: { kind: 'hit', effectiveness: 'advantage' },
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      skillTier: 'heavy',
    });
    fx.sourceX = Number.NaN;
    fx.ageMs = fx.durationMs * 0.65;
    const lateRec = createRecorder();
    dir.draw(lateRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(lateRec, 'late decay t=0.65');
    for (const g of lateRec.allSegs) {
      expect(
        Math.hypot(g.x0 - BATTLE_STAGE_SLOTS.foeFront.x, g.y0 - BATTLE_STAGE_SLOTS.foeFront.y),
      ).toBeLessThanOrEqual(46);
      expect(
        Math.hypot(g.x1 - BATTLE_STAGE_SLOTS.foeFront.x, g.y1 - BATTLE_STAGE_SLOTS.foeFront.y),
      ).toBeLessThanOrEqual(46);
    }

    // Hitstop peak frame t = 0 breaks past local ring immediately
    fx.ageMs = 0;
    const t0Rec = createRecorder();
    dir.draw(t0Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(t0Rec, 'hitstop peak t=0');
    const t0OuterR = Math.max(0, ...t0Rec.allArcs.map((a) => a.worldR));
    const t0Bounds = collectBounds(t0Rec);
    expect(t0Bounds.maxX - BATTLE_STAGE_SLOTS.foeFront.x).toBeGreaterThan(t0OuterR * 1.35);

    // Exception safety: throwing mid-stroke unwinds save/restore stack cleanly
    const throwRec = createRecorder();
    let strokeCalls = 0;
    const origStroke = throwRec.ctx.stroke.bind(throwRec.ctx);
    (throwRec.ctx as unknown as { stroke: () => void }).stroke = () => {
      strokeCalls += 1;
      if (strokeCalls === 6) {
        throw new Error('simulated climax stroke failure');
      }
      origStroke();
    };
    expect(() => dir.draw(throwRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).toThrow(
      'simulated climax stroke failure',
    );
    expect(throwRec.saveDepth(), 'save/restore stack balanced after stroke throw').toBe(0);
  });

  it('keeps src/render/vfx.ts free of blur-glow literal tokens that trip perf-r2b redlines', () => {
    const vfxSrc = readFileSync(resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    const forbiddenToken = `${'shadow'}${'Blur'}`;
    expect(vfxSrc, 'src/render/vfx.ts must not contain blur-glow literal').not.toContain(
      forbiddenToken,
    );
  });
});
