import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import {
  buildSkillVfxCatalog,
  classifySkillVfxProfile,
  resolveSimEventSkillId,
} from '../src/render/fxSkillCatalog';
import { PALETTE, withAlpha, type ElementId } from '../src/render/palette';
import { drawUnitStatusAuras } from '../src/render/statusAura';
import {
  BattleVfxDirector,
  type MutableUnitVfxTransform,
  type VfxTriggerContext,
} from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  drawCastSigil,
  drawEarthStrike,
  drawElementProjectile,
  drawElementResidue,
  drawFireStrike,
  drawMetalStrike,
  drawUltimateSealRing,
  drawWaterStrike,
  drawWoodStrike,
  getElementalDrawOptions,
  isBackRowX,
  resolveIvoryAlpha,
  targetRowScale,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import type { SimEvent, SkillDef } from '../src/sim/index';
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
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
}

interface RecordedEllipse {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRx: number;
  readonly worldRy: number;
}

interface PaintOpRecord {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: PaintStyle;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
}

interface AffineMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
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

interface ElementFxRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly arcs: RecordedArc[];
  readonly recordedEllipses: RecordedEllipse[];
  readonly paints: PaintOpRecord[];
  readonly rotations: number[];
  readonly worldPts: Point2D[];
  readonly quadCtrlPts: Point2D[];
  readonly ellipses: number;
  readonly beziers: number;
  readonly quadratics: number;
  readonly lineTos: number;
  readonly radialGradients: number;
  readonly fills: PaintStyle[];
  readonly fillRects: Array<{ readonly w: number; readonly h: number; readonly fillStyle: PaintStyle }>;
  readonly strokes: number;
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

function parseColorAlpha(style: PaintStyle): number {
  if (typeof style !== 'string') {
    let maxStop = 0;
    for (const s of style.stops) {
      const a = parseColorAlpha(s.color);
      if (a > maxStop) maxStop = a;
    }
    return maxStop;
  }
  const rgba = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  if (rgba?.[1]) {
    return Number(rgba[1]);
  }
  return 1;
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

function isWarmIvoryStyle(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isWarmIvoryStyle(s.color));
  }
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  return low === '#fff6df' || low.startsWith('rgba(255,246,223,') || low === 'rgb(255,246,223)';
}

function createRecorder(minimal = false): ElementFxRecorder {
  const opNames: string[] = [];
  const arcs: RecordedArc[] = [];
  const recordedEllipses: RecordedEllipse[] = [];
  const paints: PaintOpRecord[] = [];
  const rotations: number[] = [];
  const worldPts: Point2D[] = [];
  const quadCtrlPts: Point2D[] = [];
  const fills: PaintStyle[] = [];
  const fillRects: Array<{ readonly w: number; readonly h: number; readonly fillStyle: PaintStyle }> = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let ellipses = 0;
  let beziers = 0;
  let quadratics = 0;
  let lineTos = 0;
  let strokes = 0;
  let radialGradients = 0;

  let m: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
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
  const stack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: m.a * x + m.c * y + m.e,
    y: m.b * x + m.d * y + m.f,
  });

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
    opNames.push(`${kind}Gradient`);
    if (kind === 'radial') {
      radialGradients += 1;
    }
    return grad;
  };

  const ctxObj: Record<string, unknown> = {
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
      stack.push({ state: { ...state }, mat: { ...m } });
      opNames.push('save');
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        state = prev.state;
        m = prev.mat;
      }
      opNames.push('restore');
    },
    translate(tx: number, ty: number) {
      checkFinite('translate', [tx, ty]);
      m = { ...m, e: m.a * tx + m.c * ty + m.e, f: m.b * tx + m.d * ty + m.f };
      opNames.push('translate');
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', [sx, sy]);
      m = { ...m, a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy };
      opNames.push('scale');
    },
    rotate(ang: number) {
      checkFinite('rotate', [ang]);
      rotations.push(ang);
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
      opNames.push('rotate');
    },
    beginPath() {
      opNames.push('beginPath');
    },
    closePath() {
      opNames.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      worldPts.push(toWorld(x, y));
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      lineTos += 1;
      worldPts.push(toWorld(x, y));
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      if (r < 0) domainViolations.push(`arc negative radius: ${r}`);
      const wCenter = toWorld(x, y);
      const scaleFactor = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      arcs.push({ x, y, radius: r, worldX: wCenter.x, worldY: wCenter.y, worldRadius: r * scaleFactor });
      opNames.push('arc');
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite('rect', [x, y, w, h]);
      opNames.push('rect');
    },
    clip() {
      opNames.push('clip');
    },
    stroke() {
      strokes += 1;
      paints.push({
        op: 'stroke',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
      });
      opNames.push('stroke');
    },
    fill() {
      fills.push(state.fillStyle);
      paints.push({
        op: 'fill',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
      });
      opNames.push('fill');
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
      strokes += 1;
      paints.push({
        op: 'strokeRect',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
      });
      opNames.push('strokeRect');
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      fillRects.push({ w, h, fillStyle: state.fillStyle });
      paints.push({
        op: 'fillRect',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
      });
      opNames.push('fillRect');
    },
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite('clearRect', [x, y, w, h]);
      opNames.push('clearRect');
    },
    fillText(text: string, x: number, y: number) {
      checkFinite('fillText', [x, y]);
      void text;
      opNames.push('fillText');
    },
    strokeText(text: string, x: number, y: number) {
      checkFinite('strokeText', [x, y]);
      void text;
      opNames.push('strokeText');
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      return makeGrad('linear', [x0, y0, x1, y1]);
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      return makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
    },
  };

  if (!minimal) {
    ctxObj.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ) => {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse negative radius: ${rx},${ry}`);
      const wCenter = toWorld(x, y);
      const scaleX = Math.hypot(m.a, m.b);
      const scaleY = Math.hypot(m.c, m.d);
      recordedEllipses.push({
        worldX: wCenter.x,
        worldY: wCenter.y,
        worldRx: rx * scaleX,
        worldRy: ry * scaleY,
      });
      ellipses += 1;
      opNames.push('ellipse');
    };
    ctxObj.bezierCurveTo = (
      c1x: number,
      c1y: number,
      c2x: number,
      c2y: number,
      x: number,
      y: number,
    ) => {
      checkFinite('bezierCurveTo', [c1x, c1y, c2x, c2y, x, y]);
      beziers += 1;
      worldPts.push(toWorld(x, y));
      opNames.push('bezierCurveTo');
    };
    ctxObj.quadraticCurveTo = (cx: number, cy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cx, cy, x, y]);
      quadratics += 1;
      quadCtrlPts.push(toWorld(cx, cy));
      worldPts.push(toWorld(x, y));
      opNames.push('quadraticCurveTo');
    };
    ctxObj.setLineDash = (seg: readonly number[]) => {
      checkFinite('setLineDash', seg);
    };
    ctxObj.measureText = (text: string) => ({ width: text.length * 10 });
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opNames,
    arcs,
    recordedEllipses,
    paints,
    rotations,
    worldPts,
    quadCtrlPts,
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
    get radialGradients() {
      return radialGradients;
    },
    fills,
    fillRects,
    get strokes() {
      return strokes;
    },
    nonFiniteCalls,
    domainViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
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

function assertCleanCanvas(rec: ElementFxRecorder): void {
  expect(rec.saveDepth()).toBe(0);
  expect(rec.minSaveDepth()).toBe(0);
  expect(rec.nonFiniteCalls).toEqual([]);
  expect(rec.domainViolations).toEqual([]);
  for (const f of rec.fills) {
    expect(isPureWhite(f), 'Pure white fill is forbidden').toBe(false);
  }
  for (const r of rec.fillRects) {
    expect(isPureWhite(r.fillStyle), 'Pure white fillRect is forbidden').toBe(false);
  }
}

describe('fxSkillCatalog — pure read-only skill tier & element classification', () => {
  it('classifies CONTENT_PACK.skills across light / heavy / ultimate tiers and extracts real skill elements', () => {
    const catalog = buildSkillVfxCatalog(CONTENT_PACK.skills);
    expect(catalog.size).toBe(CONTENT_PACK.skills.length);

    expect(catalog.get('corrode_spore')).toEqual({
      skillId: 'corrode_spore',
      element: 'wood',
      tier: 'light',
      isAoe: false,
      isDetonate: false,
      isMultiHit: false,
      piercesShield: false,
    });
    expect(catalog.get('echo_bell')?.tier).toBe('light');
    expect(catalog.get('echo_bell')?.isMultiHit).toBe(true);
    expect(catalog.get('corrode_rend')?.tier).toBe('heavy');
    expect(catalog.get('seal_shackle')?.tier).toBe('heavy');
    expect(catalog.get('corrode_miasma')?.tier).toBe('ultimate');
    expect(catalog.get('corrode_miasma')?.isAoe).toBe(true);
    expect(catalog.get('corrode_bloom')?.isDetonate).toBe(true);
    expect(catalog.get('seal_cinnabar')).toEqual({
      skillId: 'seal_cinnabar',
      element: 'fire',
      tier: 'ultimate',
      isAoe: false,
      isDetonate: true,
      isMultiHit: false,
      piercesShield: true,
    });

    // Cross-element skill lookup: fire species owning earth skill seal_etch resolves 'earth'
    const crossElementPair = CONTENT_PACK.species.flatMap((sp) =>
      sp.skillIds
        .map((skillId) => ({ species: sp, profile: catalog.get(skillId) }))
        .filter((pair) => pair.profile !== undefined && pair.profile.element !== pair.species.element),
    );
    expect(crossElementPair.length).toBeGreaterThan(0);
    const sealEtchFireCaster = crossElementPair.find(
      (p) => p.species.element === 'fire' && p.profile!.skillId === 'seal_etch',
    );
    expect(sealEtchFireCaster?.profile?.element).toBe('earth');

    // Exact synthetic tier boundaries & null-effect resilience
    const baseSkill: SkillDef = {
      id: 'synth_base',
      name: '试技',
      description: 'test',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 144,
      cost: { type: 'none', amount: 0 },
    };
    expect(classifySkillVfxProfile(baseSkill).tier).toBe('light');
    expect(classifySkillVfxProfile({ ...baseSkill, power: 145 }).tier).toBe('heavy');
    expect(classifySkillVfxProfile({ ...baseSkill, power: 199 }).tier).toBe('heavy');
    expect(classifySkillVfxProfile({ ...baseSkill, power: 200 }).tier).toBe('ultimate');
    expect(
      classifySkillVfxProfile({ ...baseSkill, power: 100, cost: { type: 'hp_pct', amount: 1000 } }).tier,
    ).toBe('heavy');
    expect(
      classifySkillVfxProfile({ ...baseSkill, power: 100, cost: { type: 'charge', amount: 1 } }).tier,
    ).toBe('heavy');
    expect(
      classifySkillVfxProfile({ ...baseSkill, power: 100, cost: { type: 'charge', amount: 2 } }).tier,
    ).toBe('ultimate');
    expect(
      classifySkillVfxProfile({ ...baseSkill, power: 80, target: 'enemy_all', cost: { type: 'none', amount: 0 } }).tier,
    ).toBe('light');
    expect(
      classifySkillVfxProfile({ ...baseSkill, power: 80, target: 'enemy_all', cost: { type: 'cooldown', amount: 1 } }).tier,
    ).toBe('ultimate');

    const malformedSkill = {
      ...baseSkill,
      effects: [null, undefined, { kind: 'damage', power: 10, hits: 2 }],
    } as unknown as SkillDef;
    expect(classifySkillVfxProfile(malformedSkill).isMultiHit).toBe(true);
    expect(buildSkillVfxCatalog(null as unknown as SkillDef[]).size).toBe(0);
  });

  it('resolveSimEventSkillId parses sim_<tick>_<idx>, trims whitespace, and guards malformed inputs', () => {
    const events: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: 'ally_1',
        targetUid: 'foe_1',
        skillId: 'seal_cinnabar',
        damage: 42,
        relation: 'advantage',
        isCrit: false,
        blockedByShield: 0,
      },
      {
        type: 'attack_missed',
        actorUid: 'foe_1',
        targetUid: 'ally_1',
        skillId: 'echo_bell',
      },
      {
        type: 'heal_resolved',
        actorUid: 'ally_1',
        targetUid: 'ally_1',
        amount: 16,
        resultingHp: 60,
      },
    ];

    expect(resolveSimEventSkillId('sim_12_0', events)).toBe('seal_cinnabar');
    expect(resolveSimEventSkillId('sim_0_1', events)).toBe('echo_bell');
    expect(resolveSimEventSkillId('sim_12_2', events)).toBeNull();
    expect(resolveSimEventSkillId('sim_12_3', events)).toBeNull();
    expect(resolveSimEventSkillId('sim_12_-1', events)).toBeNull();
    expect(resolveSimEventSkillId('sim_12_1.5', events)).toBeNull();
    expect(resolveSimEventSkillId('sim_12_abc', events)).toBeNull();
    expect(resolveSimEventSkillId('ev_0', events)).toBeNull();
    expect(resolveSimEventSkillId('', events)).toBeNull();
    expect(resolveSimEventSkillId(null as unknown as string, events)).toBeNull();
    expect(resolveSimEventSkillId('sim_12_0', null as unknown as SimEvent[])).toBeNull();

    const trimmedEvents = [
      null,
      { type: 'attack_resolved', skillId: '   ' },
      { type: 'attack_resolved', skillId: '  seal_cinnabar  ' },
      { type: 'attack_missed', skillId: '\techo_bell\n' },
    ] as unknown as SimEvent[];
    expect(resolveSimEventSkillId('sim_5_0', trimmedEvents)).toBeNull();
    expect(resolveSimEventSkillId('sim_5_1', trimmedEvents)).toBeNull();
    expect(resolveSimEventSkillId('sim_5_2', trimmedEvents)).toBe('seal_cinnabar');
    expect(resolveSimEventSkillId('sim_5_3', trimmedEvents)).toBe('echo_bell');
  });
});

describe('WuXing 4-Phase Elemental Hit Choreography', () => {
  it('renders 5 pairwise-distinct geometric signatures at t=0ms, t=90ms, and residue-only t=360ms with metal strictly 0 beziers', () => {
    for (const sampleDtSec of [0, 0.09, 0.36]) {
      const sigs = new Map<ElementId, string>();
      for (const element of ALL_ELEMENTS) {
        const dir = new BattleVfxDirector();
        dir.trigger(
          makeEvent({ id: 'choreo_seed', kind: 'hit', value: 30, effectiveness: 'neutral' }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'light',
          },
        );
        if (sampleDtSec > 0) {
          dir.update(sampleDtSec);
        }
        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec);
        expect(rec.opNames.length, `${element} at t=${sampleDtSec * 1000}ms must draw visibly`).toBeGreaterThan(4);
        sigs.set(element, rec.opNames.join(','));

        if (element === 'metal') {
          expect(
            rec.beziers,
            `metal must use strictly 0 bezierCurveTo calls at t=${sampleDtSec * 1000}ms`,
          ).toBe(0);
        }
      }

      expect(
        new Set(sigs.values()).size,
        `Expected 5 distinct structural signatures at t=${sampleDtSec * 1000}ms`,
      ).toBe(5);
    }

    // Coincident sourcePos === targetPos never produces NaN or domain errors
    for (const element of ALL_ELEMENTS) {
      const coinDir = new BattleVfxDirector();
      coinDir.trigger(
        makeEvent({ id: `coin_${element}`, kind: 'hit', value: 24 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.foeFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          skillTier: 'ultimate',
        },
      );
      const rec = createRecorder();
      coinDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec);
    }
  });

  it('escalates strictly light < heavy < ultimate across all 5 elements (particles, shake, geometry, residue) and promotes isDetonate without skillTier', () => {
    for (const element of ALL_ELEMENTS) {
      const counts: number[] = [];
      const particles: number[] = [];
      const shakes: number[] = [];

      for (const tier of ['light', 'heavy', 'ultimate'] as const) {
        const d = new BattleVfxDirector();
        d.trigger(
          makeEvent({ id: `tier_prog_${element}`, kind: 'hit', value: 42, effectiveness: 'neutral' }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: tier,
          },
        );
        particles.push(d.getActiveParticleCount());
        shakes.push(Math.hypot(d.getCameraOffset().x, d.getCameraOffset().y));
        d.update(0.09);
        const rec = createRecorder();
        d.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec);
        counts.push(rec.strokes + rec.fills.length);
        if (element === 'metal') {
          expect(rec.beziers).toBe(0);
        }
      }

      expect(particles).toEqual([8, 11, 15]);
      expect(shakes[0]!).toBeLessThan(shakes[1]!);
      expect(shakes[1]!).toBeLessThan(shakes[2]!);
      expect(counts[0]!, `${element} heavy must draw richer geometry than light`).toBeLessThan(counts[1]!);
      expect(counts[1]!, `${element} ultimate must draw richer geometry than heavy`).toBeLessThan(counts[2]!);

      // Residue persistence: light (440ms) expires before t=600ms while ultimate (760ms) persists cleanly
      const lightDir = new BattleVfxDirector();
      const ultDir = new BattleVfxDirector();
      const baseCtx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element,
      };
      lightDir.trigger(makeEvent({ id: `res_${element}`, kind: 'hit', value: 30 }), { ...baseCtx, skillTier: 'light' });
      ultDir.trigger(makeEvent({ id: `res_${element}`, kind: 'hit', value: 30 }), { ...baseCtx, skillTier: 'ultimate' });
      lightDir.update(0.6);
      ultDir.update(0.6);
      const lightLate = createRecorder();
      const ultLate = createRecorder();
      lightDir.draw(lightLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      ultDir.draw(ultLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(lightLate);
      assertCleanCanvas(ultLate);
      expect(lightLate.opNames).toEqual(['save', 'restore']);
      expect(ultLate.opNames.length).toBeGreaterThan(4);
    }

    // isDetonate: true without skillTier promotes cleanly to ultimate particles (15) & 760ms residue
    const detDir = new BattleVfxDirector();
    detDir.trigger(
      makeEvent({ id: 'det_no_tier', kind: 'hit', value: 68, effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        isDetonate: true,
      },
    );
    expect(detDir.getActiveParticleCount()).toBe(15);
    detDir.update(0.6);
    const detLate = createRecorder();
    detDir.draw(detLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(detLate);
    expect(detLate.opNames.length).toBeGreaterThan(4);
  });

  it('keeps foe->ally (dx < 0) earth pillars and water wave crests upright, applies back-row 0.74x scaling, and deduplicates AoE cast_sigil', () => {
    // 1. Earth foe -> ally projectile: mid-lane stone spikes sit on floor (y ~ 340) and erupt UPWARD
    const earthDir = new BattleVfxDirector();
    earthDir.trigger(
      makeEvent({ id: 'orient_earth', kind: 'hit', value: 30 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'earth',
        skillTier: 'heavy',
      },
    );
    earthDir.update(0.06);
    const earthRec = createRecorder();
    earthDir.draw(earthRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(earthRec);
    const midLaneEarthPts = earthRec.worldPts.filter(
      (p) => p.x > BATTLE_STAGE_SLOTS.allyFront.x + 80 && p.x < BATTLE_STAGE_SLOTS.foeFront.x - 80,
    );
    expect(midLaneEarthPts.length).toBeGreaterThanOrEqual(8);
    const earthFloorY = BATTLE_STAGE_SLOTS.foeFront.y + 28; // 340
    expect(Math.max(...midLaneEarthPts.map((p) => p.y))).toBeLessThanOrEqual(earthFloorY + 12);
    expect(Math.max(...midLaneEarthPts.map((p) => p.y))).toBeGreaterThanOrEqual(earthFloorY - 4);
    expect(Math.min(...midLaneEarthPts.map((p) => p.y))).toBeLessThan(earthFloorY - 12);

    // 2. Water foe -> ally projectile: mid-lane wave crest control points arch SKYWARD (worldY < sourceY)
    const waterDir = new BattleVfxDirector();
    waterDir.trigger(
      makeEvent({ id: 'orient_water', kind: 'hit', value: 30 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'water',
        skillTier: 'heavy',
      },
    );
    waterDir.update(0.06);
    const waterRec = createRecorder();
    waterDir.draw(waterRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(waterRec);
    const midLaneWaterCtrls = waterRec.quadCtrlPts.filter(
      (p) => p.x > BATTLE_STAGE_SLOTS.allyFront.x + 80 && p.x < BATTLE_STAGE_SLOTS.foeFront.x - 80,
    );
    expect(midLaneWaterCtrls.length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...midLaneWaterCtrls.map((p) => p.y))).toBeLessThan(BATTLE_STAGE_SLOTS.foeFront.y - 18);

    // 3. Back-row 0.74x scaling & back-row detection helpers
    expect(isBackRowX(BATTLE_STAGE_SLOTS.allyBack.x)).toBe(true);
    expect(isBackRowX(BATTLE_STAGE_SLOTS.foeBack.x)).toBe(true);
    expect(isBackRowX(BATTLE_STAGE_SLOTS.allyFront.x)).toBe(false);
    expect(isBackRowX(BATTLE_STAGE_SLOTS.foeFront.x)).toBe(false);
    expect(targetRowScale(BATTLE_STAGE_SLOTS.foeBack)).toBe(0.74);
    expect(targetRowScale(BATTLE_STAGE_SLOTS.foeFront)).toBe(1);

    const frontDir = new BattleVfxDirector();
    const backDir = new BattleVfxDirector();
    frontDir.trigger(makeEvent({ id: 'row_cmp', kind: 'hit', value: 45 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      skillTier: 'ultimate',
    });
    backDir.trigger(makeEvent({ id: 'row_cmp', kind: 'hit', value: 45 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBack,
      element: 'fire',
      skillTier: 'ultimate',
    });
    const frontStrike = (
      frontDir as unknown as { stageEffects: Array<{ kind: string; scale: number; isBackRow?: boolean }> }
    ).stageEffects.find((e) => e.kind === 'strike_arc')!;
    const backStrike = (
      backDir as unknown as { stageEffects: Array<{ kind: string; scale: number; isBackRow?: boolean }> }
    ).stageEffects.find((e) => e.kind === 'strike_arc')!;
    expect(frontStrike.isBackRow).toBe(false);
    expect(backStrike.isBackRow).toBe(true);
    expect(backStrike.scale).toBeCloseTo(frontStrike.scale * 0.74, 4);
    expect(frontStrike.scale).toBeLessThanOrEqual(1.45);

    // 4. 3-target AoE deduplicates caster cast_sigil (1 cast_sigil, 3 projectiles, 3 strikes, 3 residues) & scales particles 0.65x
    const aoeDir = new BattleVfxDirector();
    const foeSlots: readonly Point2D[] = [
      BATTLE_STAGE_SLOTS.foeFront,
      BATTLE_STAGE_SLOTS.foeBackSlots[0],
      BATTLE_STAGE_SLOTS.foeBackSlots[1],
    ];
    for (let i = 0; i < foeSlots.length; i += 1) {
      aoeDir.trigger(
        makeEvent({ id: `aoe_hit_${i}`, kind: 'hit', targetId: `foe_${i + 1}`, value: 36 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: foeSlots[i],
          element: 'water',
          skillTier: 'ultimate',
          isAoe: true,
        },
      );
    }
    const aoeEffects = (aoeDir as unknown as { stageEffects: Array<{ kind: string; scale: number }> }).stageEffects;
    expect(aoeEffects.filter((e) => e.kind === 'cast_sigil').length).toBe(1);
    expect(aoeEffects.filter((e) => e.kind === 'element_projectile').length).toBe(3);
    expect(aoeEffects.filter((e) => e.kind === 'strike_arc').length).toBe(3);
    expect(aoeEffects.filter((e) => e.kind === 'element_residue').length).toBe(3);
    // Ultimate 15 * 0.65 -> 10 particles per target => 30 total (vs 45 unscaled)
    expect(aoeDir.getActiveParticleCount()).toBe(30);
  });
});

describe('reducedMotion & reducedStimulus Full-Timeline Suppression + Minimal Mock Safety', () => {
  it('suppresses time-varying rotation/flicker and caps fill alpha <= 0.25 across full timeline in reducedMotion (static & dynamic toggle)', () => {
    for (const useDynamicToggle of [false, true]) {
      for (const element of ALL_ELEMENTS) {
        const dir = useDynamicToggle ? new BattleVfxDirector() : new BattleVfxDirector({ reducedMotion: true });
        if (useDynamicToggle) {
          dir.setReducedMotion(true);
        }
        dir.trigger(
          makeEvent({ id: `rm_hit_${element}`, kind: 'hit', value: 52, effectiveness: 'neutral' }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'ultimate',
            isDetonate: true,
          },
        );

        const rec0 = createRecorder();
        dir.draw(rec0.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec0);

        dir.update(0.09);
        const rec90 = createRecorder();
        dir.draw(rec90.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec90);

        // Zero time-varying rotation drift between t=0ms and t=90ms!
        expect(rec90.rotations, `${element} (dyn=${useDynamicToggle}) must freeze rotations`).toEqual(
          rec0.rotations,
        );

        // Every fill effective alpha <= 0.25 and WARM_IVORY_GLOW <= 0.25 across both frames
        for (const p of [...rec0.paints, ...rec90.paints]) {
          if (p.op === 'fill') {
            expect(
              p.effectiveAlpha,
              `reducedMotion ${element} fill alpha must be <= 0.25`,
            ).toBeLessThanOrEqual(0.25 + 1e-4);
          }
          if (isWarmIvoryStyle(p.style)) {
            expect(
              p.effectiveAlpha,
              `reducedMotion ${element} WARM_IVORY_GLOW alpha must be <= 0.25`,
            ).toBeLessThanOrEqual(0.25 + 1e-4);
          }
        }

        // Residue phase (t=360ms): strictly 0 fills and >= 1 calm stroke
        dir.update(0.27);
        const rec360 = createRecorder();
        dir.draw(rec360.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec360);
        expect(rec360.fills.length, `reducedMotion ${element} residue must emit 0 fills`).toBe(0);
        expect(rec360.strokes, `reducedMotion ${element} residue must emit calm stroke`).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('scales WARM_IVORY_GLOW to <= 0.35 under reducedStimulus and keeps getElementalDrawOptions allocation-free', () => {
    // Frozen singleton identity check (0 per-frame object allocations)
    expect(getElementalDrawOptions(false, false)).toBe(getElementalDrawOptions(false, false));
    expect(getElementalDrawOptions(false, true)).toBe(getElementalDrawOptions(false, true));
    expect(getElementalDrawOptions(true, false)).toBe(getElementalDrawOptions(true, false));
    expect(getElementalDrawOptions(true, true)).toBe(getElementalDrawOptions(true, true));
    expect(Object.isFrozen(getElementalDrawOptions(false, true))).toBe(true);

    for (const element of ALL_ELEMENTS) {
      const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      dir.trigger(
        makeEvent({ id: `stim_${element}`, kind: 'hit', value: 48, effectiveness: 'neutral' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          skillTier: 'ultimate',
        },
      );

      for (const dt of [0, 0.06, 0.3]) {
        if (dt > 0) dir.update(dt);
        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec);
        for (const p of rec.paints) {
          if (isWarmIvoryStyle(p.style)) {
            expect(
              p.effectiveAlpha,
              `reducedStimulus ${element} WARM_IVORY_GLOW must be <= 0.35`,
            ).toBeLessThanOrEqual(0.355);
          }
        }
      }
    }
  });

  it('draws all 5 elements cleanly across all 4 phases on a minimal Canvas2D mock missing ellipse/quadraticCurveTo/bezierCurveTo/setLineDash', () => {
    const opts = getElementalDrawOptions(false, false);
    const strikeFns = {
      fire: drawFireStrike,
      water: drawWaterStrike,
      wood: drawWoodStrike,
      metal: drawMetalStrike,
      earth: drawEarthStrike,
    } as const;

    for (const element of ALL_ELEMENTS) {
      const sampleEffect: ElementalEffectView = {
        ageMs: 90,
        durationMs: 320,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.elFire,
        angle: 0,
        scale: 1.1,
        seedPhase: 1.2,
        isHeavy: true,
        element,
        skillTier: 'ultimate',
        isDetonate: true,
        isBackRow: false,
      };
      const minRec = createRecorder(true);
      drawCastSigil(minRec.ctx, sampleEffect, opts);
      drawElementProjectile(minRec.ctx, sampleEffect, opts);
      strikeFns[element](minRec.ctx, sampleEffect, 0.28, 0.62, 0.92, opts);
      drawElementResidue(minRec.ctx, { ...sampleEffect, ageMs: 140, durationMs: 440 }, opts);
      assertCleanCanvas(minRec);
      expect(minRec.opNames.length).toBeGreaterThan(8);
    }

    // Static hygiene check on Commit 1 new modules
    for (const rel of ['src/render/vfxElements.ts', 'src/render/fxSkillCatalog.ts']) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(src, `${rel} must not contain pure white/black hex`).not.toMatch(/#(?:ffffff|000000)\b/i);
      expect(src, `${rel} must not contain Math.random`).not.toMatch(/\bMath\.random\b/);
      expect(src, `${rel} must not contain shadowBlur`).not.toMatch(/\bshadowBlur\b/);
      expect(src, `${rel} must not contain inline setLineDash([`).not.toMatch(/setLineDash\s*\(\s*\[/);
      expect(src, `${rel} must not contain @ts-ignore or eslint-disable`).not.toMatch(/@ts-ignore|eslint-disable/);
    }
  });
});

describe('MAX_STAGE_EFFECTS = 24 Cap, Priority Protection, Residue Coalescing & Full Expiry', () => {
  it('bounds stageEffects <= 24 under 120-event burst and strictly protects higher-priority effects from lower-priority eviction', () => {
    // 1. 120-event elemental burst stays bounded & fast
    const burst = new BattleVfxDirector();
    const t0 = performance.now();
    for (let i = 0; i < 120; i += 1) {
      burst.trigger(
        makeEvent({
          id: `elem_burst_${i}`,
          kind: i % 3 === 0 ? 'crit' : 'hit',
          sourceId: 'ally_1',
          targetId: `foe_${i % 3}`,
          value: 20 + (i % 10),
          effectiveness: 'advantage',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: i % 2 === 0 ? BATTLE_STAGE_SLOTS.foeFront : BATTLE_STAGE_SLOTS.foeBack,
          element: ALL_ELEMENTS[i % ALL_ELEMENTS.length],
          skillTier: i % 4 === 0 ? 'ultimate' : 'heavy',
        },
      );
    }
    const elapsedMs = performance.now() - t0;
    const burstInternal = burst as unknown as {
      stageEffects: Array<{ kind: string }>;
      callouts: unknown[];
      shakes: unknown[];
    };
    expect(elapsedMs).toBeLessThan(150);
    expect(burstInternal.stageEffects.length).toBeLessThanOrEqual(24);
    expect(burstInternal.callouts.length).toBeLessThanOrEqual(16);
    expect(burstInternal.shakes.length).toBeLessThanOrEqual(4);
    expect(burst.getActiveParticleCount()).toBeLessThanOrEqual(80);

    // 2. Monotonic priority protection: active Tier-4 rituals survive 40 burst attacks!
    const prioDir = new BattleVfxDirector();
    prioDir.trigger(
      makeEvent({ id: 'prio_boss', kind: 'boss_intro', sourceId: null, targetId: null, label: '镇庭巨像' }),
    );
    prioDir.trigger(
      makeEvent({ id: 'prio_bind', kind: 'bind_attempt', targetId: 'foe_1', value: 75 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 75 },
    );
    for (let i = 0; i < 40; i += 1) {
      prioDir.trigger(
        makeEvent({ id: `prio_spam_${i}`, kind: 'crit', targetId: `foe_${i % 4}`, value: 50 + i }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: i % 2 === 0 ? BATTLE_STAGE_SLOTS.foeFront : BATTLE_STAGE_SLOTS.foeBack,
          element: ALL_ELEMENTS[i % ALL_ELEMENTS.length],
          skillTier: 'ultimate',
        },
      );
    }
    const prioEffects = (prioDir as unknown as { stageEffects: Array<{ kind: string }> }).stageEffects;
    expect(prioEffects.length).toBeLessThanOrEqual(24);
    expect(prioEffects.some((e) => e.kind === 'boss_intro')).toBe(true);
    expect(prioEffects.some((e) => e.kind === 'bind_attempt')).toBe(true);

    // 3. Strict monotonic eviction: when all 24 slots are Tier-3/Tier-4, lower-priority Tier-2 projectile/Tier-1 sigil/Tier-0 residue CANNOT evict them
    const monoDir = new BattleVfxDirector();
    for (let i = 0; i < 24; i += 1) {
      monoDir.trigger(
        makeEvent({ id: `mono_heal_${i}`, kind: 'heal', targetId: `ally_${i}`, value: 12 }),
        { targetPos: BATTLE_STAGE_SLOTS.allyFront },
      );
    }
    const monoEffects = (monoDir as unknown as { stageEffects: Array<{ kind: string }> }).stageEffects;
    expect(monoEffects.length).toBe(24);
    expect(monoEffects.every((e) => e.kind === 'heal_ripple')).toBe(true);

    // Triggering an elemental hit pushes residue (Tier 0), cast_sigil (Tier 1), projectile (Tier 2), strike_arc (Tier 3), impact_flash (Tier 1)
    // ONLY Tier-3 strike_arc may evict a Tier-3 heal_ripple; Tier 0/1/2 must NOT evict Tier-3!
    monoDir.trigger(
      makeEvent({ id: 'mono_elem_hit', kind: 'hit', targetId: 'foe_1', value: 30 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'light',
      },
    );
    expect(monoEffects.length).toBe(24);
    expect(monoEffects.filter((e) => e.kind === 'heal_ripple').length).toBe(23);
    expect(monoEffects.filter((e) => e.kind === 'strike_arc').length).toBe(1);
    expect(monoEffects.some((e) => e.kind === 'element_residue')).toBe(false);
    expect(monoEffects.some((e) => e.kind === 'cast_sigil')).toBe(false);
    expect(monoEffects.some((e) => e.kind === 'element_projectile')).toBe(false);
  });

  it('coalesces same-beat element_residue preserving max duration/scale, replaces stale residues, and expires fully < 2000ms', () => {
    // 1. Same-beat light follow-up NEVER downgrades an ultimate residue
    const coalDir = new BattleVfxDirector();
    coalDir.trigger(
      makeEvent({ id: 'res_ult', kind: 'hit', targetId: 'foe_1', value: 70 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'ultimate',
      },
    );
    coalDir.trigger(
      makeEvent({ id: 'res_light_followup', kind: 'hit', targetId: 'foe_1', value: 18 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
      },
    );
    const residues = (
      coalDir as unknown as {
        stageEffects: Array<{ kind: string; durationMs: number; scale: number; ageMs: number; element?: ElementId }>;
      }
    ).stageEffects.filter((e) => e.kind === 'element_residue');
    expect(residues.length).toBe(1);
    expect(residues[0]!.durationMs).toBe(760);
    expect(residues[0]!.scale).toBeGreaterThanOrEqual(1.2);
    expect(residues[0]!.element).toBe('fire');

    // 2. Stale decayed residue (> 30ms older) IS cleanly replaced by a fresh hit's residue
    coalDir.update(0.25); // advances past hitstop + > 30ms into residue life
    expect(residues[0]!.ageMs).toBeGreaterThan(30);
    coalDir.trigger(
      makeEvent({ id: 'res_fresh_water', kind: 'hit', targetId: 'foe_1', value: 26 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
      },
    );
    const afterReplace = (
      coalDir as unknown as {
        stageEffects: Array<{ kind: string; durationMs: number; ageMs: number; element?: ElementId }>;
      }
    ).stageEffects.filter((e) => e.kind === 'element_residue');
    expect(afterReplace.length).toBe(1);
    expect(afterReplace[0]!.ageMs).toBe(0);
    expect(afterReplace[0]!.durationMs).toBe(440);
    expect(afterReplace[0]!.element).toBe('water');

    // 3. Full expiry strictly < 2000ms across all 5 elements (ultimate + detonate + crit)
    for (const element of ALL_ELEMENTS) {
      const dir = new BattleVfxDirector();
      dir.trigger(
        makeEvent({ id: `exp_${element}`, kind: 'crit', value: 92, effectiveness: 'advantage' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          skillTier: 'ultimate',
          isDetonate: true,
        },
      );
      for (let f = 0; f < 120; f += 1) {
        dir.update(0.016); // 1920ms < 2000ms
      }
      expect(dir.getActiveEffectCount(), `${element} effects must expire < 2000ms`).toBe(0);
      expect(dir.getActiveParticleCount(), `${element} particles must expire < 2000ms`).toBe(0);
      expect(dir.getHitstopRemainingMs()).toBe(0);
      expect(dir.getCameraOffset()).toEqual({ x: 0, y: 0 });
    }
  });
});

describe('RedTeam Audit Regression Suite (P0/P1/P2 Fixes)', () => {
  it('[P0-1] suppresses crit overlay fills & freezes ring expansion in reducedMotion and attenuates warm ivory/amber in reducedStimulus', () => {
    // 1. reducedMotion: untyped crit emits strictly 0 fills, calm stroke-only halo, and frozen ring radii across time
    const rmUntyped = new BattleVfxDirector({ reducedMotion: true });
    rmUntyped.trigger(
      makeEvent({ id: 'rm_crit_untyped', kind: 'crit', value: 88, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    const recRm0 = createRecorder();
    rmUntyped.draw(recRm0.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recRm0);
    expect(recRm0.fills.length, 'reducedMotion untyped crit must emit 0 bright flash fills').toBe(0);
    expect(recRm0.radialGradients, 'reducedMotion crit must emit 0 radial glow flashes').toBe(0);

    // Advance past 75ms crit hitstop + 90ms into strike_arc life -> ring radii must remain frozen!
    rmUntyped.update(0.165);
    const recRmLate = createRecorder();
    rmUntyped.draw(recRmLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recRmLate);
    expect(recRmLate.fills.length).toBe(0);
    const rmArcs0 = recRm0.arcs.map((a) => Number(a.worldRadius.toFixed(3)));
    const rmArcsLate = recRmLate.arcs.map((a) => Number(a.worldRadius.toFixed(3)));
    expect(rmArcs0.length).toBeGreaterThanOrEqual(2);
    expect(rmArcsLate, 'reducedMotion crit rings must not expand outward over time').toEqual(rmArcs0);

    // Every elemental crit under reducedMotion respects fill <= 0.25 and WARM_IVORY_GLOW <= 0.25
    for (const element of ALL_ELEMENTS) {
      const dir = new BattleVfxDirector({ reducedMotion: true });
      dir.trigger(
        makeEvent({ id: `rm_crit_${element}`, kind: 'crit', value: 95, effectiveness: 'advantage' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          skillTier: 'ultimate',
        },
      );
      dir.update(0.12);
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec);
      expect(rec.radialGradients).toBe(0);
      for (const p of rec.paints) {
        if (p.op === 'fill') {
          expect(p.effectiveAlpha, `reducedMotion crit ${element} fill alpha`).toBeLessThanOrEqual(0.25 + 1e-4);
        }
        if (isWarmIvoryStyle(p.style)) {
          expect(p.effectiveAlpha, `reducedMotion crit ${element} ivory alpha`).toBeLessThanOrEqual(0.25 + 1e-4);
        }
      }
    }

    // 2. reducedStimulus (full motion): crit ivory fills & strokes attenuated <= 0.36, amber starburst lowered
    const stimCrit = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    stimCrit.trigger(
      makeEvent({ id: 'stim_crit_metal', kind: 'crit', value: 84, effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'ultimate',
      },
    );
    for (const dt of [0, 0.11]) {
      if (dt > 0) stimCrit.update(dt);
      const rec = createRecorder();
      stimCrit.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec);
      for (const p of rec.paints) {
        if (isWarmIvoryStyle(p.style)) {
          expect(
            p.effectiveAlpha,
            `reducedStimulus crit WARM_IVORY_GLOW must stay <= 0.36 (dt=${dt})`,
          ).toBeLessThanOrEqual(0.36);
        }
      }
    }
  });

  it('[P0-2/P1-1/P1-2/P2] enforces isBackRow-aware pixel caps under giant scale=3.0 across all elemental phases, crit overlay, and impact_flash + widens isBackRowX', () => {
    // Widened isBackRowX boundaries: x <= 320 || x >= 900
    expect(isBackRowX(320)).toBe(true);
    expect(isBackRowX(900)).toBe(true);
    expect(isBackRowX(321)).toBe(false);
    expect(isBackRowX(899)).toBe(false);
    expect(isBackRowX(Number.NaN)).toBe(false);

    const opts = getElementalDrawOptions(false, false);
    const strikeFns = {
      fire: drawFireStrike,
      water: drawWaterStrike,
      wood: drawWoodStrike,
      metal: drawMetalStrike,
      earth: drawEarthStrike,
    } as const;

    const maxExcursion = (rec: ElementFxRecorder, cx: number, cy: number): number => {
      let maxD = 0;
      for (const p of rec.worldPts) {
        const d = Math.hypot(p.x - cx, p.y - cy);
        if (d > maxD) maxD = d;
      }
      for (const a of rec.arcs) {
        const d = Math.hypot(a.worldX - cx, a.worldY - cy) + a.worldRadius;
        if (d > maxD) maxD = d;
      }
      for (const el of rec.recordedEllipses) {
        const d = Math.hypot(el.worldX - cx, el.worldY - cy) + Math.max(el.worldRx, el.worldRy);
        if (d > maxD) maxD = d;
      }
      return maxD;
    };

    for (const isBackRow of [false, true]) {
      const anchor = isBackRow ? BATTLE_STAGE_SLOTS.foeBack : BATTLE_STAGE_SLOTS.foeFront;
      const giantEffectBase: Omit<ElementalEffectView, 'element'> = {
        ageMs: 180,
        durationMs: 320,
        x: anchor.x,
        y: anchor.y,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.elFire,
        angle: 0,
        scale: 3.0,
        seedPhase: 0.7,
        isHeavy: true,
        skillTier: 'ultimate',
        isDetonate: true,
        isBackRow,
      };

      for (const element of ALL_ELEMENTS) {
        const eff: ElementalEffectView = { ...giantEffectBase, element };

        const sigilRec = createRecorder();
        drawCastSigil(sigilRec.ctx, eff, opts);
        assertCleanCanvas(sigilRec);
        expect(
          maxExcursion(sigilRec, anchor.x, anchor.y),
          `cast_sigil ${element} back=${isBackRow} scale=3.0 must stay bounded`,
        ).toBeLessThanOrEqual(isBackRow ? 74 : 98);

        const strikeRec = createRecorder();
        strikeRec.ctx.save();
        strikeRec.ctx.translate(anchor.x, anchor.y);
        strikeFns[element](strikeRec.ctx, eff, 0.5, 0.9, 0.95, opts);
        strikeRec.ctx.restore();
        assertCleanCanvas(strikeRec);
        expect(
          maxExcursion(strikeRec, anchor.x, anchor.y),
          `strike ${element} back=${isBackRow} scale=3.0 must stay bounded`,
        ).toBeLessThanOrEqual(isBackRow ? 84 : 114);

        const sealRec = createRecorder();
        sealRec.ctx.save();
        sealRec.ctx.translate(anchor.x, anchor.y);
        drawUltimateSealRing(sealRec.ctx, eff, 0.5, 0.95, 0.95, opts);
        sealRec.ctx.restore();
        assertCleanCanvas(sealRec);
        expect(
          maxExcursion(sealRec, anchor.x, anchor.y),
          `ultimate_seal ${element} back=${isBackRow} scale=3.0 must stay bounded`,
        ).toBeLessThanOrEqual(isBackRow ? 64 : 92);

        const resRec = createRecorder();
        drawElementResidue(resRec.ctx, { ...eff, ageMs: 260, durationMs: 440 }, opts);
        assertCleanCanvas(resRec);
        expect(
          maxExcursion(resRec, anchor.x, anchor.y),
          `element_residue ${element} back=${isBackRow} scale=3.0 must stay bounded`,
        ).toBeLessThanOrEqual(isBackRow ? 78 : 110);
      }

      // Giant scale=3.0 crit overlay + impact_flash hard pixel caps via BattleVfxDirector
      const critCapDir = new BattleVfxDirector();
      const internal = critCapDir as unknown as {
        stageEffects: Array<Record<string, unknown>>;
      };
      internal.stageEffects.push({
        kind: 'strike_arc',
        ageMs: 140,
        durationMs: 360,
        freezeDuringHitstop: true,
        x: anchor.x,
        y: anchor.y,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        auxX: 1,
        auxY: 0,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.elMetal,
        angle: 0,
        scale: 3.0,
        seedPhase: 0.4,
        bindChancePct: 0,
        targetId: 'foe_1',
        label: '',
        isHeavy: true,
        element: 'metal',
        skillTier: 'ultimate',
        isDetonate: false,
        isBackRow,
        isCrit: true,
      });
      const critRec = createRecorder();
      critCapDir.draw(critRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(critRec);
      const sortedCritRings = critRec.arcs.map((a) => a.worldRadius).sort((a, b) => a - b);
      expect(sortedCritRings.length).toBe(2);
      expect(
        sortedCritRings[0]!,
        `crit inner ring back=${isBackRow} scale=3.0 must cap <= ${isBackRow ? 46 : 68}`,
      ).toBeLessThanOrEqual(isBackRow ? 46 : 68);
      expect(
        sortedCritRings[1]!,
        `crit outer ring back=${isBackRow} scale=3.0 must cap <= ${isBackRow ? 64 : 96}`,
      ).toBeLessThanOrEqual(isBackRow ? 64 : 96);

      // Untyped crit overlay: verifies 8-point starburst longR hard cap <= 44 (back) / 62 (front)
      const untypedCritDir = new BattleVfxDirector();
      (untypedCritDir as unknown as { stageEffects: Array<Record<string, unknown>> }).stageEffects.push({
        kind: 'strike_arc',
        ageMs: 220,
        durationMs: 360,
        freezeDuringHitstop: true,
        x: anchor.x,
        y: anchor.y,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        auxX: 1,
        auxY: 0,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.elFire,
        angle: 0,
        scale: 3.0,
        seedPhase: 0.4,
        bindChancePct: 0,
        targetId: 'foe_1',
        label: '',
        isHeavy: true,
        element: null,
        isBackRow,
        isCrit: true,
      });
      const untypedCritRec = createRecorder();
      untypedCritDir.draw(untypedCritRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(untypedCritRec);
      const maxStarR = Math.max(0, ...untypedCritRec.worldPts.map((p) => Math.hypot(p.x - anchor.x, p.y - anchor.y)));
      expect(
        maxStarR,
        `crit starburst longR back=${isBackRow} scale=3.0 must cap <= ${isBackRow ? 44 : 62}`,
      ).toBeLessThanOrEqual(isBackRow ? 44 : 62);

      const flashCapDir = new BattleVfxDirector();
      const flashInternal = flashCapDir as unknown as {
        stageEffects: Array<Record<string, unknown>>;
      };
      flashInternal.stageEffects.push({
        kind: 'impact_flash',
        ageMs: 40,
        durationMs: 145,
        freezeDuringHitstop: true,
        x: anchor.x,
        y: anchor.y,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        auxX: 1,
        auxY: 0,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.elFire,
        angle: 0,
        scale: 3.0,
        seedPhase: 0.4,
        bindChancePct: 0,
        targetId: 'foe_1',
        label: '',
        isHeavy: true,
        element: 'fire',
        isBackRow,
      });
      const flashRec = createRecorder();
      flashCapDir.draw(flashRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(flashRec);
      const maxFlashR = Math.max(0, ...flashRec.arcs.map((a) => a.worldRadius));
      expect(
        maxFlashR,
        `impact_flash coreR back=${isBackRow} scale=3.0 must cap <= ${isBackRow ? 36 : 56}`,
      ).toBeLessThanOrEqual(isBackRow ? 36 : 56);
    }

    // Spawned impact_flash applies rowScale (0.74x) and aoeMul (0.8x)
    const fFront = new BattleVfxDirector();
    const fBackAoe = new BattleVfxDirector();
    fFront.trigger(makeEvent({ id: 'flash_row_front', kind: 'crit', value: 80 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
    });
    fBackAoe.trigger(makeEvent({ id: 'flash_row_back_aoe', kind: 'crit', value: 80 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBack,
      element: 'fire',
      isAoe: true,
    });
    const frontFlash = (
      fFront as unknown as { stageEffects: Array<{ kind: string; scale: number; isBackRow?: boolean }> }
    ).stageEffects.find((e) => e.kind === 'impact_flash')!;
    const backAoeFlash = (
      fBackAoe as unknown as { stageEffects: Array<{ kind: string; scale: number; isBackRow?: boolean }> }
    ).stageEffects.find((e) => e.kind === 'impact_flash')!;
    expect(frontFlash.isBackRow).toBe(false);
    expect(backAoeFlash.isBackRow).toBe(true);
    expect(backAoeFlash.scale).toBeCloseTo(frontFlash.scale * 0.74 * 0.8, 4);
  });

  it('[P0-2/P1-2/P1-5] coalesces same-beat impact_flash (<=80ms) and duplicate projectile/strike (<=30ms) without rewinding active ageMs < 0', () => {
    // 1. impact_flash coalescing across 3 hits within 80ms (same target & within 24px), preserving strongest scale & active ageMs >= 0
    const flashDir = new BattleVfxDirector();
    flashDir.trigger(
      makeEvent({ id: 'fl_1', kind: 'hit', targetId: 'foe_1', value: 40, effectiveness: 'advantage' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    flashDir.trigger(
      makeEvent({ id: 'fl_2', kind: 'crit', targetId: 'foe_1', value: 92, effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'ultimate',
        delayMs: 45,
      },
    );
    flashDir.trigger(
      makeEvent({ id: 'fl_3', kind: 'hit', targetId: 'foe_near', value: 38, effectiveness: 'advantage' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: { x: BATTLE_STAGE_SLOTS.foeFront.x + 12, y: BATTLE_STAGE_SLOTS.foeFront.y + 8 },
        element: 'water',
        skillTier: 'heavy',
        delayMs: 70,
      },
    );
    const flashes = (
      flashDir as unknown as { stageEffects: Array<{ kind: string; scale: number; ageMs: number }> }
    ).stageEffects.filter((e) => e.kind === 'impact_flash');
    expect(flashes.length, '3 rapid impact_flashes within 80ms / 24px must coalesce into 1').toBe(1);
    expect(flashes[0]!.scale).toBeGreaterThanOrEqual(1.45);
    expect(flashes[0]!.ageMs, 'active impact_flash must NEVER rewind below 0').toBeGreaterThanOrEqual(0);

    // 2. Duplicate same-source/same-target/same-element/same-beat (<=30ms) projectile & strike coalesce and NEVER rewind active ageMs < 0
    const dupDir = new BattleVfxDirector();
    dupDir.trigger(
      makeEvent({ id: 'dup_1', kind: 'hit', targetId: 'foe_1', value: 32 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    dupDir.trigger(
      makeEvent({ id: 'dup_2', kind: 'crit', targetId: 'foe_1', value: 84 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'wood',
        skillTier: 'ultimate',
        delayMs: 20,
      },
    );
    const dupEffects = (
      dupDir as unknown as {
        stageEffects: Array<{ kind: string; ageMs: number; scale: number; isCrit?: boolean; skillTier?: string }>;
      }
    ).stageEffects;
    const projs = dupEffects.filter((e) => e.kind === 'element_projectile');
    const strikes = dupEffects.filter((e) => e.kind === 'strike_arc');
    const sigils = dupEffects.filter((e) => e.kind === 'cast_sigil');
    const residues = dupEffects.filter((e) => e.kind === 'element_residue');

    expect(projs.length).toBe(1);
    expect(strikes.length).toBe(1);
    expect(sigils.length).toBe(1);
    expect(residues.length).toBe(1);
    expect(strikes[0]!.isCrit).toBe(true);
    expect(strikes[0]!.skillTier).toBe('ultimate');
    expect(projs[0]!.ageMs).toBeGreaterThanOrEqual(0);
    expect(strikes[0]!.ageMs).toBeGreaterThanOrEqual(0);
    expect(sigils[0]!.ageMs).toBeGreaterThanOrEqual(0);
    expect(residues[0]!.ageMs).toBeGreaterThanOrEqual(0);
  });

  it('[P0-2/P1-2] skips impact_flash on disadvantage & explicit light neutral hits and applies 0.82 strike damp on disadvantage', () => {
    const neuDir = new BattleVfxDirector();
    const disDir = new BattleVfxDirector();
    const lightDir = new BattleVfxDirector();

    neuDir.trigger(
      makeEvent({ id: 'cmp_dis', kind: 'hit', value: 42, effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
      },
    );
    disDir.trigger(
      makeEvent({ id: 'cmp_dis', kind: 'hit', value: 24, effectiveness: 'disadvantage' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
      },
    );
    lightDir.trigger(
      makeEvent({ id: 'cmp_light', kind: 'hit', value: 22, effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'light',
      },
    );

    const neuEffects = (neuDir as unknown as { stageEffects: Array<{ kind: string; scale: number }> }).stageEffects;
    const disEffects = (disDir as unknown as { stageEffects: Array<{ kind: string; scale: number }> }).stageEffects;
    const lightEffects = (lightDir as unknown as { stageEffects: Array<{ kind: string; scale: number }> }).stageEffects;

    expect(neuEffects.some((e) => e.kind === 'impact_flash')).toBe(true);
    expect(disEffects.some((e) => e.kind === 'impact_flash')).toBe(false);
    expect(lightEffects.some((e) => e.kind === 'impact_flash')).toBe(false);

    const neuStrike = neuEffects.find((e) => e.kind === 'strike_arc')!;
    const disStrike = disEffects.find((e) => e.kind === 'strike_arc')!;
    expect(disStrike.scale).toBeCloseTo(neuStrike.scale * 0.82, 4);
  });

  it('[P1-4] preserves continuous symmetric rotation across foe->ally horizontal branch cut (sourceY = y +/- 1) on water and wood strikes', () => {
    const opts = getElementalDrawOptions(false, false);
    const x = BATTLE_STAGE_SLOTS.allyFront.x;
    const y = BATTLE_STAGE_SLOTS.allyFront.y;
    const sourceX = BATTLE_STAGE_SLOTS.foeFront.x;

    for (const [label, fn] of [
      ['water', drawWaterStrike],
      ['wood', drawWoodStrike],
    ] as const) {
      const effAbove: ElementalEffectView = {
        ageMs: 60,
        durationMs: 280,
        x,
        y,
        sourceX,
        sourceY: y - 1,
        color: PALETTE.elWater,
        secondaryColor: PALETTE.jadeBright,
        angle: Math.atan2(1, x - sourceX),
        scale: 1,
        seedPhase: 0.5,
        isHeavy: false,
        element: label,
      };
      const effBelow: ElementalEffectView = {
        ...effAbove,
        sourceY: y + 1,
        angle: Math.atan2(-1, x - sourceX),
      };

      const recAbove = createRecorder();
      fn(recAbove.ctx, effAbove, 0.25, 0.55, 0.9, opts);
      assertCleanCanvas(recAbove);

      const recBelow = createRecorder();
      fn(recBelow.ctx, effBelow, 0.25, 0.55, 0.9, opts);
      assertCleanCanvas(recBelow);

      expect(recAbove.rotations.length).toBeGreaterThanOrEqual(1);
      expect(recBelow.rotations.length).toBeGreaterThanOrEqual(1);
      const diff = Math.abs(recAbove.rotations[0]! - recBelow.rotations[0]!);
      expect(
        diff,
        `${label} foe->ally rotation must not jump across +/-PI branch cut (got diff=${diff.toFixed(3)} rad)`,
      ).toBeLessThan(0.05);
    }
  });

  it('[P1-5] unlatches reducedStimulus when setReducedMotion(false) is called after constructor({ reducedMotion: true }), unless explicitly enabled', () => {
    // 1. Implicit reducedStimulus via reducedMotion unlatches cleanly
    const dir = new BattleVfxDirector({ reducedMotion: true });
    expect(dir.isReducedStimulus()).toBe(true);
    dir.setReducedMotion(false);
    expect(dir.isReducedStimulus()).toBe(false);

    const fullRef = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const ev = makeEvent({ id: 'unlatch_crit', kind: 'crit', value: 86 });
    const ctx: VfxTriggerContext = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
    };
    dir.trigger(ev, ctx);
    fullRef.trigger(ev, ctx);
    expect(dir.getUnitTransform('foe_1').hitFlash).toBeCloseTo(fullRef.getUnitTransform('foe_1').hitFlash, 4);
    expect(dir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0.9);
    expect(dir.getCameraOffset().x).toBeCloseTo(fullRef.getCameraOffset().x, 4);
    expect(dir.getCameraOffset().y).toBeCloseTo(fullRef.getCameraOffset().y, 4);

    // 2. Explicit reducedStimulus stays active when reducedMotion is disabled, until explicitly cleared
    const explicitDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: true });
    explicitDir.setReducedMotion(false);
    expect(explicitDir.isReducedStimulus()).toBe(true);
    explicitDir.trigger(ev, ctx);
    expect(explicitDir.getUnitTransform('foe_1').hitFlash).toBeLessThanOrEqual(0.36);

    explicitDir.setReducedStimulus(false);
    expect(explicitDir.isReducedStimulus()).toBe(false);
  });

  it('[P1-3/P1-6/P1-7] survives 100-turn marathon with bounded pools, cached gradients, clean clear(), Tier-1 ivory alpha, and degenerate input fuzzing', () => {
    // 1. Tier-1 WARM_IVORY_GLOW alpha table returns exact cached rgba without fallback mismatch
    const a1 = withAlpha(WARM_IVORY_GLOW, 0.5);
    const a2 = withAlpha(WARM_IVORY_GLOW, 0.5);
    expect(a1).toBe('rgba(255, 246, 223, 0.500)');
    expect(a1).toBe(a2);

    // 2. 100-turn marathon endurance test with shared canvas ctx
    const marathon = new BattleVfxDirector();
    const rec = createRecorder();
    let gradsAtTurn50 = 0;
    const foeTargets = [
      BATTLE_STAGE_SLOTS.foeFront,
      BATTLE_STAGE_SLOTS.foeBackSlots[0],
      BATTLE_STAGE_SLOTS.foeBackSlots[1],
    ] as const;
    const tiers = ['light', 'heavy', 'ultimate'] as const;

    for (let turn = 0; turn < 100; turn += 1) {
      const element = ALL_ELEMENTS[turn % ALL_ELEMENTS.length]!;
      const tier = tiers[turn % tiers.length]!;
      const kind: BattleEventKind = turn % 7 === 0 ? 'shield_break' : turn % 3 === 0 ? 'crit' : 'hit';
      marathon.trigger(
        makeEvent({
          id: `marathon_${turn}`,
          kind,
          targetId: `foe_${turn % 3}`,
          value: 28 + (turn % 40),
          effectiveness: turn % 4 === 0 ? 'advantage' : turn % 5 === 0 ? 'disadvantage' : 'neutral',
        }),
        {
          sourcePos: turn % 2 === 0 ? BATTLE_STAGE_SLOTS.allyFront : BATTLE_STAGE_SLOTS.allyBack,
          targetPos: foeTargets[turn % foeTargets.length]!,
          element,
          skillTier: tier,
          isAoe: turn % 6 === 0,
          isDetonate: turn % 9 === 0,
        },
      );

      for (let f = 0; f < 4; f += 1) {
        marathon.update(0.016);
        marathon.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      }

      const internal = marathon as unknown as {
        stageEffects: unknown[];
        callouts: unknown[];
        shakes: unknown[];
      };
      expect(internal.stageEffects.length).toBeLessThanOrEqual(24);
      expect(internal.callouts.length).toBeLessThanOrEqual(16);
      expect(internal.shakes.length).toBeLessThanOrEqual(4);
      expect(marathon.getActiveParticleCount()).toBeLessThanOrEqual(80);
      if (turn === 50) {
        gradsAtTurn50 = rec.radialGradients;
      }
    }
    assertCleanCanvas(rec);
    // All radial flash gradients are warmed up well before turn 50 -> 0 new allocations on turns 51..99!
    expect(rec.radialGradients).toBe(gradsAtTurn50);

    marathon.clear(true);
    expect(marathon.getActiveEffectCount()).toBe(0);
    expect(marathon.getActiveParticleCount()).toBe(0);
    expect(marathon.getHitstopRemainingMs()).toBe(0);
    expect(marathon.getCameraOffset()).toEqual({ x: 0, y: 0 });

    // 3. Degenerate input fuzzing across every exported vfxElements.ts draw entry
    const opts = getElementalDrawOptions(false, false);
    const strikeFns = [drawFireStrike, drawWaterStrike, drawWoodStrike, drawMetalStrike, drawEarthStrike] as const;
    const baseEff: ElementalEffectView = {
      ageMs: 50,
      durationMs: 280,
      x: 600,
      y: 312,
      sourceX: 430,
      sourceY: 312,
      color: PALETTE.amberBright,
      secondaryColor: PALETTE.elFire,
      angle: 0,
      scale: 1,
      seedPhase: 0.5,
      isHeavy: true,
      element: 'fire',
      skillTier: 'ultimate',
      isDetonate: true,
    };

    const badEffects: readonly ElementalEffectView[] = [
      { ...baseEff, durationMs: 0 },
      { ...baseEff, durationMs: -10 },
      { ...baseEff, durationMs: Number.NaN },
      { ...baseEff, durationMs: Number.POSITIVE_INFINITY },
      { ...baseEff, scale: 0 },
      { ...baseEff, scale: -1 },
      { ...baseEff, scale: Number.NaN },
      { ...baseEff, scale: Number.POSITIVE_INFINITY },
      { ...baseEff, x: Number.NaN },
      { ...baseEff, y: Number.NEGATIVE_INFINITY },
      { ...baseEff, sourceX: Number.NaN, sourceY: Number.NaN },
      { ...baseEff, ageMs: Number.NaN },
      { ...baseEff, angle: Number.NaN, seedPhase: Number.NaN },
      { ...baseEff, sourceX: baseEff.x, sourceY: baseEff.y },
      { ...baseEff, sourceX: baseEff.x - 2, sourceY: baseEff.y },
    ];

    for (const element of ALL_ELEMENTS) {
      for (const bad of badEffects) {
        const eff: ElementalEffectView = { ...bad, element };
        const fuzzRec = createRecorder();
        drawCastSigil(fuzzRec.ctx, eff, opts);
        drawElementProjectile(fuzzRec.ctx, eff, opts);
        drawElementResidue(fuzzRec.ctx, eff, opts);
        for (const fn of strikeFns) {
          fn(fuzzRec.ctx, eff, 0.3, 0.5, 0.9, opts);
          fn(fuzzRec.ctx, eff, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, opts);
        }
        drawUltimateSealRing(fuzzRec.ctx, eff, 0.3, 0.5, 0.9, opts);
        drawUltimateSealRing(fuzzRec.ctx, eff, Number.NaN, Number.NaN, Number.NaN, opts);
        assertCleanCanvas(fuzzRec);
      }
    }
  });
});

describe('Split 1 RedTeam Audit Fixes (4b845d1d + 8d9efd84)', () => {
  it('[4b845d1d P1 + 8d9efd84 P0-1] fixes mergeCoalescedAgeMs, prevents impact_flash self-strobing, enforces <3Hz flash-rate governor, AoE single-flash, crit+break dedup, and unit hitFlash anti-strobe', () => {
    // 1. Delayed-then-immediate coalescing: delayMs:20 followed by delayMs:0 must keep ageMs === 0 (never hide immediate hit at -20!)
    const delThenImm = new BattleVfxDirector();
    delThenImm.trigger(
      makeEvent({ id: 'coal_del_first', kind: 'hit', targetId: 'foe_1', value: 30, effectiveness: 'advantage' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    delThenImm.trigger(
      makeEvent({ id: 'coal_imm_second', kind: 'hit', targetId: 'foe_1', value: 34, effectiveness: 'advantage' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    const delImmEffects = (
      delThenImm as unknown as { stageEffects: Array<{ kind: string; ageMs: number }> }
    ).stageEffects;
    for (const kind of ['cast_sigil', 'element_projectile', 'strike_arc', 'impact_flash']) {
      const matching = delImmEffects.filter((e) => e.kind === kind);
      expect(matching.length, `${kind} should coalesce delayed+immediate`).toBe(1);
      expect(matching[0]!.ageMs, `${kind} delayed-then-immediate must surface immediately at ageMs=0`).toBe(0);
    }

    // 2. Chained delayed coalescing:
    //    (a) Within 30ms window (200, 215, 228ms): all 4 kinds coalesce to earliest beat (-200), NEVER drifting to -228!
    const chainedDel = new BattleVfxDirector();
    for (const delayMs of [200, 215, 228]) {
      chainedDel.trigger(
        makeEvent({ id: `chain_${delayMs}`, kind: 'hit', targetId: 'foe_1', value: 28, effectiveness: 'advantage' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'heavy',
          delayMs,
        },
      );
    }
    const chainedEffects = (
      chainedDel as unknown as { stageEffects: Array<{ kind: string; ageMs: number }> }
    ).stageEffects;
    for (const kind of ['cast_sigil', 'element_projectile', 'strike_arc', 'impact_flash']) {
      const matching = chainedEffects.filter((e) => e.kind === kind);
      expect(matching.length, `${kind} chained delays should coalesce into 1`).toBe(1);
      expect(matching[0]!.ageMs, `${kind} chained delays (200,215,228) must stay at earliest -200`).toBe(-200);
    }

    //    (b) Wider delayed chain (200, 250, 300ms): impact_flash stays strictly 1 at earliest -200 (zero chain-creep to -300!)
    const wideChain = new BattleVfxDirector();
    for (const delayMs of [200, 250, 300]) {
      wideChain.trigger(
        makeEvent({ id: `wchain_${delayMs}`, kind: 'hit', targetId: 'foe_1', value: 28, effectiveness: 'advantage' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'heavy',
          delayMs,
        },
      );
    }
    const wideFlashes = (
      wideChain as unknown as { stageEffects: Array<{ kind: string; ageMs: number }> }
    ).stageEffects.filter((e) => e.kind === 'impact_flash');
    expect(wideFlashes.length, 'impact_flash across 200,250,300ms stays strictly 1').toBe(1);
    expect(wideFlashes[0]!.ageMs, 'impact_flash across 200,250,300ms stays at earliest -200').toBe(-200);

    // 3. Active decaying impact_flash (ageMs = 70ms) MUST NOT rewind to 0 when follow-up hits land (prevents ~14Hz self-strobing!)
    const strobeDir = new BattleVfxDirector();
    strobeDir.trigger(
      makeEvent({ id: 'strobe_1', kind: 'crit', targetId: 'foe_1', value: 80 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'ultimate',
      },
    );
    // Advance 70ms real time (impact_flash has freezeDuringHitstop=false so ageMs === 70ms immediately!)
    strobeDir.update(0.07);
    const flashBeforeFollowup = (
      strobeDir as unknown as { stageEffects: Array<{ kind: string; ageMs: number; durationMs: number }> }
    ).stageEffects.find((e) => e.kind === 'impact_flash')!;
    expect(flashBeforeFollowup).toBeDefined();
    expect(flashBeforeFollowup.ageMs).toBeCloseTo(70, 3);
    const origDuration = flashBeforeFollowup.durationMs;

    strobeDir.trigger(
      makeEvent({ id: 'strobe_2', kind: 'shield_break', targetId: 'foe_1', value: null }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    const flashesAfterFollowup = (
      strobeDir as unknown as { stageEffects: Array<{ kind: string; ageMs: number; durationMs: number }> }
    ).stageEffects.filter((e) => e.kind === 'impact_flash');
    expect(flashesAfterFollowup.length).toBe(1);
    expect(
      flashesAfterFollowup[0]!.ageMs,
      'Decaying impact_flash at ageMs=70 MUST NOT rewind back to 0 on follow-up hit',
    ).toBeCloseTo(70, 3);
    expect(
      flashesAfterFollowup[0]!.durationMs,
      'Decaying impact_flash MUST NOT extend duration to re-brighten mid-decay',
    ).toBe(origDuration);

    // 4. Global & per-unit <3Hz (>= 333ms) flash-rate governor across rapid 100ms multi-beats over 1000ms
    const rateDir = new BattleVfxDirector();
    const emittedFlashTimestamps: number[] = [];
    let prevFlashObj: object | null = null;
    for (let stepIdx = 0; stepIdx < 10; stepIdx += 1) {
      if (stepIdx > 0) {
        rateDir.update(0.1); // 100ms real time between beats
      }
      const clockMs = stepIdx * 100;
      rateDir.trigger(
        makeEvent({ id: `rate_crit_${stepIdx}`, kind: 'crit', targetId: `foe_${stepIdx % 2}`, value: 75 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: stepIdx % 2 === 0 ? BATTLE_STAGE_SLOTS.foeFront : BATTLE_STAGE_SLOTS.foeBack,
          element: 'fire',
          skillTier: 'ultimate',
        },
      );
      const curFlashes = (
        rateDir as unknown as { stageEffects: Array<{ kind: string; ageMs: number }> }
      ).stageEffects.filter((e) => e.kind === 'impact_flash');
      expect(curFlashes.length).toBeLessThanOrEqual(1);
      const curObj = curFlashes[0] ?? null;
      if (curObj !== null && curObj !== prevFlashObj && curObj.ageMs === 0) {
        emittedFlashTimestamps.push(clockMs);
        prevFlashObj = curObj;
      }
    }
    expect(emittedFlashTimestamps.length, 'At most 3 impact_flashes permitted in 1000ms (<3Hz)').toBeLessThanOrEqual(3);
    expect(emittedFlashTimestamps.length, 'Governor must still allow prominent flashes >= 333ms apart').toBeGreaterThanOrEqual(2);
    for (let i = 1; i < emittedFlashTimestamps.length; i += 1) {
      expect(
        emittedFlashTimestamps[i]! - emittedFlashTimestamps[i - 1]!,
        'Consecutive impact_flashes must be separated by >= 333ms',
      ).toBeGreaterThanOrEqual(333);
    }

    // 5. AoE 3-target same-beat burst emits strictly 1 impact_flash (no triple full-stage flash!)
    const aoeFlashDir = new BattleVfxDirector();
    const aoeTargets = [
      BATTLE_STAGE_SLOTS.foeFront,
      BATTLE_STAGE_SLOTS.foeBackSlots[0],
      BATTLE_STAGE_SLOTS.foeBackSlots[1],
    ] as const;
    for (let i = 0; i < aoeTargets.length; i += 1) {
      aoeFlashDir.trigger(
        makeEvent({ id: `aoe_fl_${i}`, kind: 'crit', targetId: `foe_${i}`, value: 64 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: aoeTargets[i]!,
          element: 'fire',
          skillTier: 'ultimate',
          isAoe: true,
        },
      );
    }
    const aoeFlashes = (
      aoeFlashDir as unknown as { stageEffects: Array<{ kind: string }> }
    ).stageEffects.filter((e) => e.kind === 'impact_flash');
    expect(aoeFlashes.length, 'Same-beat 3-target AoE must emit strictly 1 impact_flash').toBe(1);

    // 6. Crit + shield_break on same target within same beat coalesce into 1 bounded impact_flash
    const critBreakDir = new BattleVfxDirector();
    critBreakDir.trigger(
      makeEvent({ id: 'cb_crit', kind: 'crit', targetId: 'foe_1', value: 92 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
    );
    critBreakDir.trigger(
      makeEvent({ id: 'cb_break', kind: 'shield_break', targetId: 'foe_1', value: null }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    const cbFlashes = (
      critBreakDir as unknown as { stageEffects: Array<{ kind: string }> }
    ).stageEffects.filter((e) => e.kind === 'impact_flash');
    expect(cbFlashes.length, 'Crit + shield_break on same target must coalesce into 1 impact_flash').toBe(1);

    // 7. setUnitHitFlash suppresses >3Hz dark->bright counter-attack strobing on the same unit within <333ms
    const unitFlashDir = new BattleVfxDirector();
    unitFlashDir.trigger(
      makeEvent({ id: 'uf_1', kind: 'hit', targetId: 'foe_1', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    expect(unitFlashDir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);
    unitFlashDir.update(0.06); // 60ms: first 33ms flash ended (unit is dark)
    expect(unitFlashDir.getUnitTransform('foe_1').hitFlash).toBe(0);

    // Repeated hits at 60ms and 160ms (< 333ms) must NOT re-strobe unit hitFlash!
    unitFlashDir.trigger(
      makeEvent({ id: 'uf_2', kind: 'hit', targetId: 'foe_1', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    expect(unitFlashDir.getUnitTransform('foe_1').hitFlash, 'Second hit at 60ms (<333ms) must not strobe unit hitFlash').toBe(0);
    unitFlashDir.update(0.1); // t=160ms
    unitFlashDir.trigger(
      makeEvent({ id: 'uf_3', kind: 'hit', targetId: 'foe_1', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    expect(unitFlashDir.getUnitTransform('foe_1').hitFlash, 'Third hit at 160ms (<333ms) must not strobe unit hitFlash').toBe(0);

    // After >= 340ms total, a fresh hit DOES flash cleanly again!
    unitFlashDir.update(0.2); // t=360ms >= 334ms
    unitFlashDir.trigger(
      makeEvent({ id: 'uf_4', kind: 'hit', targetId: 'foe_1', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    expect(unitFlashDir.getUnitTransform('foe_1').hitFlash, 'Hit after >=334ms should re-enable unit hitFlash').toBeGreaterThan(0);
  });

  it('[8d9efd84 P0-2 + P1-2 + 4b845d1d P2-2 + P1-8] bounds drawFrostRing by row (<=58 back / <=88 front) and gates frost_ring + all 10 stage-effect renderers on reducedMotion & reducedStimulus', () => {
    const maxExcursion = (rec: ElementFxRecorder, cx: number, cy: number): number => {
      let maxD = 0;
      for (const p of rec.worldPts) {
        const d = Math.hypot(p.x - cx, p.y - cy);
        if (d > maxD) maxD = d;
      }
      for (const a of rec.arcs) {
        const d = Math.hypot(a.worldX - cx, a.worldY - cy) + a.worldRadius;
        if (d > maxD) maxD = d;
      }
      for (const el of rec.recordedEllipses) {
        const d = Math.hypot(el.worldX - cx, el.worldY - cy) + Math.max(el.worldRx, el.worldRy);
        if (d > maxD) maxD = d;
      }
      return maxD;
    };

    // 1. triggerShieldBreak populates isBackRow & targetRowScale on frost_ring, and drawFrostRing enforces <=58 (back) / <=88 (front) even at giant scale=3.0
    const sbFront = new BattleVfxDirector();
    const sbBack = new BattleVfxDirector();
    sbFront.trigger(makeEvent({ id: 'sb_f', kind: 'shield_break', value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    sbBack.trigger(makeEvent({ id: 'sb_b', kind: 'shield_break', value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeBack,
    });
    const frontFrost = (
      sbFront as unknown as { stageEffects: Array<{ kind: string; scale: number; isBackRow?: boolean }> }
    ).stageEffects.find((e) => e.kind === 'frost_ring')!;
    const backFrost = (
      sbBack as unknown as { stageEffects: Array<{ kind: string; scale: number; isBackRow?: boolean }> }
    ).stageEffects.find((e) => e.kind === 'frost_ring')!;
    expect(frontFrost.isBackRow).toBe(false);
    expect(backFrost.isBackRow).toBe(true);
    expect(backFrost.scale).toBeCloseTo(frontFrost.scale * 0.74, 4);

    for (const isBackRow of [false, true]) {
      const anchor = isBackRow ? BATTLE_STAGE_SLOTS.foeBack : BATTLE_STAGE_SLOTS.foeFront;
      const capDir = new BattleVfxDirector();
      (capDir as unknown as { stageEffects: Array<Record<string, unknown>> }).stageEffects.push({
        kind: 'frost_ring',
        ageMs: 220,
        durationMs: 460,
        freezeDuringHitstop: true,
        x: anchor.x,
        y: anchor.y,
        sourceX: anchor.x,
        sourceY: anchor.y,
        auxX: 0,
        auxY: 0,
        color: PALETTE.elWater,
        secondaryColor: PALETTE.jadeBright,
        angle: 0.4,
        scale: 3.0,
        seedPhase: 0.8,
        bindChancePct: 0,
        targetId: 'foe_1',
        label: '',
        isHeavy: true,
        isBackRow,
      });
      const rec = createRecorder();
      capDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec);
      expect(
        maxExcursion(rec, anchor.x, anchor.y),
        `frost_ring back=${isBackRow} scale=3.0 must cap strictly <= ${isBackRow ? 58 : 88}`,
      ).toBeLessThanOrEqual((isBackRow ? 58 : 88) + 0.5);
    }

    // 2. frost_ring under reducedMotion: 0 rotation drift, static ring radius, 0 fills, ivory <= 0.25; under reducedStimulus: ivory <= 0.36
    const rmFrost = new BattleVfxDirector({ reducedMotion: true });
    rmFrost.trigger(makeEvent({ id: 'rm_frost', kind: 'shield_break', value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    const rf0 = createRecorder();
    rmFrost.draw(rf0.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rf0);
    rmFrost.update(0.24); // past 95ms hitstop + 145ms active
    const rfLate = createRecorder();
    rmFrost.draw(rfLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rfLate);
    expect(rf0.fills.length, 'reducedMotion frost_ring must emit 0 fills').toBe(0);
    expect(rfLate.fills.length, 'reducedMotion frost_ring must emit 0 fills late').toBe(0);
    expect(rfLate.rotations, 'reducedMotion frost_ring must not rotate over time').toEqual(rf0.rotations);
    expect(
      rfLate.arcs.map((a) => Number(a.worldRadius.toFixed(2))),
      'reducedMotion frost_ring must freeze radius',
    ).toEqual(rf0.arcs.map((a) => Number(a.worldRadius.toFixed(2))));
    for (const p of [...rf0.paints, ...rfLate.paints]) {
      if (isWarmIvoryStyle(p.style)) {
        expect(p.effectiveAlpha).toBeLessThanOrEqual(0.25 + 1e-4);
      }
    }

    const rsFrost = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsFrost.trigger(makeEvent({ id: 'rs_frost', kind: 'shield_break', value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    rsFrost.update(0.15);
    const rsFrostRec = createRecorder();
    rsFrost.draw(rsFrostRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rsFrostRec);
    for (const p of rsFrostRec.paints) {
      if (isWarmIvoryStyle(p.style)) {
        expect(p.effectiveAlpha, 'reducedStimulus frost_ring ivory must stay <= 0.36').toBeLessThanOrEqual(0.36);
      }
    }

    // 3. Parity across ALL 10 remaining stage-effect renderers:
    //    bind_success, bind_attempt, bind_fail_rage, defeat_ring, weakness_glyph,
    //    seal_stamp, corrode_burst, echo_wave, ember_flare, heal_ripple, swap_pedestal
    const stageScenarios: ReadonlyArray<{
      readonly name: string;
      readonly triggerFn: (d: BattleVfxDirector) => void;
      readonly tEarlySec: number;
      readonly tLateSec: number;
      readonly checkArcRadiusFreeze?: boolean;
      readonly checkPtFreeze?: boolean;
    }> = [
      {
        name: 'bind_success',
        triggerFn: (d) =>
          d.trigger(makeEvent({ id: 'par_bs', kind: 'bind_success', targetId: 'foe_1', value: 80 }), {
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            codexButtonPos: { x: 1060, y: 24 },
          }),
        tEarlySec: 0.04,
        tLateSec: 0.14,
        checkArcRadiusFreeze: true,
      },
      {
        name: 'bind_attempt',
        triggerFn: (d) =>
          d.trigger(makeEvent({ id: 'par_ba', kind: 'bind_attempt', targetId: 'foe_1', value: 70 }), {
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            bindChancePct: 70,
          }),
        tEarlySec: 0.04,
        tLateSec: 0.2,
        checkArcRadiusFreeze: true,
      },
      {
        name: 'bind_fail_rage',
        triggerFn: (d) =>
          d.trigger(makeEvent({ id: 'par_bf', kind: 'bind_fail_rage', targetId: 'foe_1', value: 40 }), {
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
          }),
        tEarlySec: 0.03,
        tLateSec: 0.16,
        checkPtFreeze: true,
      },
      {
        name: 'defeat_ring',
        triggerFn: (d) => d.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0),
        tEarlySec: 0.04,
        tLateSec: 0.16,
        checkPtFreeze: true,
      },
      {
        name: 'miss_ghost',
        triggerFn: (d) =>
          d.trigger(makeEvent({ id: 'par_mg', kind: 'miss', targetId: 'foe_1', value: null }), {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
          }),
        tEarlySec: 0.03,
        tLateSec: 0.07,
        checkPtFreeze: true,
      },
      {
        name: 'weakness_glyph',
        triggerFn: (d) =>
          d.trigger(makeEvent({ id: 'par_wk', kind: 'weakness_add', targetId: 'foe_1', value: 2 }), {
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
          }),
        tEarlySec: 0.03,
        tLateSec: 0.14,
        checkPtFreeze: true,
      },
      {
        name: 'seal_stamp',
        triggerFn: (d) =>
          d.trigger(makeEvent({ id: 'par_sl', kind: 'weakness_add', targetId: 'foe_1', value: 2, label: '印 +2' }), {
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
          }),
        tEarlySec: 0.03,
        tLateSec: 0.14,
        checkPtFreeze: true,
      },
      {
        name: 'corrode_burst',
        triggerFn: (d) =>
          d.trigger(makeEvent({ id: 'par_cr', kind: 'corrode_tick', targetId: 'foe_1', value: 9, label: '蚀 -9' }), {
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
          }),
        tEarlySec: 0.04,
        tLateSec: 0.16,
        checkArcRadiusFreeze: true,
      },
      {
        name: 'echo_wave',
        triggerFn: (d) =>
          d.trigger(makeEvent({ id: 'par_ec', kind: 'echo_discharge', targetId: 'foe_1', value: 16, label: '回声 16' }), {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
          }),
        tEarlySec: 0.07,
        tLateSec: 0.16,
        checkArcRadiusFreeze: true,
      },
      {
        name: 'ember_flare',
        triggerFn: (d) =>
          d.trigger(makeEvent({ id: 'par_em', kind: 'ember_recoil', targetId: 'ally_1', value: 8, label: '燃血 -8' }), {
            targetPos: BATTLE_STAGE_SLOTS.allyFront,
          }),
        tEarlySec: 0.04,
        tLateSec: 0.16,
        checkPtFreeze: true,
      },
      {
        name: 'heal_ripple',
        triggerFn: (d) =>
          d.trigger(makeEvent({ id: 'par_hl', kind: 'heal', targetId: 'ally_1', value: 24 }), {
            targetPos: BATTLE_STAGE_SLOTS.allyFront,
          }),
        tEarlySec: 0.04,
        tLateSec: 0.14,
      },
      {
        name: 'swap_pedestal',
        triggerFn: (d) =>
          d.trigger(makeEvent({ id: 'par_sw', kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2', value: 1 }), {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.allyBack,
          }),
        tEarlySec: 0.04,
        tLateSec: 0.14,
        checkPtFreeze: true,
      },
    ];

    for (const sc of stageScenarios) {
      // reducedMotion: zero rotation drift, frozen radii/geometry, and ivory <= 0.25
      const rmDir = new BattleVfxDirector({ reducedMotion: true });
      sc.triggerFn(rmDir);
      rmDir.update(sc.tEarlySec);
      const rmEarly = createRecorder();
      rmDir.draw(rmEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rmEarly);
      expect(rmEarly.opNames.length, `reducedMotion ${sc.name} should draw calmly`).toBeGreaterThan(2);

      rmDir.update(sc.tLateSec);
      const rmLate = createRecorder();
      rmDir.draw(rmLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rmLate);
      if (sc.name === 'defeat_ring') {
        expect(rmEarly.fills.length, 'defeat_ring reducedMotion early must emit 0 fills').toBe(0);
        expect(rmLate.fills.length, 'defeat_ring reducedMotion late must emit 0 fills').toBe(0);
      }

      expect(rmLate.rotations, `reducedMotion ${sc.name} must have zero rotation drift`).toEqual(rmEarly.rotations);
      if (sc.checkArcRadiusFreeze) {
        expect(
          rmLate.arcs.map((a) => Number(a.worldRadius.toFixed(2))),
          `reducedMotion ${sc.name} arcs must not violently expand/shrink`,
        ).toEqual(rmEarly.arcs.map((a) => Number(a.worldRadius.toFixed(2))));
      }
      if (sc.checkPtFreeze) {
        expect(
          rmLate.worldPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`),
          `reducedMotion ${sc.name} geometry must stay static`,
        ).toEqual(rmEarly.worldPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`));
      }
      if (sc.name === 'heal_ripple' || sc.name === 'swap_pedestal' || sc.name === 'ember_flare' || sc.name === 'defeat_ring') {
        expect(
          rmLate.recordedEllipses.map((el) => `${el.worldRx.toFixed(1)},${el.worldRy.toFixed(1)}`),
          `reducedMotion ${sc.name} ellipses must stay static`,
        ).toEqual(rmEarly.recordedEllipses.map((el) => `${el.worldRx.toFixed(1)},${el.worldRy.toFixed(1)}`));
      }
      for (const p of [...rmEarly.paints, ...rmLate.paints]) {
        if (isWarmIvoryStyle(p.style)) {
          expect(p.effectiveAlpha, `reducedMotion ${sc.name} ivory alpha <= 0.25`).toBeLessThanOrEqual(0.25 + 1e-4);
        }
      }

      // reducedStimulus: softer peak alpha than normal & ivory <= 0.36
      const normDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      sc.triggerFn(normDir);
      sc.triggerFn(rsDir);
      normDir.update(sc.tEarlySec);
      rsDir.update(sc.tEarlySec);
      const normRec = createRecorder();
      const rsRec = createRecorder();
      normDir.draw(normRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rsRec);

      const normMaxAlpha = Math.max(0, ...normRec.paints.map((p) => p.effectiveAlpha));
      const rsMaxAlpha = Math.max(0, ...rsRec.paints.map((p) => p.effectiveAlpha));
      expect(
        rsMaxAlpha,
        `reducedStimulus ${sc.name} peak alpha (${rsMaxAlpha.toFixed(3)}) must be strictly softer than normal (${normMaxAlpha.toFixed(3)})`,
      ).toBeLessThan(normMaxAlpha - 0.05);
      for (const p of rsRec.paints) {
        if (isWarmIvoryStyle(p.style)) {
          expect(p.effectiveAlpha, `reducedStimulus ${sc.name} ivory alpha <= 0.36`).toBeLessThanOrEqual(0.36);
        }
      }
    }

    // [P1-8] drawSealStamp must not allocate an inline traceStamp closure per frame
    const vfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    expect(vfxSrc).not.toMatch(/const\s+traceStamp\s*=/);
  });

  it('[8d9efd84 P1-1] separates element_residue aftermath after impact (>=55ms) and softens cast_sigil & element_projectile opacity once impact lands', () => {
    const opts = getElementalDrawOptions(false, false);
    for (const element of ALL_ELEMENTS) {
      const baseEff: ElementalEffectView = {
        ageMs: 0,
        durationMs: 440,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.elFire,
        angle: 0,
        scale: 1,
        seedPhase: 0.6,
        isHeavy: true,
        element,
        skillTier: 'heavy',
      };

      // During hitstop (ageMs=0) and immediate strike window (ageMs=30ms < 55ms), residue draws 0 ops!
      for (const earlyAge of [0, 30]) {
        const earlyRec = createRecorder();
        drawElementResidue(earlyRec.ctx, { ...baseEff, ageMs: earlyAge }, opts);
        assertCleanCanvas(earlyRec);
        expect(
          earlyRec.opNames.length,
          `${element} residue must remain silent at ageMs=${earlyAge}ms (<55ms aftermath stagger)`,
        ).toBe(0);
      }

      // After impact (>= 80ms), residue blooms cleanly!
      const bloomRec = createRecorder();
      drawElementResidue(bloomRec.ctx, { ...baseEff, ageMs: 120 }, opts);
      assertCleanCanvas(bloomRec);
      expect(bloomRec.opNames.length, `${element} residue should bloom at ageMs=120ms`).toBeGreaterThan(4);

      // cast_sigil & element_projectile stay subordinate (peak <= 0.80) and decay below 0.25 by mid-life
      const sigilEarly = createRecorder();
      const sigilMid = createRecorder();
      drawCastSigil(sigilEarly.ctx, { ...baseEff, ageMs: 20, durationMs: 200 }, opts);
      drawCastSigil(sigilMid.ctx, { ...baseEff, ageMs: 110, durationMs: 200 }, opts);
      const maxSigilEarly = Math.max(0, ...sigilEarly.paints.map((p) => p.effectiveAlpha));
      const maxSigilMid = Math.max(0, ...sigilMid.paints.map((p) => p.effectiveAlpha));
      expect(maxSigilEarly, `${element} cast_sigil peak alpha must stay <= 0.80`).toBeLessThanOrEqual(0.80);
      expect(maxSigilMid, `${element} cast_sigil must soften cleanly after impact`).toBeLessThan(0.25);

      const projEarly = createRecorder();
      const projMid = createRecorder();
      drawElementProjectile(projEarly.ctx, { ...baseEff, ageMs: 20, durationMs: 165 }, opts);
      drawElementProjectile(projMid.ctx, { ...baseEff, ageMs: 95, durationMs: 165 }, opts);
      const maxProjEarly = Math.max(0, ...projEarly.paints.map((p) => p.effectiveAlpha));
      const maxProjMid = Math.max(0, ...projMid.paints.map((p) => p.effectiveAlpha));
      expect(maxProjEarly, `${element} projectile peak alpha must stay <= 0.82`).toBeLessThanOrEqual(0.82);
      expect(maxProjMid, `${element} projectile must soften cleanly after impact`).toBeLessThan(0.25);
    }
  });

  it('[8d9efd84 P1-3] keeps callouts clear of foeBackSlots[1] crown/plate and preserves creature-crown & back-plate protection in Phase 3 fallback', () => {
    const foeBack1 = BATTLE_STAGE_SLOTS.foeBackSlots[1]; // (1156, 334)

    for (const reducedMotion of [false, true]) {
      // 1. Targeted burst on foeBackSlots[1] clears crown (1106..1206, 256..382) and mini-plate (x>860, y>382)
      const dir = new BattleVfxDirector({ reducedMotion });
      for (let i = 0; i < 4; i += 1) {
        dir.trigger(
          makeEvent({
            id: `fb1_${reducedMotion}_${i}`,
            kind: i === 0 ? 'crit' : 'hit',
            targetId: 'foe_back_1',
            value: 30 + i * 7,
            effectiveness: 'advantage',
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: foeBack1,
            element: ALL_ELEMENTS[i % ALL_ELEMENTS.length],
          },
        );
      }

      const callouts = (
        dir as unknown as {
          callouts: Array<{ x: number; y: number; text: string; fontSize: number; element: ElementId | null }>;
        }
      ).callouts;
      expect(callouts.length).toBe(4);
      for (const c of callouts) {
        const halfW = Math.max(24, Math.ceil(c.text.length * c.fontSize * 0.44)) + (c.element ? Math.ceil(c.fontSize * 0.9) : 0);
        const halfH = Math.ceil(c.fontSize * 0.55) + 3;
        const hitsFoeBack1Crown =
          c.x + halfW > 1106 && c.x - halfW < 1206 && c.y + halfH > 256 && c.y - halfH < 382;
        const hitsBackMiniPlate = c.x + halfW > 860 && c.y + halfH > 382;
        expect(
          hitsFoeBack1Crown,
          `reduced=${reducedMotion} "${c.text}" at (${c.x},${c.y}) overlapped foeBackSlots[1] crown`,
        ).toBe(false);
        expect(
          hitsBackMiniPlate,
          `reduced=${reducedMotion} "${c.text}" at (${c.x},${c.y}) overlapped foeBack mini-plate`,
        ).toBe(false);
      }

      // 2. Crowded 16-event AoE burst forcing Phase 3 fallback across all slots still protects creature crowns & back-foe mini-plates!
      const crowded = new BattleVfxDirector({ reducedMotion });
      const allTargets = [
        BATTLE_STAGE_SLOTS.foeFront,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
        BATTLE_STAGE_SLOTS.allyFront,
      ] as const;
      for (let i = 0; i < 16; i += 1) {
        crowded.trigger(
          makeEvent({
            id: `p3_crowd_${reducedMotion}_${i}`,
            kind: i % 4 === 0 ? 'crit' : 'hit',
            targetId: `u_${i % 4}`,
            value: 15 + i * 3,
            effectiveness: i % 2 === 0 ? 'advantage' : 'neutral',
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: allTargets[i % allTargets.length]!,
            element: ALL_ELEMENTS[i % ALL_ELEMENTS.length],
          },
        );
      }
      const p3Callouts = (
        crowded as unknown as {
          callouts: Array<{ x: number; y: number; text: string; fontSize: number; element: ElementId | null }>;
        }
      ).callouts;
      expect(p3Callouts.length).toBe(16);
      for (const c of p3Callouts) {
        const halfW = Math.max(20, Math.ceil(c.text.length * c.fontSize * 0.4)) + (c.element ? Math.ceil(c.fontSize * 0.85) : 0);
        const halfH = Math.ceil(c.fontSize * 0.5) + 2;
        const hitsFoeFrontCrown = c.x + halfW > 730 && c.x - halfW < 830 && c.y + halfH > 260 && c.y - halfH < 366;
        const hitsFoeBack1Crown = c.x + halfW > 1116 && c.x - halfW < 1196 && c.y + halfH > 270 && c.y - halfH < 372;
        const hitsBackMiniPlate = c.x + halfW > 860 && c.y + halfH > 384;
        expect(hitsFoeFrontCrown, `Phase-3 "${c.text}" (${c.x},${c.y}) overlapped foeFront crown`).toBe(false);
        expect(hitsFoeBack1Crown, `Phase-3 "${c.text}" (${c.x},${c.y}) overlapped foeBackSlots[1] crown`).toBe(false);
        expect(hitsBackMiniPlate, `Phase-3 "${c.text}" (${c.x},${c.y}) overlapped back-foe mini-plate`).toBe(false);
      }
    }
  });

  it('[8d9efd84 P1-4] damps unit tremors (0.35x amp, 0.5x freq), particles (0.65x), and elemental flicker/rotation speeds under reducedStimulus', () => {
    // 1. Unit tremors: bind_tremor, rage_surge, and defeat_fade shudder damped <= 0.40x peak amplitude under reducedStimulus
    const samplePeakTremor = (
      setup: (d: BattleVfxDirector) => void,
      unitId: string,
      startSec: number,
      steps: number,
      dtSec: number,
    ): { normalPeak: number; stimulusPeak: number } => {
      const norm = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      const stim = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      setup(norm);
      setup(stim);
      if (startSec > 0) {
        norm.update(startSec);
        stim.update(startSec);
      }
      let normalPeak = 0;
      let stimulusPeak = 0;
      for (let i = 0; i < steps; i += 1) {
        const nt = norm.getUnitTransform(unitId);
        const st = stim.getUnitTransform(unitId);
        normalPeak = Math.max(normalPeak, Math.abs(nt.offsetX));
        stimulusPeak = Math.max(stimulusPeak, Math.abs(st.offsetX));
        norm.update(dtSec);
        stim.update(dtSec);
      }
      return { normalPeak, stimulusPeak };
    };

    const bindT = samplePeakTremor(
      (d) =>
        d.trigger(makeEvent({ id: 'rs_bind_t', kind: 'bind_attempt', targetId: 'foe_1', value: 65 }), {
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
        }),
      'foe_1',
      0.43,
      20,
      0.01,
    );
    expect(bindT.normalPeak).toBeGreaterThan(1.0);
    expect(bindT.stimulusPeak).toBeGreaterThan(0.1);
    expect(bindT.stimulusPeak).toBeLessThanOrEqual(bindT.normalPeak * 0.4);

    const rageT = samplePeakTremor(
      (d) =>
        d.trigger(makeEvent({ id: 'rs_rage_t', kind: 'bind_fail_rage', targetId: 'foe_1', value: 40 }), {
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
        }),
      'foe_1',
      0.02,
      20,
      0.01,
    );
    expect(rageT.normalPeak).toBeGreaterThan(1.0);
    expect(rageT.stimulusPeak).toBeGreaterThan(0.1);
    expect(rageT.stimulusPeak).toBeLessThanOrEqual(rageT.normalPeak * 0.4);

    const defeatT = samplePeakTremor(
      (d) => d.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0),
      'foe_1',
      0.005,
      10,
      0.005,
    );
    expect(defeatT.normalPeak).toBeGreaterThan(3.0);
    expect(defeatT.stimulusPeak).toBeGreaterThan(0.5);
    expect(defeatT.stimulusPeak).toBeLessThanOrEqual(defeatT.normalPeak * 0.42);

    // 2. drawParticles damps ALL non-ivory particle alpha to <= 0.66 under reducedStimulus
    const pNorm = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const pStim = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    pNorm.trigger(makeEvent({ id: 'rs_part', kind: 'heal', targetId: 'ally_1', value: 25 }), {
      targetPos: BATTLE_STAGE_SLOTS.allyFront,
    });
    pStim.trigger(makeEvent({ id: 'rs_part', kind: 'heal', targetId: 'ally_1', value: 25 }), {
      targetPos: BATTLE_STAGE_SLOTS.allyFront,
    });
    // Strip stageEffects so ONLY particles render
    (pNorm as unknown as { stageEffects: unknown[] }).stageEffects.length = 0;
    (pStim as unknown as { stageEffects: unknown[] }).stageEffects.length = 0;
    const pNormRec = createRecorder();
    const pStimRec = createRecorder();
    pNorm.draw(pNormRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    pStim.draw(pStimRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(pStimRec.fills.length).toBeGreaterThan(0);
    expect(pStimRec.fills.length).toBe(pNormRec.fills.length);
    const maxNormPAlpha = Math.max(0, ...pNormRec.paints.map((p) => p.effectiveAlpha));
    const maxStimPAlpha = Math.max(0, ...pStimRec.paints.map((p) => p.effectiveAlpha));
    expect(maxNormPAlpha).toBeGreaterThan(0.9);
    expect(maxStimPAlpha, 'reducedStimulus particles must damp alpha <= 0.66').toBeLessThanOrEqual(0.66);

    // 3. vfxElements.ts slows flicker/rotation and softens peak fill alpha under reducedStimulus
    const optsNorm = getElementalDrawOptions(false, false);
    const optsStim = getElementalDrawOptions(false, true);
    const fireEff: ElementalEffectView = {
      ageMs: 25,
      durationMs: 280,
      x: BATTLE_STAGE_SLOTS.foeFront.x,
      y: BATTLE_STAGE_SLOTS.foeFront.y,
      sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
      sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
      color: PALETTE.elFire,
      secondaryColor: PALETTE.amberBright,
      angle: 0,
      scale: 1,
      seedPhase: 0.4,
      isHeavy: true,
      element: 'fire',
      skillTier: 'heavy',
    };
    const fNorm = createRecorder();
    const fStim = createRecorder();
    drawFireStrike(fNorm.ctx, fireEff, 0.2, 0.5, 1, optsNorm);
    drawFireStrike(fStim.ctx, fireEff, 0.2, 0.5, 1, optsStim);
    const maxFireFillNorm = Math.max(
      0,
      ...fNorm.paints.filter((p) => p.op === 'fill' && !isWarmIvoryStyle(p.style)).map((p) => p.effectiveAlpha),
    );
    const maxFireFillStim = Math.max(
      0,
      ...fStim.paints.filter((p) => p.op === 'fill' && !isWarmIvoryStyle(p.style)).map((p) => p.effectiveAlpha),
    );
    expect(maxFireFillStim).toBeLessThanOrEqual(maxFireFillNorm * 0.75 + 1e-4);

    // Fire strike tongue tip lateral flicker delta between t=0.05 and t=0.25 must be strictly slower under reducedStimulus
    const measureTipDeltaX = (opts: ReturnType<typeof getElementalDrawOptions>): number => {
      const r1 = createRecorder();
      const r2 = createRecorder();
      drawFireStrike(r1.ctx, fireEff, 0.05, 0.5, 1, opts);
      drawFireStrike(r2.ctx, fireEff, 0.25, 0.5, 1, opts);
      let sum = 0;
      const n = Math.min(r1.worldPts.length, r2.worldPts.length);
      for (let i = 0; i < n; i += 1) {
        sum += Math.abs(r2.worldPts[i]!.x - r1.worldPts[i]!.x);
      }
      return sum;
    };
    const normFlicker = measureTipDeltaX(optsNorm);
    const stimFlicker = measureTipDeltaX(optsStim);
    expect(normFlicker).toBeGreaterThan(20);
    expect(stimFlicker, 'reducedStimulus fire tongue flicker must be damped < 0.55x normal').toBeLessThan(
      normFlicker * 0.55,
    );
  });

  it('[8d9efd84 P1-6] prunes prior-turn unshown delayed effects in beginTurnStep() and never evicts fresh ageMs=0 ahead of negative-age entries at cap', () => {
    // 1. beginTurnStep() discards unshown delayed stageEffects, particles, shakes, hitFlashes, and unitMotions
    //    while preserving already-active (ageMs >= 0) current effects!
    const turnDir = new BattleVfxDirector();
    turnDir.trigger(
      makeEvent({ id: 't1_active', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 65 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        delayMs: 0,
      },
    );
    turnDir.trigger(
      makeEvent({ id: 't1_delayed', kind: 'crit', sourceId: 'foe_2', targetId: 'ally_2', value: 45 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.foeBack,
        targetPos: BATTLE_STAGE_SLOTS.allyBack,
        element: 'fire',
        delayMs: 200,
      },
    );
    turnDir.update(0.02); // t=20ms: t1_active is active (>=0); t1_delayed is still unshown (<0 / ageMs < delayMs)

    turnDir.beginTurnStep();

    const internal = turnDir as unknown as {
      stageEffects: Array<{ ageMs: number; targetId: string | null }>;
      shakes: Array<{ ageMs: number }>;
      hitFlashes: Array<{ ageMs: number; unitId: string }>;
      unitMotions: Array<{ ageMs: number; delayMs: number; unitId: string }>;
      particles: Array<{ active: boolean; ageMs: number }>;
    };
    expect(internal.stageEffects.some((e) => e.ageMs < 0), 'beginTurnStep must discard negative-age stageEffects').toBe(false);
    expect(internal.stageEffects.length, 'already-active stageEffects must survive beginTurnStep').toBeGreaterThan(0);
    expect(internal.shakes.some((s) => s.ageMs < 0), 'beginTurnStep must discard negative-age shakes').toBe(false);
    expect(internal.shakes.length, 'already-active shake must survive beginTurnStep').toBeGreaterThan(0);
    expect(internal.hitFlashes.some((f) => f.ageMs < 0), 'beginTurnStep must discard negative-age hitFlashes').toBe(false);
    expect(internal.hitFlashes.some((f) => f.unitId === 'foe_1'), 'already-active hitFlash must survive').toBe(true);
    expect(
      internal.unitMotions.some((m) => m.ageMs < m.delayMs),
      'beginTurnStep must discard unstarted delayed unitMotions',
    ).toBe(false);
    expect(internal.unitMotions.some((m) => m.unitId === 'foe_1'), 'already-active unitMotion must survive').toBe(true);
    const activeDelayedParticles = internal.particles.filter((p) => p.active && p.ageMs < 0);
    expect(activeDelayedParticles.length, 'beginTurnStep must deactivate negative-age particles').toBe(0);
    expect(turnDir.getActiveParticleCount(), 'active particle count must equal active >=0 particles only').toBe(
      internal.particles.filter((p) => p.active).length,
    );
    expect(turnDir.getActiveParticleCount()).toBeGreaterThan(0);

    // 2. pushStageEffect cap eviction: 23 delayed Tier-3 (ageMs=-200) + 1 fresh active Tier-3 (ageMs=0)
    //    pushing another Tier-3 must evict a negative-age (-200) entry, NEVER the fresh active ageMs=0 entry!
    const capDir = new BattleVfxDirector();
    const capInternal = capDir as unknown as {
      stageEffects: Array<{ kind: string; ageMs: number; targetId: string | null }>;
    };
    // Trigger 23 delayed Tier-3 heal_ripple entries (delayMs = 200 -> ageMs = -200)
    for (let i = 0; i < 23; i += 1) {
      capDir.trigger(
        makeEvent({ id: `cap_del_${i}`, kind: 'heal', targetId: `del_${i}`, value: 10 }),
        { targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 200 },
      );
    }
    // Trigger 1 brand-new active Tier-3 heal_ripple (delayMs = 0 -> ageMs = 0)
    capDir.trigger(
      makeEvent({ id: 'cap_keep_fresh', kind: 'heal', targetId: 'keep_fresh_active', value: 15 }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 0 },
    );
    expect(capInternal.stageEffects.length).toBe(24);

    // Push 1 more active Tier-3 heal_ripple -> MUST evict one of the -200 entries, keeping 'keep_fresh_active'!
    capDir.trigger(
      makeEvent({ id: 'cap_new_incoming', kind: 'heal', targetId: 'new_incoming', value: 20 }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 0 },
    );
    expect(capInternal.stageEffects.length).toBe(24);
    expect(
      capInternal.stageEffects.some((e) => e.targetId === 'keep_fresh_active'),
      'Fresh active ageMs=0 entry must NEVER be evicted ahead of negative-age delayed entries',
    ).toBe(true);
    expect(capInternal.stageEffects.some((e) => e.targetId === 'new_incoming')).toBe(true);
    expect(capInternal.stageEffects.filter((e) => e.ageMs < 0).length).toBe(22);
  });

  it('[8d9efd84 P1-7] spawns and simulates strictly 0 particles when reducedMotion === true (initial and dynamic toggle)', () => {
    const rmDir = new BattleVfxDirector({ reducedMotion: true });
    rmDir.trigger(makeEvent({ id: 'rmp_crit', kind: 'crit', value: 88 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      skillTier: 'ultimate',
    });
    rmDir.trigger(makeEvent({ id: 'rmp_break', kind: 'shield_break', value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    rmDir.trigger(makeEvent({ id: 'rmp_bind', kind: 'bind_success', value: 90 }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    rmDir.trigger(makeEvent({ id: 'rmp_heal', kind: 'heal', value: 30 }), {
      targetPos: BATTLE_STAGE_SLOTS.allyFront,
    });
    rmDir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0);
    expect(rmDir.getActiveParticleCount(), 'reducedMotion must spawn strictly 0 particles').toBe(0);

    // Dynamic toggle: enabling reducedMotion mid-combat immediately clears active particles to 0
    const dynDir = new BattleVfxDirector({ reducedMotion: false });
    dynDir.trigger(makeEvent({ id: 'dyn_crit', kind: 'crit', value: 80 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
    });
    expect(dynDir.getActiveParticleCount()).toBe(20);
    dynDir.setReducedMotion(true);
    expect(dynDir.getActiveParticleCount(), 'setReducedMotion(true) must clear active particles to 0').toBe(0);
  });

  it('[4b845d1d P2-1] promotes { skillTier: "light", isDetonate: true } consistently to ultimate across hit, crit, and choreography', () => {
    for (const kind of ['hit', 'crit'] as const) {
      const lightDet = new BattleVfxDirector();
      const ultDet = new BattleVfxDirector();
      const ev = makeEvent({ id: `det_promo_${kind}`, kind, value: 64, effectiveness: 'neutral' });
      lightDet.trigger(ev, {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'light',
        isDetonate: true,
      });
      ultDet.trigger(ev, {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'ultimate',
        isDetonate: true,
      });

      expect(lightDet.getActiveParticleCount()).toBe(ultDet.getActiveParticleCount());
      expect(lightDet.getActiveParticleCount()).toBe(kind === 'hit' ? 15 : 24);
      expect(lightDet.getCameraOffset()).toEqual(ultDet.getCameraOffset());

      const lightEffects = (
        lightDet as unknown as { stageEffects: Array<{ kind: string; skillTier?: string; durationMs: number }> }
      ).stageEffects;
      for (const effKind of ['cast_sigil', 'element_projectile', 'strike_arc', 'element_residue']) {
        const eff = lightEffects.find((e) => e.kind === effKind);
        expect(eff, `${kind} ${effKind} should exist`).toBeDefined();
        expect(eff!.skillTier, `${kind} ${effKind} must promote light+isDetonate to ultimate`).toBe('ultimate');
      }
      const residue = lightEffects.find((e) => e.kind === 'element_residue')!;
      expect(residue.durationMs).toBe(760);
    }
  });

  it('[551814a1 P1] never pulls unshown delayed impact_flash or unit hitFlash forward past the <3Hz (334ms) governor during coalescing', () => {
    // 1. Cross-frame impact_flash pull-forward bypass (would produce 3.92Hz = 255ms strobe)
    const dir = new BattleVfxDirector();
    dir.trigger(makeEvent({ id: 'pf_if_0', kind: 'crit', targetId: 'foe_1', value: 80 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      delayMs: 0,
    });
    dir.update(0.255); // t = 255ms (first flash finished; 79ms left before 334ms cooldown expires)
    dir.trigger(makeEvent({ id: 'pf_if_1', kind: 'crit', targetId: 'foe_1', value: 82 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      delayMs: 80, // effectiveClockMs = 335 >= 334 -> accepted as delayed (-80ms)
    });
    dir.trigger(makeEvent({ id: 'pf_if_2', kind: 'crit', targetId: 'foe_1', value: 90 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water',
      delayMs: 0, // within 80ms of -80ms, MUST NOT pull -80ms to 0ms (255ms < 334ms)!
    });
    const stageEffectsA = (
      dir as unknown as {
        stageEffects: Array<{ kind: string; ageMs: number; element?: ElementId | null; suppressCoreFlare?: boolean }>;
      }
    ).stageEffects;
    const flashesA = stageEffectsA.filter((e) => e.kind === 'impact_flash');
    const metalStrikeA = stageEffectsA.find((e) => e.kind === 'strike_arc' && e.element === 'metal');
    expect(flashesA).toHaveLength(1);
    expect(metalStrikeA).toBeDefined();
    expect(flashesA[0]!.ageMs, 'delayed impact_flash must NEVER be pulled forward toward 0ms (t=255ms < 334ms)').toBeLessThan(-80);
    expect(
      flashesA[0]!.ageMs,
      'delayed impact_flash shifts back with pf_if_2 75ms crit hitstop to -155ms (t=410ms >= 334ms)',
    ).toBeCloseTo(-155, 4);
    expect(metalStrikeA!.suppressCoreFlare, 'aligned delayed strike_arc keeps core flare').toBe(false);
    dir.update(0.155); // t = 410ms (75ms hitstop + 80ms delay): flash & strike_arc land in lockstep
    expect(flashesA[0]!.ageMs).toBeCloseTo(0, 4);
    expect(metalStrikeA!.ageMs).toBeCloseTo(0, 4);

    // 2. Single-step impact_flash pull-forward bypass (0ms, 340ms, then 265ms would produce 3.77Hz = 265ms strobe)
    const stepDir = new BattleVfxDirector();
    stepDir.trigger(makeEvent({ id: 'pf_ss_0', kind: 'crit', targetId: 'foe_1', value: 70 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      delayMs: 0,
    });
    stepDir.trigger(makeEvent({ id: 'pf_ss_1', kind: 'crit', targetId: 'foe_1', value: 75 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      delayMs: 340,
    });
    stepDir.trigger(makeEvent({ id: 'pf_ss_2', kind: 'crit', targetId: 'foe_1', value: 85 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      delayMs: 265, // 75ms earlier than 340ms, MUST NOT pull -340ms to -265ms (< 334ms from 0ms)!
    });
    const flashesB = (
      stepDir as unknown as { stageEffects: Array<{ kind: string; ageMs: number }> }
    ).stageEffects.filter((e) => e.kind === 'impact_flash');
    expect(flashesB).toHaveLength(2);
    expect(flashesB[1]!.ageMs, 'delayed impact_flash must remain at -340ms, not pulled to -265ms').toBeCloseTo(-340, 4);

    // 3. setUnitHitFlash pull-forward bypass (t=0, t=306 delay=28, then delay=0 would produce 3.27Hz = 306ms strobe)
    const hfDir = new BattleVfxDirector();
    hfDir.trigger(makeEvent({ id: 'pf_hf_0', kind: 'hit', targetId: 'foe_1', value: 25 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 0,
    });
    hfDir.update(0.306); // t = 306ms (dark since 33ms; 28ms left before 334ms cooldown expires)
    expect(hfDir.getUnitTransform('foe_1').hitFlash).toBe(0);
    hfDir.trigger(makeEvent({ id: 'pf_hf_1', kind: 'hit', targetId: 'foe_1', value: 28 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 28, // effectiveClockMs = 334 >= 334 -> queued at -28ms
    });
    hfDir.trigger(makeEvent({ id: 'pf_hf_2', kind: 'hit', targetId: 'foe_1', value: 30 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 0, // within 30ms of -28ms, MUST NOT promote -28ms to 0ms at t=306ms!
    });
    expect(hfDir.getUnitTransform('foe_1').hitFlash, 'must stay dark at t=306ms (<334ms)').toBe(0);
    hfDir.update(0.03); // t = 336ms (still inside pf_hf_2's 45ms hitstop [306..351ms] -> no mid-hitstop ghost-flash!)
    expect(
      hfDir.getUnitTransform('foe_1').hitFlash,
      'must stay dark at t=336ms while pf_hf_2 45ms hitstop pushes pf_hf_1 to t=379ms',
    ).toBe(0);
    hfDir.update(0.045); // t = 381ms (>= 379ms = 306ms + 45ms hitstop + 28ms delay >= 334ms)
    expect(
      hfDir.getUnitTransform('foe_1').hitFlash,
      'governor-approved hitstop-synced flash fires cleanly at t=379ms aligned with strike_arc',
    ).toBeGreaterThan(0);
    const hfStrikes = (
      hfDir as unknown as { stageEffects: Array<{ kind: string; ageMs: number; suppressCoreFlare?: boolean }> }
    ).stageEffects.filter((e) => e.kind === 'strike_arc');
    expect(hfStrikes.some((s) => s.suppressCoreFlare === false && s.ageMs >= 0)).toBe(true);
  });
});

describe('RedTeam Audit Fixes (9b97589c + 7a0e268b Photosensitivity, Calm Mode & Governor)', () => {
  it('[9b97589c P0-1] enforces global <3Hz (>=334ms) UnitHitFlash governor across distinct units, allows same-beat <=30ms AoE hits, and advances clock on <30ms refresh', () => {
    // 1. Staggered beats across DIFFERENT units (t=0 foe_1, t=200 ally_1, t=400 foe_2) must NOT strobe >3Hz!
    const stagDir = new BattleVfxDirector();
    stagDir.trigger(
      makeEvent({ id: 'gl_hf_0', kind: 'hit', targetId: 'foe_1', value: 24 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    expect(stagDir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);

    stagDir.update(0.2); // t = 200ms (< 334ms)
    stagDir.trigger(
      makeEvent({ id: 'gl_hf_1', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 22 }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 0 },
    );
    expect(
      stagDir.getUnitTransform('ally_1').hitFlash,
      'Beat 1 at t=200ms on ally_1 (<334ms after foe_1 at t=0ms) must be globally governed to 0',
    ).toBe(0);

    stagDir.update(0.2); // t = 400ms (>= 334ms after t=0ms)
    stagDir.trigger(
      makeEvent({ id: 'gl_hf_2', kind: 'hit', targetId: 'foe_2', value: 26 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, delayMs: 0 },
    );
    expect(
      stagDir.getUnitTransform('foe_2').hitFlash,
      'Beat 2 at t=400ms (>=334ms) flashes cleanly again',
    ).toBeGreaterThan(0);

    // 2. Simultaneous same-beat AoE hits on 2 distinct units within <=30ms flash together cleanly,
    //    while delayed Beat 1 (200ms) and chain-creep at t=45ms are blocked!
    const aoeDir = new BattleVfxDirector();
    aoeDir.trigger(
      makeEvent({ id: 'gl_aoe_0', kind: 'hit', targetId: 'foe_1', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    aoeDir.trigger(
      makeEvent({ id: 'gl_aoe_1', kind: 'hit', targetId: 'foe_2', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, delayMs: 0 },
    );
    expect(aoeDir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);
    expect(aoeDir.getUnitTransform('foe_2').hitFlash).toBeGreaterThan(0);

    aoeDir.update(0.02); // t=20ms: within <=30ms same-beat window
    aoeDir.trigger(
      makeEvent({ id: 'gl_aoe_2', kind: 'hit', targetId: 'foe_3', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1], delayMs: 0 },
    );
    expect(aoeDir.getUnitTransform('foe_3').hitFlash).toBeGreaterThan(0);

    aoeDir.update(0.025); // t=45ms (> 30ms past beat anchor t=0ms): chain-creep blocked!
    aoeDir.trigger(
      makeEvent({ id: 'gl_aoe_creep', kind: 'hit', targetId: 'ally_1', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 0 },
    );
    expect(aoeDir.getUnitTransform('ally_1').hitFlash, 'Chain-creep at t=45ms (>30ms from beat anchor) must be blocked').toBe(0);

    // 3. Refreshing an already-lit hitFlash at t=20ms (<30ms) advances both per-unit & global flash clocks to 20ms,
    //    so dark->bright flash at t=340ms (320ms < 334ms after refresh peak) is blocked and succeeds at t=354ms!
    const refDir = new BattleVfxDirector();
    refDir.trigger(
      makeEvent({ id: 'gl_ref_0', kind: 'hit', targetId: 'foe_1', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    refDir.update(0.02); // t = 20ms (< 30ms)
    refDir.trigger(
      makeEvent({ id: 'gl_ref_1', kind: 'hit', targetId: 'foe_1', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    expect(refDir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);

    refDir.update(0.32); // t = 340ms (320ms after refresh peak at 20ms < 334ms!)
    expect(refDir.getUnitTransform('foe_1').hitFlash).toBe(0);
    refDir.trigger(
      makeEvent({ id: 'gl_ref_early_same', kind: 'hit', targetId: 'foe_1', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    refDir.trigger(
      makeEvent({ id: 'gl_ref_early_other', kind: 'hit', targetId: 'ally_1', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront },
    );
    expect(refDir.getUnitTransform('foe_1').hitFlash, 'Per-unit flash at 320ms after refresh peak must be blocked').toBe(0);
    expect(refDir.getUnitTransform('ally_1').hitFlash, 'Global flash at 320ms after refresh peak must be blocked').toBe(0);

    refDir.update(0.014); // t = 354ms (334ms after refresh peak at 20ms)
    refDir.trigger(
      makeEvent({ id: 'gl_ref_ok', kind: 'hit', targetId: 'ally_1', value: 20 }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront },
    );
    expect(refDir.getUnitTransform('ally_1').hitFlash).toBeGreaterThan(0);
  });

  it('[9b97589c P0-2] gates ExploreScene unit aura periodic pulses & spark/droplet alpha on reducedMotion || reducedStimulus', () => {
    const exploreSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const legacyStart = exploreSrc.indexOf('private drawUnitClanPresenceAura(');
    if (legacyStart > 0) {
      const auraEnd = exploreSrc.indexOf('private drawUnitClanTelemetryRibbon(', legacyStart);
      expect(auraEnd).toBeGreaterThan(legacyStart);
      const auraBody = exploreSrc.slice(legacyStart, auraEnd);
      expect(auraBody).toMatch(/const\s+calmAura\s*=\s*this\.reducedMotion\s*\|\|\s*this\.reducedStimulus\s*;/);
      expect(auraBody).not.toMatch(/this\.reducedMotion\s*\?/);
      expect(auraBody).toMatch(/0\.58/);
    } else {
      // ExploreScene migrated to dual-pass drawUnitStatusAuras (underlay + overlay):
      // 1. Verify BOTH underlay and overlay passes inside drawBattleUnitWithPedestal assign live
      //    this.reducedMotion and this.reducedStimulus (never literal false).
      const pedStart = exploreSrc.indexOf('private drawBattleUnitWithPedestal(');
      const pedEnd = exploreSrc.indexOf('private resolveBackAllyPartySlotIndex(', pedStart);
      expect(pedStart).toBeGreaterThan(0);
      expect(pedEnd).toBeGreaterThan(pedStart);
      const pedBody = exploreSrc.slice(pedStart, pedEnd);
      expect(pedBody).toContain('SCRATCH_STATUS_AURA_UNDERLAY.reducedMotion = this.reducedMotion;');
      expect(pedBody).toContain('SCRATCH_STATUS_AURA_UNDERLAY.reducedStimulus = this.reducedStimulus;');
      expect(pedBody).toContain('SCRATCH_STATUS_AURA_OVERLAY.reducedMotion = this.reducedMotion;');
      expect(pedBody).toContain('SCRATCH_STATUS_AURA_OVERLAY.reducedStimulus = this.reducedStimulus;');
      expect(pedBody).toContain('drawUnitStatusAuras(ctx, SCRATCH_STATUS_AURA_UNDERLAY);');
      expect(pedBody).toContain('drawUnitStatusAuras(ctx, SCRATCH_STATUS_AURA_OVERLAY);');

      // 2. Verify drawUnitStatusAuras itself freezes periodic pulses and attenuates droplet/flame/cinder
      //    fill alpha under reducedMotion: false, reducedStimulus: true.
      const baseAuraInput = {
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        plinthX: BATTLE_STAGE_SLOTS.foeFront.x,
        plinthY: BATTLE_STAGE_SLOTS.foeFront.y + 48,
        size: 128,
        isFront: true,
        shield: 18,
        maxHp: 80,
        weakness: 2,
        statuses: [
          { id: 'corrode', shortLabel: '蚀', stacks: 4, duration: 2, tone: 'corrode' as const },
          { id: 'ember', shortLabel: '烬', stacks: 3, duration: 2, tone: 'ember' as const },
          { id: 'seal', shortLabel: '印', stacks: 3, duration: 2, tone: 'seal' as const },
          { id: 'echo', shortLabel: '鸣', stacks: 2, duration: 2, tone: 'echo' as const },
          { id: 'vulnerable', shortLabel: '易', stacks: 2, duration: 2, tone: 'debuff' as const },
          { id: 'charge_lock', shortLabel: '封', stacks: 1, duration: 1, tone: 'debuff' as const },
        ],
        clanTelemetry: {
          corrodeStacks: 4,
          corrodeDefShred: 6,
          corrodeEotDamage: 8,
          sealStacks: 3,
          sealSlow: 1,
          echoStacks: 2,
          pendingEcho: 12,
          emberStacks: 3,
          emberBonusPct: 24,
        },
        reducedMotion: false,
      };
      const rsT1 = createRecorder();
      const rsT2 = createRecorder();
      drawUnitStatusAuras(rsT1.ctx, { ...baseAuraInput, animTimeSec: 0.1, reducedStimulus: true });
      drawUnitStatusAuras(rsT2.ctx, { ...baseAuraInput, animTimeSec: 1.7, reducedStimulus: true });
      expect(rsT1.paints.length).toBeGreaterThan(0);
      expect(rsT1.paints, 'reducedStimulus drawUnitStatusAuras must freeze periodic pulses').toEqual(
        rsT2.paints,
      );
      expect(rsT1.worldPts, 'reducedStimulus drawUnitStatusAuras geometry must stay static').toEqual(
        rsT2.worldPts,
      );

      const kineticInput = {
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        plinthX: BATTLE_STAGE_SLOTS.foeFront.x,
        plinthY: BATTLE_STAGE_SLOTS.foeFront.y + 48,
        size: 128,
        isFront: true,
        shield: 0,
        maxHp: 80,
        weakness: 0,
        statuses: [
          { id: 'corrode', shortLabel: '蚀', stacks: 4, duration: 2, tone: 'corrode' as const },
          { id: 'ember', shortLabel: '烬', stacks: 3, duration: 2, tone: 'ember' as const },
        ],
        clanTelemetry: {
          corrodeStacks: 4,
          corrodeDefShred: 6,
          corrodeEotDamage: 8,
          sealStacks: 0,
          sealSlow: 0,
          echoStacks: 0,
          pendingEcho: 0,
          emberStacks: 3,
          emberBonusPct: 24,
        },
        reducedMotion: false,
      };
      const normRec = createRecorder();
      const rsKineticRec = createRecorder();
      drawUnitStatusAuras(normRec.ctx, { ...kineticInput, animTimeSec: 0.35, reducedStimulus: false });
      drawUnitStatusAuras(rsKineticRec.ctx, { ...kineticInput, animTimeSec: 0.35, reducedStimulus: true });
      const maxFillNorm = Math.max(
        0,
        ...normRec.paints.filter((p) => p.op === 'fill').map((p) => p.effectiveAlpha),
      );
      const maxFillRs = Math.max(
        0,
        ...rsKineticRec.paints.filter((p) => p.op === 'fill').map((p) => p.effectiveAlpha),
      );
      expect(maxFillNorm).toBeGreaterThan(0.8);
      expect(maxFillRs).toBeGreaterThan(0);
      expect(
        maxFillRs,
        'reducedStimulus drawUnitStatusAuras droplet/flame/cinder fill alpha must stay strictly attenuated <= 0.58',
      ).toBeLessThanOrEqual(0.58);
      expect(maxFillRs).toBeLessThan(maxFillNorm);
    }
  });

  it('[9b97589c P1-2] sets impact_flash freezeDuringHitstop=false and links suppressCoreFlare on strike_arc to <3Hz governor & light/disadvantage metal strikes', () => {
    // 1. impact_flash has freezeDuringHitstop === false and advances on real time during hitstop
    const flDir = new BattleVfxDirector();
    flDir.trigger(
      makeEvent({ id: 'p12_crit', kind: 'crit', targetId: 'foe_1', value: 88 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    const flEffects = (
      flDir as unknown as {
        stageEffects: Array<{ kind: string; freezeDuringHitstop: boolean; ageMs: number; durationMs: number; suppressCoreFlare?: boolean }>;
      }
    ).stageEffects;
    const critFlash = flEffects.find((e) => e.kind === 'impact_flash')!;
    expect(critFlash).toBeDefined();
    expect(critFlash.freezeDuringHitstop).toBe(false);

    flDir.update(0.04); // 40ms inside 75ms crit hitstop
    expect(flDir.getHitstopRemainingMs()).toBeCloseTo(35, 3);
    expect(critFlash.ageMs, 'impact_flash must advance in real time during hitstop').toBeCloseTo(40, 3);
    // Expires strictly at 145ms real time (NOT 145 + 75 = 220ms!)
    flDir.update(0.11); // total 150ms real time
    expect(flEffects.some((e) => e.kind === 'impact_flash')).toBe(false);

    // 2. Second rapid crit at t=100ms (<334ms refractory) sets suppressCoreFlare=true on strike_arc and omits #FFF6DF core fills
    const govDir = new BattleVfxDirector();
    govDir.trigger(
      makeEvent({ id: 'p12_g0', kind: 'crit', targetId: 'foe_1', value: 84 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
    );
    govDir.update(0.1); // t = 100ms (< 334ms)
    govDir.trigger(
      makeEvent({ id: 'p12_g1', kind: 'crit', targetId: 'foe_2', value: 84 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, element: 'metal' },
    );
    const govStrikes = (
      govDir as unknown as {
        stageEffects: Array<{ kind: string; targetId: string | null; suppressCoreFlare?: boolean }>;
      }
    ).stageEffects.filter((e) => e.kind === 'strike_arc');
    const firstStrike = govStrikes.find((e) => e.targetId === 'foe_1')!;
    const secondStrike = govStrikes.find((e) => e.targetId === 'foe_2')!;
    expect(firstStrike.suppressCoreFlare).not.toBe(true);
    expect(secondStrike.suppressCoreFlare).toBe(true);

    // Render ONLY the suppressed strike_arc (isolate from pooled particles) and verify zero #FFF6DF fills and heavily attenuated #FFF6DF strokes (<= 0.25)
    const govInternal = govDir as unknown as { stageEffects: unknown[]; activeParticleCount: number };
    govInternal.stageEffects = [secondStrike];
    govInternal.activeParticleCount = 0;
    const supRec = createRecorder();
    govDir.draw(supRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(supRec);
    const supIvoryFills = supRec.paints.filter((p) => p.op === 'fill' && isWarmIvoryStyle(p.style));
    expect(supIvoryFills.length, 'Governor-suppressed strike_arc must emit 0 #FFF6DF core fills').toBe(0);
    for (const p of supRec.paints) {
      if (isWarmIvoryStyle(p.style)) {
        expect(p.effectiveAlpha, 'Governor-suppressed strike_arc #FFF6DF strokes must stay <= 0.25').toBeLessThanOrEqual(0.25);
      }
    }

    // 3. Explicit light neutral metal strike also sets suppressCoreFlare=true
    const lightMetal = new BattleVfxDirector();
    lightMetal.trigger(
      makeEvent({ id: 'p12_lm', kind: 'hit', targetId: 'foe_1', value: 20, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal', skillTier: 'light' },
    );
    const lmStrike = (
      lightMetal as unknown as { stageEffects: Array<{ kind: string; suppressCoreFlare?: boolean }> }
    ).stageEffects.find((e) => e.kind === 'strike_arc')!;
    expect(lmStrike.suppressCoreFlare).toBe(true);
  });

  it('[9b97589c P1-3 + P1-4] enforces full reducedStimulus restraint (monotonic damped recoil with 0 jitter, 0 spin, 0 ivory particles, 0 boss/bind slam, 0 element flicker, <2Hz settle) and reducedMotion 0 ivory & <=0.22 bind fills', () => {
    // 1. reducedStimulus: monotonic zero-oscillation damped camera recoil (<0.5x full, zero sign reversals), while reducedMotion is exact {0,0}
    const fullShake = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const rsShake = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const rmShake = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: true });
    const critEv = makeEvent({ id: 'rs_sh_crit', kind: 'crit', value: 90 });
    const critCtx = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire' as const,
    };
    fullShake.trigger(critEv, critCtx);
    rsShake.trigger(critEv, critCtx);
    rmShake.trigger(critEv, critCtx);
    expect(rmShake.getCameraOffset()).toEqual({ x: 0, y: 0 });
    const fullMag0 = Math.hypot(fullShake.getCameraOffset().x, fullShake.getCameraOffset().y);
    const rsSamplesX: number[] = [rsShake.getCameraOffset().x];
    const rsSamplesY: number[] = [rsShake.getCameraOffset().y];
    const rsMag0 = Math.hypot(rsSamplesX[0]!, rsSamplesY[0]!);
    expect(rsMag0).toBeGreaterThan(0);
    expect(rsMag0).toBeLessThan(fullMag0 * 0.5);
    let prevMag = rsMag0;
    for (let step = 0; step < 12; step += 1) {
      rsShake.update(0.016);
      const off = rsShake.getCameraOffset();
      rsSamplesX.push(off.x);
      rsSamplesY.push(off.y);
      const mag = Math.hypot(off.x, off.y);
      expect(mag, 'reducedStimulus camera recoil must decay monotonically').toBeLessThanOrEqual(prevMag + 1e-6);
      prevMag = mag;
    }
    const countReversals = (arr: readonly number[]): number => {
      let flips = 0;
      let prevSign = 0;
      for (const v of arr) {
        const s = Math.abs(v) < 1e-4 ? 0 : Math.sign(v);
        if (s !== 0) {
          if (prevSign !== 0 && s !== prevSign) flips += 1;
          prevSign = s;
        }
      }
      return flips;
    };
    expect(countReversals(rsSamplesX), 'reducedStimulus camera X must have 0 high-freq sign reversals').toBe(0);
    expect(countReversals(rsSamplesY), 'reducedStimulus camera Y must have 0 high-freq sign reversals').toBe(0);

    // 2. reducedStimulus: preserves particle count contract while freezing spin & replacing #FFF6DF fills with attenuated accent color
    const rsPart = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsPart.trigger(makeEvent({ id: 'rs_p_crit', kind: 'crit', value: 88 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'wood',
      skillTier: 'ultimate',
    });
    expect(rsPart.getActiveParticleCount()).toBeGreaterThan(0);
    const pSlots = (
      rsPart as unknown as { particles: Array<{ active: boolean; angle: number; spin: number; color: string }> }
    ).particles.filter((p) => p.active);
    const anglesBefore = pSlots.map((p) => p.angle);
    rsPart.update(0.14); // past 75ms hitstop + 65ms flight
    const anglesAfter = pSlots.map((p) => p.angle);
    expect(anglesAfter, 'reducedStimulus must freeze particle spin').toEqual(anglesBefore);

    // Metal crit particles under reducedStimulus emit 0 #FFF6DF particle fills
    const rsIvoryPart = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsIvoryPart.trigger(makeEvent({ id: 'rs_p_metal', kind: 'crit', value: 88 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
    });
    (rsIvoryPart as unknown as { stageEffects: unknown[] }).stageEffects.length = 0;
    const rsPartRec = createRecorder();
    rsIvoryPart.draw(rsPartRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rsPartRec);
    expect(rsPartRec.fills.length).toBeGreaterThan(0);
    expect(
      rsPartRec.paints.filter((p) => isWarmIvoryStyle(p.style)).length,
      'reducedStimulus must drop #FFF6DF particle fills/streaks',
    ).toBe(0);

    // 3. reducedStimulus: drawBossIntro has no band wipe unfold & no rotating astrolabe
    const rsBoss = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsBoss.trigger(makeEvent({ id: 'rs_boss', kind: 'boss_intro', sourceId: null, targetId: null, label: '镇庭巨像' }));
    rsBoss.update(0.38); // 30ms into band unfold
    const bRec1 = createRecorder();
    rsBoss.draw(bRec1.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    const band1 = bRec1.fillRects.find((r) => r.h >= 96 && r.h <= 116);
    expect(band1?.w).toBe(VIEWPORT.width);
    rsBoss.update(0.3);
    const bRec2 = createRecorder();
    rsBoss.draw(bRec2.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(bRec2.rotations, 'reducedStimulus boss_intro astrolabe must not rotate').toEqual(bRec1.rotations);

    // 4. reducedStimulus: drawBindSuccess has zero 1.38x slam scale
    const rsBind = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsBind.trigger(makeEvent({ id: 'rs_bs_slam', kind: 'bind_success', targetId: 'foe_1', value: 80 }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    const bsEarly = createRecorder();
    rsBind.draw(bsEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    // Outer ring at t=0 without 1.38x slam has radius === 38 (with 1.38x slam it was 38*1.38 = 52.44!)
    const maxBsR = Math.max(0, ...bsEarly.arcs.map((a) => a.worldRadius));
    expect(maxBsR, 'reducedStimulus bind_success must not slam at 1.38x').toBeLessThanOrEqual(38.5);

    // 5. reducedStimulus: bind_tremor / rage_surge / defeat_fade have zero sign-reversal high-freq oscillation
    const countSignReversals = (
      setup: (d: BattleVfxDirector) => void,
      unitId: string,
      startSec: number,
      steps: number,
      dtSec: number,
    ): number => {
      const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      setup(dir);
      if (startSec > 0) dir.update(startSec);
      let prevSign = 0;
      let reversals = 0;
      for (let i = 0; i < steps; i += 1) {
        const ox = dir.getUnitTransform(unitId).offsetX;
        const sign = Math.abs(ox) > 0.01 ? Math.sign(ox) : 0;
        if (sign !== 0 && prevSign !== 0 && sign !== prevSign) {
          reversals += 1;
        }
        if (sign !== 0) prevSign = sign;
        dir.update(dtSec);
      }
      return reversals;
    };
    expect(
      countSignReversals(
        (d) =>
          d.trigger(makeEvent({ id: 'rs_osc_bind', kind: 'bind_attempt', targetId: 'foe_1', value: 65 }), {
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
          }),
        'foe_1',
        0.43,
        25,
        0.01,
      ),
      'reducedStimulus bind_tremor must not oscillate across zero',
    ).toBe(0);
    expect(
      countSignReversals(
        (d) =>
          d.trigger(makeEvent({ id: 'rs_osc_rage', kind: 'bind_fail_rage', targetId: 'foe_1', value: 40 }), {
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
          }),
        'foe_1',
        0.01,
        24,
        0.01,
      ),
      'reducedStimulus rage_surge must not oscillate across zero',
    ).toBe(0);
    expect(
      countSignReversals((d) => d.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0), 'foe_1', 0.005, 12, 0.005),
      'reducedStimulus defeat_fade must not shudder back-and-forth',
    ).toBe(0);

    // 6. vfxElements.ts under reducedStimulus: zero time-varying rotation/flicker (REDUCED_STIMULUS_MOTION_SPEED === 0)
    const optsStim = getElementalDrawOptions(false, true);
    const woodEff: ElementalEffectView = {
      ageMs: 60,
      durationMs: 280,
      x: BATTLE_STAGE_SLOTS.foeFront.x,
      y: BATTLE_STAGE_SLOTS.foeFront.y,
      sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
      sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
      color: PALETTE.elWood,
      secondaryColor: PALETTE.jadeBright,
      angle: 0,
      scale: 1,
      seedPhase: 0.7,
      isHeavy: true,
      element: 'wood',
      skillTier: 'ultimate',
    };
    const res1 = createRecorder();
    const res2 = createRecorder();
    drawElementResidue(res1.ctx, { ...woodEff, ageMs: 90, durationMs: 440 }, optsStim);
    drawElementResidue(res2.ctx, { ...woodEff, ageMs: 260, durationMs: 440 }, optsStim);
    expect(res2.rotations, 'reducedStimulus wood residue leaf rotations must be strictly 0 drift').toEqual(res1.rotations);

    // 7. reducedMotion: resolveIvoryAlpha === 0, zero #FFF6DF paints across crits/frost/bind_success,
    //    and bind_success / bind_fail_rage fills stay <= 0.22 effectiveAlpha!
    expect(resolveIvoryAlpha(0.95, getElementalDrawOptions(true, false))).toBe(0);
    expect(resolveIvoryAlpha(0.95, getElementalDrawOptions(true, true))).toBe(0);

    for (const element of ALL_ELEMENTS) {
      const rmCrit = new BattleVfxDirector({ reducedMotion: true });
      rmCrit.trigger(makeEvent({ id: `rm_zero_iv_${element}`, kind: 'crit', value: 92 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element,
        skillTier: 'ultimate',
      });
      const rec = createRecorder();
      rmCrit.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec);
      expect(
        rec.paints.filter((p) => isWarmIvoryStyle(p.style)).length,
        `reducedMotion ${element} crit must emit 0 #FFF6DF paints`,
      ).toBe(0);
    }

    for (const kind of ['bind_attempt', 'bind_success', 'bind_fail_rage', 'shield_break'] as const) {
      const rmRit = new BattleVfxDirector({ reducedMotion: true });
      rmRit.trigger(makeEvent({ id: `rm_rit_${kind}`, kind, targetId: 'foe_1', value: 75 }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      rmRit.update(0.05);
      const rec = createRecorder();
      rmRit.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec);
      expect(
        rec.paints.filter((p) => isWarmIvoryStyle(p.style)).length,
        `reducedMotion ${kind} must emit 0 #FFF6DF paints`,
      ).toBe(0);
      for (const p of rec.paints) {
        if (p.op === 'fill' || p.op === 'fillRect') {
          expect(
            p.effectiveAlpha,
            `reducedMotion ${kind} ${p.op} effectiveAlpha must stay <= 0.22`,
          ).toBeLessThanOrEqual(0.22 + 1e-4);
        }
      }
    }
  });

  it('[9b97589c P2] preserves targeted targetId on untargeted impact_flash coalescing and guards lag-spike skipped flashes from poisoning refractory cooldown', () => {
    // 1. Coalescing targeted impact_flash into untargeted existing assigns existing.targetId
    const coalDir = new BattleVfxDirector();
    coalDir.trigger(
      makeEvent({ id: 'p2_untargeted', kind: 'crit', targetId: null, value: 60 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', delayMs: 200 },
    );
    coalDir.trigger(
      makeEvent({ id: 'p2_targeted', kind: 'crit', targetId: 'foe_1', value: 85 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', delayMs: 200 },
    );
    const coalFlash = (
      coalDir as unknown as { stageEffects: Array<{ kind: string; targetId: string | null }> }
    ).stageEffects.find((e) => e.kind === 'impact_flash')!;
    expect(coalFlash.targetId).toBe('foe_1');

    // 2. Lag-spike step skipping delayed hitFlash & impact_flash past durationMs does NOT burn refractory cooldown
    const lagDir = new BattleVfxDirector();
    lagDir.trigger(
      makeEvent({ id: 'p2_lag_delayed', kind: 'crit', targetId: 'foe_1', value: 70 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', delayMs: 100 },
    );
    // Single 350ms lag-spike skips delayed hitFlash (100..133ms) AND impact_flash (100..245ms) completely unseen!
    lagDir.update(0.35); // clock = 350ms (only 250ms after 100ms, < 334ms if wrongly recorded!)
    expect(lagDir.getUnitTransform('foe_1').hitFlash).toBe(0);

    // Immediate fresh crit at t=350ms MUST flash both unit hitFlash and impact_flash cleanly!
    lagDir.trigger(
      makeEvent({ id: 'p2_lag_after', kind: 'crit', targetId: 'foe_1', value: 80 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
    );
    expect(
      lagDir.getUnitTransform('foe_1').hitFlash,
      'Lag-spike skipped delayed hitFlash must not poison refractory cooldown',
    ).toBeGreaterThan(0);
    const lagFlashes = (
      lagDir as unknown as { stageEffects: Array<{ kind: string; ageMs: number }> }
    ).stageEffects.filter((e) => e.kind === 'impact_flash' && e.ageMs === 0);
    expect(
      lagFlashes.length,
      'Lag-spike skipped delayed impact_flash must not poison refractory cooldown',
    ).toBe(1);
  });

  it('[dc9ccf1c P1-1 & P2-1] suppresses core flares on staggered 31..80ms, governor-rejected pull-forward & out-of-order delayed strikes, and advances unit hitFlash clock on active+near-delay rewind', () => {
    // 1. Staggered 31..80ms follow-up on same target (0ms then 70ms -> strike_arc #2 at -70ms must suppress core flare)
    const stagDir = new BattleVfxDirector();
    stagDir.trigger(makeEvent({ id: 'dc_st_1', kind: 'crit', targetId: 'foe_1', value: 70 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      delayMs: 0,
    });
    stagDir.trigger(makeEvent({ id: 'dc_st_2', kind: 'crit', targetId: 'foe_1', value: 75 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      delayMs: 70,
    });
    const stagStrikes = (
      stagDir as unknown as {
        stageEffects: Array<{ kind: string; ageMs: number; suppressCoreFlare?: boolean }>;
      }
    ).stageEffects.filter((e) => e.kind === 'strike_arc');
    expect(stagStrikes).toHaveLength(2);
    expect(stagStrikes[0]!.suppressCoreFlare).toBe(false);
    expect(
      stagStrikes[1]!.suppressCoreFlare,
      '70ms staggered strike must suppress core flare (no 14.3Hz double flare)',
    ).toBe(true);

    // 2. Governor-rejected pull-forward sequence (t=0 -> t=255 delay=80 + delay=0 -> delay=0 strike must suppress core flare)
    const rejDir = new BattleVfxDirector();
    rejDir.trigger(makeEvent({ id: 'dc_rj_0', kind: 'crit', targetId: 'foe_1', value: 65 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      delayMs: 0,
    });
    rejDir.update(0.255);
    rejDir.trigger(makeEvent({ id: 'dc_rj_1', kind: 'crit', targetId: 'foe_1', value: 70 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      delayMs: 80,
    });
    rejDir.trigger(makeEvent({ id: 'dc_rj_2', kind: 'crit', targetId: 'foe_1', value: 80 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      delayMs: 0,
    });
    const rejStrikes = (
      rejDir as unknown as {
        stageEffects: Array<{ kind: string; ageMs: number; suppressCoreFlare?: boolean }>;
      }
    ).stageEffects.filter((e) => e.kind === 'strike_arc');
    const rejImmediate = rejStrikes.find((e) => Math.abs(e.ageMs) < 1);
    expect(rejImmediate).toBeDefined();
    expect(
      rejImmediate!.suppressCoreFlare,
      'governor-rejected pull-forward strike at t=255ms must suppress core flare',
    ).toBe(true);

    // 3. Out-of-order delayed pull-forward (delayMs=400 then delayMs=350 -> 50ms apart; old -400 strike must become suppressed)
    const oooDir = new BattleVfxDirector();
    oooDir.trigger(makeEvent({ id: 'dc_oo_0', kind: 'crit', targetId: 'foe_1', value: 70 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      delayMs: 400,
    });
    oooDir.trigger(makeEvent({ id: 'dc_oo_1', kind: 'crit', targetId: 'foe_1', value: 75 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      delayMs: 350,
    });
    const oooStrikes = (
      oooDir as unknown as {
        stageEffects: Array<{ kind: string; ageMs: number; suppressCoreFlare?: boolean }>;
      }
    ).stageEffects.filter((e) => e.kind === 'strike_arc');
    const oldStrike = oooStrikes.find((e) => Math.abs(e.ageMs + 400) < 1);
    const pulledStrike = oooStrikes.find((e) => Math.abs(e.ageMs + 350) < 1);
    expect(oldStrike?.suppressCoreFlare, 'left-behind -400ms strike must suppress core flare').toBe(true);
    expect(pulledStrike?.suppressCoreFlare, 'pulled-forward -350ms strike keeps core flare').toBe(false);

    // 4. [P2-1] Active unit hitFlash (ageMs=20ms) coalesced with near-delay (delayMs=5ms) advances flash clock
    const rewDir = new BattleVfxDirector();
    rewDir.trigger(makeEvent({ id: 'dc_rw_0', kind: 'hit', targetId: 'foe_1', value: 20 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
    });
    rewDir.update(0.02); // t=20ms, active hitFlash ageMs=20ms
    rewDir.trigger(makeEvent({ id: 'dc_rw_1', kind: 'hit', targetId: 'foe_1', value: 22 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 5, // startAge=-5, |20 - (-5)|=25 < 30 -> rewinds ageMs 20 -> 0 at t=20ms
    });
    rewDir.update(0.32); // t=340ms (only 320ms after refreshed t=20ms peak, < 334ms!)
    expect(rewDir.getUnitTransform('foe_1').hitFlash).toBe(0);
    rewDir.trigger(makeEvent({ id: 'dc_rw_2', kind: 'hit', targetId: 'foe_1', value: 24 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
    });
    expect(
      rewDir.getUnitTransform('foe_1').hitFlash,
      'refreshed active+near-delay hitFlash must advance clock so t=340ms (<354ms) is rate-limited',
    ).toBe(0);
  });

  it('[289ff54a P1-2.1] unifies UnitHitFlash and impact_flash onto a shared <3Hz (334ms) global flash clock while preserving same-beat pairing', () => {
    // 1. Beat 0 (t=0ms) disadvantage hit emits UnitHitFlash only -> Beat 1 (t=200ms) crit MUST suppress BOTH UnitHitFlash AND impact_flash (zero 5Hz alternation!)
    const disCritDir = new BattleVfxDirector();
    disCritDir.trigger(
      makeEvent({ id: 'u21_dis0', kind: 'hit', targetId: 'foe_1', value: 12, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
    );
    expect(disCritDir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);
    disCritDir.update(0.2); // t = 200ms (< 334ms)
    disCritDir.trigger(
      makeEvent({ id: 'u21_crit1', kind: 'crit', targetId: 'foe_2', value: 88 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, element: 'fire' },
    );
    expect(disCritDir.getUnitTransform('foe_2').hitFlash, 'Beat 1 UnitHitFlash at t=200ms must be blocked').toBe(0);
    const disCritEffects = (
      disCritDir as unknown as {
        stageEffects: Array<{ kind: string; targetId: string | null; suppressCoreFlare?: boolean }>;
      }
    ).stageEffects;
    expect(
      disCritEffects.some((e) => e.kind === 'impact_flash'),
      'Beat 1 impact_flash at t=200ms after Beat 0 UnitHitFlash must be blocked by unified <3Hz clock',
    ).toBe(false);
    const beat1FireStrike = disCritEffects.find((e) => e.kind === 'strike_arc' && e.targetId === 'foe_2')!;
    expect(beat1FireStrike.suppressCoreFlare, 'Beat 1 strike_arc must suppress core flare').toBe(true);

    // 2. Beat 0 (t=0ms) corrode_tick emits UnitHitFlash only -> Beat 1 (t=200ms) shield_break MUST suppress BOTH UnitHitFlash & impact_flash & set frost_ring.suppressCoreFlare=true
    const corBrkDir = new BattleVfxDirector();
    corBrkDir.trigger(
      makeEvent({ id: 'u21_cor0', kind: 'corrode_tick', sourceId: null, targetId: 'foe_1', value: 8 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    expect(corBrkDir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);
    corBrkDir.update(0.2); // t = 200ms (< 334ms)
    corBrkDir.trigger(
      makeEvent({ id: 'u21_brk1', kind: 'shield_break', targetId: 'foe_2', label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBack },
    );
    expect(corBrkDir.getUnitTransform('foe_2').hitFlash).toBe(0);
    const corBrkEffects = (
      corBrkDir as unknown as {
        stageEffects: Array<{ kind: string; suppressCoreFlare?: boolean }>;
      }
    ).stageEffects;
    expect(
      corBrkEffects.some((e) => e.kind === 'impact_flash'),
      'Beat 1 shield_break impact_flash at t=200ms after Beat 0 corrode UnitHitFlash must be blocked',
    ).toBe(false);
    const brkFrost = corBrkEffects.find((e) => e.kind === 'frost_ring')!;
    expect(brkFrost.suppressCoreFlare, 'Beat 1 frost_ring must suppress core flare').toBe(true);

    // 3. Reverse direction: Beat 0 untargeted crit (impact_flash only, targetId=null) -> Beat 1 (t=200ms) hit UnitHitFlash MUST be blocked!
    const revDir = new BattleVfxDirector();
    revDir.trigger(
      makeEvent({ id: 'u21_rev0', kind: 'crit', targetId: null, value: 80 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
    );
    revDir.update(0.2); // t = 200ms (< 334ms)
    revDir.trigger(
      makeEvent({ id: 'u21_rev1', kind: 'hit', targetId: 'foe_1', value: 24 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'earth' },
    );
    expect(
      revDir.getUnitTransform('foe_1').hitFlash,
      'Beat 1 UnitHitFlash at t=200ms after Beat 0 untargeted impact_flash must be blocked',
    ).toBe(0);

    // 4. Delayed cross-type scheduling: Beat 0 disadvantage (delayMs=100) + Beat 1 crit (delayMs=300, 200ms apart) blocks Beat 1 impact_flash
    const delDir = new BattleVfxDirector();
    delDir.trigger(
      makeEvent({ id: 'u21_del0', kind: 'hit', targetId: 'foe_1', value: 10, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water', delayMs: 100 },
    );
    delDir.trigger(
      makeEvent({ id: 'u21_del1', kind: 'crit', targetId: 'foe_2', value: 86 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, element: 'fire', delayMs: 300 },
    );
    const delEffects = (
      delDir as unknown as {
        stageEffects: Array<{ kind: string; targetId: string | null; suppressCoreFlare?: boolean }>;
      }
    ).stageEffects;
    expect(
      delEffects.some((e) => e.kind === 'impact_flash'),
      'Delayed Beat 1 crit at 300ms (<334ms after delayed Beat 0 UnitHitFlash at 100ms) must not emit impact_flash',
    ).toBe(false);
    expect(delEffects.find((e) => e.kind === 'strike_arc' && e.targetId === 'foe_2')?.suppressCoreFlare).toBe(true);

    // 5. Same-beat pairing preserved: fresh Beat 0 crit emits BOTH UnitHitFlash AND impact_flash, and recovers cleanly at t=350ms (>=334ms)
    const freshDir = new BattleVfxDirector();
    freshDir.trigger(
      makeEvent({ id: 'u21_fr0', kind: 'crit', targetId: 'foe_1', value: 90 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    expect(freshDir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);
    const freshEffects = (
      freshDir as unknown as { stageEffects: Array<{ kind: string; suppressCoreFlare?: boolean }> }
    ).stageEffects;
    expect(freshEffects.filter((e) => e.kind === 'impact_flash')).toHaveLength(1);
    expect(freshEffects.find((e) => e.kind === 'strike_arc')?.suppressCoreFlare).toBe(false);

    freshDir.update(0.35); // t = 350ms (>= 334ms)
    freshDir.trigger(
      makeEvent({ id: 'u21_fr1', kind: 'crit', targetId: 'foe_2', value: 92 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, element: 'water' },
    );
    expect(freshDir.getUnitTransform('foe_2').hitFlash).toBeGreaterThan(0);
    expect(freshEffects.filter((e) => e.kind === 'impact_flash')).toHaveLength(1);
  });

  it('[289ff54a P1-2.2] propagates and honors suppressCoreFlare across frost_ring, cast_sigil, element_projectile, drawFireStrike, and drawWaterStrike', () => {
    // 1. Beat 0 crit (t=0) -> Beat 1 shield_break (t=200): frost_ring has suppressCoreFlare=true, 0 #FFF6DF fills, all #FFF6DF strokes <= 0.25
    const brkDir = new BattleVfxDirector();
    brkDir.trigger(
      makeEvent({ id: 'u22_c0', kind: 'crit', targetId: 'foe_1', value: 84 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    brkDir.update(0.2); // t = 200ms (< 334ms)
    brkDir.trigger(
      makeEvent({ id: 'u22_sb1', kind: 'shield_break', targetId: 'foe_2', label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBack },
    );
    const brkInt = brkDir as unknown as {
      stageEffects: Array<{ kind: string; suppressCoreFlare?: boolean }>;
      activeParticleCount: number;
    };
    const frost = brkInt.stageEffects.find((e) => e.kind === 'frost_ring')!;
    expect(frost).toBeDefined();
    expect(frost.suppressCoreFlare, 'Governor-blocked Beat 1 frost_ring must set suppressCoreFlare=true').toBe(true);
    brkInt.stageEffects = [frost];
    brkInt.activeParticleCount = 0;
    const frostRec = createRecorder();
    brkDir.draw(frostRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(frostRec);
    expect(frostRec.paints.filter((p) => p.op === 'fill' && isWarmIvoryStyle(p.style))).toHaveLength(0);
    for (const p of frostRec.paints) {
      if (isWarmIvoryStyle(p.style)) {
        expect(p.effectiveAlpha, 'Suppressed frost_ring #FFF6DF strokes must stay <= 0.25').toBeLessThanOrEqual(0.25);
      }
    }

    // 2. Beat 0 crit (t=0) -> Beat 1 crit (t=200) across fire, water, metal:
    //    cast_sigil, element_projectile, and strike_arc ALL set suppressCoreFlare=true, emit 0 #FFF6DF fills, and keep #FFF6DF strokes <= 0.25!
    for (const element of ['fire', 'water', 'metal'] as const) {
      const dir = new BattleVfxDirector();
      dir.trigger(
        makeEvent({ id: `u22_${element}_0`, kind: 'crit', targetId: 'foe_1', value: 82 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element, skillTier: 'ultimate' },
      );
      dir.update(0.2); // t = 200ms (< 334ms)
      dir.trigger(
        makeEvent({ id: `u22_${element}_1`, kind: 'crit', targetId: 'foe_2', value: 88 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, element, skillTier: 'ultimate' },
      );
      const internal = dir as unknown as {
        stageEffects: Array<{ kind: string; targetId: string | null; suppressCoreFlare?: boolean }>;
        activeParticleCount: number;
      };
      const beat1Effects = internal.stageEffects.filter(
        (e) =>
          e.targetId === 'foe_2' &&
          (e.kind === 'cast_sigil' || e.kind === 'element_projectile' || e.kind === 'strike_arc'),
      );
      expect(beat1Effects.length, `${element} Beat 1 must spawn cast_sigil, element_projectile, strike_arc`).toBe(3);
      for (const eff of beat1Effects) {
        expect(eff.suppressCoreFlare, `${element} Beat 1 ${eff.kind} must set suppressCoreFlare=true`).toBe(true);
      }
      internal.stageEffects = beat1Effects;
      internal.activeParticleCount = 0;
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec);
      const ivoryFills = rec.paints.filter((p) => (p.op === 'fill' || p.op === 'fillRect') && isWarmIvoryStyle(p.style));
      expect(ivoryFills.length, `${element} suppressed Beat 1 must emit 0 #FFF6DF fills`).toBe(0);
      for (const p of rec.paints) {
        if (isWarmIvoryStyle(p.style)) {
          expect(
            p.effectiveAlpha,
            `${element} suppressed Beat 1 #FFF6DF stroke alpha must stay <= 0.25`,
          ).toBeLessThanOrEqual(0.25);
        }
      }
    }

    // 3. Out-of-order delayed pull-forward (delayMs=400 then delayMs=350) suppresses left-behind cast_sigil & element_projectile too,
    //    and delayed Beat 1 frost_ring (delayMs=200 after delayMs=0) gets suppressCoreFlare=true.
    const oooDir = new BattleVfxDirector();
    oooDir.trigger(
      makeEvent({ id: 'u22_ooo0', kind: 'crit', targetId: 'foe_1', value: 78 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water', delayMs: 400 },
    );
    oooDir.trigger(
      makeEvent({ id: 'u22_ooo1', kind: 'crit', targetId: 'foe_1', value: 84 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water', delayMs: 350 },
    );
    const oooEffects = (
      oooDir as unknown as {
        stageEffects: Array<{ kind: string; ageMs: number; suppressCoreFlare?: boolean }>;
      }
    ).stageEffects;
    for (const kind of ['cast_sigil', 'element_projectile', 'strike_arc'] as const) {
      const leftBehind = oooEffects.find((e) => e.kind === kind && Math.abs(e.ageMs + 400) < 1);
      expect(leftBehind?.suppressCoreFlare, `left-behind -400ms ${kind} must become suppressCoreFlare=true`).toBe(true);
    }

    const delBrkDir = new BattleVfxDirector();
    delBrkDir.trigger(
      makeEvent({ id: 'u22_db0', kind: 'crit', targetId: 'foe_1', value: 80 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', delayMs: 0 },
    );
    delBrkDir.trigger(
      makeEvent({ id: 'u22_db1', kind: 'shield_break', targetId: 'foe_2', label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBack, delayMs: 200 },
    );
    const delFrost = (
      delBrkDir as unknown as { stageEffects: Array<{ kind: string; suppressCoreFlare?: boolean }> }
    ).stageEffects.find((e) => e.kind === 'frost_ring')!;
    expect(delFrost.suppressCoreFlare, 'Delayed frost_ring scheduled inside <3Hz blocked window must set suppressCoreFlare=true').toBe(true);
  });

  it('[289ff54a P1-3.2] prevents reducedStimulus #0E1422 ivory particle blotches, freezes drawEarthStrike slam, and attenuates vfxElements primary strokes <= 0.74x', () => {
    // 1. Fire/Water/Metal impact particles under reducedStimulus emit 0 #0E1422 fills and 0 #FFF6DF fills while preserving comfortFills === fullFills
    const isInkDeepStyle = (style: PaintStyle): boolean => {
      if (typeof style !== 'string') return false;
      const low = style.trim().toLowerCase().replace(/\s+/g, '');
      return low === PALETTE.inkDeep.toLowerCase() || low.startsWith('rgba(14,20,34,') || low === 'rgb(14,20,34)';
    };
    for (const element of ['fire', 'water', 'metal'] as const) {
      const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      const ev = makeEvent({ id: `u32_p_${element}`, kind: 'crit', value: 90 });
      const ctxArg = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element,
        skillTier: 'ultimate' as const,
      };
      fullDir.trigger(ev, ctxArg);
      rsDir.trigger(ev, ctxArg);

      // Verify full-world fill count parity (comfortFills === fullFills)
      const fullWorldRec = createRecorder();
      const rsWorldRec = createRecorder();
      fullDir.draw(fullWorldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsDir.draw(rsWorldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(rsWorldRec.fills.length, `${element} reducedStimulus must preserve exact comfortFills === fullFills`).toBe(
        fullWorldRec.fills.length,
      );

      // Isolate pooled particles and verify 0 #0E1422 black blotches and 0 #FFF6DF ivory fills
      (rsDir as unknown as { stageEffects: unknown[] }).stageEffects.length = 0;
      const pRec = createRecorder();
      rsDir.draw(pRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(pRec);
      expect(pRec.fills.length).toBeGreaterThan(0);
      const inkDeepFills = pRec.paints.filter((p) => p.op === 'fill' && isInkDeepStyle(p.style));
      const ivoryFills = pRec.paints.filter((p) => p.op === 'fill' && isWarmIvoryStyle(p.style));
      expect(inkDeepFills.length, `${element} reducedStimulus particles must emit 0 #0E1422 black blotch fills`).toBe(0);
      expect(ivoryFills.length, `${element} reducedStimulus particles must emit 0 #FFF6DF fills`).toBe(0);
    }

    // 2. drawEarthStrike under reducedStimulus freezes slamY === 0 (identical monolith Y at t=0.05 and t=0.40)
    const optsNorm = getElementalDrawOptions(false, false);
    const optsStim = getElementalDrawOptions(false, true);
    const earthEff: ElementalEffectView = {
      ageMs: 40,
      durationMs: 320,
      x: BATTLE_STAGE_SLOTS.foeFront.x,
      y: BATTLE_STAGE_SLOTS.foeFront.y,
      sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
      sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
      color: PALETTE.elEarth,
      secondaryColor: PALETTE.amberBright,
      angle: 0,
      scale: 1,
      seedPhase: 0.4,
      isHeavy: true,
      element: 'earth',
      skillTier: 'ultimate',
      isDetonate: true,
    };
    const eNormEarly = createRecorder();
    const eNormLate = createRecorder();
    drawEarthStrike(eNormEarly.ctx, earthEff, 0.05, 0.5, 1, optsNorm);
    drawEarthStrike(eNormLate.ctx, earthEff, 0.4, 0.5, 1, optsNorm);
    expect(eNormEarly.worldPts[0]!.y, 'Normal drawEarthStrike slams downward from t=0.05 to t=0.40').toBeLessThan(
      eNormLate.worldPts[0]!.y - 2,
    );

    const eStimEarly = createRecorder();
    const eStimLate = createRecorder();
    drawEarthStrike(eStimEarly.ctx, earthEff, 0.05, 0.5, 1, optsStim);
    drawEarthStrike(eStimLate.ctx, earthEff, 0.4, 0.5, 1, optsStim);
    expect(
      eStimEarly.worldPts.slice(0, 5).map((pt) => pt.y),
      'reducedStimulus drawEarthStrike monolith Y must be frozen (slamY === 0) between t=0.05 and t=0.40',
    ).toEqual(eStimLate.worldPts.slice(0, 5).map((pt) => pt.y));

    // 3. vfxElements primary strokes across all 4 phases are attenuated <= 0.74x under reducedStimulus
    const maxNonIvoryStroke = (rec: ElementFxRecorder): number =>
      Math.max(
        0,
        ...rec.paints.filter((p) => p.op === 'stroke' && !isWarmIvoryStyle(p.style)).map((p) => p.effectiveAlpha),
      );
    const strikeMap = {
      fire: drawFireStrike,
      water: drawWaterStrike,
      wood: drawWoodStrike,
      metal: drawMetalStrike,
      earth: drawEarthStrike,
    } as const;
    for (const element of ALL_ELEMENTS) {
      const baseEff: ElementalEffectView = {
        ...earthEff,
        element,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.elWater,
      };
      // Phase 1: drawCastSigil
      const cNorm = createRecorder();
      const cStim = createRecorder();
      drawCastSigil(cNorm.ctx, { ...baseEff, ageMs: 40, durationMs: 250 }, optsNorm);
      drawCastSigil(cStim.ctx, { ...baseEff, ageMs: 40, durationMs: 250 }, optsStim);
      expect(maxNonIvoryStroke(cStim)).toBeGreaterThan(0);
      expect(
        maxNonIvoryStroke(cStim),
        `reducedStimulus drawCastSigil(${element}) strokes must be <= 0.74x normal`,
      ).toBeLessThanOrEqual(maxNonIvoryStroke(cNorm) * 0.74 + 1e-4);

      // Phase 2: drawElementProjectile
      const pNorm = createRecorder();
      const pStim = createRecorder();
      drawElementProjectile(pNorm.ctx, { ...baseEff, ageMs: 40, durationMs: 185 }, optsNorm);
      drawElementProjectile(pStim.ctx, { ...baseEff, ageMs: 40, durationMs: 185 }, optsStim);
      expect(maxNonIvoryStroke(pStim)).toBeGreaterThan(0);
      expect(
        maxNonIvoryStroke(pStim),
        `reducedStimulus drawElementProjectile(${element}) strokes must be <= 0.74x normal`,
      ).toBeLessThanOrEqual(maxNonIvoryStroke(pNorm) * 0.74 + 1e-4);

      // Phase 3: draw*Strike
      const sNorm = createRecorder();
      const sStim = createRecorder();
      strikeMap[element](sNorm.ctx, baseEff, 0.2, 0.5, 1, optsNorm);
      strikeMap[element](sStim.ctx, baseEff, 0.2, 0.5, 1, optsStim);
      expect(maxNonIvoryStroke(sStim)).toBeGreaterThan(0);
      expect(
        maxNonIvoryStroke(sStim),
        `reducedStimulus drawStrike(${element}) strokes must be <= 0.74x normal`,
      ).toBeLessThanOrEqual(maxNonIvoryStroke(sNorm) * 0.74 + 1e-4);

      // Phase 3b: drawUltimateSealRing
      const uNorm = createRecorder();
      const uStim = createRecorder();
      drawUltimateSealRing(uNorm.ctx, baseEff, 0.2, 0.5, 1, optsNorm);
      drawUltimateSealRing(uStim.ctx, baseEff, 0.2, 0.5, 1, optsStim);
      expect(maxNonIvoryStroke(uStim)).toBeGreaterThan(0);
      expect(
        maxNonIvoryStroke(uStim),
        `reducedStimulus drawUltimateSealRing(${element}) strokes must be <= 0.74x normal`,
      ).toBeLessThanOrEqual(maxNonIvoryStroke(uNorm) * 0.74 + 1e-4);

      // Phase 4: drawElementResidue (t = 0.5 > 0.35 so all 5 elements draw primary non-ivory strokes)
      const rNorm = createRecorder();
      const rStim = createRecorder();
      drawElementResidue(rNorm.ctx, { ...baseEff, ageMs: 220, durationMs: 440 }, optsNorm);
      drawElementResidue(rStim.ctx, { ...baseEff, ageMs: 220, durationMs: 440 }, optsStim);
      expect(maxNonIvoryStroke(rStim)).toBeGreaterThan(0);
      expect(
        maxNonIvoryStroke(rStim),
        `reducedStimulus drawElementResidue(${element}) strokes must be <= 0.74x normal`,
      ).toBeLessThanOrEqual(maxNonIvoryStroke(rNorm) * 0.74 + 1e-4);
    }
  });

  it('[289ff54a P2-1.1 & P2-3.3] prevents simultaneous crit+破盾 peak-pop overlap/HUD-intrusion at t=55ms, freezes drawSealStamp slam, and attenuates drawBindSuccess center fill under reducedStimulus', () => {
    // 1. [P2-1.1] Simultaneous crit (94 暴击 克▲) + shield_break (破盾) at peak pop t=55ms has zero bounding-box overlap and clears foePrimaryPlate & creature crowns across foeFront, foeBack, and allyFront
    const clashCases: ReadonlyArray<{
      readonly label: string;
      readonly sourcePos: Point2D;
      readonly targetPos: Point2D;
      readonly targetId: string;
    }> = [
      { label: 'foeFront', sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, targetId: 'foe_1' },
      { label: 'foeBack', sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, targetId: 'foe_2' },
      { label: 'allyFront', sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, targetId: 'ally_1' },
    ];
    for (const slot of clashCases) {
      for (const calloutClarity of [false, true]) {
        const dir = new BattleVfxDirector({ calloutClarity });
        dir.trigger(
          makeEvent({ id: `p21_crit_${slot.label}`, kind: 'crit', targetId: slot.targetId, value: 94, effectiveness: 'advantage' }),
          { sourcePos: slot.sourcePos, targetPos: slot.targetPos, element: 'fire' },
        );
        dir.trigger(
          makeEvent({ id: `p21_brk_${slot.label}`, kind: 'shield_break', targetId: slot.targetId, value: null, label: '破盾' }),
          { targetPos: slot.targetPos },
        );
        dir.update(0.055); // exact peak climax pop frame (scale = 1.48x)

        interface OverlayTextBox {
          readonly text: string;
          readonly cx: number;
          readonly cy: number;
          readonly scale: number;
          readonly halfW: number;
          readonly halfH: number;
        }
        const boxes: OverlayTextBox[] = [];
        let tx = 0;
        let ty = 0;
        let sx = 1;
        let sy = 1;
        let curFont = '800 20px sans-serif';
        const stack: Array<{ tx: number; ty: number; sx: number; sy: number; font: string }> = [];
        const measureUnits = (txt: string, fs: number): number => {
          let u = 0;
          for (let i = 0; i < txt.length; i += 1) {
            u += txt.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
          }
          return u * fs;
        };
        const overlayCtx = {
          get font() {
            return curFont;
          },
          set font(v: string) {
            curFont = v;
          },
          fillStyle: PALETTE.inkDeep,
          strokeStyle: PALETTE.inkDeep,
          lineWidth: 1,
          globalAlpha: 1,
          textAlign: 'center',
          textBaseline: 'middle',
          lineJoin: 'round',
          lineCap: 'round',
          miterLimit: 2,
          save() {
            stack.push({ tx, ty, sx, sy, font: curFont });
          },
          restore() {
            const prev = stack.pop();
            if (prev) {
              tx = prev.tx;
              ty = prev.ty;
              sx = prev.sx;
              sy = prev.sy;
              curFont = prev.font;
            }
          },
          translate(x: number, y: number) {
            tx += x * sx;
            ty += y * sy;
          },
          scale(x: number, y: number) {
            sx *= x;
            sy *= y;
          },
          rotate() {},
          beginPath() {},
          closePath() {},
          moveTo() {},
          lineTo() {},
          quadraticCurveTo() {},
          bezierCurveTo() {},
          arc() {},
          ellipse() {},
          rect() {},
          clip() {},
          fill() {},
          stroke() {},
          fillRect() {},
          strokeRect() {},
          setLineDash() {},
          measureText(txt: string) {
            const m = /(\d+(?:\.\d+)?)px/.exec(curFont);
            const fs = m ? Number.parseFloat(m[1]!) : 16;
            return { width: measureUnits(txt, fs) };
          },
          strokeText() {},
          fillText(txt: string, localX: number) {
            const m = /(\d+(?:\.\d+)?)px/.exec(curFont);
            const fs = m ? Number.parseFloat(m[1]!) : 16;
            const hasEmblem = localX > 0;
            const emblemSize = hasEmblem ? Math.max(16, Math.round(fs * 0.78)) : 0;
            const gap = hasEmblem ? 6 : 0;
            const strokeW = Math.max(3.5, fs * 0.2);
            const textW = measureUnits(txt, fs);
            const contentW = hasEmblem ? emblemSize + gap + textW + strokeW : textW + strokeW;
            const contentH = Math.max(fs, emblemSize) + strokeW;
            boxes.push({
              text: txt,
              cx: tx,
              cy: ty,
              scale: sx,
              halfW: contentW * 0.5 * sx,
              halfH: contentH * 0.5 * sy,
            });
          },
        } as unknown as CanvasRenderingContext2D;

        dir.draw(overlayCtx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(boxes, `${slot.label} clarity=${calloutClarity} must draw both crit and 破盾 at t=55ms`).toHaveLength(2);
        const [a, b] = [boxes[0]!, boxes[1]!];
        expect(a.scale).toBeGreaterThan(1.4);
        expect(b.scale).toBeGreaterThan(1.4);

        // Zero bounding-box overlap between crit & 破盾 at peak 1.48x pop
        const overlapX = Math.abs(a.cx - b.cx) < a.halfW + b.halfW;
        const overlapY = Math.abs(a.cy - b.cy) < a.halfH + b.halfH;
        expect(
          overlapX && overlapY,
          `${slot.label} clarity=${calloutClarity}: "${a.text}" (${a.cx.toFixed(1)},${a.cy.toFixed(1)} hw=${a.halfW.toFixed(1)} hh=${a.halfH.toFixed(1)}) overlaps "${b.text}" (${b.cx.toFixed(1)},${b.cy.toFixed(1)} hw=${b.halfW.toFixed(1)} hh=${b.halfH.toFixed(1)}) at peak 55ms pop`,
        ).toBe(false);

        // Neither box protrudes into foePrimaryPlate (646..914, 104..219) or foeFront/allyFront/foeBack creature crowns
        for (const box of boxes) {
          const left = box.cx - box.halfW;
          const right = box.cx + box.halfW;
          const top = box.cy - box.halfH;
          const bottom = box.cy + box.halfH;
          const hitsPlate = right > 646 && left < 914 && bottom > 104 && top < 219;
          const hitsFoeCrown = right > 712 && left < 848 && bottom > 244 && top < 382;
          const hitsAllyCrown = right > 368 && left < 492 && bottom > 248 && top < 376;
          expect(hitsPlate, `${slot.label} clarity=${calloutClarity} "${box.text}" must not protrude into foePrimaryPlate at peak pop`).toBe(false);
          expect(hitsFoeCrown, `${slot.label} clarity=${calloutClarity} "${box.text}" must not protrude into foeFront crown at peak pop`).toBe(false);
          expect(hitsAllyCrown, `${slot.label} clarity=${calloutClarity} "${box.text}" must not protrude into allyFront crown at peak pop`).toBe(false);
        }
      }
    }

    // Also test 3-callout climax burst (foeFront 3-digit crit + 破盾 + foeBack crit) at peak 55ms pop: zero pairwise overlap & zero plate intrusion
    {
      const burstDir = new BattleVfxDirector({ calloutClarity: true });
      burstDir.trigger(
        makeEvent({ id: 'p21_b1', kind: 'crit', targetId: 'foe_1', value: 128, effectiveness: 'advantage' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
      );
      burstDir.trigger(
        makeEvent({ id: 'p21_b2', kind: 'shield_break', targetId: 'foe_1', value: null, label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      burstDir.trigger(
        makeEvent({ id: 'p21_b3', kind: 'crit', targetId: 'foe_2', value: 112, effectiveness: 'advantage' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, element: 'metal' },
      );
      burstDir.update(0.055);
      const bBoxes: Array<{ text: string; cx: number; cy: number; halfW: number; halfH: number }> = [];
      let tx = 0;
      let ty = 0;
      let sx = 1;
      let sy = 1;
      let curFont = '800 20px sans-serif';
      const stack: Array<{ tx: number; ty: number; sx: number; sy: number; font: string }> = [];
      const measureUnits = (txt: string, fs: number): number => {
        let u = 0;
        for (let i = 0; i < txt.length; i += 1) u += txt.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
        return u * fs;
      };
      const bCtx = {
        get font() { return curFont; },
        set font(v: string) { curFont = v; },
        fillStyle: PALETTE.inkDeep,
        strokeStyle: PALETTE.inkDeep,
        lineWidth: 1,
        globalAlpha: 1,
        textAlign: 'center',
        textBaseline: 'middle',
        lineJoin: 'round',
        lineCap: 'round',
        miterLimit: 2,
        save() { stack.push({ tx, ty, sx, sy, font: curFont }); },
        restore() {
          const prev = stack.pop();
          if (prev) { tx = prev.tx; ty = prev.ty; sx = prev.sx; sy = prev.sy; curFont = prev.font; }
        },
        translate(x: number, y: number) { tx += x * sx; ty += y * sy; },
        scale(x: number, y: number) { sx *= x; sy *= y; },
        rotate() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
        quadraticCurveTo() {}, bezierCurveTo() {}, arc() {}, ellipse() {}, rect() {}, clip() {},
        fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, setLineDash() {}, strokeText() {},
        measureText(txt: string) {
          const m = /(\d+(?:\.\d+)?)px/.exec(curFont);
          return { width: measureUnits(txt, m ? Number.parseFloat(m[1]!) : 16) };
        },
        fillText(txt: string, localX: number) {
          const m = /(\d+(?:\.\d+)?)px/.exec(curFont);
          const fs = m ? Number.parseFloat(m[1]!) : 16;
          const hasEmblem = localX > 0;
          const emblemSize = hasEmblem ? Math.max(16, Math.round(fs * 0.78)) : 0;
          const gap = hasEmblem ? 6 : 0;
          const strokeW = Math.max(3.5, fs * 0.2);
          const contentW = (hasEmblem ? emblemSize + gap : 0) + measureUnits(txt, fs) + strokeW;
          const contentH = Math.max(fs, emblemSize) + strokeW;
          bBoxes.push({ text: txt, cx: tx, cy: ty, halfW: contentW * 0.5 * sx, halfH: contentH * 0.5 * sy });
        },
      } as unknown as CanvasRenderingContext2D;
      burstDir.draw(bCtx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(bBoxes).toHaveLength(3);
      for (let i = 0; i < bBoxes.length; i += 1) {
        const bi = bBoxes[i]!;
        const hitsPlate = bi.cx + bi.halfW > 646 && bi.cx - bi.halfW < 914 && bi.cy + bi.halfH > 104 && bi.cy - bi.halfH < 219;
        expect(hitsPlate, `3-callout burst "${bi.text}" must not protrude into foePrimaryPlate at t=55ms`).toBe(false);
        for (let j = i + 1; j < bBoxes.length; j += 1) {
          const bj = bBoxes[j]!;
          const ox = Math.abs(bi.cx - bj.cx) < bi.halfW + bj.halfW;
          const oy = Math.abs(bi.cy - bj.cy) < bi.halfH + bj.halfH;
          expect(ox && oy, `3-callout burst "${bi.text}" overlaps "${bj.text}" at peak 55ms pop`).toBe(false);
        }
      }
    }

    // 2. [P2-3.3] drawSealStamp freezes drop-slam (both Y and half-size) under reducedStimulus
    const rsSeal = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsSeal.trigger(
      makeEvent({ id: 'p23_seal', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印+1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    (rsSeal as unknown as { activeParticleCount: number }).activeParticleCount = 0;
    const sealEarly = createRecorder();
    rsSeal.draw(sealEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rsSeal.update(0.18); // t = 180ms (dropT = 1)
    const sealLate = createRecorder();
    rsSeal.draw(sealLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(sealEarly.worldPts.length).toBeGreaterThan(0);
    expect(
      sealEarly.worldPts,
      'reducedStimulus drawSealStamp must have zero drop-slam between t=0ms and t=180ms',
    ).toEqual(sealLate.worldPts);

    // 3. [P2-3.3] drawBindSuccess attenuates solid amberBright center square fill (alpha <= 0.56) under reducedStimulus
    const rsBind = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsBind.trigger(
      makeEvent({ id: 'p23_bind', kind: 'bind_success', targetId: 'foe_1', value: 85 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    const bindRec = createRecorder();
    rsBind.draw(bindRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(bindRec);
    const centerSquare = bindRec.fillRects.find((r) => Math.abs(r.w - 44) < 0.5 && Math.abs(r.h - 44) < 0.5);
    expect(centerSquare, 'bind_success must draw 44x44 center square').toBeDefined();
    expect(
      parseColorAlpha(centerSquare!.fillStyle),
      'reducedStimulus bind_success center square fillStyle alpha must be <= 0.56',
    ).toBeLessThanOrEqual(0.56);
    const centerPaint = bindRec.paints.find((p) => p.op === 'fillRect' && p.style === centerSquare!.fillStyle);
    expect(centerPaint?.effectiveAlpha ?? 1).toBeLessThanOrEqual(0.56);
  });

  it('[df3d5bb6 P1-1.2] excludes Boss HUD Bar rect [234..946] x [96..192] for allyFront crit & foeFront callouts across full 0..720ms rise when setBossHudActive(true)', () => {
    const sampleOverlayBoxes = (dir: BattleVfxDirector) => {
      const boxes: Array<{ text: string; cx: number; cy: number; halfW: number; halfH: number }> = [];
      let tx = 0;
      let ty = 0;
      let sx = 1;
      let sy = 1;
      let curFont = '700 20px sans-serif';
      const stack: Array<{ tx: number; ty: number; sx: number; sy: number; font: string }> = [];
      const measureUnits = (txt: string, fs: number): number => {
        let u = 0;
        for (let i = 0; i < txt.length; i += 1) u += txt.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
        return u * fs;
      };
      const ctx = {
        get font() { return curFont; },
        set font(v: string) { curFont = v; },
        fillStyle: PALETTE.inkDeep,
        strokeStyle: PALETTE.inkDeep,
        lineWidth: 1,
        globalAlpha: 1,
        textAlign: 'center',
        textBaseline: 'middle',
        lineJoin: 'round',
        lineCap: 'round',
        miterLimit: 2,
        save() { stack.push({ tx, ty, sx, sy, font: curFont }); },
        restore() {
          const prev = stack.pop();
          if (prev) { tx = prev.tx; ty = prev.ty; sx = prev.sx; sy = prev.sy; curFont = prev.font; }
        },
        translate(x: number, y: number) { tx += x * sx; ty += y * sy; },
        scale(x: number, y: number) { sx *= x; sy *= y; },
        rotate() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
        quadraticCurveTo() {}, bezierCurveTo() {}, arc() {}, ellipse() {}, rect() {}, clip() {},
        fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, setLineDash() {}, strokeText() {},
        measureText(txt: string) {
          const m = /(\d+(?:\.\d+)?)px/.exec(curFont);
          return { width: measureUnits(txt, m ? Number.parseFloat(m[1]!) : 16) };
        },
        fillText(txt: string, localX: number) {
          const m = /(\d+(?:\.\d+)?)px/.exec(curFont);
          const fs = m ? Number.parseFloat(m[1]!) : 16;
          const hasEmblem = localX > 0;
          const emblemSize = hasEmblem ? Math.max(16, Math.round(fs * 0.78)) : 0;
          const gap = hasEmblem ? 6 : 0;
          const strokeW = Math.max(3.5, fs * 0.2);
          const contentW = (hasEmblem ? emblemSize + gap : 0) + measureUnits(txt, fs) + strokeW;
          const contentH = Math.max(fs, emblemSize) + strokeW;
          boxes.push({ text: txt, cx: tx, cy: ty, halfW: contentW * 0.5 * sx, halfH: contentH * 0.5 * sy });
        },
      } as unknown as CanvasRenderingContext2D;
      dir.draw(ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      return boxes;
    };

    const scenarios: ReadonlyArray<{
      readonly label: string;
      readonly event: BattleEventView;
      readonly ctx: VfxTriggerContext;
    }> = [
      {
        label: 'allyFront crit',
        event: makeEvent({ id: 'boss_hud_ally_crit', kind: 'crit', sourceId: 'boss_1', targetId: 'ally_1', value: 94, effectiveness: 'advantage' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, element: 'fire' },
      },
      {
        label: 'foeFront hit',
        event: makeEvent({ id: 'boss_hud_foe_hit', kind: 'hit', sourceId: 'ally_1', targetId: 'boss_1', value: 36, effectiveness: 'neutral' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
      },
      {
        label: 'foeFront crit',
        event: makeEvent({ id: 'boss_hud_foe_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'boss_1', value: 118, effectiveness: 'advantage' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
      },
    ];

    for (const calloutClarity of [false, true]) {
      for (const sc of scenarios) {
        const dir = new BattleVfxDirector({ calloutClarity });
        dir.setBossHudActive(true);
        // beginTurnStep() must NOT reset bossHudActive during the boss fight
        dir.beginTurnStep();
        dir.trigger(sc.event, sc.ctx);

        let sawBox = false;
        const sampleTimesMs = [0, 25, 55, 100, 200, 360, 520, 680];
        let prevT = 0;
        for (const tMs of sampleTimesMs) {
          if (tMs > prevT) {
            dir.update((tMs - prevT) / 1000);
            prevT = tMs;
          }
          const boxes = sampleOverlayBoxes(dir);
          for (const b of boxes) {
            sawBox = true;
            const hitsBossHud =
              b.cx + b.halfW > 234 &&
              b.cx - b.halfW < 946 &&
              b.cy + b.halfH > 96 &&
              b.cy - b.halfH < 192;
            expect(
              hitsBossHud,
              `clarity=${calloutClarity} ${sc.label} "${b.text}" at t=${tMs}ms (${b.cx.toFixed(1)},${b.cy.toFixed(1)} hw=${b.halfW.toFixed(1)} hh=${b.halfH.toFixed(1)}) overlapped Boss HUD Bar [234..946]x[96..192]`,
            ).toBe(false);
          }
        }
        expect(sawBox, `${sc.label} must draw callout`).toBe(true);

        // clear() resets bossHudActive back to false when leaving battle
        dir.clear();
        expect((dir as unknown as { bossHudActive: boolean }).bossHudActive).toBe(false);
      }
    }
  });

  it('[df3d5bb6 P2-1.3] keeps single neutral hit callout on foeFront (780, 312) clearly on enemy side (x >= 630, closer to foeFront than allyFront)', () => {
    for (const calloutClarity of [false, true]) {
      for (const reducedStimulus of [false, true]) {
        const dir = new BattleVfxDirector({ calloutClarity, reducedStimulus });
        dir.trigger(
          makeEvent({ id: `p213_neu_${calloutClarity}_${reducedStimulus}`, kind: 'hit', targetId: 'foe_1', value: 18, effectiveness: 'neutral' }),
          { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
        );
        const callouts = (dir as unknown as { callouts: Array<{ text: string; x: number; y: number }> }).callouts;
        expect(callouts).toHaveLength(1);
        const c = callouts[0]!;
        expect(c.text).toBe('18');
        expect(
          c.x,
          `clarity=${calloutClarity} reducedStimulus=${reducedStimulus} foeFront neutral hit '18' drifted to x=${c.x} (< 630)`,
        ).toBeGreaterThanOrEqual(630);
        const distFoe = Math.abs(c.x - BATTLE_STAGE_SLOTS.foeFront.x);
        const distAlly = Math.abs(c.x - BATTLE_STAGE_SLOTS.allyFront.x);
        expect(
          distFoe,
          `foeFront hit at x=${c.x} must be closer to foeFront (780, dist=${distFoe}) than allyFront (430, dist=${distAlly})`,
        ).toBeLessThan(distAlly);
      }
    }
  });

  it('[df3d5bb6 P1-2.1] closes <3Hz flash bypass in drawStrikeArc heavy 4-point star & WARM_IVORY_GLOW impact/shield_break particles', () => {
    // 1. Beat 0 (t=0) advantage hit -> Beat 1 (t=200ms) advantage hit:
    //    Beat 1 strike_arc emits 0 heavy star fills & stroke <= 0.45, and Beat 1 spawned particles have 0 #FFF6DF & alpha <= 0.65
    for (const element of [undefined, 'fire', 'water', 'metal'] as const) {
      const dir = new BattleVfxDirector();
      dir.trigger(
        makeEvent({ id: `p121_b0_${element ?? 'none'}`, kind: 'hit', targetId: 'foe_1', value: 42, effectiveness: 'advantage' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          ...(element !== undefined ? { element } : {}),
        },
      );
      dir.update(0.2); // t = 200ms (< 334ms refractory)
      // Expire Beat 0 particles/effects to isolate Beat 1 cleanly while keeping global flash clock intact
      const internal = dir as unknown as {
        stageEffects: Array<{ kind: string; targetId: string | null; suppressCoreFlare?: boolean }>;
        particles: Array<{ active: boolean; color: string; alpha: number; ageMs: number }>;
        activeParticleCount: number;
      };
      internal.stageEffects.length = 0;
      for (const p of internal.particles) {
        p.active = false;
      }
      internal.activeParticleCount = 0;

      dir.trigger(
        makeEvent({ id: `p121_b1_${element ?? 'none'}`, kind: 'hit', targetId: 'foe_2', value: 46, effectiveness: 'advantage' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeBack,
          ...(element !== undefined ? { element } : {}),
        },
      );

      // Particle count preserved (10 for advantage hit), 0 WARM_IVORY_GLOW, every slot alpha <= 0.65
      expect(dir.getActiveParticleCount()).toBe(10);
      const beat1Particles = internal.particles.filter((p) => p.active);
      expect(beat1Particles).toHaveLength(10);
      for (const p of beat1Particles) {
        expect(p.color, `${element ?? 'untyped'} Beat 1 particle must never use WARM_IVORY_GLOW`).not.toBe(WARM_IVORY_GLOW);
        expect(p.alpha, `${element ?? 'untyped'} Beat 1 particle alpha must be <= 0.65`).toBeLessThanOrEqual(0.65);
      }

      // Isolate Beat 1 particles draw -> 0 #FFF6DF paints (no ivory cinder/gleam streaks either!)
      const savedEffects = [...internal.stageEffects];
      internal.stageEffects.length = 0;
      const partRec = createRecorder();
      dir.draw(partRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(partRec);
      expect(
        partRec.paints.filter((p) => isWarmIvoryStyle(p.style)),
        `${element ?? 'untyped'} Beat 1 drawn particles must emit 0 #FFF6DF paints`,
      ).toHaveLength(0);

      // Isolate Beat 1 untyped strike_arc -> 0 heavy star fills & heavy star stroke <= 0.45
      if (element === undefined) {
        internal.stageEffects = savedEffects.filter((e) => e.kind === 'strike_arc');
        internal.activeParticleCount = 0;
        const strikeRec = createRecorder();
        dir.draw(strikeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(strikeRec);
        expect(strikeRec.fills.length, 'Suppressed Beat 1 heavy strike_arc must emit 0 heavy 4-point star fills').toBe(0);
        const lastStroke = strikeRec.paints.filter((p) => p.op === 'stroke').at(-1);
        expect(lastStroke).toBeDefined();
        expect(
          lastStroke!.effectiveAlpha,
          'Suppressed Beat 1 heavy 4-point star stroke alpha must be <= 0.45',
        ).toBeLessThanOrEqual(0.451);
      }
    }

    // 2. Beat 0 (t=0) advantage hit -> Beat 1 (t=200ms) shield_break:
    //    All 24 Beat 1 hex_shard particles have 0 WARM_IVORY_GLOW and alpha <= 0.65
    const brkDir = new BattleVfxDirector();
    brkDir.trigger(
      makeEvent({ id: 'p121_brk_b0', kind: 'hit', targetId: 'foe_1', value: 44, effectiveness: 'advantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    brkDir.update(0.2);
    const brkInternal = brkDir as unknown as {
      particles: Array<{ active: boolean; color: string; alpha: number }>;
      activeParticleCount: number;
    };
    for (const p of brkInternal.particles) p.active = false;
    brkInternal.activeParticleCount = 0;

    brkDir.trigger(
      makeEvent({ id: 'p121_brk_b1', kind: 'shield_break', targetId: 'foe_2', label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBack },
    );
    expect(brkDir.getActiveParticleCount()).toBe(24);
    const brkParticles = brkInternal.particles.filter((p) => p.active);
    expect(brkParticles).toHaveLength(24);
    for (const p of brkParticles) {
      expect(p.color, 'Suppressed Beat 1 shield_break particle must never use WARM_IVORY_GLOW').not.toBe(WARM_IVORY_GLOW);
      expect(p.alpha, 'Suppressed Beat 1 shield_break particle alpha must be <= 0.65').toBeLessThanOrEqual(0.65);
    }
  });

  it('[df3d5bb6 P0-3.1] attenuates untyped drawStrikeArc strokes <= 0.72x under reducedStimulus and keeps miss_ghost/seal_stamp/bind_success reducedMotion fills <= 0.22 (stroke-only)', () => {
    // 1. Untyped drawStrikeArc under reducedStimulus attenuates strokes <= 0.72x normal
    const normDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
    const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
    const hitEv = makeEvent({ id: 'p031_untyped', kind: 'hit', value: 26, effectiveness: 'neutral' });
    const hitCtx = { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront };
    normDir.trigger(hitEv, hitCtx);
    rsDir.trigger(hitEv, hitCtx);
    // Isolate strike_arc only
    (normDir as unknown as { stageEffects: Array<{ kind: string }> }).stageEffects = (
      normDir as unknown as { stageEffects: Array<{ kind: string }> }
    ).stageEffects.filter((e) => e.kind === 'strike_arc');
    (rsDir as unknown as { stageEffects: Array<{ kind: string }> }).stageEffects = (
      rsDir as unknown as { stageEffects: Array<{ kind: string }> }
    ).stageEffects.filter((e) => e.kind === 'strike_arc');

    const normRec = createRecorder();
    const rsRec = createRecorder();
    normDir.draw(normRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(normRec);
    assertCleanCanvas(rsRec);

    const normStrokes = normRec.paints.filter((p) => p.op === 'stroke');
    const rsStrokes = rsRec.paints.filter((p) => p.op === 'stroke');
    expect(normStrokes.length).toBeGreaterThanOrEqual(3);
    expect(rsStrokes.length).toBe(normStrokes.length);
    for (let i = 0; i < normStrokes.length; i += 1) {
      expect(
        rsStrokes[i]!.effectiveAlpha,
        `untyped drawStrikeArc stroke[${i}] under reducedStimulus must be <= 0.72x normal`,
      ).toBeLessThanOrEqual(normStrokes[i]!.effectiveAlpha * 0.72 + 1e-4);
    }

    // 2. reducedMotion: miss_ghost, seal_stamp, and bind_success emit raw & effective fill alphas <= 0.22 (stroke-only)
    const rmCases: ReadonlyArray<{ readonly name: string; readonly event: BattleEventView }> = [
      { name: 'miss_ghost', event: makeEvent({ id: 'p031_rm_miss', kind: 'miss', targetId: 'foe_1', value: null }) },
      { name: 'seal_stamp', event: makeEvent({ id: 'p031_rm_seal', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印+1' }) },
      { name: 'bind_success', event: makeEvent({ id: 'p031_rm_bind', kind: 'bind_success', targetId: 'foe_1', value: 85 }) },
    ];
    for (const c of rmCases) {
      const rmDir = new BattleVfxDirector({ reducedMotion: true });
      rmDir.trigger(c.event, { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront });
      const rec = createRecorder();
      rmDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec);
      expect(rec.strokes, `reducedMotion ${c.name} must still draw calm stroke geometry`).toBeGreaterThan(0);
      for (const p of rec.paints) {
        if (p.op === 'fill' || p.op === 'fillRect') {
          expect(parseColorAlpha(p.style), `reducedMotion ${c.name} raw fill alpha must be <= 0.22`).toBeLessThanOrEqual(0.22 + 1e-4);
          expect(p.effectiveAlpha, `reducedMotion ${c.name} effective fill alpha must be <= 0.22`).toBeLessThanOrEqual(0.22 + 1e-4);
        }
      }
    }
  });

  it('[df3d5bb6 P1-5.1] provides zero-GC getCameraOffsetInto & getUnitTransformInto matching getters bit-for-bit and eliminates sweep allocations in spawnCallout', () => {
    const dir = new BattleVfxDirector();
    const camOut = { x: 99, y: -99 };
    const xfOut: MutableUnitVfxTransform = {
      offsetX: 99,
      offsetY: 99,
      scaleX: 2,
      scaleY: 2,
      hitFlash: 1,
      alpha: 0,
      isFainting: true,
    };

    // 1. Idle state resets out cleanly and returns exact same reference
    const idleCamRef = dir.getCameraOffsetInto(camOut);
    expect(idleCamRef).toBe(camOut);
    expect(camOut).toEqual(dir.getCameraOffset());
    expect(camOut).toEqual({ x: 0, y: 0 });

    const idleXfRef = dir.getUnitTransformInto('ally_1', xfOut);
    expect(idleXfRef).toBe(xfOut);
    expect(xfOut).toStrictEqual(dir.getUnitTransform('ally_1'));

    // 2. Active crit shake + lunge + recoil + hitFlash + defeat fainting match bit-for-bit across frames
    dir.trigger(
      makeEvent({ id: 'p151_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 92 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    dir.triggerUnitDefeat('foe_2', BATTLE_STAGE_SLOTS.foeBack, 0);

    for (const dt of [0, 0.016, 0.04, 0.09, 0.18]) {
      if (dt > 0) dir.update(dt);
      expect(dir.getCameraOffsetInto(camOut)).toBe(camOut);
      const camGetter = dir.getCameraOffset();
      expect(camOut).toStrictEqual(camGetter);
      expect(camGetter).not.toBe(camOut);

      for (const uid of ['ally_1', 'foe_1', 'foe_2', 'idle_unit', '']) {
        expect(dir.getUnitTransformInto(uid, xfOut)).toBe(xfOut);
        const xfGetter = dir.getUnitTransform(uid);
        expect(xfOut).toStrictEqual(xfGetter);
        expect(xfGetter).not.toBe(xfOut);
      }
    }

    // 3. Static zero-GC check: considerSweepRow allocates zero `{ x: cx, y: cy }` objects and callout offset tables are hoisted constants
    const vfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    const sweepMatch = /const\s+considerSweepRow\s*=[\s\S]*?^\s*\};/m.exec(vfxSrc);
    expect(sweepMatch, 'considerSweepRow helper should exist in vfx.ts').not.toBeNull();
    expect(sweepMatch![0], 'considerSweepRow must not allocate { x: cx, y: cy } objects in sweep loop').not.toMatch(/\{\s*x\s*:\s*cx\s*,\s*y\s*:\s*cy\s*\}/);
    expect(vfxSrc).toMatch(/const\s+CALLOUT_SAMPLE_OFFSETS\b/);
    expect(vfxSrc).toMatch(/const\s+CALLOUT_FALLBACK_DY_ORDER\b/);
    expect(vfxSrc).toMatch(/const\s+CALLOUT_FALLBACK_DX_ORDER\b/);
    expect(vfxSrc).toMatch(/const\s+CALLOUT_FOE_FRONT_DX_ORDER\b/);
  });

  it('[P1-1] excludes front-foe target-lock pill (712..848, 382..422) and back-ally [2]/[3] switch key badges across Phase 1/2 and Phase 3 fallback without blocking explore isLevelUp', () => {
    const sampleOverlayBoxes = (dir: BattleVfxDirector) => {
      const boxes: Array<{ text: string; cx: number; cy: number; halfW: number; halfH: number }> = [];
      let tx = 0;
      let ty = 0;
      let sx = 1;
      let sy = 1;
      let curFont = '700 20px sans-serif';
      const stack: Array<{ tx: number; ty: number; sx: number; sy: number; font: string }> = [];
      const measureUnits = (txt: string, fs: number): number => {
        let u = 0;
        for (let i = 0; i < txt.length; i += 1) u += txt.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
        return u * fs;
      };
      const ctx = {
        get font() { return curFont; },
        set font(v: string) { curFont = v; },
        fillStyle: PALETTE.inkDeep,
        strokeStyle: PALETTE.inkDeep,
        lineWidth: 1,
        globalAlpha: 1,
        textAlign: 'center',
        textBaseline: 'middle',
        lineJoin: 'round',
        lineCap: 'round',
        miterLimit: 2,
        save() { stack.push({ tx, ty, sx, sy, font: curFont }); },
        restore() {
          const prev = stack.pop();
          if (prev) { tx = prev.tx; ty = prev.ty; sx = prev.sx; sy = prev.sy; curFont = prev.font; }
        },
        translate(x: number, y: number) { tx += x * sx; ty += y * sy; },
        scale(x: number, y: number) { sx *= x; sy *= y; },
        rotate() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
        quadraticCurveTo() {}, bezierCurveTo() {}, arc() {}, ellipse() {}, rect() {}, clip() {},
        fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, setLineDash() {}, strokeText() {},
        measureText(txt: string) {
          const m = /(\d+(?:\.\d+)?)px/.exec(curFont);
          return { width: measureUnits(txt, m ? Number.parseFloat(m[1]!) : 16) };
        },
        fillText(txt: string, localX: number) {
          const m = /(\d+(?:\.\d+)?)px/.exec(curFont);
          const fs = m ? Number.parseFloat(m[1]!) : 16;
          const hasEmblem = localX > 0;
          const emblemSize = hasEmblem ? Math.max(16, Math.round(fs * 0.78)) : 0;
          const gap = hasEmblem ? 6 : 0;
          const strokeW = Math.max(3.5, fs * 0.2);
          const contentW = (hasEmblem ? emblemSize + gap : 0) + measureUnits(txt, fs) + strokeW;
          const contentH = Math.max(fs, emblemSize) + strokeW;
          boxes.push({ text: txt, cx: tx, cy: ty, halfW: contentW * 0.5 * sx, halfH: contentH * 0.5 * sy });
        },
      } as unknown as CanvasRenderingContext2D;
      dir.draw(ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      return boxes;
    };

    const assertNoPillOrBadgeCollision = (
      dir: BattleVfxDirector,
      label: string,
      checkPill: boolean,
      checkBackAllyBadges: boolean,
    ): void => {
      const sampleTimesMs = [0, 55, 140, 320, 560];
      let prevT = 0;
      let sawAny = false;
      for (const tMs of sampleTimesMs) {
        if (tMs > prevT) {
          dir.update((tMs - prevT) / 1000);
          prevT = tMs;
        }
        const boxes = sampleOverlayBoxes(dir);
        for (const b of boxes) {
          sawAny = true;
          const left = b.cx - b.halfW;
          const right = b.cx + b.halfW;
          const top = b.cy - b.halfH;
          const bottom = b.cy + b.halfH;
          if (checkPill) {
            // Front-foe target lock pill sits at (712..848, 397..417) inside exclusion (712..848, 382..422)
            const hitsTargetLockPill = right > 712 && left < 848 && bottom > 397 && top < 417;
            expect(
              hitsTargetLockPill,
              `${label} "${b.text}" at t=${tMs}ms (${b.cx.toFixed(1)},${b.cy.toFixed(1)} hw=${b.halfW.toFixed(1)} hh=${b.halfH.toFixed(1)}) overlapped Front-Foe Target Lock Pill [712..848]x[397..417]`,
            ).toBe(false);
          }
          if (checkBackAllyBadges) {
            // allyBack[0] [2] badge sits at (180..212, 275..293); allyBack[1] [3] badge sits at (240..272, 371..389)
            const hitsBadge2 = right > 180 && left < 212 && bottom > 275 && top < 293;
            const hitsBadge3 = right > 240 && left < 272 && bottom > 371 && top < 389;
            expect(
              hitsBadge2,
              `${label} "${b.text}" at t=${tMs}ms (${b.cx.toFixed(1)},${b.cy.toFixed(1)} hw=${b.halfW.toFixed(1)} hh=${b.halfH.toFixed(1)}) overlapped allyBack[0] [2] badge [180..212]x[275..293]`,
            ).toBe(false);
            expect(
              hitsBadge3,
              `${label} "${b.text}" at t=${tMs}ms (${b.cx.toFixed(1)},${b.cy.toFixed(1)} hw=${b.halfW.toFixed(1)} hh=${b.halfH.toFixed(1)}) overlapped allyBack[1] [3] badge [240..272]x[371..389]`,
            ).toBe(false);
          }
        }
      }
      expect(sawAny, `${label}: expected visible callouts`).toBe(true);
    };

    // 1. Direct & crowded foe-side bursts (Phase 1/2 & Phase 3 fallback) must stay clear of Front-Foe Target Lock Pill (712..848, 382..422)
    for (const calloutClarity of [false, true]) {
      for (const reducedStimulus of [false, true]) {
        // Direct anchor over target lock pill zone (exercises intersectsHudExclusion immediately)
        const directPillDir = new BattleVfxDirector({ calloutClarity, reducedStimulus });
        directPillDir.trigger(
          makeEvent({ id: `p11_pill_direct_${calloutClarity}_${reducedStimulus}`, kind: 'hit', targetId: 'foe_1', value: 27 }),
          { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: { x: 780, y: 454 } },
        );
        assertNoPillOrBadgeCollision(
          directPillDir,
          `direct-pill clarity=${calloutClarity} rs=${reducedStimulus}`,
          true,
          false,
        );

        // Crowded boss-mode foe-side burst (forces Phase 2 below-crown & Phase 3 sweep lanes)
        const crowdedFoeDir = new BattleVfxDirector({ calloutClarity, reducedStimulus });
        crowdedFoeDir.setBossHudActive(true);
        const foeBurstTargets: readonly Point2D[] = [
          BATTLE_STAGE_SLOTS.foeFront,
          BATTLE_STAGE_SLOTS.foeFront,
          BATTLE_STAGE_SLOTS.foeFront,
          BATTLE_STAGE_SLOTS.foeFront,
          BATTLE_STAGE_SLOTS.foeBackSlots[0],
          BATTLE_STAGE_SLOTS.foeBackSlots[0],
          BATTLE_STAGE_SLOTS.foeBackSlots[1],
          BATTLE_STAGE_SLOTS.foeBackSlots[1],
          { x: 780, y: 454 },
          { x: 790, y: 448 },
        ];
        for (let i = 0; i < foeBurstTargets.length; i += 1) {
          crowdedFoeDir.trigger(
            makeEvent({
              id: `p11_foe_burst_${i}_${calloutClarity}_${reducedStimulus}`,
              kind: i % 3 === 0 ? 'crit' : i % 3 === 1 ? 'weakness_add' : 'hit',
              targetId: `foe_burst_${i}`,
              value: 20 + i * 7,
              label: i % 3 === 1 ? `印+${i + 1}` : '',
            }),
            { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foeBurstTargets[i]! },
          );
        }
        assertNoPillOrBadgeCollision(
          crowdedFoeDir,
          `crowded-foe clarity=${calloutClarity} rs=${reducedStimulus}`,
          true,
          false,
        );
      }
    }

    // 2. Direct & crowded ally-side bursts must stay clear of allyBack[0] [2] badge (148..244, y < 296) and allyBack[1] [3] badge (218..298, y < 392)
    for (const calloutClarity of [false, true]) {
      for (const reducedStimulus of [false, true]) {
        // Direct anchor over [2] badge (y=284 -> targetPos.y = 336) and [3] badge (y=380 -> targetPos.y = 432)
        const badge2Dir = new BattleVfxDirector({ calloutClarity, reducedStimulus });
        badge2Dir.trigger(
          makeEvent({ id: `p11_b2_${calloutClarity}_${reducedStimulus}`, kind: 'hit', sourceId: 'foe_1', targetId: 'ally_2', value: 19 }),
          { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: { x: 196, y: 336 } },
        );
        assertNoPillOrBadgeCollision(
          badge2Dir,
          `direct-badge2 clarity=${calloutClarity} rs=${reducedStimulus}`,
          false,
          true,
        );

        const badge3Dir = new BattleVfxDirector({ calloutClarity, reducedStimulus });
        badge3Dir.trigger(
          makeEvent({ id: `p11_b3_${calloutClarity}_${reducedStimulus}`, kind: 'hit', sourceId: 'foe_1', targetId: 'ally_3', value: 23 }),
          { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: { x: 256, y: 432 } },
        );
        assertNoPillOrBadgeCollision(
          badge3Dir,
          `direct-badge3 clarity=${calloutClarity} rs=${reducedStimulus}`,
          false,
          true,
        );

        // Crowded ally-side burst forcing Phase 2 & Phase 3 fallback across allyBack[0] and allyBack[1]
        const crowdedAllyDir = new BattleVfxDirector({ calloutClarity, reducedStimulus });
        const allyTargets: readonly Point2D[] = [
          BATTLE_STAGE_SLOTS.allyBackSlots[0],
          BATTLE_STAGE_SLOTS.allyBackSlots[0],
          BATTLE_STAGE_SLOTS.allyBackSlots[0],
          BATTLE_STAGE_SLOTS.allyBackSlots[1],
          BATTLE_STAGE_SLOTS.allyBackSlots[1],
          BATTLE_STAGE_SLOTS.allyBackSlots[1],
          BATTLE_STAGE_SLOTS.allyFront,
          BATTLE_STAGE_SLOTS.allyFront,
          { x: 196, y: 336 },
          { x: 256, y: 432 },
        ];
        for (let i = 0; i < allyTargets.length; i += 1) {
          crowdedAllyDir.trigger(
            makeEvent({
              id: `p11_ally_burst_${i}_${calloutClarity}_${reducedStimulus}`,
              kind: i % 2 === 0 ? 'hit' : 'weakness_add',
              sourceId: 'foe_1',
              targetId: `ally_burst_${i}`,
              value: 14 + i * 3,
              label: i % 2 === 1 ? `蚀+${i + 1}` : '',
            }),
            { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: allyTargets[i]! },
          );
        }
        assertNoPillOrBadgeCollision(
          crowdedAllyDir,
          `crowded-ally clarity=${calloutClarity} rs=${reducedStimulus}`,
          false,
          true,
        );
      }
    }

    // 3. Explore-stage isLevelUp banner at (780, 520) (banner startY = 400 right inside battle target-lock-pill rect) must NOT be shoved by battle-only exclusions
    const exploreLevelDir = new BattleVfxDirector({ reducedStimulus: true });
    exploreLevelDir.triggerLevelUp(3, { x: 780, y: 520 }, '气血+3');
    const levelCallouts = (
      exploreLevelDir as unknown as { callouts: Array<{ text: string; x: number; y: number }> }
    ).callouts;
    const lvBanner = levelCallouts.find((c) => c.text === '全队晋阶 · Lv.3')!;
    expect(lvBanner).toBeDefined();
    expect(Math.abs(lvBanner.x - 780)).toBeLessThanOrEqual(4);
    expect(Math.abs(lvBanner.y - 400)).toBeLessThanOrEqual(4);
  });

  it('[Audit R4 P2-5] excludes wide [J]/[K] 越排满伤 back-foe pills in Phases 1-3 and allyFront clan telemetry ribbon in Phase 3', () => {
    const assertCalloutsClearRects = (
      dir: BattleVfxDirector,
      rects: ReadonlyArray<{ readonly name: string; readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number }>,
    ): void => {
      const internal = dir as unknown as {
        callouts: Array<{ text: string; x: number; y: number; fontSize: number; durationMs: number }>;
        computeCalloutOffsetY: (ageMs: number, durationMs: number) => number;
      };
      expect(internal.callouts.length).toBeGreaterThan(0);
      for (const c of internal.callouts) {
        let units = 0;
        for (let idx = 0; idx < c.text.length; idx += 1) {
          units += c.text.charCodeAt(idx) > 0x2e7f ? 1.0 : 0.62;
        }
        const halfW = Math.max(20, Math.ceil(units * c.fontSize * 0.5) + 4);
        const halfH = Math.ceil(c.fontSize * 0.62);
        const topY = c.y + internal.computeCalloutOffsetY(c.durationMs, c.durationMs) - halfH;
        const botY = c.y + halfH;
        for (const rect of rects) {
          const overlaps =
            c.x + halfW > rect.minX &&
            c.x - halfW < rect.maxX &&
            botY > rect.minY &&
            topY < rect.maxY;
          expect(
            overlaps,
            `Callout "${c.text}" at (${c.x.toFixed(1)}, ${topY.toFixed(1)}..${botY.toFixed(1)}) must NOT overlap ${rect.name}`,
          ).toBe(false);
        }
      }
    };

    const rects = [
      { name: 'foeBack[0] [J]/[K] pill', minX: 896, maxX: 1036, minY: 262, maxY: 282 },
      { name: 'foeBack[1] [J]/[K] pill', minX: 1086, maxX: 1226, minY: 262, maxY: 282 },
      { name: 'allyFront telemetry ribbon', minX: 270, maxX: 590, minY: 390, maxY: 424 },
    ] as const;

    // 1. Direct outer wings of [J]/[K] 越排满伤 pills (896..916 / 1016..1036, y=262..282)
    const wingDir = new BattleVfxDirector({ calloutClarity: false, reducedStimulus: true });
    const directTargets: readonly { readonly pos: Point2D; readonly label: string }[] = [
      { pos: { x: 890, y: 380 }, label: '印' },
      { pos: { x: 1042, y: 380 }, label: '印' },
      { pos: { x: 1080, y: 380 }, label: '印' },
      { pos: { x: 1232, y: 380 }, label: '印' },
    ];
    for (let i = 0; i < directTargets.length; i += 1) {
      wingDir.trigger(
        makeEvent({
          id: `r4_p25_wing_${i}`,
          kind: 'weakness_add',
          sourceId: 'ally_1',
          targetId: `foe_wing_${i}`,
          value: 1,
          label: directTargets[i]!.label,
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: directTargets[i]!.pos },
      );
    }
    assertCalloutsClearRects(wingDir, rects);

    // 2. Crowded Phase-3 fallback on allyFront (saturating upper sky so Phase 3 must still reject allyFront telemetry ribbon)
    const allyDir = new BattleVfxDirector({ calloutClarity: false, reducedStimulus: true });
    for (let i = 0; i < 12; i += 1) {
      allyDir.trigger(
        makeEvent({
          id: `r4_p25_ally_${i}`,
          kind: i < 8 ? 'crit' : 'hit',
          sourceId: 'foe_1',
          targetId: `ally_f_${i}`,
          value: 20 + i * 3,
          label: i < 8 ? '绝杀暴击' : `${18 + i}`,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.foeFront,
          targetPos: i >= 8 ? { x: 430, y: 496 } : BATTLE_STAGE_SLOTS.allyFront,
        },
      );
    }
    assertCalloutsClearRects(allyDir, rects);
  });

  it('[Audit R5 #1 & #5] excludes active battle relic-synergy HUD bounds from callouts and enforces <3Hz across external Boss unleash flashes', () => {
    // (#1) Active .nc-relic-synergy-hud rect at top-right (924..1264, 62..232) must not occlude back-row foe callouts
    const synDir = new BattleVfxDirector({ calloutClarity: true, reducedStimulus: false });
    synDir.setBossHudActive(true);
    const synergyRect = { x: 924, y: 62, width: 340, height: 170 } as const;
    synDir.setRelicSynergyHudBounds(synergyRect);

    const backEvents: readonly { readonly id: string; readonly kind: BattleEventView['kind']; readonly pos: Point2D; readonly label: string; readonly value: number | null }[] = [
      { id: 'r5_syn_0', kind: 'shield_break', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], label: '破盾', value: null },
      { id: 'r5_syn_1', kind: 'weakness_add', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], label: '弱+2', value: 2 },
      { id: 'r5_syn_2', kind: 'hit', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], label: '31', value: 31 },
      { id: 'r5_syn_3', kind: 'crit', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], label: '48', value: 48 },
    ];
    for (const item of backEvents) {
      synDir.trigger(
        makeEvent({
          id: item.id,
          kind: item.kind,
          sourceId: 'ally_1',
          targetId: item.id,
          value: item.value,
          label: item.label,
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: item.pos },
      );
    }
    const synInternal = synDir as unknown as {
      callouts: Array<{ text: string; x: number; y: number; fontSize: number; durationMs: number }>;
      computeCalloutOffsetY: (ageMs: number, durationMs: number) => number;
    };
    expect(synInternal.callouts.length).toBeGreaterThanOrEqual(3);
    for (const c of synInternal.callouts) {
      let units = 0;
      for (let idx = 0; idx < c.text.length; idx += 1) {
        units += c.text.charCodeAt(idx) > 0x2e7f ? 1.0 : 0.62;
      }
      const halfW = Math.max(20, Math.ceil(units * c.fontSize * 0.5) + 4);
      const halfH = Math.ceil(c.fontSize * 0.62);
      const topY = c.y + synInternal.computeCalloutOffsetY(c.durationMs, c.durationMs) - halfH;
      const botY = c.y + halfH;
      const overlaps =
        c.x + halfW > synergyRect.x &&
        c.x - halfW < synergyRect.x + synergyRect.width &&
        botY > synergyRect.y &&
        topY < synergyRect.y + synergyRect.height;
      expect(
        overlaps,
        `Callout "${c.text}" at (${c.x.toFixed(1)}, ${topY.toFixed(1)}..${botY.toFixed(1)}) must clear active synergy HUD`,
      ).toBe(false);
    }
    synDir.setRelicSynergyHudBounds(null);

    // (#5) External Boss unleash flash at t=0ms must block Beat-1 (200ms) impact_flash & UnitHitFlash (both post-queued and pre-queued!)
    const flashDir = new BattleVfxDirector();
    // Simulate ExploreScene Loop 1 queueing Beat-1 crit at delayMs=200 BEFORE Loop 2 invokes recordExternalFlash(0)
    flashDir.trigger(
      makeEvent({ id: 'r5_ext_b1_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'boss_1', value: 42 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 200,
      },
    );
    flashDir.recordExternalFlash(0);
    expect(flashDir.wouldExceedFlashRateAt(200)).toBe(true);
    expect(flashDir.wouldExceedFlashRateAt(350)).toBe(false);
    // Advance to 210ms: Beat-1 crit must have ZERO impact_flash and ZERO UnitHitFlash
    flashDir.update(0.21);
    const flashInternal = flashDir as unknown as {
      stageEffects: Array<{ kind: string; ageMs: number; suppressCoreFlare?: boolean }>;
      hitFlashes: Array<{ unitId: string; ageMs: number }>;
    };
    expect(flashInternal.stageEffects.some((e) => e.kind === 'impact_flash')).toBe(false);
    expect(flashInternal.hitFlashes.length).toBe(0);
    // Subsequent hit triggered at 210ms (still < 334ms after external flash) must also be blocked
    flashDir.trigger(
      makeEvent({ id: 'r5_ext_late_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'boss_1', value: 36 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
      },
    );
    expect(flashInternal.stageEffects.some((e) => e.kind === 'impact_flash')).toBe(false);
    expect(flashInternal.hitFlashes.length).toBe(0);
  });

  it('[Audit R6 2.1] wouldExceedFlashRateAt permits same-beat (<=30ms) pairing while rejecting (30ms, 334ms) refractory band', () => {
    // 1. Beat-0 impact_flash at t=0ms: same-beat (0ms, 20ms, 30ms) must return false; (30, 334) must return true; >=334ms returns false
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'r6_21_b0_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'boss_1', value: 48 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
      },
    );
    const internal = dir as unknown as {
      stageEffects: Array<{ kind: string; ageMs: number }>;
    };
    expect(internal.stageEffects.some((e) => e.kind === 'impact_flash' && e.ageMs === 0)).toBe(true);
    expect(dir.wouldExceedFlashRateAt(0), 'same-beat 0ms pairing must be allowed').toBe(false);
    expect(dir.wouldExceedFlashRateAt(20), 'same-beat 20ms pairing must be allowed').toBe(false);
    expect(dir.wouldExceedFlashRateAt(30), 'same-beat 30ms boundary must be allowed').toBe(false);
    expect(dir.wouldExceedFlashRateAt(200), '200ms refractory interval must be rejected').toBe(true);
    expect(dir.wouldExceedFlashRateAt(350), '>=334ms safe interval must be allowed').toBe(false);

    // 2. Queued Beat-1 impact_flash at delayMs=200: same-beat around 200ms (200ms, 220ms) allowed; t=0ms rejected
    const queuedDir = new BattleVfxDirector();
    queuedDir.trigger(
      makeEvent({ id: 'r6_21_b1_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'boss_1', value: 44 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        delayMs: 200,
      },
    );
    expect(queuedDir.wouldExceedFlashRateAt(0), '0ms is 200ms before queued Beat-1 flash and must be rejected').toBe(true);
    expect(queuedDir.wouldExceedFlashRateAt(200), '200ms same-beat with queued Beat-1 flash must be allowed').toBe(false);
    expect(queuedDir.wouldExceedFlashRateAt(220), '220ms within <=30ms of queued Beat-1 flash must be allowed').toBe(false);
    expect(queuedDir.wouldExceedFlashRateAt(550), '550ms >=334ms after queued Beat-1 flash must be allowed').toBe(false);

    // 3. Pending external flash at delayMs=200: same-beat around 200ms allowed; t=0ms rejected
    const extDir = new BattleVfxDirector();
    extDir.recordExternalFlash(200);
    expect(extDir.wouldExceedFlashRateAt(0)).toBe(true);
    expect(extDir.wouldExceedFlashRateAt(180)).toBe(false);
    expect(extDir.wouldExceedFlashRateAt(200)).toBe(false);
    expect(extDir.wouldExceedFlashRateAt(220)).toBe(false);
    expect(extDir.wouldExceedFlashRateAt(550)).toBe(false);
  });

  it('[Audit R6 2.2] preserves future pendingExternalFlashClocksMs across beginTurnStep() and propagates suppressCoreFlare to queued particles in recordExternalFlash()', () => {
    // 1. Future pending external flash at t=200ms survives beginTurnStep() at t=100ms and throttles Beat-0 hit at t=100ms
    const turnDir = new BattleVfxDirector();
    turnDir.recordExternalFlash(200);
    turnDir.update(0.1); // t = 100ms; pending external flash at 200ms is strictly in the future
    turnDir.beginTurnStep();

    const turnInternal = turnDir as unknown as {
      pendingExternalFlashClocksMs: number[];
      stageEffects: Array<{ kind: string; ageMs: number; suppressCoreFlare?: boolean }>;
      hitFlashes: Array<{ unitId: string; ageMs: number }>;
    };
    expect(
      turnInternal.pendingExternalFlashClocksMs.length,
      'beginTurnStep must preserve strictly-future pendingExternalFlashClocksMs entries',
    ).toBe(1);
    expect(turnInternal.pendingExternalFlashClocksMs[0]).toBeCloseTo(200, 3);

    turnDir.trigger(
      makeEvent({ id: 'r6_22_b0_hit_100ms', kind: 'crit', sourceId: 'ally_1', targetId: 'boss_1', value: 40 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
      },
    );
    expect(
      turnInternal.stageEffects.some((e) => e.kind === 'impact_flash'),
      'Beat-0 impact_flash 100ms before pending Boss unleash must be throttled across beginTurnStep()',
    ).toBe(false);
    expect(
      turnInternal.hitFlashes.length,
      'Beat-0 UnitHitFlash 100ms before pending Boss unleash must be throttled across beginTurnStep()',
    ).toBe(0);

    // Expired pending external flash entries (<= elapsedClockMs) must be pruned by beginTurnStep()
    turnInternal.pendingExternalFlashClocksMs.push(50, 100);
    turnDir.beginTurnStep();
    expect(turnInternal.pendingExternalFlashClocksMs).toEqual([200]);

    // clear() must still empty pendingExternalFlashClocksMs completely
    turnDir.clear();
    expect(turnInternal.pendingExternalFlashClocksMs.length).toBe(0);

    // 2. recordExternalFlash(0) retroactively sets suppressCoreFlare=true on queued Beat-1 (delayMs=200) ember_spark & metal_gleam particles
    const partDir = new BattleVfxDirector();
    partDir.trigger(
      makeEvent({ id: 'r6_22_fire_b1', kind: 'crit', sourceId: 'ally_1', targetId: 'boss_1', value: 45 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 200,
      },
    );
    partDir.trigger(
      makeEvent({ id: 'r6_22_metal_b1', kind: 'crit', sourceId: 'ally_2', targetId: 'boss_1', value: 38 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        delayMs: 200,
      },
    );
    // Also queue a safe Beat-2 hit at delayMs=550 (>=334ms from both t=0 and Beat-1 at 200ms) that must NOT be suppressed
    partDir.trigger(
      makeEvent({ id: 'r6_22_fire_b2', kind: 'crit', sourceId: 'ally_1', targetId: 'boss_1', value: 46 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 550,
      },
    );

    partDir.recordExternalFlash(0);

    const partInternal = partDir as unknown as {
      particles: Array<{
        active: boolean;
        kind: string;
        ageMs: number;
        color: string;
        suppressCoreFlare: boolean;
      }>;
    };
    const beat1Embers = partInternal.particles.filter(
      (p) => p.active && p.kind === 'ember_spark' && Math.abs(p.ageMs + 200) < 1,
    );
    const beat1Gleams = partInternal.particles.filter(
      (p) => p.active && p.kind === 'metal_gleam' && Math.abs(p.ageMs + 200) < 1,
    );
    const beat2Embers = partInternal.particles.filter(
      (p) => p.active && p.kind === 'ember_spark' && Math.abs(p.ageMs + 550) < 1,
    );
    expect(beat1Embers.length).toBeGreaterThan(0);
    expect(beat1Gleams.length).toBeGreaterThan(0);
    expect(beat2Embers.length).toBeGreaterThan(0);
    for (const p of beat1Embers) {
      expect(p.suppressCoreFlare, 'queued Beat-1 ember_spark must have suppressCoreFlare=true').toBe(true);
    }
    for (const p of beat1Gleams) {
      expect(p.suppressCoreFlare, 'queued Beat-1 metal_gleam must have suppressCoreFlare=true').toBe(true);
    }
    for (const p of beat2Embers) {
      expect(p.suppressCoreFlare, 'safe >=334ms Beat-2 ember_spark must stay unsuppressed').toBe(false);
    }
  });

  it('[Audit R6 1.1] excludes expanded bottom-right relic+synergy panel (y >= 400) even on explore-stage isLevelUp callouts without shifting top-stage isLevelUp for legacy top-right chips', () => {
    // 1. Expanded bottom-right panel (x: 740..1260, y: 530..708) must be excluded on explore-stage isLevelUp callouts
    const panelRect = { x: 740, y: 530, width: 520, height: 178 } as const;
    const lvDir = new BattleVfxDirector({ calloutClarity: true, reducedStimulus: false });
    lvDir.setRelicSynergyHudBounds(panelRect);
    // Anchor at (960, 635) places banner startY=515 (botY ~541 > 530) and stats note startY=555 (botY ~568 inside 530..572)
    lvDir.triggerLevelUp(4, { x: 960, y: 635 }, '气血+3 · 攻+1 · 防+1');

    const lvInternal = lvDir as unknown as {
      callouts: Array<{ text: string; x: number; y: number; fontSize: number; durationMs: number; banner: boolean }>;
      computeCalloutOffsetY: (ageMs: number, durationMs: number) => number;
    };
    expect(lvInternal.callouts.length).toBe(2);
    for (const c of lvInternal.callouts) {
      let units = 0;
      for (let idx = 0; idx < c.text.length; idx += 1) {
        units += c.text.charCodeAt(idx) > 0x2e7f ? 1.0 : 0.62;
      }
      const halfW = Math.max(20, Math.ceil(units * c.fontSize * 0.5) + 4) + (c.banner ? 18 : 0);
      const halfH = Math.ceil(c.fontSize * 0.6) + 4;
      const topY = c.y + lvInternal.computeCalloutOffsetY(c.durationMs, c.durationMs) - halfH;
      const botY = c.y + halfH;
      const overlaps =
        c.x + halfW > panelRect.x &&
        c.x - halfW < panelRect.x + panelRect.width &&
        botY > panelRect.y &&
        topY < panelRect.y + panelRect.height;
      expect(
        overlaps,
        `Explore isLevelUp callout "${c.text}" at (${c.x.toFixed(1)}, ${topY.toFixed(1)}..${botY.toFixed(1)}) must clear expanded bottom-right relic panel`,
      ).toBe(false);
    }

    // 2. Legacy top-right battle chips (y = 62 < 400) must NOT shove top-stage explore isLevelUp banner
    const topDir = new BattleVfxDirector({ calloutClarity: true, reducedStimulus: false });
    topDir.setRelicSynergyHudBounds({ x: 860, y: 62, width: 340, height: 170 });
    // Anchor at (880, 320) -> banner startY=200 overlaps y=62..232, but top-right battle chip rect (y < 400) must be ignored for isLevelUp
    topDir.triggerLevelUp(5, { x: 880, y: 320 }, '气血+3');
    const topCallouts = (
      topDir as unknown as { callouts: Array<{ text: string; x: number; y: number }> }
    ).callouts;
    const topBanner = topCallouts.find((c) => c.text === '全队晋阶 · Lv.5')!;
    expect(topBanner).toBeDefined();
    expect(Math.abs(topBanner.x - 880)).toBeLessThanOrEqual(4);
    expect(Math.abs(topBanner.y - 200)).toBeLessThanOrEqual(4);
  });
});
