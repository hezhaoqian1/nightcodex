import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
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
  shadowBlur: number;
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
  angle: number;
  scale: number;
  color: string;
  secondaryColor: string;
  targetId: string | null;
  element?: ElementId | null;
  isCrit?: boolean;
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
  const nonFiniteCalls: string[] = [];
  const shadowBlurWrites: number[] = [];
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
    shadowBlur: 0,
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
    get shadowBlur(): number {
      return state.shadowBlur;
    },
    set shadowBlur(v: number) {
      checkFinite('shadowBlur', [v]);
      state.shadowBlur = v;
      if (v > 0) shadowBlurWrites.push(v);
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
    },
    stroke(): void {
      const rec: RecordedPaint = {
        op: 'stroke',
        pathId,
        style: state.strokeStyle,
        lineWidth: state.lineWidth,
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

  return {
    ctx,
    paints,
    fills,
    strokes,
    allSegs,
    allArcs,
    nonFiniteCalls,
    shadowBlurWrites,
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
  expect(rec.shadowBlurWrites, `${label}: zero shadowBlur writes`).toEqual([]);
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

function makeCritEvent(
  id: string,
  overrides: Partial<BattleEventView> = {},
): BattleEventView {
  return {
    id,
    kind: 'crit',
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 94,
    effectiveness: 'advantage',
    label: '94 暴击 克▲',
    ...overrides,
  };
}

function triggerIsolatedCritStrike(
  opts: {
    readonly reducedMotion?: boolean;
    readonly reducedStimulus?: boolean;
    readonly sourcePos: Point2D;
    readonly targetPos: Point2D;
    readonly element?: ElementId;
    readonly skillTier?: SkillVisualTier;
    readonly id: string;
  },
): { readonly dir: BattleVfxDirector; readonly fx: StageEffectMutable } {
  const dir = new BattleVfxDirector({
    reducedMotion: opts.reducedMotion ?? false,
    reducedStimulus: opts.reducedStimulus ?? false,
    maxParticles: 0,
  });
  dir.trigger(makeCritEvent(opts.id), {
    sourcePos: opts.sourcePos,
    targetPos: opts.targetPos,
    element: opts.element,
    skillTier: opts.skillTier,
  });
  const strikes = isolateStrikeArcs(dir);
  expect(strikes, `${opts.id}: expected 1 isolated strike_arc`).toHaveLength(1);
  return { dir, fx: strikes[0]! };
}

describe('[R29] Moment F — Crit Breakthrough Piercing Slash & Outward Back-Side Sparks', () => {
  it('breaks past the outer crit ring asymmetrically in full mode across front/back rows and both horizontal directions with 3-layer main slash, cross fracture, and 3 outward sparks', () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly sourcePos: Point2D;
      readonly targetPos: Point2D;
      readonly element?: ElementId;
      readonly skillTier?: SkillVisualTier;
      readonly expectedDirSign: 1 | -1;
      readonly isBackRow: boolean;
    }> = [
      {
        label: 'front fire heavy crit (left -> right)',
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        expectedDirSign: 1,
        isBackRow: false,
      },
      {
        label: 'front untyped crit (left -> right)',
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        expectedDirSign: 1,
        isBackRow: false,
      },
      {
        label: 'front fire crit reversed (right -> left)',
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'fire',
        skillTier: 'heavy',
        expectedDirSign: -1,
        isBackRow: false,
      },
      {
        label: 'back-row fire crit (left -> right)',
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'fire',
        skillTier: 'heavy',
        expectedDirSign: 1,
        isBackRow: true,
      },
      {
        label: 'back-row untyped crit reversed (right -> left)',
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        expectedDirSign: -1,
        isBackRow: true,
      },
    ];

    for (const sc of cases) {
      const { dir, fx } = triggerIsolatedCritStrike({
        id: `mf_dir_${sc.label}`,
        sourcePos: sc.sourcePos,
        targetPos: sc.targetPos,
        element: sc.element,
        skillTier: sc.skillTier,
      });

      // Evaluate at peak post-hitstop frame (t = 0.15)
      fx.ageMs = fx.durationMs * 0.15;
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, sc.label);

      const outerRingR = Math.max(0, ...rec.allArcs.map((a) => a.worldR));
      expect(outerRingR, `${sc.label}: outer crit ring must exist`).toBeGreaterThan(20);

      // Ignore the untyped telegraph line (anchored at sourcePos.x) when measuring local crit impact geometry
      const localStrokes = rec.strokes.filter(
        (st) =>
          st.segs.length > 0 &&
          st.segs.every((g) => Math.abs(g.x0 - sc.targetPos.x) <= 150 && Math.abs(g.x1 - sc.targetPos.x) <= 150),
      );
      expect(localStrokes.length, `${sc.label}: local stroke layers must exist`).toBeGreaterThan(0);

      // 1. Asymmetric horizontal breakthrough beyond outerRingR along incoming dirSign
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
        `${sc.label}: piercing exit (${maxExitDx.toFixed(1)}px) must dramatically break past outer ring (${outerRingR.toFixed(1)}px)`,
      ).toBeGreaterThan(outerRingR * 1.38);
      expect(
        maxExitDx,
        `${sc.label}: exit reach (${maxExitDx.toFixed(1)}px) must exceed entry reach (${maxEntryDx.toFixed(1)}px) asymmetrically`,
      ).toBeGreaterThan(maxEntryDx * 1.18);

      // 2. Three-layer stacked main piercing slash: inkDeep backing -> amberBright main blade -> WARM_IVORY_GLOW hot core
      const mainInkStroke = localStrokes.find(
        (st) =>
          st.segs.length === 1 &&
          isHexStyle(st.style, PALETTE.inkDeep) &&
          st.segs[0] !== undefined &&
          Math.abs(st.segs[0].x1 - st.segs[0].x0) > outerRingR * 1.8,
      );
      expect(mainInkStroke, `${sc.label}: must emit PALETTE.inkDeep main piercing slash backing`).toBeDefined();

      const mainAmberStroke = localStrokes.find(
        (st) =>
          st.segs.length === 1 &&
          isHexStyle(st.style, PALETTE.amberBright) &&
          st.lineWidth < mainInkStroke!.lineWidth &&
          st.segs[0] !== undefined &&
          Math.abs(st.segs[0].x1 - st.segs[0].x0) > outerRingR * 1.8,
      );
      expect(mainAmberStroke, `${sc.label}: must emit PALETTE.amberBright main blade narrower than inkDeep`).toBeDefined();

      const mainIvoryCore = localStrokes.find(
        (st) =>
          st.segs.length === 1 &&
          isHexStyle(st.style, WARM_IVORY_GLOW) &&
          st.lineWidth < mainAmberStroke!.lineWidth &&
          st.segs[0] !== undefined &&
          Math.abs(st.segs[0].x1 - st.segs[0].x0) > outerRingR * 1.5,
      );
      expect(mainIvoryCore, `${sc.label}: must emit thin WARM_IVORY_GLOW piercing hot core line`).toBeDefined();

      // 3. Cross secondary fracture short slash: PALETTE.inkDeep backing + effect.secondaryColor sharp edge
      const crossSecondary = localStrokes.find(
        (st) =>
          st.segs.length === 1 &&
          isHexStyle(st.style, fx.secondaryColor) &&
          st.segs[0] !== undefined &&
          (st.segs[0].x0 - sc.targetPos.x) * (st.segs[0].x1 - sc.targetPos.x) < 0 &&
          Math.abs(st.segs[0].x1 - st.segs[0].x0) >= (sc.isBackRow ? 56 : 100),
      );
      expect(crossSecondary, `${sc.label}: must emit counter-diagonal secondaryColor fracture slash`).toBeDefined();

      // 4. 3 back-side outward-flung spark trails backed by inkDeep, extending from outer rim to 1.45x..1.85x outerRingR
      const sparkInkBatch = localStrokes.find(
        (st) =>
          st.segs.length === 3 &&
          isHexStyle(st.style, PALETTE.inkDeep) &&
          st.segs.every((g) => (g.x0 - sc.targetPos.x) * sc.expectedDirSign > outerRingR * 0.8),
      );
      expect(sparkInkBatch, `${sc.label}: must emit 3 back-side outward spark trails backed by PALETTE.inkDeep`).toBeDefined();
      for (const g of sparkInkBatch!.segs) {
        const rStart = Math.hypot(g.x0 - sc.targetPos.x, g.y0 - sc.targetPos.y);
        const rEnd = Math.hypot(g.x1 - sc.targetPos.x, g.y1 - sc.targetPos.y);
        expect(rStart, `${sc.label}: spark starts outside outer ring`).toBeGreaterThanOrEqual(outerRingR * 0.92);
        expect(rEnd, `${sc.label}: spark extends outward >= 1.4x outerRingR`).toBeGreaterThanOrEqual(outerRingR * 1.38);
        expect(rEnd, `${sc.label}: spark stays bounded <= 1.9x outerRingR`).toBeLessThanOrEqual(outerRingR * 1.9);
      }

      // Highlight strokes for sparks (2 amberBright + 1 secondaryColor)
      const amberSparkBatch = localStrokes.find(
        (st) =>
          st.segs.length === 2 &&
          isHexStyle(st.style, PALETTE.amberBright) &&
          st.segs.every((g) => (g.x0 - sc.targetPos.x) * sc.expectedDirSign > outerRingR * 0.8),
      );
      expect(amberSparkBatch, `${sc.label}: must emit amberBright spark highlight batch`).toBeDefined();

      const accentSpark = localStrokes.find(
        (st) =>
          st.segs.length === 1 &&
          isHexStyle(st.style, fx.secondaryColor) &&
          st.segs[0] !== undefined &&
          (st.segs[0].x0 - sc.targetPos.x) * sc.expectedDirSign > outerRingR * 0.8 &&
          (st.segs[0].x1 - sc.targetPos.x) * sc.expectedDirSign > outerRingR * 1.45,
      );
      expect(accentSpark, `${sc.label}: must emit secondaryColor center jet spark`).toBeDefined();
    }
  });

  it('strictly enforces front-row (minY > 219, maxY < 382) and back-row (minY > 288, maxY < 384) vertical HUD clearances and hard X/Y caps even at scale = 1.5 and scale = 3.0', () => {
    const clearanceCases = [
      { label: 'foeFront canonical (y=312)', pos: BATTLE_STAGE_SLOTS.foeFront, isBackRow: false, minY: 219, maxY: 382, maxAbsDy: 66, maxAbsDx: 130 },
      { label: 'foeFront spec anchor (y=300)', pos: { x: 780, y: 300 }, isBackRow: false, minY: 219, maxY: 382, maxAbsDy: 66, maxAbsDx: 130 },
      { label: 'foeBack[0] canonical (y=334)', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], isBackRow: true, minY: 288, maxY: 384, maxAbsDy: 38, maxAbsDx: 84 },
      { label: 'foeBack[0] spec anchor (y=336)', pos: { x: 966, y: 336 }, isBackRow: true, minY: 288, maxY: 384, maxAbsDy: 38, maxAbsDx: 84 },
      { label: 'foeBack[1] right-edge (x=1156,y=334)', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], isBackRow: true, minY: 288, maxY: 384, maxAbsDy: 38, maxAbsDx: 84 },
      { label: 'allyBack[1] canonical (x=256,y=318)', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1], isBackRow: true, minY: 270, maxY: 370, maxAbsDy: 38, maxAbsDx: 84 },
    ] as const;

    for (const sc of clearanceCases) {
      for (const scale of [1.0, 1.5, 3.0] as const) {
        for (const frac of [0, 0.15, 0.35, 0.52] as const) {
          for (const angle of [0, Math.PI] as const) {
            const { dir, fx } = triggerIsolatedCritStrike({
              id: `mf_hud_${sc.label}_${scale}_${frac}_${angle}`,
              sourcePos: angle === 0 ? BATTLE_STAGE_SLOTS.allyFront : BATTLE_STAGE_SLOTS.foeBackSlots[1],
              targetPos: sc.pos,
              element: undefined,
            });
            fx.isBackRow = sc.isBackRow;
            fx.scale = scale;
            fx.angle = angle;
            fx.ageMs = fx.durationMs * frac;
            // Suppress untyped ground telegraph line so bounds measure strictly local crit overlay + breakthrough geometry
            (fx as unknown as { sourceX: number }).sourceX = Number.NaN;

            const rec = createRecorder();
            dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
            assertCleanCanvas(rec, `${sc.label} scale=${scale} t=${frac} ang=${angle}`);

            const b = collectBounds(rec);
            expect(b.minY, `${sc.label} scale=${scale} t=${frac}: minY > ${sc.minY}`).toBeGreaterThan(sc.minY);
            expect(b.maxY, `${sc.label} scale=${scale} t=${frac}: maxY < ${sc.maxY}`).toBeLessThan(sc.maxY);

            // Breakthrough segment vertices must obey strict |dy| <= 38 (back) / 62 (front) and hard X bounds
            for (const g of rec.allSegs) {
              const dy0 = Math.abs(g.y0 - sc.pos.y);
              const dy1 = Math.abs(g.y1 - sc.pos.y);
              const dx0 = Math.abs(g.x0 - sc.pos.x);
              const dx1 = Math.abs(g.x1 - sc.pos.x);
              expect(Math.max(dy0, dy1), `${sc.label} scale=${scale} t=${frac}: |dy| <= ${sc.maxAbsDy}`).toBeLessThanOrEqual(
                sc.maxAbsDy + 1e-4,
              );
              expect(Math.max(dx0, dx1), `${sc.label} scale=${scale} t=${frac}: |dx| <= ${sc.maxAbsDx}`).toBeLessThanOrEqual(
                sc.maxAbsDx + 1e-4,
              );
            }

            // Rightmost back slot stays inside viewport safe padding
            if (sc.pos.x >= 1150) {
              expect(
                b.maxX,
                `${sc.label} scale=${scale}: stays within VIEWPORT.width - safePadding`,
              ).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
            }
          }
        }
      }
    }
  });

  it('adds strictly 0 ctx.fill() calls so comfortFills === fullFills holds 100% across elements, tiers, and back-row crits', () => {
    const scenarios: ReadonlyArray<{
      readonly label: string;
      readonly element?: ElementId;
      readonly skillTier?: SkillVisualTier;
      readonly targetPos: Point2D;
    }> = [
      { label: 'untyped front', targetPos: BATTLE_STAGE_SLOTS.foeFront },
      { label: 'fire heavy front', element: 'fire', skillTier: 'heavy', targetPos: BATTLE_STAGE_SLOTS.foeFront },
      { label: 'metal ult front', element: 'metal', skillTier: 'ultimate', targetPos: BATTLE_STAGE_SLOTS.foeFront },
      { label: 'water heavy back', element: 'water', skillTier: 'heavy', targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { label: 'earth ult front', element: 'earth', skillTier: 'ultimate', targetPos: BATTLE_STAGE_SLOTS.foeFront },
      { label: 'wood heavy front', element: 'wood', skillTier: 'heavy', targetPos: BATTLE_STAGE_SLOTS.foeFront },
    ];

    for (const sc of scenarios) {
      // 1. Full particle pool + stage effects world draw: comfortFills === fullFills
      const fullVfx = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      const comfortVfx = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      const ev = makeCritEvent(`mf_fill_${sc.label}`);
      const triggerCtx = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: sc.targetPos,
        element: sc.element,
        skillTier: sc.skillTier,
      };
      fullVfx.trigger(ev, triggerCtx);
      comfortVfx.trigger(ev, triggerCtx);

      for (const dt of [0, 0.016, 0.09]) {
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

        expect(fullRec.fills.length, `${sc.label} dt=${dt}: full mode emits fills`).toBeGreaterThan(0);
        expect(
          comfortRec.fills.length,
          `${sc.label} dt=${dt}: comfortFills must equal fullFills`,
        ).toBe(fullRec.fills.length);
      }

      // 2. Isolated strike_arc: full mode emits strictly MORE strokes (breakthrough) yet IDENTICAL fills vs reducedStimulus
      const fullIso = triggerIsolatedCritStrike({
        id: `mf_iso_full_${sc.label}`,
        reducedStimulus: false,
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: sc.targetPos,
        element: sc.element,
        skillTier: sc.skillTier,
      });
      const rsIso = triggerIsolatedCritStrike({
        id: `mf_iso_rs_${sc.label}`,
        reducedStimulus: true,
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: sc.targetPos,
        element: sc.element,
        skillTier: sc.skillTier,
      });
      fullIso.fx.ageMs = fullIso.fx.durationMs * 0.15;
      rsIso.fx.ageMs = rsIso.fx.durationMs * 0.15;

      const fRec = createRecorder();
      const rRec = createRecorder();
      fullIso.dir.draw(fRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsIso.dir.draw(rRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(fRec.fills.length, `${sc.label} isolated strike_arc: 0 new fills`).toBe(rRec.fills.length);
      expect(
        fRec.strokes.length,
        `${sc.label} isolated strike_arc: full mode adds breakthrough strokes`,
      ).toBeGreaterThanOrEqual(rRec.strokes.length + 7);
    }
  });

  it('strictly disables breakthrough slash and emits 0 #FFF6DF under reducedMotion, reducedStimulus (steady & live-toggle), and <3Hz suppressCoreFlare', () => {
    const assertNoBreakthroughOrIvory = (rec: Recorder, anchor: Point2D, maxR: number, label: string) => {
      assertCleanCanvas(rec, label);
      expect(
        rec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
        `${label}: strictly 0 #FFF6DF`,
      ).toHaveLength(0);
      for (const g of rec.allSegs) {
        const d0 = Math.hypot(g.x0 - anchor.x, g.y0 - anchor.y);
        const d1 = Math.hypot(g.x1 - anchor.x, g.y1 - anchor.y);
        expect(Math.max(d0, d1), `${label}: no segment breaks past ${maxR}px`).toBeLessThanOrEqual(maxR + 1e-3);
      }
    };

    // 1. reducedMotion: true (0 fills, 0 #FFF6DF, 0 breakthrough)
    const rmIso = triggerIsolatedCritStrike({
      id: 'mf_gate_rm',
      reducedMotion: true,
      reducedStimulus: false,
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    rmIso.fx.ageMs = rmIso.fx.durationMs * 0.15;
    (rmIso.fx as unknown as { sourceX: number }).sourceX = Number.NaN;
    const rmRec = createRecorder();
    rmIso.dir.draw(rmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(rmRec.fills).toHaveLength(0);
    assertNoBreakthroughOrIvory(rmRec, BATTLE_STAGE_SLOTS.foeFront, 56, 'reducedMotion untyped crit');

    // 2. steady-state reducedStimulus: true vs live setReducedStimulus(true) — 0 #FFF6DF, 0 breakthrough, 1:1 parity
    const rsSteady = triggerIsolatedCritStrike({
      id: 'mf_gate_rs_steady',
      reducedMotion: false,
      reducedStimulus: true,
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    const rsLive = triggerIsolatedCritStrike({
      id: 'mf_gate_rs_live',
      reducedMotion: false,
      reducedStimulus: false,
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    rsLive.dir.setReducedStimulus(true);

    rsSteady.fx.ageMs = rsSteady.fx.durationMs * 0.15;
    rsLive.fx.ageMs = rsLive.fx.durationMs * 0.15;
    (rsSteady.fx as unknown as { sourceX: number }).sourceX = Number.NaN;
    (rsLive.fx as unknown as { sourceX: number }).sourceX = Number.NaN;

    const steadyRec = createRecorder();
    const liveRec = createRecorder();
    rsSteady.dir.draw(steadyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rsLive.dir.draw(liveRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    assertNoBreakthroughOrIvory(steadyRec, BATTLE_STAGE_SLOTS.foeFront, 56, 'steady reducedStimulus');
    assertNoBreakthroughOrIvory(liveRec, BATTLE_STAGE_SLOTS.foeFront, 56, 'live reducedStimulus');
    expect(liveRec.paints, 'live vs steady reducedStimulus exact 1:1 paint parity').toEqual(steadyRec.paints);

    // 3. <3Hz governor suppressCoreFlare === true (Beat 0 -> +200ms Beat 1) — 0 fills, 0 #FFF6DF, 0 breakthrough
    const govDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
    govDir.trigger(makeCritEvent('mf_gate_gov_b0', { targetId: 'foe_1' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    govDir.update(0.2);
    govDir.trigger(makeCritEvent('mf_gate_gov_b1', { targetId: 'foe_2' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
    });
    const govFx = getInternals(govDir).stageEffects.find(
      (fx) => fx.kind === 'strike_arc' && fx.targetId === 'foe_2',
    )!;
    expect(govFx).toBeDefined();
    expect(govFx.suppressCoreFlare).toBe(true);
    getInternals(govDir).stageEffects = [govFx];
    govFx.ageMs = govFx.durationMs * 0.15;
    (govFx as unknown as { sourceX: number }).sourceX = Number.NaN;

    const govRec = createRecorder();
    govDir.draw(govRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(govRec.fills).toHaveLength(0);
    assertNoBreakthroughOrIvory(govRec, BATTLE_STAGE_SLOTS.foeBackSlots[0], 36, '<3Hz governor suppressed crit');

    // 4. Live toggle full -> reducedStimulus(true) -> reducedStimulus(false) stays suppressed (0 breakthrough, 0 #FFF6DF)
    rsLive.dir.setReducedStimulus(false);
    const tbRec = createRecorder();
    rsLive.dir.draw(tbRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(tbRec.fills).toHaveLength(0);
    assertNoBreakthroughOrIvory(tbRec, BATTLE_STAGE_SLOTS.foeFront, 56, 'toggle-back suppressed crit');
  });

  it('handles non-finite angle, extreme/invalid scales, and snap-window decay cleanly with balanced save/restore and 0 NaN', () => {
    // 1. Non-finite angle falls back safely to dirSign = +1 with 0 NaN
    for (const badAngle of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const { dir, fx } = triggerIsolatedCritStrike({
        id: `mf_edge_ang_${String(badAngle)}`,
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
      });
      fx.angle = badAngle;
      fx.ageMs = fx.durationMs * 0.15;
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, `badAngle=${String(badAngle)}`);
      const b = collectBounds(rec);
      expect(b.maxX - BATTLE_STAGE_SLOTS.foeFront.x).toBeGreaterThan(95);
    }

    // 2. Degenerate scale / ageMs / durationMs emit 0 NaN and keep save stack balanced
    for (const patch of [
      { scale: 0 },
      { scale: -1 },
      { scale: Number.NaN },
      { ageMs: Number.NaN },
      { durationMs: 0 },
    ]) {
      const { dir, fx } = triggerIsolatedCritStrike({
        id: `mf_edge_deg_${JSON.stringify(patch)}`,
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
      });
      Object.assign(fx, patch);
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, `degenerate ${JSON.stringify(patch)}`);
    }

    // 3. Smooth dissipation past snap window (t = 0.65) removes breakthrough cleanly without breaking ring/starburst
    const { dir, fx } = triggerIsolatedCritStrike({
      id: 'mf_edge_late_decay',
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    (fx as unknown as { sourceX: number }).sourceX = Number.NaN;
    fx.ageMs = fx.durationMs * 0.65;
    const lateRec = createRecorder();
    dir.draw(lateRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(lateRec, 'late decay t=0.65');
    for (const g of lateRec.allSegs) {
      expect(Math.hypot(g.x0 - BATTLE_STAGE_SLOTS.foeFront.x, g.y0 - BATTLE_STAGE_SLOTS.foeFront.y)).toBeLessThanOrEqual(
        56.5,
      );
      expect(Math.hypot(g.x1 - BATTLE_STAGE_SLOTS.foeFront.x, g.y1 - BATTLE_STAGE_SLOTS.foeFront.y)).toBeLessThanOrEqual(
        56.5,
      );
    }

    // 4. Hitstop frame t = 0 breaks past outer ring immediately with full punch
    fx.ageMs = 0;
    const t0Rec = createRecorder();
    dir.draw(t0Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(t0Rec, 'hitstop peak t=0');
    const t0OuterR = Math.max(0, ...t0Rec.allArcs.map((a) => a.worldR));
    const t0Bounds = collectBounds(t0Rec);
    expect(t0Bounds.maxX - BATTLE_STAGE_SLOTS.foeFront.x).toBeGreaterThan(t0OuterR * 1.4);

    // 5. Exception safety: if ctx.stroke throws mid-breakthrough, try/finally still unwinds save/restore cleanly
    const throwRec = createRecorder();
    let strokeCalls = 0;
    const origStroke = throwRec.ctx.stroke.bind(throwRec.ctx);
    (throwRec.ctx as unknown as { stroke: () => void }).stroke = () => {
      strokeCalls += 1;
      if (strokeCalls === 8) {
        throw new Error('simulated stroke failure');
      }
      origStroke();
    };
    expect(() => dir.draw(throwRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).toThrow('simulated stroke failure');
    expect(throwRec.saveDepth(), 'save/restore stack must remain balanced even when stroke throws').toBe(0);
  });
});
