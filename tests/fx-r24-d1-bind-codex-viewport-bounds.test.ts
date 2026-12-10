import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE, hexToRgb, type RgbTuple } from '../src/render/palette';
import { BattleVfxDirector, VFX_TIMING_MS } from '../src/render/vfx';
import { WARM_IVORY_GLOW } from '../src/render/vfxElements';
import type { BattleEventView } from '../src/ui/viewModel';

interface InternalParticleSlot {
  active: boolean;
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
  ctrlX: number;
  ctrlY: number;
  endX: number;
  endY: number;
}

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  auxX: number;
  auxY: number;
}

interface DirectorInternals {
  particles: InternalParticleSlot[];
  stageEffects: InternalStageEffect[];
}

function getInternals(director: BattleVfxDirector): DirectorInternals {
  return director as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & {
    readonly id: string;
    readonly kind: BattleEventView['kind'];
  },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 82,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

interface Transform2D {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

interface CanvasState {
  globalAlpha: number;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  font: string;
  textAlign: string;
  textBaseline: string;
  shadowBlur: number;
  tf: Transform2D;
}

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
  readonly rawRadius: number;
}

interface RecordedPaint {
  readonly op: 'stroke' | 'fill' | 'fillRect' | 'strokeRect' | 'fillText';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly arcs: readonly RecordedArc[];
}

interface BoundsRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly arcs: RecordedArc[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly shadowBlurViolations: number[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

const WARM_IVORY_RGB = hexToRgb(WARM_IVORY_GLOW);
const PURE_WHITE_RGB: RgbTuple = { r: 255, g: 255, b: 255 };

function parseColorAlpha(style: string): number {
  const m = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  return m?.[1] !== undefined ? Number(m[1]) : 1;
}

function matchesRgbColor(style: string, hex: string, rgb: RgbTuple): boolean {
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  const rgbPrefix = `${rgb.r},${rgb.g},${rgb.b}`;
  return (
    low === hex.toLowerCase() ||
    low === `rgb(${rgbPrefix})` ||
    low.startsWith(`rgba(${rgbPrefix},`)
  );
}

function isWarmIvoryOrWhite(style: string): boolean {
  return (
    matchesRgbColor(style, WARM_IVORY_GLOW, WARM_IVORY_RGB) ||
    matchesRgbColor(style, '#ffffff', PURE_WHITE_RGB)
  );
}

function createBoundsRecorder(initialGlobalAlpha = 1): BoundsRecorder {
  const paints: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const arcs: RecordedArc[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];
  const shadowBlurViolations: number[] = [];

  let depth = 0;
  let minDepth = 0;
  let currentPathArcs: RecordedArc[] = [];

  const state: CanvasState = {
    globalAlpha: initialGlobalAlpha,
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowBlur: 0,
    tf: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  };
  const stack: CanvasState[] = [];

  const checkFinite = (label: string, values: readonly number[]): void => {
    for (let i = 0; i < values.length; i += 1) {
      const v = values[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const toWorld = (x: number, y: number): Point2D => ({
    x: state.tf.a * x + state.tf.c * y + state.tf.e,
    y: state.tf.b * x + state.tf.d * y + state.tf.f,
  });

  const ctxObj: Record<string, unknown> = {
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      state.globalAlpha = v;
    },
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
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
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
    get font(): string {
      return state.font;
    },
    set font(v: string) {
      state.font = v;
    },
    get textAlign(): string {
      return state.textAlign;
    },
    set textAlign(v: string) {
      state.textAlign = v;
    },
    get textBaseline(): string {
      return state.textBaseline;
    },
    set textBaseline(v: string) {
      state.textBaseline = v;
    },
    get shadowBlur(): number {
      return state.shadowBlur;
    },
    set shadowBlur(v: number) {
      state.shadowBlur = v;
      if (v > 0) {
        shadowBlurViolations.push(v);
      }
    },
    save(): void {
      depth += 1;
      stack.push({ ...state, tf: { ...state.tf } });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) {
        minDepth = depth;
      }
      const prev = stack.pop();
      if (prev) {
        Object.assign(state, prev);
        state.tf = { ...prev.tf };
      }
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      const { a, b, c, d, e, f } = state.tf;
      state.tf = { a, b, c, d, e: a * x + c * y + e, f: b * x + d * y + f };
    },
    rotate(rad: number): void {
      checkFinite('rotate', [rad]);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const { a, b, c, d, e, f } = state.tf;
      state.tf = {
        a: a * cos + c * sin,
        b: b * cos + d * sin,
        c: c * cos - a * sin,
        d: d * cos - b * sin,
        e,
        f,
      };
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      const { a, b, c, d, e, f } = state.tf;
      state.tf = { a: a * sx, b: b * sx, c: c * sy, d: d * sy, e, f };
    },
    beginPath(): void {
      currentPathArcs = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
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
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      if (r < 0) {
        domainViolations.push(`arc radius < 0: ${r}`);
      }
      const center = toWorld(x, y);
      const scaleX = Math.hypot(state.tf.a, state.tf.b);
      const scaleY = Math.hypot(state.tf.c, state.tf.d);
      const worldRadius = r * Math.max(scaleX, scaleY);
      const entry: RecordedArc = {
        worldX: center.x,
        worldY: center.y,
        worldRadius,
        rawRadius: r,
      };
      arcs.push(entry);
      currentPathArcs.push(entry);
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      startAngle: number,
      endAngle: number,
    ): void {
      checkFinite('ellipse', [x, y, rx, ry, rot, startAngle, endAngle]);
      if (rx < 0 || ry < 0) {
        domainViolations.push(`ellipse negative radius: ${rx}, ${ry}`);
      }
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
    },
    stroke(): void {
      const op: RecordedPaint = {
        op: 'stroke',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
        lineWidth: state.lineWidth,
        arcs: currentPathArcs.slice(),
      };
      paints.push(op);
      strokes.push(op);
    },
    fill(): void {
      paints.push({
        op: 'fill',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        lineWidth: state.lineWidth,
        arcs: currentPathArcs.slice(),
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      paints.push({
        op: 'fillRect',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        lineWidth: state.lineWidth,
        arcs: [],
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      const op: RecordedPaint = {
        op: 'strokeRect',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
        lineWidth: state.lineWidth,
        arcs: [],
      };
      paints.push(op);
      strokes.push(op);
    },
    fillText(_text: string, x: number, y: number): void {
      checkFinite('fillText', [x, y]);
      paints.push({
        op: 'fillText',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        lineWidth: state.lineWidth,
        arcs: [],
      });
    },
    strokeText(_text: string, x: number, y: number): void {
      checkFinite('strokeText', [x, y]);
    },
    measureText(text: string): { readonly width: number } {
      return { width: text.length * 10 };
    },
    setLineDash(): void {},
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      checkFinite('linearGradient', [x0, y0, x1, y1]);
      return { addColorStop(): void {} };
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) {
      checkFinite('radialGradient', [x0, y0, r0, x1, y1, r1]);
      return { addColorStop(): void {} };
    },
  };

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    strokes,
    arcs,
    nonFiniteCalls,
    domainViolations,
    shadowBlurViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanRecorder(rec: BoundsRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: save stack never underflows`).toBe(0);
  expect(rec.nonFiniteCalls, `${label}: zero non-finite canvas coords`).toEqual([]);
  expect(rec.domainViolations, `${label}: zero negative radius domain errors`).toEqual([]);
  expect(rec.shadowBlurViolations, `${label}: zero shadowBlur`).toEqual([]);
}

const MODES = [
  { label: 'full', reducedMotion: false, reducedStimulus: false },
  { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
  { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
] as const;

const CODEX_POSITIONS: ReadonlyArray<{ readonly label: string; readonly pos: Point2D }> = [
  { label: 'exploreHudDefault(1096,24)', pos: { x: 1096, y: 24 } },
  { label: 'vfxDefault(1060,24)', pos: { x: 1060, y: 24 } },
  { label: 'topRightEdge(1260,20)', pos: { x: 1260, y: 20 } },
];

const TARGET_SLOTS: ReadonlyArray<{ readonly label: string; readonly pos: Point2D }> = [
  { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront },
  { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
  { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
  { label: 'allyBack0', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0] },
];

describe('[D1][P1] Bind climax arrival rings & codex_shard Bezier arcs stay within viewport bounds', () => {
  it('keeps every active codex_shard particle and every arrival ring ctx.arc strictly inside [0, VIEWPORT.width] x [0, VIEWPORT.height] across 0..900ms (20ms steps), all modes, and edge codex positions', () => {
    for (const mode of MODES) {
      for (const codex of CODEX_POSITIONS) {
        for (const target of TARGET_SLOTS) {
          for (const delayMs of [0, 440] as const) {
            const dir = new BattleVfxDirector({
              reducedMotion: mode.reducedMotion,
              reducedStimulus: mode.reducedStimulus,
              maxParticles: 80,
            });
            const tag = `${mode.label} codex=${codex.label} target=${target.label} delay=${delayMs}`;

            dir.trigger(
              makeEvent({
                id: `d1_bounds_${mode.label}_${codex.label}_${target.label}_${delayMs}`,
                kind: 'bind_success',
                targetId: 'foe_1',
                value: 84,
              }),
              {
                targetPos: target.pos,
                codexButtonPos: codex.pos,
                delayMs,
              },
            );

            let observedCodexShards = 0;
            let observedArrivalFrames = 0;

            for (let elapsedMs = 0; elapsedMs <= 900; elapsedMs += 20) {
              if (elapsedMs > 0) {
                dir.update(0.02);
              }

              const internals = getInternals(dir);
              for (const p of internals.particles) {
                if (!p.active || p.ageMs < 0 || p.kind !== 'codex_shard') {
                  continue;
                }
                observedCodexShards += 1;
                expect(
                  p.x,
                  `${tag} @${elapsedMs}ms: codex_shard x=${p.x.toFixed(2)} must stay >= 0`,
                ).toBeGreaterThanOrEqual(0);
                expect(
                  p.x,
                  `${tag} @${elapsedMs}ms: codex_shard x=${p.x.toFixed(2)} must stay <= ${VIEWPORT.width}`,
                ).toBeLessThanOrEqual(VIEWPORT.width);
                expect(
                  p.y,
                  `${tag} @${elapsedMs}ms: codex_shard y=${p.y.toFixed(2)} must stay >= 0`,
                ).toBeGreaterThanOrEqual(0);
                expect(
                  p.y,
                  `${tag} @${elapsedMs}ms: codex_shard y=${p.y.toFixed(2)} must stay <= ${VIEWPORT.height}`,
                ).toBeLessThanOrEqual(VIEWPORT.height);
              }

              const rec = createBoundsRecorder(1);
              dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
              assertCleanRecorder(rec, `${tag} @${elapsedMs}ms`);

              // Zero #FFF6DF or #FFFFFF leaks under reducedStimulus or reducedMotion
              if (mode.reducedMotion || mode.reducedStimulus) {
                expect(
                  rec.paints.filter((op) => isWarmIvoryOrWhite(op.style)),
                  `${tag} @${elapsedMs}ms: zero #FFF6DF/#FFFFFF leaks in calm mode`,
                ).toEqual([]);
              }

              // Identify arrival rings centered at codexPos (far from targetPos which sits at y >= 222)
              const arrivalStrokes = rec.strokes.filter(
                (s) =>
                  s.arcs.length === 1 &&
                  Math.hypot(s.arcs[0]!.worldX - codex.pos.x, s.arcs[0]!.worldY - codex.pos.y) <= 1,
              );

              if (arrivalStrokes.length > 0) {
                observedArrivalFrames += 1;
                expect(
                  arrivalStrokes.length,
                  `${tag} @${elapsedMs}ms: arrival triple-ring emits 3 concentric rings`,
                ).toBe(3);

                const radii = arrivalStrokes.map((s) => s.arcs[0]!.worldRadius);
                expect(
                  radii[0]!,
                  `${tag} @${elapsedMs}ms: outer ring r1 > middle ring r2`,
                ).toBeGreaterThan(radii[1]!);
                expect(
                  radii[1]!,
                  `${tag} @${elapsedMs}ms: middle ring r2 > inner ring r3`,
                ).toBeGreaterThan(radii[2]!);
                expect(
                  radii[2]!,
                  `${tag} @${elapsedMs}ms: inner ring r3 > 0`,
                ).toBeGreaterThan(0);

                for (let ri = 0; ri < arrivalStrokes.length; ri += 1) {
                  const st = arrivalStrokes[ri]!;
                  const a = st.arcs[0]!;
                  const halfLw = st.lineWidth * 0.5;
                  expect(
                    a.worldY - a.worldRadius,
                    `${tag} @${elapsedMs}ms ring[${ri}]: top edge worldY - worldRadius >= 0`,
                  ).toBeGreaterThanOrEqual(0);
                  expect(
                    a.worldY + a.worldRadius,
                    `${tag} @${elapsedMs}ms ring[${ri}]: bottom edge worldY + worldRadius <= ${VIEWPORT.height}`,
                  ).toBeLessThanOrEqual(VIEWPORT.height);
                  expect(
                    a.worldX - a.worldRadius,
                    `${tag} @${elapsedMs}ms ring[${ri}]: left edge worldX - worldRadius >= 0`,
                  ).toBeGreaterThanOrEqual(0);
                  expect(
                    a.worldX + a.worldRadius,
                    `${tag} @${elapsedMs}ms ring[${ri}]: right edge worldX + worldRadius <= ${VIEWPORT.width}`,
                  ).toBeLessThanOrEqual(VIEWPORT.width);
                  expect(
                    a.worldY - a.worldRadius - halfLw,
                    `${tag} @${elapsedMs}ms ring[${ri}]: stroked top outer edge >= 0`,
                  ).toBeGreaterThanOrEqual(0);
                  expect(
                    a.worldX + a.worldRadius + halfLw,
                    `${tag} @${elapsedMs}ms ring[${ri}]: stroked right outer edge <= ${VIEWPORT.width}`,
                  ).toBeLessThanOrEqual(VIEWPORT.width);
                }
              }
            }

            if (mode.reducedMotion) {
              expect(observedCodexShards, `${tag}: reducedMotion spawns 0 codex_shards`).toBe(0);
            } else {
              expect(
                observedCodexShards,
                `${tag}: active codex_shard flight observed`,
              ).toBeGreaterThan(0);
            }
            expect(
              observedArrivalFrames,
              `${tag}: arrival triple-ring observed across multiple frames`,
            ).toBeGreaterThanOrEqual(5);
          }
        }
      }
    }
  });

  it('cleanly composes caller ctx.globalAlpha = 0.5 into Block 2 arrival rings (matching Block 1) and restores ctx.globalAlpha cleanly across all modes', () => {
    const codexPos: Point2D = { x: 1096, y: 24 };

    for (const mode of MODES) {
      const expectedAlphaScale = mode.reducedMotion ? 0.6 : mode.reducedStimulus ? 0.72 : 1;

      for (const tFrac of [0.65, 0.8] as const) {
        const dir = new BattleVfxDirector({
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
          maxParticles: 0,
        });
        dir.trigger(
          makeEvent({
            id: `d1_alpha_${mode.label}_${tFrac}`,
            kind: 'bind_success',
            targetId: 'foe_1',
            value: 90,
          }),
          { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: codexPos },
        );

        const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'bind_success');
        expect(fx).toBeDefined();
        fx!.ageMs = VFX_TIMING_MS.bindSuccessTotal * tFrac;

        const arrivalT = (tFrac - 0.5) / 0.5;
        const expectedArrivalAlpha = (1 - arrivalT) * expectedAlphaScale;

        const fullAlphaRec = createBoundsRecorder(1.0);
        dir.draw(fullAlphaRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(fullAlphaRec, `${mode.label} t=${tFrac} alpha=1.0`);
        expect(fullAlphaRec.ctx.globalAlpha).toBeCloseTo(1.0, 6);

        const halfAlphaRec = createBoundsRecorder(0.5);
        dir.draw(halfAlphaRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(halfAlphaRec, `${mode.label} t=${tFrac} alpha=0.5`);
        expect(
          halfAlphaRec.ctx.globalAlpha,
          `${mode.label} t=${tFrac}: caller ctx.globalAlpha=0.5 cleanly restored after draw`,
        ).toBeCloseTo(0.5, 6);

        if (mode.reducedMotion || mode.reducedStimulus) {
          expect(halfAlphaRec.paints.filter((op) => isWarmIvoryOrWhite(op.style))).toEqual([]);
        }

        const fullRings = fullAlphaRec.strokes.filter(
          (s) =>
            s.arcs.length === 1 &&
            Math.hypot(s.arcs[0]!.worldX - codexPos.x, s.arcs[0]!.worldY - codexPos.y) <= 1,
        );
        const halfRings = halfAlphaRec.strokes.filter(
          (s) =>
            s.arcs.length === 1 &&
            Math.hypot(s.arcs[0]!.worldX - codexPos.x, s.arcs[0]!.worldY - codexPos.y) <= 1,
        );
        expect(fullRings).toHaveLength(3);
        expect(halfRings).toHaveLength(3);

        for (let i = 0; i < 3; i += 1) {
          expect(
            fullRings[i]!.globalAlpha,
            `${mode.label} t=${tFrac} ring[${i}] alpha=1.0: Block 2 composes ctx.globalAlpha = baseAlpha * arrivalAlpha`,
          ).toBeCloseTo(expectedArrivalAlpha, 5);
          expect(
            halfRings[i]!.globalAlpha,
            `${mode.label} t=${tFrac} ring[${i}] alpha=0.5: Block 2 composes ctx.globalAlpha = 0.5 * arrivalAlpha`,
          ).toBeCloseTo(0.5 * expectedArrivalAlpha, 5);
          expect(
            halfRings[i]!.effectiveAlpha,
            `${mode.label} t=${tFrac} ring[${i}]: effectiveAlpha scales linearly by 0.5x`,
          ).toBeCloseTo(fullRings[i]!.effectiveAlpha * 0.5, 5);
        }
      }
    }
  });

  it('respects custom canvas dimensions (1024x640) and guards out-of-viewport auxX/auxY safely without negative arc radii', () => {
    const compactW = 1024;
    const compactH = 640;
    const compactCodex: Point2D = { x: 1004, y: 20 };

    const dir = new BattleVfxDirector({ maxParticles: 0 });
    dir.trigger(
      makeEvent({ id: 'd1_compact_viewport', kind: 'bind_success', targetId: 'foe_1', value: 88 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: compactCodex },
    );
    const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'bind_success')!;
    fx.ageMs = VFX_TIMING_MS.bindSuccessTotal * 0.85;

    const compactRec = createBoundsRecorder(1);
    dir.draw(compactRec.ctx, compactW, compactH, 'world');
    assertCleanRecorder(compactRec, 'compact 1024x640 viewport');

    const compactRings = compactRec.strokes.filter(
      (s) =>
        s.arcs.length === 1 &&
        Math.hypot(s.arcs[0]!.worldX - compactCodex.x, s.arcs[0]!.worldY - compactCodex.y) <= 1,
    );
    expect(compactRings).toHaveLength(3);
    for (const st of compactRings) {
      const a = st.arcs[0]!;
      expect(a.worldX + a.worldRadius).toBeLessThanOrEqual(compactW);
      expect(a.worldY - a.worldRadius).toBeGreaterThanOrEqual(0);
    }

    // Out-of-viewport auxX/auxY skips arrival rings cleanly without negative radius or out-of-bounds arcs
    for (const badAux of [
      { x: 1096, y: -12 },
      { x: 1290, y: 24 },
      { x: 1096, y: 1 },
    ] as const) {
      fx.auxX = badAux.x;
      fx.auxY = badAux.y;
      const oobRec = createBoundsRecorder(1);
      dir.draw(oobRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(oobRec, `oob aux (${badAux.x},${badAux.y})`);
      const oobRings = oobRec.arcs.filter(
        (a) => Math.hypot(a.worldX - badAux.x, a.worldY - badAux.y) <= 1,
      );
      expect(oobRings).toHaveLength(0);
    }
  });
});
