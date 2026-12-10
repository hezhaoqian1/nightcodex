import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { ElementId } from '../src/render/palette';
import {
  BattleVfxDirector,
  VFX_TIMING_MS,
  type UnitVfxTransform,
  type VfxTriggerContext,
} from '../src/render/vfx';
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

interface RecordedFillRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: PaintStyle;
  readonly globalAlpha: number;
}

interface RecordedFill {
  readonly fillStyle: PaintStyle;
  readonly globalAlpha: number;
  readonly lastRect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null;
}

interface RecordedText {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth: number | undefined;
  readonly font: string;
  readonly fillStyle: PaintStyle;
  readonly strokeStyle: PaintStyle;
  readonly globalAlpha: number;
  readonly lineWidth: number;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface CanvasStateFrame {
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

interface RecordedCanvas2D {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly fonts: string[];
  readonly texts: RecordedText[];
  readonly fillRects: RecordedFillRect[];
  readonly fills: RecordedFill[];
  readonly arcs: RecordedArc[];
  readonly translates: Point2D[];
  readonly scales: Point2D[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

const IDENTITY_TRANSFORM: UnitVfxTransform = {
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
  hitFlash: 0,
  alpha: 1,
};

const ALL_EVENT_KINDS: readonly BattleEventKind[] = [
  'hit',
  'crit',
  'miss',
  'shield_break',
  'weakness_add',
  'corrode_tick',
  'echo_discharge',
  'ember_recoil',
  'heal',
  'bind_attempt',
  'bind_success',
  'bind_fail_rage',
  'swap',
  'boss_intro',
];

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

function describeStyle(style: PaintStyle): string {
  if (typeof style === 'string') {
    return style;
  }
  const stops = style.stops.map((s) => `${s.offset}:${s.color}`).join(',');
  return `${style.kind}Grad(${stops})`;
}

function isPureWhiteStyle(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((stop) => isPureWhiteStyle(stop.color));
  }
  const compact = style.trim().toLowerCase().replace(/\s+/g, '');
  if (
    compact === '#fff' ||
    compact === '#ffff' ||
    compact === '#ffffff' ||
    compact === 'white' ||
    compact === 'rgb(255,255,255)' ||
    compact.startsWith('rgba(255,255,255,') ||
    compact === 'hsl(0,0%,100%)' ||
    compact.startsWith('hsla(0,0%,100%,')
  ) {
    return true;
  }
  if (/^#ffffff[0-9a-f]{2}$/.test(compact)) {
    return true;
  }
  const spaced = style.trim().toLowerCase().replace(/\s+/g, ' ');
  if (/^rgba?\(255 255 255(?: \/ [^)]+)?\)$/.test(spaced)) {
    return true;
  }
  return false;
}

function parseFontPx(font: string): number | null {
  const match = /(?:^|\s)(-?\d+(?:\.\d+)?)px(?:\s|\/|$)/i.exec(font);
  if (!match || match[1] === undefined) {
    return null;
  }
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function createRecordingCanvas2D(): RecordedCanvas2D {
  const ops: string[] = [];
  const fonts: string[] = [];
  const texts: RecordedText[] = [];
  const fillRects: RecordedFillRect[] = [];
  const fills: RecordedFill[] = [];
  const arcs: RecordedArc[] = [];
  const translates: Point2D[] = [];
  const scales: Point2D[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let lastPathRect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null =
    null;

  let currentState: CanvasStateFrame = {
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
  const stateStack: CanvasStateFrame[] = [];

  const checkFinite = (label: string, values: readonly number[]): void => {
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const makeGrad = (kind: 'linear' | 'radial', coords: readonly number[]): MockGradient => {
    checkFinite(`${kind}Gradient`, coords);
    if (kind === 'radial') {
      const r0 = coords[2] ?? 0;
      const r1 = coords[5] ?? 0;
      if (r0 < 0 || r1 < 0) {
        domainViolations.push(`radialGradient negative radius r0=${r0}, r1=${r1}`);
      }
    }
    const stops: RecordedGradientStop[] = [];
    ops.push(`${kind}Gradient(${coords.join(',')})`);
    return {
      kind,
      stops,
      addColorStop(offset: number, color: string): void {
        checkFinite('addColorStop', [offset]);
        if (offset < 0 || offset > 1) {
          domainViolations.push(`addColorStop offset out of [0,1]: ${offset}`);
        }
        stops.push({ offset, color });
        ops.push(`addColorStop(${offset},${color})`);
      },
    };
  };

  const mock = {
    get fillStyle(): PaintStyle {
      return currentState.fillStyle;
    },
    set fillStyle(value: PaintStyle) {
      currentState.fillStyle = value;
    },
    get strokeStyle(): PaintStyle {
      return currentState.strokeStyle;
    },
    set strokeStyle(value: PaintStyle) {
      currentState.strokeStyle = value;
    },
    get font(): string {
      return currentState.font;
    },
    set font(value: string) {
      currentState.font = value;
      fonts.push(value);
      ops.push(`font(${value})`);
    },
    get globalAlpha(): number {
      return currentState.globalAlpha;
    },
    set globalAlpha(value: number) {
      checkFinite('globalAlpha', [value]);
      if (value < 0 || value > 1) {
        domainViolations.push(`globalAlpha out of [0,1]: ${value}`);
      }
      currentState.globalAlpha = value;
      ops.push(`globalAlpha(${value})`);
    },
    get globalCompositeOperation(): string {
      return currentState.globalCompositeOperation;
    },
    set globalCompositeOperation(value: string) {
      currentState.globalCompositeOperation = value;
      ops.push(`globalCompositeOperation(${value})`);
    },
    get lineWidth(): number {
      return currentState.lineWidth;
    },
    set lineWidth(value: number) {
      checkFinite('lineWidth', [value]);
      if (value <= 0) {
        domainViolations.push(`lineWidth non-positive: ${value}`);
      }
      currentState.lineWidth = value;
    },
    get lineCap(): string {
      return currentState.lineCap;
    },
    set lineCap(value: string) {
      currentState.lineCap = value;
    },
    get lineJoin(): string {
      return currentState.lineJoin;
    },
    set lineJoin(value: string) {
      currentState.lineJoin = value;
    },
    get miterLimit(): number {
      return currentState.miterLimit;
    },
    set miterLimit(value: number) {
      checkFinite('miterLimit', [value]);
      if (value <= 0) {
        domainViolations.push(`miterLimit non-positive: ${value}`);
      }
      currentState.miterLimit = value;
    },
    get textAlign(): string {
      return currentState.textAlign;
    },
    set textAlign(value: string) {
      currentState.textAlign = value;
    },
    get textBaseline(): string {
      return currentState.textBaseline;
    },
    set textBaseline(value: string) {
      currentState.textBaseline = value;
    },
    save(): void {
      depth += 1;
      stateStack.push({ ...currentState });
      ops.push('save');
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) {
        minDepth = depth;
      }
      const prev = stateStack.pop();
      if (prev !== undefined) {
        currentState = prev;
      }
      ops.push('restore');
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      translates.push({ x, y });
      ops.push(`translate(${x},${y})`);
    },
    scale(x: number, y: number): void {
      checkFinite('scale', [x, y]);
      scales.push({ x, y });
      ops.push(`scale(${x},${y})`);
    },
    rotate(a: number): void {
      checkFinite('rotate', [a]);
      ops.push(`rotate(${a})`);
    },
    beginPath(): void {
      lastPathRect = null;
      ops.push('beginPath');
    },
    closePath(): void {
      ops.push('closePath');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      ops.push(`moveTo(${x},${y})`);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      ops.push(`lineTo(${x},${y})`);
    },
    arc(
      x: number,
      y: number,
      radius: number,
      startAngle: number,
      endAngle: number,
      counterclockwise?: boolean,
    ): void {
      checkFinite('arc', [x, y, radius, startAngle, endAngle]);
      if (radius < 0) {
        domainViolations.push(`arc negative radius: ${radius}`);
      }
      arcs.push({ x, y, radius, startAngle, endAngle });
      ops.push(`arc(${x},${y},${radius},${startAngle},${endAngle},${counterclockwise === true})`);
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rotation: number,
      startAngle: number,
      endAngle: number,
      counterclockwise?: boolean,
    ): void {
      checkFinite('ellipse', [x, y, rx, ry, rotation, startAngle, endAngle]);
      if (rx < 0 || ry < 0) {
        domainViolations.push(`ellipse negative radius rx=${rx}, ry=${ry}`);
      }
      ops.push(
        `ellipse(${x},${y},${rx},${ry},${rotation},${startAngle},${endAngle},${counterclockwise === true})`,
      );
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
      ops.push(`bezierCurveTo(${cp1x},${cp1y},${cp2x},${cp2y},${x},${y})`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      ops.push(`quadraticCurveTo(${cpx},${cpy},${x},${y})`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      lastPathRect = { x, y, w, h };
      ops.push(`rect(${x},${y},${w},${h})`);
    },
    clip(): void {
      ops.push('clip');
    },
    stroke(): void {
      ops.push(
        `stroke(${describeStyle(currentState.strokeStyle)},${currentState.lineWidth},${currentState.lineCap},${currentState.lineJoin},${currentState.miterLimit})`,
      );
    },
    fill(fillRule?: CanvasFillRule): void {
      fills.push({
        fillStyle: currentState.fillStyle,
        globalAlpha: currentState.globalAlpha,
        lastRect: lastPathRect,
      });
      ops.push(`fill(${describeStyle(currentState.fillStyle)},${fillRule ?? 'nonzero'})`);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      ops.push(
        `strokeRect(${x},${y},${w},${h},${describeStyle(currentState.strokeStyle)},${currentState.lineWidth})`,
      );
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      fillRects.push({
        x,
        y,
        w,
        h,
        fillStyle: currentState.fillStyle,
        globalAlpha: currentState.globalAlpha,
      });
      ops.push(`fillRect(${x},${y},${w},${h},${describeStyle(currentState.fillStyle)})`);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
      ops.push(`clearRect(${x},${y},${w},${h})`);
    },
    setLineDash(segments: readonly number[]): void {
      checkFinite('setLineDash', segments);
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        if (seg !== undefined && seg < 0) {
          domainViolations.push(`setLineDash negative segment: ${seg}`);
        }
      }
      ops.push(`setLineDash(${segments.join(',')})`);
    },
    measureText(text: string): { readonly width: number } {
      const px = parseFontPx(currentState.font) ?? VIEWPORT.minFontPx;
      return { width: text.length * px * 0.65 };
    },
    fillText(text: string, x: number, y: number, maxWidth?: number): void {
      checkFinite('fillText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      fonts.push(currentState.font);
      texts.push({
        op: 'fillText',
        text,
        x,
        y,
        maxWidth,
        font: currentState.font,
        fillStyle: currentState.fillStyle,
        strokeStyle: currentState.strokeStyle,
        globalAlpha: currentState.globalAlpha,
        lineWidth: currentState.lineWidth,
      });
      ops.push(
        `fillText(${text},${x},${y},${maxWidth ?? ''},${currentState.font},${currentState.textAlign},${currentState.textBaseline},${describeStyle(currentState.fillStyle)})`,
      );
    },
    strokeText(text: string, x: number, y: number, maxWidth?: number): void {
      checkFinite('strokeText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      fonts.push(currentState.font);
      texts.push({
        op: 'strokeText',
        text,
        x,
        y,
        maxWidth,
        font: currentState.font,
        fillStyle: currentState.fillStyle,
        strokeStyle: currentState.strokeStyle,
        globalAlpha: currentState.globalAlpha,
        lineWidth: currentState.lineWidth,
      });
      ops.push(
        `strokeText(${text},${x},${y},${maxWidth ?? ''},${currentState.font},${currentState.textAlign},${currentState.textBaseline},${describeStyle(currentState.strokeStyle)})`,
      );
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): MockGradient {
      return makeGrad('linear', [x0, y0, x1, y1]);
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): MockGradient {
      return makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
    },
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  };

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    ops,
    fonts,
    texts,
    fillRects,
    fills,
    arcs,
    translates,
    scales,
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
    value: overrides.value !== undefined ? overrides.value : 42,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : null,
    label: overrides.label !== undefined ? overrides.label : overrides.kind,
  };
}

function assertFrameInvariants(
  rec: RecordedCanvas2D,
  width: number,
  height: number,
): void {
  expect(rec.saveDepth()).toBe(0);
  expect(rec.minSaveDepth()).toBe(0);
  expect(rec.nonFiniteCalls).toEqual([]);
  expect(rec.domainViolations).toEqual([]);

  for (const font of rec.fonts) {
    const px = parseFontPx(font);
    expect(px, `Unparseable canvas font: ${font}`).not.toBeNull();
    expect(px ?? 0, `Canvas font below 12px redline: ${font}`).toBeGreaterThanOrEqual(
      VIEWPORT.minFontPx,
    );
  }

  for (const rect of rec.fillRects) {
    const coversCanvas = Math.abs(rect.w) >= width * 0.9 && Math.abs(rect.h) >= height * 0.9;
    const isWhite = isPureWhiteStyle(rect.fillStyle);
    expect(coversCanvas && isWhite, 'Forbidden full-screen pure white flash detected').toBe(false);
    expect(isWhite, `Forbidden pure white fillRect detected: ${describeStyle(rect.fillStyle)}`).toBe(
      false,
    );
  }

  for (const fill of rec.fills) {
    const isWhite = isPureWhiteStyle(fill.fillStyle);
    const coversCanvas =
      fill.lastRect !== null &&
      Math.abs(fill.lastRect.w) >= width * 0.9 &&
      Math.abs(fill.lastRect.h) >= height * 0.9;
    expect(coversCanvas && isWhite, 'Forbidden full-screen pure white path fill detected').toBe(
      false,
    );
    expect(isWhite, `Forbidden pure white fill() detected: ${describeStyle(fill.fillStyle)}`).toBe(
      false,
    );
  }
}

describe('BattleVfxDirector — All 11 BattleEventKinds & rendering invariants', () => {
  it('steps and draws every BattleEventKind with balanced save/restore, >=12px fonts, zero white flashes, zero NaN, and full expiry', () => {
    const scenarios: readonly {
      readonly name: string;
      readonly event: BattleEventView;
      readonly ctx?: VfxTriggerContext;
      readonly expectedText: string | null;
    }[] = [
      {
        name: 'hit (neutral)',
        event: makeEvent({ id: 'ev_hit_neutral', kind: 'hit', value: 36, effectiveness: 'neutral' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
        expectedText: '36',
      },
      {
        name: 'hit (advantage)',
        event: makeEvent({ id: 'ev_hit_adv', kind: 'hit', value: 58, effectiveness: 'advantage' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'wood' },
        expectedText: '58 克▲',
      },
      {
        name: 'hit (disadvantage)',
        event: makeEvent({ id: 'ev_hit_disadv', kind: 'hit', value: 19, effectiveness: 'disadvantage' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
        expectedText: '19 阻▼',
      },
      {
        name: 'crit',
        event: makeEvent({ id: 'ev_crit', kind: 'crit', value: 94, effectiveness: 'advantage' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
        expectedText: '94 暴击 克▲',
      },
      {
        name: 'miss',
        event: makeEvent({ id: 'ev_miss', kind: 'miss', value: null }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
        expectedText: '闪避',
      },
      {
        name: 'shield_break',
        event: makeEvent({ id: 'ev_break', kind: 'shield_break', value: null }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.foeFront },
        expectedText: '破盾',
      },
      {
        name: 'weakness_add',
        event: makeEvent({ id: 'ev_weak', kind: 'weakness_add', value: 2 }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.foeFront },
        expectedText: '弱+2',
      },
      {
        name: 'heal',
        event: makeEvent({ id: 'ev_heal', kind: 'heal', targetId: 'ally_1', value: 30 }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.allyFront },
        expectedText: '+30',
      },
      {
        name: 'corrode_tick',
        event: makeEvent({
          id: 'ev_corrode_tick',
          kind: 'corrode_tick',
          sourceId: null,
          targetId: 'foe_1',
          value: 9,
          label: '蚀 -9',
        }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.foeFront },
        expectedText: '蚀 -9',
      },
      {
        name: 'echo_discharge',
        event: makeEvent({
          id: 'ev_echo_discharge',
          kind: 'echo_discharge',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 14,
          label: '回声 14',
        }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
        expectedText: '回声 14',
      },
      {
        name: 'ember_recoil',
        event: makeEvent({
          id: 'ev_ember_recoil',
          kind: 'ember_recoil',
          sourceId: 'ally_1',
          targetId: 'ally_1',
          value: 8,
          label: '燃血 -8',
        }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.allyFront },
        expectedText: '燃血 -8',
      },
      {
        name: 'bind_attempt',
        event: makeEvent({ id: 'ev_bind_try', kind: 'bind_attempt', value: 68 }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 68 },
        expectedText: null,
      },
      {
        name: 'bind_success',
        event: makeEvent({ id: 'ev_bind_ok', kind: 'bind_success', value: 74 }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: { x: 1060, y: 24 } },
        expectedText: '结契成功 · 入谱',
      },
      {
        name: 'bind_fail_rage',
        event: makeEvent({ id: 'ev_bind_fail', kind: 'bind_fail_rage', value: 35 }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.foeFront },
        expectedText: '结契失败 · 激怒',
      },
      {
        name: 'swap',
        event: makeEvent({ id: 'ev_swap', kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2', value: 1 }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.allyBack },
        expectedText: '换阵',
      },
      {
        name: 'boss_intro',
        event: makeEvent({
          id: 'ev_boss',
          kind: 'boss_intro',
          sourceId: null,
          targetId: null,
          value: 3,
          label: '第 3 层 · 镇碑兽尊',
        }),
        expectedText: '第 3 层 · 镇碑兽尊',
      },
    ];

    // Confirm our scenario list exhaustively covers all 11 BattleEventKinds.
    const coveredKinds = new Set(scenarios.map((s) => s.event.kind));
    for (const kind of ALL_EVENT_KINDS) {
      expect(coveredKinds.has(kind), `Missing BattleEventKind coverage: ${kind}`).toBe(true);
    }

    for (const scenario of scenarios) {
      const director = new BattleVfxDirector();
      director.trigger(scenario.event, scenario.ctx);
      expect(director.getActiveEffectCount(), `${scenario.name} should spawn active effects`).toBeGreaterThan(0);

      let drewContent = false;
      let sawExpectedText = scenario.expectedText === null;
      let fontsChecked = 0;
      // Step 125 frames at 16ms (2000ms total > longest 1450ms boss_intro).
      for (let frame = 0; frame <= 125; frame++) {
        const rec = createRecordingCanvas2D();
        director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
        assertFrameInvariants(rec, VIEWPORT.width, VIEWPORT.height);
        fontsChecked += rec.fonts.length;
        if (rec.ops.length > 2) {
          drewContent = true;
        }
        if (
          scenario.expectedText !== null &&
          rec.texts.some((t) => t.text === scenario.expectedText)
        ) {
          sawExpectedText = true;
        }
        director.update(0.016);
      }

      expect(drewContent, `${scenario.name} never rendered visible draw ops`).toBe(true);
      expect(
        sawExpectedText,
        `${scenario.name} never rendered expected text "${scenario.expectedText ?? ''}"`,
      ).toBe(true);
      if (scenario.expectedText !== null) {
        expect(fontsChecked, `${scenario.name} must record verified fonts`).toBeGreaterThan(0);
      }
      expect(director.getActiveEffectCount(), `${scenario.name} effects did not expire`).toBe(0);
      expect(director.getActiveParticleCount(), `${scenario.name} particles did not expire`).toBe(0);
      expect(director.getHitstopRemainingMs(), `${scenario.name} hitstop did not expire`).toBe(0);
      expect(director.getCameraOffset()).toEqual({ x: 0, y: 0 });
    }

    // Mid-hitstop impact visibility: frozen crit + shield_break burst particles and normal-motion
    // callouts must render at crisp full contrast right during the 22ms impact freeze frame.
    const impactDir = new BattleVfxDirector();
    impactDir.trigger(
      makeEvent({
        id: 'ev_mid_hitstop_crit',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 84,
        effectiveness: 'advantage',
      }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
    );
    impactDir.trigger(
      makeEvent({
        id: 'ev_mid_hitstop_break',
        kind: 'shield_break',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: null,
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    impactDir.update(0.022);
    expect(impactDir.getHitstopRemainingMs()).toBeGreaterThan(50);
    const impactRec = createRecordingCanvas2D();
    impactDir.draw(impactRec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(impactRec, VIEWPORT.width, VIEWPORT.height);
    // All 34 burst particles (14 crit + 20 hex_shard) must draw visibly during hitstop (not skipped at alpha 0).
    expect(impactRec.fills.length).toBeGreaterThanOrEqual(34);
    expect(impactRec.texts.some((t) => t.text === '84 暴击 克▲')).toBe(true);
    expect(impactRec.texts.some((t) => t.text === '破盾')).toBe(true);

    // Verify all 11 BattleEventKinds also work cleanly when VfxTriggerContext is omitted.
    const defaultCtxDir = new BattleVfxDirector();
    for (const kind of ALL_EVENT_KINDS) {
      defaultCtxDir.trigger(makeEvent({ id: `ev_default_ctx_${kind}`, kind }));
    }
    for (let step = 0; step < 30; step++) {
      const rec = createRecordingCanvas2D();
      defaultCtxDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      assertFrameInvariants(rec, VIEWPORT.width, VIEWPORT.height);
      defaultCtxDir.update(0.06);
    }
    expect(defaultCtxDir.getActiveEffectCount()).toBe(0);
    expect(defaultCtxDir.getActiveParticleCount()).toBe(0);

    // Exercise all 5 WuXing element emblems inside crit callouts to verify zero NaN & balanced context.
    for (const element of ALL_ELEMENTS) {
      const director = new BattleVfxDirector();
      director.trigger(makeEvent({ id: `ev_el_${element}`, kind: 'crit', value: 77 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element,
      });
      director.update(0.08);
      const rec = createRecordingCanvas2D();
      director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      assertFrameInvariants(rec, VIEWPORT.width, VIEWPORT.height);
      expect(rec.texts.some((t) => t.text === '77 暴击')).toBe(true);
    }
  });

  it('guards degenerate update(dt), draw(width, height), tiny viewports, huge dt jumps, and non-finite/null inputs without exceptions or NaN', () => {
    const director = new BattleVfxDirector();

    // Degenerate updates on an idle director are safe no-ops.
    director.update(0);
    director.update(-1);
    director.update(Number.NaN);
    expect(director.getActiveEffectCount()).toBe(0);
    expect(director.getActiveParticleCount()).toBe(0);

    // Non-finite trigger positions & values fall back cleanly.
    director.trigger(
      makeEvent({
        id: 'ev_degenerate_ctx',
        kind: 'crit',
        value: Number.NaN,
      }),
      {
        sourcePos: { x: Number.NaN, y: Number.POSITIVE_INFINITY },
        targetPos: { x: Number.NEGATIVE_INFINITY, y: Number.NaN },
        codexButtonPos: { x: Number.NaN, y: Number.NaN },
        bindChancePct: Number.NaN,
      },
    );
    // Coincident sourcePos === targetPos must not divide by zero in normalizeDirection.
    director.trigger(
      makeEvent({ id: 'ev_coincident', kind: 'hit', value: null, label: '' }),
      { sourcePos: { x: 500, y: 300 }, targetPos: { x: 500, y: 300 } },
    );
    // Null numeric values fall back to readable labels without NaN.
    director.trigger(makeEvent({ id: 'ev_null_heal', kind: 'heal', value: null }));
    director.trigger(makeEvent({ id: 'ev_null_weak', kind: 'weakness_add', value: null }));
    director.trigger(makeEvent({ id: 'ev_deg_boss', kind: 'boss_intro', sourceId: null, targetId: null, label: '碑灵' }));

    const effectsBefore = director.getActiveEffectCount();
    const particlesBefore = director.getActiveParticleCount();
    const hitstopBefore = director.getHitstopRemainingMs();

    // Degenerate update steps must safely no-op without mutating or corrupting state.
    director.update(0);
    director.update(-1);
    director.update(Number.NaN);
    director.update(Number.POSITIVE_INFINITY);
    director.update(Number.NEGATIVE_INFINITY);

    expect(director.getActiveEffectCount()).toBe(effectsBefore);
    expect(director.getActiveParticleCount()).toBe(particlesBefore);
    expect(director.getHitstopRemainingMs()).toBe(hitstopBefore);
    expect(director.getUnitTransform('')).toEqual(IDENTITY_TRANSFORM);

    // Degenerate canvas dimensions must cleanly no-op with balanced saveDepth === 0.
    const degRec = createRecordingCanvas2D();
    director.draw(degRec.ctx, 0, 0);
    director.draw(degRec.ctx, -1280, 720);
    director.draw(degRec.ctx, 1280, -10);
    director.draw(degRec.ctx, Number.NaN, 720);
    director.draw(degRec.ctx, 1280, Number.POSITIVE_INFINITY);
    expect(degRec.ops).toEqual([]);
    expect(degRec.saveDepth()).toBe(0);
    expect(degRec.nonFiniteCalls).toEqual([]);

    // Valid draw + tiny viewport (10x10 where minX > maxX) must emit zero NaN or domain violations.
    director.update(0.45);
    const validRec = createRecordingCanvas2D();
    director.draw(validRec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(validRec, VIEWPORT.width, VIEWPORT.height);
    expect(validRec.texts.some((t) => t.text === '暴击')).toBe(true);
    expect(validRec.texts.some((t) => t.text === '命中')).toBe(true);
    expect(validRec.texts.some((t) => t.text === '+回复')).toBe(true);
    expect(validRec.texts.some((t) => t.text === '弱+1')).toBe(true);

    const tinyRec = createRecordingCanvas2D();
    director.draw(tinyRec.ctx, 10, 10);
    assertFrameInvariants(tinyRec, 10, 10);
    expect(tinyRec.ops.length).toBeGreaterThan(2);

    // Huge single-step delta (e.g. tab resume after 10s) expires everything cleanly with zero NaN.
    director.update(10);
    expect(director.getActiveEffectCount()).toBe(0);
    expect(director.getActiveParticleCount()).toBe(0);
    expect(director.getHitstopRemainingMs()).toBe(0);
    expect(director.getCameraOffset()).toEqual({ x: 0, y: 0 });
    expect(director.getUnitTransform('ally_1')).toEqual(IDENTITY_TRANSFORM);
    expect(director.getUnitTransform('foe_1')).toEqual(IDENTITY_TRANSFORM);
  });

  it('drives distinct unit kinematics and callouts for miss, heal, weakness_add, and swap', () => {
    // Miss: zero hitstop, zero camera shake, zero hitFlash, sidestep settles cleanly.
    const missDir = new BattleVfxDirector();
    missDir.trigger(makeEvent({ id: 'ev_miss_detail', kind: 'miss', targetId: 'foe_1', value: null }));
    expect(missDir.getHitstopRemainingMs()).toBe(0);
    expect(missDir.getCameraOffset()).toEqual({ x: 0, y: 0 });
    expect(missDir.getUnitTransform('foe_1').hitFlash).toBe(0);
    missDir.update(0.07);
    const missMid = missDir.getUnitTransform('foe_1');
    expect(Math.hypot(missMid.offsetX, missMid.offsetY)).toBeGreaterThan(0);
    const missRec = createRecordingCanvas2D();
    missDir.draw(missRec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(missRec, VIEWPORT.width, VIEWPORT.height);
    expect(missRec.texts.some((t) => t.text === '闪避')).toBe(true);
    missDir.update(0.1);
    expect(missDir.getUnitTransform('foe_1')).toEqual(IDENTITY_TRANSFORM);

    // Heal: upward lift transform, 9 particles, +N callout.
    const healDir = new BattleVfxDirector();
    healDir.trigger(makeEvent({ id: 'ev_heal_detail', kind: 'heal', targetId: 'ally_1', value: 28 }));
    expect(healDir.getActiveParticleCount()).toBe(9);
    healDir.update(0.15);
    const healMid = healDir.getUnitTransform('ally_1');
    expect(healMid.offsetY).toBeLessThan(0);
    expect(healMid.scaleY).toBeGreaterThan(1);
    const healRec = createRecordingCanvas2D();
    healDir.draw(healRec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(healRec, VIEWPORT.width, VIEWPORT.height);
    expect(healRec.texts.some((t) => t.text === '+28')).toBe(true);
    healDir.update(0.2);
    expect(healDir.getUnitTransform('ally_1')).toEqual(IDENTITY_TRANSFORM);

    // Weakness add: 6 particles, 弱+N callout.
    const weakDir = new BattleVfxDirector();
    weakDir.trigger(makeEvent({ id: 'ev_weak_detail', kind: 'weakness_add', targetId: 'foe_1', value: 2 }));
    expect(weakDir.getActiveParticleCount()).toBe(6);
    weakDir.update(0.1);
    const weakRec = createRecordingCanvas2D();
    weakDir.draw(weakRec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(weakRec, VIEWPORT.width, VIEWPORT.height);
    expect(weakRec.texts.some((t) => t.text === '弱+2')).toBe(true);

    // Swap: retreating source shrinks & arcs, entering target scales up from 0.78 -> 1, settles to identity.
    const swapDir = new BattleVfxDirector();
    swapDir.trigger(
      makeEvent({ id: 'ev_swap_detail', kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2', value: 1 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.allyBack },
    );
    expect(swapDir.getActiveParticleCount()).toBe(6);
    swapDir.update(0.075);
    const retreating = swapDir.getUnitTransform('ally_1');
    const entering = swapDir.getUnitTransform('ally_2');
    expect(retreating.scaleX).toBeLessThan(1);
    expect(retreating.alpha).toBeLessThan(1);
    expect(Math.hypot(retreating.offsetX, retreating.offsetY)).toBeGreaterThan(0);
    expect(entering.scaleX).toBeLessThan(1);
    expect(Math.hypot(entering.offsetX, entering.offsetY)).toBeGreaterThan(0);
    const swapRec = createRecordingCanvas2D();
    swapDir.draw(swapRec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(swapRec, VIEWPORT.width, VIEWPORT.height);
    expect(swapRec.texts.some((t) => t.text === '换阵')).toBe(true);
    swapDir.update(0.2);
    expect(swapDir.getUnitTransform('ally_1')).toEqual(IDENTITY_TRANSFORM);
    expect(swapDir.getUnitTransform('ally_2')).toEqual(IDENTITY_TRANSFORM);
  });

  it('de-overlaps stacked simultaneous callouts, clamps edge callouts inside viewport safePadding, and handles minimal Canvas2D contexts without optional methods', () => {
    // 1. Multiple simultaneous hits at the same position de-overlap cleanly without hitting foePrimaryPlate.
    const stackDir = new BattleVfxDirector();
    for (let i = 0; i < 3; i++) {
      stackDir.trigger(
        makeEvent({ id: `ev_stack_${i}`, kind: 'hit', value: 10 + i, effectiveness: 'neutral' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
    }
    stackDir.update(0.15);
    const stackRec = createRecordingCanvas2D();
    stackDir.draw(stackRec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(stackRec, VIEWPORT.width, VIEWPORT.height);
    const calloutPts = stackRec.translates.slice(-3);
    expect(calloutPts.length).toBe(3);
    for (let i = 0; i < calloutPts.length; i += 1) {
      for (let j = i + 1; j < calloutPts.length; j += 1) {
        const a = calloutPts[i]!;
        const b = calloutPts[j]!;
        const separated = Math.abs(a.x - b.x) >= 60 || Math.abs(a.y - b.y) >= 20;
        expect(separated).toBe(true);
      }
    }

    // 1b. Over allyFront (open vertical headspace), 3 simultaneous hits still de-overlap vertically.
    const allyStackDir = new BattleVfxDirector();
    for (let i = 0; i < 3; i++) {
      allyStackDir.trigger(
        makeEvent({ id: `ev_ally_stack_${i}`, kind: 'hit', value: 10 + i, effectiveness: 'neutral' }),
        { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront },
      );
    }
    allyStackDir.update(0.15);
    const allyStackRec = createRecordingCanvas2D();
    allyStackDir.draw(allyStackRec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(allyStackRec, VIEWPORT.width, VIEWPORT.height);
    const allyYs = allyStackRec.translates.slice(-3).map((pt) => pt.y);
    expect(allyYs.length).toBe(3);
    expect(Math.abs((allyYs[0] ?? 0) - (allyYs[1] ?? 0))).toBeGreaterThanOrEqual(20);
    expect(Math.abs((allyYs[1] ?? 0) - (allyYs[2] ?? 0))).toBeGreaterThanOrEqual(20);

    // 2. Corner targetPos callouts clamp cleanly within [safePadding, width/height - safePadding].
    const cornerDir = new BattleVfxDirector();
    cornerDir.trigger(makeEvent({ id: 'ev_corner_tl', kind: 'crit', value: 999 }), {
      sourcePos: { x: 100, y: 100 },
      targetPos: { x: 0, y: 0 },
    });
    cornerDir.trigger(makeEvent({ id: 'ev_corner_br', kind: 'heal', value: 888 }), {
      targetPos: { x: VIEWPORT.width, y: VIEWPORT.height },
    });
    cornerDir.update(0.15);
    const cornerRec = createRecordingCanvas2D();
    cornerDir.draw(cornerRec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(cornerRec, VIEWPORT.width, VIEWPORT.height);
    const cornerCalloutPts = cornerRec.translates.slice(-2);
    for (const pt of cornerCalloutPts) {
      expect(pt.x).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
      expect(pt.x).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
      expect(pt.y).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
      expect(pt.y).toBeLessThanOrEqual(VIEWPORT.height - VIEWPORT.safePadding);
    }

    // 3. Minimal Canvas2D context lacking optional ellipse / setLineDash / measureText / createRadialGradient
    //    must still balance save()/restore() depth === 0 and draw without throwing.
    const minimalDir = new BattleVfxDirector();
    minimalDir.trigger(makeEvent({ id: 'ev_min_heal', kind: 'heal', value: 24 }));
    minimalDir.trigger(makeEvent({ id: 'ev_min_swap', kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2' }));
    minimalDir.trigger(makeEvent({ id: 'ev_min_boss', kind: 'boss_intro', sourceId: null, targetId: null, label: '古庭首领' }));
    minimalDir.update(0.45);

    let minDepth = 0;
    let lowestDepth = 0;
    let drawOps = 0;
    const minimalMock = {
      fillStyle: '#000000',
      strokeStyle: '#000000',
      font: '12px sans-serif',
      globalAlpha: 1,
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      textAlign: 'start',
      textBaseline: 'alphabetic',
      save(): void {
        minDepth += 1;
        drawOps += 1;
      },
      restore(): void {
        minDepth -= 1;
        if (minDepth < lowestDepth) lowestDepth = minDepth;
        drawOps += 1;
      },
      translate(): void { drawOps += 1; },
      scale(): void { drawOps += 1; },
      rotate(): void { drawOps += 1; },
      beginPath(): void { drawOps += 1; },
      closePath(): void { drawOps += 1; },
      moveTo(): void { drawOps += 1; },
      lineTo(): void { drawOps += 1; },
      arc(): void { drawOps += 1; },
      rect(): void { drawOps += 1; },
      clip(): void { drawOps += 1; },
      stroke(): void { drawOps += 1; },
      fill(): void { drawOps += 1; },
      fillRect(): void { drawOps += 1; },
      strokeRect(): void { drawOps += 1; },
      fillText(): void { drawOps += 1; },
      strokeText(): void { drawOps += 1; },
    };
    minimalDir.draw(minimalMock as unknown as CanvasRenderingContext2D, VIEWPORT.width, VIEWPORT.height);
    expect(minDepth).toBe(0);
    expect(lowestDepth).toBe(0);
    expect(drawOps).toBeGreaterThan(20);
  });
});

describe('BattleVfxDirector — Exact combat juice timing (VFX_TIMING_MS)', () => {
  it('applies exact hitstopLight (45ms), hitstopCrit (75ms), and hitstopBreak (95ms) durations and preserves max hitstop', () => {
    const hitDir = new BattleVfxDirector();
    hitDir.trigger(makeEvent({ id: 'ev_timing_hit', kind: 'hit', effectiveness: 'neutral' }));
    expect(hitDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopLight);
    expect(hitDir.getHitstopRemainingMs()).toBe(45);

    const advHitDir = new BattleVfxDirector();
    advHitDir.trigger(makeEvent({ id: 'ev_timing_adv', kind: 'hit', effectiveness: 'advantage' }));
    expect(advHitDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(advHitDir.getHitstopRemainingMs()).toBe(75);

    const critDir = new BattleVfxDirector();
    critDir.trigger(makeEvent({ id: 'ev_timing_crit', kind: 'crit' }));
    expect(critDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(critDir.getHitstopRemainingMs()).toBe(75);

    const breakDir = new BattleVfxDirector();
    breakDir.trigger(makeEvent({ id: 'ev_timing_break', kind: 'shield_break' }));
    expect(breakDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopBreak);
    expect(breakDir.getHitstopRemainingMs()).toBe(95);

    // A lighter hit triggered during a heavier shield_break hitstop must not shorten it.
    breakDir.trigger(makeEvent({ id: 'ev_timing_follow_hit', kind: 'hit', effectiveness: 'neutral' }));
    expect(breakDir.getHitstopRemainingMs()).toBe(95);

    // Exact hitstop consumption reaches 0 after 95ms.
    breakDir.update(0.05);
    expect(breakDir.getHitstopRemainingMs()).toBeCloseTo(45, 5);
    breakDir.update(0.045);
    expect(breakDir.getHitstopRemainingMs()).toBe(0);
  });

  it('keeps target hitFlash > 0 during [0, 33ms) and drops it to 0 at >= 34ms even while hitstop remains active (and refreshes cleanly on re-hit)', () => {
    const cases: readonly {
      readonly kind: 'hit' | 'crit' | 'shield_break';
      readonly expectedHitstopMs: number;
    }[] = [
      { kind: 'hit', expectedHitstopMs: VFX_TIMING_MS.hitstopLight },
      { kind: 'crit', expectedHitstopMs: VFX_TIMING_MS.hitstopCrit },
      { kind: 'shield_break', expectedHitstopMs: VFX_TIMING_MS.hitstopBreak },
    ];

    for (const c of cases) {
      const director = new BattleVfxDirector();
      director.trigger(
        makeEvent({
          id: `ev_flash_${c.kind}`,
          kind: c.kind,
          sourceId: 'ally_1',
          targetId: 'foe_1',
          effectiveness: 'neutral',
        }),
      );

      // 0ms: target hitFlash strictly positive, attacker hitFlash strictly 0, hitstop at full budget.
      expect(director.getHitstopRemainingMs()).toBe(c.expectedHitstopMs);
      expect(director.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);
      expect(director.getUnitTransform('ally_1').hitFlash).toBe(0);

      // 16ms: still inside [0, 33ms) real-time window.
      director.update(0.016);
      expect(director.getHitstopRemainingMs()).toBeGreaterThan(0);
      expect(director.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);

      // 32ms: still strictly < 33ms.
      director.update(0.016);
      expect(director.getHitstopRemainingMs()).toBeGreaterThan(0);
      expect(director.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);

      // 34ms: hitFlash expires to 0 even though hitstop (45/75/95ms) is still active!
      director.update(0.002);
      expect(director.getHitstopRemainingMs()).toBeCloseTo(c.expectedHitstopMs - 34, 4);
      expect(director.getHitstopRemainingMs()).toBeGreaterThan(0);
      expect(director.getUnitTransform('foe_1').hitFlash).toBe(0);
    }

    // Re-hitting the same target at 20ms resets its 33ms hitFlash timer cleanly.
    const refreshDir = new BattleVfxDirector();
    refreshDir.trigger(makeEvent({ id: 'ev_flash_re_1', kind: 'hit', targetId: 'foe_1', effectiveness: 'neutral' }));
    refreshDir.update(0.02); // 20ms elapsed
    expect(refreshDir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);
    refreshDir.trigger(makeEvent({ id: 'ev_flash_re_2', kind: 'hit', targetId: 'foe_1', effectiveness: 'neutral' }));
    refreshDir.update(0.02); // 20ms after second hit (40ms after first) -> still flashing
    expect(refreshDir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);
    refreshDir.update(0.014); // 34ms after second hit -> cleared
    expect(refreshDir.getUnitTransform('foe_1').hitFlash).toBe(0);
  });

  it('freezes attacker lunge and target recoil during hitstop, drives forward/back kinematics, and settles strictly to identity', () => {
    const director = new BattleVfxDirector();
    // Use diagonal positions so both X and Y axes of lunge and recoil are strictly non-zero.
    director.trigger(
      makeEvent({
        id: 'ev_lunge_recoil',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        effectiveness: 'neutral',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBack,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      },
    );

    const lungeAt0 = director.getUnitTransform('ally_1');
    const recoilAt0 = director.getUnitTransform('foe_1');
    expect(lungeAt0.offsetX).toBeGreaterThan(0);
    expect(lungeAt0.offsetY).toBeGreaterThan(0);
    expect(lungeAt0.scaleX).toBeGreaterThan(1);
    expect(lungeAt0.scaleY).toBeLessThan(1);
    expect(lungeAt0.hitFlash).toBe(0);

    expect(recoilAt0.offsetX).toBeGreaterThan(0);
    expect(recoilAt0.offsetY).toBeGreaterThan(0);
    expect(recoilAt0.scaleX).toBeLessThan(1);
    expect(recoilAt0.scaleY).toBeGreaterThan(1);
    expect(recoilAt0.hitFlash).toBeGreaterThan(0);

    // At 34ms, hitstop (45ms) is still active so lunge and recoil remain frozen at frame-0 contact pose,
    // while real-time hitFlash has already cleared to 0.
    director.update(0.034);
    expect(director.getHitstopRemainingMs()).toBeGreaterThan(0);
    const lungeFrozen = director.getUnitTransform('ally_1');
    const recoilFrozen = director.getUnitTransform('foe_1');
    expect(lungeFrozen.offsetX).toBeCloseTo(lungeAt0.offsetX, 6);
    expect(lungeFrozen.offsetY).toBeCloseTo(lungeAt0.offsetY, 6);
    expect(recoilFrozen.offsetX).toBeCloseTo(recoilAt0.offsetX, 6);
    expect(recoilFrozen.offsetY).toBeCloseTo(recoilAt0.offsetY, 6);
    expect(recoilFrozen.hitFlash).toBe(0);

    // Advance past 45ms hitstop + 60ms sim time (total 105ms):
    // lunge (80ms out) drives deeper forward; recoil (160ms total, peak 25.6ms) recovers back toward 0.
    director.update(0.071);
    expect(director.getHitstopRemainingMs()).toBe(0);
    const lungeMoving = director.getUnitTransform('ally_1');
    const recoilMoving = director.getUnitTransform('foe_1');
    expect(lungeMoving.offsetX).toBeGreaterThan(lungeAt0.offsetX);
    expect(lungeMoving.offsetY).toBeGreaterThan(lungeAt0.offsetY);
    expect(recoilMoving.offsetX).toBeLessThan(recoilAt0.offsetX);
    expect(recoilMoving.offsetY).toBeLessThan(recoilAt0.offsetY);

    // At hitstop + 165ms (210ms total): recoil (160ms) has settled to identity while lunge (220ms) is still returning.
    director.update(0.105);
    expect(director.getUnitTransform('foe_1')).toEqual(IDENTITY_TRANSFORM);
    expect(director.getUnitTransform('ally_1').offsetX).toBeGreaterThan(0);

    // At hitstop + 225ms (270ms total): lunge has also settled strictly to identity.
    director.update(0.06);
    expect(director.getUnitTransform('ally_1')).toEqual(IDENTITY_TRANSFORM);
    expect(director.getUnitTransform('foe_1')).toEqual(IDENTITY_TRANSFORM);

    // Crit drives stronger lunge/recoil than neutral hit and also settles to identity.
    const critDir = new BattleVfxDirector();
    critDir.trigger(
      makeEvent({ id: 'ev_crit_kin', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBack, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    expect(critDir.getUnitTransform('ally_1').offsetX).toBeGreaterThan(lungeAt0.offsetX);
    expect(critDir.getUnitTransform('foe_1').offsetX).toBeGreaterThan(recoilAt0.offsetX);
    critDir.update(0.4);
    expect(critDir.getUnitTransform('ally_1')).toEqual(IDENTITY_TRANSFORM);
    expect(critDir.getUnitTransform('foe_1')).toEqual(IDENTITY_TRANSFORM);
  });
});

describe('BattleVfxDirector — Hard 80-particle pool cap & FIFO ring recycling', () => {
  it('never exceeds 80 active particles when spamming 25+ simultaneous heavy events (and clamps maxParticles > 80)', () => {
    const defaultDirector = new BattleVfxDirector();
    const oversizedDirector = new BattleVfxDirector({ maxParticles: 240 });
    const heavyKinds: readonly ('crit' | 'shield_break' | 'bind_success')[] = [
      'crit',
      'shield_break',
      'bind_success',
    ];

    for (let i = 0; i < 27; i++) {
      const kind = heavyKinds[i % heavyKinds.length] ?? 'crit';
      const ev = makeEvent({ id: `ev_spam_${i}`, kind, value: 80 + i });
      defaultDirector.trigger(ev);
      oversizedDirector.trigger(ev);

      expect(defaultDirector.getActiveParticleCount()).toBeLessThanOrEqual(80);
      expect(oversizedDirector.getActiveParticleCount()).toBeLessThanOrEqual(80);
    }

    expect(defaultDirector.getActiveParticleCount()).toBe(80);
    expect(oversizedDirector.getActiveParticleCount()).toBe(80);

    // Stepping and drawing at full saturation remains bounded and drains cleanly to 0.
    for (let frame = 0; frame < 60; frame++) {
      const rec = createRecordingCanvas2D();
      defaultDirector.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      assertFrameInvariants(rec, VIEWPORT.width, VIEWPORT.height);
      defaultDirector.update(0.02);
      expect(defaultDirector.getActiveParticleCount()).toBeLessThanOrEqual(80);
    }
    expect(defaultDirector.getActiveParticleCount()).toBe(0);
    expect(defaultDirector.getActiveEffectCount()).toBe(0);
  });

  it('enforces a custom smaller maxParticles cap (12) and reclaims slots in true FIFO ring order (with wrap-around)', () => {
    // 1. Staggered ages: oldest (highest lifetime progress) slots are recycled first.
    const staggered = new BattleVfxDirector({ maxParticles: 12 });
    // heal spawns 9 particles (duration 360ms, no hitstop freeze).
    staggered.trigger(makeEvent({ id: 'ev_cap_heal_1', kind: 'heal', value: 20 }));
    expect(staggered.getActiveParticleCount()).toBe(9);

    staggered.update(0.1); // 9 heal particles now at age 100ms (260ms left).
    // bind_fail_rage spawns 8 particles (duration 380ms, no hitstop freeze):
    // 3 take inactive slots, 5 recycle the oldest heal slots -> total capped at 12.
    staggered.trigger(makeEvent({ id: 'ev_cap_rage_1', kind: 'bind_fail_rage', value: 40 }));
    expect(staggered.getActiveParticleCount()).toBe(12);

    // Advance 265ms: the 4 surviving heal particles reach 365ms >= 360ms and expire;
    // all 8 newer bind_fail_rage particles (age 265ms < 380ms) must still be alive.
    staggered.update(0.265);
    expect(staggered.getActiveParticleCount()).toBe(8);

    // Advance 125ms: all 8 bind_fail_rage particles reach 390ms >= 380ms and expire cleanly.
    staggered.update(0.125);
    expect(staggered.getActiveParticleCount()).toBe(0);

    // 2. True FIFO ordering (distinguishable from LIFO / random) on equal-age saturation:
    //    Batch A (weakness_add): 6 particles, duration 300ms -> fills slots [0..5], cursor = 6.
    //    Batch B (swap):         6 particles, duration 280ms -> fills slots [6..11], cursor wraps to 0.
    //    Batch C (bind_fail_rage): 8 particles, duration 380ms at age 0:
    //      Under FIFO from cursor 0: overwrites ALL 6 of Batch A [0..5] + 2 of Batch B [6..7], cursor = 8,
    //      leaving 4 Batch B (280ms) + 8 Batch C (380ms).
    //      (Under LIFO, Batch B [6..11] would be evicted first, leaving 4 Batch A (300ms) alive at 285ms -> 12!)
    const fifo = new BattleVfxDirector({ maxParticles: 12 });
    fifo.trigger(makeEvent({ id: 'ev_fifo_a', kind: 'weakness_add', value: 1 }));
    fifo.trigger(makeEvent({ id: 'ev_fifo_b', kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2' }));
    expect(fifo.getActiveParticleCount()).toBe(12);
    fifo.trigger(makeEvent({ id: 'ev_fifo_c', kind: 'bind_fail_rage', value: 25 }));
    expect(fifo.getActiveParticleCount()).toBe(12);

    // At 285ms: all 4 surviving Batch B (280ms) particles expire -> strictly 8 Batch C survive.
    fifo.update(0.285);
    expect(fifo.getActiveParticleCount()).toBe(8);
    // At 385ms: all 8 Batch C (380ms) particles expire cleanly.
    fifo.update(0.1);
    expect(fifo.getActiveParticleCount()).toBe(0);

    // 3. Ring cursor wrap-around across slot boundary (8 -> 11 -> 0 -> 1):
    //    After A [0..5] + B [6..11] + C [0..7] (cursor = 8), triggering Batch D (weakness_add, 6 particles, 300ms)
    //    must overwrite remaining 4 Batch B [8..11] AND wrap around to overwrite oldest 2 Batch C [0..1],
    //    leaving 6 Batch C (380ms) + 6 Batch D (300ms) and ZERO Batch B (280ms).
    const wrap = new BattleVfxDirector({ maxParticles: 12 });
    wrap.trigger(makeEvent({ id: 'ev_wrap_a', kind: 'weakness_add', value: 1 }));
    wrap.trigger(makeEvent({ id: 'ev_wrap_b', kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2' }));
    wrap.trigger(makeEvent({ id: 'ev_wrap_c', kind: 'bind_fail_rage', value: 25 }));
    wrap.trigger(makeEvent({ id: 'ev_wrap_d', kind: 'weakness_add', value: 2 }));
    expect(wrap.getActiveParticleCount()).toBe(12);

    // At 285ms: zero Batch B (280ms) slots remained, so all 12 (6 C + 6 D) are still alive.
    wrap.update(0.285);
    expect(wrap.getActiveParticleCount()).toBe(12);
    // At 310ms: all 6 Batch D (300ms) expire -> exactly 6 un-overwritten Batch C (380ms) remain.
    wrap.update(0.025);
    expect(wrap.getActiveParticleCount()).toBe(6);
    // At 390ms: all remaining Batch C expire.
    wrap.update(0.08);
    expect(wrap.getActiveParticleCount()).toBe(0);

    // 4. Zero and negative maxParticles gracefully disable particles without exceptions.
    for (const cap of [0, -5]) {
      const zeroCap = new BattleVfxDirector({ maxParticles: cap });
      zeroCap.trigger(makeEvent({ id: `ev_zero_${cap}`, kind: 'shield_break' }));
      expect(zeroCap.getActiveParticleCount()).toBe(0);
      zeroCap.update(0.05);
      const rec = createRecordingCanvas2D();
      zeroCap.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      assertFrameInvariants(rec, VIEWPORT.width, VIEWPORT.height);
    }
  });
});

describe('BattleVfxDirector — Reduced motion accessibility', () => {
  it('suppresses camera shake, hit-flash strobes, and decorative particle draws for { reducedMotion: true } while preserving positional lunge/recoil/defeat motions', () => {
    const events: readonly BattleEventView[] = [
      makeEvent({ id: 'ev_rm_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 88 }),
      makeEvent({ id: 'ev_rm_break', kind: 'shield_break', targetId: 'foe_1', value: null }),
    ];

    for (const ev of events) {
      const normal = new BattleVfxDirector();
      const reduced = new BattleVfxDirector({ reducedMotion: true });

      normal.trigger(ev);
      reduced.trigger(ev);

      let sampledStrong = 0;
      const stepSec = 0.016;
      for (let step = 0; step < 12; step++) {
        const normOff = normal.getCameraOffset();
        const redOff = reduced.getCameraOffset();
        const normMag = Math.hypot(normOff.x, normOff.y);
        const redMag = Math.hypot(redOff.x, redOff.y);

        expect(redMag).toBe(0);
        if (normMag > 0.05) {
          sampledStrong += 1;
        }

        normal.update(stepSec);
        reduced.update(stepSec);
      }

      expect(sampledStrong).toBeGreaterThanOrEqual(6);
    }

    // Hit flash strobe and hitstop freeze are suppressed under reducedMotion, while positional
    // lunge & recoil retain full amplitude at matching active simulation time.
    const hitNormal = new BattleVfxDirector();
    const hitReduced = new BattleVfxDirector({ reducedMotion: true });
    const hitEv = makeEvent({ id: 'ev_rm_hit', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 18 });
    hitNormal.trigger(hitEv, { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront });
    hitReduced.trigger(hitEv, { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront });
    expect(hitReduced.getUnitTransform('ally_1').offsetX).toBeCloseTo(
      hitNormal.getUnitTransform('ally_1').offsetX,
      5,
    );
    expect(hitReduced.getUnitTransform('foe_1').offsetX).toBeCloseTo(
      hitNormal.getUnitTransform('foe_1').offsetX,
      5,
    );
    hitNormal.update(0.03);
    hitReduced.update(0.03);
    expect(hitNormal.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);
    expect(hitReduced.getUnitTransform('foe_1').hitFlash).toBe(0);
    expect(hitReduced.getHitstopRemainingMs()).toBe(0);
    // Advance hitNormal past its 45ms light hitstop so both sit at 30ms active motion time.
    hitNormal.update(VFX_TIMING_MS.hitstopLight / 1000);
    expect(hitReduced.getUnitTransform('ally_1').offsetX).toBeCloseTo(
      hitNormal.getUnitTransform('ally_1').offsetX,
      5,
    );
    expect(hitReduced.getUnitTransform('foe_1').offsetX).toBeCloseTo(
      hitNormal.getUnitTransform('foe_1').offsetX,
      5,
    );

    // Overlapping heavy shakes stay strictly 0 under reducedMotion.
    const stackedNormal = new BattleVfxDirector();
    const stackedReduced = new BattleVfxDirector({ reducedMotion: true });
    for (let i = 0; i < 6; i++) {
      const ev = makeEvent({ id: `ev_stack_shake_${i}`, kind: 'shield_break' });
      stackedNormal.trigger(ev);
      stackedReduced.trigger(ev);
    }
    const sn = stackedNormal.getCameraOffset();
    const sr = stackedReduced.getCameraOffset();
    expect(Math.abs(sn.x)).toBeLessThanOrEqual(6);
    expect(Math.abs(sn.y)).toBeLessThanOrEqual(6);
    expect(Math.hypot(sr.x, sr.y)).toBe(0);
  });

  it('applies dynamic setReducedMotion(true/false) immediately to shakes, tremor, rage_surge, callouts, and boss_intro', () => {
    for (const kind of ['crit', 'shield_break'] as const) {
      const director = new BattleVfxDirector();
      director.trigger(makeEvent({ id: `ev_dyn_rm_${kind}`, kind }));

      for (let step = 0; step < 4; step++) {
        director.update(0.02);
        const normalOff = director.getCameraOffset();
        const normalMag = Math.hypot(normalOff.x, normalOff.y);
        if (normalMag > 0.05) {
          director.setReducedMotion(true);
          const reducedOff = director.getCameraOffset();
          expect(Math.hypot(reducedOff.x, reducedOff.y)).toBe(0);

          director.setReducedMotion(false);
          const restoredOff = director.getCameraOffset();
          expect(Math.hypot(restoredOff.x, restoredOff.y)).toBeCloseTo(normalMag, 6);
        }
      }
    }

    // Reduced motion zeroes bind_tremor and rage_surge high-frequency tremor.
    const tremorNormal = new BattleVfxDirector();
    const tremorReduced = new BattleVfxDirector({ reducedMotion: true });
    const bindEv = makeEvent({ id: 'ev_rm_tremor', kind: 'bind_attempt', targetId: 'foe_1', value: 65 });
    tremorNormal.trigger(bindEv);
    tremorReduced.trigger(bindEv);
    tremorNormal.update(0.47);
    tremorReduced.update(0.47);

    const tn = tremorNormal.getUnitTransform('foe_1');
    const tr = tremorReduced.getUnitTransform('foe_1');
    const tnMag = Math.hypot(tn.offsetX, tn.offsetY);
    const trMag = Math.hypot(tr.offsetX, tr.offsetY);
    expect(tnMag).toBeGreaterThan(0.1);
    expect(trMag).toBe(0);

    const rageNormal = new BattleVfxDirector();
    const rageReduced = new BattleVfxDirector({ reducedMotion: true });
    const rageEv = makeEvent({ id: 'ev_rm_rage', kind: 'bind_fail_rage', targetId: 'foe_1', value: 30 });
    rageNormal.trigger(rageEv);
    rageReduced.trigger(rageEv);
    rageNormal.update(0.11);
    rageReduced.update(0.11);
    const rnX = Math.abs(rageNormal.getUnitTransform('foe_1').offsetX);
    const rrX = Math.abs(rageReduced.getUnitTransform('foe_1').offsetX);
    expect(rnX).toBeGreaterThan(0.05);
    expect(rrX).toBe(0);

    // Side-by-side callout contrast: normal motion hops upward & bounces scale != 1,
    // whereas reduced motion fades gently in place at scale(1,1) with constant Y.
    const calloutEv = makeEvent({ id: 'ev_rm_callout', kind: 'miss', targetId: 'foe_1', value: null });
    const calloutNormal = new BattleVfxDirector();
    const calloutReduced = new BattleVfxDirector({ reducedMotion: true });
    calloutNormal.trigger(calloutEv);
    calloutReduced.trigger(calloutEv);

    calloutNormal.update(0.05);
    calloutReduced.update(0.05);
    const normEarly = createRecordingCanvas2D();
    const redEarly = createRecordingCanvas2D();
    calloutNormal.draw(normEarly.ctx, VIEWPORT.width, VIEWPORT.height);
    calloutReduced.draw(redEarly.ctx, VIEWPORT.width, VIEWPORT.height);

    calloutNormal.update(0.15);
    calloutReduced.update(0.15);
    const normMid = createRecordingCanvas2D();
    const redMid = createRecordingCanvas2D();
    calloutNormal.draw(normMid.ctx, VIEWPORT.width, VIEWPORT.height);
    calloutReduced.draw(redMid.ctx, VIEWPORT.width, VIEWPORT.height);

    const normEarlyY = normEarly.translates[normEarly.translates.length - 1]?.y ?? 0;
    const normMidY = normMid.translates[normMid.translates.length - 1]?.y ?? 0;
    const redEarlyY = redEarly.translates[redEarly.translates.length - 1]?.y ?? 0;
    const redMidY = redMid.translates[redMid.translates.length - 1]?.y ?? 0;

    expect(normMidY).toBeLessThan(normEarlyY - 2);
    expect(normEarly.ops).not.toContain('scale(1,1)');
    expect(redMidY).toBeCloseTo(redEarlyY, 5);
    expect(redEarly.ops).toContain('scale(1,1)');

    // Reduced motion unfolds the boss_intro ink band at full width immediately rather than sweeping horizontally.
    const bossEv = makeEvent({ id: 'ev_rm_boss', kind: 'boss_intro', sourceId: null, targetId: null, label: '古庭首领' });
    const bossNormal = new BattleVfxDirector();
    const bossReduced = new BattleVfxDirector({ reducedMotion: true });
    bossNormal.trigger(bossEv);
    bossReduced.trigger(bossEv);
    bossNormal.update(0.38); // 30ms into 140ms band unfold
    bossReduced.update(0.38);
    const bnRec = createRecordingCanvas2D();
    const brRec = createRecordingCanvas2D();
    bossNormal.draw(bnRec.ctx, VIEWPORT.width, VIEWPORT.height);
    bossReduced.draw(brRec.ctx, VIEWPORT.width, VIEWPORT.height);
    const bnBand = bnRec.fillRects.find((r) => r.h >= 96 && r.h <= 116);
    const brBand = brRec.fillRects.find((r) => r.h >= 96 && r.h <= 116);
    expect(bnBand).toBeDefined();
    expect(brBand).toBeDefined();
    expect(bnBand?.w ?? 0).toBeLessThan(VIEWPORT.width);
    expect(brBand?.w ?? 0).toBe(VIEWPORT.width);
  });
});

describe('BattleVfxDirector — Eastern binding ritual handoff & targetId: null resilience', () => {
  it('runs bind_attempt converging rings + delayed tremor and hands off cleanly to bind_success with dissolve & flying codex shards', () => {
    const director = new BattleVfxDirector();
    const targetPos = BATTLE_STAGE_SLOTS.foeFront;
    const codexPos: Point2D = { x: 1110, y: 28 };
    const totalFlightDist = Math.hypot(codexPos.x - targetPos.x, codexPos.y - targetPos.y);

    director.trigger(
      makeEvent({ id: 'ev_bind_seq_try', kind: 'bind_attempt', targetId: 'foe_1', value: 76 }),
      { targetPos, bindChancePct: 76 },
    );

    // Early convergence (10ms): 12 converging sparks active, outer ring wide, tremor not yet started (< 420ms).
    director.update(0.01);
    expect(director.getActiveParticleCount()).toBe(12);
    expect(director.getUnitTransform('foe_1')).toEqual(IDENTITY_TRANSFORM);
    const recEarly = createRecordingCanvas2D();
    director.draw(recEarly.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(recEarly, VIEWPORT.width, VIEWPORT.height);
    const maxRadiusEarly = Math.max(...recEarly.arcs.map((a) => a.radius));
    expect(maxRadiusEarly).toBeGreaterThan(95);

    // Lock hold (460ms): converging sparks finished, ring converged tighter, tremor actively oscillating target.
    director.update(0.45);
    expect(director.getActiveParticleCount()).toBe(0);
    const tremor = director.getUnitTransform('foe_1');
    expect(Math.hypot(tremor.offsetX, tremor.offsetY)).toBeGreaterThan(0);
    const recHold = createRecordingCanvas2D();
    director.draw(recHold.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(recHold, VIEWPORT.width, VIEWPORT.height);
    const maxRadiusHold = Math.max(...recHold.arcs.map((a) => a.radius));
    expect(maxRadiusHold).toBeLessThan(maxRadiusEarly - 25);

    // Handoff to bind_success: clears attempt & tremor, dissolves foe_1, spawns 16 motes + 12 flying codex shards.
    director.trigger(
      makeEvent({ id: 'ev_bind_seq_ok', kind: 'bind_success', targetId: 'foe_1', value: 76 }),
      { targetPos, codexButtonPos: codexPos },
    );
    expect(director.getActiveParticleCount()).toBe(28);

    // Mid-flight (200ms < 215ms arrival ripple onset): unit dissolving AND all 12 codex shards actively
    // arcing significantly closer to codexPos than targetPos.
    director.update(0.2);
    const dissolve = director.getUnitTransform('foe_1');
    expect(dissolve.alpha).toBeLessThan(1);
    expect(dissolve.scaleX).toBeLessThan(1);
    expect(dissolve.scaleY).toBeLessThan(1);
    expect(dissolve.offsetY).toBeLessThan(0);

    const recMidFlight = createRecordingCanvas2D();
    director.draw(recMidFlight.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(recMidFlight, VIEWPORT.width, VIEWPORT.height);
    const flyingShards = recMidFlight.translates.filter((pt) => {
      const distToCodex = Math.hypot(pt.x - codexPos.x, pt.y - codexPos.y);
      return distToCodex < totalFlightDist * 0.55 && pt.x > targetPos.x + 80 && pt.y < targetPos.y - 80;
    });
    expect(flyingShards.length).toBeGreaterThanOrEqual(12);

    // Arrival phase (230ms > 50% of 430ms): arrival ripple renders at codexPos and callout renders.
    director.update(0.03);
    const recSuccess = createRecordingCanvas2D();
    director.draw(recSuccess.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(recSuccess, VIEWPORT.width, VIEWPORT.height);
    expect(recSuccess.texts.some((t) => t.text === '结契成功 · 入谱')).toBe(true);
    expect(
      recSuccess.translates.some(
        (pt) => Math.abs(pt.x - codexPos.x) < 0.01 && Math.abs(pt.y - codexPos.y) < 0.01,
      ),
    ).toBe(true);

    // At 780ms (inside 820ms battle outro), bind_dissolve still holds alpha=0, scale=0.25 to prevent pop-back.
    director.update(0.55);
    expect(director.getActiveParticleCount()).toBe(0);
    expect(director.getUnitTransform('foe_1').alpha).toBeCloseTo(0, 5);
    expect(director.getUnitTransform('foe_1').scaleX).toBeCloseTo(0.25, 5);

    // Complete expiry after bind_dissolve hold total (880ms -> 900ms).
    director.update(0.12);
    expect(director.getActiveEffectCount()).toBe(0);
    expect(director.getActiveParticleCount()).toBe(0);
    expect(director.getUnitTransform('foe_1')).toEqual(IDENTITY_TRANSFORM);
  });

  it('clamps out-of-range bindChancePct values cleanly and handles standalone targetId: null bind resolutions', () => {
    // Out-of-range bindChancePct (-20 vs 0, 150 vs 100) produce identical visuals with zero NaN.
    for (const [rawPct, clampedPct] of [[-20, 0], [150, 100]] as const) {
      const dirRaw = new BattleVfxDirector();
      const dirClamped = new BattleVfxDirector();
      const ev = makeEvent({ id: `ev_clamp_bind_${clampedPct}`, kind: 'bind_attempt', targetId: 'foe_1', value: 50 });
      dirRaw.trigger(ev, { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: rawPct });
      dirClamped.trigger(ev, { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: clampedPct });
      dirRaw.update(0.5);
      dirClamped.update(0.5);
      const recRaw = createRecordingCanvas2D();
      const recClamped = createRecordingCanvas2D();
      dirRaw.draw(recRaw.ctx, VIEWPORT.width, VIEWPORT.height);
      dirClamped.draw(recClamped.ctx, VIEWPORT.width, VIEWPORT.height);
      assertFrameInvariants(recRaw, VIEWPORT.width, VIEWPORT.height);
      expect(recRaw.ops).toEqual(recClamped.ops);
    }

    // Standalone bind_success(targetId: null) & bind_fail_rage(targetId: null) with no prior bind_attempt.
    for (const kind of ['bind_success', 'bind_fail_rage'] as const) {
      const dir = new BattleVfxDirector();
      dir.trigger(
        makeEvent({ id: `ev_standalone_${kind}`, kind, sourceId: null, targetId: null, value: 55 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: { x: 1060, y: 24 } },
      );
      expect(dir.getActiveParticleCount()).toBe(kind === 'bind_success' ? 28 : 8);
      dir.update(0.22);
      const rec = createRecordingCanvas2D();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      assertFrameInvariants(rec, VIEWPORT.width, VIEWPORT.height);
      dir.update(0.6);
      expect(dir.getActiveEffectCount()).toBe(0);
      expect(dir.getActiveParticleCount()).toBe(0);
    }
  });

  it('clears active bind_attempt tremor & sparks and flies codex shards when bind_success arrives with targetId: null (liveAdapter projection)', () => {
    const targetPos = BATTLE_STAGE_SLOTS.foeFront;
    const codexPos: Point2D = { x: 1060, y: 24 };
    const totalFlightDist = Math.hypot(codexPos.x - targetPos.x, codexPos.y - targetPos.y);

    // 1. Early handoff (100ms, while 12 converge_spark particles are still active):
    //    bind_success(targetId: null) must clear all 12 sparks so count becomes 28, not 40.
    const earlyDir = new BattleVfxDirector();
    earlyDir.trigger(
      makeEvent({ id: 'ev_live_bind_try_early', kind: 'bind_attempt', targetId: 'foe_1', value: 82 }),
      { targetPos, bindChancePct: 82 },
    );
    earlyDir.update(0.1);
    expect(earlyDir.getActiveParticleCount()).toBe(12);
    earlyDir.trigger(
      makeEvent({
        id: 'ev_live_bind_ok_early',
        kind: 'bind_success',
        sourceId: null,
        targetId: null,
        value: 82,
        label: '结契成功 · 入谱',
      }),
      { targetPos, codexButtonPos: codexPos },
    );
    expect(earlyDir.getActiveParticleCount()).toBe(28);

    // 2. Hold-phase handoff (460ms, while bind_tremor is actively oscillating foe_1):
    //    bind_success(targetId: null) must clear active tremor, fly 12 codex shards, render arrival ripple, and expire cleanly.
    const director = new BattleVfxDirector();
    director.trigger(
      makeEvent({ id: 'ev_live_bind_try', kind: 'bind_attempt', targetId: 'foe_1', value: 82 }),
      { targetPos, bindChancePct: 82 },
    );
    director.update(0.46);
    const activeTremor = director.getUnitTransform('foe_1');
    expect(Math.hypot(activeTremor.offsetX, activeTremor.offsetY)).toBeGreaterThan(0);

    director.trigger(
      makeEvent({
        id: 'ev_live_bind_ok',
        kind: 'bind_success',
        sourceId: null,
        targetId: null,
        value: 82,
        label: '结契成功 · 入谱',
      }),
      { targetPos, codexButtonPos: codexPos },
    );

    expect(director.getActiveParticleCount()).toBe(28);
    // Tremor from bind_attempt must no longer oscillate foe_1 horizontally.
    expect(director.getUnitTransform('foe_1').offsetX).toBe(0);

    // Mid-flight (200ms): all 12 codex shards are arcing toward codexPos.
    director.update(0.2);
    const recFlight = createRecordingCanvas2D();
    director.draw(recFlight.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(recFlight, VIEWPORT.width, VIEWPORT.height);
    const flyingShards = recFlight.translates.filter((pt) => {
      const distToCodex = Math.hypot(pt.x - codexPos.x, pt.y - codexPos.y);
      return distToCodex < totalFlightDist * 0.55 && pt.x > targetPos.x + 80 && pt.y < targetPos.y - 80;
    });
    expect(flyingShards.length).toBeGreaterThanOrEqual(12);

    // Arrival (230ms): arrival ripple at codexPos + callout rendered.
    director.update(0.03);
    const rec = createRecordingCanvas2D();
    director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(rec, VIEWPORT.width, VIEWPORT.height);
    expect(rec.texts.some((t) => t.text === '结契成功 · 入谱')).toBe(true);
    expect(
      rec.translates.some(
        (pt) => Math.abs(pt.x - codexPos.x) < 0.01 && Math.abs(pt.y - codexPos.y) < 0.01,
      ),
    ).toBe(true);

    // At 830ms, bind_dissolve still holds dissolved across 820ms battle outro; expires cleanly after 880ms.
    director.update(0.6);
    expect(director.getActiveParticleCount()).toBe(0);
    expect(director.getUnitTransform('foe_1').alpha).toBeCloseTo(0, 5);
    director.update(0.08);
    expect(director.getActiveEffectCount()).toBe(0);
    expect(director.getActiveParticleCount()).toBe(0);
  });

  it('dissolves the previously targeted unit when bind_success follows bind_attempt with targetId: null (liveAdapter projection)', () => {
    const director = new BattleVfxDirector();

    director.trigger(
      makeEvent({ id: 'ev_null_dissolve_try', kind: 'bind_attempt', targetId: 'foe_1', value: 80 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 80 },
    );
    director.trigger(
      makeEvent({
        id: 'ev_null_dissolve_ok',
        kind: 'bind_success',
        sourceId: null,
        targetId: null,
        value: 80,
        label: '结契成功 · 入谱',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: { x: 1060, y: 24 } },
    );

    director.update(0.2);
    const dissolve = director.getUnitTransform('foe_1');
    expect(dissolve.alpha).toBeLessThan(1);
    expect(dissolve.scaleX).toBeLessThan(1);
    expect(dissolve.scaleY).toBeLessThan(1);
    expect(dissolve.offsetY).toBeLessThan(0);

    // Holds dissolved at 800ms (< 880ms hold), then expires cleanly at 900ms.
    director.update(0.6);
    expect(director.getActiveParticleCount()).toBe(0);
    expect(director.getUnitTransform('foe_1').alpha).toBeCloseTo(0, 5);
    director.update(0.1);
    expect(director.getActiveEffectCount()).toBe(0);
    expect(director.getActiveParticleCount()).toBe(0);
    expect(director.getUnitTransform('foe_1')).toEqual(IDENTITY_TRANSFORM);
  });

  it('handles bind_fail_rage by clearing tremor and triggering rage surge, camera shake, shards, and callout', () => {
    const director = new BattleVfxDirector();
    director.trigger(
      makeEvent({ id: 'ev_fail_try', kind: 'bind_attempt', targetId: 'foe_1', value: 45 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 45 },
    );
    director.update(0.46);
    expect(
      Math.hypot(director.getUnitTransform('foe_1').offsetX, director.getUnitTransform('foe_1').offsetY),
    ).toBeGreaterThan(0);

    director.trigger(
      makeEvent({ id: 'ev_fail_rage', kind: 'bind_fail_rage', targetId: 'foe_1', value: 45 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );

    // Immediate camera shake and 8 coral/ochre rage shards.
    const shake = director.getCameraOffset();
    expect(Math.hypot(shake.x, shake.y)).toBeGreaterThan(0);
    expect(director.getActiveParticleCount()).toBe(8);

    // Mid rage_surge (130ms of 260ms): target swells (scaleX/scaleY > 1) and draws callout.
    director.update(0.13);
    const surge = director.getUnitTransform('foe_1');
    expect(surge.scaleX).toBeGreaterThan(1);
    expect(surge.scaleY).toBeGreaterThan(1);

    const rec = createRecordingCanvas2D();
    director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(rec, VIEWPORT.width, VIEWPORT.height);
    expect(rec.texts.some((t) => t.text === '结契失败 · 激怒')).toBe(true);

    // Expires cleanly back to 0.
    director.update(0.65);
    expect(director.getActiveEffectCount()).toBe(0);
    expect(director.getActiveParticleCount()).toBe(0);
    expect(director.getCameraOffset()).toEqual({ x: 0, y: 0 });
    expect(director.getUnitTransform('foe_1')).toEqual(IDENTITY_TRANSFORM);

    // Also resilient when bind_fail_rage arrives with targetId: null: clears tremor & sparks, shakes, emits callout.
    const nullFailDir = new BattleVfxDirector();
    nullFailDir.trigger(
      makeEvent({ id: 'ev_null_fail_try', kind: 'bind_attempt', targetId: 'foe_2', value: 30 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    nullFailDir.update(0.46);
    expect(
      Math.hypot(nullFailDir.getUnitTransform('foe_2').offsetX, nullFailDir.getUnitTransform('foe_2').offsetY),
    ).toBeGreaterThan(0);

    nullFailDir.trigger(
      makeEvent({
        id: 'ev_null_fail_rage',
        kind: 'bind_fail_rage',
        sourceId: null,
        targetId: null,
        value: 30,
        label: '结契失败 · 激怒',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    expect(nullFailDir.getUnitTransform('foe_2').offsetY).toBe(0);
    expect(Math.hypot(nullFailDir.getCameraOffset().x, nullFailDir.getCameraOffset().y)).toBeGreaterThan(0);
    expect(nullFailDir.getActiveParticleCount()).toBe(8);
    nullFailDir.update(0.13);
    const nullFailRec = createRecordingCanvas2D();
    nullFailDir.draw(nullFailRec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(nullFailRec, VIEWPORT.width, VIEWPORT.height);
    expect(nullFailRec.texts.some((t) => t.text === '结契失败 · 激怒')).toBe(true);
    nullFailDir.update(0.7);
    expect(nullFailDir.getActiveEffectCount()).toBe(0);
    expect(nullFailDir.getActiveParticleCount()).toBe(0);
  });

  it('triggers rage_surge on the previously targeted unit when bind_fail_rage follows bind_attempt with targetId: null (liveAdapter projection)', () => {
    const director = new BattleVfxDirector();
    director.trigger(
      makeEvent({ id: 'ev_null_rage_try', kind: 'bind_attempt', targetId: 'foe_2', value: 35 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 35 },
    );
    director.trigger(
      makeEvent({
        id: 'ev_null_rage_fail',
        kind: 'bind_fail_rage',
        sourceId: null,
        targetId: null,
        value: 35,
        label: '结契失败 · 激怒',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );

    director.update(0.13);
    const surge = director.getUnitTransform('foe_2');
    expect(surge.scaleX).toBeGreaterThan(1);
    expect(surge.scaleY).toBeGreaterThan(1);
  });
});

describe('BattleVfxDirector — Boss entrance staging, skipBossIntro(), and clear()', () => {
  it('renders vignette, ceremonial banner & title, fades out smoothly, and completes at exact bossIntroTotal (1450ms)', () => {
    const director = new BattleVfxDirector();
    director.trigger(
      makeEvent({
        id: 'ev_boss_stage',
        kind: 'boss_intro',
        sourceId: null,
        targetId: null,
        value: 6,
        label: '第 6 层 · 古庭碑灵',
      }),
    );
    expect(director.getActiveEffectCount()).toBe(1);

    // Triggering a second boss_intro replaces the prior one without double-stacking.
    director.trigger(
      makeEvent({
        id: 'ev_boss_stage_2',
        kind: 'boss_intro',
        sourceId: null,
        targetId: null,
        value: 6,
        label: '第 6 层 · 镇庭首领',
      }),
    );
    expect(director.getActiveEffectCount()).toBe(1);

    // Vignette ramp phase (150ms < 350ms): full-canvas dark radial vignette, no banner title yet.
    director.update(0.15);
    const recRamp = createRecordingCanvas2D();
    director.draw(recRamp.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(recRamp, VIEWPORT.width, VIEWPORT.height);
    expect(
      recRamp.fillRects.some((r) => r.w === VIEWPORT.width && r.h === VIEWPORT.height),
    ).toBe(true);
    expect(recRamp.texts.length).toBe(0);

    // Hold phase (600ms total): ceremonial badge + boss title both rendered with >= 12px fonts.
    director.update(0.45);
    const recHold = createRecordingCanvas2D();
    director.draw(recHold.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(recHold, VIEWPORT.width, VIEWPORT.height);
    expect(recHold.texts.some((t) => t.text === '镇庭首领')).toBe(true);
    expect(recHold.texts.some((t) => t.text === '第 6 层 · 镇庭首领')).toBe(true);

    // Fade-out phase (1200ms total, inside 950..1450ms): banner still drawn cleanly with reduced alpha.
    director.update(0.6);
    const recFade = createRecordingCanvas2D();
    director.draw(recFade.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(recFade, VIEWPORT.width, VIEWPORT.height);
    expect(recFade.texts.some((t) => t.text === '第 6 层 · 镇庭首领')).toBe(true);
    const fadeBand = recFade.fillRects.find((r) => r.h >= 96 && r.h <= 116);
    expect(fadeBand).toBeDefined();
    expect(fadeBand?.globalAlpha ?? 1).toBeLessThan(1);

    // Still active just before 1450ms (1440ms).
    director.update(0.24);
    expect(director.getActiveEffectCount()).toBe(1);

    // Completes right at VFX_TIMING_MS.bossIntroTotal (1450ms).
    director.update(0.01);
    expect(VFX_TIMING_MS.bossIntroTotal).toBe(1450);
    expect(director.getActiveEffectCount()).toBe(0);

    // Blank label safely falls back to default ceremonial title.
    director.trigger(
      makeEvent({
        id: 'ev_boss_blank',
        kind: 'boss_intro',
        sourceId: null,
        targetId: null,
        label: '   ',
      }),
    );
    director.update(0.5);
    const recBlank = createRecordingCanvas2D();
    director.draw(recBlank.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(recBlank, VIEWPORT.width, VIEWPORT.height);
    expect(recBlank.texts.some((t) => t.text === '镇庭首领')).toBe(true);
  });

  it('skipBossIntro() cancels boss_intro immediately without disturbing unrelated active effects (and is idempotent)', () => {
    const director = new BattleVfxDirector();
    director.trigger(
      makeEvent({
        id: 'ev_unrelated_crit',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 75,
      }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBack, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    director.trigger(
      makeEvent({
        id: 'ev_boss_skip',
        kind: 'boss_intro',
        sourceId: null,
        targetId: null,
        label: '镇庭巨像',
      }),
    );

    director.update(0.01);
    const effectsBefore = director.getActiveEffectCount();
    const particlesBefore = director.getActiveParticleCount();
    const hitstopBefore = director.getHitstopRemainingMs();
    const cameraBefore = director.getCameraOffset();
    const allyBefore = director.getUnitTransform('ally_1');
    const foeBefore = director.getUnitTransform('foe_1');

    expect(particlesBefore).toBeGreaterThan(0);
    expect(hitstopBefore).toBeGreaterThan(0);

    director.skipBossIntro();

    expect(director.getActiveEffectCount()).toBe(effectsBefore - 1);
    expect(director.getActiveParticleCount()).toBe(particlesBefore);
    expect(director.getHitstopRemainingMs()).toBe(hitstopBefore);
    expect(director.getCameraOffset()).toEqual(cameraBefore);
    expect(director.getUnitTransform('ally_1')).toEqual(allyBefore);
    expect(director.getUnitTransform('foe_1')).toEqual(foeBefore);

    // Second skipBossIntro() when no boss_intro is active must be a pure no-op.
    director.skipBossIntro();
    expect(director.getActiveEffectCount()).toBe(effectsBefore - 1);
    expect(director.getActiveParticleCount()).toBe(particlesBefore);

    // Subsequent draw omits boss vignette/banner while keeping the crit callout & particles intact.
    director.update(0.08);
    const rec = createRecordingCanvas2D();
    director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(rec, VIEWPORT.width, VIEWPORT.height);
    expect(rec.texts.some((t) => t.text === '镇庭巨像')).toBe(false);
    expect(rec.fillRects.some((r) => r.w === VIEWPORT.width && r.h === VIEWPORT.height)).toBe(false);
    expect(rec.texts.some((t) => t.text.includes('75'))).toBe(true);
  });

  it('clear() resets all state to zero and leaves the director cleanly reusable', () => {
    const director = new BattleVfxDirector();
    director.trigger(makeEvent({ id: 'ev_clr_boss', kind: 'boss_intro', sourceId: null, targetId: null, label: '镇庭首领' }));
    director.trigger(makeEvent({ id: 'ev_clr_break', kind: 'shield_break', targetId: 'foe_1' }));
    director.trigger(makeEvent({ id: 'ev_clr_hit', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }));

    expect(director.getActiveEffectCount()).toBeGreaterThan(0);
    expect(director.getActiveParticleCount()).toBeGreaterThan(0);
    expect(director.getHitstopRemainingMs()).toBeGreaterThan(0);
    expect(Math.hypot(director.getCameraOffset().x, director.getCameraOffset().y)).toBeGreaterThan(0);

    director.clear();

    expect(director.getActiveEffectCount()).toBe(0);
    expect(director.getActiveParticleCount()).toBe(0);
    expect(director.getHitstopRemainingMs()).toBe(0);
    expect(director.getCameraOffset()).toEqual({ x: 0, y: 0 });
    expect(director.getUnitTransform('ally_1')).toEqual(IDENTITY_TRANSFORM);
    expect(director.getUnitTransform('foe_1')).toEqual(IDENTITY_TRANSFORM);

    const emptyRec = createRecordingCanvas2D();
    director.draw(emptyRec.ctx, VIEWPORT.width, VIEWPORT.height);
    assertFrameInvariants(emptyRec, VIEWPORT.width, VIEWPORT.height);
    expect(emptyRec.ops).toEqual(['save', 'restore']);

    // Reusable after clear().
    director.trigger(makeEvent({ id: 'ev_after_clear', kind: 'heal', targetId: 'ally_1', value: 22 }));
    expect(director.getActiveParticleCount()).toBe(9);
    director.update(0.8);
    expect(director.getActiveEffectCount()).toBe(0);
    expect(director.getActiveParticleCount()).toBe(0);
  });
});

describe('BattleVfxDirector — Deterministic visual RNG', () => {
  it('produces byte-for-byte identical recorded Canvas2D draw sequences and camera offsets across two fresh directors (and after clear())', () => {
    const dirA = new BattleVfxDirector();
    const dirB = new BattleVfxDirector();
    const dirCleared = new BattleVfxDirector();

    // Advance dirCleared's internal particleCursor & state heavily, then clear() to verify full deterministic reset.
    for (let i = 0; i < 6; i++) {
      dirCleared.trigger(makeEvent({ id: `warmup_${i}`, kind: 'shield_break' }));
    }
    dirCleared.update(0.05);
    dirCleared.clear();

    const timeline: readonly {
      readonly frame: number;
      readonly event: BattleEventView;
      readonly ctx?: VfxTriggerContext;
    }[] = [
      {
        frame: 0,
        event: makeEvent({ id: 'det_01_boss', kind: 'boss_intro', sourceId: null, targetId: null, label: '第 3 层 · 镇碑首领' }),
      },
      {
        frame: 3,
        event: makeEvent({ id: 'det_02_hit', kind: 'hit', value: 44, effectiveness: 'advantage' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyBack, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
      },
      {
        frame: 7,
        event: makeEvent({ id: 'det_03_break', kind: 'shield_break', value: null }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      },
      {
        frame: 12,
        event: makeEvent({ id: 'det_04_weak', kind: 'weakness_add', value: 2 }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      },
      {
        frame: 16,
        event: makeEvent({ id: 'det_05_crit', kind: 'crit', value: 92, effectiveness: 'advantage' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
      },
      {
        frame: 22,
        event: makeEvent({ id: 'det_06_heal', kind: 'heal', targetId: 'ally_1', value: 25 }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.allyFront },
      },
      {
        frame: 26,
        event: makeEvent({ id: 'det_07_swap', kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2', value: 1 }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.allyBack },
      },
      {
        frame: 30,
        event: makeEvent({ id: 'det_08_bind_try', kind: 'bind_attempt', targetId: 'foe_1', value: 70 }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 70 },
      },
      {
        frame: 40,
        event: makeEvent({ id: 'det_09_bind_ok', kind: 'bind_success', targetId: 'foe_1', value: 70 }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: { x: 1060, y: 24 } },
      },
      {
        frame: 45,
        event: makeEvent({ id: 'det_10_miss', kind: 'miss', targetId: 'ally_2', value: null }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.allyFront },
      },
      {
        frame: 48,
        event: makeEvent({ id: 'det_11_bind_fail', kind: 'bind_fail_rage', targetId: 'foe_1', value: 30 }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      },
    ];

    let totalOpsCompared = 0;
    for (let frame = 0; frame < 80; frame++) {
      for (const item of timeline) {
        if (item.frame === frame) {
          dirA.trigger(item.event, item.ctx);
          dirB.trigger(item.event, item.ctx);
          dirCleared.trigger(item.event, item.ctx);
        }
      }

      const recA = createRecordingCanvas2D();
      const recB = createRecordingCanvas2D();
      const recCleared = createRecordingCanvas2D();
      dirA.draw(recA.ctx, VIEWPORT.width, VIEWPORT.height);
      dirB.draw(recB.ctx, VIEWPORT.width, VIEWPORT.height);
      dirCleared.draw(recCleared.ctx, VIEWPORT.width, VIEWPORT.height);

      assertFrameInvariants(recA, VIEWPORT.width, VIEWPORT.height);
      expect(recA.ops).toEqual(recB.ops);
      expect(recA.ops).toEqual(recCleared.ops);
      expect(dirA.getCameraOffset()).toEqual(dirB.getCameraOffset());
      expect(dirA.getCameraOffset()).toEqual(dirCleared.getCameraOffset());
      expect(dirA.getUnitTransform('ally_1')).toEqual(dirB.getUnitTransform('ally_1'));
      expect(dirA.getUnitTransform('foe_1')).toEqual(dirB.getUnitTransform('foe_1'));
      expect(dirA.getActiveEffectCount()).toBe(dirB.getActiveEffectCount());
      expect(dirA.getActiveParticleCount()).toBe(dirB.getActiveParticleCount());
      expect(dirA.getHitstopRemainingMs()).toBe(dirB.getHitstopRemainingMs());
      totalOpsCompared += recA.ops.length;

      dirA.update(0.02);
      dirB.update(0.02);
      dirCleared.update(0.02);
    }

    expect(totalOpsCompared).toBeGreaterThan(2000);
  });

  it('produces distinct visual sequences for different event.id seeds', () => {
    const dirA = new BattleVfxDirector();
    const dirB = new BattleVfxDirector();

    dirA.trigger(makeEvent({ id: 'seed_alpha_001', kind: 'crit', value: 60 }));
    dirB.trigger(makeEvent({ id: 'seed_beta_999', kind: 'crit', value: 60 }));

    dirA.update(0.09);
    dirB.update(0.09);

    const recA = createRecordingCanvas2D();
    const recB = createRecordingCanvas2D();
    dirA.draw(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dirB.draw(recB.ctx, VIEWPORT.width, VIEWPORT.height);

    expect(recA.ops).not.toEqual(recB.ops);
    expect(dirA.getCameraOffset()).not.toEqual(dirB.getCameraOffset());
  });
});

describe('BattleVfxDirector — Delayed beat VFX sync (StageEffect, CameraShake, Particles)', () => {
  it('holds strike_arc, echo_wave, particles, and camera shake silent at t=50ms when delayMs=200 and fires cleanly at t>=210ms without crossing jump', () => {
    const delayedCases: readonly {
      readonly kind: 'hit' | 'crit' | 'echo_discharge';
      readonly minParticles: number;
      readonly label: string;
    }[] = [
      { kind: 'hit', minParticles: 6, label: '' },
      { kind: 'crit', minParticles: 14, label: '' },
      { kind: 'echo_discharge', minParticles: 10, label: '回声 18' },
    ];

    for (const c of delayedCases) {
      const ev = makeEvent({
        id: `ev_delay_${c.kind}`,
        kind: c.kind,
        sourceId: 'foe_1',
        targetId: 'ally_1',
        value: 28,
        effectiveness: 'neutral',
        label: c.label,
      });
      const ctx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'fire',
        delayMs: 200,
      };

      // Director A crosses t=200ms with a large 160ms step (50ms -> 210ms);
      // Director B lands right on t=200ms then steps 10ms (200ms -> 210ms).
      const dirA = new BattleVfxDirector();
      const dirB = new BattleVfxDirector();
      dirA.trigger(ev, ctx);
      dirB.trigger(ev, ctx);

      // t=0ms: zero world draws and zero camera shake
      const rec0 = createRecordingCanvas2D();
      dirA.draw(rec0.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertFrameInvariants(rec0, VIEWPORT.width, VIEWPORT.height);
      expect(rec0.ops).toEqual(['save', 'restore']);
      expect(dirA.getCameraOffset()).toEqual({ x: 0, y: 0 });

      // t=50ms (< 200ms): still zero strike_arc / echo_wave / particle draws and zero camera shake
      dirA.update(0.05);
      const rec50 = createRecordingCanvas2D();
      dirA.draw(rec50.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertFrameInvariants(rec50, VIEWPORT.width, VIEWPORT.height);
      expect(rec50.ops).toEqual(['save', 'restore']);
      expect(rec50.arcs.length).toBe(0);
      expect(rec50.fills.length).toBe(0);
      expect(dirA.getCameraOffset()).toEqual({ x: 0, y: 0 });

      // Cross t=200ms to t=210ms: both StageEffect (strike_arc/echo_wave) + particles draw AND camera shakes
      dirA.update(0.16);
      dirB.update(0.2);
      dirB.update(0.01);

      const recA210 = createRecordingCanvas2D();
      const recB210 = createRecordingCanvas2D();
      dirA.draw(recA210.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      dirB.draw(recB210.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertFrameInvariants(recA210, VIEWPORT.width, VIEWPORT.height);
      assertFrameInvariants(recB210, VIEWPORT.width, VIEWPORT.height);

      expect(recA210.arcs.length).toBeGreaterThanOrEqual(2);
      expect(recA210.fills.length).toBeGreaterThanOrEqual(c.minParticles);
      const shake210 = dirA.getCameraOffset();
      expect(Math.hypot(shake210.x, shake210.y)).toBeGreaterThan(0.1);

      // Zero position jump on the frame crossing t=200ms: large crossing step matches exact boundary step byte-for-byte.
      expect(recA210.ops).toEqual(recB210.ops);
      expect(dirA.getCameraOffset()).toEqual(dirB.getCameraOffset());

      // Expires cleanly after full delayed lifetime
      dirA.update(1.0);
      expect(dirA.getActiveEffectCount()).toBe(0);
      expect(dirA.getActiveParticleCount()).toBe(0);
      expect(dirA.getCameraOffset()).toEqual({ x: 0, y: 0 });
    }
  });

  it('delays triggerUnitDefeat(..., 200) ash particles until t=200ms without freezing during Beat 0 hitstop or jumping on boundary crossing', () => {
    const pos = BATTLE_STAGE_SLOTS.foeFront;

    // 1. Standalone delayed defeat (delayMs=200) vs immediate defeat (delayMs=0)
    const delayed = new BattleVfxDirector();
    const immediate = new BattleVfxDirector();
    delayed.triggerUnitDefeat('foe_1', pos, 200);
    immediate.triggerUnitDefeat('foe_1', pos, 0);

    // At t=50ms: delayed emits zero particle draws and zero camera shake
    delayed.update(0.05);
    const rec50 = createRecordingCanvas2D();
    delayed.draw(rec50.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertFrameInvariants(rec50, VIEWPORT.width, VIEWPORT.height);
    expect(rec50.ops).toEqual(['save', 'restore']);
    expect(rec50.fills.length).toBe(0);
    expect(delayed.getCameraOffset()).toEqual({ x: 0, y: 0 });

    // Cross t=200ms in one 160ms jump to t=210ms (10ms active) vs immediate stepped 10ms:
    // byte-for-byte identical particle draws prove zero position jump across t=200ms!
    delayed.update(0.16);
    immediate.update(0.01);
    const recDelayed210 = createRecordingCanvas2D();
    const recImmediate10 = createRecordingCanvas2D();
    delayed.draw(recDelayed210.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    immediate.draw(recImmediate10.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertFrameInvariants(recDelayed210, VIEWPORT.width, VIEWPORT.height);
    expect(recDelayed210.fills.length).toBe(10);
    expect(recDelayed210.ops).toEqual(recImmediate10.ops);

    // 2. Beat 0 crit hitstop (75ms) must NOT freeze Beat 1 delayed effects/particles (delayMs=200)
    const combined = new BattleVfxDirector();
    combined.trigger(
      makeEvent({ id: 'beat0_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 80 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal', delayMs: 0 },
    );
    combined.trigger(
      makeEvent({ id: 'beat1_echo', kind: 'echo_discharge', sourceId: 'foe_2', targetId: 'ally_1', value: 16, label: '回声 16' }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeBack, targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 200 },
    );
    combined.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 200);
    expect(combined.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);

    // Advance 210ms total real time: Beat 1 echo_wave around allyFront must ALREADY be drawing (not delayed to 275ms by hitstop)
    combined.update(0.21);
    const recCombined = createRecordingCanvas2D();
    combined.draw(recCombined.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertFrameInvariants(recCombined, VIEWPORT.width, VIEWPORT.height);
    const drewNearAllyFront = recCombined.translates.some(
      (pt) => Math.hypot(pt.x - BATTLE_STAGE_SLOTS.allyFront.x, pt.y - BATTLE_STAGE_SLOTS.allyFront.y) < 30,
    );
    expect(drewNearAllyFront).toBe(true);
  });
});

describe('BattleVfxDirector — 2-Tier Callout Visual Hierarchy', () => {
  it('renders weakness_add minor callouts at 13px weight 600 with 560ms lifetime, alpha<=0.90, gentle scale-in, and strictly subordinate to disadvantage damage (17px, 720ms)', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'ev_minor_seal', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    dir.trigger(
      makeEvent({ id: 'ev_major_disadv', kind: 'hit', targetId: 'foe_1', value: 19, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
    );

    // At t=50ms (inside 0..120ms scale-in): compare fontSize, weight, strokeWidth, alpha, and scale
    dir.update(0.05);
    const rec50 = createRecordingCanvas2D();
    dir.draw(rec50.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertFrameInvariants(rec50, VIEWPORT.width, VIEWPORT.height);

    const minorFill = rec50.texts.find((t) => t.op === 'fillText' && t.text === '印 +1');
    const minorStroke = rec50.texts.find((t) => t.op === 'strokeText' && t.text === '印 +1');
    const disadvFill = rec50.texts.find((t) => t.op === 'fillText' && t.text === '19 阻▼');
    const disadvStroke = rec50.texts.find((t) => t.op === 'strokeText' && t.text === '19 阻▼');

    expect(minorFill).toBeDefined();
    expect(minorStroke).toBeDefined();
    expect(disadvFill).toBeDefined();
    expect(disadvStroke).toBeDefined();

    // Font sizes & weights: minor 600 13px (>=12px) strictly smaller & lighter than disadvantage 700 17px
    const minorPx = parseFontPx(minorFill!.font);
    const disadvPx = parseFontPx(disadvFill!.font);
    expect(minorPx).toBe(13);
    expect(minorPx).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    expect(disadvPx).toBe(17);
    expect(minorPx!).toBeLessThan(disadvPx!);
    expect(minorFill!.font.startsWith('600 13px ')).toBe(true);
    expect(disadvFill!.font.startsWith('700 17px ')).toBe(true);

    // Stroke width & opacity hierarchy
    expect(minorStroke!.lineWidth).toBeCloseTo(2.6, 4);
    expect(disadvStroke!.lineWidth).toBeGreaterThanOrEqual(3.5);
    expect(minorFill!.globalAlpha).toBeCloseTo(0.9, 4);
    expect(disadvFill!.globalAlpha).toBeCloseTo(1, 4);

    // Scale-in: minor stays within gentle [0.9, 1.0] (no 1.12 overshoot), while major overshoots > 1.0
    expect(rec50.scales.length).toBe(2);
    const minorScale = rec50.scales[0]!.x;
    const majorScale = rec50.scales[1]!.x;
    expect(minorScale).toBeGreaterThanOrEqual(0.9);
    expect(minorScale).toBeLessThanOrEqual(1.0);
    expect(majorScale).toBeGreaterThan(1.0);

    // At t=450ms (inside minor fade window 381..560ms): minor is fading yet still visible, major still full opacity
    dir.update(0.4);
    const rec450 = createRecordingCanvas2D();
    dir.draw(rec450.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertFrameInvariants(rec450, VIEWPORT.width, VIEWPORT.height);
    const minor450 = rec450.texts.find((t) => t.op === 'fillText' && t.text === '印 +1');
    const disadv450 = rec450.texts.find((t) => t.op === 'fillText' && t.text === '19 阻▼');
    expect(minor450).toBeDefined();
    expect(minor450!.globalAlpha).toBeGreaterThan(0.05);
    expect(minor450!.globalAlpha).toBeLessThan(0.9);
    expect(disadv450).toBeDefined();
    expect(disadv450!.globalAlpha).toBeCloseTo(1, 4);

    // At t=565ms (> 560ms minor lifetime, < 720ms major lifetime): minor cleared 160ms earlier while disadvantage damage remains
    dir.update(0.115);
    const rec565 = createRecordingCanvas2D();
    dir.draw(rec565.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertFrameInvariants(rec565, VIEWPORT.width, VIEWPORT.height);
    expect(rec565.texts.some((t) => t.text === '印 +1')).toBe(false);
    expect(rec565.texts.some((t) => t.text === '19 阻▼')).toBe(true);

    // At t=725ms (> 720ms): major callout also expires cleanly
    dir.update(0.16);
    expect(dir.getActiveEffectCount()).toBe(0);

    // Reduced motion keeps minor callouts at scale(1,1) with 600 13px and alpha <= 0.90
    const rmDir = new BattleVfxDirector({ reducedMotion: true });
    rmDir.trigger(
      makeEvent({ id: 'ev_minor_rm', kind: 'weakness_add', targetId: 'foe_1', value: 2 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    rmDir.update(0.2);
    const recRm = createRecordingCanvas2D();
    rmDir.draw(recRm.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertFrameInvariants(recRm, VIEWPORT.width, VIEWPORT.height);
    const rmMinor = recRm.texts.find((t) => t.op === 'fillText' && t.text === '弱+2');
    expect(rmMinor).toBeDefined();
    expect(rmMinor!.font.startsWith('600 13px ')).toBe(true);
    expect(rmMinor!.globalAlpha).toBeCloseTo(0.9, 4);
    expect(recRm.scales).toEqual([{ x: 1, y: 1 }]);
  });
});

describe('BattleVfxDirector — R10 Delayed-Beat Sync, Defeat/Bind Hold, Whisper Exclusion & Prewarm', () => {
  it('R10 #1: forwards delayMs across all 9 delayed-beat event kinds, defers Beat 1+ hitstop without freezing Beat 0, syncs delayed callouts, discards superseded negative-age callouts on beginTurnStep(), and buckets coalescing cleanly', () => {
    // 1. All 9 delayed-beat kinds remain completely silent (world, overlay, camera, hitstop, unit transform)
    //    at t=0ms & t=50ms when delayMs=200, and activate cleanly at t>=210ms.
    const delayedBeatKinds: readonly {
      readonly kind:
        | 'hit'
        | 'crit'
        | 'miss'
        | 'shield_break'
        | 'weakness_add'
        | 'corrode_tick'
        | 'echo_discharge'
        | 'ember_recoil'
        | 'heal';
      readonly value: number | null;
      readonly label: string;
      readonly expectedText: string;
      readonly expectedHitstopMs: number;
    }[] = [
      { kind: 'hit', value: 26, label: '', expectedText: '26', expectedHitstopMs: VFX_TIMING_MS.hitstopLight },
      { kind: 'crit', value: 64, label: '', expectedText: '64 暴击', expectedHitstopMs: VFX_TIMING_MS.hitstopCrit },
      { kind: 'miss', value: null, label: '', expectedText: '闪避', expectedHitstopMs: 0 },
      { kind: 'shield_break', value: null, label: '', expectedText: '破盾', expectedHitstopMs: VFX_TIMING_MS.hitstopBreak },
      { kind: 'weakness_add', value: 2, label: '印 +2', expectedText: '印 +2', expectedHitstopMs: 0 },
      { kind: 'corrode_tick', value: 7, label: '蚀 -7', expectedText: '蚀 -7', expectedHitstopMs: 0 },
      { kind: 'echo_discharge', value: 15, label: '回声 15', expectedText: '回声 15', expectedHitstopMs: VFX_TIMING_MS.hitstopLight },
      { kind: 'ember_recoil', value: 6, label: '燃血 -6', expectedText: '燃血 -6', expectedHitstopMs: 0 },
      { kind: 'heal', value: 22, label: '', expectedText: '+22', expectedHitstopMs: 0 },
    ];

    for (const c of delayedBeatKinds) {
      const dir = new BattleVfxDirector();
      dir.trigger(
        makeEvent({
          id: `r10_delay_${c.kind}`,
          kind: c.kind,
          sourceId: 'foe_1',
          targetId: 'ally_1',
          value: c.value,
          effectiveness: 'neutral',
          label: c.label,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.foeFront,
          targetPos: BATTLE_STAGE_SLOTS.allyFront,
          element: 'water',
          delayMs: 200,
        },
      );

      // t=0ms & t=50ms: zero world draws, zero overlay texts, zero hitstop, zero camera shake, identity unit transforms.
      for (const dt of [0, 0.05]) {
        if (dt > 0) dir.update(dt);
        const worldRec = createRecordingCanvas2D();
        const overlayRec = createRecordingCanvas2D();
        dir.draw(worldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        dir.draw(overlayRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        assertFrameInvariants(worldRec, VIEWPORT.width, VIEWPORT.height);
        assertFrameInvariants(overlayRec, VIEWPORT.width, VIEWPORT.height);
        expect(worldRec.ops, `${c.kind} world should stay silent before delayMs`).toEqual(['save', 'restore']);
        expect(overlayRec.texts, `${c.kind} overlay callout should stay silent before delayMs`).toEqual([]);
        expect(dir.getHitstopRemainingMs(), `${c.kind} must not fire hitstop before delayMs`).toBe(0);
        expect(dir.getCameraOffset(), `${c.kind} must not shake before delayMs`).toEqual({ x: 0, y: 0 });
        expect(dir.getUnitTransform('ally_1'), `${c.kind} target transform must stay identity before delayMs`).toEqual(
          IDENTITY_TRANSFORM,
        );
      }

      // Advance exactly to t=200ms: deferred hitstop activates with full budget when applicable.
      dir.update(0.15);
      expect(dir.getHitstopRemainingMs(), `${c.kind} deferred hitstop at t=200ms`).toBe(c.expectedHitstopMs);

      // Advance to t=210ms: both world VFX and delayed callout render visibly.
      dir.update(0.01);
      const world210 = createRecordingCanvas2D();
      const overlay210 = createRecordingCanvas2D();
      dir.draw(world210.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      dir.draw(overlay210.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertFrameInvariants(world210, VIEWPORT.width, VIEWPORT.height);
      assertFrameInvariants(overlay210, VIEWPORT.width, VIEWPORT.height);
      expect(world210.ops.length, `${c.kind} world VFX should draw at t=210ms`).toBeGreaterThan(2);
      expect(
        overlay210.texts.some((t) => t.text === c.expectedText),
        `${c.kind} should draw delayed callout "${c.expectedText}" at t=210ms`,
      ).toBe(true);

      // Clean full expiry.
      dir.update(1.2);
      expect(dir.getActiveEffectCount(), `${c.kind} should expire cleanly`).toBe(0);
      expect(dir.getActiveParticleCount(), `${c.kind} particles should expire cleanly`).toBe(0);
      expect(dir.getHitstopRemainingMs(), `${c.kind} hitstop should expire cleanly`).toBe(0);
    }

    // 2. Beat 1 shield_break (95ms) + crit (75ms) must NOT freeze Beat 0 neutral hit (45ms),
    //    must advance cleanly across Beat 0 hitstop, and must fire max(75, 95) = 95ms at t=200ms.
    const beatDir = new BattleVfxDirector();
    beatDir.trigger(
      makeEvent({ id: 'r10_b0_hit', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 18, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal', delayMs: 0 },
    );
    beatDir.trigger(
      makeEvent({ id: 'r10_b1_crit', kind: 'crit', sourceId: 'foe_1', targetId: 'ally_1', value: 41 }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, element: 'fire', delayMs: 200 },
    );
    beatDir.trigger(
      makeEvent({ id: 'r10_b1_break', kind: 'shield_break', sourceId: 'foe_1', targetId: 'ally_1', value: null }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 200 },
    );
    expect(beatDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopLight);

    // At t=50ms: Beat 0 hitstop ended; Beat 1 callouts still hidden.
    beatDir.update(0.05);
    expect(beatDir.getHitstopRemainingMs()).toBe(0);
    const beatOverlay50 = createRecordingCanvas2D();
    beatDir.draw(beatOverlay50.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(beatOverlay50.texts.some((t) => t.text === '18')).toBe(true);
    expect(beatOverlay50.texts.some((t) => t.text === '41 暴击')).toBe(false);
    expect(beatOverlay50.texts.some((t) => t.text === '破盾')).toBe(false);

    // At t=200ms: deferred hitstop fires with Math.max(75, 95) = 95ms (not shifted by Beat 0's 45ms hitstop).
    beatDir.update(0.15);
    expect(beatDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopBreak);
    beatDir.update(0.01);
    const beatOverlay210 = createRecordingCanvas2D();
    beatDir.draw(beatOverlay210.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(beatOverlay210.texts.some((t) => t.text === '41 暴击')).toBe(true);
    expect(beatOverlay210.texts.some((t) => t.text === '破盾')).toBe(true);

    // clear() must discard queued pending delayed hitstops.
    const clearPendingDir = new BattleVfxDirector();
    clearPendingDir.trigger(
      makeEvent({ id: 'r10_clr_break', kind: 'shield_break', targetId: 'ally_1', value: null }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 200 },
    );
    clearPendingDir.update(0.05);
    clearPendingDir.clear();
    clearPendingDir.update(0.16);
    expect(clearPendingDir.getHitstopRemainingMs()).toBe(0);

    // 3. beginTurnStep() fast-fades active prior-turn Beat 0 callouts, discards unshown prior-turn
    //    negative-age Beat 1 callouts, and lets the new turn's delayed Beat 1 render cleanly on schedule.
    const stepDir = new BattleVfxDirector();
    stepDir.trigger(
      makeEvent({ id: 'r10_step_b0', kind: 'hit', targetId: 'foe_1', value: 18, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    stepDir.trigger(
      makeEvent({ id: 'r10_step_b1', kind: 'hit', targetId: 'ally_1', value: 24, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 200 },
    );
    stepDir.update(0.05);
    stepDir.beginTurnStep();
    stepDir.trigger(
      makeEvent({ id: 'r10_step_t2_b1', kind: 'hit', targetId: 'ally_1', value: 31, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 200 },
    );

    // At t=100ms: both superseded Turn 1 Beat 1 ('24') and new Turn 2 Beat 1 ('31') are silent.
    stepDir.update(0.05);
    const stepRec100 = createRecordingCanvas2D();
    stepDir.draw(stepRec100.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(stepRec100.texts.some((t) => t.text === '24')).toBe(false);
    expect(stepRec100.texts.some((t) => t.text === '31')).toBe(false);

    // At t=260ms: prior-turn Beat 0 ('18') expired from fast-fade, superseded prior-turn Beat 1 ('24')
    // was discarded and never pops up, while new Turn 2 Beat 1 ('31') renders at full opacity!
    stepDir.update(0.16);
    const stepRec260 = createRecordingCanvas2D();
    stepDir.draw(stepRec260.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(stepRec260.texts.some((t) => t.text === '18')).toBe(false);
    expect(stepRec260.texts.some((t) => t.text === '24')).toBe(false);
    const b1Fill = stepRec260.texts.find((t) => t.op === 'fillText' && t.text === '31');
    expect(b1Fill).toBeDefined();
    expect(b1Fill!.globalAlpha).toBeCloseTo(1, 4);

    // 4. Coalescing respects delay buckets: Beat 0 and Beat 1 do NOT merge across beats, while same-beat Beat 1 stacks DO merge cleanly.
    const coalDir = new BattleVfxDirector();
    coalDir.trigger(
      makeEvent({ id: 'r10_c0_seal', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    coalDir.trigger(
      makeEvent({ id: 'r10_c1_seal_a', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 200 },
    );
    coalDir.trigger(
      makeEvent({ id: 'r10_c1_seal_b', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 200 },
    );
    coalDir.trigger(
      makeEvent({ id: 'r10_c0_hit', kind: 'hit', targetId: 'foe_2', value: 9, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, delayMs: 0 },
    );
    coalDir.trigger(
      makeEvent({ id: 'r10_c1_hit_a', kind: 'hit', targetId: 'foe_2', value: 9, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, delayMs: 200 },
    );
    coalDir.trigger(
      makeEvent({ id: 'r10_c1_hit_b', kind: 'hit', targetId: 'foe_2', value: 9, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, delayMs: 200 },
    );

    // At t=50ms: only Beat 0 callouts ('印 +1' and '9 阻▼') render — Beat 1 never merged into Beat 0.
    coalDir.update(0.05);
    const coal50 = createRecordingCanvas2D();
    coalDir.draw(coal50.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    const fillTexts50 = coal50.texts.filter((t) => t.op === 'fillText').map((t) => t.text).sort();
    expect(fillTexts50).toEqual(['9 阻▼', '印 +1']);

    // At t=210ms: Beat 1 same-beat callouts coalesce cleanly into '印 +2' and '9 阻▼ ×2' alongside Beat 0!
    coalDir.update(0.16);
    const coal210 = createRecordingCanvas2D();
    coalDir.draw(coal210.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    const fillTexts210 = coal210.texts.filter((t) => t.op === 'fillText').map((t) => t.text).sort();
    expect(fillTexts210).toEqual(['9 阻▼', '9 阻▼ ×2', '印 +1', '印 +2']);
  });

  it('R10 #2: holds bind_dissolve (alpha=0, scale=0.25) through 880ms and defeat_fade terminal collapse through 900ms with Beat 0 hitstop freeze & Beat 1 hitstop bypass', () => {
    // 1. bind_dissolve progresses across 0..430ms and holds alpha=0, scale=0.25 through 880ms (>= 820ms battle outro).
    const bindDir = new BattleVfxDirector();
    bindDir.trigger(
      makeEvent({ id: 'r10_bind_ok', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: { x: 1060, y: 24 } },
    );
    bindDir.update(0.215); // mid-dissolve
    const midBind = bindDir.getUnitTransform('foe_1');
    expect(midBind.alpha).toBeGreaterThan(0);
    expect(midBind.alpha).toBeLessThan(1);
    expect(midBind.scaleX).toBeGreaterThan(0.25);
    expect(midBind.scaleX).toBeLessThan(1);

    // At t=440ms, t=650ms, t=820ms, t=870ms: stays completely dissolved without popping back!
    for (const dt of [0.225, 0.21, 0.17, 0.05]) {
      bindDir.update(dt);
      const held = bindDir.getUnitTransform('foe_1');
      expect(held.alpha).toBeCloseTo(0, 5);
      expect(held.scaleX).toBeCloseTo(0.25, 5);
      expect(held.scaleY).toBeCloseTo(0.25, 5);
      expect(held.offsetY).toBeCloseTo(-10, 5);
    }

    // After 880ms (t=900ms): expires cleanly back to identity.
    bindDir.update(0.03);
    expect(bindDir.getUnitTransform('foe_1')).toEqual(IDENTITY_TRANSFORM);
    expect(bindDir.getActiveEffectCount()).toBe(0);

    // 2. Beat 0 lethal crit holds defeat_fade during Beat 0 hitstop (75ms), collapses over 380ms,
    //    and holds terminal collapsed pose (offsetY: +27, scaleX: 0.86, scaleY: 0.68, alpha: 0.22) through 900ms.
    const beat0Defeat = new BattleVfxDirector();
    beat0Defeat.trigger(
      makeEvent({ id: 'r10_lethal_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 99 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', delayMs: 0 },
    );
    beat0Defeat.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0);

    // At t=50ms (< 75ms hitstop): defeat_fade is frozen at age 0 (zero downward collapse yet, alpha still 1).
    beat0Defeat.update(0.05);
    expect(beat0Defeat.getHitstopRemainingMs()).toBeGreaterThan(0);
    const frozenDefeat = beat0Defeat.getUnitTransform('foe_1');
    expect(frozenDefeat.isFainting).toBe(true);
    expect(frozenDefeat.alpha).toBeCloseTo(1, 5);
    expect(frozenDefeat.offsetY).toBeCloseTo(0, 5);

    // Advance 25ms (hitstop finishes at t=75ms) + 400ms sim time (t=475ms, past 380ms collapse) -> terminal pose held!
    beat0Defeat.update(0.425);
    const heldDefeat400 = beat0Defeat.getUnitTransform('foe_1');
    expect(heldDefeat400.isFainting).toBe(true);
    expect(heldDefeat400.offsetY).toBeCloseTo(27, 4);
    expect(heldDefeat400.scaleX).toBeCloseTo(0.86, 4);
    expect(heldDefeat400.scaleY).toBeCloseTo(0.68, 4);
    expect(heldDefeat400.alpha).toBeCloseTo(0.22, 4);

    // Still holding terminal collapsed pose at 850ms sim time (well past 740ms battle outro)!
    beat0Defeat.update(0.45);
    const heldDefeat850 = beat0Defeat.getUnitTransform('foe_1');
    expect(heldDefeat850.isFainting).toBe(true);
    expect(heldDefeat850.offsetY).toBeCloseTo(27, 4);
    expect(heldDefeat850.scaleX).toBeCloseTo(0.86, 4);
    expect(heldDefeat850.scaleY).toBeCloseTo(0.68, 4);
    expect(heldDefeat850.alpha).toBeCloseTo(0.22, 4);

    // After 900ms sim time (t=995ms total): expires cleanly back to identity.
    beat0Defeat.update(0.07);
    expect(beat0Defeat.getUnitTransform('foe_1')).toEqual(IDENTITY_TRANSFORM);
    expect(beat0Defeat.getActiveEffectCount()).toBe(0);

    // 3. Beat 1 delayed defeat (delayMs=200) bypasses Beat 0 hitstop (75ms) and holds terminal pose through 200+900=1100ms.
    const beat1Defeat = new BattleVfxDirector();
    beat1Defeat.trigger(
      makeEvent({ id: 'r10_b0_crit_for_b1', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 88 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal', delayMs: 0 },
    );
    beat1Defeat.triggerUnitDefeat('foe_2', BATTLE_STAGE_SLOTS.foeBack, 200);
    beat1Defeat.update(0.22); // 220ms real time -> activeAge = 20ms (not delayed to 275ms by Beat 0 hitstop!)
    const b1Start = beat1Defeat.getUnitTransform('foe_2');
    expect(b1Start.isFainting).toBe(true);
    expect(b1Start.offsetY).toBeGreaterThan(0);

    // At t=1050ms (850ms after Beat 1 defeat start): still holds exact terminal collapsed pose.
    beat1Defeat.update(0.83);
    const b1Held = beat1Defeat.getUnitTransform('foe_2');
    expect(b1Held.isFainting).toBe(true);
    expect(b1Held.offsetY).toBeCloseTo(27, 4);
    expect(b1Held.scaleX).toBeCloseTo(0.86, 4);
    expect(b1Held.scaleY).toBeCloseTo(0.68, 4);
    expect(b1Held.alpha).toBeCloseTo(0.22, 4);

    // At t=1120ms (> 200+900ms): expires cleanly.
    beat1Defeat.update(0.07);
    expect(beat1Defeat.getUnitTransform('foe_2')).toEqual(IDENTITY_TRANSFORM);
  });

  it('R10 #8.3: excludes top-left .nc-whisper-bar (x < 436, y < 90) from battle VFX callouts across full flight in normal & reducedMotion modes', () => {
    for (const reducedMotion of [false, true]) {
      const dir = new BattleVfxDirector({ reducedMotion });
      const topLeftCases: readonly { readonly id: string; readonly kind: 'weakness_add' | 'hit'; readonly label: string; readonly value: number; readonly pos: Point2D }[] = [
        { id: 'w1', kind: 'weakness_add', label: '鸣 +1', value: 1, pos: BATTLE_STAGE_SLOTS.allyBackSlots[0] },
        { id: 'w2', kind: 'weakness_add', label: '弱+1', value: 1, pos: BATTLE_STAGE_SLOTS.allyBackSlots[0] },
        { id: 'w3', kind: 'hit', label: '', value: 16, pos: BATTLE_STAGE_SLOTS.allyBackSlots[0] },
        { id: 'w4', kind: 'weakness_add', label: '蚀 +2', value: 2, pos: { x: 180, y: 120 } },
        { id: 'w5', kind: 'weakness_add', label: '烬 +1', value: 1, pos: { x: 320, y: 112 } },
      ];
      for (const c of topLeftCases) {
        dir.trigger(
          makeEvent({ id: `r10_wh_${reducedMotion}_${c.id}`, kind: c.kind, targetId: `u_${c.id}`, value: c.value, label: c.label }),
          { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: c.pos, element: 'water' },
        );
      }

      // Sample every 20ms across the full 0..720ms callout rise/fade lifetime.
      for (let t = 0; t <= 720; t += 20) {
        const rec = createRecordingCanvas2D();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        assertFrameInvariants(rec, VIEWPORT.width, VIEWPORT.height);

        const fillTexts = rec.texts.filter((item) => item.op === 'fillText');
        // Each overlay callout emits a translate(drawX, drawY) right before fillText.
        expect(rec.translates.length).toBe(fillTexts.length);
        for (let i = 0; i < fillTexts.length; i++) {
          const item = fillTexts[i]!;
          const pt = rec.translates[i]!;
          const fs = parseFontPx(item.font) ?? 13;
          const halfW = Math.max(24, Math.ceil(item.text.length * fs * 0.45));
          const halfH = Math.ceil(fs * 0.52);
          const hitsWhisperBar = pt.x - halfW < 436 && pt.y - halfH < 90;
          expect(
            hitsWhisperBar,
            `reducedMotion=${reducedMotion} t=${t}ms "${item.text}" at (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}) collided with .nc-whisper-bar (x<436, y<90)`,
          ).toBe(false);
        }
        dir.update(0.02);
      }
    }
  });

  it('Prewarm helper pre-allocates & rasterizes bossVignetteCache ahead of boss_intro so entering a boss battle has zero mid-frame allocation/gradient cost', () => {
    // 1. Safe no-op when document is undefined (headless Node environment) and on non-positive/NaN sizes.
    const headlessDir = new BattleVfxDirector();
    expect(typeof headlessDir.prewarm).toBe('function');
    expect(() => headlessDir.prewarm()).not.toThrow();
    expect(() => headlessDir.prewarm(0, -10)).not.toThrow();
    expect(() => headlessDir.prewarm(Number.NaN, 720)).not.toThrow();

    // 2. With DOM canvas available, prewarm() rasterizes once, survives clear(), and boss_intro draws from cache with 0 mid-frame allocations.
    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    let createdCanvases = 0;
    let offscreenRadialGradients = 0;
    let offscreenFillRects = 0;
    const fakeDocument = {
      createElement(tag: string) {
        if (tag.toLowerCase() === 'canvas') {
          createdCanvases += 1;
          return {
            width: 0,
            height: 0,
            getContext(kind: string) {
              if (kind !== '2d') return null;
              return {
                fillStyle: '',
                clearRect() {},
                fillRect() {
                  offscreenFillRects += 1;
                },
                createRadialGradient() {
                  offscreenRadialGradients += 1;
                  return { addColorStop() {} };
                },
              };
            },
          };
        }
        return {};
      },
    };
    Object.defineProperty(globalThis, 'document', {
      value: fakeDocument,
      configurable: true,
      writable: true,
    });
    try {
      const dir = new BattleVfxDirector();
      dir.prewarm(); // default 1280x720
      expect(createdCanvases).toBe(1);
      expect(offscreenRadialGradients).toBe(1);
      expect(offscreenFillRects).toBe(1);

      // Idempotent second prewarm at same dimensions allocates nothing new.
      dir.prewarm(1280, 720);
      expect(createdCanvases).toBe(1);
      expect(offscreenRadialGradients).toBe(1);

      // Regular battle clear() preserves prewarmed cache so boss battle later still hits cache!
      dir.clear();

      // Entering boss battle draws cached vignette via drawImage with ZERO new canvas/gradient allocations.
      dir.trigger(
        makeEvent({
          id: 'r10_boss_prewarm',
          kind: 'boss_intro',
          sourceId: null,
          targetId: null,
          label: '第 3 层 · 镇碑兽尊',
        }),
      );
      dir.update(0.2);

      let drawImageCalls = 0;
      const rec = createRecordingCanvas2D();
      (rec.ctx as unknown as { drawImage: (...args: unknown[]) => void }).drawImage = () => {
        drawImageCalls += 1;
      };
      dir.draw(rec.ctx, 1280, 720, 'overlay');
      assertFrameInvariants(rec, 1280, 720);

      expect(drawImageCalls).toBe(1);
      expect(createdCanvases).toBe(1);
      expect(offscreenRadialGradients).toBe(1);
      expect(rec.ops.some((op) => op.startsWith('radialGradient('))).toBe(false);
    } finally {
      if (prevDocDesc) {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      } else {
        Reflect.deleteProperty(globalThis, 'document');
      }
    }
  });
});

describe('BattleVfxDirector — R11 Delayed-Beat Hitstop Freeze & Superseded Callout Cleanup', () => {
  it('R11 P1-2: freezes delayed-beat lunge, recoil, stage effects, particles, and defeat_fade during that delayed beat\'s own hitstop (including mid-step crossing) while advancing pre-start countdown in real time', () => {
    const delayedHitstopCases: readonly {
      readonly kind: 'hit' | 'crit' | 'shield_break' | 'echo_discharge';
      readonly hasLunge: boolean;
      readonly expectedHitstopMs: number;
      readonly label: string;
    }[] = [
      { kind: 'hit', hasLunge: true, expectedHitstopMs: VFX_TIMING_MS.hitstopLight, label: '' },
      { kind: 'crit', hasLunge: true, expectedHitstopMs: VFX_TIMING_MS.hitstopCrit, label: '' },
      { kind: 'shield_break', hasLunge: false, expectedHitstopMs: VFX_TIMING_MS.hitstopBreak, label: '' },
      { kind: 'echo_discharge', hasLunge: false, expectedHitstopMs: VFX_TIMING_MS.hitstopLight, label: '回声 18' },
    ];

    // 1. Every hitstop-bearing delayed event freezes its own motions, stage effect, and particles during Beat 1 hitstop,
    //    even after Beat 0 had its own hitstop that must NOT stall Beat 1's 200ms countdown.
    for (const c of delayedHitstopCases) {
      const dir = new BattleVfxDirector();
      // Beat 0 hit on ally_1 -> foe_1 (45ms hitstop, settles well before Beat 1)
      dir.trigger(
        makeEvent({
          id: `r11_b0_${c.kind}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 16,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'metal',
          delayMs: 0,
        },
      );
      // Beat 1 event on foe_2 -> ally_2 at delayMs=200 (distinct unit IDs so transforms are unmixed)
      dir.trigger(
        makeEvent({
          id: `r11_b1_${c.kind}`,
          kind: c.kind,
          sourceId: 'foe_2',
          targetId: 'ally_2',
          value: 34,
          effectiveness: 'neutral',
          label: c.label,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.foeBack,
          targetPos: BATTLE_STAGE_SLOTS.allyBack,
          element: 'fire',
          delayMs: 200,
        },
      );

      // t=190ms: Beat 1 still in pre-start countdown (not yet started, not delayed by Beat 0's 45ms hitstop)
      dir.update(0.19);
      expect(dir.getHitstopRemainingMs(), `${c.kind} no hitstop at 190ms`).toBe(0);
      expect(dir.getUnitTransform('foe_2'), `${c.kind} source idle at 190ms`).toEqual(IDENTITY_TRANSFORM);
      expect(dir.getUnitTransform('ally_2'), `${c.kind} target idle at 190ms`).toEqual(IDENTITY_TRANSFORM);

      // t=200ms: Beat 1 lands right on schedule with its full hitstop budget!
      dir.update(0.01);
      expect(dir.getHitstopRemainingMs(), `${c.kind} Beat 1 hitstop fires at 200ms`).toBe(c.expectedHitstopMs);

      const srcAt200 = dir.getUnitTransform('foe_2');
      const tgtAt200 = dir.getUnitTransform('ally_2');
      if (c.hasLunge) {
        expect(Math.hypot(srcAt200.offsetX, srcAt200.offsetY), `${c.kind} lunge snapped at 200ms`).toBeGreaterThan(0);
      }
      expect(Math.hypot(tgtAt200.offsetX, tgtAt200.offsetY), `${c.kind} recoil snapped at 200ms`).toBeGreaterThan(0);

      // Step a standalone Beat-1-only director in parallel to verify world draw ops (StageEffect + particles)
      // are 100% frozen byte-for-byte during Beat 1 hitstop (no Beat 0 particles muddying the snapshot).
      const solo = new BattleVfxDirector();
      solo.trigger(
        makeEvent({
          id: `r11_solo_${c.kind}`,
          kind: c.kind,
          sourceId: 'foe_2',
          targetId: 'ally_2',
          value: 34,
          effectiveness: 'neutral',
          label: c.label,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.foeBack,
          targetPos: BATTLE_STAGE_SLOTS.allyBack,
          element: 'fire',
          delayMs: 200,
        },
      );
      solo.update(0.2);
      const soloAt200 = createRecordingCanvas2D();
      solo.draw(soloAt200.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertFrameInvariants(soloAt200, VIEWPORT.width, VIEWPORT.height);
      expect(soloAt200.ops.length, `${c.kind} world VFX visible at t=200ms`).toBeGreaterThan(2);

      // Advance 30ms into Beat 1's hitstop (t=230ms < 200 + 45/75/95ms):
      // motions, StageEffect, and particles MUST stay strictly frozen at their t=200ms frame-0 pose!
      dir.update(0.03);
      solo.update(0.03);
      expect(dir.getHitstopRemainingMs(), `${c.kind} still in Beat 1 hitstop at 230ms`).toBeCloseTo(
        c.expectedHitstopMs - 30,
        4,
      );

      const srcAt230 = dir.getUnitTransform('foe_2');
      const tgtAt230 = dir.getUnitTransform('ally_2');
      if (c.hasLunge) {
        expect(srcAt230.offsetX, `${c.kind} lunge offsetX must freeze during Beat 1 hitstop`).toBeCloseTo(srcAt200.offsetX, 6);
        expect(srcAt230.offsetY, `${c.kind} lunge offsetY must freeze during Beat 1 hitstop`).toBeCloseTo(srcAt200.offsetY, 6);
      }
      expect(tgtAt230.offsetX, `${c.kind} recoil offsetX must freeze during Beat 1 hitstop`).toBeCloseTo(tgtAt200.offsetX, 6);
      expect(tgtAt230.offsetY, `${c.kind} recoil offsetY must freeze during Beat 1 hitstop`).toBeCloseTo(tgtAt200.offsetY, 6);

      const soloAt230 = createRecordingCanvas2D();
      solo.draw(soloAt230.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertFrameInvariants(soloAt230, VIEWPORT.width, VIEWPORT.height);
      expect(soloAt230.ops, `${c.kind} world StageEffect & particles must freeze byte-for-byte during Beat 1 hitstop`).toEqual(
        soloAt200.ops,
      );

      // Advance past Beat 1 hitstop end + 30ms active simulation time: motions & world VFX now visibly resume!
      const resumeStepSec = (c.expectedHitstopMs - 30 + 30) / 1000;
      dir.update(resumeStepSec);
      solo.update(resumeStepSec);
      expect(dir.getHitstopRemainingMs(), `${c.kind} Beat 1 hitstop cleared`).toBe(0);

      const tgtResumed = dir.getUnitTransform('ally_2');
      expect(
        Math.abs(tgtResumed.offsetX - tgtAt200.offsetX) + Math.abs(tgtResumed.offsetY - tgtAt200.offsetY),
        `${c.kind} recoil must resume moving after Beat 1 hitstop`,
      ).toBeGreaterThan(0.2);

      const soloResumed = createRecordingCanvas2D();
      solo.draw(soloResumed.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertFrameInvariants(soloResumed, VIEWPORT.width, VIEWPORT.height);
      expect(soloResumed.ops, `${c.kind} world StageEffect & particles must resume after Beat 1 hitstop`).not.toEqual(
        soloAt200.ops,
      );
    }

    // 2. Exact boundary-crossing frame accuracy: a step crossing t=200ms mid-step (180ms -> 220ms) must engage
    //    Beat 1's 75ms crit hitstop IMMEDIATELY on that crossing frame (leaving 55ms remaining and 0ms sim overshoot),
    //    producing byte-for-byte identical state to landing exactly on t=200ms then stepping 20ms.
    const crossEv = makeEvent({
      id: 'r11_cross_crit',
      kind: 'crit',
      sourceId: 'foe_1',
      targetId: 'ally_1',
      value: 52,
    });
    const crossCtx: VfxTriggerContext = {
      sourcePos: BATTLE_STAGE_SLOTS.foeFront,
      targetPos: BATTLE_STAGE_SLOTS.allyFront,
      element: 'fire',
      delayMs: 200,
    };
    const crossA = new BattleVfxDirector();
    const crossB = new BattleVfxDirector();
    const crossAt200 = new BattleVfxDirector();
    crossA.trigger(crossEv, crossCtx);
    crossB.trigger(crossEv, crossCtx);
    crossAt200.trigger(crossEv, crossCtx);

    crossA.update(0.18);
    crossA.update(0.04); // crosses 200ms by 20ms inside 75ms crit hitstop
    crossB.update(0.2);
    crossB.update(0.02); // lands at 200ms then steps 20ms inside 75ms crit hitstop
    crossAt200.update(0.2);

    expect(crossA.getHitstopRemainingMs()).toBeCloseTo(55, 4);
    expect(crossB.getHitstopRemainingMs()).toBeCloseTo(55, 4);
    expect(crossA.getUnitTransform('foe_1')).toEqual(crossB.getUnitTransform('foe_1'));
    expect(crossA.getUnitTransform('foe_1').offsetX).toBeCloseTo(crossAt200.getUnitTransform('foe_1').offsetX, 6);
    expect(crossA.getUnitTransform('ally_1').offsetX).toBeCloseTo(crossAt200.getUnitTransform('ally_1').offsetX, 6);

    const recCrossA = createRecordingCanvas2D();
    const recCrossB = createRecordingCanvas2D();
    const recCross200 = createRecordingCanvas2D();
    crossA.draw(recCrossA.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    crossB.draw(recCrossB.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    crossAt200.draw(recCross200.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(recCrossA.ops).toEqual(recCrossB.ops);
    expect(recCrossA.ops).toEqual(recCross200.ops);

    // 2b. Single large step crossing BOTH delayMs (200ms) AND the entire Beat 1 hitstop (45ms) matches
    //     step-by-step progression (200ms -> 245ms -> 280ms) byte-for-byte with zero drift.
    const jumpEv = makeEvent({
      id: 'r11_jump_hit',
      kind: 'hit',
      sourceId: 'foe_1',
      targetId: 'ally_1',
      value: 29,
      effectiveness: 'neutral',
    });
    const jumpA = new BattleVfxDirector();
    const jumpB = new BattleVfxDirector();
    jumpA.trigger(jumpEv, crossCtx);
    jumpB.trigger(jumpEv, crossCtx);
    jumpA.update(0.28);
    jumpB.update(0.2);
    jumpB.update(0.045);
    jumpB.update(0.035);
    expect(jumpA.getHitstopRemainingMs()).toBe(0);
    expect(jumpB.getHitstopRemainingMs()).toBe(0);
    expect(jumpA.getUnitTransform('foe_1')).toEqual(jumpB.getUnitTransform('foe_1'));
    expect(jumpA.getUnitTransform('ally_1')).toEqual(jumpB.getUnitTransform('ally_1'));
    const recJumpA = createRecordingCanvas2D();
    const recJumpB = createRecordingCanvas2D();
    jumpA.draw(recJumpA.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    jumpB.draw(recJumpB.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(recJumpA.ops).toEqual(recJumpB.ops);

    // 3. Delayed triggerUnitDefeat(..., 200) bypasses Beat 0 hitstop (75ms) during countdown,
    //    then FREEZES (both defeat_fade and its 10 ash particles) during Beat 1's own hitstop (95ms shield_break),
    //    and resumes collapse afterward!
    const defDir = new BattleVfxDirector();
    defDir.trigger(
      makeEvent({ id: 'r11_def_b0', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 70 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    defDir.trigger(
      makeEvent({ id: 'r11_def_b1_break', kind: 'shield_break', sourceId: 'foe_2', targetId: 'ally_2', value: null }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeBack, targetPos: BATTLE_STAGE_SLOTS.allyBack, delayMs: 200 },
    );
    defDir.triggerUnitDefeat('ally_2', BATTLE_STAGE_SLOTS.allyBack, 200);

    // Snapshot defeat transform & ash particles right on Beat 1 landing (t=200ms) vs mid-hitstop (t=250ms):
    defDir.update(0.2);
    expect(defDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopBreak);
    const defAt200 = defDir.getUnitTransform('ally_2');
    expect(defAt200.isFainting).toBe(true);
    expect(defAt200.alpha).toBeCloseTo(1, 5);
    const defWorld200 = createRecordingCanvas2D();
    defDir.draw(defWorld200.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    // At t=250ms (50ms into Beat 1's 95ms hitstop): defeat_fade + recoil stay frozen at exact t=200ms pose,
    // and defeat ash particles stay frozen byte-for-byte with Beat 1's frost_ring & hex_shards!
    defDir.update(0.05);
    expect(defDir.getHitstopRemainingMs()).toBeCloseTo(45, 4);
    const defFrozen = defDir.getUnitTransform('ally_2');
    expect(defFrozen.isFainting).toBe(true);
    expect(defFrozen.alpha).toBeCloseTo(1, 5);
    expect(defFrozen.offsetX).toBeCloseTo(defAt200.offsetX, 6);
    expect(defFrozen.offsetY).toBeCloseTo(defAt200.offsetY, 6);
    expect(defFrozen.scaleX).toBeCloseTo(defAt200.scaleX, 6);
    expect(defFrozen.scaleY).toBeCloseTo(defAt200.scaleY, 6);
    const defWorld250 = createRecordingCanvas2D();
    defDir.draw(defWorld250.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(defWorld250.ops).toEqual(defWorld200.ops);

    // Advance remaining 45ms of Beat 1 hitstop + 200ms active collapse (t=495ms): visibly collapsing & fading!
    defDir.update(0.245);
    expect(defDir.getHitstopRemainingMs()).toBe(0);
    const defCollapsing = defDir.getUnitTransform('ally_2');
    expect(defCollapsing.isFainting).toBe(true);
    expect(defCollapsing.offsetY).toBeGreaterThan(5);
    expect(defCollapsing.alpha).toBeLessThan(0.8);
  });

  it('R11 P2-3: beginTurnStep() discards unshown prior-turn delayed callouts (ageMs < 0) so rapid turns never falsely coalesce or leak ghost callouts', () => {
    // 1. Rapid Turn N+1 dispatched 15ms after Turn N (inside the 20ms/30ms coalescing window):
    //    Turn N's unshown Beat 1 callouts ('24' and '印 +1') MUST be discarded by beginTurnStep(),
    //    so Turn N+1's matching Beat 1 callouts render cleanly as '24' and '印 +1' (NEVER '24 ×2' or '印 +2')!
    const rapidDir = new BattleVfxDirector();
    rapidDir.beginTurnStep();
    rapidDir.trigger(
      makeEvent({ id: 'r11_t1_b0', kind: 'hit', targetId: 'foe_1', value: 18, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    rapidDir.trigger(
      makeEvent({ id: 'r11_t1_b1_hit', kind: 'hit', targetId: 'ally_1', value: 24, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 200 },
    );
    rapidDir.trigger(
      makeEvent({ id: 'r11_t1_b1_seal', kind: 'weakness_add', targetId: 'ally_1', value: 1, label: '印 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 200 },
    );

    // Advance only 15ms (< 200ms): Turn N Beat 0 is visible (ageMs=15), Turn N Beat 1 callouts are unshown (ageMs=-185).
    rapidDir.update(0.015);

    // Dispatch Turn N+1 rapidly!
    rapidDir.beginTurnStep();
    rapidDir.trigger(
      makeEvent({ id: 'r11_t2_b0', kind: 'hit', targetId: 'foe_1', value: 30, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    rapidDir.trigger(
      makeEvent({ id: 'r11_t2_b1_hit', kind: 'hit', targetId: 'ally_1', value: 24, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 200 },
    );
    rapidDir.trigger(
      makeEvent({ id: 'r11_t2_b1_seal', kind: 'weakness_add', targetId: 'ally_1', value: 1, label: '印 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 200 },
    );

    // Advance 210ms after Turn N+1: Turn N Beat 0 ('18') fast-faded out, Turn N+1 Beat 0 ('30') and Beat 1 ('24', '印 +1')
    // render cleanly without any false '24 ×2' or '印 +2' cross-turn merge!
    rapidDir.update(0.21);
    const rapidRec = createRecordingCanvas2D();
    rapidDir.draw(rapidRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertFrameInvariants(rapidRec, VIEWPORT.width, VIEWPORT.height);
    const rapidTexts = rapidRec.texts.filter((t) => t.op === 'fillText').map((t) => t.text).sort();
    expect(rapidTexts).toEqual(['24', '30', '印 +1']);

    // 2. When Turn N+1 has NO Beat 1, Turn N's unshown Beat 1 ('99') must NEVER pop up late from the superseded turn,
    //    while Turn N's already-visible Beat 0 ('18') continues to fast-fade cleanly.
    const ghostDir = new BattleVfxDirector();
    ghostDir.beginTurnStep();
    ghostDir.trigger(
      makeEvent({ id: 'r11_g1_b0', kind: 'hit', targetId: 'foe_1', value: 18, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    ghostDir.trigger(
      makeEvent({ id: 'r11_g1_b1', kind: 'hit', targetId: 'ally_1', value: 99, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 200 },
    );

    ghostDir.update(0.05);
    ghostDir.beginTurnStep();
    ghostDir.trigger(
      makeEvent({ id: 'r11_g2_b0', kind: 'hit', targetId: 'foe_1', value: 42, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );

    // Sample at t=100ms (active fast-fade still visible), t=210ms, t=260ms: '99' must NEVER appear!
    for (const dt of [0.05, 0.11, 0.05]) {
      ghostDir.update(dt);
      const rec = createRecordingCanvas2D();
      ghostDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertFrameInvariants(rec, VIEWPORT.width, VIEWPORT.height);
      expect(rec.texts.some((t) => t.text === '99')).toBe(false);
    }
    // By t=260ms (210ms after beginTurnStep), prior-turn active Beat 0 ('18') has finished fast-fading while '42' remains.
    const finalRec = createRecordingCanvas2D();
    ghostDir.draw(finalRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    const finalTexts = finalRec.texts.filter((t) => t.op === 'fillText').map((t) => t.text);
    expect(finalTexts).toEqual(['42']);
  });
});
