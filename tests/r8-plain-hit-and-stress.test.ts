import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  drawFireStrike,
  drawMetalStrike,
  getElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';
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

interface PaintOpRecord {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: PaintStyle;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
}

interface StrokeSegmentRecord {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly style: PaintStyle;
  readonly effectiveAlpha: number;
  readonly lineCap: string;
}

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
  readonly startAngle: number;
  readonly endAngle: number;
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

interface TestRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: PaintOpRecord[];
  readonly strokeSegments: StrokeSegmentRecord[];
  readonly arcs: RecordedArc[];
  readonly fonts: string[];
  readonly beziers: number;
  readonly quadratics: number;
  readonly lineTos: number;
  readonly fills: PaintStyle[];
  readonly strokes: number;
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalParticleSlot {
  active: boolean;
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  color: string;
  alpha: number;
  suppressCoreFlare: boolean;
}

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  angle: number;
  scale: number;
  targetId: string | null;
  element?: ElementId | null;
  isCrit?: boolean;
  isHeavy: boolean;
  isDisadvantage?: boolean;
  hasShieldOverlay?: boolean;
  suppressCoreFlare?: boolean;
  multiHitIndex?: number;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: InternalParticleSlot[];
  callouts: Array<{ ageMs: number; durationMs: number; priority: number; text: string }>;
  hitFlashes: Array<{ unitId: string; ageMs: number; durationMs: number }>;
  activeParticleCount: number;
  enforceVisibleCalloutBudget: () => void;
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

function isWarmIvoryStyle(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isWarmIvoryStyle(s.color));
  }
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  return low === '#fff6df' || low.startsWith('rgba(255,246,223,') || low === 'rgb(255,246,223)';
}

function isHexColorStyle(style: PaintStyle, hex: string): boolean {
  if (typeof style !== 'string') {
    return false;
  }
  const cleanHex = hex.replace('#', '').toLowerCase();
  const r = Number.parseInt(cleanHex.slice(0, 2), 16);
  const g = Number.parseInt(cleanHex.slice(2, 4), 16);
  const b = Number.parseInt(cleanHex.slice(4, 6), 16);
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    low === `#${cleanHex}` ||
    low === `rgb(${r},${g},${b})` ||
    low.startsWith(`rgba(${r},${g},${b},`)
  );
}

function wrapAngleRad(delta: number): number {
  let a = delta;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function createRecorder(minimal = false): TestRecorder {
  const opNames: string[] = [];
  const paints: PaintOpRecord[] = [];
  const strokeSegments: StrokeSegmentRecord[] = [];
  const arcs: RecordedArc[] = [];
  const fonts: string[] = [];
  const fills: PaintStyle[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let beziers = 0;
  let quadratics = 0;
  let lineTos = 0;
  let strokes = 0;

  let curPathSegments: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  let penX = 0;
  let penY = 0;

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
    opNames.push(`${kind}Gradient`);
    return {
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
      fonts.push(v);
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
      curPathSegments = [];
      opNames.push('beginPath');
    },
    closePath() {
      opNames.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      const w = toWorld(x, y);
      penX = w.x;
      penY = w.y;
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      lineTos += 1;
      const w = toWorld(x, y);
      curPathSegments.push({ x0: penX, y0: penY, x1: w.x, y1: w.y });
      penX = w.x;
      penY = w.y;
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      if (r < 0) domainViolations.push(`arc negative radius: ${r}`);
      const wCenter = toWorld(x, y);
      const scaleFactor = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      arcs.push({
        worldX: wCenter.x,
        worldY: wCenter.y,
        worldRadius: r * scaleFactor,
        startAngle: sa,
        endAngle: ea,
      });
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
      const effAlpha = state.globalAlpha * parseColorAlpha(state.strokeStyle);
      paints.push({
        op: 'stroke',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: effAlpha,
      });
      for (const seg of curPathSegments) {
        strokeSegments.push({
          ...seg,
          style: state.strokeStyle,
          effectiveAlpha: effAlpha,
          lineCap: state.lineCap,
        });
      }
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
      fills.push(state.fillStyle);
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
    measureText(text: string) {
      const px = parseFontPx(state.font) || 12;
      return { width: text.length * px * 0.65 };
    },
  };

  if (!minimal) {
    ctxObj.setLineDash = (seg: readonly number[]) => {
      checkFinite('setLineDash', seg);
      opNames.push('setLineDash');
    };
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
      opNames.push('bezierCurveTo');
    };
    ctxObj.quadraticCurveTo = (cx: number, cy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cx, cy, x, y]);
      quadratics += 1;
      opNames.push('quadraticCurveTo');
    };
    ctxObj.createLinearGradient = (x0: number, y0: number, x1: number, y1: number) =>
      makeGrad('linear', [x0, y0, x1, y1]);
    ctxObj.createRadialGradient = (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opNames,
    paints,
    strokeSegments,
    arcs,
    fonts,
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
    get strokes() {
      return strokes;
    },
    nonFiniteCalls,
    domainViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanCanvas(rec: TestRecorder): void {
  expect(rec.saveDepth(), 'Unbalanced save/restore').toBe(0);
  expect(rec.minSaveDepth(), 'restore() called more than save()').toBe(0);
  expect(rec.nonFiniteCalls, 'Non-finite canvas coordinate').toEqual([]);
  expect(rec.domainViolations, 'Canvas domain violation').toEqual([]);
  for (const p of rec.paints) {
    expect(isPureWhite(p.style), 'Pure white paint is strictly forbidden').toBe(false);
  }
  for (const font of rec.fonts) {
    const px = parseFontPx(font);
    if (px > 0) {
      expect(px, `Canvas font ${font} must be >= 12px`).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }
  }
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 24,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

describe('R8 Track B — Unshielded Plain-Hit Crispness Polish', () => {
  it('Lever 1: emits directional contact spark ticks + follow-through arc/chevron on unshielded light neutral hits while respecting 0 ivory fills, <=0.25 ivory strokes, 0 metal curves, exact pool parity, and reducedMotion/reducedStimulus restraint', () => {
    for (const element of ALL_ELEMENTS) {
      const normDir = new BattleVfxDirector();
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      const rmDir = new BattleVfxDirector({ reducedMotion: true });
      const disDir = new BattleVfxDirector();
      const disRsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      const followUpDir = new BattleVfxDirector();

      const baseCtx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element,
        skillTier: 'light',
      };
      const ev = makeEvent({
        id: `r8_plain_${element}`,
        kind: 'hit',
        value: 22,
        effectiveness: 'neutral',
      });
      const disEv = makeEvent({
        id: `r8_dis_${element}`,
        kind: 'hit',
        value: 14,
        effectiveness: 'disadvantage',
      });

      normDir.trigger(ev, baseCtx);
      rsDir.trigger(ev, baseCtx);
      rmDir.trigger(ev, baseCtx);
      disDir.trigger(disEv, baseCtx);
      disRsDir.trigger(disEv, baseCtx);
      followUpDir.trigger(
        makeEvent({
          id: `r8_mh1_${element}`,
          kind: 'hit',
          value: 18,
          effectiveness: 'neutral',
        }),
        { ...baseCtx, multiHitIndex: 1, multiHitTotal: 2 },
      );

      // Hard contract: exact particle count parity (8), alpha <= 0.65, 0 extra StageEffect slots, no impact_flash, suppressCoreFlare=true
      const normInt = getInternals(normDir);
      expect(normDir.getActiveParticleCount(), `${element} light neutral must keep exact 8 particles`).toBe(8);
      for (const p of normInt.particles) {
        if (p.active) {
          expect(p.alpha, `${element} light neutral particle alpha must stay <= 0.65`).toBeLessThanOrEqual(0.65);
          expect(p.color, `${element} light neutral particle must not use #FFF6DF`).not.toBe(WARM_IVORY_GLOW);
        }
      }
      expect(
        normInt.stageEffects.some((e) => e.kind === 'impact_flash'),
        `${element} light neutral must still skip impact_flash`,
      ).toBe(false);
      expect(
        normInt.stageEffects.length,
        `${element} light neutral must consume exact 4 StageEffect slots (0 extra slots)`,
      ).toBe(4);
      const normStrike = normInt.stageEffects.find((e) => e.kind === 'strike_arc');
      expect(normStrike).toBeDefined();
      expect(normStrike!.suppressCoreFlare).toBe(true);
      expect(normStrike!.isDisadvantage).toBe(false);

      const disStrike = getInternals(disDir).stageEffects.find((e) => e.kind === 'strike_arc');
      expect(disStrike?.isDisadvantage).toBe(true);

      // Isolate strike_arc across all modes for surgical geometry verification
      const isolateStrike = (d: BattleVfxDirector): void => {
        const i = getInternals(d);
        i.stageEffects = i.stageEffects.filter((e) => e.kind === 'strike_arc');
        i.activeParticleCount = 0;
        for (const p of i.particles) p.active = false;
      };
      isolateStrike(normDir);
      isolateStrike(rsDir);
      isolateStrike(rmDir);
      isolateStrike(disDir);
      isolateStrike(disRsDir);
      isolateStrike(followUpDir);

      // Step into early contact window (t = 25/280 ≈ 0.089, well inside [0, 0.52] and [0, 0.58])
      // Note: hitstopLight=45ms freezes strike_arc, so advance 0.07s (45ms hitstop + 25ms sim)
      normDir.update(0.07);
      rsDir.update(0.07);
      rmDir.update(0.07);
      disDir.update(0.07);
      disRsDir.update(0.07);
      followUpDir.update(0.07);

      const normRec = createRecorder();
      const rsRec = createRecorder();
      const rmRec = createRecorder();
      const disRec = createRecorder();
      const disRsRec = createRecorder();
      const mh1Rec = createRecorder();

      normDir.draw(normRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rmDir.draw(rmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      disDir.draw(disRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      disRsDir.draw(disRsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      followUpDir.draw(mh1Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      assertCleanCanvas(normRec);
      assertCleanCanvas(rsRec);
      assertCleanCanvas(rmRec);
      assertCleanCanvas(disRec);
      assertCleanCanvas(disRsRec);
      assertCleanCanvas(mh1Rec);

      // Strictly 0 #FFF6DF fills and all #FFF6DF strokes <= 0.25
      const normIvoryFills = normRec.paints.filter(
        (p) => (p.op === 'fill' || p.op === 'fillRect') && isWarmIvoryStyle(p.style),
      );
      expect(normIvoryFills.length, `${element} light neutral strike_arc must emit 0 #FFF6DF fills`).toBe(0);
      for (const p of normRec.paints) {
        if (isWarmIvoryStyle(p.style)) {
          expect(
            p.effectiveAlpha,
            `${element} light neutral #FFF6DF strokes must stay <= 0.25`,
          ).toBeLessThanOrEqual(0.25);
        }
      }

      // Metal must keep strictly 0 bezierCurveTo, 0 quadraticCurveTo, and 0 arc bloat on its strike_arc
      if (element === 'metal') {
        expect(normRec.beziers, 'metal plain hit must emit 0 bezierCurveTo').toBe(0);
        expect(normRec.quadratics, 'metal plain hit must emit 0 quadraticCurveTo').toBe(0);
        expect(normRec.arcs.length, 'metal plain hit chevron must emit 0 arc() calls').toBe(0);
      }

      // Normal emits directional spark ticks + follow-through arc/chevron => strictly more strokes than reducedMotion,
      // disadvantage, multi-hit follow-up, AND reducedStimulus (which omits radiating spark ticks)!
      expect(
        normRec.strokes,
        `${element} normal plain hit must emit extra directional focal strokes vs reducedMotion`,
      ).toBeGreaterThanOrEqual(rmRec.strokes + 3);
      expect(
        normRec.strokes,
        `${element} normal plain hit must emit more strokes than resisted disadvantage hit`,
      ).toBeGreaterThanOrEqual(disRec.strokes + 3);
      expect(
        normRec.strokes,
        `${element} normal plain hit must emit more strokes than multi-hit follow-up`,
      ).toBeGreaterThanOrEqual(mh1Rec.strokes + 3);
      expect(
        rsRec.strokes,
        `${element} reducedStimulus must omit radiating spark ticks (strictly fewer strokes than normal)`,
      ).toBeLessThan(normRec.strokes);
      expect(
        rsRec.strokes,
        `${element} reducedStimulus plain hit must render exactly 1 Lever-1 contact mark stroke above reducedStimulus disadvantage baseline`,
      ).toBe(disRsRec.strokes + 1);

      // Verify Lever 1's 3 forward exit spark ticks radiate forward (+X from foeFront) with inkDeep backing + element color
      // and crisp Metal lineCap ('butt') vs non-Metal ('round') parity
      const targetX = BATTLE_STAGE_SLOTS.foeFront.x;
      const lever1Segments = normRec.strokeSegments.slice(disRec.strokeSegments.length);
      const lever1InkTicks = lever1Segments.slice(0, 3);
      const lever1ElementTicks = lever1Segments.slice(3, 6);
      expect(
        lever1InkTicks.length,
        `${element} normal plain hit must emit 3 inkDeep backing exit spark ticks`,
      ).toBe(3);
      expect(
        lever1ElementTicks.length,
        `${element} normal plain hit must emit 3 element-colored forward exit spark ticks`,
      ).toBe(3);
      const expectedSparkCap = element === 'metal' ? 'butt' : 'round';
      for (const seg of lever1InkTicks) {
        expect(isHexColorStyle(seg.style, PALETTE.inkDeep)).toBe(true);
        expect(
          seg.lineCap,
          `${element} inkDeep exit spark ticks must use lineCap='${expectedSparkCap}'`,
        ).toBe(expectedSparkCap);
      }
      for (const seg of lever1ElementTicks) {
        expect(seg.x0).toBeGreaterThan(targetX + 4);
        expect(seg.x1).toBeGreaterThan(seg.x0 + 4);
        expect(isHexColorStyle(seg.style, ELEMENT_COLORS[element])).toBe(true);
        expect(
          seg.lineCap,
          `${element} forward exit spark ticks must use lineCap='${expectedSparkCap}'`,
        ).toBe(expectedSparkCap);
      }

      // Under reducedStimulus, verify attenuated contact mark alpha <= 0.40 on the trailing follow-through stroke
      const rsLastStroke = rsRec.paints.filter((p) => p.op === 'stroke').at(-1);
      expect(rsLastStroke).toBeDefined();
      expect(
        rsLastStroke!.effectiveAlpha,
        `${element} reducedStimulus plain-hit contact mark alpha must stay <= 0.40`,
      ).toBeLessThanOrEqual(0.401);

      // Under reducedStimulus, the static follow-through mark keeps frozen radius/endpoints across time (no expansion strobe)
      const rsEarlyMarkRadius =
        element === 'metal'
          ? rsRec.strokeSegments.at(-1)?.x0
          : rsRec.arcs.at(-1)?.worldRadius;
      rsDir.update(0.06); // t ≈ 0.30, still inside [0, 0.58]
      const rsMidRec = createRecorder();
      rsDir.draw(rsMidRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rsMidRec);
      const rsMidMarkRadius =
        element === 'metal'
          ? rsMidRec.strokeSegments.at(-1)?.x0
          : rsMidRec.arcs.at(-1)?.worldRadius;
      expect(rsEarlyMarkRadius).toBeDefined();
      expect(rsMidMarkRadius).toBeCloseTo(rsEarlyMarkRadius!, 5);

      // Verify minimal Canvas2D context renders without errors
      const minRec = createRecorder(true);
      normDir.draw(minRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(minRec);

      // Verify spark ticks + follow-through arc expire completely after t > 0.58 across ALL 5 elements
      // (comparing against disadvantage hit, which shares identical opts & suppressCoreFlare=true without Lever 1)
      normDir.update(0.18); // sim age = 25 + 180 = 205ms, t = 205/280 ≈ 0.73 > 0.58
      disDir.update(0.18);
      const lateNorm = createRecorder();
      const lateDis = createRecorder();
      normDir.draw(lateNorm.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      disDir.draw(lateDis.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(lateNorm);
      assertCleanCanvas(lateDis);
      expect(lateNorm.strokes, `${element} focal ticks & arc must expire by t=0.73`).toBe(
        lateDis.strokes,
      );
    }
  });

  it('Lever 1 [P1]: omits unshielded exit spark ticks & follow-through arc on shieldAbsorbed > 0 (including 0-HP blocked hit) and piercesShield: true while rendering shield_absorb / shield_pierce cleanly', () => {
    const isolateKind = (d: BattleVfxDirector, kind: string): void => {
      const i = getInternals(d);
      i.stageEffects = i.stageEffects.filter((e) => e.kind === kind);
      i.activeParticleCount = 0;
      for (const p of i.particles) p.active = false;
    };

    for (const element of ALL_ELEMENTS) {
      const baseCtx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element,
        skillTier: 'light',
      };

      const unshieldedDir = new BattleVfxDirector();
      const disDir = new BattleVfxDirector();
      const absorbPartialDir = new BattleVfxDirector();
      const absorbBlockedDir = new BattleVfxDirector();
      const pierceDir = new BattleVfxDirector();
      const rsDisDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      const rsAbsorbDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      const rsPierceDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });

      unshieldedDir.trigger(
        makeEvent({ id: `r8_p1_plain_${element}`, kind: 'hit', value: 22, effectiveness: 'neutral' }),
        baseCtx,
      );
      disDir.trigger(
        makeEvent({ id: `r8_p1_dis_${element}`, kind: 'hit', value: 14, effectiveness: 'disadvantage' }),
        baseCtx,
      );
      absorbPartialDir.trigger(
        makeEvent({ id: `r8_p1_abs_${element}`, kind: 'hit', value: 10, effectiveness: 'neutral' }),
        { ...baseCtx, shieldAbsorbed: 16 },
      );
      absorbBlockedDir.trigger(
        makeEvent({ id: `r8_p1_blk_${element}`, kind: 'hit', value: 0, effectiveness: 'neutral' }),
        { ...baseCtx, shieldAbsorbed: 22 },
      );
      pierceDir.trigger(
        makeEvent({ id: `r8_p1_prc_${element}`, kind: 'hit', value: 22, effectiveness: 'neutral' }),
        { ...baseCtx, piercesShield: true },
      );
      rsDisDir.trigger(
        makeEvent({ id: `r8_p1_rsdis_${element}`, kind: 'hit', value: 14, effectiveness: 'disadvantage' }),
        baseCtx,
      );
      rsAbsorbDir.trigger(
        makeEvent({ id: `r8_p1_rsabs_${element}`, kind: 'hit', value: 0, effectiveness: 'neutral' }),
        { ...baseCtx, shieldAbsorbed: 22 },
      );
      rsPierceDir.trigger(
        makeEvent({ id: `r8_p1_rsprc_${element}`, kind: 'hit', value: 22, effectiveness: 'neutral' }),
        { ...baseCtx, piercesShield: true },
      );

      // Verify hasShieldOverlay flag & presence of shield_absorb / shield_pierce StageEffects
      const unshieldedStrike = getInternals(unshieldedDir).stageEffects.find((e) => e.kind === 'strike_arc');
      const partialStrike = getInternals(absorbPartialDir).stageEffects.find((e) => e.kind === 'strike_arc');
      const blockedStrike = getInternals(absorbBlockedDir).stageEffects.find((e) => e.kind === 'strike_arc');
      const pierceStrike = getInternals(pierceDir).stageEffects.find((e) => e.kind === 'strike_arc');
      expect(unshieldedStrike?.hasShieldOverlay).toBeUndefined();
      expect(partialStrike?.hasShieldOverlay).toBe(true);
      expect(blockedStrike?.hasShieldOverlay).toBe(true);
      expect(pierceStrike?.hasShieldOverlay).toBe(true);

      expect(getInternals(absorbPartialDir).stageEffects.some((e) => e.kind === 'shield_absorb')).toBe(true);
      expect(getInternals(absorbBlockedDir).stageEffects.some((e) => e.kind === 'shield_absorb')).toBe(true);
      expect(getInternals(pierceDir).stageEffects.some((e) => e.kind === 'shield_pierce')).toBe(true);

      // Step into early contact window (45ms hitstop + 25ms sim = 70ms)
      unshieldedDir.update(0.07);
      disDir.update(0.07);
      absorbPartialDir.update(0.07);
      absorbBlockedDir.update(0.07);
      pierceDir.update(0.07);
      rsDisDir.update(0.07);
      rsAbsorbDir.update(0.07);
      rsPierceDir.update(0.07);

      // Verify full world render (with shield_absorb / shield_pierce active) renders cleanly
      const partialFullRec = createRecorder();
      const blockedFullRec = createRecorder();
      const pierceFullRec = createRecorder();
      absorbPartialDir.draw(partialFullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      absorbBlockedDir.draw(blockedFullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      pierceDir.draw(pierceFullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(partialFullRec);
      assertCleanCanvas(blockedFullRec);
      assertCleanCanvas(pierceFullRec);

      // Save shield overlay effects before isolating strike_arc so we also verify shield overlay draws non-empty geometry
      const partialShieldFx = getInternals(absorbPartialDir).stageEffects.filter((e) => e.kind === 'shield_absorb');
      const blockedShieldFx = getInternals(absorbBlockedDir).stageEffects.filter((e) => e.kind === 'shield_absorb');
      const pierceShieldFx = getInternals(pierceDir).stageEffects.filter((e) => e.kind === 'shield_pierce');

      // Isolate strike_arc and verify shielded/pierced hits omit ALL Lever 1 strokes (spark ticks + follow-through arc)
      isolateKind(unshieldedDir, 'strike_arc');
      isolateKind(disDir, 'strike_arc');
      isolateKind(absorbPartialDir, 'strike_arc');
      isolateKind(absorbBlockedDir, 'strike_arc');
      isolateKind(pierceDir, 'strike_arc');
      isolateKind(rsDisDir, 'strike_arc');
      isolateKind(rsAbsorbDir, 'strike_arc');
      isolateKind(rsPierceDir, 'strike_arc');

      const unshieldedRec = createRecorder();
      const disRec = createRecorder();
      const partialStrikeRec = createRecorder();
      const blockedStrikeRec = createRecorder();
      const pierceStrikeRec = createRecorder();
      const rsDisRec = createRecorder();
      const rsAbsorbRec = createRecorder();
      const rsPierceRec = createRecorder();

      unshieldedDir.draw(unshieldedRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      disDir.draw(disRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      absorbPartialDir.draw(partialStrikeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      absorbBlockedDir.draw(blockedStrikeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      pierceDir.draw(pierceStrikeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsDisDir.draw(rsDisRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsAbsorbDir.draw(rsAbsorbRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsPierceDir.draw(rsPierceRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      assertCleanCanvas(unshieldedRec);
      assertCleanCanvas(disRec);
      assertCleanCanvas(partialStrikeRec);
      assertCleanCanvas(blockedStrikeRec);
      assertCleanCanvas(pierceStrikeRec);
      assertCleanCanvas(rsDisRec);
      assertCleanCanvas(rsAbsorbRec);
      assertCleanCanvas(rsPierceRec);

      expect(unshieldedRec.strokes).toBeGreaterThanOrEqual(disRec.strokes + 3);
      expect(
        partialStrikeRec.strokes,
        `${element} shieldAbsorbed > 0 must omit Lever 1 spark ticks & follow-through arc`,
      ).toBe(disRec.strokes);
      expect(
        blockedStrikeRec.strokes,
        `${element} 0-HP blocked shieldAbsorbed > 0 hit must omit Lever 1 spark ticks & follow-through arc`,
      ).toBe(disRec.strokes);
      expect(
        pierceStrikeRec.strokes,
        `${element} piercesShield: true hit must omit Lever 1 spark ticks & follow-through arc`,
      ).toBe(disRec.strokes);
      expect(
        rsAbsorbRec.strokes,
        `${element} reducedStimulus shieldAbsorbed > 0 must omit Lever 1 contact mark`,
      ).toBe(rsDisRec.strokes);
      expect(
        rsPierceRec.strokes,
        `${element} reducedStimulus piercesShield: true must omit Lever 1 contact mark`,
      ).toBe(rsDisRec.strokes);

      // Verify shield_absorb and shield_pierce themselves render cleanly with real geometry
      getInternals(absorbPartialDir).stageEffects = partialShieldFx;
      getInternals(absorbBlockedDir).stageEffects = blockedShieldFx;
      getInternals(pierceDir).stageEffects = pierceShieldFx;
      const partialOverlayRec = createRecorder();
      const blockedOverlayRec = createRecorder();
      const pierceOverlayRec = createRecorder();
      absorbPartialDir.draw(partialOverlayRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      absorbBlockedDir.draw(blockedOverlayRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      pierceDir.draw(pierceOverlayRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(partialOverlayRec);
      assertCleanCanvas(blockedOverlayRec);
      assertCleanCanvas(pierceOverlayRec);
      expect(partialOverlayRec.strokes, `${element} shield_absorb must render cleanly`).toBeGreaterThan(0);
      expect(blockedOverlayRec.strokes, `${element} 0-HP shield_absorb must render cleanly`).toBeGreaterThan(0);
      expect(pierceOverlayRec.strokes, `${element} shield_pierce must render cleanly`).toBeGreaterThan(0);
    }
  });

  it('Lever 1 [P2]: strike_arc coalescing updates multiHitIndex to stronger primary hit on out-of-order beats and preserves hasShieldOverlay across coalesced beats', () => {
    const baseCtx: VfxTriggerContext = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      skillTier: 'light',
    };
    const isolateStrike = (d: BattleVfxDirector): void => {
      const i = getInternals(d);
      i.stageEffects = i.stageEffects.filter((e) => e.kind === 'strike_arc');
      i.activeParticleCount = 0;
      for (const p of i.particles) p.active = false;
    };

    // Baseline disadvantage stroke counts (normal & reducedStimulus)
    const disNorm = new BattleVfxDirector();
    const disRs = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    disNorm.trigger(
      makeEvent({ id: 'coal_dis_n', kind: 'hit', value: 12, effectiveness: 'disadvantage' }),
      baseCtx,
    );
    disRs.trigger(
      makeEvent({ id: 'coal_dis_rs', kind: 'hit', value: 12, effectiveness: 'disadvantage' }),
      baseCtx,
    );
    isolateStrike(disNorm);
    isolateStrike(disRs);
    disNorm.update(0.07);
    disRs.update(0.07);
    const disNormRec = createRecorder();
    const disRsRec = createRecorder();
    disNorm.draw(disNormRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    disRs.draw(disRsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    // Case 1: follow-up (multiHitIndex=1) arrives BEFORE single hit (multiHitIndex=undefined) within <=30ms
    const oooSingleDir = new BattleVfxDirector();
    oooSingleDir.trigger(
      makeEvent({ id: 'coal_ooo_mh1', kind: 'hit', value: 14, effectiveness: 'neutral' }),
      { ...baseCtx, multiHitIndex: 1, multiHitTotal: 2, delayMs: 0 },
    );
    oooSingleDir.trigger(
      makeEvent({ id: 'coal_ooo_single', kind: 'hit', value: 22, effectiveness: 'neutral' }),
      { ...baseCtx, delayMs: 10 },
    );
    const oooSingleArcs = getInternals(oooSingleDir).stageEffects.filter((e) => e.kind === 'strike_arc');
    expect(oooSingleArcs).toHaveLength(1);
    expect(
      oooSingleArcs[0]!.multiHitIndex,
      'coalescing single hit into follow-up strike_arc must clear multiHitIndex to undefined',
    ).toBeUndefined();
    isolateStrike(oooSingleDir);
    oooSingleDir.update(0.07);
    const oooSingleRec = createRecorder();
    oooSingleDir.draw(oooSingleRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(oooSingleRec);
    expect(oooSingleRec.strokes).toBeGreaterThanOrEqual(disNormRec.strokes + 3);

    // Case 2: under reducedStimulus, multiHitIndex=1 arrives BEFORE multiHitIndex=0 within <=30ms
    const oooRsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    oooRsDir.trigger(
      makeEvent({ id: 'coal_rs_mh1', kind: 'hit', value: 14, effectiveness: 'neutral' }),
      { ...baseCtx, multiHitIndex: 1, multiHitTotal: 2, delayMs: 0 },
    );
    oooRsDir.trigger(
      makeEvent({ id: 'coal_rs_mh0', kind: 'hit', value: 22, effectiveness: 'neutral' }),
      { ...baseCtx, multiHitIndex: 0, multiHitTotal: 2, delayMs: 10 },
    );
    const oooRsArcs = getInternals(oooRsDir).stageEffects.filter((e) => e.kind === 'strike_arc');
    expect(oooRsArcs).toHaveLength(1);
    expect(
      oooRsArcs[0]!.multiHitIndex,
      'coalescing primary hit #0 into follow-up #1 must promote multiHitIndex to 0',
    ).toBe(0);
    isolateStrike(oooRsDir);
    oooRsDir.update(0.07);
    const oooRsRec = createRecorder();
    oooRsDir.draw(oooRsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(oooRsRec);
    expect(oooRsRec.strokes).toBe(disRsRec.strokes + 1);

    // Case 3: hasShieldOverlay preserved across strike_arc coalescing in BOTH arrival orders
    const coalShieldLateDir = new BattleVfxDirector();
    coalShieldLateDir.trigger(
      makeEvent({ id: 'coal_sh_plain_first', kind: 'hit', value: 20, effectiveness: 'neutral' }),
      { ...baseCtx, delayMs: 0 },
    );
    coalShieldLateDir.trigger(
      makeEvent({ id: 'coal_sh_absorb_second', kind: 'hit', value: 8, effectiveness: 'neutral' }),
      { ...baseCtx, shieldAbsorbed: 14, delayMs: 10 },
    );
    const lateShieldArcs = getInternals(coalShieldLateDir).stageEffects.filter((e) => e.kind === 'strike_arc');
    expect(lateShieldArcs).toHaveLength(1);
    expect(lateShieldArcs[0]!.hasShieldOverlay).toBe(true);
    isolateStrike(coalShieldLateDir);
    coalShieldLateDir.update(0.07);
    const lateShieldRec = createRecorder();
    coalShieldLateDir.draw(lateShieldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(lateShieldRec);
    expect(lateShieldRec.strokes).toBe(disNormRec.strokes);

    const coalShieldEarlyDir = new BattleVfxDirector();
    coalShieldEarlyDir.trigger(
      makeEvent({ id: 'coal_sh_pierce_first', kind: 'hit', value: 20, effectiveness: 'neutral' }),
      { ...baseCtx, piercesShield: true, delayMs: 0 },
    );
    coalShieldEarlyDir.trigger(
      makeEvent({ id: 'coal_sh_plain_second', kind: 'hit', value: 20, effectiveness: 'neutral' }),
      { ...baseCtx, delayMs: 10 },
    );
    const earlyShieldArcs = getInternals(coalShieldEarlyDir).stageEffects.filter((e) => e.kind === 'strike_arc');
    expect(earlyShieldArcs).toHaveLength(1);
    expect(earlyShieldArcs[0]!.hasShieldOverlay).toBe(true);
    isolateStrike(coalShieldEarlyDir);
    coalShieldEarlyDir.update(0.07);
    const earlyShieldRec = createRecorder();
    coalShieldEarlyDir.draw(earlyShieldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(earlyShieldRec);
    expect(earlyShieldRec.strokes).toBe(disNormRec.strokes);
  });

  it('Lever 2: tightens forward exit cone (<= 145 deg spread & <= 9px spawn offset) on non-crit single-target hits while preserving exact particle count (8) & alpha <= 0.65', () => {
    const sourcePos = BATTLE_STAGE_SLOTS.allyFront;
    const targetPos = BATTLE_STAGE_SLOTS.foeFront;
    const expectedBaseAngle = Math.atan2(targetPos.y - sourcePos.y, targetPos.x - sourcePos.x);
    const maxAllowedConeRad = (145 * Math.PI) / 180;

    for (const seedIdx of [0, 1, 2, 3, 4]) {
      for (const element of ['metal', 'water', 'wood'] as const) {
        const singleDir = new BattleVfxDirector();
        singleDir.trigger(
          makeEvent({
            id: `r8_cone_single_${element}_${seedIdx}`,
            kind: 'hit',
            value: 20,
            effectiveness: 'neutral',
          }),
          {
            sourcePos,
            targetPos,
            element,
            skillTier: 'light',
            isAoe: false,
          },
        );

        expect(singleDir.getActiveParticleCount()).toBe(8);
        const active = getInternals(singleDir).particles.filter((p) => p.active);
        expect(active).toHaveLength(8);

        let minRelAngle = Number.POSITIVE_INFINITY;
        let maxRelAngle = Number.NEGATIVE_INFINITY;
        for (const p of active) {
          expect(p.alpha).toBeLessThanOrEqual(0.65);
          const originOffset = Math.hypot(p.x - targetPos.x, p.y - targetPos.y);
          expect(
            originOffset,
            `${element} seed=${seedIdx} spawn origin offset ${originOffset.toFixed(2)}px must be <= 9px`,
          ).toBeLessThanOrEqual(9);
          expect(Math.abs(p.x - targetPos.x)).toBeLessThanOrEqual(8);
          expect(Math.abs(p.y - targetPos.y)).toBeLessThanOrEqual(8);

          // For metal, vx/vy have zero vertical loft offset so atan2(vy, vx) is exact exit angle;
          // for water, slot.angle is set directly to exit angle.
          if (element === 'metal' || element === 'water') {
            const exitAngle = element === 'metal' ? Math.atan2(p.vy, p.vx) : p.angle;
            const rel = wrapAngleRad(exitAngle - expectedBaseAngle);
            if (rel < minRelAngle) minRelAngle = rel;
            if (rel > maxRelAngle) maxRelAngle = rel;
          }
        }

        if (element === 'metal' || element === 'water') {
          const coneSpreadRad = maxRelAngle - minRelAngle;
          expect(
            coneSpreadRad,
            `${element} seed=${seedIdx} exit cone ${((coneSpreadRad * 180) / Math.PI).toFixed(1)}deg must be <= 145deg`,
          ).toBeLessThanOrEqual(maxAllowedConeRad);
        }
      }
    }

    // Verify non-crit single-target exit cone is strictly tighter than crit and AoE spread
    const singleMetal = new BattleVfxDirector();
    const aoeMetal = new BattleVfxDirector();
    const critMetal = new BattleVfxDirector();
    singleMetal.trigger(
      makeEvent({ id: 'r8_cone_cmp', kind: 'hit', value: 24, effectiveness: 'neutral' }),
      { sourcePos, targetPos, element: 'metal', skillTier: 'light', isAoe: false },
    );
    aoeMetal.trigger(
      makeEvent({ id: 'r8_cone_cmp', kind: 'hit', value: 24, effectiveness: 'neutral' }),
      { sourcePos, targetPos, element: 'metal', skillTier: 'heavy', isAoe: true },
    );
    critMetal.trigger(
      makeEvent({ id: 'r8_cone_cmp', kind: 'crit', value: 78, effectiveness: 'neutral' }),
      { sourcePos, targetPos, element: 'metal', skillTier: 'heavy', isAoe: false },
    );

    const measureMetalCone = (d: BattleVfxDirector): number => {
      const rels = getInternals(d)
        .particles.filter((p) => p.active)
        .map((p) => wrapAngleRad(Math.atan2(p.vy, p.vx) - expectedBaseAngle));
      return Math.max(...rels) - Math.min(...rels);
    };
    const singleCone = measureMetalCone(singleMetal);
    const aoeCone = measureMetalCone(aoeMetal);
    const critCone = measureMetalCone(critMetal);
    expect(singleCone).toBeLessThan(aoeCone);
    expect(aoeCone).toBeLessThan(critCone);
  });

  it('Lever 3: renders subtle non-ivory mineral inner edge (alpha <= 0.32, 0 #FFF6DF, 0 metal curves) in drawFireStrike & drawMetalStrike when suppressCoreFlare === true', () => {
    const optsNorm = getElementalDrawOptions(false, false);
    const optsStim = getElementalDrawOptions(false, true);
    const optsRm = getElementalDrawOptions(true, false);

    const fireEff: ElementalEffectView = {
      ageMs: 30,
      durationMs: 280,
      x: BATTLE_STAGE_SLOTS.foeFront.x,
      y: BATTLE_STAGE_SLOTS.foeFront.y,
      sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
      sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
      color: PALETTE.elFire,
      secondaryColor: PALETTE.amberBright,
      angle: 0,
      scale: 0.9,
      seedPhase: 0.7,
      isHeavy: false,
      element: 'fire',
      skillTier: 'light',
      suppressCoreFlare: true,
    };

    const fNorm = createRecorder();
    const fStim = createRecorder();
    const fRm = createRecorder();
    drawFireStrike(fNorm.ctx, fireEff, 0.15, 0.4, 1, optsNorm);
    drawFireStrike(fStim.ctx, fireEff, 0.15, 0.4, 1, optsStim);
    drawFireStrike(fRm.ctx, fireEff, 0.15, 0.4, 1, optsRm);
    assertCleanCanvas(fNorm);
    assertCleanCanvas(fStim);
    assertCleanCanvas(fRm);

    // Fire: 0 #FFF6DF paints, >=3 PALETTE.amberPrimary inner ridge strokes with 0 < alpha <= 0.32, omitted in reducedMotion
    expect(fNorm.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
    const fireAmberStrokes = fNorm.paints.filter(
      (p) => p.op === 'stroke' && isHexColorStyle(p.style, PALETTE.amberPrimary),
    );
    expect(
      fireAmberStrokes.length,
      'drawFireStrike with suppressCoreFlare=true must draw non-ivory amberPrimary inner ridge strokes',
    ).toBeGreaterThanOrEqual(3);
    for (const s of fireAmberStrokes) {
      expect(s.effectiveAlpha).toBeGreaterThan(0);
      expect(s.effectiveAlpha).toBeLessThanOrEqual(0.321);
    }
    const fireAmberStim = fStim.paints.filter(
      (p) => p.op === 'stroke' && isHexColorStyle(p.style, PALETTE.amberPrimary),
    );
    expect(fireAmberStim.length).toBe(fireAmberStrokes.length);
    for (const s of fireAmberStim) {
      expect(s.effectiveAlpha).toBeLessThanOrEqual(0.24);
    }
    expect(
      fRm.paints.filter((p) => p.op === 'stroke' && isHexColorStyle(p.style, PALETTE.amberPrimary)),
      'drawFireStrike must omit inner ridge strokes in reducedMotion',
    ).toHaveLength(0);

    const metalEff: ElementalEffectView = {
      ageMs: 30,
      durationMs: 280,
      x: BATTLE_STAGE_SLOTS.foeFront.x,
      y: BATTLE_STAGE_SLOTS.foeFront.y,
      sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
      sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
      color: PALETTE.elMetal,
      secondaryColor: PALETTE.elMetal,
      angle: 0,
      scale: 0.9,
      seedPhase: 0.7,
      isHeavy: false,
      element: 'metal',
      skillTier: 'light',
      suppressCoreFlare: true,
    };

    const mNorm = createRecorder();
    const mStim = createRecorder();
    const mRm = createRecorder();
    drawMetalStrike(mNorm.ctx, metalEff, 0.15, 0.4, 1, optsNorm);
    drawMetalStrike(mStim.ctx, metalEff, 0.15, 0.4, 1, optsStim);
    drawMetalStrike(mRm.ctx, metalEff, 0.15, 0.4, 1, optsRm);
    assertCleanCanvas(mNorm);
    assertCleanCanvas(mStim);
    assertCleanCanvas(mRm);

    // Metal: 0 curves, 0 #FFF6DF fills, subtle PALETTE.elMetal inner edge stroke <= 0.32 (1 extra stroke vs reducedMotion)
    expect(mNorm.beziers).toBe(0);
    expect(mNorm.quadratics).toBe(0);
    expect(mNorm.arcs).toHaveLength(0);
    expect(
      mNorm.paints.filter((p) => (p.op === 'fill' || p.op === 'fillRect') && isWarmIvoryStyle(p.style)),
    ).toHaveLength(0);
    const metalSubtleEdges = mNorm.paints.filter(
      (p) =>
        p.op === 'stroke' &&
        isHexColorStyle(p.style, PALETTE.elMetal) &&
        p.effectiveAlpha > 0 &&
        p.effectiveAlpha <= 0.321,
    );
    expect(
      metalSubtleEdges.length,
      'drawMetalStrike with suppressCoreFlare=true must render subtle non-ivory elMetal inner edge (alpha <= 0.32)',
    ).toBeGreaterThanOrEqual(1);
    expect(
      mNorm.paints.filter((p) => p.op === 'stroke' && isHexColorStyle(p.style, PALETTE.elMetal)).length,
    ).toBe(
      mRm.paints.filter((p) => p.op === 'stroke' && isHexColorStyle(p.style, PALETTE.elMetal)).length + 1,
    );
    // Reduced stimulus attenuates the subtle edge stroke further
    const metalStimSubtle = mStim.paints.filter(
      (p) =>
        p.op === 'stroke' &&
        isHexColorStyle(p.style, PALETTE.elMetal) &&
        p.effectiveAlpha > 0 &&
        p.effectiveAlpha <= 0.24,
    );
    expect(metalStimSubtle.length).toBeGreaterThanOrEqual(1);
  });
});

describe('R8 Track B — calloutBudgetDirty Steady-Frame Optimization', () => {
  it('skips redundant enforceVisibleCalloutBudget() scans during steady update()+draw() frames and re-runs cleanly on threshold crossing & expiration', () => {
    const dir = new BattleVfxDirector({ calloutClarity: true, maxVisibleCallouts: 4 });
    const spy = vi.spyOn(getInternals(dir), 'enforceVisibleCalloutBudget');

    const targets = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { id: 'foe_3', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
      { id: 'ally_1', pos: BATTLE_STAGE_SLOTS.allyFront },
      { id: 'ally_2', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0] },
      { id: 'ally_3', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1] },
    ] as const;

    // Spawn 6 immediate callouts + 2 delayed callouts (delayMs=120)
    for (let i = 0; i < targets.length; i += 1) {
      dir.trigger(
        makeEvent({ id: `dirty_imm_${i}`, kind: 'hit', targetId: targets[i]!.id, value: 20 + i }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: targets[i]!.pos,
          element: 'water',
          delayMs: 0,
        },
      );
    }
    dir.trigger(
      makeEvent({ id: 'dirty_del_0', kind: 'crit', targetId: 'foe_1', value: 88 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 120,
      },
    );
    dir.trigger(
      makeEvent({ id: 'dirty_del_1', kind: 'shield_break', targetId: 'foe_2', value: null, label: '破盾' }),
      {
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        delayMs: 120,
      },
    );

    expect(dir.getVisibleCalloutCount()).toBeLessThanOrEqual(4);

    // Steady frames (t = 16ms..80ms): no callout crosses ageMs=0 (delayed are at -120ms) and none expires (720ms)
    spy.mockClear();
    for (let f = 0; f < 5; f += 1) {
      dir.update(0.016);
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      assertCleanCanvas(rec);
      expect(dir.getVisibleCalloutCount()).toBeLessThanOrEqual(4);
    }
    expect(
      spy.mock.calls.length,
      'Steady frames with no callout spawn/crossing/coalesce/expiry must make 0 enforceVisibleCalloutBudget() calls',
    ).toBe(0);

    // Cross delayMs=120ms threshold (currently at t=80ms -> advance 50ms to t=130ms)
    dir.update(0.05);
    expect(
      spy.mock.calls.length,
      'Crossing delayed callout visibility threshold (ageMs < 0 -> >= 0) must run enforceVisibleCalloutBudget() once',
    ).toBe(1);
    expect(dir.getVisibleCalloutCount()).toBeLessThanOrEqual(4);

    // Immediate draw() after update() on the crossing frame must NOT redundantly scan a second time
    const crossDrawRec = createRecorder();
    dir.draw(crossDrawRec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertCleanCanvas(crossDrawRec);
    expect(spy.mock.calls.length).toBe(1);

    // Advance past expiration (t = 130ms + 800ms = 930ms) -> budget scan runs on expiry, then 0 on subsequent steady frames
    spy.mockClear();
    dir.update(0.8);
    expect(spy.mock.calls.length).toBe(1);
    expect(dir.getVisibleCalloutCount()).toBe(0);

    spy.mockClear();
    for (let f = 0; f < 4; f += 1) {
      dir.update(0.016);
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      assertCleanCanvas(rec);
    }
    expect(spy.mock.calls.length).toBe(0);

    // Verify beginTurnStep() marks calloutBudgetDirty and triggers budget enforcement cleanly on next draw/update
    for (let i = 0; i < 4; i += 1) {
      dir.trigger(
        makeEvent({ id: `turn_step_imm_${i}`, kind: 'hit', targetId: targets[i]!.id, value: 30 + i }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: targets[i]!.pos,
          element: 'metal',
          delayMs: 0,
        },
      );
    }
    dir.trigger(
      makeEvent({ id: 'turn_step_del', kind: 'crit', targetId: 'foe_3', value: 77 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        element: 'fire',
        delayMs: 120,
      },
    );
    spy.mockClear();
    dir.update(0.016);
    expect(spy.mock.calls.length).toBe(0);

    dir.beginTurnStep();
    const afterTurnStepRec = createRecorder();
    dir.draw(afterTurnStepRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(afterTurnStepRec);
    expect(
      spy.mock.calls.length,
      'beginTurnStep() must mark calloutBudgetDirty and enforce budget on next overlay draw',
    ).toBe(1);
    expect(dir.getVisibleCalloutCount()).toBeLessThanOrEqual(4);

    // Immediate subsequent steady draw/update (before fast-faded callouts expire) must NOT re-scan redundantly
    const steadyAfterTurnRec = createRecorder();
    dir.draw(steadyAfterTurnRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(steadyAfterTurnRec);
    dir.update(0.016);
    expect(spy.mock.calls.length).toBe(1);

    // Spawning fresh turn callouts after beginTurnStep() keeps budget <= 4 cleanly (fast-faded priority-0 prior-turn callouts yield)
    for (let i = 0; i < 4; i += 1) {
      dir.trigger(
        makeEvent({ id: `new_turn_imm_${i}`, kind: 'hit', targetId: targets[i]!.id, value: 40 + i }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: targets[i]!.pos,
          element: 'wood',
          delayMs: 0,
        },
      );
    }
    expect(dir.getVisibleCalloutCount()).toBeLessThanOrEqual(4);

    // Verify triggerLevelUp() enforces budget cleanly (initial spawn, active replacement, and delayed replacement)
    spy.mockClear();
    dir.triggerLevelUp(2, BATTLE_STAGE_SLOTS.allyFront, '气血+3 · 攻+1');
    expect(
      spy.mock.calls.length,
      'triggerLevelUp() must enforce callout budget when adding level-up banner & stats note',
    ).toBeGreaterThanOrEqual(1);
    expect(dir.getVisibleCalloutCount()).toBeLessThanOrEqual(4);
    expect(getInternals(dir).callouts.some((c) => c.text.includes('Lv.2'))).toBe(true);

    spy.mockClear();
    for (let f = 0; f < 3; f += 1) {
      dir.update(0.016);
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      assertCleanCanvas(rec);
    }
    expect(
      spy.mock.calls.length,
      'Steady frames after triggerLevelUp() must make 0 redundant budget scans',
    ).toBe(0);

    // Repeated triggerLevelUp() replaces prior level-up callouts and re-enforces budget cleanly
    spy.mockClear();
    dir.triggerLevelUp(3, BATTLE_STAGE_SLOTS.allyFront, '气血+4 · 攻+2');
    expect(
      spy.mock.calls.length,
      'Replacing active level-up callouts via triggerLevelUp() must enforce budget cleanly',
    ).toBeGreaterThanOrEqual(1);
    expect(dir.getVisibleCalloutCount()).toBeLessThanOrEqual(4);
    expect(getInternals(dir).callouts.some((c) => c.text.includes('Lv.2'))).toBe(false);
    expect(getInternals(dir).callouts.some((c) => c.text.includes('Lv.3'))).toBe(true);

    // Delayed triggerLevelUp() compacts prior Lv.3, stays 0 scans on steady frames, then enforces once on delay crossing
    spy.mockClear();
    dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '', 120);
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(getInternals(dir).callouts.some((c) => c.text.includes('Lv.3'))).toBe(false);
    expect(dir.getVisibleCalloutCount()).toBeLessThanOrEqual(4);

    spy.mockClear();
    for (let f = 0; f < 4; f += 1) {
      dir.update(0.016);
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      assertCleanCanvas(rec);
    }
    expect(spy.mock.calls.length).toBe(0);

    // Cross the 120ms delay threshold (64ms -> 134ms) -> runs exactly once
    dir.update(0.07);
    expect(spy.mock.calls.length).toBe(1);
    expect(dir.getVisibleCalloutCount()).toBeLessThanOrEqual(4);
    expect(getInternals(dir).callouts.some((c) => c.text.includes('Lv.4'))).toBe(true);
  });
});

describe('R8 Track B — 3v3 Extreme Concurrent Multi-Effect Stress Guard', () => {
  it('enforces hard caps (particles<=80, stageEffects<=24), priority-3/4 survival, <3Hz flash refractory, calloutClarity<=4, clean drain, and 0 NaN across 60 frames (1s)', () => {
    const dir = new BattleVfxDirector({ calloutClarity: true, maxVisibleCallouts: 4 });
    const internal = getInternals(dir);

    const allies = [
      { id: 'ally_1', pos: BATTLE_STAGE_SLOTS.allyFront },
      { id: 'ally_2', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0] },
      { id: 'ally_3', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1] },
    ] as const;
    const foes = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { id: 'foe_3', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    ] as const;
    const allUnits = [...allies, ...foes] as const;

    // 1. echo_toll: 3-target x 2-hit AoE at 0ms / 45ms
    for (let hitIdx = 0; hitIdx < 2; hitIdx += 1) {
      const delayMs = hitIdx === 0 ? 0 : 45;
      for (let tIdx = 0; tIdx < foes.length; tIdx += 1) {
        const foe = foes[tIdx]!;
        dir.trigger(
          makeEvent({
            id: `stress_echo_toll_h${hitIdx}_t${tIdx}`,
            kind: hitIdx === 0 && tIdx === 0 ? 'crit' : 'hit',
            sourceId: 'ally_1',
            targetId: foe.id,
            value: 34 + hitIdx * 12 + tIdx * 3,
            effectiveness: tIdx === 1 ? 'advantage' : 'neutral',
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: foe.pos,
            element: 'earth',
            skillTier: 'heavy',
            isAoe: true,
            aoeTargetIndex: tIdx,
            aoeTargetCount: 3,
            aoeSpanPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
            multiHitIndex: hitIdx,
            multiHitTotal: 2,
            delayMs,
            ...(hitIdx === 0 && tIdx === 2 ? { shieldAbsorbed: 18 } : {}),
          },
        );
      }
    }

    // 2. 2x shield_break (priority 4 frost_ring)
    dir.trigger(
      makeEvent({ id: 'stress_sb_0', kind: 'shield_break', sourceId: 'ally_1', targetId: 'foe_1', value: null, label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    dir.trigger(
      makeEvent({ id: 'stress_sb_1', kind: 'shield_break', sourceId: 'ally_1', targetId: 'foe_2', value: null, label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], delayMs: 45 },
    );

    // 3. unit_fainted -> defeat_ring (priority 4)
    dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 45, { element: 'fire' });

    // 4. bind_attempt -> bind ring (priority 4) on foe_3
    dir.trigger(
      makeEvent({ id: 'stress_bind_foe3', kind: 'bind_attempt', sourceId: 'ally_2', targetId: 'foe_3', value: 72 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1], bindChancePct: 72, delayMs: 0 },
    );

    // 5. External flash at t = 200ms (e.g., boss phase unleash)
    dir.recordExternalFlash(200);

    // 6. 16 simultaneous/staggered callouts across all 6 units + extra low-priority hits trying to flood MAX_STAGE_EFFECTS
    for (let i = 0; i < 16; i += 1) {
      const unit = allUnits[i % allUnits.length]!;
      const kinds: readonly BattleEventKind[] = [
        'weakness_add',
        'corrode_tick',
        'echo_discharge',
        'ember_recoil',
        'heal',
        'hit',
      ];
      const kind = kinds[i % kinds.length]!;
      dir.trigger(
        makeEvent({
          id: `stress_callout_${i}`,
          kind,
          sourceId: allies[i % allies.length]!.id,
          targetId: unit.id,
          value: 10 + i * 2,
          label: kind === 'weakness_add' ? '印+1' : '',
        }),
        {
          sourcePos: allies[i % allies.length]!.pos,
          targetPos: unit.pos,
          element: ALL_ELEMENTS[i % ALL_ELEMENTS.length]!,
          skillTier: 'light',
          delayMs: i < 8 ? 0 : 120,
        },
      );
    }

    // Immediate post-burst checks before stepping
    expect(dir.getActiveParticleCount()).toBeLessThanOrEqual(80);
    expect(internal.stageEffects.length).toBeLessThanOrEqual(24);
    expect(dir.getVisibleCalloutCount()).toBeLessThanOrEqual(4);

    // Priority-3 (shield_absorb) and priority-4 (2x frost_ring from shield_break, defeat_ring, bind_attempt) MUST all survive the flood!
    expect(
      internal.stageEffects.filter((e) => e.kind === 'shield_absorb' && e.targetId === 'foe_3').length,
    ).toBe(1);
    expect(internal.stageEffects.filter((e) => e.kind === 'frost_ring').length).toBe(2);
    expect(internal.stageEffects.filter((e) => e.kind === 'defeat_ring').length).toBe(1);
    expect(internal.stageEffects.filter((e) => e.kind === 'bind_attempt').length).toBe(1);

    // Track distinct director-emitted flash beat timestamps to assert <3Hz refractory window (no two distinct beats in (30ms, 334ms))
    // and strict suppression inside the 334ms refractory band around the external flash at t=200ms.
    const directorFlashBeatsMs: number[] = [];
    const seenFlashObjects = new WeakSet<object>();
    const prevUnitHitFlashing = new Map<string, boolean>();
    let elapsedMs = 0;
    const frameDtSec = 1 / 60; // ~16.67ms
    const frameDtMs = frameDtSec * 1000;

    // Step 60 simulated 16.7ms frames (1 full second)
    for (let frame = 0; frame < 60; frame += 1) {
      // Inject another mid-combat wave at frame 15 (250ms, inside external flash 200ms+334ms refractory)
      if (frame === 15) {
        expect(dir.wouldExceedFlashRateAt(0)).toBe(true);
        dir.trigger(
          makeEvent({ id: 'stress_mid_hit_refractory', kind: 'crit', sourceId: 'ally_3', targetId: 'foe_2', value: 66 }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
            targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
            element: 'metal',
            skillTier: 'heavy',
          },
        );
      }
      // At frame 27 (~450ms), still inside external flash 200ms + 334ms = 534ms refractory window
      if (frame === 27) {
        expect(dir.wouldExceedFlashRateAt(0)).toBe(true);
      }
      // At frame 34 (~567ms > 534ms), refractory window has cleared -> a new flash is allowed again
      if (frame === 34) {
        expect(dir.wouldExceedFlashRateAt(0)).toBe(false);
        dir.trigger(
          makeEvent({ id: 'stress_post_refractory_crit', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_3', value: 72 }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
            targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
            element: 'water',
            skillTier: 'heavy',
          },
        );
      }

      // Record any newly visible impact_flash or UnitHitFlash activation
      for (const fx of internal.stageEffects) {
        if (fx.kind === 'impact_flash' && fx.ageMs >= 0 && !seenFlashObjects.has(fx)) {
          seenFlashObjects.add(fx);
          directorFlashBeatsMs.push(elapsedMs);
        }
      }
      for (const u of allUnits) {
        const xf = dir.getUnitTransform(u.id);
        const isFlashing = xf.hitFlash > 0;
        const wasFlashing = prevUnitHitFlashing.get(u.id) === true;
        if (isFlashing && !wasFlashing) {
          directorFlashBeatsMs.push(elapsedMs);
        }
        prevUnitHitFlashing.set(u.id, isFlashing);
      }

      expect(dir.getActiveParticleCount(), `Frame ${frame}: particles <= 80`).toBeLessThanOrEqual(80);
      expect(internal.stageEffects.length, `Frame ${frame}: stageEffects <= 24`).toBeLessThanOrEqual(24);
      expect(dir.getVisibleCalloutCount(), `Frame ${frame}: visible callouts <= 4`).toBeLessThanOrEqual(4);

      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec);

      dir.update(frameDtSec);
      elapsedMs += frameDtMs;
    }

    // Verify <3Hz flash refractory window across ALL director-emitted flash beats:
    // 1. No two distinct director beats violate 334ms refractory;
    // 2. Zero director flashes occur inside the (30ms, 534ms) refractory shadow cast by Beat 0 (0ms) + external flash (200ms).
    const sortedBeats = [...directorFlashBeatsMs].sort((a, b) => a - b);
    const distinctBeatAnchors: number[] = [];
    for (const t of sortedBeats) {
      const lastAnchor = distinctBeatAnchors.at(-1);
      if (lastAnchor === undefined || t - lastAnchor > 30.01) {
        distinctBeatAnchors.push(t);
      }
    }
    expect(distinctBeatAnchors.length, 'Expected initial beat (~0ms) and post-refractory beat (~567ms)').toBeGreaterThanOrEqual(2);
    for (let i = 1; i < distinctBeatAnchors.length; i += 1) {
      const gap = distinctBeatAnchors[i]! - distinctBeatAnchors[i - 1]!;
      expect(
        gap,
        `Distinct flash beats at ${distinctBeatAnchors[i - 1]!.toFixed(1)}ms and ${distinctBeatAnchors[i]!.toFixed(1)}ms violated 334ms refractory`,
      ).toBeGreaterThanOrEqual(333);
    }
    for (const t of distinctBeatAnchors) {
      if (t > 30.01) {
        expect(
          Math.abs(t - 200),
          `Post-beat-0 flash at ${t.toFixed(1)}ms must respect 334ms refractory from external flash at 200ms`,
        ).toBeGreaterThanOrEqual(333);
      }
    }

    // Drain all remaining active timers cleanly past expiry
    for (let i = 0; i < 120; i += 1) {
      dir.update(frameDtSec);
    }
    expect(dir.getActiveParticleCount()).toBe(0);
    expect(internal.stageEffects.length).toBe(0);
    expect(internal.callouts.length).toBe(0);
    expect(dir.getActiveEffectCount()).toBe(0);
    expect(dir.isActive()).toBe(false);

    // Trigger another burst and verify clear() resets every pool immediately
    dir.trigger(
      makeEvent({ id: 'stress_post_clear', kind: 'shield_break', targetId: 'foe_3', value: null, label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    );
    expect(dir.isActive()).toBe(true);
    dir.clear(true);
    expect(dir.getActiveParticleCount()).toBe(0);
    expect(internal.stageEffects.length).toBe(0);
    expect(internal.callouts.length).toBe(0);
    expect(dir.getActiveEffectCount()).toBe(0);
    expect(dir.isActive()).toBe(false);
  });

  it('never evicts priority-3 (shield_absorb) or priority-4 (shield_break frost_ring, defeat_ring, bind_attempt) effects when flooded by priority 0-2 effects', () => {
    const dir = new BattleVfxDirector({ calloutClarity: true });
    const internal = getInternals(dir);

    // Seed priority-3 (shield_absorb) and priority-4 (frost_ring, defeat_ring, bind_attempt) effects first
    dir.trigger(
      makeEvent({
        id: 'prio_shield_absorb',
        kind: 'hit',
        sourceId: 'foe_1',
        targetId: 'ally_1',
        value: 0,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'water',
        skillTier: 'light',
        shieldAbsorbed: 24,
      },
    );
    dir.trigger(
      makeEvent({ id: 'prio_sb', kind: 'shield_break', targetId: 'foe_1', value: null, label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    dir.triggerUnitDefeat('foe_2', BATTLE_STAGE_SLOTS.foeBackSlots[0], 0, { element: 'water' });
    dir.trigger(
      makeEvent({ id: 'prio_bind', kind: 'bind_attempt', targetId: 'foe_3', value: 80 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1], bindChancePct: 80 },
    );

    // Flood with 32 staggered priority 0-2 effects across distinct targets/delays so stageEffects saturates MAX_STAGE_EFFECTS (24)
    for (let i = 0; i < 32; i += 1) {
      dir.trigger(
        makeEvent({
          id: `prio_flood_miss_${i}`,
          kind: 'miss',
          sourceId: 'ally_1',
          targetId: `foe_dummy_${i}`,
          value: null,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: { x: 700 + (i % 8) * 55, y: 240 + Math.floor(i / 8) * 40 },
          delayMs: (i % 6) * 60,
        },
      );
      dir.trigger(
        makeEvent({
          id: `prio_flood_weak_${i}`,
          kind: 'weakness_add',
          sourceId: 'ally_1',
          targetId: `foe_dummy_${i}`,
          value: 1,
          label: '印+1',
        }),
        {
          targetPos: { x: 700 + (i % 8) * 55, y: 240 + Math.floor(i / 8) * 40 },
          delayMs: (i % 6) * 60,
        },
      );
    }

    expect(internal.stageEffects.length).toBe(24);
    expect(
      internal.stageEffects.some((e) => e.kind === 'shield_absorb' && e.targetId === 'ally_1'),
      'priority-3 shield_absorb must NEVER be evicted by priority 0-2 effects',
    ).toBe(true);
    expect(
      internal.stageEffects.some((e) => e.kind === 'frost_ring' && e.targetId === 'foe_1'),
      'priority-4 shield_break frost_ring must NEVER be evicted by priority 0-2 effects',
    ).toBe(true);
    expect(
      internal.stageEffects.some((e) => e.kind === 'defeat_ring' && e.targetId === 'foe_2'),
      'priority-4 defeat_ring must NEVER be evicted by priority 0-2 effects',
    ).toBe(true);
    expect(
      internal.stageEffects.some((e) => e.kind === 'bind_attempt' && e.targetId === 'foe_3'),
      'priority-4 bind_attempt ring must NEVER be evicted by priority 0-2 effects',
    ).toBe(true);
  });
});
