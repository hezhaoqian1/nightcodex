import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { contrastRatio, hexToRgb, PALETTE, type RgbTuple } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface PaintOpRecord {
  readonly seq: number;
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly originX: number;
  readonly originY: number;
  readonly vertices: readonly Point2D[];
  readonly segmentCount: number;
}

interface TextDrawRecord {
  readonly seq: number;
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly originX: number;
  readonly originY: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly font: string;
  readonly fontSize: number;
  readonly fontWeight: number;
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly globalAlpha: number;
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOpRecord[];
  readonly fills: PaintOpRecord[];
  readonly strokes: PaintOpRecord[];
  readonly fillTexts: TextDrawRecord[];
  readonly strokeTexts: TextDrawRecord[];
  readonly nonFiniteCalls: string[];
  readonly shadowBlurViolations: number[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalCallout {
  text: string;
  ageMs: number;
  durationMs: number;
  tier: 'major' | 'minor';
  priority: number;
  damageKind: 'hit' | 'crit' | 'echo' | 'corrode' | null;
  effectiveness: 'advantage' | 'neutral' | 'disadvantage' | null;
  element: string | null;
}

interface ScrimAabb {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

function computeVerticesAabb(vertices: readonly Point2D[]): ScrimAabb {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const pt of vertices) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { minX, maxX, minY, maxY };
}

function aabbsOverlap(a: ScrimAabb, b: ScrimAabb): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
}

function getCallouts(dir: BattleVfxDirector): InternalCallout[] {
  return (dir as unknown as { callouts: InternalCallout[] }).callouts;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId ?? 'ally_1',
    targetId: overrides.targetId ?? 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 1,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label ?? '',
  };
}

function parseStyleAlpha(style: string): number {
  const m = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  if (m?.[1] !== undefined) {
    const a = Number(m[1]);
    return Number.isFinite(a) ? a : 1;
  }
  return 1;
}

function parseStyleRgb(style: string): RgbTuple | null {
  const trimmed = style.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return hexToRgb(trimmed);
  }
  const m = trimmed.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (m?.[1] !== undefined && m[2] !== undefined && m[3] !== undefined) {
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
  }
  return null;
}

function matchesHexRgb(style: string, hex: string): boolean {
  const rgb = parseStyleRgb(style);
  if (rgb === null) return false;
  const target = hexToRgb(hex);
  return rgb.r === target.r && rgb.g === target.g && rgb.b === target.b;
}

function isForbiddenIvoryOrWhiteStyle(style: string): boolean {
  const rgb = parseStyleRgb(style);
  if (rgb === null) return false;
  const isWarmIvory = rgb.r === 255 && rgb.g === 246 && rgb.b === 223;
  const isPureWhite = rgb.r === 255 && rgb.g === 255 && rgb.b === 255;
  return isWarmIvory || isPureWhite;
}

function rgbToHex(rgb: RgbTuple): string {
  const r = Math.max(0, Math.min(255, Math.round(rgb.r))).toString(16).padStart(2, '0');
  const g = Math.max(0, Math.min(255, Math.round(rgb.g))).toString(16).padStart(2, '0');
  const b = Math.max(0, Math.min(255, Math.round(rgb.b))).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`.toUpperCase();
}

function alphaCompositeHex(fgHex: string, fgAlpha: number, bgHex: string): string {
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  const a = Math.max(0, Math.min(1, fgAlpha));
  return rgbToHex({
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
  });
}

function parseFontMeta(font: string): { readonly fontSize: number; readonly fontWeight: number } {
  const sizeMatch = font.match(/(\d+(?:\.\d+)?)px/);
  const weightMatch = font.match(/^\s*(\d{3})\b/);
  return {
    fontSize: sizeMatch?.[1] !== undefined ? Number(sizeMatch[1]) : 16,
    fontWeight: weightMatch?.[1] !== undefined ? Number(weightMatch[1]) : 400,
  };
}

function createCanvasRecorder(options?: {
  readonly omitPath?: boolean;
  readonly initialAlpha?: number;
  readonly restoreAlpha?: boolean;
}): CanvasRecorder {
  const paints: PaintOpRecord[] = [];
  const fills: PaintOpRecord[] = [];
  const strokes: PaintOpRecord[] = [];
  const fillTexts: TextDrawRecord[] = [];
  const strokeTexts: TextDrawRecord[] = [];
  const nonFiniteCalls: string[] = [];
  const shadowBlurViolations: number[] = [];

  let seq = 0;
  let depth = 0;
  let minDepth = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let globalAlpha = options?.initialAlpha ?? 1;
  let lineWidth = 1;
  let font = '16px sans-serif';
  let shadowBlur = 0;
  let originX = 0;
  let originY = 0;
  let scaleX = 1;
  let scaleY = 1;
  let pathVertices: Point2D[] = [];
  let segmentCount = 0;

  const restoreAlpha = options?.restoreAlpha !== false;

  interface SavedState {
    readonly fillStyle: string;
    readonly strokeStyle: string;
    readonly globalAlpha: number;
    readonly lineWidth: number;
    readonly font: string;
    readonly originX: number;
    readonly originY: number;
    readonly scaleX: number;
    readonly scaleY: number;
  }
  const stack: SavedState[] = [];

  const checkFinite = (label: string, values: readonly number[]): void => {
    for (const v of values) {
      if (!Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}(${values.join(',')})`);
        break;
      }
    }
  };

  const toWorld = (lx: number, ly: number): Point2D => ({
    x: originX + lx * scaleX,
    y: originY + ly * scaleY,
  });

  const mock: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(val: unknown) {
      fillStyle = typeof val === 'string' ? val : '[gradient]';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(val: unknown) {
      strokeStyle = typeof val === 'string' ? val : '[gradient]';
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(val: number) {
      checkFinite('globalAlpha', [val]);
      globalAlpha = val;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(val: number) {
      checkFinite('lineWidth', [val]);
      lineWidth = val;
    },
    get font() {
      return font;
    },
    set font(val: string) {
      font = val;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(val: number) {
      shadowBlur = val;
      if (val !== 0) {
        shadowBlurViolations.push(val);
      }
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'start',
    textBaseline: 'alphabetic',
    globalCompositeOperation: 'source-over',
    save() {
      depth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        font,
        originX,
        originY,
        scaleX,
        scaleY,
      });
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        if (restoreAlpha) {
          globalAlpha = prev.globalAlpha;
        }
        lineWidth = prev.lineWidth;
        font = prev.font;
        originX = prev.originX;
        originY = prev.originY;
        scaleX = prev.scaleX;
        scaleY = prev.scaleY;
      }
    },
    translate(x: number, y: number) {
      checkFinite('translate', [x, y]);
      originX += x * scaleX;
      originY += y * scaleY;
    },
    scale(x: number, y: number) {
      checkFinite('scale', [x, y]);
      scaleX *= x;
      scaleY *= y;
    },
    rotate(a: number) {
      checkFinite('rotate', [a]);
    },
    setLineDash(segs: readonly number[]) {
      checkFinite('setLineDash', segs);
    },
    measureText(text: string) {
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1 : 0.62;
      }
      const { fontSize } = parseFontMeta(font);
      return { width: units * fontSize };
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkFinite('arc', [x, y, r, s, e]);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      checkFinite('ellipse', [x, y, rx, ry, rot, s, e]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      const rec: PaintOpRecord = {
        seq: ++seq,
        op: 'fillRect',
        style: fillStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(fillStyle),
        lineWidth,
        originX,
        originY,
        vertices: [toWorld(x, y), toWorld(x + w, y), toWorld(x + w, y + h), toWorld(x, y + h)],
        segmentCount: 0,
      };
      paints.push(rec);
      fills.push(rec);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
      const rec: PaintOpRecord = {
        seq: ++seq,
        op: 'strokeRect',
        style: strokeStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(strokeStyle),
        lineWidth,
        originX,
        originY,
        vertices: [toWorld(x, y), toWorld(x + w, y), toWorld(x + w, y + h), toWorld(x, y + h)],
        segmentCount: 4,
      };
      paints.push(rec);
      strokes.push(rec);
    },
    fill() {
      const rec: PaintOpRecord = {
        seq: ++seq,
        op: 'fill',
        style: fillStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(fillStyle),
        lineWidth,
        originX,
        originY,
        vertices: [...pathVertices],
        segmentCount,
      };
      paints.push(rec);
      fills.push(rec);
    },
    stroke() {
      const rec: PaintOpRecord = {
        seq: ++seq,
        op: 'stroke',
        style: strokeStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(strokeStyle),
        lineWidth,
        originX,
        originY,
        vertices: [...pathVertices],
        segmentCount,
      };
      paints.push(rec);
      strokes.push(rec);
    },
    strokeText(text: string, x: number, y: number) {
      checkFinite('strokeText', [x, y]);
      const { fontSize, fontWeight } = parseFontMeta(font);
      strokeTexts.push({
        seq: ++seq,
        op: 'strokeText',
        text,
        originX,
        originY,
        scaleX,
        scaleY,
        font,
        fontSize,
        fontWeight,
        fillStyle,
        strokeStyle,
        lineWidth,
        globalAlpha,
      });
    },
    fillText(text: string, x: number, y: number) {
      checkFinite('fillText', [x, y]);
      const { fontSize, fontWeight } = parseFontMeta(font);
      fillTexts.push({
        seq: ++seq,
        op: 'fillText',
        text,
        originX,
        originY,
        scaleX,
        scaleY,
        font,
        fontSize,
        fontWeight,
        fillStyle,
        strokeStyle,
        lineWidth,
        globalAlpha,
      });
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
  };

  if (options?.omitPath !== true) {
    mock['beginPath'] = () => {
      pathVertices = [];
      segmentCount = 0;
    };
    mock['moveTo'] = (x: number, y: number) => {
      checkFinite('moveTo', [x, y]);
      pathVertices.push(toWorld(x, y));
    };
    mock['lineTo'] = (x: number, y: number) => {
      checkFinite('lineTo', [x, y]);
      pathVertices.push(toWorld(x, y));
      segmentCount += 1;
    };
    mock['closePath'] = () => {};
  }

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    strokes,
    fillTexts,
    strokeTexts,
    nonFiniteCalls,
    shadowBlurViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanCanvas(rec: CanvasRecorder, label: string, expectedAlpha = 1): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite Canvas2D calls`).toEqual([]);
  expect(rec.shadowBlurViolations, `${label}: shadowBlur must remain 0`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no unmatched restore`).toBeGreaterThanOrEqual(0);
  expect(rec.ctx.globalAlpha, `${label}: restored globalAlpha`).toBeCloseTo(expectedAlpha, 6);
  for (const p of rec.paints) {
    expect(isForbiddenIvoryOrWhiteStyle(p.style), `${label}: 0 #FFF6DF/#FFFFFF paint`).toBe(false);
  }
  for (const t of rec.fillTexts) {
    expect(isForbiddenIvoryOrWhiteStyle(t.fillStyle), `${label}: 0 #FFF6DF/#FFFFFF fillText`).toBe(false);
  }
  for (const t of rec.strokeTexts) {
    expect(isForbiddenIvoryOrWhiteStyle(t.strokeStyle), `${label}: 0 #FFF6DF/#FFFFFF strokeText`).toBe(false);
  }
}

function extractBalancedMethodBody(source: string, signature: string): string | null {
  const startIdx = source.indexOf(signature);
  if (startIdx < 0) return null;
  const openBrace = source.indexOf('{', startIdx + signature.length);
  if (openBrace < 0) return null;
  let depth = 0;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

describe('[D2][P1] Echo Discharge Callout Legibility & Anti-Swallowing Consolidation', () => {
  it('keeps same-beat hit(disadvantage) + echo_discharge distinct (never swallowing 回声 14 into 24 阻▼) while preserving echo+echo, hit+hit, and elevated climax merges', () => {
    // 1a. Same-beat hit(disadvantage, 10) -> echo_discharge(14) keeps distinct legible '回声 14' & '10 阻▼'
    const forward = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    forward.trigger(
      makeEvent({ id: 'd2_dis_1', kind: 'hit', targetId: 'f1', value: 10, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
    );
    forward.trigger(
      makeEvent({
        id: 'd2_echo_1',
        kind: 'echo_discharge',
        targetId: 'f1',
        value: 14,
        effectiveness: null,
        label: '回声 14',
      }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    forward.update(0.08);
    const fwdRec = createCanvasRecorder();
    forward.draw(fwdRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(fwdRec, 'forward hit(disadv)+echo');

    expect(fwdRec.fillTexts.map((f) => f.text).sort()).toEqual(['10 阻▼', '回声 14']);
    const echoTxt = fwdRec.fillTexts.find((f) => f.text === '回声 14')!;
    const hitTxt = fwdRec.fillTexts.find((f) => f.text === '10 阻▼')!;
    expect(echoTxt.fontSize).toBe(21);
    expect(matchesHexRgb(echoTxt.fillStyle, PALETTE.elMetal)).toBe(true);
    expect(hitTxt.fontSize).toBe(17);
    expect(matchesHexRgb(hitTxt.fillStyle, PALETTE.textSecondary)).toBe(true);

    const echoInternal = getCallouts(forward).find((c) => c.text === '回声 14');
    expect(echoInternal?.damageKind).toBe('echo');
    expect(echoInternal?.priority).toBeGreaterThanOrEqual(4);

    // 1a-scrim: Drawn 8-vertex bgAbyss scrim AABBs for '10 阻▼' and '回声 14' must be cleanly separated on screen
    const echoScrim = fwdRec.fills.find(
      (f) =>
        f.op === 'fill' &&
        f.vertices.length === 8 &&
        matchesHexRgb(f.style, PALETTE.bgAbyss) &&
        Math.abs(f.originX - echoTxt.originX) < 1 &&
        Math.abs(f.originY - echoTxt.originY) < 1,
    );
    const hitScrim = fwdRec.fills.find(
      (f) =>
        f.op === 'fill' &&
        f.vertices.length === 8 &&
        matchesHexRgb(f.style, PALETTE.bgAbyss) &&
        Math.abs(f.originX - hitTxt.originX) < 1 &&
        Math.abs(f.originY - hitTxt.originY) < 1,
    );
    expect(echoScrim, '1a: rendered 8-vertex bgAbyss scrim for 回声 14').toBeDefined();
    expect(hitScrim, '1a: rendered 8-vertex bgAbyss scrim for 10 阻▼').toBeDefined();
    const echoAabb = computeVerticesAabb(echoScrim!.vertices);
    const hitAabb = computeVerticesAabb(hitScrim!.vertices);
    expect(
      aabbsOverlap(echoAabb, hitAabb),
      `1a: drawn bgAbyss scrims for 回声 14 (${JSON.stringify(echoAabb)}) and 10 阻▼ (${JSON.stringify(hitAabb)}) must not overlap`,
    ).toBe(false);

    // 1b. Reverse order: echo_discharge(14) -> hit(disadvantage, 10) stays symmetric & unswallowed
    const reverse = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    reverse.trigger(
      makeEvent({
        id: 'd2_rev_echo',
        kind: 'echo_discharge',
        targetId: 'f1',
        value: 14,
        effectiveness: null,
        label: '回声 14',
      }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    reverse.trigger(
      makeEvent({ id: 'd2_rev_dis', kind: 'hit', targetId: 'f1', value: 10, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
    );
    reverse.update(0.08);
    const revRec = createCanvasRecorder();
    reverse.draw(revRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(revRec, 'reverse echo+hit(disadv)');
    expect(revRec.fillTexts.map((f) => f.text).sort()).toEqual(['10 阻▼', '回声 14']);

    // 1c. Same-beat hit(neutral, 10) + echo_discharge(14) also keeps distinct '回声 14' (never flattened to plain '24')
    const neuPair = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    neuPair.trigger(
      makeEvent({ id: 'd2_neu_1', kind: 'hit', targetId: 'f1', value: 10, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
    );
    neuPair.trigger(
      makeEvent({
        id: 'd2_neu_echo',
        kind: 'echo_discharge',
        targetId: 'f1',
        value: 14,
        effectiveness: null,
        label: '回声 14',
      }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    neuPair.update(0.08);
    const neuRec = createCanvasRecorder();
    neuPair.draw(neuRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(neuRec, 'hit(neutral)+echo');
    expect(neuRec.fillTexts.map((f) => f.text).sort()).toEqual(['10', '回声 14']);

    // 1d. echo + echo still coalesces cleanly into '回声 19', and hit + hit still coalesces cleanly even with echo present
    const multi = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    multi.trigger(
      makeEvent({ id: 'd2_m_h1', kind: 'hit', targetId: 'f1', value: 10, effectiveness: 'disadvantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    multi.trigger(
      makeEvent({ id: 'd2_m_e1', kind: 'echo_discharge', targetId: 'f1', value: 9, effectiveness: null, label: '回声 9' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    multi.trigger(
      makeEvent({ id: 'd2_m_h2', kind: 'hit', targetId: 'f1', value: 6, effectiveness: 'disadvantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    multi.trigger(
      makeEvent({ id: 'd2_m_e2', kind: 'echo_discharge', targetId: 'f1', value: 10, effectiveness: null, label: '回声 10' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    multi.update(0.08);
    const multiRec = createCanvasRecorder();
    multi.draw(multiRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(multiRec, 'interleaved hit+echo+hit+echo');
    expect(multiRec.fillTexts.map((f) => f.text).sort()).toEqual(['16 阻▼', '回声 19']);
    const mergedEcho = multiRec.fillTexts.find((f) => f.text === '回声 19')!;
    expect(mergedEcho.fontSize).toBe(21);
    expect(matchesHexRgb(mergedEcho.fillStyle, PALETTE.elMetal)).toBe(true);
    expect(getCallouts(multi).find((c) => c.text === '回声 19')?.priority).toBeGreaterThanOrEqual(4);

    // 1e. Existing elevated climax merges (advantage hit + echo, echo + crit) stay intact without weakening
    const advMerge = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    advMerge.trigger(
      makeEvent({ id: 'd2_adv_1', kind: 'hit', targetId: 'f1', value: 14, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
    );
    advMerge.trigger(
      makeEvent({ id: 'd2_adv_e', kind: 'echo_discharge', targetId: 'f1', value: 11, effectiveness: null, label: '回声 11' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    advMerge.update(0.05);
    const advRec = createCanvasRecorder();
    advMerge.draw(advRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(advRec, 'advantage+echo climax merge');
    expect(advRec.fillTexts.map((f) => f.text)).toEqual(['25 克▲']);

    const critMerge = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    critMerge.trigger(
      makeEvent({ id: 'd2_crit_e', kind: 'echo_discharge', targetId: 'f1', value: null, effectiveness: null, label: '回声盾 -19' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    critMerge.trigger(
      makeEvent({ id: 'd2_crit_1', kind: 'crit', targetId: 'f1', value: 28, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    critMerge.update(0.05);
    const critRec = createCanvasRecorder();
    critMerge.draw(critRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(critRec, 'echo+crit climax merge');
    expect(critRec.fillTexts.map((f) => f.text)).toEqual(['47 暴击 克▲']);

    // 1f. 3-event permutation invariance: transitive climax sibling-folding across all arrival orders while keeping corrode strictly isolated
    type TriggerSpec = {
      readonly tag: string;
      readonly event: BattleEventView;
      readonly element?: 'fire' | 'water' | 'metal' | 'wood' | 'earth';
    };

    const advSpecs: readonly TriggerSpec[] = [
      {
        tag: 'hit(disadv,10)',
        event: makeEvent({ id: 'd2_1f_dis', kind: 'hit', targetId: 'f1', value: 10, effectiveness: 'disadvantage' }),
        element: 'water',
      },
      {
        tag: 'echo(14)',
        event: makeEvent({
          id: 'd2_1f_echo',
          kind: 'echo_discharge',
          targetId: 'f1',
          value: 14,
          effectiveness: null,
          label: '回声 14',
        }),
      },
      {
        tag: 'hit(adv,20)',
        event: makeEvent({ id: 'd2_1f_adv', kind: 'hit', targetId: 'f1', value: 20, effectiveness: 'advantage' }),
        element: 'fire',
      },
    ];
    const permIndices: readonly (readonly [number, number, number])[] = [
      [0, 1, 2],
      [1, 0, 2],
      [0, 2, 1],
      [2, 0, 1],
      [1, 2, 0],
      [2, 1, 0],
    ];

    for (const order of permIndices) {
      const label = order.map((idx) => advSpecs[idx]!.tag).join(' -> ');
      const dir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
      for (const idx of order) {
        const spec = advSpecs[idx]!;
        dir.trigger(spec.event, {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          ...(spec.element !== undefined ? { element: spec.element } : {}),
        });
      }
      dir.update(0.06);
      const rec = createCanvasRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec, `1f adv triple [${label}]`);
      expect(rec.fillTexts.map((f) => f.text), `1f adv triple [${label}]`).toEqual(['44 克▲']);
      const internal = getCallouts(dir);
      expect(internal, `1f adv triple [${label}] single consolidated callout`).toHaveLength(1);
      expect(internal[0]!.damageKind).toBe('hit');
      expect(internal[0]!.effectiveness).toBe('advantage');
      expect(internal[0]!.element, `1f adv triple [${label}] preserves advantage element`).toBe('fire');
      expect(internal[0]!.priority).toBe(4);
    }

    const critSpecs: readonly TriggerSpec[] = [
      {
        tag: 'hit(neutral,10)',
        event: makeEvent({ id: 'd2_1f_neu', kind: 'hit', targetId: 'f1', value: 10, effectiveness: 'neutral' }),
        element: 'metal',
      },
      {
        tag: 'echo(14)',
        event: makeEvent({
          id: 'd2_1f_cecho',
          kind: 'echo_discharge',
          targetId: 'f1',
          value: 14,
          effectiveness: null,
          label: '回声 14',
        }),
      },
      {
        tag: 'crit(28,disadv)',
        event: makeEvent({ id: 'd2_1f_crit', kind: 'crit', targetId: 'f1', value: 28, effectiveness: 'disadvantage' }),
        element: 'fire',
      },
    ];

    for (const order of permIndices) {
      const label = order.map((idx) => critSpecs[idx]!.tag).join(' -> ');
      const dir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
      for (const idx of order) {
        const spec = critSpecs[idx]!;
        dir.trigger(spec.event, {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          ...(spec.element !== undefined ? { element: spec.element } : {}),
        });
      }
      dir.update(0.06);
      const rec = createCanvasRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec, `1f crit triple [${label}]`);
      expect(rec.fillTexts.map((f) => f.text), `1f crit triple [${label}]`).toEqual(['52 暴击']);
      const internal = getCallouts(dir);
      expect(internal, `1f crit triple [${label}] single consolidated callout`).toHaveLength(1);
      expect(internal[0]!.damageKind).toBe('crit');
      expect(
        internal[0]!.effectiveness,
        `1f crit triple [${label}] promotes disadvantage -> neutral`,
      ).toBe('neutral');
      expect(internal[0]!.element, `1f crit triple [${label}] preserves crit element`).toBe('fire');
      expect(internal[0]!.priority).toBe(5);
    }

    const corrodeSpecs: readonly TriggerSpec[] = [
      {
        tag: 'hit(disadv,10)',
        event: makeEvent({ id: 'd2_1f_c_dis', kind: 'hit', targetId: 'f1', value: 10, effectiveness: 'disadvantage' }),
        element: 'water',
      },
      {
        tag: 'echo(14)',
        event: makeEvent({
          id: 'd2_1f_c_echo',
          kind: 'echo_discharge',
          targetId: 'f1',
          value: 14,
          effectiveness: null,
          label: '回声 14',
        }),
      },
      {
        tag: 'corrode(5)',
        event: makeEvent({ id: 'd2_1f_c_cor', kind: 'corrode_tick', targetId: 'f1', value: 5, effectiveness: null }),
      },
    ];

    for (const order of permIndices) {
      const label = order.map((idx) => corrodeSpecs[idx]!.tag).join(' -> ');
      const dir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
      for (const idx of order) {
        const spec = corrodeSpecs[idx]!;
        dir.trigger(spec.event, {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          ...(spec.element !== undefined ? { element: spec.element } : {}),
        });
      }
      dir.update(0.06);
      const rec = createCanvasRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec, `1f corrode isolation [${label}]`);
      expect(rec.fillTexts.map((f) => f.text).sort(), `1f corrode isolation [${label}]`).toEqual([
        '10 阻▼',
        '回声 14',
        '蚀 -5',
      ]);
    }

    // Also confirm corrode stays untouched when a climax advantage hit folds earlier hit(disadv) + echo siblings
    const climaxWithCorrode = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    climaxWithCorrode.trigger(corrodeSpecs[0]!.event, { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' });
    climaxWithCorrode.trigger(corrodeSpecs[2]!.event, { targetPos: BATTLE_STAGE_SLOTS.foeFront });
    climaxWithCorrode.trigger(corrodeSpecs[1]!.event, { targetPos: BATTLE_STAGE_SLOTS.foeFront });
    climaxWithCorrode.trigger(advSpecs[2]!.event, { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' });
    climaxWithCorrode.update(0.06);
    const climaxCorRec = createCanvasRecorder();
    climaxWithCorrode.draw(climaxCorRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(climaxCorRec, '1f climax fold keeps corrode isolated');
    expect(climaxCorRec.fillTexts.map((f) => f.text).sort()).toEqual(['44 克▲', '蚀 -5']);
  });

  it('renders standalone echo_discharge (回声 9 / 回声 19) with >=0.90 bgAbyss scrim, >=0.56 clanEcho rim, high-contrast foreground, thick outline, WCAG AAA contrast, and priority >= 4 in both calloutClarity modes', () => {
    const cases = [
      { value: 9, label: '回声 9' },
      { value: 19, label: '回声 19' },
    ] as const;

    for (const calloutClarity of [true, false] as const) {
      for (const sc of cases) {
        const dir = new BattleVfxDirector({ calloutClarity, maxParticles: 0 });
        dir.trigger(
          makeEvent({
            id: `d2_sa_${calloutClarity}_${sc.value}`,
            kind: 'echo_discharge',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: sc.value,
            effectiveness: null,
            label: sc.label,
          }),
          { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
        );

        const internal = getCallouts(dir).find((c) => c.text === sc.label);
        expect(internal, `clarity=${calloutClarity} ${sc.label}: callout queued`).toBeDefined();
        expect(
          internal!.priority,
          `clarity=${calloutClarity} ${sc.label}: echo callout priority must be >= 4`,
        ).toBeGreaterThanOrEqual(4);
        expect(internal!.damageKind).toBe('echo');

        dir.update(0.1);
        const rec = createCanvasRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        assertCleanCanvas(rec, `standalone ${sc.label} clarity=${calloutClarity}`);

        expect(rec.fillTexts).toHaveLength(1);
        expect(rec.strokeTexts).toHaveLength(1);
        const fillTxt = rec.fillTexts[0]!;
        const strokeTxt = rec.strokeTexts[0]!;
        expect(fillTxt.text).toBe(sc.label);
        expect(fillTxt.fontSize).toBe(21);
        expect(fillTxt.fontWeight).toBe(700);
        expect(fillTxt.globalAlpha).toBeCloseTo(1.0, 3);
        expect(matchesHexRgb(fillTxt.fillStyle, PALETTE.elMetal)).toBe(true);
        expect(matchesHexRgb(strokeTxt.strokeStyle, PALETTE.inkDeep)).toBe(true);
        expect(
          strokeTxt.lineWidth,
          `clarity=${calloutClarity} ${sc.label}: thick dark outline >= 5.2px`,
        ).toBeGreaterThanOrEqual(5.2);

        // 1. Chamfered bgAbyss dark scrim (>= 0.90 effectiveAlpha, specifically >= 0.92) strictly before text
        const scrim = rec.fills.find(
          (f) =>
            f.op === 'fill' &&
            f.vertices.length === 8 &&
            matchesHexRgb(f.style, PALETTE.bgAbyss) &&
            Math.abs(f.originX - fillTxt.originX) < 1 &&
            Math.abs(f.originY - fillTxt.originY) < 1,
        );
        expect(scrim, `clarity=${calloutClarity} ${sc.label}: 8-vertex bgAbyss scrim`).toBeDefined();
        expect(scrim!.seq).toBeLessThan(strokeTxt.seq);
        expect(
          scrim!.effectiveAlpha,
          `clarity=${calloutClarity} ${sc.label}: bgAbyss scrim >= 0.92`,
        ).toBeGreaterThanOrEqual(0.92);

        // 2. Crisp PALETTE.clanEcho chamfered rim (>= 0.56 effectiveAlpha, specifically >= 0.62) strictly before text
        const rim = rec.strokes.find(
          (s) =>
            s.op === 'stroke' &&
            s.vertices.length === 8 &&
            matchesHexRgb(s.style, PALETTE.clanEcho) &&
            Math.abs(s.originX - fillTxt.originX) < 1 &&
            Math.abs(s.originY - fillTxt.originY) < 1,
        );
        expect(rim, `clarity=${calloutClarity} ${sc.label}: 8-vertex clanEcho rim`).toBeDefined();
        expect(rim!.seq).toBeLessThan(strokeTxt.seq);
        expect(
          rim!.effectiveAlpha,
          `clarity=${calloutClarity} ${sc.label}: clanEcho rim >= 0.62`,
        ).toBeGreaterThanOrEqual(0.62);
        expect(rim!.lineWidth).toBeGreaterThanOrEqual(1.3);

        // 2b. Twin PALETTE.clanEcho top/bottom inset chime rails strictly before text
        const chimeRails = rec.strokes.find(
          (s) =>
            s.op === 'stroke' &&
            s.segmentCount === 2 &&
            matchesHexRgb(s.style, PALETTE.clanEcho) &&
            Math.abs(s.originX - fillTxt.originX) < 1 &&
            Math.abs(s.originY - fillTxt.originY) < 1,
        );
        expect(chimeRails, `clarity=${calloutClarity} ${sc.label}: twin clanEcho inset rails`).toBeDefined();
        expect(chimeRails!.seq).toBeLessThan(strokeTxt.seq);
        expect(chimeRails!.effectiveAlpha).toBeGreaterThanOrEqual(0.72);

        // 3. Exact alpha-composited WCAG AAA (>= 11.5:1) contrast over deep indigo & bright VFX hues
        const fgHex = rgbToHex(parseStyleRgb(fillTxt.fillStyle)!);
        const scrimAlpha = scrim!.effectiveAlpha;
        const textAlpha = fillTxt.globalAlpha * parseStyleAlpha(fillTxt.fillStyle);
        for (const backdrop of [
          { name: 'deep indigo stage', hex: PALETTE.bgIndigo },
          { name: 'abyss stage', hex: PALETTE.bgAbyss },
          { name: 'echo wave ring', hex: PALETTE.clanEcho },
          { name: 'jade shard', hex: PALETTE.jadeBright },
          { name: 'amber flare', hex: PALETTE.amberBright },
        ] as const) {
          const compBg = alphaCompositeHex(PALETTE.bgAbyss, scrimAlpha, backdrop.hex);
          const compFg = alphaCompositeHex(fgHex, textAlpha, compBg);
          const cr = contrastRatio(compFg, compBg);
          expect(
            cr,
            `clarity=${calloutClarity} ${sc.label} over ${backdrop.name}: contrast ${cr.toFixed(2)}:1 >= 11.5:1`,
          ).toBeGreaterThanOrEqual(11.5);
        }

        // 4. Minimal Canvas2D fallback (omitPath: true) still paints >= 0.92 bgAbyss fillRect scrim
        const fallbackRec = createCanvasRecorder({ omitPath: true });
        expect(() => dir.draw(fallbackRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
        assertCleanCanvas(fallbackRec, `omitPath ${sc.label} clarity=${calloutClarity}`);
        const fallbackScrim = fallbackRec.fills.find(
          (f) => f.op === 'fillRect' && matchesHexRgb(f.style, PALETTE.bgAbyss),
        );
        expect(fallbackScrim).toBeDefined();
        expect(fallbackScrim!.effectiveAlpha).toBeGreaterThanOrEqual(0.92);

        // 5. Caller globalAlpha scaling & restoration (even with restoreAlpha: false)
        const scaledRec = createCanvasRecorder({ initialAlpha: 0.4, restoreAlpha: false });
        dir.draw(scaledRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        assertCleanCanvas(scaledRec, `callerAlpha=0.4 ${sc.label} clarity=${calloutClarity}`, 0.4);
        for (const p of scaledRec.paints) {
          expect(p.globalAlpha).toBeLessThanOrEqual(0.4 + 1e-6);
        }
        expect(scaledRec.fillTexts[0]!.globalAlpha).toBeCloseTo(0.4, 4);
      }
    }

    // 6. Priority >= 4 protects 回声 9 in a full 4-callout clarity budget against routine priority-3 hits
    const budgetDir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    const budgetSlots = [
      BATTLE_STAGE_SLOTS.foeFront,
      BATTLE_STAGE_SLOTS.foeBackSlots[0],
      BATTLE_STAGE_SLOTS.foeBackSlots[1],
      BATTLE_STAGE_SLOTS.allyFront,
    ] as const;
    for (let i = 0; i < 4; i += 1) {
      budgetDir.trigger(
        makeEvent({ id: `d2_b_h${i}`, kind: 'hit', targetId: `u_${i}`, value: 10 + i, effectiveness: 'neutral' }),
        { targetPos: budgetSlots[i]! },
      );
    }
    budgetDir.trigger(
      makeEvent({
        id: 'd2_b_echo',
        kind: 'echo_discharge',
        targetId: 'u_0',
        value: 9,
        effectiveness: null,
        label: '回声 9',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    budgetDir.update(0.08);
    const budgetRec = createCanvasRecorder();
    budgetDir.draw(budgetRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(budgetRec, 'budget survival echo priority 4');
    expect(budgetRec.fillTexts.length).toBeLessThanOrEqual(4);
    expect(budgetRec.fillTexts.some((t) => t.text === '回声 9')).toBe(true);
  });

  it('preserves the locked 80ms calm ramp while rendering high-contrast 回声 9 / 回声 19 with 0 #FFF6DF leaks under reducedStimulus and reducedMotion', () => {
    const calmModes = [
      { label: 'reducedStimulus + clarity', reducedMotion: false, reducedStimulus: true, calloutClarity: true },
      { label: 'reducedStimulus + legacy', reducedMotion: false, reducedStimulus: true, calloutClarity: false },
      { label: 'reducedMotion + clarity', reducedMotion: true, reducedStimulus: false, calloutClarity: true },
      { label: 'reducedMotion + legacy', reducedMotion: true, reducedStimulus: false, calloutClarity: false },
    ] as const;

    for (const mode of calmModes) {
      const dir = new BattleVfxDirector({
        reducedMotion: mode.reducedMotion,
        reducedStimulus: mode.reducedStimulus,
        calloutClarity: mode.calloutClarity,
        maxParticles: 0,
      });
      dir.trigger(
        makeEvent({
          id: `d2_calm_${mode.label}`,
          kind: 'echo_discharge',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 19,
          effectiveness: null,
          label: '回声 19',
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );

      // t = 0ms: silent calm fade start
      const rec0 = createCanvasRecorder();
      dir.draw(rec0.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec0, `${mode.label} t=0ms`);
      expect(rec0.fillTexts).toHaveLength(0);

      // t = 40ms: exact 0.50 mid-ramp opacity with static scale=1
      dir.update(0.04);
      const rec40 = createCanvasRecorder();
      dir.draw(rec40.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec40, `${mode.label} t=40ms`);
      expect(rec40.fillTexts).toHaveLength(1);
      const txt40 = rec40.fillTexts[0]!;
      expect(txt40.text).toBe('回声 19');
      expect(txt40.globalAlpha).toBeCloseTo(0.5, 3);
      expect(txt40.scaleX).toBe(1);
      expect(txt40.scaleY).toBe(1);

      // t = 120ms: full plateau, zero vertical hop, >=0.92 bgAbyss scrim, >=0.62 clanEcho rim, 0 #FFF6DF in world+overlay
      dir.update(0.08);
      const world120 = createCanvasRecorder();
      const overlay120 = createCanvasRecorder();
      dir.draw(world120.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      dir.draw(overlay120.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(world120, `${mode.label} world t=120ms`);
      assertCleanCanvas(overlay120, `${mode.label} overlay t=120ms`);

      expect(overlay120.fillTexts).toHaveLength(1);
      const txt120 = overlay120.fillTexts[0]!;
      const stroke120 = overlay120.strokeTexts[0]!;
      expect(txt120.text).toBe('回声 19');
      expect(txt120.globalAlpha).toBeCloseTo(1.0, 3);
      expect(txt120.originY).toBeCloseTo(txt40.originY, 4);
      expect(matchesHexRgb(txt120.fillStyle, PALETTE.elMetal)).toBe(true);
      expect(stroke120.lineWidth).toBeGreaterThanOrEqual(5.2);

      const scrim120 = overlay120.fills.find(
        (f) => f.op === 'fill' && f.vertices.length === 8 && matchesHexRgb(f.style, PALETTE.bgAbyss),
      );
      expect(scrim120).toBeDefined();
      expect(scrim120!.effectiveAlpha).toBeGreaterThanOrEqual(0.92);

      const rim120 = overlay120.strokes.find(
        (s) => s.op === 'stroke' && s.vertices.length === 8 && matchesHexRgb(s.style, PALETTE.clanEcho),
      );
      expect(rim120).toBeDefined();
      expect(rim120!.effectiveAlpha).toBeGreaterThanOrEqual(0.62);

      // End-of-life expiry: clears cleanly at 720ms with zero lingering callouts
      dir.update(0.6); // total 720ms
      const recEnd = createCanvasRecorder();
      dir.draw(recEnd.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(recEnd, `${mode.label} t=720ms expiry`);
      expect(recEnd.fillTexts).toHaveLength(0);
    }
  });

  it('maintains Nightcodex static redline hygiene in triggerEchoDischarge, spawnCallout, and drawCallout', () => {
    const vfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    for (const sig of [
      'private triggerEchoDischarge(',
      'private spawnCallout(',
      'private drawCallout(',
    ] as const) {
      const body = extractBalancedMethodBody(vfxSrc, sig);
      expect(body, `expected method body for ${sig}`).not.toBeNull();
      expect(body!).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(body!).not.toContain('@ts-ignore');
      expect(body!).not.toContain('eslint-disable');
      expect(body!).not.toContain('Math.random');
      expect(body!).not.toContain('shadowBlur');
      expect(body!).not.toMatch(/#ffffff\b/i);
      expect(body!).not.toMatch(/#fff6df\b/i);
      if (sig.includes('drawCallout')) {
        expect(body!).not.toMatch(/=>/);
        expect(body!).not.toMatch(/\bfunction\s*\(/);
        expect(body!).not.toMatch(/setLineDash\s*\(\s*\[/);
      }
    }
  });
});
