import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { drawCreature, type CreatureRenderSpec } from '../src/render/creatures';
import type { ElementId } from '../src/render/palette';
import { BattleVfxDirector, DEFEAT_TERMINAL_POSE, VFX_TIMING_MS } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface RecordedGradientStop {
  readonly offset: number;
  readonly color: string;
}

interface MockGradient {
  readonly kind: 'linear' | 'radial';
  readonly stops: RecordedGradientStop[];
  addColorStop(offset: number, color: string): void;
}

type PaintStyle = string | MockGradient;

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface RecordedText {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly font: string;
  readonly fontSize: number;
}

interface CanvasState {
  fillStyle: PaintStyle;
  strokeStyle: PaintStyle;
  font: string;
  globalAlpha: number;
  globalCompositeOperation: string;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  textAlign: string;
  textBaseline: string;
}

interface DetailedRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly ops: string[];
  readonly gradients: MockGradient[];
  readonly arcs: RecordedArc[];
  readonly ellipses: number;
  readonly beziers: number;
  readonly quadratics: number;
  readonly lineTos: number;
  readonly fills: PaintStyle[];
  readonly fillRects: Array<{ readonly w: number; readonly h: number; readonly fillStyle: PaintStyle }>;
  readonly strokes: number;
  readonly texts: RecordedText[];
  readonly scales: Point2D[];
  readonly translates: Point2D[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
  readonly counts: () => {
    readonly arcs: number;
    readonly ellipses: number;
    readonly beziers: number;
    readonly quadratics: number;
    readonly lineTos: number;
    readonly fills: number;
    readonly strokes: number;
  };
}

const ALL_ELEMENTS: readonly ElementId[] = ['fire', 'water', 'wood', 'metal', 'earth'];

function parseFontPx(font: string): number {
  const m = /(?:^|\s)(\d+(?:\.\d+)?)px(?:\s|\/|$)/i.exec(font);
  return m?.[1] ? Number(m[1]) : 0;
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

function createDetailedRecorder(): DetailedRecorder {
  const opNames: string[] = [];
  const ops: string[] = [];
  const gradients: MockGradient[] = [];
  const arcs: RecordedArc[] = [];
  const fills: PaintStyle[] = [];
  const fillRects: Array<{ readonly w: number; readonly h: number; readonly fillStyle: PaintStyle }> = [];
  const texts: RecordedText[] = [];
  const scales: Point2D[] = [];
  const translates: Point2D[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let ellipses = 0;
  let beziers = 0;
  let quadratics = 0;
  let lineTos = 0;
  let strokes = 0;

  let state: CanvasState = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    font: '12px sans-serif',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'start',
    textBaseline: 'alphabetic',
  };
  const stack: CanvasState[] = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const makeGrad = (kind: 'linear' | 'radial', coords: readonly number[]): MockGradient => {
    checkFinite(`${kind}Gradient`, coords);
    if (kind === 'radial' && ((coords[2] ?? 0) < 0 || (coords[5] ?? 0) < 0)) {
      domainViolations.push(`radialGradient negative radius: ${coords.join(',')}`);
    }
    const stops: RecordedGradientStop[] = [];
    const grad: MockGradient = {
      kind,
      stops,
      addColorStop(offset: number, color: string) {
        checkFinite('addColorStop', [offset]);
        if (offset < 0 || offset > 1) {
          domainViolations.push(`addColorStop out of range: ${offset}`);
        }
        stops.push({ offset, color });
      },
    };
    gradients.push(grad);
    opNames.push(`${kind}Gradient`);
    ops.push(`${kind}Gradient`);
    return grad;
  };

  const ctx = {
    get fillStyle(): PaintStyle {
      return state.fillStyle;
    },
    set fillStyle(v: PaintStyle) {
      state.fillStyle = v;
    },
    get strokeStyle(): PaintStyle {
      return state.strokeStyle;
    },
    set strokeStyle(v: PaintStyle) {
      state.strokeStyle = v;
    },
    get font(): string {
      return state.font;
    },
    set font(v: string) {
      state.font = v;
    },
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) {
        domainViolations.push(`globalAlpha out of range: ${v}`);
      }
      state.globalAlpha = v;
    },
    get globalCompositeOperation(): string {
      return state.globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      state.globalCompositeOperation = v;
    },
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) {
        domainViolations.push(`lineWidth non-positive: ${v}`);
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
    get miterLimit(): number {
      return state.miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      state.miterLimit = v;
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
    save() {
      depth += 1;
      stack.push({ ...state });
      opNames.push('save');
      ops.push('save');
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) state = prev;
      opNames.push('restore');
      ops.push('restore');
    },
    translate(x: number, y: number) {
      checkFinite('translate', [x, y]);
      translates.push({ x, y });
      opNames.push('translate');
      ops.push(`translate(${x.toFixed(1)},${y.toFixed(1)})`);
    },
    scale(x: number, y: number) {
      checkFinite('scale', [x, y]);
      scales.push({ x, y });
      opNames.push('scale');
      ops.push(`scale(${x.toFixed(2)},${y.toFixed(2)})`);
    },
    rotate(a: number) {
      checkFinite('rotate', [a]);
      opNames.push('rotate');
      ops.push(`rotate(${a.toFixed(2)})`);
    },
    beginPath() {
      opNames.push('beginPath');
      ops.push('beginPath');
    },
    closePath() {
      opNames.push('closePath');
      ops.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      opNames.push('moveTo');
      ops.push(`moveTo(${x.toFixed(1)},${y.toFixed(1)})`);
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      lineTos += 1;
      opNames.push('lineTo');
      ops.push(`lineTo(${x.toFixed(1)},${y.toFixed(1)})`);
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      if (r < 0) domainViolations.push(`arc negative radius: ${r}`);
      arcs.push({ x, y, radius: r, startAngle: sa, endAngle: ea });
      opNames.push('arc');
      ops.push(`arc(${r.toFixed(1)})`);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number) {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse negative radius: ${rx},${ry}`);
      ellipses += 1;
      opNames.push('ellipse');
      ops.push(`ellipse(${rx.toFixed(1)},${ry.toFixed(1)})`);
    },
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) {
      checkFinite('bezierCurveTo', [c1x, c1y, c2x, c2y, x, y]);
      beziers += 1;
      opNames.push('bezierCurveTo');
      ops.push('bezierCurveTo');
    },
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
      checkFinite('quadraticCurveTo', [cx, cy, x, y]);
      quadratics += 1;
      opNames.push('quadraticCurveTo');
      ops.push('quadraticCurveTo');
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite('rect', [x, y, w, h]);
      opNames.push('rect');
      ops.push(`rect(${w.toFixed(1)},${h.toFixed(1)})`);
    },
    clip() {
      opNames.push('clip');
      ops.push('clip');
    },
    stroke() {
      strokes += 1;
      opNames.push('stroke');
      ops.push('stroke');
    },
    fill() {
      fills.push(state.fillStyle);
      opNames.push('fill');
      ops.push('fill');
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
      strokes += 1;
      opNames.push('strokeRect');
      ops.push(`strokeRect(${w.toFixed(1)},${h.toFixed(1)})`);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      fillRects.push({ w, h, fillStyle: state.fillStyle });
      opNames.push('fillRect');
      ops.push(`fillRect(${w.toFixed(1)},${h.toFixed(1)})`);
    },
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite('clearRect', [x, y, w, h]);
      opNames.push('clearRect');
    },
    setLineDash(seg: readonly number[]) {
      checkFinite('setLineDash', seg);
    },
    measureText(text: string) {
      const px = parseFontPx(state.font) || 12;
      return { width: text.length * px * 0.65 };
    },
    fillText(text: string, x: number, y: number) {
      checkFinite('fillText', [x, y]);
      texts.push({ op: 'fillText', text, font: state.font, fontSize: parseFontPx(state.font) });
      opNames.push('fillText');
    },
    strokeText(text: string, x: number, y: number) {
      checkFinite('strokeText', [x, y]);
      texts.push({ op: 'strokeText', text, font: state.font, fontSize: parseFontPx(state.font) });
      opNames.push('strokeText');
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      return makeGrad('linear', [x0, y0, x1, y1]);
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      return makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
    },
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    opNames,
    ops,
    gradients,
    arcs,
    get ellipses() {
      return ellipses;
    },
    get beziers() {
      return beziers;
    },
    get quadratics() {
      return quadratics;
    },
    get lineTos() {
      return lineTos;
    },
    fills,
    fillRects,
    get strokes() {
      return strokes;
    },
    texts,
    scales,
    translates,
    nonFiniteCalls,
    domainViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
    counts: () => ({
      arcs: arcs.length,
      ellipses,
      beziers,
      quadratics,
      lineTos,
      fills: fills.length,
      strokes,
    }),
  };
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 36,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function assertCleanFrame(rec: DetailedRecorder): void {
  expect(rec.saveDepth()).toBe(0);
  expect(rec.minSaveDepth()).toBe(0);
  expect(rec.nonFiniteCalls).toEqual([]);
  expect(rec.domainViolations).toEqual([]);
  for (const f of rec.fills) {
    expect(isPureWhite(f), 'Pure #FFFFFF fill is forbidden').toBe(false);
  }
  for (const r of rec.fillRects) {
    expect(isPureWhite(r.fillStyle), 'Pure #FFFFFF fillRect is forbidden').toBe(false);
  }
  for (const t of rec.texts) {
    expect(t.fontSize).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
  }
}

describe('5-Element Weighty Combat VFX & Hit-Flash Upgrade', () => {
  it('renders 5 pairwise-distinct geometric Canvas2D signatures for fire/water/wood/metal/earth (NOT recolored identical arcs) at both t=0ms hitstop and t=90ms recoil', () => {
    for (const sampleDt of [0, 0.09]) {
      const structuralSignatures = new Map<ElementId, string>();
      const opCountsByElement = new Map<
        ElementId,
        ReturnType<DetailedRecorder['counts']>
      >();

      for (const element of ALL_ELEMENTS) {
        // Use identical event id & positions so ONLY the element varies!
        const dir = new BattleVfxDirector();
        dir.trigger(
          makeEvent({ id: 'shared_elem_seed', kind: 'hit', value: 32, effectiveness: 'neutral' }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
          },
        );
        if (sampleDt > 0) {
          dir.update(sampleDt);
        }
        const rec = createDetailedRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanFrame(rec);

        // Structural signature strips all colors — purely tests distinct geometry & primitive ops!
        const sig = rec.opNames.join(',');
        structuralSignatures.set(element, sig);
        opCountsByElement.set(element, rec.counts());
      }

      // All 5 elements must produce 5 pairwise distinct structural op signatures!
      const uniqueSignatures = new Set(structuralSignatures.values());
      expect(
        uniqueSignatures.size,
        `Expected 5 distinct structural geometry signatures at t=${sampleDt * 1000}ms`,
      ).toBe(5);

      // Verify unmistakable element-specific primitive hallmarks:
      // fire: surging curved bezier flame tongues + corona arcs (>= 2)
      const fireC = opCountsByElement.get('fire')!;
      expect(fireC.beziers, 'fire must draw curved flame tongues with bezierCurveTo').toBeGreaterThanOrEqual(4);
      expect(fireC.arcs, 'fire must draw scorching corona arcs').toBeGreaterThanOrEqual(2);

      // water: sweeping quadratic wave-crest + concentric ellipse ripples
      const waterC = opCountsByElement.get('water')!;
      expect(waterC.ellipses, 'water must draw concentric water ripple ellipses').toBeGreaterThanOrEqual(2);
      expect(waterC.quadratics, 'water must draw curved wave-crest & teardrop drops').toBeGreaterThanOrEqual(4);

      // wood: whipping curved thorn-vine lashes + swirling veined leaf blades
      const woodC = opCountsByElement.get('wood')!;
      expect(woodC.quadratics, 'wood must draw curved vine lashes and tapered leaf blades').toBeGreaterThanOrEqual(6);
      expect(woodC.lineTos, 'wood must draw sharp thorn barbs and leaf veins').toBeGreaterThanOrEqual(12);

      // metal: razor-sharp angular cross-slash beams & steel needles (distinct polygon cuts, zero flame beziers)
      const metalC = opCountsByElement.get('metal')!;
      expect(metalC.beziers, 'metal cross-slash should stay razor-angular without soft flame beziers').toBe(0);
      expect(metalC.lineTos, 'metal must draw twin cross-slash blades & ricochet needle beams').toBeGreaterThanOrEqual(18);

      // earth: downward seismic slam + fractured basalt ground shockwave + angular polygonal rock chunks
      const earthC = opCountsByElement.get('earth')!;
      expect(earthC.ellipses, 'earth must draw fractured ground shockwave ellipse').toBeGreaterThanOrEqual(1);
      expect(earthC.lineTos, 'earth must draw jagged basalt fissure cracks & angular rock chunks').toBeGreaterThanOrEqual(30);
    }

    // Verify opposing vertical particle gravity physics:
    // fire embers rise skyward (mean Y decreases) while earth rock chunks slam under heavy gravity (mean Y rises strongly after apex)
    const fireDir = new BattleVfxDirector({ reducedMotion: false });
    const earthDir = new BattleVfxDirector({ reducedMotion: false });
    const target = BATTLE_STAGE_SLOTS.foeFront;
    fireDir.trigger(makeEvent({ id: 'phys_seed', kind: 'hit', value: 30 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: target,
      element: 'fire',
    });
    earthDir.trigger(makeEvent({ id: 'phys_seed', kind: 'hit', value: 30 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: target,
      element: 'earth',
    });
    // Advance past 45ms hitstop + 200ms flight time
    fireDir.update(0.245);
    earthDir.update(0.245);
    const fireRec = createDetailedRecorder();
    const earthRec = createDetailedRecorder();
    fireDir.draw(fireRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    earthDir.draw(earthRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanFrame(fireRec);
    assertCleanFrame(earthRec);
    // Particle translates (tail 8 translates correspond to the 8 elemental particles)
    const fireParticleYs = fireRec.translates.slice(-8).map((p) => p.y);
    const earthParticleYs = earthRec.translates.slice(-8).map((p) => p.y);
    const meanFireY = fireParticleYs.reduce((a, b) => a + b, 0) / fireParticleYs.length;
    const meanEarthY = earthParticleYs.reduce((a, b) => a + b, 0) / earthParticleYs.length;
    expect(meanFireY, 'fire embers must rise higher (smaller Y) than heavy-gravity earth rocks').toBeLessThan(
      meanEarthY - 10,
    );
  });

  it('makes crit dramatically larger & punchier than normal hit (shake, particle count, >=28px callout with pop-scale, and burst geometry)', () => {
    const hitDir = new BattleVfxDirector();
    const critDir = new BattleVfxDirector();

    hitDir.trigger(
      makeEvent({ id: 'cmp_impact', kind: 'hit', value: 34, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
    );
    critDir.trigger(
      makeEvent({ id: 'cmp_impact', kind: 'crit', value: 88, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
    );

    // 1. Strictly more particles on crit (20 vs 8)
    expect(hitDir.getActiveParticleCount()).toBe(8);
    expect(critDir.getActiveParticleCount()).toBe(20);
    expect(critDir.getActiveParticleCount()).toBeGreaterThan(hitDir.getActiveParticleCount() * 2);

    // 2. Strictly larger camera shake at t=0 and integrated over 200ms (while staying <= 6px per axis)
    const hitShake0 = hitDir.getCameraOffset();
    const critShake0 = critDir.getCameraOffset();
    expect(Math.hypot(critShake0.x, critShake0.y)).toBeGreaterThan(
      Math.hypot(hitShake0.x, hitShake0.y) * 1.8,
    );
    expect(Math.abs(critShake0.x)).toBeLessThanOrEqual(6);
    expect(Math.abs(critShake0.y)).toBeLessThanOrEqual(6);

    // 3. Larger burst geometry & bigger bouncy >=28px callout with elastic pop-scale (> 1.25x at t=50ms)
    hitDir.update(0.05);
    critDir.update(0.05);

    const hitWorld = createDetailedRecorder();
    const critWorld = createDetailedRecorder();
    hitDir.draw(hitWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    critDir.draw(critWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanFrame(hitWorld);
    assertCleanFrame(critWorld);
    expect(critWorld.fills.length).toBeGreaterThan(hitWorld.fills.length + 10);
    const maxCritArc = Math.max(0, ...critWorld.arcs.map((a) => a.radius));
    const maxHitArc = Math.max(0, ...hitWorld.arcs.map((a) => a.radius));
    expect(maxCritArc, 'crit expanding shockwave ring must be strictly larger than normal hit').toBeGreaterThan(
      maxHitArc + 12,
    );

    const hitOverlay = createDetailedRecorder();
    const critOverlay = createDetailedRecorder();
    hitDir.draw(hitOverlay.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    critDir.draw(critOverlay.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanFrame(hitOverlay);
    assertCleanFrame(critOverlay);

    const hitFontPx = hitOverlay.texts.find((t) => t.op === 'fillText')?.fontSize ?? 0;
    const critFontPx = critOverlay.texts.find((t) => t.op === 'fillText')?.fontSize ?? 0;
    expect(hitFontPx).toBe(20);
    expect(critFontPx).toBeGreaterThanOrEqual(28);
    expect(critFontPx).toBeGreaterThan(hitFontPx);

    const hitCalloutScale = hitOverlay.scales[0]?.x ?? 1;
    const critCalloutScale = critOverlay.scales[0]?.x ?? 1;
    expect(critCalloutScale, 'crit callout must have snappy elastic pop-scale > 1.25x').toBeGreaterThan(1.25);
    expect(critCalloutScale).toBeGreaterThan(hitCalloutScale);
  });

  it('makes shield_break the heaviest tactical payoff (strongest shake, >=22 hex shards, fracture lightning bolts, and >=24px pop-scale 破盾 callout)', () => {
    const critDir = new BattleVfxDirector();
    const breakDir = new BattleVfxDirector();

    critDir.trigger(
      makeEvent({ id: 'cmp_break_vs_crit', kind: 'crit', value: 78, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
    );
    breakDir.trigger(
      makeEvent({ id: 'cmp_break_vs_crit', kind: 'shield_break', value: null }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );

    // Strictly larger camera shake than crit (both peak & sustained) while respecting <= 6px cap
    const critOff0 = critDir.getCameraOffset();
    const breakOff0 = breakDir.getCameraOffset();
    expect(Math.hypot(breakOff0.x, breakOff0.y)).toBeGreaterThan(Math.hypot(critOff0.x, critOff0.y));
    expect(Math.abs(breakOff0.x)).toBeLessThanOrEqual(6);
    expect(Math.abs(breakOff0.y)).toBeLessThanOrEqual(6);

    // >= 22 flying hex_shard barrier fragments (24)
    expect(breakDir.getActiveParticleCount()).toBeGreaterThanOrEqual(22);

    // Advance 50ms and verify fracture lightning bolt geometry + >=24px 破盾 pop-scale callout
    breakDir.update(0.05);
    const worldRec = createDetailedRecorder();
    const overlayRec = createDetailedRecorder();
    breakDir.draw(worldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    breakDir.draw(overlayRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanFrame(worldRec);
    assertCleanFrame(overlayRec);

    // 6 jagged fracture lightning bolts (3+ segments each) + 6 fractured hex sides + 24 hex_shards (5 lineTo each)
    expect(worldRec.lineTos).toBeGreaterThanOrEqual(140);
    expect(worldRec.arcs.length).toBeGreaterThanOrEqual(3);

    const breakText = overlayRec.texts.find((t) => t.op === 'fillText' && t.text === '破盾');
    expect(breakText).toBeDefined();
    expect(breakText!.fontSize).toBeGreaterThanOrEqual(24);
    expect(overlayRec.scales[0]?.x ?? 1).toBeGreaterThan(1.25);
  });

  it('boosts creature hit-flash warmth without pure white and layers target-localized impact_flash across hitstop/recoil while keeping VFX_TIMING_MS locked', () => {
    // Locked timing constants must remain untouched
    expect(VFX_TIMING_MS.hitFlash).toBe(33);
    expect(VFX_TIMING_MS.hitstopLight).toBe(45);
    expect(VFX_TIMING_MS.hitstopCrit).toBe(75);
    expect(VFX_TIMING_MS.hitstopBreak).toBe(95);

    // Creature silhouette flash gradient boosted to vivid warm ivory-gold (>= 0.85 peak alpha, zero pure #FFFFFF)
    const spec: CreatureRenderSpec = {
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      hitFlash: 1,
    };
    const creatureRec = createDetailedRecorder();
    drawCreature(creatureRec.ctx, spec, 64, 64, 128, 0.25);
    assertCleanFrame(creatureRec);
    const flashGrad = creatureRec.gradients.find(
      (g) =>
        g.kind === 'radial' &&
        g.stops.some((s) => s.color.includes('255, 246, 223') || s.color.includes('0.940')),
    );
    expect(flashGrad, 'Expected boosted high-impact warm ivory-gold hit-flash radial gradient').toBeDefined();

    // Target-localized impact_flash keeps target visibly popping at t=40ms (after 33ms unit hitFlash clears)
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'ev_impact_flash_pop', kind: 'crit', value: 64 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
    );
    dir.update(0.04); // 40ms > 33ms unit hitFlash, inside 75ms crit hitstop
    expect(dir.getUnitTransform('foe_1').hitFlash).toBe(0);
    const rec40 = createDetailedRecorder();
    dir.draw(rec40.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanFrame(rec40);
    expect(
      rec40.gradients.some((g) => g.kind === 'radial'),
      'Expected target-localized impact_flash radial glow burst at t=40ms',
    ).toBe(true);
  });

  it('delivers weightier defeat collapse ring + >=22 rising ash/spirit elements and upgraded bind_success shockwaves + >=24 particles within 80-slot cap', () => {
    // 1. triggerUnitDefeat: 10 pooled filled ash/shard particles + defeat_ring collapse ring + 16 rising glowing spirit motes (>= 26 rising elements!)
    const defeatDir = new BattleVfxDirector();
    defeatDir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0);
    expect(defeatDir.getActiveParticleCount()).toBe(10);

    defeatDir.update(0.06);
    const defWorld = createDetailedRecorder();
    defeatDir.draw(defWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanFrame(defWorld);
    // Collapse ring draws ground seal ellipses & rising spirit motes + 10 filled ash/shard particles
    expect(defWorld.ellipses, 'defeat_ring must draw soul-seal collapse ellipses').toBeGreaterThanOrEqual(2);
    expect(defWorld.fills.length).toBe(10);
    // 10 stroked+filled pooled particles + collapse ring strokes + 16 rising glowing spirit motes => strokes >= 30
    expect(
      defWorld.strokes,
      'defeat must emit collapse ring + 16 rising spirit motes alongside 10 pooled ash/shard particles',
    ).toBeGreaterThanOrEqual(30);

    // Terminal defeat pose remains intact
    defeatDir.update(0.38);
    const terminal = defeatDir.getUnitTransform('foe_1');
    expect(terminal.offsetY).toBeCloseTo(DEFEAT_TERMINAL_POSE.offsetY, 2);
    expect(terminal.alpha).toBeCloseTo(DEFEAT_TERMINAL_POSE.alpha, 2);

    // 2. triggerBindSuccess: >=24 particles (28), <=80 cap, rich concentric resonance shockwave rings
    const bindDir = new BattleVfxDirector();
    bindDir.trigger(
      makeEvent({ id: 'ev_climax_bind', kind: 'bind_success', targetId: 'foe_1', value: 88 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: { x: 1060, y: 24 } },
    );
    expect(bindDir.getActiveParticleCount()).toBeGreaterThanOrEqual(24);
    expect(bindDir.getActiveParticleCount()).toBeLessThanOrEqual(80);

    bindDir.update(0.12);
    const bindWorld = createDetailedRecorder();
    bindDir.draw(bindWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanFrame(bindWorld);
    // Upgraded seal emits 3 concentric resonance shockwave rings + 8-ray starburst
    expect(bindWorld.arcs.length, 'bind_success must emit multi-ring concentric resonance shockwaves').toBeGreaterThanOrEqual(3);
    expect(bindWorld.lineTos, 'bind_success must emit starburst rays & rich seal geometry').toBeGreaterThanOrEqual(16);
  });

  it('preserves strict reducedMotion guarantees (0 shake, 0 hitFlash, 0 particle fills, no impact_flash strobes, scale(1,1) callouts)', () => {
    const rm = new BattleVfxDirector({ reducedMotion: true });
    rm.trigger(
      makeEvent({ id: 'rm_crit', kind: 'crit', value: 92 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    rm.trigger(
      makeEvent({ id: 'rm_break', kind: 'shield_break', value: null }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );

    expect(rm.getCameraOffset()).toEqual({ x: 0, y: 0 });
    expect(rm.getUnitTransform('foe_1').hitFlash).toBe(0);

    rm.update(0.05);
    expect(rm.getCameraOffset()).toEqual({ x: 0, y: 0 });
    expect(rm.getUnitTransform('foe_1').hitFlash).toBe(0);

    const rmWorld = createDetailedRecorder();
    const rmOverlay = createDetailedRecorder();
    rm.draw(rmWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rm.draw(rmOverlay.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanFrame(rmWorld);
    assertCleanFrame(rmOverlay);

    // No impact_flash radial glow strobe in reducedMotion
    expect(rmWorld.gradients.some((g) => g.kind === 'radial')).toBe(false);
    // All callouts stay gentle fade-in-place at scale(1, 1)
    for (const sc of rmOverlay.scales) {
      expect(sc).toEqual({ x: 1, y: 1 });
    }

    // Defeat under reducedMotion emits strictly 0 fill() calls
    const rmDefeat = new BattleVfxDirector({ reducedMotion: true });
    rmDefeat.triggerUnitDefeat('foe_2', BATTLE_STAGE_SLOTS.foeFront, 0);
    rmDefeat.update(0.05);
    const rmDefWorld = createDetailedRecorder();
    rmDefeat.draw(rmDefWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanFrame(rmDefWorld);
    expect(rmDefWorld.fills.length).toBe(0);
  });

  it('prewarms cleanly and steps all 5 elements + null fallback across crits, minimal Canvas2D contexts, and full expiry with zero NaN or leaks', () => {
    const elementsAndNull: readonly (ElementId | undefined)[] = [...ALL_ELEMENTS, undefined];
    for (const element of elementsAndNull) {
      const dir = new BattleVfxDirector();
      dir.prewarm(VIEWPORT.width, VIEWPORT.height);
      dir.trigger(
        makeEvent({ id: `full_crit_${element ?? 'none'}`, kind: 'crit', value: 75 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          ...(element !== undefined ? { element } : {}),
        },
      );
      for (let frame = 0; frame < 60; frame += 1) {
        const rec = createDetailedRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
        assertCleanFrame(rec);
        dir.update(0.016);
      }
      expect(dir.getActiveEffectCount()).toBe(0);
      expect(dir.getActiveParticleCount()).toBe(0);
      expect(dir.getHitstopRemainingMs()).toBe(0);
      expect(dir.getCameraOffset()).toEqual({ x: 0, y: 0 });
    }

    // Minimal Canvas2D context lacking optional bezierCurveTo/quadraticCurveTo/ellipse/createRadialGradient
    const minDir = new BattleVfxDirector();
    for (const element of ALL_ELEMENTS) {
      minDir.trigger(
        makeEvent({ id: `min_el_${element}`, kind: 'hit', value: 24 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element },
      );
    }
    minDir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0);
    minDir.update(0.05);

    let depth = 0;
    let minDepth = 0;
    let opsCount = 0;
    const minimalCtx = {
      fillStyle: '#000',
      strokeStyle: '#000',
      font: '12px sans-serif',
      globalAlpha: 1,
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      textAlign: 'start',
      textBaseline: 'alphabetic',
      save() { depth += 1; opsCount += 1; },
      restore() { depth -= 1; if (depth < minDepth) minDepth = depth; opsCount += 1; },
      translate() { opsCount += 1; },
      scale() { opsCount += 1; },
      rotate() { opsCount += 1; },
      beginPath() { opsCount += 1; },
      closePath() { opsCount += 1; },
      moveTo() { opsCount += 1; },
      lineTo() { opsCount += 1; },
      arc() { opsCount += 1; },
      stroke() { opsCount += 1; },
      fill() { opsCount += 1; },
      fillRect() { opsCount += 1; },
      strokeRect() { opsCount += 1; },
      fillText() { opsCount += 1; },
      strokeText() { opsCount += 1; },
    } as unknown as CanvasRenderingContext2D;

    minDir.draw(minimalCtx, VIEWPORT.width, VIEWPORT.height);
    expect(depth).toBe(0);
    expect(minDepth).toBe(0);
    expect(opsCount).toBeGreaterThan(80);
  });
});
